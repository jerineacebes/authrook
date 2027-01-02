//! Low-cardinality telemetry only. Never log the raw URI, request or error.
use super::*;
use axum::extract::MatchedPath;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestLog<'a> {
    event: &'static str,
    request_id: &'a str,
    route: &'a str,
    status_class: u16,
    latency_ms: u128,
}

pub async fn request(req: Request, next: Next) -> Response {
    let route = req.extensions().get::<MatchedPath>().cloned();
    let start = Instant::now();
    let id = Uuid::from_bytes(authrook::random());
    let mut response = next.run(req).await;
    let mut buffer = Uuid::encode_buffer();
    let request_id = id.hyphenated().encode_lower(&mut buffer);
    response
        .headers_mut()
        .insert("x-request-id", request_id.parse().expect("uuid header"));
    let log = RequestLog {
        event: "http",
        request_id,
        route: route.as_ref().map_or("unmatched", MatchedPath::as_str),
        status_class: response.status().as_u16() / 100,
        latency_ms: start.elapsed().as_millis(),
    };
    eprintln!("{}", serde_json::to_string(&log).expect("HTTP log fields"));
    response
}

async fn observe(db: &Db) -> anyhow::Result<Value> {
    let start = Instant::now();
    let mut c = db.acquire().await?;
    let wait = start.elapsed().as_millis() as i32;
    authrook::policy(&mut *c).await?;
    config().keys.validate(&mut c).await?;
    let clock = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
    Ok(sqlx::query_scalar("select auth.core_heartbeat($1,$2,$3)")
        .bind(authrook::password_slots() as i32)
        .bind(wait)
        .bind(clock)
        .fetch_one(&mut *c)
        .await?)
}

// Run on Core replicas even when Studio and every worker are offline.
pub async fn run(db: Db) {
    loop {
        let report = match observe(&db).await {
            Ok(value) => value,
            Err(_) => json!({"status":"unavailable","alerts":["health_check_failed"]}),
        };
        eprintln!("{}", json!({"event":"service_health","report":report}));
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn monitoring_filters_before_paging_and_redacts_history() -> anyhow::Result<()> {
        test_database(async |db| {
            sqlx::migrate!().run(db).await?;
            sqlx::raw_sql("insert into auth.users(email) values ('hidden@example.test');
                insert into auth.events(user_id,event)
                    select id,'login_failed' from auth.users cross join generate_series(1,53);
                insert into auth.events(event) select 'login' from generate_series(1,80);
                insert into auth.events(event) values ('private_marker');
                insert into auth.events(event,created_at) values ('login_failed',now()-interval '2 days')")
                .execute(db).await?;
            let read = |before: Option<i64>| sqlx::query_scalar::<_,Value>(
                "select * from studio.filtered_history($1,null,'core','denied','login_failed',
                    (select id from auth.users),24)").bind(before).fetch_all(db);
            let page = read(None).await?;
            assert_eq!(page.len(),51);
            let cursor = page[49]["id"].as_str().unwrap().parse()?;
            let rest = read(Some(cursor)).await?;
            assert_eq!(rest.len(),3);
            assert_eq!(rest[0],page[50]);
            let public = sqlx::query_scalar::<_,Value>("select * from auth.audit_history(null)").fetch_all(db).await?;
            assert_eq!(public.len(),50);
            assert_eq!(public[1]["action"],"legacy");
            assert!(!json!(public).to_string().contains("private_marker"));
            assert!(sqlx::query_scalar::<_,Value>("select * from studio.filtered_history(null,null,null,null,'private_marker',null,null)")
                .fetch_optional(db).await?.is_none());
            sqlx::query("delete from auth.users").execute(db).await?;
            let event: Value = sqlx::query_scalar("select * from studio.filtered_history(null,$1,null,null,null,null,null)")
                .bind(cursor).fetch_one(db).await?;
            assert!(event["subject"].is_null());
            let empty: Value = sqlx::query_scalar("select studio.mail_report()").fetch_one(db).await?;
            assert_eq!(empty["byKind"],json!({}));
            assert_eq!(empty["alerts"],json!(["worker_stale"]));
            Ok(())
        }).await
    }

    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn alerts_recover_and_retention_is_bounded() -> anyhow::Result<()> {
        test_database(async |db| {
            sqlx::migrate!().run(db).await?;
            let report = || sqlx::query_scalar::<_, Value>("select auth.service_health()").fetch_one(db);
            assert_eq!(report().await?["alerts"], json!(["core_stale","worker_stale","backup_unknown"]));
            assert!(sqlx::query("select auth.backup_completed(now()+interval '1 day')").execute(db).await.is_err());
            sqlx::raw_sql("select auth.worker_heartbeat(2);
                select auth.backup_completed(now()-interval '2 days');
                select auth.core_heartbeat(0,1001,0);
                insert into auth.limits values('test',1,now()-interval '11 minutes');
                insert into auth.events(event,created_at) select 'login_failed',now()-interval '2 days'
                    from generate_series(1,1001)").execute(db).await?;
            let bad = report().await?;
            assert_eq!(bad["status"], "degraded");
            assert_eq!(bad["alerts"], json!(["mail_unreadable","cleanup_late","clock_drift","password_saturated","pool_slow","backup_stale"]));
            sqlx::raw_sql("select auth.worker_heartbeat(0);
                select auth.backup_completed(now());
                select auth.backup_completed(now()-interval '3 days');
                select auth.core_heartbeat(4,0,(extract(epoch from now())*1000)::bigint);
                delete from auth.limits").execute(db).await?;
            assert_eq!(report().await?["status"], "ok");
            for expected in [1000,1,0] {
                let removed: i64 = sqlx::query_scalar("select auth.prune_events(now()-interval '1 day')").fetch_one(db).await?;
                assert_eq!(removed, expected);
            }
            Ok(())
        }).await
    }
}
