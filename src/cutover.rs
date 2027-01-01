//! Exercise the destructive cutover only in a newly created test database.
use super::*;
use sqlx::postgres::PgConnectOptions;

#[tokio::test]
#[ignore = "requires disposable PostgreSQL with CREATEDB"]
async fn legacy_links_are_revoked_without_resetting_confirmed_users() -> Result<()> {
    let options: PgConnectOptions = std::env::var("TEST_DATABASE_URL")?.parse()?;
    let admin = PgPool::connect_with(options.clone()).await?;
    let name = format!("headless_{}", u64::from_be_bytes(random()));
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
    for migration in [
        include_str!("../migrations/0001_auth.sql"),
        include_str!("../migrations/0002_factor_keys.sql"),
        include_str!("../migrations/0003_mail_outbox.sql"),
        include_str!("../migrations/0004_mfa_grants.sql"),
    ] {
        sqlx::raw_sql(migration).execute(db).await?;
    }
    let keys = FactorKeys::parse(&token(), true)?;
    keys.register(db).await?;
    let mut tx = db.begin().await?;
    let id:Uuid=sqlx::query_scalar("insert into auth.users(email,verified_at) values('existing@example.test',now()) returning id")
        .fetch_one(&mut *tx).await?;
    let sealed = keys.encrypt(id, 1, &random::<20>())?;
    sqlx::query(
        "insert into auth.factors(user_id,sealed,confirmed,last_step) values($1,$2,true,42)",
    )
    .bind(id)
    .bind(&sealed)
    .execute(&mut *tx)
    .await?;
    sqlx::query("insert into auth.passwords(user_id,phc) values($1,'preserved')")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // Seed the pre-policy schema without invoking current runtime functions.
    let session = token();
    let codes = regenerate_codes(&mut tx, id).await?;
    sqlx::query("insert into auth.sessions(token,user_id,expires,mfa) values ($1,$2,now()+interval '2 hours',true)")
        .bind(digest(&session)).bind(id).execute(&mut *tx).await?;
    sqlx::query(
        "insert into auth.mfa_grants(user_id,digest,purpose,session_token,sealed,key_id)
        values ($1,'old','replace',$2,'test',1)",
    )
    .bind(id)
    .bind(digest(&session))
    .execute(&mut *tx)
    .await?;
    let (signup, reset) = (token(), token());
    sqlx::query(
        "insert into auth.links(digest,email,purpose) values ($1,'new@example.test','signup'),
        ($2,'existing@example.test','reset')",
    )
    .bind(digest(&signup))
    .bind(digest(&reset))
    .execute(&mut *tx)
    .await?;
    sqlx::raw_sql("insert into auth.mail_outbox(id,kind,link_digest,key_id,sealed,expires,lease,lease_until,attempts)
        select gen_random_uuid(), purpose,digest,'test','test',expires,
        case when purpose='reset' then gen_random_uuid() end,
        case when purpose='reset' then expires end,2 from auth.links;
        insert into auth.mail_outbox(id,kind,key_id,sealed,expires)
        values(gen_random_uuid(),'security','test','notice',now()+interval '1 day');")
        .execute(&mut *tx).await?;
    tx.commit().await?;

    let migration = include_str!("../migrations/0005_headless.sql");
    let mut tx = db.begin().await?;
    sqlx::raw_sql(migration).execute(&mut *tx).await?;
    tx.rollback().await?;
    let before: (i64, i64, i64) = sqlx::query_as(
        "select (select count(*) from auth.links),
        (select count(*) from auth.mail_outbox),(select count(*) from auth.mfa_grants)",
    )
    .fetch_one(db)
    .await?;
    assert_eq!(before, (2, 3, 1));
    let mut tx = db.begin().await?;
    sqlx::raw_sql(migration).execute(&mut *tx).await?;
    tx.commit().await?;
    sqlx::raw_sql(include_str!("../migrations/0006_account_lifecycle.sql"))
        .execute(db)
        .await?;
    sqlx::raw_sql(include_str!("../migrations/0007_policies.sql"))
        .execute(db)
        .await?;
    for migration in sqlx::migrate!().iter().filter(|m| m.version > 7) {
        sqlx::raw_sql(&migration.sql).execute(db).await?;
    }
    let remaining:bool=sqlx::query_scalar("select not exists(select from auth.links)
        and not exists(select from auth.mfa_grants)
        and not exists(select from auth.mail_outbox where kind<>'security')
        and exists(select from auth.mail_outbox where kind='security' and sealed is not null and recipient_id is null)
        and exists(select from auth.users where id=$2 and auth_epoch=0)
        and exists(select from auth.sessions where token=$1 and user_id=$2)
        and exists(select from auth.factors where user_id=$2 and sealed=$3 and confirmed and last_step=42)
        and exists(select from auth.passwords where user_id=$2 and phc='preserved')
        and exists(select from auth.recovery_codes where user_id=$2 and digest=$4)")
        .bind(digest(&session)).bind(id).bind(sealed).bind(digest(&codes[0])).fetch_one(db).await?;
    assert!(remaining);
    for (proof, purpose) in [(signup, "signup"), (reset, "reset")] {
        let mut tx = db.begin().await?;
        let result = redeem(&mut tx, &proof, purpose, NewPassword("unused".into(), 15)).await;
        assert!(result.unwrap_err().is::<InvalidLink>());
        tx.rollback().await?;
    }
    Ok(())
}
