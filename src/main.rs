use authrook::FactorKeys;
use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{env::var, net::SocketAddr, sync::OnceLock, time::Duration};
use uuid::Uuid;
mod admin;
mod deployment;
mod http;
mod mail;
mod monitor;
mod operator;
mod pages;
mod templates;

type Db = PgPool;
type ApiResult = Result<Json<Value>, Failure>;
mod error;
use error::Failure;

struct Config {
    origin: String,
    keys: FactorKeys,
    cookie: &'static str,
    mail: mail::MailKeys,
    pages: pages::Pages,
    peer_limit: i32,
}
static CONFIG: OnceLock<Config> = OnceLock::new();
fn config() -> &'static Config {
    CONFIG.get().expect("configured at startup")
}

fn validate_origin(value: &str) -> anyhow::Result<bool> {
    let url = url::Url::parse(value)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    // Keep alternate loopback spellings out of the external HTTPS profile.
    let reserved = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(url::Host::Ipv6(ip)) => {
            let ip = std::net::IpAddr::V6(ip).to_canonical();
            ip.is_loopback() || ip.is_unspecified()
        }
        Some(url::Host::Domain(host)) => {
            let host = host.trim_end_matches('.');
            host == "localhost" || host.ends_with(".localhost")
        }
        None => true,
    };
    anyhow::ensure!(
        url.origin().ascii_serialization() == value
            && (local || !reserved)
            && (url.scheme() == "https" || (local && url.scheme() == "http")),
        "Set PUBLIC_ORIGIN to the exact HTTPS origin or a loopback HTTP origin"
    );
    Ok(local)
}
fn load_config() -> anyhow::Result<Config> {
    let production = deployment::production()?;
    let origin = var("PUBLIC_ORIGIN")?;
    let local = validate_origin(&origin)?;
    anyhow::ensure!(
        local != production,
        "Development requires loopback. Set AUTHROOK_ENV=production for an external HTTPS origin"
    );
    let cookie = if origin.starts_with("https://") {
        "__Host-authrook="
    } else {
        "authrook="
    };
    let mfa = deployment::secret("AUTHROOK_KEY")?;
    let mail = deployment::secret("AUTHROOK_MAIL_KEY")?;
    Ok(Config {
        origin,
        pages: pages::Pages::load(production)?,
        keys: FactorKeys::parse_excluding(&mfa, production, &mail.split(',').collect::<Vec<_>>())?,
        cookie,
        mail: mail::MailKeys::parse(&mail, production)?,
        peer_limit: deployment::peer_limit(production)?,
    })
}
async fn ready(State(db): State<Db>) -> Result<&'static str, Failure> {
    authrook::policy(&db).await?;
    templates::check(&db, &config().pages).await?;
    sqlx::query("select id from auth.users limit 1")
        .execute(&db)
        .await?;
    config().keys.validate(&mut *db.acquire().await?).await?;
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
        if let Some(seconds) =
            authrook::retry_after(&db, "peer", &peer.ip().to_string(), config().peer_limit).await?
        {
            return Err(Failure::RateLimited(seconds));
        }
    }
    Ok(next.run(req).await)
}
async fn cleanup(db: Db) {
    loop {
        // Bound work per pass and catch up gradually after downtime.
        let result=sqlx::query("with challenges as (delete from auth.login_challenges where digest in (select digest from auth.login_challenges where expires<=now() order by expires limit 500)), expired_grants as (
            delete from auth.mfa_grants where user_id in (select user_id from auth.mfa_grants where expires<=now() order by expires limit 500) and expires<=now()),
            links as (delete from auth.links where digest in (select digest from auth.links where expires<=now() order by expires limit 500) and expires<=now()),
            limits as (delete from auth.limits where bucket in (select bucket from auth.limits where expires<=now() order by expires limit 500) and expires<=now())
            delete from auth.sessions where token in (select token from auth.sessions where expires<=now() order by expires limit 500) and expires<=now()")
            .execute(&db).await;
        if result.is_err() {
            eprintln!("Expired record cleanup failed")
        }
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}
enum Command {
    Serve,
    Migrate,
    Worker,
    MailStatus,
    Status,
    Verify,
    Activate(i32),
    Rotate(i64),
    AdminServe,
    AdminControl(String),
    BenchmarkPassword,
    HealthStatus,
    PolicyShow,
    PolicySet(operator::Patch),
    AuditHistory(Option<i64>),
    AccountHelp,
    Account(String, Uuid),
}

fn command() -> anyhow::Result<Command> {
    parse_command(std::env::args().skip(1))
}

fn parse_command(mut args: impl Iterator<Item = String>) -> anyhow::Result<Command> {
    let name = args.next().unwrap_or_else(|| "serve".into());
    if name == "policy-set" {
        return Ok(Command::PolicySet(operator::Patch::parse(args)?));
    }
    let (first, second) = (args.next(), args.next());
    anyhow::ensure!(args.next().is_none(), "Unexpected extra arguments");
    Ok(match (name.as_str(), first, second) {
        (
            "disable-user" | "reactivate-user" | "revoke-sessions" | "revoke-credentials",
            Some(id),
            None,
        ) => Command::Account(name, id.parse()?),
        ("delete-user", Some(id), Some(flag)) if flag == "--confirm-delete" => {
            Command::Account(name, id.parse()?)
        }
        ("admin-serve", None, None) => Command::AdminServe,
        ("admin-bootstrap" | "admin-recovery" | "admin-revoke", None, None) => {
            Command::AdminControl(name)
        }
        ("benchmark-password", None, None) => Command::BenchmarkPassword,
        ("health-status", None, None) => Command::HealthStatus,
        ("policy-show", None, None) => Command::PolicyShow,
        ("audit-history", cursor, None) => {
            let before = cursor.map(|s| s.parse::<i64>()).transpose()?;
            anyhow::ensure!(
                before.is_none_or(|id| id > 0),
                "Expected a positive event ID"
            );
            Command::AuditHistory(before)
        }
        ("account-help", None, None) => Command::AccountHelp,
        ("serve", None, None) => Command::Serve,
        ("migrate", None, None) => Command::Migrate,
        ("worker", None, None) => Command::Worker,
        ("mail-status", None, None) => Command::MailStatus,
        ("key-status", None, None) => Command::Status,
        ("verify-keys", None, None) => Command::Verify,
        ("activate-key", Some(id), None) => Command::Activate(id.parse()?),
        ("rotate-keys", size, None) => {
            Command::Rotate(size.map(|v| v.parse()).transpose()?.unwrap_or(100))
        }
        _ => anyhow::bail!(
            "Expected admin-serve, admin-bootstrap, admin-recovery, admin-revoke, health-status, policy-show, policy-set REVISION SETTING=VALUE..., audit-history [BEFORE_ID], benchmark-password, serve, worker, mail-status, migrate, key-status, verify-keys, activate-key ID, rotate-keys [BATCH_SIZE], disable-user UUID, reactivate-user UUID, revoke-sessions UUID, revoke-credentials UUID or delete-user UUID --confirm-delete"
        ),
    })
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cmd = command()?;
    if matches!(cmd, Command::BenchmarkPassword) {
        return authrook::benchmark_password().await;
    }
    if matches!(cmd, Command::AccountHelp) {
        println!(
            "disable-user UUID\nreactivate-user UUID\nrevoke-sessions UUID\nrevoke-credentials UUID\ndelete-user UUID --confirm-delete\npolicy-show\npolicy-set REVISION SETTING=VALUE...\naudit-history [BEFORE_ID]\nhealth-status\nadmin-bootstrap\nadmin-recovery\nadmin-revoke"
        );
        return Ok(());
    }
    if matches!(cmd, Command::Migrate) && deployment::production()? {
        // Catch misconfiguration before invalidating any old links.
        pages::Pages::load(true)?;
        anyhow::ensure!(
            !validate_origin(&var("PUBLIC_ORIGIN")?)?,
            "Expected production origin"
        );
    }
    if matches!(cmd, Command::Serve) {
        CONFIG
            .set(load_config()?)
            .ok()
            .expect("single initialization");
    }
    let production = deployment::production()?;
    let pool = PgPoolOptions::new()
        .max_connections(12)
        .acquire_timeout(Duration::from_secs(5));
    // A recently returned Core connection just completed a query. Avoid a second
    // round trip on each checkout. Probe idle connections before reusing them.
    let pool = if matches!(cmd, Command::Serve) {
        authrook::configure_password_slots(deployment::core_budget(
            "AUTHROOK_PASSWORD_CONCURRENCY",
            4,
            64,
        )? as usize)?;
        pool.max_connections(deployment::core_budget(
            "AUTHROOK_DB_MAX_CONNECTIONS",
            12,
            256,
        )?)
        .acquire_timeout(Duration::from_secs(1))
        .test_before_acquire(false)
        .before_acquire(|connection, metadata| {
            Box::pin(async move {
                if metadata.idle_for >= Duration::from_secs(5) {
                    sqlx::Connection::ping(connection).await?;
                }
                Ok(true)
            })
        })
    } else {
        pool
    };
    let db = pool.connect_with(deployment::database(production)?).await?;
    if production {
        deployment::check_role(&db, &cmd).await?;
    }
    match cmd {
        Command::Migrate => {
            sqlx::migrate!().run(&db).await?;
            return Ok(());
        }
        Command::AdminServe => return admin::serve(db, production).await,
        Command::AdminControl(action) => return admin::control(&db, &action).await,
        Command::HealthStatus => {
            let health: Value = sqlx::query_scalar("select auth.service_health()")
                .fetch_one(&db)
                .await?;
            println!("{health}");
            return Ok(());
        }
        Command::PolicyShow => return operator::show(&db).await,
        Command::PolicySet(patch) => return patch.apply(&db).await,
        Command::AuditHistory(before) => return operator::history(&db, before).await,
        Command::Account(operation, id) => {
            let receipt: Option<i64> = sqlx::query_scalar("select auth.manage_account($1,$2)")
                .bind(id)
                .bind(&operation)
                .fetch_one(&db)
                .await?;
            match receipt {
                None => anyhow::bail!("Account not found"),
                Some(0) => println!("operation={operation} unchanged"),
                Some(event) => println!("operation={operation} event={event}"),
            }
            return Ok(());
        }
        Command::Worker => return mail::worker(db, production).await,
        Command::MailStatus => return mail::status(&db).await,
        Command::Serve => config().keys.register(&db).await?,
        _ => {
            let keys = FactorKeys::parse(&deployment::secret("AUTHROOK_KEY")?, production)?;
            match cmd {
                Command::Activate(id) => keys.activate(&db, id).await?,
                Command::Verify => return keys.verify(&db).await,
                Command::Rotate(size) => {
                    println!("rotated={}", keys.rotate_batch(&db, size).await?);
                    return Ok(());
                }
                _ => {}
            }
            return keys.status(&db).await;
        }
    }
    tokio::spawn(cleanup(db.clone()));
    tokio::spawn(monitor::run(db.clone()));
    tokio::spawn(mail::requested_resets(db.clone()));
    let app = Router::new()
        .route("/health/live", get(|| async { "ok" }))
        .route("/health/ready", get(ready))
        .merge(http::routes(db.clone()))
        .layer(middleware::from_fn(monitor::request))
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
async fn test_database(
    exercise: impl AsyncFnOnce(&Db) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let opts: sqlx::postgres::PgConnectOptions = var("TEST_DATABASE_URL")?.parse()?;
    let root = PgPool::connect_with(opts.clone()).await?;
    let name = format!("test_{}", u64::from_be_bytes(authrook::random()));
    sqlx::query(&format!("create database {name}"))
        .execute(&root)
        .await?;
    let db = PgPool::connect_with(opts.database(&name)).await?;
    let result = tokio::time::timeout(Duration::from_secs(30), exercise(&db)).await;
    db.close().await;
    // A detached backend can outlive pool shutdown. Only target the random
    // database created above, never the database in TEST_DATABASE_URL.
    sqlx::query(&format!("drop database {name} with (force)"))
        .execute(&root)
        .await?;
    result?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn teardown_disconnects_a_lingering_test_backend() -> anyhow::Result<()> {
        use sqlx::Connection;

        let mut backend = None;
        test_database(async |db| {
            backend = Some(db.acquire().await?.detach());
            Ok(())
        })
        .await?;
        assert!(backend.unwrap().ping().await.is_err());
        Ok(())
    }

    #[test]
    fn account_commands_require_a_uuid_and_explicit_deletion() {
        let parse = |args: &[&str]| parse_command(args.iter().map(|s| s.to_string()));
        let id = "e8287c46-5c34-456f-8afb-7f155924a997";
        for op in [
            "disable-user",
            "reactivate-user",
            "revoke-sessions",
            "revoke-credentials",
        ] {
            assert!(matches!(parse(&[op, id]), Ok(Command::Account(_, _))));
            assert!(parse(&[op, "user@example.test"]).is_err());
            assert!(parse(&[op, id, "extra"]).is_err());
        }
        assert!(parse(&["delete-user", id]).is_err());
        assert!(parse(&["delete-user", id, "--confirm"]).is_err());
        assert!(parse(&["delete-user", id, "--confirm-delete", "extra"]).is_err());
        assert!(matches!(
            parse(&["delete-user", id, "--confirm-delete"]),
            Ok(Command::Account(_, _))
        ));
    }

    #[test]
    fn canonical_origins() {
        assert!(validate_origin("https://login.example.org").is_ok());
        assert!(validate_origin("http://localhost:8080").unwrap());
        for bad in [
            "http://example.org",
            "https://example.org/redirect",
            "http://localhost.attacker.example",
            "https://127.0.0.2",
            "https://[::1]",
            "https://0.0.0.0",
            "https://login.localhost",
            "https://user@example.org",
        ] {
            assert!(validate_origin(bad).is_err());
        }
    }
}
