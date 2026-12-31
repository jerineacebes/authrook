//! Studio APIs always authorize and operate on the same database transaction.
use super::*;
use axum::extract::{
    Path, Query,
    rejection::{PathRejection, QueryRejection},
};

pub(super) fn routes() -> Router<Arc<Admin>> {
    Router::new()
        .route("/api/admin/users", get(users))
        .route("/api/admin/users/search", post(search))
        .route("/api/admin/users/{id}", get(detail))
        .route("/api/admin/users/{id}/{action}", post(change))
        .route("/api/admin/sessions", get(sessions))
        .route("/api/admin/policy", get(policy).post(update_policy))
        .route("/api/admin/audit", get(history))
        .route("/api/admin/overview", get(overview))
        .route("/api/admin/health", get(health))
        .route("/api/admin/mail", get(mail_status))
        .route("/api/admin/email", get(email).post(save_email))
        .route("/api/admin/email/test", post(test_email))
}

async fn begin(admin: &Admin, h: &HeaderMap, access: Access) -> Result<Tx<'static>, Failure> {
    cookie(h, admin.prefix)?;
    let mut tx = admin.db.begin().await?;
    authorize(admin.prefix, &mut tx, h, access).await?;
    Ok(tx)
}

async fn finish(tx: Tx<'_>, data: Value) -> ApiResult {
    tx.commit().await?;
    Ok(Json(json!({"data":data})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Page {
    after: Option<Uuid>,
    limit: Option<i32>,
    user_id: Option<Uuid>,
}

impl Page {
    fn size(&self) -> Result<i32, Failure> {
        let size = self.limit.unwrap_or(25);
        if !(1..=50).contains(&size) {
            return Err(Failure::InvalidRequest);
        }
        Ok(size)
    }
}

fn page(mut rows: Vec<Value>, limit: i32) -> Value {
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let next = if more {
        rows.last().map(|item| &item["id"])
    } else {
        None
    };
    json!({"items":rows,"next":next})
}

async fn users(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    q: Result<Query<Page>, QueryRejection>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let Query(q) = q.map_err(|_| Failure::InvalidRequest)?;
    if q.user_id.is_some() {
        return Err(Failure::InvalidRequest);
    }
    let size = q.size()?;
    let rows = sqlx::query_scalar("select * from studio.users_page($1,$2,null,null)")
        .bind(q.after)
        .bind(size)
        .fetch_all(&mut *tx)
        .await?;
    finish(tx, page(rows, size)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    email: String,
}

async fn search(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    Payload(input): Payload<Search>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let email = crate::http::address(&input.email)?;
    let found = sqlx::query_scalar("select * from studio.users_page(null,1,null,$1)")
        .bind(email)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(Failure::NotFound)?;
    finish(tx, found).await
}

async fn detail(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let Path(id) = path.map_err(|_| Failure::InvalidRequest)?;
    let found = sqlx::query_scalar("select * from studio.users_page(null,1,$1,null)")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(Failure::NotFound)?;
    finish(tx, found).await
}

async fn sessions(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    q: Result<Query<Page>, QueryRejection>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let Query(q) = q.map_err(|_| Failure::InvalidRequest)?;
    let size = q.size()?;
    let rows = sqlx::query_scalar("select * from studio.sessions_page($1,$2,$3)")
        .bind(q.after)
        .bind(size)
        .bind(q.user_id)
        .fetch_all(&mut *tx)
        .await?;
    finish(tx, page(rows, size)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    revision: i64,
    confirm: Option<Uuid>,
    session_id: Option<Uuid>,
}

async fn change(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    path: Result<Path<(Uuid, String)>, PathRejection>,
    Payload(body): Payload<Change>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Recent).await?;
    let Path((id, action)) = path.map_err(|_| Failure::InvalidRequest)?;
    let operation = match (action.as_str(), body.confirm, body.session_id) {
        ("disable", None, None) => "disable-user",
        ("reactivate", None, None) => "reactivate-user",
        ("revoke-sessions", None, None) => "revoke-sessions",
        ("revoke-credentials", None, None) => "revoke-credentials",
        ("delete", Some(confirmed), None) if id == confirmed => "delete-user",
        ("revoke-session", None, Some(_)) => "revoke-session",
        ("request-reset", None, None) => "request-reset",
        _ => return Err(Failure::InvalidRequest),
    };
    if body.revision < 0 {
        return Err(Failure::InvalidRequest);
    }
    let event: Option<i64> = sqlx::query_scalar("select studio.change_account($1,$2,$3,$4)")
        .bind(id)
        .bind(body.revision)
        .bind(operation)
        .bind(body.session_id)
        .fetch_one(&mut *tx)
        .await?;
    let receipt = match event {
        None => return Err(Failure::NotFound),
        Some(-1) => return Err(Failure::Conflict),
        Some(0) => None,
        Some(id) => Some(id.to_string()),
    };
    finish(tx, json!({"changed":receipt.is_some(),"eventId":receipt})).await
}

async fn policy(State(admin): State<Arc<Admin>>, h: HeaderMap) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let data = sqlx::query_scalar("select studio.view_policy()")
        .fetch_one(&mut *tx)
        .await?;
    finish(tx, data).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    revision: i64,
    registration_open: Option<bool>,
    password_min_chars: Option<i32>,
    session_seconds: Option<i32>,
    login_limit: Option<i32>,
}

async fn update_policy(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    Payload(input): Payload<Update>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Recent).await?;
    if input.revision <= 0
        || (input.registration_open.is_none()
            && input.password_min_chars.is_none()
            && input.session_seconds.is_none()
            && input.login_limit.is_none())
        || input
            .password_min_chars
            .is_some_and(|n| !(15..=64).contains(&n))
        || input
            .session_seconds
            .is_some_and(|n| !(300..=7200).contains(&n))
        || input.login_limit.is_some_and(|n| !(4..=12).contains(&n))
    {
        return Err(Failure::InvalidRequest);
    }
    let result: Option<Value> = sqlx::query_scalar("select studio.change_policy($1,$2,$3,$4,$5)")
        .bind(input.revision)
        .bind(input.registration_open)
        .bind(input.password_min_chars)
        .bind(input.session_seconds)
        .bind(input.login_limit)
        .fetch_one(&mut *tx)
        .await?;
    finish(tx, result.ok_or(Failure::Conflict)?).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AuditPage {
    before: Option<i64>,
    id: Option<i64>,
    actor: Option<String>,
    outcome: Option<String>,
    action: Option<String>,
    subject: Option<Uuid>,
    hours: Option<i32>,
}

async fn history(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    q: Result<Query<AuditPage>, QueryRejection>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let Query(q) = q.map_err(|_| Failure::InvalidRequest)?;
    if q.before.is_some_and(|n| n <= 0)
        || q.id.is_some_and(|n| n <= 0)
        || !matches!(
            q.actor.as_deref(),
            None | Some("operator" | "studio" | "core")
        )
        || !matches!(q.outcome.as_deref(), None | Some("denied" | "success"))
        || !matches!(q.hours, None | Some(1 | 24 | 168 | 720))
        || q.action.as_ref().is_some_and(|s| {
            s.is_empty()
                || s.len() > 64
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || matches!(b, b'_' | b'-'))
        })
    {
        return Err(Failure::InvalidRequest);
    }
    let rows: Vec<Value> =
        sqlx::query_scalar("select * from studio.filtered_history($1,$2,$3,$4,$5,$6,$7)")
            .bind(q.before)
            .bind(q.id)
            .bind(q.actor)
            .bind(q.outcome)
            .bind(q.action)
            .bind(q.subject)
            .bind(q.hours)
            .fetch_all(&mut *tx)
            .await?;
    finish(tx, page(rows, 50)).await
}

async fn overview(State(admin): State<Arc<Admin>>, h: HeaderMap) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let data = sqlx::query_scalar("select studio.overview()")
        .fetch_one(&mut *tx)
        .await?;
    finish(tx, data).await
}

async fn health(State(admin): State<Arc<Admin>>, h: HeaderMap) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let data = sqlx::query_scalar("select studio.health()")
        .fetch_one(&mut *tx)
        .await?;
    finish(tx, data).await
}

async fn mail_status(State(admin): State<Arc<Admin>>, h: HeaderMap) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let data = sqlx::query_scalar("select studio.mail_report()")
        .fetch_one(&mut *tx)
        .await?;
    finish(tx, data).await
}

async fn email(State(admin): State<Arc<Admin>>, h: HeaderMap) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Session).await?;
    let mut data: Value = sqlx::query_scalar("select studio.email_settings()")
        .fetch_one(&mut *tx)
        .await?;
    data["paths"] =
        json!({"signup":admin.pages.options("signup")?,"reset":admin.pages.options("reset")?});
    let health: Value = sqlx::query_scalar("select studio.health()")
        .fetch_one(&mut *tx)
        .await?;
    data["mail"] = health["mail"].clone();
    finish(tx, data).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditEmail {
    kind: String,
    revision: i64,
    path: String,
    template: templates::Template,
}

async fn save_email(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    Payload(edit): Payload<EditEmail>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Recent).await?;
    let options = admin
        .pages
        .options(&edit.kind)
        .map_err(|_| Failure::InvalidRequest)?;
    if edit.revision < 1 || !options.contains(&edit.path) || edit.template.validate().is_err() {
        return Err(Failure::InvalidRequest);
    }
    let path = if edit.path == options[0] {
        ""
    } else {
        &edit.path
    };
    let revision: Option<i64> = sqlx::query_scalar("select studio.save_email($1,$2,$3,$4,$5)")
        .bind(edit.kind)
        .bind(edit.revision)
        .bind(path)
        .bind(edit.template.subject)
        .bind(edit.template.body)
        .fetch_one(&mut *tx)
        .await?;
    finish(tx, json!({"revision":revision.ok_or(Failure::Conflict)?})).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestEmail {
    kind: String,
    revision: i64,
}

async fn test_email(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    Payload(input): Payload<TestEmail>,
) -> ApiResult {
    let mut tx = begin(&admin, &h, Access::Recent).await?;
    if input.revision < 1 || admin.pages.options(&input.kind).is_err() {
        return Err(Failure::InvalidRequest);
    }
    let wait: i32 = sqlx::query_scalar("select studio.request_test($1,$2)")
        .bind(input.kind)
        .bind(input.revision)
        .fetch_one(&mut *tx)
        .await?;
    if wait < 0 {
        return Err(Failure::Conflict);
    }
    if wait > 0 {
        return Err(Failure::RateLimited(wait));
    }
    finish(tx, json!({"queued":true})).await
}
