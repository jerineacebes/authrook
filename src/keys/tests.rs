use super::*;
use sqlx::postgres::PgConnectOptions;

fn ring(entries: &[(i32, &str)]) -> String {
    serde_json::to_string(
        &entries
            .iter()
            .map(|(id, key)| serde_json::json!({"id":id,"key":key}))
            .collect::<Vec<_>>(),
    )
    .unwrap()
}

#[test]
fn mail_key_must_be_distinct_even_when_json_escapes_are_used() {
    let key = token();
    let escaped = format!("\\u{:04x}{}", key.as_bytes()[0], &key[1..]);
    let encoded = ring(&[(2, &key)]).replace(&key, &escaped);
    assert!(FactorKeys::parse(&encoded, true).is_ok());
    assert!(FactorKeys::parse_excluding(&encoded, true, &[&key]).is_err());
}

#[test]
fn configuration_and_ciphertext_are_bound_to_the_correct_version() {
    let one = token();
    let two = token();
    for bad in [
        ring(&[]),
        ring(&[(0, &one)]),
        ring(&[(1, &one), (1, &two)]),
        ring(&[(1, &one), (2, &one)]),
        ring(&[(1, "bad")]),
        format!("[{one}"),
    ] {
        let err = FactorKeys::parse(&bad, true).err().unwrap();
        assert!(!err.to_string().contains(&one));
    }
    let keys = FactorKeys::parse(&ring(&[(1, &one), (2, &two)]), true).unwrap();
    let id = Uuid::from_bytes(random());
    let seed = random::<20>();
    let data = keys.encrypt(id, 2, &seed).unwrap();
    assert_ne!(keys.encrypt(id, 2, &seed).unwrap(), data);
    assert_eq!(keys.decrypt(id, 2, &data).unwrap(), seed);
    assert!(keys.decrypt(Uuid::nil(), 2, &data).is_err());
    assert!(keys.decrypt(id, 3, &data).is_err());
    assert!(keys.decrypt(id, 2, &data[..8]).is_err());
    let relabeled = FactorKeys::parse(&ring(&[(3, &two)]), true).unwrap();
    assert!(relabeled.decrypt(id, 3, &data).is_err());
}

// Reproduce the previous release's UUID-only authenticated data and wire format.
fn legacy(key: &[u8; 32], id: Uuid, seed: &[u8; 20]) -> Vec<u8> {
    let cipher = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).unwrap());
    let nonce = random::<12>();
    let mut buf = seed.to_vec();
    cipher
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(id.as_bytes()),
            &mut buf,
        )
        .unwrap();
    [nonce.as_slice(), &buf].concat()
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL with CREATEDB"]
async fn migrate_resume_and_retire_keys() -> Result<()> {
    let options: PgConnectOptions = std::env::var("TEST_DATABASE_URL")?.parse()?;
    let admin = PgPool::connect_with(options.clone()).await?;
    let name = format!("rotation_{}", u64::from_be_bytes(random()));
    sqlx::query(&format!("create database {name}"))
        .execute(&admin)
        .await?;
    let db = PgPool::connect_with(options.database(&name)).await?;
    let result = exercise(&db).await;
    db.close().await;
    sqlx::query(&format!("drop database {name} with (force)"))
        .execute(&admin)
        .await?;
    result
}

async fn exercise(db: &PgPool) -> Result<()> {
    sqlx::raw_sql(include_str!("../../migrations/0001_auth.sql"))
        .execute(db)
        .await?;
    let old = random::<32>();
    let seed = random::<20>();
    let ids = [1, 2, 3, 4].map(Uuid::from_u128);
    for id in ids {
        sqlx::query("insert into auth.users(id,email) values($1,$2)")
            .bind(id)
            .bind(format!("{id}@example.test"))
            .execute(db)
            .await?;
        sqlx::query("insert into auth.factors values($1,$2,42,$3)")
            .bind(id)
            .bind(legacy(&old, id, &seed))
            .bind(true)
            .execute(db)
            .await?;
    }
    sqlx::raw_sql(include_str!("../../migrations/0002_factor_keys.sql"))
        .execute(db)
        .await?;
    sqlx::raw_sql(include_str!("../../migrations/0003_mail_outbox.sql"))
        .execute(db)
        .await?;
    // The old binary returned this unconfirmed seed after a password-only
    // login. Migration must retire the seed, preserving the account.
    let pending:Uuid=sqlx::query_scalar("insert into auth.users(email,verified_at) values('pending@example.test',now()) returning id")
        .fetch_one(db).await?;
    sqlx::query(
        "insert into auth.factors(user_id,sealed,last_step,confirmed) values($1,$2,-1,false)",
    )
    .bind(pending)
    .bind(legacy(&old, pending, &seed))
    .execute(db)
    .await?;
    for migration in [
        include_str!("../../migrations/0004_mfa_grants.sql"),
        include_str!("../../migrations/0005_headless.sql"),
        include_str!("../../migrations/0006_account_lifecycle.sql"),
        include_str!("../../migrations/0007_policies.sql"),
    ] {
        sqlx::raw_sql(migration).execute(db).await?;
    }
    let one = B64.encode(old);
    let two = token();
    let original = FactorKeys::parse(&one, true)?;
    let wrong = FactorKeys::parse(&token(), true)?;
    let both = FactorKeys::parse(&ring(&[(1, &one), (2, &two)]), true)?;
    let next = FactorKeys::parse(&ring(&[(2, &two)]), true)?;
    assert!(wrong.register(db).await.is_err());
    original.register(db).await?;
    assert!(both.activate(db, 2).await.is_err());
    both.register(db).await?;
    assert!(wrong.register(db).await.is_err());
    let mut setup = db.begin().await?;
    assert!(matches!(
        second_factor(&mut setup, pending, &both, "").await?,
        Factor::EnrollmentRequired
    ));
    let (grant, secret) = begin_setup(&mut setup, pending, &both, None)
        .await?
        .unwrap();
    let (hash, sealed): (String, Vec<u8>) =
        sqlx::query_as("select digest,sealed from auth.mfa_grants where user_id=$1")
            .bind(pending)
            .fetch_one(&mut *setup)
            .await?;
    assert!(hash == digest(&grant) && hash != grant);
    assert!(!sealed.windows(secret.len()).any(|w| w == secret.as_bytes()));
    setup.commit().await?;
    both.activate(db, 2).await?;
    assert!(original.validate(&mut *db.acquire().await?).await.is_err());
    assert!(next.register(db).await.is_err());
    assert!(both.rotate_batch(db, 0).await.is_err());
    assert!(both.rotate_batch(db, 1001).await.is_err());

    // A live enrollment holds row 1. Skip it and commit only row 2.
    let mut login = db.begin().await?;
    let challenge = second_factor(&mut login, ids[0], &both, "").await?;
    assert!(matches!(challenge, Factor::Required));
    let batch =
        tokio::time::timeout(std::time::Duration::from_secs(3), both.rotate_batch(db, 1)).await??;
    assert_eq!(batch, 1);
    assert_eq!(both.inventory(&mut login).await?, vec![(1, 3), (2, 1)]);
    login.commit().await?;

    // A failure on the last row must also roll back earlier changes in this batch.
    let original_blob: Vec<u8> =
        sqlx::query_scalar("select sealed from auth.factors where user_id=$1")
            .bind(ids[3])
            .fetch_one(db)
            .await?;
    sqlx::query(
        "update auth.factors set sealed=set_byte(sealed,0,get_byte(sealed,0) # 1) where user_id=$1",
    )
    .bind(ids[3])
    .execute(db)
    .await?;
    assert!(both.verify(db).await.is_err());
    assert!(both.rotate_batch(db, 100).await.is_err());
    assert_eq!(
        both.inventory(&mut *db.acquire().await?).await?,
        vec![(1, 3), (2, 1)]
    );
    sqlx::query("update auth.factors set sealed=$1 where user_id=$2")
        .bind(original_blob)
        .bind(ids[3])
        .execute(db)
        .await?;

    let resumed = FactorKeys::parse(&ring(&[(1, &one), (2, &two)]), true)?;
    let (a, b) = tokio::join!(resumed.rotate_batch(db, 2), both.rotate_batch(db, 2));
    assert_eq!(a? + b?, 3);
    assert_eq!(resumed.rotate_batch(db, 100).await?, 0);
    // A live grant still needs its reader even after every confirmed factor
    // has rotated. Expiry allows retirement without waiting for cleanup.
    assert!(next.register(db).await.is_err());
    sqlx::query("update auth.mfa_grants set expires=now() where user_id=$1")
        .bind(pending)
        .execute(db)
        .await?;
    next.register(db).await?;
    let mut attempt = db.begin().await?;
    assert!(
        confirm_setup(&mut attempt, &next, &grant, "000000", None)
            .await?
            .is_none()
    );
    attempt.rollback().await?;
    next.verify(db).await?;
    for id in ids {
        let (sealed, version, last, confirmed): (Vec<u8>, i32, i64, bool) = sqlx::query_as(
            "select sealed,key_id,last_step,confirmed from auth.factors where user_id=$1",
        )
        .bind(id)
        .fetch_one(db)
        .await?;
        assert_eq!((version, last, confirmed), (2, 42, true));
        assert_eq!(next.decrypt(id, version, &sealed)?, seed);
    }
    // Compatible readers can switch the writer back without reverting the schema.
    both.activate(db, 1).await?;
    assert_eq!(both.rotate_batch(db, 100).await?, 4);
    original.register(db).await?;
    Ok(())
}

#[test]
fn legacy_user_and_owner_records_are_readable() -> Result<()> {
    let key = token();
    let keys = FactorKeys::parse(&ring(&[(1, &key), (2, &token())]), true)?;
    let id = Uuid::from_bytes(random());
    let seed = random::<20>();
    // These expectations intentionally do not call the production binding helpers.
    let legacy = keys.seal(1, id.as_bytes(), &seed)?;
    assert_eq!(keys.decrypt(id, 1, &legacy)?, seed);
    let mut aad = b"FerruLatch:TOTP:".to_vec();
    aad.extend_from_slice(&2_i32.to_be_bytes());
    aad.extend_from_slice(id.as_bytes());
    let versioned = keys.seal(2, &aad, &seed)?;
    assert_eq!(keys.decrypt(id, 2, &versioned)?, seed);
    let check = keys.seal(2, &2_i32.to_be_bytes(), b"FerruLatch MFA key check")?;
    keys.check(2, &check)?;

    let owner = studio::Authenticator::load(&key)?;
    let pending = keys.seal(
        1,
        format!("FerruLatch:Studio:pending:{id}:proof").as_bytes(),
        &seed,
    )?;
    assert!(owner.confirm(id, "proof", &pending, "")?.is_none());
    assert!(owner.confirm(id, "wrong", &pending, "").is_err());
    let active = keys.seal(
        1,
        format!("FerruLatch:Studio:active:{id}").as_bytes(),
        &seed,
    )?;
    assert!(owner.check(id, &active, "", -1)?.is_none());
    let (new_pending, _) = owner.begin(id, "proof")?;
    assert_eq!(
        keys.open(
            1,
            format!("FerruLatch:Studio:pending:{id}:proof").as_bytes(),
            &new_pending
        )?
        .len(),
        20
    );
    Ok(())
}
