use super::*;
use totp_rs::{Algorithm, Secret, TOTP};

pub enum Factor {
    EnrollmentRequired,
    Required,
    Rejected,
    Totp,
    Recovery,
}

pub(crate) fn matching_step(secret: Vec<u8>, code: &str, last: i64) -> Result<Option<i64>> {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(None);
    }
    let totp = TOTP::new(Algorithm::SHA1, 6, 0, 30, secret)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs() as i64
        / 30;
    Ok((now - 1..=now + 1).find(|&step| step > last && totp.check(code, step as u64 * 30)))
}

/// The caller has verified the password and locked the user. Never create
/// or disclose a seed through a password challenge.
pub async fn second_factor(
    c: &mut PgConnection,
    id: Uuid,
    keys: &FactorKeys,
    code: &str,
) -> Result<Factor> {
    let row: Option<(Vec<u8>, i64, i32)> = sqlx::query_as(
        "select sealed,last_step,key_id from auth.factors where user_id=$1 and confirmed for update",
    ).bind(id).fetch_optional(&mut *c).await?;
    let Some((data, last, version)) = row else {
        return Ok(Factor::EnrollmentRequired);
    };
    if code.is_empty() {
        return Ok(Factor::Required);
    }
    if code.len() > 6 {
        let used = sqlx::query("delete from auth.recovery_codes where user_id=$1 and digest=$2")
            .bind(id)
            .bind(digest(code))
            .execute(&mut *c)
            .await?;
        if used.rows_affected() == 0 {
            return Ok(Factor::Rejected);
        }
        event(c, Some(id), "recovery_code_used").await?;
        return Ok(Factor::Recovery);
    }
    let Some(step) = matching_step(keys.decrypt(id, version, &data)?, code, last)? else {
        return Ok(Factor::Rejected);
    };
    sqlx::query("update auth.factors set last_step=$2 where user_id=$1")
        .bind(id)
        .bind(step)
        .execute(&mut *c)
        .await?;
    Ok(Factor::Totp)
}

// Both enrollment and session-bound replacement grants authenticate these exact bytes.
fn binding(id: Uuid, digest: &str, session: Option<&str>) -> String {
    format!(
        "AuthRook:setup:v1:{id}:{digest}:{}",
        session.unwrap_or("enroll")
    )
}

/// Called under the user lock, after mailbox and password proof for initial
/// setup, or session, password and factor proof for replacement.
pub async fn begin_setup(
    c: &mut PgConnection,
    id: Uuid,
    keys: &FactorKeys,
    session: Option<&str>,
) -> Result<Option<(String, String)>> {
    let enrolled: bool = sqlx::query_scalar(
        "select exists(select from auth.factors where user_id=$1 and confirmed)",
    )
    .bind(id)
    .fetch_one(&mut *c)
    .await?;
    if enrolled && session.is_none() {
        return Ok(None);
    }
    ensure!(enrolled == session.is_some(), "Missing confirmed factor");
    let purpose = if enrolled { "replace" } else { "enroll" };
    let grant = token();
    let hash = digest(&grant);
    let seed = random::<20>();
    keys::lock_writer(c, false).await?;
    let version = keys::writer(c).await?;
    let sealed = keys.seal(version, binding(id, &hash, session).as_bytes(), &seed)?;
    sqlx::query("delete from auth.mfa_grants where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    sqlx::query(
        "insert into auth.mfa_grants(user_id,digest,purpose,session_token,sealed,key_id)
                 values($1,$2,$3,$4,$5,$6)",
    )
    .bind(id)
    .bind(hash)
    .bind(purpose)
    .bind(session)
    .bind(sealed)
    .bind(version)
    .execute(&mut *c)
    .await?;
    event(
        c,
        Some(id),
        if enrolled {
            "replacement_started"
        } else {
            "enrollment_started"
        },
    )
    .await?;
    Ok(Some((
        grant,
        Secret::Raw(seed.to_vec()).to_encoded().to_string(),
    )))
}

/// Lock the user first, then recheck all proofs in a new statement. The
/// caller must roll back on rejection, including a wrong confirmation code.
pub async fn confirm_setup(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    keys: &FactorKeys,
    grant: &str,
    code: &str,
    session: Option<&str>,
) -> Result<Option<(Uuid, String, Vec<String>)>> {
    let c = &mut **tx;
    let hash = digest(grant);
    let owner: Option<(Uuid, String)> = sqlx::query_as(
        "select u.id,u.email from auth.users u join auth.mfa_grants g on g.user_id=u.id
         where g.digest=$1 and u.verified_at is not null and u.disabled_at is null for update of u",
    )
    .bind(&hash)
    .fetch_optional(&mut *c)
    .await?;
    let Some((id, email)) = owner else {
        return Ok(None);
    };
    let row: Option<(Vec<u8>,i32)> = sqlx::query_as(
        "delete from auth.mfa_grants g where g.user_id=$1 and g.digest=$2 and g.expires>clock_timestamp()
         and g.session_token is not distinct from $3
         and ((g.purpose='enroll' and not exists(select from auth.factors f where f.user_id=$1))
           or (g.purpose='replace' and exists(select from auth.factors f where f.user_id=$1 and f.confirmed)
               and exists(select from auth.sessions s where s.user_id=$1 and s.token=$3 and s.mfa and s.expires>clock_timestamp())))
         returning sealed,key_id")
        .bind(id).bind(&hash).bind(session).fetch_optional(&mut *c).await?;
    let Some((sealed, version)) = row else {
        return Ok(None);
    };
    let seed = keys.open(version, binding(id, &hash, session).as_bytes(), &sealed)?;
    let Some(step) = matching_step(seed.clone(), code, -1)? else {
        return Ok(None);
    };
    keys::lock_writer(c, false).await?;
    let active = keys::writer(c).await?;
    sqlx::query("delete from auth.login_challenges where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    sqlx::query("delete from auth.sessions where user_id=$1 and not mfa")
        .bind(id)
        .execute(&mut *c)
        .await?;
    if session.is_some() {
        sqlx::query("delete from auth.factors where user_id=$1")
            .bind(id)
            .execute(&mut *c)
            .await?;
        sqlx::query("delete from auth.sessions where user_id=$1")
            .bind(id)
            .execute(&mut *c)
            .await?;
    }
    sqlx::query("insert into auth.factors(user_id,sealed,last_step,confirmed,key_id) values($1,$2,$3,true,$4)")
        .bind(id).bind(keys.encrypt(id,active,&seed)?).bind(step).bind(active)
        .execute(&mut *c).await?;
    let codes = regenerate_codes(c, id).await?;
    event(
        c,
        Some(id),
        if session.is_some() {
            "factor_replaced"
        } else {
            "factor_enrolled"
        },
    )
    .await?;
    Ok(Some((id, email, codes)))
}

/// Requires the user lock and fresh proof. Invalidate any in-progress swap.
pub async fn regenerate_codes(c: &mut PgConnection, id: Uuid) -> Result<Vec<String>> {
    sqlx::query("delete from auth.mfa_grants where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    sqlx::query("delete from auth.recovery_codes where user_id=$1")
        .bind(id)
        .execute(&mut *c)
        .await?;
    let mut codes = Vec::with_capacity(8);
    for _ in 0..8 {
        let value = B64.encode(random::<16>());
        sqlx::query("insert into auth.recovery_codes(user_id,digest) values($1,$2)")
            .bind(id)
            .bind(digest(&value))
            .execute(&mut *c)
            .await?;
        codes.push(value);
    }
    Ok(codes)
}

#[test]
fn grant_bindings_preserve_the_session_boundary() {
    let id = Uuid::nil();
    assert_eq!(
        binding(id, "proof", None),
        format!("AuthRook:setup:v1:{id}:proof:enroll")
    );
    assert_eq!(
        binding(id, "proof", Some("session")),
        format!("AuthRook:setup:v1:{id}:proof:session")
    );
}
