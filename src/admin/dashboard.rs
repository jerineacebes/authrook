//! The private listener serves only this fixed, secret-free bundle.
use super::*;

pub(super) const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

pub(super) fn routes() -> Router<Arc<Admin>> {
    const FILES: &[(&str, &str, &[u8])] = &[
        (
            "/",
            "text/html; charset=utf-8",
            include_bytes!("dashboard/index.html"),
        ),
        (
            "/studio.css",
            "text/css",
            include_bytes!("dashboard/studio.css"),
        ),
        (
            "/studio.mjs",
            "text/javascript",
            include_bytes!("dashboard/studio.mjs"),
        ),
        (
            "/accounts.mjs",
            "text/javascript",
            include_bytes!("dashboard/accounts.mjs"),
        ),
        (
            "/settings.mjs",
            "text/javascript",
            include_bytes!("dashboard/settings.mjs"),
        ),
        (
            "/monitoring.mjs",
            "text/javascript",
            include_bytes!("dashboard/monitoring.mjs"),
        ),
        (
            "/views.mjs",
            "text/javascript",
            include_bytes!("dashboard/views.mjs"),
        ),
        (
            "/favicon.svg",
            "image/svg+xml",
            include_bytes!("../../brand/favicon.svg"),
        ),
        (
            "/authrook-black.svg",
            "image/svg+xml",
            include_bytes!("../../brand/authrook-black.svg"),
        ),
        (
            "/authrook-white.svg",
            "image/svg+xml",
            include_bytes!("../../brand/authrook-white.svg"),
        ),
        (
            "/authrook-r-black.svg",
            "image/svg+xml",
            include_bytes!("../../brand/authrook-r-black.svg"),
        ),
        (
            "/authrook-r-white.svg",
            "image/svg+xml",
            include_bytes!("../../brand/authrook-r-white.svg"),
        ),
        (
            "/geist.woff2",
            "font/woff2",
            include_bytes!("dashboard/geist.woff2"),
        ),
        (
            "/Geist-LICENSE.txt",
            "text/plain",
            include_bytes!("dashboard/Geist-LICENSE.txt"),
        ),
    ];
    let mut router = Router::new();
    for &(path, mime, bytes) in FILES {
        router = router.route(
            path,
            get(move || async move { ([(header::CONTENT_TYPE, mime)], bytes) }),
        );
    }
    router
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn overview_includes_empty_hours_and_excludes_expired_and_admin_activity()
    -> anyhow::Result<()> {
        test_database(async |db| {
            sqlx::migrate!().run(db).await?;
            let mut tx = db.begin().await?;
            sqlx::raw_sql(
                "insert into auth.users(email) values ('private@example.test');
                insert into auth.sessions(token,user_id,expires)
                    select 'old',id,now()-interval '1 minute' from auth.users;
                insert into auth.sessions(token,user_id,expires)
                    select 'current',id,now()+interval '1 hour' from auth.users;
                insert into auth.events(event,created_at) values
                    ('login',now()),('admin_login',now()),('login_failed',now()),
                    ('factor_failed',now()),('login_limited',now()),
                    ('login',now()-interval '25 hours')",
            )
            .execute(&mut *tx)
            .await?;
            let report: Value = sqlx::query_scalar("select studio.overview()")
                .fetch_one(&mut *tx)
                .await?;
            let summary: Value = sqlx::query_scalar(management::DASHBOARD)
                .fetch_one(&mut *tx)
                .await?;
            assert_eq!(summary["overview"], report);
            assert_eq!(summary["audit"]["items"].as_array().unwrap().len(), 4);
            assert_eq!(summary["health"].as_object().unwrap().len(), 3);
            assert!(!summary.to_string().contains("private"));
            let (user, sessions): (Value, Vec<Value>) = sqlx::query_as(management::PROFILE)
                .bind(None::<Uuid>)
                .bind("private@example.test")
                .bind(None::<Uuid>)
                .fetch_one(&mut *tx)
                .await?;
            assert_eq!(sessions.len(), 1);
            assert_eq!(sessions[0]["userId"], user["id"]);
            let (_, next): (Value, Vec<Value>) = sqlx::query_as(management::PROFILE)
                .bind(Uuid::parse_str(user["id"].as_str().unwrap())?)
                .bind(None::<String>)
                .bind(Uuid::parse_str(sessions[0]["id"].as_str().unwrap())?)
                .fetch_one(&mut *tx)
                .await?;
            assert!(next.is_empty());
            assert_eq!(report["users"], 1);
            assert_eq!(report["sessions"], 1);
            assert_eq!(report["mfa"], 0);
            let hours = report["hours"].as_array().unwrap();
            assert_eq!(hours.len(), 24);
            assert_eq!(
                hours
                    .iter()
                    .map(|v| v["success"].as_u64().unwrap())
                    .sum::<u64>(),
                1
            );
            assert_eq!(
                hours
                    .iter()
                    .map(|v| v["denied"].as_u64().unwrap())
                    .sum::<u64>(),
                3
            );
            assert!(!report.to_string().contains("private"));
            tx.rollback().await?;
            Ok(())
        })
        .await
    }
}
