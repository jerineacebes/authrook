//! PostgreSQL authentication primitives. The host owns transport, authorization
//! and transaction commit. Always roll back on any error or rejected proof.
use anyhow::{Result, anyhow, ensure};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::sync::{LazyLock, OnceLock};
use tokio::sync::Semaphore;
use uuid::Uuid;
mod factor;
mod policy;
pub mod studio;
pub use policy::{PasswordRejected, Policy, acceptable_password, policy};
mod keys;
pub use factor::{Factor, begin_setup, confirm_setup, regenerate_codes, second_factor};
pub use keys::FactorKeys;

pub fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    OsRng.fill_bytes(&mut bytes);
    bytes
}
pub fn token() -> String {
    B64.encode(random::<32>())
}
pub fn digest(value: &str) -> String {
    B64.encode(Sha256::digest(value.as_bytes()))
}
pub fn valid_password(s: &str) -> bool {
    acceptable_password(s, 15)
}

// Argon2id v19, 19 MiB, two passes, one lane. Bound CPU and RAM even
// when a caller disconnects while a blocking job is still running.
static SLOTS: OnceLock<Semaphore> = OnceLock::new();

/// Set the process budget once, before serving requests. Library callers keep
/// the original four-slot limit unless they explicitly choose a budget.
pub fn configure_password_slots(count: usize) -> Result<()> {
    ensure!((1..=64).contains(&count), "Expected 1 to 64 password slots");
    SLOTS
        .set(Semaphore::new(count))
        .map_err(|_| anyhow!("Password budget already initialized"))
}

fn slots() -> &'static Semaphore {
    SLOTS.get_or_init(|| Semaphore::new(4))
}
pub fn password_slots() -> usize {
    slots().available_permits()
}

struct PasswordWork {
    phc: String,
    replacement: Option<String>,
}

async fn password(password: String, stored: Option<String>) -> Result<Option<PasswordWork>> {
    ensure!(password.len() <= 512);
    let permit = slots()
        .try_acquire()
        .map_err(|_| anyhow!("password capacity"))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let engine = Argon2::default();
        let hash_new = || {
            engine
                .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
                .map(|phc| phc.to_string())
                .map_err(|_| anyhow!("hashing failed"))
        };
        if let Some(hash) = stored {
            let parsed = PasswordHash::new(&hash).map_err(|_| anyhow!("invalid credential"))?;
            let params =
                argon2::Params::try_from(&parsed).map_err(|_| anyhow!("invalid credential"))?;
            ensure!(
                parsed.algorithm.as_str() == "argon2id"
                    && parsed.version == Some(19)
                    && params.m_cost() <= 65536
                    && params.t_cost() <= 6
                    && params.p_cost() <= 4,
                "unsupported credential parameters"
            );
            match engine.verify_password(password.as_bytes(), &parsed) {
                Ok(()) => {}
                Err(argon2::password_hash::Error::Password) => return Ok(None),
                Err(_) => return Err(anyhow!("credential verification unavailable")),
            }
            // Prepare outside the transaction. Only persist after MFA succeeds.
            let target = argon2::Params::default();
            let replacement =
                if params.m_cost() < target.m_cost() || params.t_cost() < target.t_cost() {
                    let upgraded = argon2::Params::new(
                        params.m_cost().max(target.m_cost()),
                        params.t_cost().max(target.t_cost()),
                        params.p_cost(),
                        None,
                    )
                    .map_err(|_| anyhow!("unsupported credential parameters"))?;
                    Some(
                        Argon2::new(
                            argon2::Algorithm::Argon2id,
                            argon2::Version::V0x13,
                            upgraded,
                        )
                        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
                        .map_err(|_| anyhow!("hashing failed"))?
                        .to_string(),
                    )
                } else {
                    None
                };
            return Ok(Some(PasswordWork {
                phc: hash,
                replacement,
            }));
        }
        Ok(Some(PasswordWork {
            phc: hash_new()?,
            replacement: None,
        }))
    })
    .await?
}

/// Opaque types keep a newly hashed password from being used as a login proof.
pub struct NewPassword(String, usize);
pub struct VerifiedPassword {
    id: Uuid,
    epoch: i64,
    checked: PasswordWork,
}

pub async fn hash_password(value: String) -> Result<NewPassword> {
    ensure!(valid_password(&value), PasswordRejected(15));
    let chars = value.chars().count();
    Ok(NewPassword(
        password(value, None)
            .await?
            .ok_or_else(|| anyhow!("hashing failed"))?
            .phc,
        chars,
    ))
}

pub async fn verify_password(
    db: &PgPool,
    email: String,
    value: String,
) -> Result<Option<VerifiedPassword>> {
    if value.len() > 512 {
        return Ok(None);
    }
    let stored: Option<(Uuid, i64, String)> = sqlx::query_as(
        "select u.id,u.auth_epoch,p.phc from auth.passwords p join auth.users u on u.id=p.user_id
         where u.email=$1 and u.disabled_at is null",
    )
    .bind(&email)
    .fetch_optional(db)
    .await?;
    check_stored(value, stored).await
}

async fn check_stored(
    value: String,
    stored: Option<(Uuid, i64, String)>,
) -> Result<Option<VerifiedPassword>> {
    // Unknown accounts still pay the full Argon2 cost.
    let Some((id, epoch, hash)) = stored else {
        password(value, None).await?;
        return Ok(None);
    };
    Ok(password(value, Some(hash))
        .await?
        .map(|checked| VerifiedPassword { id, epoch, checked }))
}

const ATTEMPT: &str = "insert into auth.limits as l values($1,1,now()+interval '10 minutes')
 on conflict(bucket) do update set attempts=case when l.expires<=now() then 1 else l.attempts+1 end,
 expires=case when l.expires<=now() then excluded.expires else l.expires end
 returning attempts, greatest(1,ceil(extract(epoch from expires-now()))::int) as seconds";

/// Return the remaining window in seconds only when the policy denies the request.
pub async fn retry_after(db: &PgPool, scope: &str, key: &str, max: i32) -> Result<Option<i32>> {
    let (count, seconds): (i32, i32) = sqlx::query_as(ATTEMPT)
        .bind(format!("{scope}:{}", digest(key)))
        .fetch_one(db)
        .await?;
    Ok((count > max).then_some(seconds))
}

pub enum LoginAttempt {
    Limited(i32),
    Invalid,
    Verified(VerifiedPassword),
}

/// Charge the same email bucket for login and initial enrollment. The statement
/// commits before hashing. Issuance must still recheck policy and the proof under lock.
pub async fn attempt_login(db: &PgPool, email: &str, value: String) -> Result<LoginAttempt> {
    static PREFLIGHT: LazyLock<String> = LazyLock::new(|| {
        format!(
            "with attempt as ({ATTEMPT})
         select case when a.attempts > cfg.login_limit then a.seconds end,
                u.id, u.auth_epoch, p.phc
         from attempt a cross join auth.read_policy() cfg
         left join auth.users u on a.attempts <= cfg.login_limit
              and u.email=$2 and u.disabled_at is null
         left join auth.passwords p on p.user_id=u.id"
        )
    });
    let (retry, id, epoch, phc): (Option<i32>, Option<Uuid>, Option<i64>, Option<String>) =
        sqlx::query_as(&PREFLIGHT)
            .bind(format!("login:{}", digest(email)))
            .bind(email)
            .fetch_one(db)
            .await?;
    if let Some(seconds) = retry {
        return Ok(LoginAttempt::Limited(seconds));
    }
    if value.len() > 512 {
        return Ok(LoginAttempt::Invalid);
    }
    let stored = match (id, epoch, phc) {
        (Some(id), Some(epoch), Some(hash)) => Some((id, epoch, hash)),
        _ => None,
    };
    Ok(match check_stored(value, stored).await? {
        Some(proof) => LoginAttempt::Verified(proof),
        None => LoginAttempt::Invalid,
    })
}
pub async fn event(c: &mut PgConnection, id: Option<Uuid>, name: &str) -> Result<()> {
    sqlx::query("select auth.record_event($1,$2)")
        .bind(id)
        .bind(name)
        .execute(c)
        .await?;
    Ok(())
}
pub async fn issue_link(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    email: &str,
    purpose: &str,
) -> Result<Option<String>> {
    let db = &mut **tx;
    if purpose == "enroll" {
        let mode = policy(&mut *db).await?.mfa_mode;
        let enrolled: bool = sqlx::query_scalar(
            "select exists(select from auth.users u join auth.factors f on f.user_id=u.id
             where u.email=$1)",
        )
        .bind(email)
        .fetch_one(&mut *db)
        .await?;
        if mode == "disabled" || enrolled {
            return Ok(None);
        }
    }
    if purpose == "signup" && !policy(&mut *db).await?.registration_open {
        event(db, None, "signup_closed").await?;
        return Ok(None);
    }
    // Serialize resends. Deleting the previous link cancels its pending job.
    sqlx::query("select pg_advisory_xact_lock(647523,hashtext($1))")
        .bind(email)
        .execute(&mut *db)
        .await?;
    sqlx::query("delete from auth.links where email=$1 and purpose=$2")
        .bind(email)
        .bind(purpose)
        .execute(&mut *db)
        .await?;
    let value = token();
    let result = sqlx::query(
        "insert into auth.links(digest,email,purpose) select $1,$2,$3
 where ($3='signup' and not exists(select from auth.users where email=$2))
 or ($3 in ('reset','enroll') and exists(select from auth.users where email=$2 and disabled_at is null))",
    )
    .bind(digest(&value))
    .bind(email)
    .bind(purpose)
    .execute(db)
    .await?;
    Ok((result.rows_affected() == 1).then_some(value))
}
async fn set_password(c: &mut PgConnection, id: Uuid, hash: &str) -> Result<()> {
    sqlx::query("insert into auth.passwords(user_id,phc) values($1,$2) on conflict(user_id) do update set phc=excluded.phc, changed_at=now()").bind(id).bind(hash).execute(&mut *c).await?;
    sqlx::query("delete from auth.reset_requests where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    sqlx::query("delete from auth.login_challenges where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    // Never carry an unfinished enrollment across a credential reset.
    sqlx::query("delete from auth.mfa_grants where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    sqlx::query("delete from auth.sessions where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    sqlx::query("delete from auth.links where email=(select email from auth.users where id=$1)")
        .bind(id)
        .execute(&mut *c)
        .await?;
    event(c, Some(id), "password_set").await
}
#[derive(Debug)]
pub struct InvalidLink;
impl std::fmt::Display for InvalidLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("invalid link")
    }
}
impl std::error::Error for InvalidLink {}

pub async fn redeem(
    c: &mut PgConnection,
    value: &str,
    purpose: &str,
    hash: NewPassword,
) -> Result<(Uuid, String)> {
    ensure!(matches!(purpose, "signup" | "reset"), InvalidLink);
    let settings = policy(&mut *c).await?;
    ensure!(
        purpose != "signup" || settings.registration_open,
        InvalidLink
    );
    ensure!(
        hash.1 >= settings.password_min_chars as usize,
        PasswordRejected(settings.password_min_chars)
    );
    let key = digest(value);
    let email: String = sqlx::query_scalar(
        "select email from auth.links where digest=$1 and purpose=$2 and expires>now()",
    )
    .bind(&key)
    .bind(purpose)
    .fetch_optional(&mut *c)
    .await?
    .ok_or(InvalidLink)?;
    let id: Uuid = if purpose == "signup" {
        sqlx::query_scalar(
            "insert into auth.users(email,verified_at) values($1,now())
             on conflict(email) do nothing returning id",
        )
        .bind(&email)
        .fetch_optional(&mut *c)
        .await?
    } else {
        sqlx::query_scalar("update auth.users set verified_at=coalesce(verified_at,now()) where email=$1 and disabled_at is null returning id").bind(&email).fetch_optional(&mut *c).await?
    }.ok_or(InvalidLink)?;
    // Recheck after locking the user, including concurrent redemptions.
    ensure!(
        sqlx::query("delete from auth.links where digest=$1 and expires>clock_timestamp()")
            .bind(key)
            .execute(&mut *c)
            .await?
            .rows_affected()
            == 1,
        InvalidLink
    );
    sqlx::query("insert into auth.identities values('email',$1,$2) on conflict do nothing")
        .bind(&email)
        .bind(id)
        .execute(&mut *c)
        .await?;
    set_password(c, id, &hash.0).await?;
    event(c, Some(id), purpose).await?;
    Ok((id, email))
}
/// The caller must check application policy before committing.
pub async fn authenticate(c: &mut PgConnection, proof: &VerifiedPassword) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar(
        "select u.id from auth.users u join auth.passwords p on p.user_id=u.id
 where u.id=$1 and phc=$2 and auth_epoch=$3 and verified_at is not null and disabled_at is null for update of u,p",
    )
    .bind(proof.id)
    .bind(&proof.checked.phc)
    .bind(proof.epoch)
    .fetch_optional(c)
    .await?)
}
/// The caller holds both the shared policy lock and the authenticated user lock.
pub async fn start_challenge(c: &mut PgConnection, proof: &VerifiedPassword) -> Result<String> {
    let value = token();
    sqlx::query(
        "insert into auth.login_challenges(digest,user_id,epoch,replacement) values($1,$2,$3,$4)",
    )
    .bind(digest(&value))
    .bind(proof.id)
    .bind(proof.epoch)
    .bind(&proof.checked.replacement)
    .execute(c)
    .await?;
    Ok(value)
}

// Lock the account before consuming a challenge. Rollback on a mistyped code
// restores the challenge, while the rate limit lives outside this transaction.
pub async fn consume_challenge(
    c: &mut PgConnection,
    value: &str,
) -> Result<Option<(Uuid, VerifiedPassword, String)>> {
    let key = digest(value);
    let row: Option<(Uuid, String, i64, String)> = sqlx::query_as(
        "select u.id,u.email,u.auth_epoch,p.phc from auth.users u
         join auth.passwords p on p.user_id=u.id join auth.login_challenges l on l.user_id=u.id
         where l.digest=$1 and u.disabled_at is null and u.verified_at is not null for update of u,p",
    )
    .bind(&key)
    .fetch_optional(&mut *c)
    .await?;
    let Some((id, email, epoch, phc)) = row else {
        return Ok(None);
    };
    let replacement = sqlx::query_scalar::<_, Option<String>>(
        "delete from auth.login_challenges where digest=$1 and epoch=$2 and expires>clock_timestamp()
         returning replacement",
    )
    .bind(key)
    .bind(epoch)
    .fetch_optional(c)
    .await?;
    Ok(replacement.map(|replacement| {
        (
            id,
            VerifiedPassword {
                id,
                epoch,
                checked: PasswordWork { phc, replacement },
            },
            email,
        )
    }))
}

/// Call in the same transaction as successful second-factor verification.
/// A stale proof must never overwrite a reset, even if used outside the normal lock order.
pub async fn upgrade_password(c: &mut PgConnection, proof: &VerifiedPassword) -> Result<()> {
    if let Some(new_hash) = &proof.checked.replacement {
        let changed=sqlx::query("update auth.passwords p set phc=$1 from auth.users u
             where p.user_id=$2 and p.phc=$3 and u.id=p.user_id and u.auth_epoch=$4 and u.disabled_at is null")
            .bind(new_hash).bind(proof.id).bind(&proof.checked.phc).bind(proof.epoch)
            .execute(&mut *c).await?;
        ensure!(changed.rows_affected() == 1, "stale credential");
        event(c, Some(proof.id), "password_rehashed").await?;
    }
    Ok(())
}

pub async fn benchmark_password() -> Result<()> {
    let value = token();
    let start = std::time::Instant::now();
    for _ in 0..5 {
        let phc = hash_password(value.clone()).await?.0;
        ensure!(password(value.clone(), Some(phc)).await?.is_some());
    }
    println!(
        "argon2id operations=10 mean_ms={:.1}",
        start.elapsed().as_secs_f64() * 100.
    );
    Ok(())
}

pub async fn session(c: &mut PgConnection, id: Uuid, mfa: bool, seconds: i32) -> Result<String> {
    let value = token();
    // Keep audit and issuance atomic even if the caller is outside a transaction.
    sqlx::query(
        "with issued as (
            insert into auth.sessions(token,user_id,expires,mfa)
            values($1,$2,now()+make_interval(secs=>$3::int),$4) returning user_id
         ) select auth.record_event(user_id,'login') from issued",
    )
    .bind(digest(&value))
    .bind(id)
    .bind(seconds)
    .bind(mfa)
    .execute(c)
    .await?;
    Ok(value)
}
#[cfg(test)]
mod cutover;
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credentials() {
        assert!(!valid_password("short"));
        assert!(valid_password("a long passphrase"));
        let value = token();
        assert_ne!(value, token());
        assert_ne!(value, digest(&value));
    }
}
