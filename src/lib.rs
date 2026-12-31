//! PostgreSQL authentication primitives. The host owns transport, authorization
//! and transaction commit. Always roll back on any error or rejected proof.
use anyhow::{Result, anyhow, ensure};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use tokio::sync::Semaphore;
use uuid::Uuid;
mod factor;
pub use factor::{Factor, second_factor};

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
    s.chars().count() >= 15 && s.len() <= 512 && !s.trim().is_empty()
}

// Argon2id v19, 19 MiB, two passes, one lane. Bound CPU and RAM even
// when a caller disconnects while a blocking job is still running.
static SLOTS: Semaphore = Semaphore::const_new(4);
async fn password(password: String, stored: Option<String>) -> Result<Option<String>> {
    ensure!(password.len() <= 512);
    let permit = SLOTS
        .try_acquire()
        .map_err(|_| anyhow!("password capacity"))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let engine = Argon2::default();
        if let Some(hash) = stored {
            let parsed = PasswordHash::new(&hash).map_err(|_| anyhow!("invalid credential"))?;
            return Ok(engine
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
                .then_some(hash));
        }
        let salt = SaltString::generate(&mut OsRng);
        Ok(Some(
            engine
                .hash_password(password.as_bytes(), &salt)
                .map_err(|_| anyhow!("hashing failed"))?
                .to_string(),
        ))
    })
    .await?
}

/// Opaque types keep a newly hashed password from being used as a login proof.
pub struct NewPassword(String);
pub struct VerifiedPassword {
    email: String,
    phc: String,
}

pub async fn hash_password(value: String) -> Result<NewPassword> {
    ensure!(valid_password(&value));
    Ok(NewPassword(
        password(value, None)
            .await?
            .ok_or_else(|| anyhow!("hashing failed"))?,
    ))
}

pub async fn verify_password(
    db: &PgPool,
    email: String,
    value: String,
) -> Result<Option<VerifiedPassword>> {
    let stored: Option<String> = sqlx::query_scalar(
        "select phc from auth.passwords p join auth.users u on u.id=p.user_id where u.email=$1",
    )
    .bind(&email)
    .fetch_optional(db)
    .await?;
    // Unknown accounts still pay the full Argon2 cost.
    let known = stored.is_some();
    Ok(password(value, stored)
        .await?
        .filter(|_| known)
        .map(|phc| VerifiedPassword { email, phc }))
}

pub async fn allow(db: &PgPool, scope: &str, key: &str, max: i32) -> Result<bool> {
    let count: i32 = sqlx::query_scalar(
        "insert into auth.limits as l values($1,1,now()+interval '10 minutes')
 on conflict(bucket) do update set attempts=case when l.expires<=now() then 1 else l.attempts+1 end,
 expires=case when l.expires<=now() then excluded.expires else l.expires end returning attempts",
    )
    .bind(format!("{scope}:{}", digest(key)))
    .fetch_one(db)
    .await?;
    Ok(count <= max)
}
pub async fn event(c: &mut PgConnection, id: Option<Uuid>, name: &str) -> Result<()> {
    sqlx::query("insert into auth.events(user_id,event) values($1,$2)")
        .bind(id)
        .bind(name)
        .execute(c)
        .await?;
    Ok(())
}
pub async fn issue_link(db: &PgPool, email: &str, purpose: &str) -> Result<Option<String>> {
    let value = token();
    let result = sqlx::query(
        "insert into auth.links(digest,email,purpose) select $1,$2,$3
 where ($3='signup' and not exists(select from auth.users where email=$2))
 or ($3='reset' and exists(select from auth.users where email=$2 and disabled_at is null))",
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
    // Never carry an unfinished enrollment across a credential reset.
    sqlx::query("delete from auth.factors where user_id=$1 and not confirmed")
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
pub async fn redeem(
    c: &mut PgConnection,
    value: &str,
    purpose: &str,
    hash: NewPassword,
) -> Result<(Uuid, String)> {
    let key = digest(value);
    let email: String = sqlx::query_scalar(
        "select email from auth.links where digest=$1 and purpose=$2 and expires>now()",
    )
    .bind(&key)
    .bind(purpose)
    .fetch_one(&mut *c)
    .await?;
    let id: Uuid = if purpose == "signup" {
        sqlx::query_scalar(
            "insert into auth.users(email,verified_at) values($1,now()) returning id",
        )
        .bind(&email)
        .fetch_one(&mut *c)
        .await?
    } else {
        sqlx::query_scalar("update auth.users set verified_at=coalesce(verified_at,now()) where email=$1 and disabled_at is null returning id").bind(&email).fetch_one(&mut *c).await?
    };
    // Recheck after locking the user, including concurrent redemptions.
    ensure!(
        sqlx::query("delete from auth.links where digest=$1 and expires>clock_timestamp()")
            .bind(key)
            .execute(&mut *c)
            .await?
            .rows_affected()
            == 1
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
pub async fn authenticate(c: &mut PgConnection, proof: VerifiedPassword) -> Result<Uuid> {
    Ok(sqlx::query_scalar(
        "select u.id from auth.users u join auth.passwords p on p.user_id=u.id
 where email=$1 and phc=$2 and verified_at is not null and disabled_at is null for update of u,p",
    )
    .bind(proof.email)
    .bind(proof.phc)
    .fetch_one(c)
    .await?)
}
pub async fn session(c: &mut PgConnection, id: Uuid, mfa: bool, seconds: i32) -> Result<String> {
    let value = token();
    sqlx::query("insert into auth.sessions(token,user_id,expires,mfa) values($1,$2,now()+make_interval(secs=>$3::int),$4)")
 .bind(digest(&value)).bind(id).bind(seconds).bind(mfa).execute(&mut *c).await?;
    event(c, Some(id), "login").await?;
    Ok(value)
}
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
