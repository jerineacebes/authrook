//! Private Studio listener. Never merge these routes into the application router.
use super::*;
use crate::http::{Payload, session_cookie};
use axum::{extract::DefaultBodyLimit, http::header};
use ferrulatch::{
    digest,
    studio::{self, Authenticator},
    token,
};
use serde::Deserialize;
use std::sync::Arc;

mod dashboard;
mod management;

const COOKIE: &str = "__Host-ferrulatch-admin=";
type Tx<'a> = sqlx::Transaction<'a, sqlx::Postgres>;
type Reply = Result<Response, Failure>;

struct Admin {
    prefix: &'static str,
    db: Db,
    origin: String,
    project: String,
    pages: pages::Pages,
    factor: Authenticator,
}

pub async fn control(db: &Db, action: &str) -> anyhow::Result<()> {
    // Only an explicitly invoked operator job returns the one-use secret.
    let ticket = token();
    let ok: bool = sqlx::query_scalar("select studio.control($1,$2)")
        .bind(action)
        .bind(digest(&ticket))
        .fetch_one(db)
        .await?;
    anyhow::ensure!(ok, "Administrator state does not allow this operation");
    if action == "admin-revoke" {
        println!("revoked");
    } else {
        println!("{ticket}");
    }
    Ok(())
}

fn origins(public: &str, private: &str) -> anyhow::Result<()> {
    let app = url::Url::parse(public)?;
    let studio = url::Url::parse(private)?;
    anyhow::ensure!(
        !validate_origin(private)?
            && !validate_origin(public)?
            && app.host_str().is_some_and(|host| !host.ends_with('.'))
            && studio.host_str().is_some_and(|host| !host.ends_with('.'))
            && app.host() != studio.host(),
        "Studio requires a distinct HTTPS host"
    );
    Ok(())
}

// The development gateway shares this listener's loopback namespace.
// Keep its Secure cookie on a separate host even when Core uses localhost.
fn local_origins(public: &str, private: &str) -> anyhow::Result<()> {
    let studio = url::Url::parse(private)?;
    anyhow::ensure!(
        validate_origin(public)?
            && studio.scheme() == "https"
            && studio.host_str() == Some("studio.localhost")
            && studio.port().is_some_and(|port| port >= 1024)
            && studio.origin().ascii_serialization() == private,
        "Local Studio requires https://studio.localhost on a dedicated port"
    );
    Ok(())
}

pub async fn serve(db: Db, production: bool) -> anyhow::Result<()> {
    let origin = var("ADMIN_ORIGIN")?;
    let project = var("PUBLIC_ORIGIN")?;
    if production {
        origins(&project, &origin)?;
    } else {
        local_origins(&project, &origin)?;
    }
    let factor = Authenticator::load(&deployment::secret("FERRULATCH_ADMIN_KEY")?)?;
    let (id, sealed): (Uuid, Option<Vec<u8>>) =
        sqlx::query_as("select id,sealed from studio.owner where singleton")
            .fetch_one(&db)
            .await?;
    if let Some(sealed) = sealed {
        factor.check(id, &sealed, "", -1)?;
    }
    let state = Arc::new(Admin {
        prefix: if deployment::authrook_cookies()? {
            "__Host-authrook-admin="
        } else {
            COOKIE
        },
        db,
        origin,
        project,
        pages: pages::Pages::load(production)?,
        factor,
    });
    let app = Router::new()
        .merge(dashboard::routes())
        .merge(management::routes())
        .route("/api/admin/setup", post(setup))
        .route("/api/admin/recover", post(recover))
        .route("/api/admin/confirm", post(confirm))
        .route("/api/admin/login", post(login))
        .route("/api/admin/reauthenticate", post(reauthenticate))
        .route("/api/admin/recovery-codes", post(regenerate))
        .route("/api/admin/me", get(me))
        .route("/api/admin/logout", post(logout))
        .route("/api/admin/revoke-all", post(revoke_all))
        .fallback(|| async { Failure::NotFound })
        .method_not_allowed_fallback(|| async { Failure::MethodNotAllowed })
        .layer(DefaultBodyLimit::max(4096))
        .layer(middleware::from_fn_with_state(state.clone(), protect_admin))
        .layer(middleware::map_response(
            |mut response: Response| async move {
                for (name, value) in [
                    (header::CACHE_CONTROL, "no-store"),
                    (header::REFERRER_POLICY, "no-referrer"),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                    (
                        header::CONTENT_SECURITY_POLICY,
                        if response
                            .headers()
                            .get(header::CONTENT_TYPE)
                            .is_some_and(|v| v == "text/html; charset=utf-8")
                        {
                            dashboard::CSP
                        } else {
                            "default-src 'none'; frame-ancestors 'none'"
                        },
                    ),
                ] {
                    response
                        .headers_mut()
                        .insert(name, header::HeaderValue::from_static(value));
                }
                response
            },
        ))
        .layer(middleware::from_fn(crate::monitor::request))
        .with_state(state);
    let addr = if production {
        "0.0.0.0:8081"
    } else {
        "127.0.0.1:8081"
    };
    axum::serve(tokio::net::TcpListener::bind(addr).await?, app).await?;
    Ok(())
}

fn validate_headers(h: &HeaderMap, origin: &str, post: bool) -> Result<(), Failure> {
    let mut hosts = h.get_all(header::HOST).iter();
    let mut origins = h.get_all(header::ORIGIN).iter();
    if hosts
        .next()
        .is_none_or(|v| Some(v.as_bytes()) != origin.strip_prefix("https://").map(str::as_bytes))
        || hosts.next().is_some()
        || match origins.next() {
            Some(v) => v != origin,
            None => post,
        }
        || origins.next().is_some()
    {
        return Err(Failure::InvalidOrigin);
    }
    Ok(())
}

async fn audit(c: &mut sqlx::PgConnection, event: &str) -> Result<(), Failure> {
    sqlx::query("select studio.record_event($1)")
        .bind(event)
        .execute(c)
        .await?;
    Ok(())
}

async fn protect_admin(State(admin): State<Arc<Admin>>, req: Request, next: Next) -> Reply {
    let post = req.method() == Method::POST;
    validate_headers(req.headers(), &admin.origin, post)?;
    if !post {
        return Ok(next.run(req).await);
    }
    // One owner, one shared budget per proof type across all replicas.
    let scope = match req.uri().path() {
        "/api/admin/login" | "/api/admin/reauthenticate" | "/api/admin/recovery-codes" => {
            Some("login")
        }
        "/api/admin/setup" | "/api/admin/recover" => Some("setup"),
        "/api/admin/confirm" => Some("confirm"),
        _ => None,
    };
    if let Some(scope) = scope {
        let (count,wait):(i32,i32)=sqlx::query_as("insert into studio.limits as l values($1,1,now()+interval '10 minutes')
            on conflict(scope) do update set attempts=case when l.expires<=now() then 1 else l.attempts+1 end,
            expires=case when l.expires<=now() then excluded.expires else l.expires end
            returning attempts,greatest(1,ceil(extract(epoch from expires-now()))::int)")
            .bind(scope).fetch_one(&admin.db).await?;
        if count > 8 {
            if count == 9 {
                audit(&mut *admin.db.acquire().await?, "admin_limited").await?;
            }
            return Err(Failure::RateLimited(wait));
        }
    }
    let result = next.run(req).await;
    if result.status() == StatusCode::UNAUTHORIZED {
        audit(&mut *admin.db.acquire().await?, "admin_denied").await?;
    }
    Ok(result)
}

// Every authority change locks the singleton before touching proofs or sessions.
async fn lock(tx: &mut Tx<'_>) -> Result<Uuid, Failure> {
    Ok(
        sqlx::query_scalar("select id from studio.owner where singleton for update")
            .fetch_one(&mut **tx)
            .await?,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bootstrap {
    ticket: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Recovery {
    ticket: String,
    code: String,
}

async fn setup(State(admin): State<Arc<Admin>>, Payload(input): Payload<Bootstrap>) -> ApiResult {
    begin(&admin, input.ticket, None).await
}

async fn recover(State(admin): State<Arc<Admin>>, Payload(input): Payload<Recovery>) -> ApiResult {
    begin(&admin, input.ticket, Some(input.code)).await
}

async fn begin(admin: &Admin, ticket: String, code: Option<String>) -> ApiResult {
    let mut tx = admin.db.begin().await?;
    let id = lock(&mut tx).await?;
    let recovery = code.is_some();
    let used = sqlx::query(
        "delete from studio.tickets where digest=$1 and recovery=$2 and expires>clock_timestamp()",
    )
    .bind(digest(&ticket))
    .bind(recovery)
    .execute(&mut *tx)
    .await?;
    if used.rows_affected() != 1 {
        return Err(Failure::InvalidCredentials);
    }
    if let Some(code) = code {
        let spent = sqlx::query("delete from studio.codes where digest=$1")
            .bind(digest(&code))
            .execute(&mut *tx)
            .await?;
        if spent.rows_affected() != 1 {
            return Err(Failure::InvalidCredentials);
        }
        sqlx::query("update studio.owner set recovering=true,epoch=epoch+1")
            .execute(&mut *tx)
            .await?;
        sqlx::query("delete from studio.sessions")
            .execute(&mut *tx)
            .await?;
    }
    let grant = token();
    let hash = digest(&grant);
    let (sealed, secret) = admin.factor.begin(id, &hash)?;
    sqlx::query("insert into studio.pending(digest,sealed,recovery) values($1,$2,$3)")
        .bind(hash)
        .bind(sealed)
        .bind(recovery)
        .execute(&mut *tx)
        .await?;
    audit(
        &mut tx,
        if recovery {
            "admin_recovery_started"
        } else {
            "admin_setup_started"
        },
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"data":{"grant":grant,"secret":secret}})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirmation {
    grant: String,
    password: String,
    code: String,
}

async fn confirm(
    State(admin): State<Arc<Admin>>,
    Payload(input): Payload<Confirmation>,
) -> ApiResult {
    let hash = digest(&input.grant);
    let valid: bool = sqlx::query_scalar(
        "select exists(select from studio.pending where digest=$1 and expires>now())",
    )
    .bind(&hash)
    .fetch_one(&admin.db)
    .await?;
    if !valid {
        return Err(Failure::InvalidCredentials);
    }
    let phc = studio::new_password(input.password).await?;
    let mut tx = admin.db.begin().await?;
    let id = lock(&mut tx).await?;
    let (pending, recovery): (Vec<u8>, bool) = sqlx::query_as(
        "delete from studio.pending
        where digest=$1 and expires>clock_timestamp() returning sealed,recovery",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Failure::InvalidCredentials)?;
    let (sealed, step) = admin
        .factor
        .confirm(id, &hash, &pending, &input.code)?
        .ok_or(Failure::InvalidCredentials)?;
    let result = sqlx::query(
        "update studio.owner set phc=$1,sealed=$2,last_step=$3,epoch=epoch+1,recovering=false
        where (phc is not null)=$4 and recovering=$4",
    )
    .bind(phc)
    .bind(sealed)
    .bind(step)
    .bind(recovery)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(Failure::InvalidCredentials);
    }
    sqlx::query("delete from studio.sessions")
        .execute(&mut *tx)
        .await?;
    let codes = replace_codes(&mut tx).await?;
    audit(
        &mut tx,
        if recovery {
            "admin_recovered"
        } else {
            "admin_activated"
        },
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"data":{"codes":codes}})))
}

async fn replace_codes(tx: &mut Tx<'_>) -> Result<Vec<String>, Failure> {
    sqlx::query("delete from studio.codes")
        .execute(&mut **tx)
        .await?;
    let mut codes = Vec::new();
    for _ in 0..8 {
        let code = token();
        sqlx::query("insert into studio.codes(digest) values($1)")
            .bind(digest(&code))
            .execute(&mut **tx)
            .await?;
        codes.push(code);
    }
    Ok(codes)
}

fn cookie(h: &HeaderMap, prefix: &str) -> Result<String, Failure> {
    session_cookie(h, prefix)?.ok_or(Failure::SignInRequired)
}

fn reply(prefix: &str, value: &str, data: Value) -> Response {
    let age = if value.is_empty() { 0 } else { 1800 };
    let header =
        format!("{prefix}{value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age={age}");
    ([(header::SET_COOKIE, header)], Json(json!({"data":data}))).into_response()
}

pub(crate) enum Access {
    Session,
    Recent,
}
pub(crate) struct Owner {
    pub id: Uuid,
    pub recent: bool,
    remaining: i32,
}

// Call within the transaction that performs the privileged action. Hold the
// owner lock through commit so concurrent recovery/revocation serializes with it.
async fn authorize(
    prefix: &str,
    tx: &mut Tx<'_>,
    h: &HeaderMap,
    access: Access,
) -> Result<Owner, Failure> {
    let hash = cookie(h, prefix)?;
    let id = lock(tx).await?;
    let (recent,remaining):(bool,i32)=sqlx::query_as("update studio.sessions s set seen=clock_timestamp()
        from studio.owner o where s.digest=$1 and s.epoch=o.epoch and o.phc is not null and not o.recovering
        and s.issued>clock_timestamp()-interval '30 minutes' and s.seen>clock_timestamp()-interval '10 minutes'
        returning s.verified>clock_timestamp()-interval '5 minutes',
           floor(extract(epoch from least(s.issued+interval '30 minutes',s.seen+interval '10 minutes')-clock_timestamp()))::int")
        .bind(hash).fetch_optional(&mut **tx).await?.ok_or(Failure::SignInRequired)?;
    if matches!(access, Access::Recent) && !recent {
        return Err(Failure::RecentRequired);
    }
    Ok(Owner {
        id,
        recent,
        remaining,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credentials {
    password: String,
    code: String,
}

async fn login(State(admin): State<Arc<Admin>>, Payload(input): Payload<Credentials>) -> Reply {
    sign_in(&admin, input, None).await
}

async fn reauthenticate(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    Payload(input): Payload<Credentials>,
) -> Reply {
    cookie(&h, admin.prefix)?;
    sign_in(&admin, input, Some(h)).await
}

async fn regenerate(
    State(admin): State<Arc<Admin>>,
    h: HeaderMap,
    Payload(input): Payload<Credentials>,
) -> ApiResult {
    cookie(&h, admin.prefix)?;
    let (mut tx, _, _) = verify_credentials(&admin, input, Some(&h)).await?;
    let codes = replace_codes(&mut tx).await?;
    sqlx::query("delete from studio.tickets")
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, "admin_codes_replaced").await?;
    tx.commit().await?;
    Ok(Json(json!({"data":{"codes":codes}})))
}

async fn verify_credentials(
    admin: &Admin,
    input: Credentials,
    previous: Option<&HeaderMap>,
) -> Result<(Tx<'static>, Uuid, i64), Failure> {
    let (epoch, phc): (i64, Option<String>) = sqlx::query_as(
        "select epoch,case when not recovering then phc end from studio.owner where singleton",
    )
    .fetch_one(&admin.db)
    .await?;
    if !studio::verify(input.password, phc.clone()).await? {
        return Err(Failure::InvalidCredentials);
    }
    let mut tx = admin.db.begin().await?;
    let id = if let Some(h) = previous {
        authorize(admin.prefix, &mut tx, h, Access::Session)
            .await?
            .id
    } else {
        lock(&mut tx).await?
    };
    let (sealed, last): (Vec<u8>, i64) = sqlx::query_as(
        "select sealed,last_step from studio.owner
        where id=$1 and epoch=$2 and phc=$3 and not recovering",
    )
    .bind(id)
    .bind(epoch)
    .bind(phc)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Failure::InvalidCredentials)?;
    let step = admin
        .factor
        .check(id, &sealed, &input.code, last)?
        .ok_or(Failure::InvalidCredentials)?;
    sqlx::query("update studio.owner set last_step=$1")
        .bind(step)
        .execute(&mut *tx)
        .await?;
    Ok((tx, id, epoch))
}

async fn sign_in(admin: &Admin, input: Credentials, previous: Option<HeaderMap>) -> Reply {
    let (mut tx, id, epoch) = verify_credentials(admin, input, previous.as_ref()).await?;
    let old = previous
        .as_ref()
        .map(|h| cookie(h, admin.prefix))
        .transpose()?;
    sqlx::query("delete from studio.sessions where digest=$1 or issued<=now()-interval '30 minutes' or seen<=now()-interval '10 minutes'")
        .bind(old).execute(&mut *tx).await?;
    let value = token();
    sqlx::query("insert into studio.sessions(digest,epoch) values($1,$2)")
        .bind(digest(&value))
        .bind(epoch)
        .execute(&mut *tx)
        .await?;
    audit(
        &mut tx,
        if previous.is_some() {
            "admin_reauthenticated"
        } else {
            "admin_login"
        },
    )
    .await?;
    tx.commit().await?;
    Ok(reply(
        admin.prefix,
        &value,
        json!({"id":id,"role":"owner","recent":true}),
    ))
}

async fn me(State(admin): State<Arc<Admin>>, h: HeaderMap) -> ApiResult {
    let mut tx = admin.db.begin().await?;
    let owner = authorize(admin.prefix, &mut tx, &h, Access::Session).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"data":{"id":owner.id,"role":"owner","recent":owner.recent,"project":admin.project,"expiresIn":owner.remaining}}),
    ))
}

async fn logout(State(admin): State<Arc<Admin>>, h: HeaderMap) -> Reply {
    let mut tx = admin.db.begin().await?;
    authorize(admin.prefix, &mut tx, &h, Access::Session).await?;
    sqlx::query("delete from studio.sessions where digest=$1")
        .bind(cookie(&h, admin.prefix)?)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, "admin_logout").await?;
    tx.commit().await?;
    Ok(reply(admin.prefix, "", json!(true)))
}

async fn revoke_all(State(admin): State<Arc<Admin>>, h: HeaderMap) -> Reply {
    let mut tx = admin.db.begin().await?;
    authorize(admin.prefix, &mut tx, &h, Access::Recent).await?;
    sqlx::query("update studio.owner set epoch=epoch+1")
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from studio.sessions")
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, "admin_logout_all").await?;
    tx.commit().await?;
    Ok(reply(admin.prefix, "", json!(true)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn authorization_waits_for_revocation_and_expired_grants_fail() -> anyhow::Result<()> {
        crate::test_database(exercise).await
    }

    async fn exercise(db: &Db) -> anyhow::Result<()> {
        sqlx::migrate!().run(db).await?;
        let admin = Arc::new(Admin {
            prefix: COOKIE,
            db: db.clone(),
            origin: "https://studio.example.test".into(),
            project: "https://example.test".into(),
            pages: pages::Pages::load(false)?,
            factor: Authenticator::load(&token())?,
        });
        let first = token();
        let second = token();
        for ticket in [&first, &second] {
            sqlx::query("select studio.control('admin-bootstrap',$1)")
                .bind(digest(ticket))
                .execute(db)
                .await?;
        }
        assert!(matches!(
            begin(&admin, first, None).await,
            Err(Failure::InvalidCredentials)
        ));
        let Json(data) = begin(&admin, second, None).await.unwrap();
        let grant = data["data"]["grant"].as_str().unwrap().to_owned();
        sqlx::query("update studio.pending set expires=now()")
            .execute(db)
            .await?;
        assert!(matches!(
            confirm(
                State(admin.clone()),
                Payload(Confirmation {
                    grant,
                    password: token(),
                    code: "000000".into()
                })
            )
            .await,
            Err(Failure::InvalidCredentials)
        ));
        let value = token();
        sqlx::query("update studio.owner set phc='fixture',sealed='fixture'")
            .execute(db)
            .await?;
        sqlx::query("insert into studio.sessions(digest,epoch) values ($1,0)")
            .bind(digest(&value))
            .execute(db)
            .await?;
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, format!("{COOKIE}{value}").parse()?);
        let mut revoke = db.begin().await?;
        sqlx::query("select studio.control('admin-revoke',null)")
            .execute(&mut *revoke)
            .await?;
        let mut request = db.begin().await?;
        let (access, commit) = tokio::join!(
            authorize(COOKIE, &mut request, &headers, Access::Recent),
            async {
                while !sqlx::query_scalar::<_, bool>(
                    "select exists(select from pg_locks where not granted and
                pg_backend_pid()=any(pg_blocking_pids(pid)))",
                )
                .fetch_one(&mut *revoke)
                .await?
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                revoke.commit().await
            }
        );
        commit?;
        assert!(matches!(access, Err(Failure::SignInRequired)));
        request.rollback().await?;
        let empty: bool = sqlx::query_scalar(
            "select not exists(select from studio.pending)
            and not exists(select from studio.sessions) and not exists(select from studio.tickets)",
        )
        .fetch_one(db)
        .await?;
        assert!(empty);

        // Revocation and its audit insert must commit or roll back together.
        sqlx::query("insert into studio.sessions(digest,epoch) select $1,epoch from studio.owner")
            .bind(digest(&value))
            .execute(db)
            .await?;
        sqlx::query(
            "alter table auth.events add constraint deny_logout check(event<>'admin_logout')",
        )
        .execute(db)
        .await?;
        assert!(matches!(
            logout(State(admin.clone()), headers.clone()).await,
            Err(Failure::Unavailable)
        ));
        assert!(me(State(admin.clone()), headers.clone()).await.is_ok());
        sqlx::query("alter table auth.events drop constraint deny_logout")
            .execute(db)
            .await?;
        assert!(logout(State(admin.clone()), headers.clone()).await.is_ok());
        assert!(matches!(
            me(State(admin), headers).await,
            Err(Failure::SignInRequired)
        ));
        Ok(())
    }

    #[test]
    fn local_studio_requires_its_own_secure_host() {
        let app = "http://localhost:3000";
        let private = "https://studio.localhost:9443";
        assert!(local_origins(app, private).is_ok());
        assert!(origins("https://app.example.test", private).is_err());
        assert!(local_origins("https://app.example.test", private).is_err());
        for bad in [
            "https://localhost:9443",
            "http://studio.localhost:9443",
            "https://studio.localhost:9443/path",
            "https://studio.localhost:443",
            "https://studio.localhost.example.test:9443",
        ] {
            assert!(local_origins(app, bad).is_err());
        }
    }

    #[test]
    fn separate_origins_and_unambiguous_headers() {
        let app = "https://app.example.test";
        let admin = "https://studio.example.test";
        assert!(origins(app, admin).is_ok());
        for bad in [
            app,
            "https://app.example.test:8443",
            "https://app.example.test.:8443",
            "http://localhost:8081",
            "https://studio.example.test/path",
        ] {
            assert!(origins(app, bad).is_err());
        }
        let mut h = HeaderMap::new();
        h.insert(header::HOST, "studio.example.test".parse().unwrap());
        assert!(validate_headers(&h, admin, true).is_err());
        assert!(validate_headers(&h, admin, false).is_ok());
        h.append(header::ORIGIN, admin.parse().unwrap());
        assert!(validate_headers(&h, admin, true).is_ok());
        h.append(header::ORIGIN, admin.parse().unwrap());
        assert!(validate_headers(&h, admin, true).is_err());
        h.append(
            header::COOKIE,
            format!("{COOKIE}{}", token()).parse().unwrap(),
        );
        h.append(
            header::COOKIE,
            format!("{COOKIE}{}", token()).parse().unwrap(),
        );
        assert!(cookie(&h, COOKIE).is_err());
    }
}
