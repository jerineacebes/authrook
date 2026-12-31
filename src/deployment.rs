use anyhow::{Context, Result, ensure};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgSslMode},
};
use std::{env, fs};

// Resolve each logical option exactly once, including empty assignments.
// Non-product settings (DATABASE_URL, SMTP_PASSWORD, ...) have no aliases.
fn lookup(name: &str) -> Result<Option<std::ffi::OsString>> {
    let original = env::var_os(name);
    let alias = name
        .strip_prefix("FERRULATCH_")
        .and_then(|suffix| env::var_os(format!("AUTHROOK_{suffix}")));
    ensure!(
        original.is_none() || alias.is_none(),
        "Set exactly one spelling of {name}"
    );
    Ok(original.or(alias))
}

pub fn setting(name: &str) -> Result<Option<String>> {
    lookup(name)?
        .map(|v| {
            v.into_string()
                .map_err(|_| anyhow::anyhow!("Invalid {name}"))
        })
        .transpose()
}

pub fn validate_aliases() -> Result<()> {
    for suffix in [
        "ENV",
        "IMAGE",
        "APP_DIR",
        "SECRET_DIR",
        "VERIFY_PATH",
        "RESET_PATH",
        "VERIFY_ALTERNATES",
        "RESET_ALTERNATES",
    ] {
        setting(&format!("FERRULATCH_{suffix}"))?;
    }
    for suffix in ["KEY", "MAIL_KEY", "ADMIN_KEY"] {
        let key = format!("FERRULATCH_{suffix}");
        let direct = lookup(&key)?;
        let file = lookup(&format!("{key}_FILE"))?;
        ensure!(
            direct.is_none() || file.is_none(),
            "Set exactly one of {key} or its file"
        );
    }
    authrook_cookies()?;
    Ok(())
}

pub fn authrook_cookies() -> Result<bool> {
    match setting("FERRULATCH_COOKIE_PROFILE")?.as_deref() {
        None | Some("ferrulatch") => Ok(false),
        Some("authrook") => Ok(true),
        _ => anyhow::bail!("Cookie profile must be ferrulatch or authrook"),
    }
}

pub fn production() -> Result<bool> {
    match setting("FERRULATCH_ENV")?.as_deref() {
        Some("production") => Ok(true),
        Some("development") | None => Ok(false),
        _ => anyhow::bail!("FERRULATCH_ENV must be development or production"),
    }
}

// Never include the file path, secret or parser input in startup errors.
pub fn secret(name: &str) -> Result<String> {
    let file = format!("{name}_FILE");
    let value = match (lookup(name)?, lookup(&file)?) {
        (Some(value), None) => value
            .into_string()
            .map_err(|_| anyhow::anyhow!("Invalid {name}"))?,
        (None, Some(path)) => fs::read_to_string(path)
            .with_context(|| format!("Cannot read {file}"))?
            .trim_end_matches(['\r', '\n'])
            .to_owned(),
        _ => anyhow::bail!("Set exactly one of {name} or {file}"),
    };
    ensure!(
        !value.trim().is_empty() && !value.contains(['\r', '\n']),
        "Invalid {name}"
    );
    Ok(value)
}

pub fn peer_limit(production: bool) -> Result<i32> {
    let limit = match env::var("PEER_POST_LIMIT") {
        Err(env::VarError::NotPresent) => 150,
        value => value?.parse::<i32>().context("Invalid PEER_POST_LIMIT")?,
    };
    ensure!(
        limit > 0 && (production || limit <= 150),
        "PEER_POST_LIMIT must be positive and cannot exceed 150 in development"
    );
    Ok(limit)
}

fn production_url(raw: &str) -> Result<()> {
    let url = url::Url::parse(raw).map_err(|_| anyhow::anyhow!("Invalid DATABASE_URL"))?;
    ensure!(
        matches!(url.scheme(), "postgres" | "postgresql")
            && url.host_str().is_some_and(|h| !h.contains('%'))
            && !matches!(url.username(), "" | "postgres")
            // A percent escape contributes one credential byte, not three.
            && url.password().is_some_and(|p| p.len().saturating_sub(2 * p.matches('%').count()) >= 16)
            && url.path().len() > 1
            && url.fragment().is_none()
            && matches!(url.query(), None | Some("sslmode=verify-full")),
        "Production requires a PostgreSQL TCP URL with a dedicated role, password (16+ bytes), database and no options except sslmode=verify-full"
    );
    Ok(())
}

pub fn database(production: bool) -> Result<PgConnectOptions> {
    let raw = secret("DATABASE_URL")?;
    if production {
        production_url(&raw)?;
    }
    let mut options = raw
        .parse::<PgConnectOptions>()
        .map_err(|_| anyhow::anyhow!("Invalid DATABASE_URL"))?;
    if production {
        ensure!(
            options.get_socket().is_none(),
            "Production requires PostgreSQL over TLS"
        );
        options = options.ssl_mode(PgSslMode::VerifyFull);
        if let Some(path) = env::var_os("DATABASE_CA_FILE") {
            options = options.ssl_root_cert(std::path::PathBuf::from(path));
        }
    }
    Ok(options)
}

fn is_operator(cmd: &super::Command) -> bool {
    use super::Command::*;
    matches!(
        cmd,
        HealthStatus | Account(..) | PolicySet(_) | PolicyShow | AuditHistory(_) | AdminControl(_)
    )
}

pub(super) async fn check_role(db: &PgPool, cmd: &super::Command) -> Result<()> {
    let safe: bool = sqlx::query_scalar(
        "select not (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)
         and exists (select from pg_stat_ssl where pid=pg_backend_pid() and ssl)
         from pg_roles where rolname=current_user",
    )
    .fetch_one(db)
    .await?;
    ensure!(
        safe,
        "Production requires TLS and an unprivileged PostgreSQL login"
    );
    if matches!(cmd, super::Command::AdminServe) {
        let isolated: bool = sqlx::query_scalar(
            "select
             not has_database_privilege(current_database(),'CREATE,TEMP')
             and not has_schema_privilege('public','CREATE')
             and not has_schema_privilege('auth','USAGE,CREATE')
             and not has_schema_privilege('studio','CREATE')
             and has_schema_privilege('studio','USAGE')
             and has_function_privilege('studio.record_event(text)','EXECUTE')
             and has_function_privilege('studio.users_page(uuid,integer,uuid,text)','EXECUTE')
             and has_function_privilege('studio.sessions_page(uuid,integer,uuid)','EXECUTE')
             and has_function_privilege('studio.change_account(uuid,bigint,text,uuid)','EXECUTE')
             and has_function_privilege('studio.change_policy(bigint,boolean,integer,integer,integer)','EXECUTE')
             and has_function_privilege('studio.view_policy()','EXECUTE')
             and has_function_privilege('studio.filtered_history(bigint,bigint,text,text,text,uuid,integer)','EXECUTE')
             and has_function_privilege('studio.mail_report()','EXECUTE')
             and has_function_privilege('studio.health()','EXECUTE')
             and has_function_privilege('studio.overview()','EXECUTE')
             and has_function_privilege('studio.email_settings()','EXECUTE')
             and has_function_privilege('studio.save_email(text,bigint,text,text,text)','EXECUTE')
             and has_function_privilege('studio.request_test(text,bigint)','EXECUTE')
             and not has_function_privilege('studio.control(text,text)','EXECUTE')
             and not has_table_privilege('studio.tickets','INSERT,UPDATE')
             and has_column_privilege('studio.owner','sealed','UPDATE')
             and has_column_privilege('studio.sessions','digest','INSERT')",
        )
        .fetch_one(db)
        .await?;
        ensure!(isolated, "Invalid Studio permissions");
        return Ok(());
    }
    if !matches!(cmd, super::Command::Migrate) {
        let (account,policy,history):(bool,bool,bool) = sqlx::query_as(
            "select has_function_privilege('auth.manage_account(uuid,text)','EXECUTE'),
             has_function_privilege('auth.update_policy(bigint,boolean,integer,integer,integer)','EXECUTE'),
             has_function_privilege('auth.audit_history(bigint)','EXECUTE')",
        )
        .fetch_one(db)
        .await?;
        ensure!(
            [account, policy, history]
                .iter()
                .all(|&allowed| allowed == is_operator(cmd)),
            "Invalid account operator permissions"
        );
    }
    if !matches!(cmd, super::Command::Migrate) && !is_operator(cmd) {
        let separated: bool =
            sqlx::query_scalar("select not has_schema_privilege('studio','USAGE,CREATE')")
                .fetch_one(db)
                .await?;
        ensure!(separated, "Unexpected Studio access");
    }
    if is_operator(cmd) {
        let restricted: bool = sqlx::query_scalar(
            "select not has_database_privilege(current_database(), 'CREATE,TEMP')
             and not has_schema_privilege('public','CREATE')
             and not has_schema_privilege('auth','CREATE')
             and not has_schema_privilege('studio','CREATE')
             and has_function_privilege('studio.control(text,text)','EXECUTE')
             and not has_function_privilege('studio.record_event(text)','EXECUTE')
             and not exists(select from pg_class where relnamespace in ('auth'::regnamespace,'studio'::regnamespace)
                and relkind in ('r','v','p') and (
                    has_any_column_privilege(oid,'SELECT,INSERT,UPDATE,REFERENCES')
                    or has_table_privilege(oid,'DELETE,TRUNCATE,TRIGGER')))",
        )
        .fetch_one(db)
        .await?;
        ensure!(restricted, "Invalid account operator permissions");
    } else if matches!(cmd, super::Command::Serve) {
        let restricted: bool = sqlx::query_scalar(
            "select not has_database_privilege(current_database(), 'CREATE,TEMP')
             and not has_schema_privilege('public','CREATE')
             and not has_schema_privilege('auth','CREATE')
             and not has_any_column_privilege('auth.events','SELECT,UPDATE')
             and not has_table_privilege('auth.events','DELETE,TRUNCATE')
             and not has_column_privilege('auth.factor_writer','key_id','UPDATE')
             and not has_column_privilege('auth.factors','sealed','UPDATE')
             and has_table_privilege('auth.mfa_grants','INSERT')
             and has_table_privilege('auth.mail_outbox','INSERT')
             and not has_any_column_privilege('auth.events','INSERT')
             and not has_any_column_privilege('auth.policy','INSERT,UPDATE')
             and not has_table_privilege('auth.policy','DELETE,TRUNCATE')
             and has_function_privilege('auth.record_event(uuid,text)','EXECUTE')
             and has_function_privilege('auth.read_policy()','EXECUTE')
             and has_function_privilege('auth.core_heartbeat(integer,integer,bigint)','EXECUTE')
             and has_table_privilege('auth.email_settings','SELECT')
             and not has_any_column_privilege('auth.email_settings','UPDATE,INSERT')
             and has_table_privilege('auth.reset_requests','DELETE')
             and has_table_privilege('auth.reset_requests','SELECT')
             and has_column_privilege('auth.users','id','SELECT')
             and has_column_privilege('auth.users','auth_epoch','SELECT')
             and not has_column_privilege('auth.users','disabled_at','UPDATE')
             and not has_column_privilege('auth.users','auth_epoch','UPDATE')
             and not has_table_privilege('auth.users','DELETE,TRUNCATE')
             and has_table_privilege('auth.sessions','DELETE')
             and has_column_privilege('auth.limits','attempts','UPDATE')",
        )
        .fetch_one(db)
        .await?;
        ensure!(
            restricted,
            "Invalid runtime permissions. Apply the production grants and use the runtime login"
        );
    } else if matches!(cmd, super::Command::Worker | super::Command::MailStatus) {
        let restricted: bool = sqlx::query_scalar(
            "select not has_database_privilege(current_database(), 'CREATE,TEMP')
             and not has_schema_privilege('auth','CREATE')
             and not has_any_column_privilege('auth.passwords','SELECT,UPDATE')
             and not has_any_column_privilege('auth.sessions','SELECT,INSERT')
             and not has_any_column_privilege('auth.factors','SELECT,UPDATE')
             and not has_any_column_privilege('auth.mfa_grants','SELECT,INSERT,UPDATE')
             and not has_table_privilege('auth.mail_outbox','INSERT')
             and has_function_privilege('auth.worker_heartbeat(bigint)','EXECUTE')
             and has_function_privilege('auth.take_test()','EXECUTE')
             and has_function_privilege('auth.observe_relay(boolean)','EXECUTE')
             and has_function_privilege('auth.report_relay(uuid,text)','EXECUTE')
             and has_table_privilege('auth.deliverable_links','SELECT')
             and has_column_privilege('auth.mail_outbox','lease','UPDATE')",
        )
        .fetch_one(db)
        .await?;
        ensure!(restricted, "Invalid worker permissions");
    } else if !matches!(cmd, super::Command::Migrate) {
        let restricted: bool = sqlx::query_scalar(
            "select not has_database_privilege(current_database(), 'CREATE,TEMP')
             and not has_schema_privilege('auth','CREATE')
             and not has_any_column_privilege('auth.passwords','SELECT,UPDATE')
             and not has_any_column_privilege('auth.sessions','SELECT,INSERT')
             and has_column_privilege('auth.factor_writer','key_id','UPDATE')
             and has_column_privilege('auth.factors','sealed','UPDATE')",
        )
        .fetch_one(db)
        .await?;
        ensure!(restricted, "Invalid key rotation permissions");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_rejects_ambiguous_or_weak_database_urls() {
        let base = "postgres://app:0123456789abcdef@db/auth";
        assert!(production_url(base).is_ok());
        assert!(production_url(&format!("{base}?sslmode=verify-full")).is_ok());
        for option in [
            "sslmode=disable",
            "sslmode=require",
            "sslmode=verify-full&sslmode=prefer",
            "host=/tmp",
        ] {
            assert!(production_url(&format!("{base}?{option}")).is_err());
        }
        for bad in [
            "postgres://app@db/auth",
            "postgres://app:password@db/auth",
            "postgres://app:%61%62%63%64%65%66@db/auth",
            "postgres://postgres:0123456789abcdef@db/auth",
            "postgres://app:0123456789abcdef@%2Ftmp/auth",
        ] {
            assert!(production_url(bad).is_err());
        }
    }
}
