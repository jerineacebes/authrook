use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{env::var, net::SocketAddr, sync::OnceLock, time::Duration};
use uuid::Uuid;
mod http;
mod mail;

type Db = PgPool;
type ApiResult = Result<Json<Value>, Failure>;
struct Failure(StatusCode, &'static str);
impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"message":self.1}))).into_response()
    }
}
impl From<sqlx::Error> for Failure {
    fn from(_: sqlx::Error) -> Self {
        Self(StatusCode::SERVICE_UNAVAILABLE, "Database unavailable")
    }
}
fn require(ok: bool, message: &'static str) -> Result<(), Failure> {
    if ok {
        Ok(())
    } else {
        Err(Failure(StatusCode::BAD_REQUEST, message))
    }
}

struct Config {
    origin: String,
    key: [u8; 32],
    cookie: &'static str,
    mail: mail::Sender,
}
static CONFIG: OnceLock<Config> = OnceLock::new();
fn config() -> &'static Config {
    CONFIG.get().expect("configured at startup")
}

fn validate_origin(value: &str) -> anyhow::Result<bool> {
    let url = url::Url::parse(value)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    anyhow::ensure!(
        url.origin().ascii_serialization() == value
            && (url.scheme() == "https" || (local && url.scheme() == "http")),
        "Set PUBLIC_ORIGIN to the exact HTTPS origin or a loopback HTTP origin"
    );
    Ok(local)
}
fn load_config() -> anyhow::Result<Config> {
    let origin = var("PUBLIC_ORIGIN")?;
    let local = validate_origin(&origin)?;
    let cookie = if origin.starts_with("https://") {
        "__Host-ferrulatch="
    } else {
        "ferrulatch="
    };
    let key = URL_SAFE_NO_PAD
        .decode(var("FERRULATCH_KEY")?)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| {
            anyhow::anyhow!("FERRULATCH_KEY must be 32 random bytes in unpadded base64url")
        })?;
    Ok(Config {
        origin,
        key,
        cookie,
        mail: mail::Sender::new(local)?,
    })
}
async fn ready(State(db): State<Db>) -> Result<&'static str, Failure> {
    sqlx::query("select id from auth.users limit 1")
        .execute(&db)
        .await?;
    Ok("ready")
}
async fn protect(
    State(db): State<Db>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Result<Response, Failure> {
    if req.method() == Method::POST {
        http::origin(req.headers())?;
        // Do not trust caller-supplied forwarding headers.
        if !ferrulatch::allow(&db, "peer", &peer.ip().to_string(), 150).await? {
            return Err(Failure(StatusCode::TOO_MANY_REQUESTS, "Try again later"));
        }
    }
    Ok(next.run(req).await)
}
async fn cleanup(db: Db) {
    loop {
        if sqlx::query("with links as (delete from auth.links where expires<=now()), limits as (delete from auth.limits where expires<=now()) delete from auth.sessions where expires<=now()").execute(&db).await.is_err(){eprintln!("Expired record cleanup failed")}
        tokio::time::sleep(Duration::from_secs(300)).await;
    }
}
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cmd = std::env::args().nth(1).unwrap_or_else(|| "serve".into());
    anyhow::ensure!(
        matches!(cmd.as_str(), "serve" | "migrate"),
        "Expected serve or migrate"
    );
    if cmd == "serve" {
        CONFIG
            .set(load_config()?)
            .ok()
            .expect("single initialization");
    }
    let db = PgPoolOptions::new()
        .max_connections(12)
        .connect(&var("DATABASE_URL")?)
        .await?;
    if cmd == "migrate" {
        sqlx::migrate!().run(&db).await?;
        return Ok(());
    }
    tokio::spawn(cleanup(db.clone()));
    let app = Router::new()
        .route("/health/live", get(|| async { "ok" }))
        .route("/health/ready", get(ready))
        .merge(http::routes().layer(middleware::from_fn_with_state(db.clone(), protect)))
        .with_state(db);
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_origins() {
        assert!(validate_origin("https://login.example.org").is_ok());
        assert!(validate_origin("http://localhost:8080").unwrap());
        for bad in [
            "http://example.org",
            "https://example.org/redirect",
            "http://localhost.attacker.example",
            "https://user@example.org",
        ] {
            assert!(validate_origin(bad).is_err());
        }
    }
}
