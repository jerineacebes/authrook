use super::*;
use axum::{extract::DefaultBodyLimit, http::header, response::Html};

use ferrulatch as identity;
use serde::Deserialize;

const DENIED: Failure = Failure(StatusCode::UNAUTHORIZED, "Sign in required");
const INVALID: Failure = Failure(
    StatusCode::UNAUTHORIZED,
    "Incorrect email, password or authentication code.",
);
const BUSY: Failure = Failure(
    StatusCode::TOO_MANY_REQUESTS,
    "Too many attempts. Try again later.",
);
const BAD_LINK: Failure = Failure(
    StatusCode::BAD_REQUEST,
    "Invalid or expired link. Request another email.",
);

impl From<anyhow::Error> for Failure {
    fn from(_: anyhow::Error) -> Self {
        Failure(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Authentication unavailable",
        )
    }
}

pub fn routes() -> Router<Db> {
    Router::new()
        .route("/api/auth/me",get(me))
        .route("/api/auth/form.js",get(||async{([(header::CONTENT_TYPE,"text/javascript")],include_str!("form.js"))}))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/logout-all", post(logout_all))
        .route("/api/auth/signup", post(signup))
        .route("/api/auth/forgot-password", post(forgot))
        .route("/api/auth/verify", get(form).post(verify))
        .route("/api/auth/reset-password", get(form).post(reset))
        .route("/api/auth/sessions", get(sessions))
        .route("/api/auth/revoke", post(revoke))
        .layer(DefaultBodyLimit::max(4096))
        .layer(axum::middleware::map_response(
            |mut r: Response| async move {
                r.headers_mut().insert(
                    header::CACHE_CONTROL,
                    header::HeaderValue::from_static("no-store"),
                );
                r.headers_mut().insert(header::CONTENT_SECURITY_POLICY,header::HeaderValue::from_static("default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"));
                r.headers_mut().insert(header::REFERRER_POLICY,header::HeaderValue::from_static("no-referrer"));
                r.headers_mut().insert(header::X_CONTENT_TYPE_OPTIONS,header::HeaderValue::from_static("nosniff"));
                r
            },
        ))
}
async fn form() -> Html<&'static str> {
    Html(include_str!("form.html"))
}
fn cookie(h: &HeaderMap) -> Result<String, Failure> {
    let value = h
        .get("cookie")
        .and_then(|s| s.to_str().ok())
        .and_then(|s| {
            s.split(';')
                .find_map(|v| v.trim().strip_prefix(config().cookie))
        })
        .ok_or(DENIED)?;
    Ok(identity::digest(value))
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
    if h.get("origin")
        .and_then(|s| s.to_str().ok())
        .is_some_and(|s| config().origin == s)
    {
        Ok(())
    } else {
        Err(Failure(StatusCode::FORBIDDEN, "Invalid origin"))
    }
}
async fn actor(db: &Db, h: &HeaderMap) -> Result<(Uuid, String), Failure> {
    sqlx::query_as("select u.id,u.email from auth.sessions s join auth.users u on u.id=s.user_id
 where s.token=$1 and s.expires>now() and u.disabled_at is null and u.verified_at is not null and s.mfa")
 .bind(cookie(h)?).fetch_optional(db).await?.ok_or(DENIED)
}
async fn me(State(db): State<Db>, h: HeaderMap) -> ApiResult {
    let (id, email) = actor(&db, &h).await?;
    Ok(Json(json!({"data":{"id":id,"email":email,"mfa":true}})))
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
    if !identity::allow(db, scope, email, max).await? {
        return Err(BUSY);
    }
    Ok(())
}
fn address(email: &str) -> Result<String, Failure> {
    let email = email.trim().to_ascii_lowercase();
    require(
        email.is_ascii() && email.len() <= 254 && email.parse::<lettre::Address>().is_ok(),
        "Enter a valid email address.",
    )?;
    Ok(email)
}
async fn link(db: Db, h: HeaderMap, b: Input, purpose: &'static str) -> ApiResult {
    let email = address(&b.email)?;
    limit(&db, &h, "mail", &email, 5).await?;
    let value = identity::issue_link(&db, &email, purpose).await?;
    if let Some(value) = value {
        let path = if purpose == "signup" {
            "verify"
        } else {
            "reset-password"
        };
        let body = format!(
            "Use this link to set your password within 15 minutes. If you did not request this, ignore this message.\n\n{}/api/auth/{path}#{value}",
            config().origin
        );
        tokio::spawn(async move {
            if mail::send(email, body).await.is_err() {
                eprintln!("Authentication email delivery failed")
            }
        });
    }
    Ok(Json(json!({"data":{"accepted":true}})))
}
async fn signup(State(db): State<Db>, h: HeaderMap, Json(b): Json<Input>) -> ApiResult {
    link(db, h, b, "signup").await
}
async fn forgot(State(db): State<Db>, h: HeaderMap, Json(b): Json<Input>) -> ApiResult {
    link(db, h, b, "reset").await
}
async fn complete(db: Db, h: HeaderMap, b: Input, purpose: &str) -> ApiResult {
    limit(&db, &h, "redeem", &b.token, 8).await?;
    require(
        identity::valid_password(&b.password),
        "Use at least 15 characters and at most 512 bytes.",
    )?;
    let valid: bool = sqlx::query_scalar(
        "select exists(select from auth.links where digest=$1 and purpose=$2 and expires>now())",
    )
    .bind(identity::digest(&b.token))
    .bind(purpose)
    .fetch_one(&db)
    .await?;
    if !valid {
        return Err(BAD_LINK);
    }
    let hash = identity::hash_password(b.password)
        .await
        .map_err(|_| BUSY)?;
    let mut tx = db.begin().await?;
    identity::redeem(&mut tx, &b.token, purpose, hash)
        .await
        .map_err(|_| BAD_LINK)?;

    tx.commit().await?;
    Ok(Json(json!({"data":{"updated":true}})))
}
async fn verify(State(db): State<Db>, h: HeaderMap, Json(b): Json<Input>) -> ApiResult {
    complete(db, h, b, "signup").await
}
async fn reset(State(db): State<Db>, h: HeaderMap, Json(b): Json<Input>) -> ApiResult {
    complete(db, h, b, "reset").await
}

async fn login(
    State(db): State<Db>,
    h: HeaderMap,
    Json(b): Json<Input>,
) -> Result<Response, Failure> {
    let email = address(&b.email)?;
    limit(&db, &h, "login", &email, 12).await?;
    let proof = identity::verify_password(&db, email, b.password)
        .await
        .map_err(|_| BUSY)?;
    let mut tx = db.begin().await?;
    let Some(proof) = proof else {
        identity::event(&mut tx, None, "login_failed").await?;
        tx.commit().await?;
        return Err(INVALID);
    };
    let id = identity::authenticate(&mut tx, proof)
        .await
        .map_err(|_| INVALID)?;
    let codes;
    {
        use identity::Factor;
        match identity::second_factor(&mut tx, id, &config().key, b.code.trim()).await? {
            Factor::Enroll(secret) => {
                tx.commit().await?;
                return Ok(Json(json!({"data":{"mfa":true,"secret":secret}})).into_response());
            }
            Factor::Required => return Ok(Json(json!({"data":{"mfa":true}})).into_response()),
            Factor::Rejected => {
                identity::event(&mut tx, Some(id), "factor_failed").await?;
                tx.commit().await?;
                return Err(INVALID);
            }
            Factor::Verified(values) => codes = values,
        }
    }
    let token = identity::session(&mut tx, id, true, 7200).await?;
    tx.commit().await?;
    Ok((
        [(header::SET_COOKIE, set_cookie(&token, 7200))],
        Json(json!({"data":{"signedIn":true,"codes":codes}})),
    )
        .into_response())
}
async fn sessions(State(db): State<Db>, h: HeaderMap) -> ApiResult {
    let (id, _) = actor(&db, &h).await?;
    let rows:Vec<Value>=sqlx::query_scalar("select jsonb_build_object('id',id,'created',created_at,'expires',expires,'current',token=$2) from auth.sessions where user_id=$1 and expires>now() order by created_at desc").bind(id).bind(cookie(&h)?).fetch_all(&db).await?;
    Ok(Json(json!({"data":rows})))
}
async fn revoke(State(db): State<Db>, h: HeaderMap, Json(b): Json<Value>) -> ApiResult {
    origin(&h)?;
    let (id, _) = actor(&db, &h).await?;
    let key = b["id"]
        .as_str()
        .and_then(|s| s.parse::<Uuid>().ok())
        .ok_or(DENIED)?;
    sqlx::query("delete from auth.sessions where user_id=$1 and id=$2")
        .bind(id)
        .bind(key)
        .execute(&db)
        .await?;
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
    let mut tx = db.begin().await?;
    if all {
        let (id, _) = actor(&db, &h).await?;
        sqlx::query("delete from auth.sessions where user_id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        identity::event(&mut tx, Some(id), "logout_all").await?;
    } else if let Ok(token) = cookie(&h) {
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
