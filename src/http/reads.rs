//! Group only reads already waiting for a worker. No result survives its query.
use super::*;
use std::sync::Arc;
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio::time::timeout;

const BATCH: usize = 32;
const DEADLINE: Duration = Duration::from_millis(2500);

struct Lookup {
    digest: String,
    reply: oneshot::Sender<Result<Identity, Failure>>,
}

#[derive(Clone)]
pub(super) struct SessionReads {
    db: Db,
    direct: Arc<Semaphore>,
    queue: mpsc::Sender<Lookup>,
}

impl SessionReads {
    pub(super) fn new(db: Db) -> Self {
        let (queue, recv) = mpsc::channel(4 * BATCH);
        tokio::spawn(worker(db.clone(), recv));
        Self {
            db,
            direct: Arc::new(Semaphore::new(1)),
            queue,
        }
    }

    pub(super) async fn lookup(&self, digest: String) -> Result<Identity, Failure> {
        // An isolated read doesn't need a task handoff. Bound direct lookups
        // separately so a slow batch cannot block the entire replica.
        if let Ok(_permit) = self.direct.try_acquire() {
            let (id, email, mfa) = timeout(DEADLINE, actor(&self.db, &digest))
                .await
                .map_err(|_| Failure::Unavailable)??;
            return Ok(Identity { id, email, mfa });
        }
        enqueue(&self.queue, digest).await
    }
}

async fn enqueue(queue: &mpsc::Sender<Lookup>, digest: String) -> Result<Identity, Failure> {
    let (reply, result) = oneshot::channel();
    queue
        .try_send(Lookup { digest, reply })
        .map_err(|_| Failure::Unavailable)?;
    timeout(DEADLINE, result)
        .await
        .map_err(|_| Failure::Unavailable)?
        .map_err(|_| Failure::Unavailable)?
}

async fn worker(db: Db, mut queue: mpsc::Receiver<Lookup>) {
    let mut batch = Vec::with_capacity(BATCH);
    while queue.recv_many(&mut batch, BATCH).await != 0 {
        // Reuse one checkout only while work is pending. Yield it regularly
        // even under sustained load so writes can progress with a small pool.
        let burst = async {
            let mut conn = db.acquire().await?;
            for i in 0..8 {
                if i > 0 && queue.is_empty() {
                    break;
                }
                while batch.len() < BATCH {
                    let Ok(item) = queue.try_recv() else { break };
                    batch.push(item);
                }
                batch.retain(|item| !item.reply.is_closed());
                if !batch.is_empty() {
                    resolve(&mut conn, &mut batch).await?;
                }
            }
            Ok::<_, sqlx::Error>(())
        };
        // Dropping outstanding reply channels on timeout or DB error yields 503.
        if !matches!(timeout(DEADLINE, burst).await, Ok(Ok(()))) {
            batch.clear();
        }
    }
}

async fn resolve(db: &mut sqlx::PgConnection, batch: &mut Vec<Lookup>) -> Result<(), sqlx::Error> {
    if batch.len() == 1 {
        let item = batch.pop().expect("single lookup");
        let result = actor(db, &item.digest)
            .await
            .map(|(id, email, mfa)| Identity { id, email, mfa });
        let _ = item.reply.send(result);
        return Ok(());
    }
    // The membership is frozen before PostgreSQL takes the statement snapshot.
    // Correlate by digest, never result order. Repeated tokens can share a row.
    let tokens: Vec<_> = batch.iter().map(|item| item.digest.as_str()).collect();
    let rows = sqlx::query_as::<_, (String, Uuid, String, bool)>(
        "select s.token, u.id, u.email, s.mfa
         from auth.sessions s join auth.users u on u.id=s.user_id
         where s.token=any($1::text[]) and s.expires>statement_timestamp()
         and u.disabled_at is null and u.verified_at is not null",
    )
    .bind(tokens)
    .fetch_all(db)
    .await?;
    for item in batch.drain(..) {
        let result = rows
            .iter()
            .find(|row| row.0 == item.digest)
            .map(|(_, id, email, mfa)| Identity {
                id: *id,
                email: email.clone(),
                mfa: *mfa,
            })
            .ok_or(Failure::SignInRequired);
        let _ = item.reply.send(result);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn full_or_closed_reader_fails_closed() {
        let (sender, receiver) = mpsc::channel(1);
        let permit = sender.reserve().await.unwrap();
        assert!(matches!(
            enqueue(&sender, identity::token()).await,
            Err(Failure::Unavailable)
        ));
        drop(permit);
        drop(receiver);
        assert!(matches!(
            enqueue(&sender, identity::token()).await,
            Err(Failure::Unavailable)
        ));
    }
}
