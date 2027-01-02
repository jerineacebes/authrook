use super::*;
use tokio::time::timeout;

#[test]
fn session_cookie_requires_one_unambiguous_token() {
    for prefix in ["authrook=", "__Host-authrook="] {
        let token = identity::token();
        let valid = format!("{prefix}{token}");
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, "other=1".parse().unwrap());
        assert_eq!(session_cookie(&h, prefix).unwrap(), None);
        h.append(header::COOKIE, valid.parse().unwrap());
        assert_eq!(
            session_cookie(&h, prefix).unwrap(),
            Some(identity::digest(&token))
        );
        h.append(header::COOKIE, valid.parse().unwrap());
        assert!(session_cookie(&h, prefix).is_err());
        for bad in [
            format!("{valid}; {valid}"),
            format!("{valid}; {prefix}"),
            format!("{valid}, other=1"),
            format!("{prefix}{}", &token[..42]),
            format!("{valid}="),
            format!("{prefix}/{}", &token[1..]),
            format!("{valid}; {} =bad", prefix.trim_end_matches('=')),
        ] {
            h.insert(header::COOKIE, bad.parse().unwrap());
            assert!(matches!(
                session_cookie(&h, prefix),
                Err(Failure::SignInRequired)
            ));
        }
    }
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn repeated_origins_are_forbidden_even_when_identical() {
    CONFIG.get_or_init(|| load_config().unwrap());
    let mut h = HeaderMap::new();
    assert!(matches!(origin(&h), Err(Failure::InvalidOrigin)));
    h.append(header::ORIGIN, config().origin.parse().unwrap());
    assert!(origin(&h).is_ok());
    h.append(header::ORIGIN, config().origin.parse().unwrap());
    assert!(matches!(origin(&h), Err(Failure::InvalidOrigin)));
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn credential_and_database_failures_are_unavailable() {
    let db = database(1).await;
    let id = user(&db).await;
    sqlx::query("insert into auth.passwords(user_id,phc) values($1,'malformed')")
        .bind(id)
        .execute(&db)
        .await
        .unwrap();
    let email = sqlx::query_scalar("select email from auth.users where id=$1")
        .bind(id)
        .fetch_one(&db)
        .await
        .unwrap();
    let mut h = HeaderMap::new();
    h.insert(header::ORIGIN, config().origin.parse().unwrap());
    let payload = Payload(Input {
        email,
        password: identity::token(),
        token: String::new(),
        code: String::new(),
    });
    let result = login(State(db.clone()), h, payload).await;
    assert!(matches!(result, Err(Failure::Unavailable)));
    assert_eq!(counts(&db, id).await, (0, 0));
    let h = session(&mut db.acquire().await.unwrap(), id).await;
    db.close().await;
    let response = me(State(SessionReads::new(db)), h).await.into_response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(!response.headers().contains_key(header::SET_COOKIE));
    let bytes = axum::body::to_bytes(response.into_body(), 1024)
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({"code":"unavailable","message":"Authentication unavailable"})
    );
}

// Use a disposable PostgreSQL database. Each test owns distinct synthetic users.
async fn database(connections: u32) -> Db {
    CONFIG.get_or_init(|| load_config().unwrap());
    let db = PgPoolOptions::new()
        .max_connections(connections)
        .connect(&var("TEST_DATABASE_URL").unwrap())
        .await
        .unwrap();
    sqlx::migrate!().run(&db).await.unwrap();
    db
}

async fn user(db: &Db) -> Uuid {
    sqlx::query_scalar(
        "insert into auth.users(email,verified_at) values(lower($1),now()) returning id",
    )
    .bind(format!("{}@example.test", identity::token()))
    .fetch_one(db)
    .await
    .unwrap()
}

async fn session(c: &mut sqlx::PgConnection, id: Uuid) -> HeaderMap {
    let token = identity::session(c, id, true, 7200).await.unwrap();
    let mut h = HeaderMap::new();
    h.insert(header::ORIGIN, config().origin.parse().unwrap());
    h.insert(
        header::COOKIE,
        format!("{}{token}", config().cookie).parse().unwrap(),
    );
    h
}

async fn session_id(c: &mut sqlx::PgConnection, h: &HeaderMap) -> Uuid {
    sqlx::query_scalar("select id from auth.sessions where token=$1")
        .bind(cookie(h).ok().unwrap())
        .fetch_one(c)
        .await
        .unwrap()
}

async fn counts(db: &Db, id: Uuid) -> (i64, i64) {
    sqlx::query_as(
        "select (select count(*) from auth.sessions where user_id=$1),
                (select count(*) from auth.events where user_id=$1 and event='logout_all')",
    )
    .bind(id)
    .fetch_one(db)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn login_preflight_charges_the_shared_bucket_even_on_rejection() -> anyhow::Result<()> {
    use identity::LoginAttempt;
    let db = database(2).await;
    let email = format!("{}@example.test", identity::token());
    let max = identity::policy(&db).await?.login_limit;
    assert!(matches!(
        identity::attempt_login(&db, &email, identity::token()).await?,
        LoginAttempt::Invalid
    ));
    for _ in 1..max - 1 {
        assert_eq!(
            identity::retry_after(&db, "login", &email, max).await?,
            None
        );
    }
    // Only one of two concurrent attempts may take the last place in this window.
    let attempt = || identity::attempt_login(&db, &email, "x".repeat(513));
    let (a, b) = tokio::try_join!(attempt(), attempt())?;
    assert!(matches!(
        (a, b),
        (LoginAttempt::Limited(1..), LoginAttempt::Invalid)
            | (LoginAttempt::Invalid, LoginAttempt::Limited(1..))
    ));
    assert!(
        identity::retry_after(&db, "login", &email, max)
            .await?
            .is_some()
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn grouped_reads_keep_identities_separate_and_recheck_every_batch() -> anyhow::Result<()> {
    let db = database(2).await;
    let a = user(&db).await;
    let b = user(&db).await;
    let mut c = db.acquire().await?;
    let first = identity::digest(&identity::session(&mut c, a, true, 7200).await?);
    let second = identity::digest(&identity::session(&mut c, b, false, 7200).await?);
    let unverified = user(&db).await;
    let pending = identity::digest(&identity::session(&mut c, unverified, true, 7200).await?);
    sqlx::query("update auth.users set verified_at=null where id=$1")
        .bind(unverified)
        .execute(&mut *c)
        .await?;
    let expired = identity::digest(&identity::session(&mut c, a, true, -1).await?);
    drop(c);
    // On the current-thread runtime one request runs directly and the others
    // are queued together before the worker runs.
    let reads = SessionReads::new(db.clone());
    let (b1, missing, a1, old, b2, unverified) = tokio::join!(
        reads.lookup(second.clone()),
        reads.lookup(identity::digest(&identity::token())),
        reads.lookup(first.clone()),
        reads.lookup(expired),
        reads.lookup(second.clone()),
        reads.lookup(pending)
    );
    assert!(matches!(missing, Err(Failure::SignInRequired)));
    assert!(matches!(old, Err(Failure::SignInRequired)));
    assert!(matches!(unverified, Err(Failure::SignInRequired)));
    assert!(matches!(a1, Ok(data) if data.id == a && data.mfa));
    for result in [b1, b2] {
        assert!(matches!(result, Ok(data) if data.id == b && !data.mfa));
    }
    sqlx::query("delete from auth.sessions where user_id=$1")
        .bind(a)
        .execute(&db)
        .await?;
    sqlx::query("update auth.users set disabled_at=now() where id=$1")
        .bind(b)
        .execute(&db)
        .await?;
    let (revoked, disabled, duplicate, duplicate_b) = tokio::join!(
        reads.lookup(first.clone()),
        reads.lookup(second.clone()),
        reads.lookup(first),
        reads.lookup(second)
    );
    assert!(matches!(revoked, Err(Failure::SignInRequired)));
    assert!(matches!(disabled, Err(Failure::SignInRequired)));
    assert!(matches!(duplicate, Err(Failure::SignInRequired)));
    assert!(matches!(duplicate_b, Err(Failure::SignInRequired)));
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn session_read_stays_fresh_and_fails_closed_under_pool_pressure() -> anyhow::Result<()> {
    let db = database(1).await;
    let reads = SessionReads::new(db.clone());
    let id = user(&db).await;
    let mut c = db.acquire().await?;
    let h = session(&mut c, id).await;
    assert!(matches!(
        timeout(Duration::from_secs(3), me(State(reads.clone()), h.clone())).await?,
        Err(Failure::Unavailable)
    ));
    drop(c);
    let body = me(State(reads.clone()), h.clone()).await.unwrap().0.data;
    assert_eq!(body.id, id);
    assert!(body.mfa);
    sqlx::query("delete from auth.sessions where user_id=$1")
        .bind(id)
        .execute(&db)
        .await?;
    assert!(matches!(
        me(State(reads), h).await,
        Err(Failure::SignInRequired)
    ));
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn logout_all_uses_one_connection() {
    let db = database(1).await;
    let id = user(&db).await;
    let mut c = db.acquire().await.unwrap();
    let h = session(&mut c, id).await;
    session(&mut c, id).await;
    drop(c);

    let response = timeout(Duration::from_secs(3), logout_all(State(db.clone()), h))
        .await
        .expect("logout-all tried to acquire a second connection")
        .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    assert_eq!(counts(&db, id).await, (0, 1));
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn concurrent_logout_all_commits_once() {
    let db = database(2).await;
    let id = user(&db).await;
    let mut c = db.acquire().await.unwrap();
    let first = session(&mut c, id).await;
    let second = session(&mut c, id).await;
    drop(c);

    let (a, b) = timeout(Duration::from_secs(5), async {
        tokio::join!(
            logout_all(State(db.clone()), first),
            logout_all(State(db.clone()), second)
        )
    })
    .await
    .expect("concurrent logout-all stalled");
    let mut statuses = [a.into_response().status(), b.into_response().status()];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::UNAUTHORIZED]);
    assert_eq!(counts(&db, id).await, (0, 1));
}

// Wait for a real lock conflict instead of relying on scheduler timing.
async fn wait_for_waiter(c: &mut sqlx::PgConnection) {
    loop {
        let blocked: bool = sqlx::query_scalar(
            "select exists(select from pg_locks where not granted
             and pg_backend_pid() = any(pg_blocking_pids(pid)))",
        )
        .fetch_one(&mut *c)
        .await
        .unwrap();
        if blocked {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn logout_all_includes_login_that_commits_while_waiting() {
    let db = database(2).await;
    let id = user(&db).await;
    let h = session(&mut db.acquire().await.unwrap(), id).await;

    // Hold the same user lock as identity::authenticate during session issuance.
    let mut login = db.begin().await.unwrap();
    sqlx::query("select id from auth.users where id=$1 for update")
        .bind(id)
        .execute(&mut *login)
        .await
        .unwrap();
    session(&mut login, id).await;
    let (result, ()) = timeout(Duration::from_secs(5), async {
        tokio::join!(logout_all(State(db.clone()), h), async {
            wait_for_waiter(&mut login).await;
            login.commit().await.unwrap();
        })
    })
    .await
    .expect("logout-all did not serialize with login");
    assert_eq!(result.into_response().status(), StatusCode::OK);
    assert_eq!(counts(&db, id).await, (0, 1));
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn revoke_rechecks_initiating_session_after_waiting() {
    let db = database(2).await;
    let id = user(&db).await;
    let mut c = db.acquire().await.unwrap();
    let h = session(&mut c, id).await;
    let target = session(&mut c, id).await;
    let target_id = session_id(&mut c, &target).await;
    drop(c);

    let mut tx = db.begin().await.unwrap();
    let token = cookie(&h).ok().unwrap();
    sqlx::query("select id from auth.users where id=$1 for update")
        .bind(id)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("delete from auth.sessions where token=$1")
        .bind(token)
        .execute(&mut *tx)
        .await
        .unwrap();
    let (result, ()) = timeout(Duration::from_secs(5), async {
        tokio::join!(
            revoke(State(db.clone()), h, Payload(json!({"id": target_id}))),
            async {
                wait_for_waiter(&mut tx).await;
                tx.commit().await.unwrap();
            }
        )
    })
    .await
    .expect("revoke did not serialize with logout");
    assert_eq!(result.into_response().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(counts(&db, id).await, (1, 0));
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn revocations_are_account_scoped_and_audited_once() {
    let db = database(1).await;
    let owner = user(&db).await;
    let other = user(&db).await;
    let mut c = db.acquire().await.unwrap();
    let h = session(&mut c, owner).await;
    let own = session(&mut c, owner).await;
    let foreign = session(&mut c, other).await;
    let own_id = session_id(&mut c, &own).await;
    let foreign_id = session_id(&mut c, &foreign).await;
    drop(c);

    for target in [foreign_id, own_id, own_id] {
        let result = revoke(State(db.clone()), h.clone(), Payload(json!({"id": target}))).await;
        assert_eq!(result.into_response().status(), StatusCode::OK);
    }
    assert_eq!(counts(&db, owner).await, (1, 0));
    let events: i64 = sqlx::query_scalar(
        "select count(*) from auth.events where user_id=$1 and event='session_revoked'",
    )
    .bind(owner)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(events, 1);
    assert!(logout_all(State(db.clone()), h).await.is_ok());
    assert_eq!(counts(&db, owner).await, (0, 1));
    assert_eq!(counts(&db, other).await, (1, 0));
}

async fn manage(db: &Db, id: Uuid, operation: &str) -> Option<i64> {
    sqlx::query_scalar("select auth.manage_account($1,$2)")
        .bind(id)
        .bind(operation)
        .fetch_one(db)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn disable_serializes_with_login_and_reactivation_rejects_old_proofs() -> anyhow::Result<()> {
    let db = database(2).await;
    let email = format!("{}@example.test", identity::token().to_lowercase());
    let password = identity::token();
    let hash = identity::hash_password(password.clone()).await?;
    let mut tx = db.begin().await?;
    let signup = identity::issue_link(&mut tx, &email, "signup")
        .await?
        .unwrap();
    let (id, _) = identity::redeem(&mut tx, &signup, "signup", hash).await?;
    tx.commit().await?;
    let proof = || identity::verify_password(&db, email.clone(), password.clone());
    let stale = proof().await?.unwrap();
    let mut login = db.begin().await?;
    assert_eq!(
        identity::authenticate(&mut login, &proof().await?.unwrap()).await?,
        Some(id)
    );
    let h = session(&mut login, id).await;
    let (receipt, commit) = timeout(Duration::from_secs(5), async {
        tokio::join!(manage(&db, id, "disable-user"), async {
            wait_for_waiter(&mut login).await;
            login.commit().await
        })
    })
    .await?;
    commit?;
    assert!(receipt.unwrap() > 0);
    assert_eq!(counts(&db, id).await.0, 0);
    assert!(proof().await?.is_none());
    assert!(manage(&db, id, "reactivate-user").await.unwrap() > 0);
    assert!(actor(&db, &cookie(&h).unwrap()).await.is_err());
    let mut tx = db.begin().await?;
    assert_eq!(identity::authenticate(&mut tx, &stale).await?, None);
    assert_eq!(
        identity::authenticate(&mut tx, &proof().await?.unwrap()).await?,
        Some(id)
    );
    tx.rollback().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn disable_waits_for_link_issuance_and_cancels_pending_enrollment() -> anyhow::Result<()> {
    let db = database(2).await;
    config().keys.register(&db).await?;
    let id = user(&db).await;
    let email: String = sqlx::query_scalar("select email from auth.users where id=$1")
        .bind(id)
        .fetch_one(&db)
        .await?;
    let mut tx = db.begin().await?;
    let grant = identity::begin_setup(&mut tx, id, &config().keys, None)
        .await?
        .unwrap()
        .0;
    tx.commit().await?;
    let mut issuance = db.begin().await?;
    let reset = identity::issue_link(&mut issuance, &email, "reset")
        .await?
        .unwrap();
    let (receipt, commit) = timeout(Duration::from_secs(5), async {
        tokio::join!(manage(&db, id, "disable-user"), async {
            wait_for_waiter(&mut issuance).await;
            issuance.commit().await
        })
    })
    .await?;
    commit?;
    assert!(receipt.unwrap() > 0);
    let mut tx = db.begin().await?;
    assert!(
        identity::issue_link(&mut tx, &email, "reset")
            .await?
            .is_none()
    );
    tx.rollback().await?;
    assert!(manage(&db, id, "reactivate-user").await.unwrap() > 0);
    let gone: bool = sqlx::query_scalar(
        "select not exists(select from auth.links where digest=$1)
        and not exists(select from auth.mfa_grants where digest=$2)",
    )
    .bind(identity::digest(&reset))
    .bind(identity::digest(&grant))
    .fetch_one(&db)
    .await?;
    assert!(gone);
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn deletion_is_atomic_and_cannot_target_a_reused_address() -> anyhow::Result<()> {
    let db = database(1).await;
    let id = user(&db).await;
    let other = user(&db).await;
    let email: String = sqlx::query_scalar("select email from auth.users where id=$1")
        .bind(id)
        .fetch_one(&db)
        .await?;
    mail::enqueue(
        &db,
        &config().mail,
        &config().origin,
        &config().pages,
        &email,
        "reset",
    )
    .await?;
    let mut tx = db.begin().await?;
    session(&mut tx, id).await;
    session(&mut tx, other).await;
    mail::notify(&mut tx, id, &email, mail::Notice::PasswordReset).await?;
    identity::regenerate_codes(&mut tx, id).await?;
    tx.commit().await?;
    let mut tx = db.begin().await?;
    sqlx::query("select auth.manage_account($1,'delete-user')")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.rollback().await?;
    assert_eq!(counts(&db, id).await.0, 1);
    let job: Uuid = sqlx::query_scalar(
        "select id from auth.mail_outbox where link_digest in
        (select digest from auth.links where email=$1)",
    )
    .bind(&email)
    .fetch_one(&db)
    .await?;
    let receipt = manage(&db, id, "delete-user").await.unwrap();
    let erased: bool = sqlx::query_scalar(
        "select not exists(select from auth.mail_outbox where id=$1 or recipient_id=$2)
        and not exists(select from auth.recovery_codes where user_id=$2)
        and exists(select from auth.events where id=$3 and user_id is null and event='delete-user'
            and operator_login=session_user)",
    )
    .bind(job)
    .bind(id)
    .bind(receipt)
    .fetch_one(&db)
    .await?;
    assert!(erased);
    let replacement: Uuid = sqlx::query_scalar(
        "insert into auth.users(email,verified_at) values($1,now()) returning id",
    )
    .bind(&email)
    .fetch_one(&db)
    .await?;
    assert_ne!(id, replacement);
    session(&mut *db.acquire().await?, replacement).await;
    assert_eq!(manage(&db, id, "delete-user").await, None);
    assert_eq!(counts(&db, replacement).await.0, 1);
    assert_eq!(counts(&db, other).await.0, 1);
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn reset_waiting_on_disablement_cannot_restore_revoked_credentials() -> anyhow::Result<()> {
    let db = database(2).await;
    let id = user(&db).await;
    let email: String = sqlx::query_scalar("select email from auth.users where id=$1")
        .bind(id)
        .fetch_one(&db)
        .await?;
    let mut tx = db.begin().await?;
    let reset = identity::issue_link(&mut tx, &email, "reset")
        .await?
        .unwrap();
    sqlx::query("insert into auth.passwords(user_id,phc) values($1,'old')")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    identity::regenerate_codes(&mut tx, id).await?;
    tx.commit().await?;
    let password = identity::hash_password(identity::token()).await?;
    let mut operator = db.begin().await?;
    sqlx::query("select auth.manage_account($1,'disable-user')")
        .bind(id)
        .execute(&mut *operator)
        .await?;
    // Redemption sees the old link until the operator commits. It must then
    // recheck the user before setting a password or issuing an enrollment.
    let mut redeem = db.begin().await?;
    let (result, commit) = timeout(Duration::from_secs(5), async {
        tokio::join!(
            identity::redeem(&mut redeem, &reset, "reset", password),
            async {
                wait_for_waiter(&mut operator).await;
                operator.commit().await
            }
        )
    })
    .await?;
    commit?;
    assert!(result.unwrap_err().is::<identity::InvalidLink>());
    redeem.rollback().await?;
    assert!(manage(&db, id, "revoke-credentials").await.unwrap() > 0);
    let disabled: bool =
        sqlx::query_scalar("select disabled_at is not null from auth.users where id=$1")
            .bind(id)
            .fetch_one(&db)
            .await?;
    assert!(disabled);
    assert!(manage(&db, id, "reactivate-user").await.unwrap() > 0);
    let gone: bool = sqlx::query_scalar(
        "select not exists(select from auth.passwords where user_id=$1)
        and not exists(select from auth.recovery_codes where user_id=$1)",
    )
    .bind(id)
    .fetch_one(&db)
    .await?;
    assert!(gone);
    Ok(())
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL"]
async fn legacy_hash_upgrades_only_after_mfa_and_cannot_overwrite_reset() -> anyhow::Result<()> {
    use argon2::{Algorithm, Argon2, Params, PasswordHasher, Version, password_hash::SaltString};
    let db = database(2).await;
    config().keys.register(&db).await?;
    let id = user(&db).await;
    let email: String = sqlx::query_scalar("select email from auth.users where id=$1")
        .bind(id)
        .fetch_one(&db)
        .await?;
    // Existing users can authenticate with a password rejected for new writes.
    let password = "passwordpassword";
    let legacy = Argon2::new(
        Algorithm::Argon2id,
        Version::V0x13,
        Params::new(8192, 1, 1, None).unwrap(),
    )
    .hash_password(
        password.as_bytes(),
        &SaltString::generate(&mut rand_core::OsRng),
    )
    .unwrap()
    .to_string();
    sqlx::query("insert into auth.passwords(user_id,phc) values($1,$2)")
        .bind(id)
        .bind(&legacy)
        .execute(&db)
        .await?;
    sqlx::query(
        "insert into auth.factors(user_id,sealed,last_step,confirmed) values($1,'test',0,true)",
    )
    .bind(id)
    .execute(&db)
    .await?;
    let codes = identity::regenerate_codes(&mut *db.acquire().await?, id).await?;
    let current = || {
        sqlx::query_scalar::<_, String>("select phc from auth.passwords where user_id=$1")
            .bind(id)
            .fetch_one(&db)
    };
    let attempt = |code: String| {
        let mut h = HeaderMap::new();
        h.insert(header::ORIGIN, config().origin.parse().unwrap());
        login(
            State(db.clone()),
            h,
            Payload(Input {
                email: email.clone(),
                password: password.into(),
                token: String::new(),
                code,
            }),
        )
    };
    let challenge = |response: Response| async move {
        let bytes = axum::body::to_bytes(response.into_body(), 2048)
            .await
            .unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        json["data"]["challenge"].as_str().unwrap().to_owned()
    };
    let confirm = |token: String, code: String| {
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, config().origin.parse().unwrap());
        confirm_login(
            State(db.clone()),
            headers,
            Payload(Input {
                email: String::new(),
                password: String::new(),
                token,
                code,
            }),
        )
    };
    let expired = challenge(attempt(String::new()).await.unwrap()).await;
    sqlx::query("update auth.login_challenges set expires=now() where digest=$1")
        .bind(identity::digest(&expired))
        .execute(&db)
        .await?;
    assert!(matches!(
        confirm(expired, codes[0].clone()).await,
        Err(Failure::InvalidCredentials)
    ));
    let handle = challenge(attempt(String::new()).await.unwrap()).await;
    assert!(matches!(
        confirm(handle.clone(), identity::token()).await,
        Err(Failure::InvalidCredentials)
    ));
    assert!(matches!(
        attempt(identity::token()).await,
        Err(Failure::InvalidCredentials)
    ));
    assert_eq!(current().await?, legacy);
    let (first, second) = tokio::join!(
        confirm(handle.clone(), codes[0].clone()),
        confirm(handle.clone(), codes[1].clone())
    );
    assert_ne!(first.is_ok(), second.is_ok());
    assert!(matches!(
        confirm(handle, codes[2].clone()).await,
        Err(Failure::InvalidCredentials)
    ));
    assert!(current().await?.contains("m=19456,t=2,p=1"));
    let upgrades = || {
        sqlx::query_scalar::<_, i64>(
            "select count(*) from auth.events where user_id=$1 and event='password_rehashed'",
        )
        .bind(id)
        .fetch_one(&db)
    };
    assert_eq!(upgrades().await?, 1);

    sqlx::query("update auth.passwords set phc=$2 where user_id=$1")
        .bind(id)
        .bind(legacy)
        .execute(&db)
        .await?;
    let stale_challenge = challenge(attempt(String::new()).await.unwrap()).await;
    let stale = identity::verify_password(&db, email.clone(), password.into())
        .await?
        .unwrap();
    let replacement = identity::token();
    let hash = identity::hash_password(replacement.clone()).await?;
    let mut tx = db.begin().await?;
    let reset = identity::issue_link(&mut tx, &email, "reset")
        .await?
        .unwrap();
    identity::redeem(&mut tx, &reset, "reset", hash).await?;
    tx.commit().await?;
    let mut tx = db.begin().await?;
    assert!(identity::upgrade_password(&mut tx, &stale).await.is_err());
    assert!(
        identity::consume_challenge(&mut tx, &stale_challenge)
            .await?
            .is_none()
    );
    tx.rollback().await?;
    assert!(
        identity::verify_password(&db, email, replacement)
            .await?
            .is_some()
    );
    assert_eq!(upgrades().await?, 1);
    Ok(())
}
