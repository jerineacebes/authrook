use super::*;
use axum::{
    extract::{DefaultBodyLimit, FromRequest},
    http::header,
};

use authrook as identity;
use serde::Deserialize;

mod mfa;
#[cfg(test)]
mod tests;

// Do not expose extractor diagnostics, which can include submitted values.
pub(crate) struct Payload<T>(pub(crate) T);
impl<T: serde::de::DeserializeOwned, S: Send + Sync> FromRequest<S> for Payload<T> {
    type Rejection = Failure;

    async fn from_request(req: Request, state: &S) -> Result<Self, Failure> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(body)| Self(body))
            .map_err(|e| match e.status() {
                StatusCode::PAYLOAD_TOO_LARGE => Failure::TooLarge,
                StatusCode::UNSUPPORTED_MEDIA_TYPE => Failure::UnsupportedMedia,
                _ => Failure::InvalidRequest,
            })
    }
}

pub fn routes(db: Db) -> Router<Db> {
    Router::new()
        .route("/api/auth/policy",get(public_policy))
        .route("/api/auth/me",get(me))
        .route("/api/auth/login", post(login))
        .route("/api/auth/login/confirm",post(confirm_login))
        .route("/api/auth/mfa/request",post(request_enrollment))
        .route("/api/auth/mfa/verify",post(verify_enrollment))
        .route("/api/auth/mfa/confirm", post(mfa::confirm))
        .route("/api/auth/mfa/replace", post(mfa::replace))
        .route("/api/auth/mfa/replace/confirm", post(mfa::confirm_replacement))
        .route("/api/auth/mfa/recovery-codes", post(mfa::regenerate))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/logout-all", post(logout_all))
        .route("/api/auth/signup", post(signup))
        .route("/api/auth/forgot-password", post(forgot))
        .route("/api/auth/verify", post(verify))
        .route("/api/auth/reset-password", post(reset))
        .route("/api/auth/sessions", get(sessions))
        .route("/api/auth/revoke", post(revoke))
        .fallback(|| async { Failure::NotFound })
        .method_not_allowed_fallback(|| async { Failure::MethodNotAllowed })
        .layer(middleware::from_fn_with_state(db, protect))
        .layer(DefaultBodyLimit::max(4096))
        .layer(axum::middleware::map_response(
            |mut r: Response| async move {
                r.headers_mut().insert(
                    header::CACHE_CONTROL,
                    header::HeaderValue::from_static("no-store"),
                );
                r.headers_mut().insert(header::CONTENT_SECURITY_POLICY,header::HeaderValue::from_static("default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"));
                r.headers_mut().insert(header::REFERRER_POLICY,header::HeaderValue::from_static("no-referrer"));
                r.headers_mut().insert(header::X_CONTENT_TYPE_OPTIONS,header::HeaderValue::from_static("nosniff"));
                r
            },
        ))
}
pub(crate) fn session_cookie(h: &HeaderMap, prefix: &str) -> Result<Option<String>, Failure> {
    let mut token = None;
    for field in h.get_all(header::COOKIE) {
        let raw = field.to_str().map_err(|_| Failure::SignInRequired)?;
        // A comma may be a proxy's ambiguous folding of multiple Cookie fields.
        if raw.contains(',') {
            return Err(Failure::SignInRequired);
        }
        for pair in raw.split(';').map(str::trim) {
            let name = pair.split('=').next().unwrap_or_default().trim_end();
            if name != prefix.trim_end_matches('=') {
                continue;
            }
            let value = pair.strip_prefix(prefix).ok_or(Failure::SignInRequired)?;
            if token.is_some()
                || value.len() != 43
                || !value
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err(Failure::SignInRequired);
            }
            token = Some(identity::digest(value));
        }
    }
    Ok(token)
}
fn cookie(h: &HeaderMap) -> Result<String, Failure> {
    session_cookie(h, config().cookie)?.ok_or(Failure::SignInRequired)
}
fn set_cookie(value: &str, age: u32) -> String {
    let secure = if config().origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    format!(
        "{}{value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={age}{secure}",
        config().cookie
    )
}
pub fn origin(h: &HeaderMap) -> Result<(), Failure> {
    let mut origins = h.get_all(header::ORIGIN).iter();
    if origins
        .next()
        .is_some_and(|value| value == config().origin.as_str())
        && origins.next().is_none()
    {
        Ok(())
    } else {
        Err(Failure::InvalidOrigin)
    }
}
async fn actor(
    db: impl sqlx::PgExecutor<'_>,
    token: &str,
) -> Result<(Uuid, String, bool), Failure> {
    sqlx::query_as(
        "select u.id, u.email,s.mfa from auth.sessions s join auth.users u on u.id=s.user_id
         where s.token=$1 and s.expires>statement_timestamp() and u.disabled_at is null
         and u.verified_at is not null",
    )
    .bind(token)
    .fetch_optional(db)
    .await?
    .ok_or(Failure::SignInRequired)
}

// Serialize session changes with login and password reset, always user first.
// Recheck authorization in a fresh statement after waiting for the row lock.
async fn lock_owner(c: &mut sqlx::PgConnection, token: &str) -> Result<(), Failure> {
    sqlx::query(
        "select u.id from auth.users u join auth.sessions s on s.user_id=u.id
         where s.token=$1 for update of u",
    )
    .bind(token)
    .fetch_optional(c)
    .await?;
    Ok(())
}
async fn public_policy(State(db): State<Db>) -> ApiResult {
    let policy = identity::policy(&db).await?;
    Ok(Json(
        json!({"data":{"registrationOpen":policy.registration_open,
        "passwordMinChars":policy.password_min_chars,"passwordMaxBytes":512}}),
    ))
}
#[derive(serde::Serialize)]
struct Identity {
    id: Uuid,
    email: String,
    mfa: bool,
}

#[derive(serde::Serialize)]
struct SessionResponse {
    data: Identity,
}

async fn me(State(db): State<Db>, h: HeaderMap) -> Result<Json<SessionResponse>, Failure> {
    // Leave transport headroom within the server SDK's default three seconds.
    let token = cookie(&h)?;
    let (id, email, mfa) = tokio::time::timeout(Duration::from_millis(2500), actor(&db, &token))
        .await
        .map_err(|_| Failure::Unavailable)??;
    Ok(Json(SessionResponse {
        data: Identity { id, email, mfa },
    }))
}
#[derive(Deserialize)]
struct Input {
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    code: String,
}
async fn limit(db: &Db, h: &HeaderMap, scope: &str, email: &str, max: i32) -> Result<(), Failure> {
    origin(h)?;
    if let Some(seconds) = identity::retry_after(db, scope, email, max).await? {
        return Err(Failure::RateLimited(seconds));
    }
    Ok(())
}
pub(crate) fn address(email: &str) -> Result<String, Failure> {
    let email = email.trim().to_ascii_lowercase();
    if !email.is_ascii() || email.len() > 254 || email.parse::<lettre::Address>().is_err() {
        return Err(Failure::InvalidEmail);
    }
    Ok(email)
}
async fn link(db: Db, h: HeaderMap, b: Input, purpose: &'static str) -> ApiResult {
    let email = address(&b.email)?;
    limit(&db, &h, "mail", &email, 5).await?;
    mail::enqueue(
        &db,
        &config().mail,
        &config().origin,
        &config().pages,
        &email,
        purpose,
    )
    .await?;
    Ok(Json(json!({"data":{"accepted":true}})))
}
async fn signup(State(db): State<Db>, h: HeaderMap, Payload(b): Payload<Input>) -> ApiResult {
    link(db, h, b, "signup").await
}
async fn forgot(State(db): State<Db>, h: HeaderMap, Payload(b): Payload<Input>) -> ApiResult {
    link(db, h, b, "reset").await
}
async fn complete(db: Db, h: HeaderMap, b: Input, purpose: &str) -> ApiResult {
    limit(&db, &h, "redeem", &b.token, 8).await?;
    let policy = identity::policy(&db).await?;
    if purpose == "signup" && !policy.registration_open {
        return Err(Failure::InvalidLink);
    }
    if !identity::acceptable_password(&b.password, policy.password_min_chars) {
        identity::event(&mut *db.acquire().await?, None, "password_rejected").await?;
        return Err(Failure::InvalidPassword(policy.password_min_chars));
    }
    let valid: bool = sqlx::query_scalar(
        "select exists(select from auth.links where digest=$1 and purpose=$2 and expires>now())",
    )
    .bind(identity::digest(&b.token))
    .bind(purpose)
    .fetch_one(&db)
    .await?;
    if !valid {
        return Err(Failure::InvalidLink);
    }
    let hash = identity::hash_password(b.password).await?;
    let mut tx = db.begin().await?;
    let (id, email) = identity::redeem(&mut tx, &b.token, purpose, hash).await?;
    if purpose == "reset" {
        mail::notify(&mut tx, id, &email, mail::Notice::PasswordReset).await?;
    }
    let enrollment = if identity::policy(&mut *tx).await?.mfa_mode == "required" {
        identity::begin_setup(&mut tx, id, &config().keys, None)
            .await?
            .map(mfa::setup)
    } else {
        None
    };

    tx.commit().await?;
    Ok(Json(
        json!({"data":{"updated":true,"enrollment":enrollment}}),
    ))
}
async fn verify(State(db): State<Db>, h: HeaderMap, Payload(b): Payload<Input>) -> ApiResult {
    complete(db, h, b, "signup").await
}
async fn reset(State(db): State<Db>, h: HeaderMap, Payload(b): Payload<Input>) -> ApiResult {
    complete(db, h, b, "reset").await
}

async fn login(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(b): Payload<Input>,
) -> Result<Response, Failure> {
    let email = address(&b.email)?;
    origin(&h)?;
    use identity::LoginAttempt;
    let proof = match identity::attempt_login(&db, &email, b.password).await? {
        LoginAttempt::Limited(seconds) => {
            identity::event(&mut *db.acquire().await?, None, "login_limited").await?;
            return Err(Failure::RateLimited(seconds));
        }
        LoginAttempt::Invalid => {
            identity::event(&mut *db.acquire().await?, None, "login_failed").await?;
            return Err(Failure::InvalidCredentials);
        }
        LoginAttempt::Verified(proof) => proof,
    };
    let mut tx = db.begin().await?;
    let policy = identity::policy(&mut *tx).await?;
    let id = identity::authenticate(&mut tx, &proof)
        .await?
        .ok_or(Failure::InvalidCredentials)?;
    finish_login(&db, tx, (id, proof, email), b.code, false, policy).await
}

async fn confirm_login(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(b): Payload<Input>,
) -> Result<Response, Failure> {
    limit(&db, &h, "login-confirm", &b.token, 5).await?;
    if b.code.trim().is_empty() {
        return Err(Failure::InvalidCredentials);
    }
    let mut tx = db.begin().await?;
    let policy = identity::policy(&mut *tx).await?;
    // Consumption already locks and revalidates the user and password rows.
    let verified = identity::consume_challenge(&mut tx, &b.token)
        .await?
        .ok_or(Failure::InvalidCredentials)?;
    finish_login(&db, tx, verified, b.code, true, policy).await
}

async fn finish_login(
    db: &Db,
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    (id, proof, email): (Uuid, identity::VerifiedPassword, String),
    code: String,
    confirm: bool,
    policy: identity::Policy,
) -> Result<Response, Failure> {
    use identity::Factor;
    let mfa = if policy.mfa_mode == "disabled" {
        false
    } else {
        match identity::second_factor(&mut tx, id, &config().keys, code.trim()).await? {
            Factor::EnrollmentRequired if policy.mfa_mode == "optional" => false,
            Factor::EnrollmentRequired => {
                return Ok(Json(json!({"data":{"enrollmentRequired":true}})).into_response());
            }
            Factor::Required => {
                let challenge = identity::start_challenge(&mut tx, &proof).await?;
                tx.commit().await?;
                return Ok(Json(json!({"data":{"mfa":true,"challenge":challenge}})).into_response());
            }
            Factor::Rejected => {
                if confirm {
                    tx.rollback().await?;
                    identity::event(&mut *db.acquire().await?, Some(id), "factor_failed").await?;
                } else {
                    identity::event(&mut tx, Some(id), "factor_failed").await?;
                    tx.commit().await?;
                }
                return Err(Failure::InvalidCredentials);
            }
            Factor::Recovery => {
                mail::notify(&mut tx, id, &email, mail::Notice::RecoveryUsed).await?;
                true
            }
            Factor::Totp => true,
        }
    };
    if confirm && !mfa {
        return Err(Failure::InvalidCredentials);
    }
    identity::upgrade_password(&mut tx, &proof).await?;
    let seconds = policy.session_seconds;
    let token = identity::session(&mut tx, id, mfa, seconds).await?;
    tx.commit().await?;
    Ok((
        [(header::SET_COOKIE, set_cookie(&token, seconds as u32))],
        Json(json!({"data":{"signedIn":true,"codes":[],"user":{"id":id,"email":email,"mfa":mfa}}})),
    )
        .into_response())
}
async fn request_enrollment(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(b): Payload<Input>,
) -> ApiResult {
    link(db, h, b, "enroll").await
}

async fn verify_enrollment(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(b): Payload<Input>,
) -> ApiResult {
    limit(&db, &h, "redeem", &b.token, 8).await?;
    let key = identity::digest(&b.token);
    let email: String = sqlx::query_scalar(
        "select email from auth.links where digest=$1 and purpose='enroll' and expires>now()",
    )
    .bind(&key)
    .fetch_optional(&db)
    .await?
    .ok_or(Failure::InvalidLink)?;
    let proof = match identity::attempt_login(&db, &email, b.password).await? {
        identity::LoginAttempt::Limited(seconds) => return Err(Failure::RateLimited(seconds)),
        identity::LoginAttempt::Invalid => return Err(Failure::InvalidCredentials),
        identity::LoginAttempt::Verified(proof) => proof,
    };
    let mut tx = db.begin().await?;
    if identity::policy(&mut *tx).await?.mfa_mode == "disabled" {
        return Err(Failure::InvalidLink);
    }
    let id = identity::authenticate(&mut tx, &proof)
        .await?
        .ok_or(Failure::InvalidCredentials)?;
    if sqlx::query(
        "delete from auth.links where digest=$1 and purpose='enroll' and expires>clock_timestamp()",
    )
    .bind(key)
    .execute(&mut *tx)
    .await?
    .rows_affected()
        != 1
    {
        return Err(Failure::InvalidLink);
    }
    let enrollment = identity::begin_setup(&mut tx, id, &config().keys, None)
        .await?
        .ok_or(Failure::InvalidLink)?;
    tx.commit().await?;
    Ok(Json(
        json!({"data":{"updated":true,"enrollment":mfa::setup(enrollment)}}),
    ))
}
async fn sessions(State(db): State<Db>, h: HeaderMap) -> ApiResult {
    let token = cookie(&h)?;
    let (id, _, _) = actor(&db, &token).await?;
    let rows:Vec<Value>=sqlx::query_scalar("select jsonb_build_object('id',id,'created',created_at,'expires',expires,'current',token=$2) from auth.sessions where user_id=$1 and expires>now() order by created_at desc").bind(id).bind(token).fetch_all(&db).await?;
    Ok(Json(json!({"data":rows})))
}
async fn revoke(State(db): State<Db>, h: HeaderMap, Payload(b): Payload<Value>) -> ApiResult {
    origin(&h)?;
    let token = cookie(&h)?;
    let key = b["id"]
        .as_str()
        .and_then(|s| s.parse::<Uuid>().ok())
        .ok_or(Failure::InvalidRequest)?;
    let mut tx = db.begin().await?;
    lock_owner(&mut tx, &token).await?;
    let (id, _, _) = actor(&mut *tx, &token).await?;
    let deleted = sqlx::query("delete from auth.sessions where user_id=$1 and id=$2")
        .bind(id)
        .bind(key)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 1 {
        identity::event(&mut tx, Some(id), "session_revoked").await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"data":true})))
}
async fn logout(State(db): State<Db>, h: HeaderMap) -> Result<Response, Failure> {
    sign_out(db, h, false).await
}
async fn logout_all(State(db): State<Db>, h: HeaderMap) -> Result<Response, Failure> {
    sign_out(db, h, true).await
}
async fn sign_out(db: Db, h: HeaderMap, all: bool) -> Result<Response, Failure> {
    origin(&h)?;
    let token = session_cookie(&h, config().cookie)?;
    let mut tx = db.begin().await?;
    if all {
        let token = token.ok_or(Failure::SignInRequired)?;
        lock_owner(&mut tx, &token).await?;
        let (id, _, _) = actor(&mut *tx, &token).await?;
        sqlx::query("delete from auth.sessions where user_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        identity::event(&mut tx, Some(id), "logout_all").await?;
    } else if let Some(token) = token {
        lock_owner(&mut tx, &token).await?;
        if let Some(id) = sqlx::query_scalar::<_, Uuid>(
            "delete from auth.sessions where token=$1 returning user_id",
        )
        .bind(token)
        .fetch_optional(&mut *tx)
        .await?
        {
            identity::event(&mut tx, Some(id), "logout").await?;
        }
    }
    tx.commit().await?;
    Ok((
        [(header::SET_COOKIE, set_cookie("", 0))],
        Json(json!({"data":true})),
    )
        .into_response())
}
