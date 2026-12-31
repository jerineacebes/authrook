use super::*;
use anyhow::{Result, anyhow, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use lettre::{
    Message, SmtpTransport, Transport, message::Mailbox,
    transport::smtp::authentication::Credentials,
};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use std::{collections::BTreeMap, sync::Arc, time::Instant};

pub struct Sender {
    transport: SmtpTransport,
    from: Mailbox,
}

impl Sender {
    pub fn new(local: bool) -> anyhow::Result<Self> {
        let host = var("SMTP_HOST")?;
        let transport = match var("SMTP_MODE").as_deref() {
            Ok("capture") if local => SmtpTransport::builder_dangerous(host).port(1025),
            Ok("starttls") => {
                let username = deployment::secret("SMTP_USERNAME")?;
                let password = deployment::secret("SMTP_PASSWORD")?;
                anyhow::ensure!(
                    !host.trim().is_empty() && (local || password.len() >= 16),
                    "Set SMTP_HOST and a production SMTP credential of at least 16 characters"
                );
                SmtpTransport::starttls_relay(&host)?
                    .credentials(Credentials::new(username, password))
            }
            _ => anyhow::bail!("Use SMTP_MODE=starttls or capture on loopback only"),
        }
        .timeout(Some(Duration::from_secs(8)))
        .build();
        Ok(Self {
            transport,
            from: var("SMTP_FROM")?.parse()?,
        })
    }
}

// A retry of a pre-upgrade job must use the original Message-ID.
fn message_id(id: impl std::fmt::Display) -> String {
    format!("<{id}@ferrulatch.invalid>")
}

const MAX_ATTEMPTS: i32 = 8;

pub struct MailKeys {
    active: String,
    keys: BTreeMap<String, LessSafeKey>,
}

impl MailKeys {
    pub fn load(production: bool) -> Result<Self> {
        let value = deployment::secret("FERRULATCH_MAIL_KEY")?;
        Self::parse(&value, production)
    }

    // The first key writes. Fingerprints keep queued jobs readable when
    // operators reorder their key list during a rolling rotation.
    pub fn parse(value: &str, production: bool) -> Result<Self> {
        let mut keys = BTreeMap::new();
        let mut active = None;
        for encoded in value.split(',') {
            let key: [u8; 32] = B64
                .decode(encoded)
                .ok()
                .and_then(|v| v.try_into().ok())
                .ok_or_else(|| anyhow!("Expected independent 32-byte base64url mail keys"))?;
            ensure!(
                !production || key.iter().any(|b| *b != key[0]),
                "Replace the test mail key"
            );
            let id = ferrulatch::digest(encoded);
            let cipher =
                UnboundKey::new(&AES_256_GCM, &key).map_err(|_| anyhow!("Invalid mail key"))?;
            ensure!(
                keys.insert(id.clone(), LessSafeKey::new(cipher)).is_none(),
                "Duplicate mail key"
            );
            active.get_or_insert(id);
        }
        Ok(Self {
            active: active.ok_or_else(|| anyhow!("Missing mail key"))?,
            keys,
        })
    }

    fn seal(&self, aad: &[u8], mut data: Vec<u8>) -> Result<Vec<u8>> {
        let nonce = ferrulatch::random::<12>();
        self.keys[&self.active]
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad),
                &mut data,
            )
            .map_err(|_| anyhow!("Mail encryption failed"))?;
        Ok([nonce.as_slice(), &data].concat())
    }
}

fn binding(id: Uuid, kind: &str, digest: &str, origin: &str) -> String {
    // Existing encrypted envelopes authenticate this exact domain and field order.
    format!("FerruLatch:mail:v1:{id}:{kind}:{digest}:{origin}")
}

pub async fn enqueue(
    db: &Db,
    keys: &MailKeys,
    origin: &str,
    pages: &pages::Pages,
    email: &str,
    kind: &str,
) -> Result<()> {
    let mut tx = db.begin().await?;
    enqueue_in(&mut tx, keys, origin, pages, email, kind).await?;
    tx.commit().await?;
    Ok(())
}

async fn enqueue_in(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    keys: &MailKeys,
    origin: &str,
    pages: &pages::Pages,
    email: &str,
    kind: &str,
) -> Result<()> {
    if let Some(token) = ferrulatch::issue_link(tx, email, kind).await? {
        let id = Uuid::from_bytes(ferrulatch::random());
        let digest = ferrulatch::digest(&token);
        let (path, template) = templates::read(tx, pages, kind).await?;
        let data = serde_json::to_vec(&(email, token, path, template))?;
        let sealed = keys.seal(binding(id, kind, &digest, origin).as_bytes(), data)?;
        let inserted = sqlx::query(
            "insert into auth.mail_outbox(id,kind,link_digest,key_id,sealed,expires)
             select $1,purpose,digest,$2,$3,expires from auth.links where digest=$4",
        )
        .bind(id)
        .bind(&keys.active)
        .bind(sealed)
        .bind(digest)
        .execute(&mut **tx)
        .await?;
        ensure!(inserted.rows_affected() == 1, "Unable to enqueue mail");
    }
    Ok(())
}

// Lock in the same address -> user order as account operations. Another
// replica, a password reset or revocation can cancel the request while waiting.
async fn process_reset(db: &Db) -> Result<bool> {
    let mut tx = db.begin().await?;
    let candidate: Option<(Uuid, String)> = sqlx::query_as(
        "select u.id,u.email from auth.reset_requests r
        join auth.users u on u.id=r.user_id order by requested limit 1",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, email)) = candidate else {
        return Ok(false);
    };
    sqlx::query("select pg_advisory_xact_lock(647523,hashtext($1))")
        .bind(&email)
        .execute(&mut *tx)
        .await?;
    let enabled: Option<bool> = sqlx::query_scalar(
        "select disabled_at is null from auth.users where id=$1 and email=$2 for update",
    )
    .bind(id)
    .bind(&email)
    .fetch_optional(&mut *tx)
    .await?;
    let fresh: Option<bool> = sqlx::query_scalar(
        "delete from auth.reset_requests where user_id=$1
        returning requested>clock_timestamp()-interval '5 minutes'",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if enabled == Some(true) && fresh == Some(true) {
        let cfg = config();
        enqueue_in(&mut tx, &cfg.mail, &cfg.origin, &cfg.pages, &email, "reset").await?;
    }
    tx.commit().await?;
    Ok(true)
}

pub async fn requested_resets(db: Db) {
    loop {
        match process_reset(&db).await {
            Ok(true) => continue,
            Ok(false) => {}
            Err(_) => eprintln!(r#"{{"event":"reset_dispatch_failed"}}"#),
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Notice {
    Enrolled,
    Replaced,
    RecoveryUsed,
    CodesRegenerated,
    PasswordReset,
}

impl Notice {
    fn text(&self) -> &'static str {
        match self {
            Self::Enrolled => "An authenticator was added to your account.",
            Self::Replaced => "Your authenticator was replaced. All sessions were signed out.",
            Self::RecoveryUsed => "A one-use recovery code was used on your account.",
            Self::CodesRegenerated => "Your recovery codes were replaced.",
            Self::PasswordReset => "Your account password was reset.",
        }
    }
}

// A security change and its notification must commit together. No login
// capability or caller-supplied message text is accepted here.
pub async fn notify(
    c: &mut sqlx::PgConnection,
    recipient: Uuid,
    email: &str,
    notice: Notice,
) -> Result<()> {
    let id = Uuid::from_bytes(ferrulatch::random());
    let keys = &config().mail;
    let aad = binding(id, "security", "", &config().origin);
    let sealed = keys.seal(aad.as_bytes(), serde_json::to_vec(&(email, notice))?)?;
    sqlx::query(
        "insert into auth.mail_outbox(id,kind,key_id,sealed,expires,recipient_id)
                 values($1,'security',$2,$3,now()+interval '24 hours',$4)",
    )
    .bind(id)
    .bind(&keys.active)
    .bind(sealed)
    .bind(recipient)
    .execute(c)
    .await?;
    Ok(())
}

struct Job {
    id: Uuid,
    lease: Uuid,
    kind: String,
    digest: String,
    key_id: String,
    sealed: Vec<u8>,
    attempts: i32,
}

async fn claim(db: &Db, keys: &MailKeys) -> Result<Option<Job>> {
    let lease = Uuid::from_bytes(ferrulatch::random());
    let versions: Vec<_> = keys.keys.keys().cloned().collect();
    let row: Option<(Uuid, String, String, String, Vec<u8>, i32)> = sqlx::query_as(
        "with due as (
             select id from auth.mail_outbox
             where outcome is null and next_attempt<=now() and key_id=any($1)
               and (lease_until is null or lease_until<=now())
             order by next_attempt,id limit 1 for update skip locked
         )
         update auth.mail_outbox m set lease=$2,lease_until=now()+interval '90 seconds',
             attempts=attempts+1 from due where m.id=due.id
         returning m.id,kind,coalesce(link_digest,''),key_id,sealed,attempts",
    )
    .bind(versions)
    .bind(lease)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(id, kind, digest, key_id, sealed, attempts)| Job {
        id,
        lease,
        kind,
        digest,
        key_id,
        sealed,
        attempts,
    }))
}

// Pre-upgrade jobs carry only the three original fields.
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum LinkJob {
    Current(String, String, String, templates::Template),
    Original(String, String, String),
}

impl Job {
    fn message(&mut self, keys: &MailKeys, origin: &str, from: Mailbox) -> Result<Message> {
        let aad = binding(self.id, &self.kind, &self.digest, origin);
        let (nonce, data) = self
            .sealed
            .split_at_mut_checked(12)
            .ok_or_else(|| anyhow!("Invalid job"))?;
        let nonce =
            Nonce::try_assume_unique_for_key(nonce).map_err(|_| anyhow!("Invalid nonce"))?;
        let plain = keys.keys[&self.key_id]
            .open_in_place(nonce, Aad::from(aad.as_bytes()), data)
            .map_err(|_| anyhow!("Mail integrity failure"))?;
        let (email, subject, body) = if self.kind == "security" {
            let (email, notice): (String, Notice) = serde_json::from_slice(plain)?;
            (
                email,
                "Account security notice".to_owned(),
                format!(
                    "{}\n\nAccount site: {origin}\nIf you did not do this, contact the site operator immediately.",
                    notice.text()
                ),
            )
        } else {
            let (email, token, path, template) = match serde_json::from_slice(plain)? {
                LinkJob::Original(email, token, path) => (email, token, path, None),
                LinkJob::Current(email, token, path, template) => {
                    (email, token, path, Some(template))
                }
            };
            ensure!(ferrulatch::digest(&token) == self.digest, "Invalid link");
            pages::validate_path(&path)?;
            let link = format!("{origin}{path}#{token}");
            if let Some(template) = template {
                let body = template.render(&link)?;
                (email, template.subject, body)
            } else {
                (
                    email,
                    "Set your password".to_owned(),
                    format!(
                        "Use this link to set your password. It expires 15 minutes after your request. If you did not request this, ignore this message.\n\n{link}"
                    ),
                )
            }
        };
        Ok(Message::builder()
            .from(from)
            .to(Mailbox::new(None, email.parse()?))
            .message_id(Some(message_id(self.id)))
            .subject(subject)
            .body(body)?)
    }

    async fn eligible(&self, db: &Db) -> Result<bool> {
        Ok(sqlx::query_scalar(
            "select exists(select from auth.mail_outbox m
             where m.id=$1 and m.lease=$2 and m.lease_until>now()
             and (m.kind='security' or exists(select from auth.deliverable_links l
                    where l.digest=m.link_digest and l.purpose=m.kind))
             and m.expires>now()+interval '30 seconds')",
        )
        .bind(self.id)
        .bind(self.lease)
        .fetch_one(db)
        .await?)
    }

    // Only the current lease owner can complete a job. Stale workers and
    // late SMTP responses cannot overwrite a subsequent attempt.
    async fn finish(&self, db: &Db, outcome: Option<&str>) -> Result<()> {
        let delay =
            (5 << (self.attempts - 1).clamp(0, 6)) + i32::from(ferrulatch::random::<1>()[0] % 5);
        sqlx::query(
            "with decision as (
                select id,coalesce($3::text,
                  case when attempts >= $4 then 'exhausted'
                       when expires<=now()+make_interval(secs=>$5::int+30) then 'expired' end) as result
                from auth.mail_outbox where id=$1 and lease=$2
             )
             update auth.mail_outbox m set outcome=d.result,lease=null,lease_until=null,
                sealed=case when d.result is null then m.sealed end,
                recipient_id=case when d.result is null then m.recipient_id end,
                link_digest=case when d.result is null then m.link_digest end,
                next_attempt=now()+make_interval(secs=>$5::int)
             from decision d where m.id=d.id and m.lease=$2")
            .bind(self.id).bind(self.lease).bind(outcome).bind(MAX_ATTEMPTS).bind(delay)
            .execute(db).await?;
        Ok(())
    }
}

async fn send(sender: Arc<Sender>, message: Message) -> Result<&'static str> {
    Ok(
        match tokio::task::spawn_blocking(move || sender.transport.send(&message)).await? {
            Ok(_) => "accepted",
            Err(e) if e.is_permanent() => "permanent",
            Err(_) => "transient",
        },
    )
}

async fn report(db: &Db, id: Option<Uuid>, outcome: &str) -> Result<()> {
    sqlx::query("select auth.report_relay($1,$2)")
        .bind(id)
        .bind(outcome)
        .execute(db)
        .await?;
    Ok(())
}

async fn send_test(
    db: &Db,
    origin: &str,
    sender: Arc<Sender>,
    recipient: &Mailbox,
    pages: &pages::Pages,
) -> Result<()> {
    let row: Option<(Uuid, Value)> = sqlx::query_as("select * from auth.take_test()")
        .fetch_optional(db)
        .await?;
    let Some((id, data)) = row else { return Ok(()) };
    let build = || -> Result<Message> {
        let path = pages.resolve(
            data["kind"].as_str().unwrap_or_default(),
            data["path"].as_str().unwrap_or_default(),
        )?;
        let template = templates::Template {
            subject: data["subject"].as_str().unwrap_or_default().to_owned(),
            body: data["body"].as_str().unwrap_or_default().to_owned(),
        };
        let preview = template.render(&format!("{origin}{path}#studio-test"))?;
        Ok(Message::builder()
            .from(sender.from.clone())
            .to(recipient.clone())
            .subject(format!("[Test] {}", template.subject))
            .message_id(Some(message_id(id)))
            .body(format!(
                "AuthRook Studio test. This link cannot be used to sign in.\n\n{preview}"
            ))?)
    };
    let outcome = match build() {
        Ok(message) => send(sender, message).await?,
        Err(_) => "invalid",
    };
    report(db, Some(id), outcome).await
}

async fn deliver(db: &Db, keys: &MailKeys, origin: &str, sender: Arc<Sender>) -> Result<bool> {
    let Some(mut job) = claim(db, keys).await? else {
        return Ok(false);
    };
    let outcome = if job.attempts > MAX_ATTEMPTS {
        Some("exhausted")
    } else if !job.eligible(db).await? {
        Some("cancelled")
    } else if let Ok(message) = job.message(keys, origin, sender.from.clone()) {
        // No transaction or pooled connection is held while SMTP is in progress.
        let result = send(sender, message).await?;
        (result != "transient").then_some(result)
    } else {
        Some("invalid")
    };
    job.finish(db, outcome).await?;
    if matches!(outcome, None | Some("accepted" | "permanent")) {
        report(db, None, outcome.unwrap_or("transient")).await?;
    }
    eprintln!(
        "{}",
        json!({"event":"mail_delivery","outcome":outcome.unwrap_or("transient")})
    );
    Ok(true)
}

async fn monitor(db: &Db, keys: &MailKeys) -> Result<()> {
    sqlx::query(
        "update auth.mail_outbox set outcome='expired',lease=null,lease_until=null,
                 sealed=null,link_digest=null,recipient_id=null where outcome is null and expires<=now()",
    )
    .execute(db)
    .await?;
    sqlx::query("delete from auth.mail_outbox where outcome is not null and created_at<now()-interval '7 days'")
        .execute(db).await?;
    let (pending, oldest, missing): (i64, i64, i64) = sqlx::query_as(
        "select count(*),coalesce(extract(epoch from now()-min(created_at))::bigint,0),
         count(*) filter(where not (key_id=any($1))) from auth.mail_outbox where outcome is null",
    )
    .bind(keys.keys.keys().cloned().collect::<Vec<_>>())
    .fetch_one(db)
    .await?;
    sqlx::query("select auth.worker_heartbeat($1)")
        .bind(missing)
        .execute(db)
        .await?;
    if oldest >= 60 || missing > 0 {
        eprintln!("Mail backlog pending={pending} oldest_seconds={oldest} missing_keys={missing}");
    }
    Ok(())
}

pub async fn status(db: &Db) -> Result<()> {
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(
        "select coalesce(outcome,case when lease_until>now() then 'leased'
                when attempts>0 then 'retry' else 'queued' end) as state,
                count(*), greatest(0,extract(epoch from now()-min(created_at))::bigint)
         from auth.mail_outbox group by state order by state",
    )
    .fetch_all(db)
    .await?;
    if rows.is_empty() {
        println!("jobs=0");
    }
    for (state, count, oldest) in rows {
        println!("state={state} jobs={count} oldest_seconds={oldest}");
    }
    Ok(())
}

pub async fn worker(db: Db, production: bool) -> Result<()> {
    let origin = var("PUBLIC_ORIGIN")?;
    let local = validate_origin(&origin)?;
    ensure!(
        local != production,
        "Worker origin does not match deployment mode"
    );
    let keys = MailKeys::load(production)?;
    let sender = Arc::new(Sender::new(local)?);
    let test = match var("SMTP_TEST_TO") {
        Err(std::env::VarError::NotPresent) => None,
        Ok(s) if s.is_empty() => None,
        Ok(s) => Some((
            Mailbox::new(
                None,
                s.parse().map_err(|_| anyhow!("Invalid SMTP_TEST_TO"))?,
            ),
            pages::Pages::load(production)?,
        )),
        Err(_) => anyhow::bail!("Invalid SMTP_TEST_TO"),
    };
    let mut last = None;
    let mut last_probe = None;
    loop {
        if last.is_none_or(|t: Instant| t.elapsed() >= Duration::from_secs(30)) {
            if monitor(&db, &keys).await.is_err()
                || sqlx::query("select auth.observe_relay($1)")
                    .bind(test.is_some())
                    .execute(&db)
                    .await
                    .is_err()
            {
                eprintln!("Mail queue monitoring failed");
            }
            last = Some(Instant::now());
        }
        if let Some((recipient, pages)) = &test
            && last_probe.is_none_or(|t: Instant| t.elapsed() >= Duration::from_secs(2))
        {
            if send_test(&db, &origin, sender.clone(), recipient, pages)
                .await
                .is_err()
            {
                eprintln!("Test delivery unavailable");
            }
            last_probe = Some(Instant::now());
        }
        let delay = match deliver(&db, &keys, &origin, sender.clone()).await {
            Ok(true) => continue,
            Ok(false) => 500,
            Err(_) => {
                eprintln!("Mail worker unavailable, retrying");
                2000
            }
        };
        tokio::time::sleep(Duration::from_millis(delay)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn studio_reset_dispatch_is_atomic_and_cancellable() -> Result<()> {
        CONFIG.get_or_init(|| load_config().unwrap());
        test_database(async |db| {
            sqlx::migrate!().run(db).await?;
            sqlx::raw_sql("insert into auth.users(email,verified_at) values('owner@example.test',now());
                insert into auth.reset_requests select id,now()-interval '6 minutes' from auth.users;
                alter table auth.mail_outbox add constraint reject_mail check(false)")
                .execute(db).await?;
            assert!(process_reset(db).await?);
            let queue = "insert into auth.reset_requests(user_id) select id from auth.users";
            sqlx::query(queue).execute(db).await?;
            assert!(process_reset(db).await.is_err());
            let counts = "select (select count(*) from auth.reset_requests),
                (select count(*) from auth.links),(select count(*) from auth.mail_outbox)";
            assert_eq!(sqlx::query_as::<_,(i64,i64,i64)>(counts).fetch_one(db).await?, (1,0,0));
            sqlx::query("alter table auth.mail_outbox drop constraint reject_mail").execute(db).await?;
            tokio::try_join!(process_reset(db), process_reset(db))?;
            assert_eq!(sqlx::query_as::<_,(i64,i64,i64)>(counts).fetch_one(db).await?, (0,1,1));
            sqlx::query(queue).execute(db).await?;
            sqlx::query("select auth.manage_account(id,'disable-user') from auth.users").execute(db).await?;
            assert!(!process_reset(db).await?);
            assert_eq!(sqlx::query_as::<_,(i64,i64,i64)>(counts).fetch_one(db).await?, (0,0,0));
            Ok(())
        }).await
    }

    #[test]
    fn original_envelopes_still_render() -> Result<()> {
        let keys = MailKeys::parse(&ferrulatch::token(), true)?;
        let id = Uuid::from_bytes(ferrulatch::random());
        let token = ferrulatch::token();
        let origin = "https://example.test";
        let digest = ferrulatch::digest(&token);
        let plain = serde_json::to_vec(&("legacy@example.test", &token, "/old"))?;
        let historical = format!("FerruLatch:mail:v1:{id}:reset:{digest}:{origin}");
        let sealed = keys.seal(historical.as_bytes(), plain)?;
        assert_eq!(message_id(id), format!("<{id}@ferrulatch.invalid>"));
        let mut job = Job {
            id,
            lease: id,
            kind: "reset".into(),
            digest,
            key_id: keys.active.clone(),
            sealed,
            attempts: 1,
        };
        job.message(&keys, origin, "from@example.test".parse()?)?;
        Ok(())
    }

    #[test]
    fn key_validation_rejects_invalid_and_duplicate_keys() {
        let key = ferrulatch::token();
        for bad in [
            String::new(),
            format!("{key},{key}"),
            B64.encode([0; 32]),
            "bad".into(),
        ] {
            assert!(MailKeys::parse(&bad, true).is_err());
        }
    }

    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL"]
    async fn lease_fencing_key_rotation_and_terminal_cleanup() -> Result<()> {
        let db = PgPoolOptions::new()
            .max_connections(1)
            .connect(&var("TEST_DATABASE_URL")?)
            .await?;
        sqlx::migrate!().run(&db).await?;
        let old = ferrulatch::token();
        let new = ferrulatch::token();
        let previous = MailKeys::parse(&old, true)?;
        let current = MailKeys::parse(&new, true)?;
        let both = MailKeys::parse(&format!("{new},{old}"), true)?;
        let origin = "http://localhost:8080";
        let email = format!("{}@example.test", ferrulatch::token().to_lowercase());
        enqueue(
            &db,
            &previous,
            origin,
            &pages::Pages::load(false)?,
            &email,
            "signup",
        )
        .await?;
        assert!(claim(&db, &current).await?.is_none());
        let mut first = claim(&db, &both).await?.unwrap();
        assert!(claim(&db, &both).await?.is_none());
        assert!(
            !first
                .sealed
                .windows(email.len())
                .any(|w| w == email.as_bytes())
        );
        let from: Mailbox = "sender@example.test".parse()?;
        assert!(
            first
                .message(&both, "http://localhost:1234", from.clone())
                .is_err()
        );
        sqlx::query("update auth.mail_outbox set lease_until=now() where id=$1")
            .bind(first.id)
            .execute(&db)
            .await?;
        let mut second = claim(&db, &both).await?.unwrap();
        assert_eq!(second.id, first.id);
        assert_ne!(second.lease, first.lease);
        first.finish(&db, Some("accepted")).await?;
        assert!(second.eligible(&db).await?);
        second.message(&both, origin, from.clone())?;
        second.finish(&db, None).await?;
        sqlx::query("update auth.mail_outbox set attempts=7,next_attempt=now() where id=$1")
            .bind(first.id)
            .execute(&db)
            .await?;
        let mut last = claim(&db, &both).await?.unwrap();
        last.sealed[20] ^= 1;
        assert!(last.message(&both, origin, from).is_err());
        last.finish(&db, None).await?;
        let exhausted:bool = sqlx::query_scalar(
            "select outcome='exhausted' and sealed is null and link_digest is null and lease is null
             from auth.mail_outbox where id=$1")
            .bind(first.id).fetch_one(&db).await?;
        assert!(exhausted);
        assert!(claim(&db, &both).await?.is_none());
        Ok(())
    }
}
