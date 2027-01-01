use super::*;

pub struct Policy {
    pub mfa_mode: String,
    pub registration_open: bool,
    pub password_min_chars: i32,
    pub session_seconds: i32,
    pub login_limit: i32,
}

// When called inside a transaction, the shared lock lasts through commit.
// Admission checks outside a transaction are only a preflight for password writes.
pub async fn policy(db: impl sqlx::PgExecutor<'_>) -> Result<Policy> {
    let (mfa_mode,registration_open,password_min_chars,session_seconds,login_limit) =
        sqlx::query_as("select mfa_mode,registration_open,password_min_chars,session_seconds,login_limit from auth.read_policy()")
        .fetch_one(db).await?;
    Ok(Policy {
        mfa_mode,
        registration_open,
        password_min_chars,
        session_seconds,
        login_limit,
    })
}

#[derive(Debug)]
pub struct PasswordRejected(pub i32);
impl std::fmt::Display for PasswordRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("password rejected")
    }
}
impl std::error::Error for PasswordRejected {}

pub fn acceptable_password(value: &str, minimum: i32) -> bool {
    if value.len() > 512 || value.chars().count() < minimum.max(15) as usize {
        return false;
    }
    // Only the comparison key is folded. Never trim or normalize the secret
    // supplied to Argon2. Compare the whole password, not substrings.
    let key = value.trim().to_ascii_lowercase();
    !key.is_empty()
        && !include_str!("common-passwords-v1.txt")
            .lines()
            .any(|blocked| blocked == key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use sqlx::postgres::PgConnectOptions;
    use std::time::Duration;

    #[test]
    fn password_limits_and_whole_value_blocklist() {
        assert!(valid_password(&"人".repeat(15)));
        assert!(!valid_password(&"人".repeat(14)));
        assert!(valid_password(&"🦀".repeat(128)));
        assert!(!valid_password(&"🦀".repeat(129)));
        assert!(!valid_password("  PASSWORDpassword  "));
        for password in [
            "AuthRookPassword",
            "authrook1234567",
            "AuthRookStudio123456",
        ] {
            assert!(!valid_password(password));
        }
        assert!(!valid_password("correct horse battery staple"));
        assert!(valid_password(
            "a longer sentence with passwordpassword in it"
        ));
        assert!(!acceptable_password("a long passphrase", 20));
    }

    // Policy is deployment-wide, so give this test a database of its own.
    #[tokio::test]
    #[ignore = "requires disposable PostgreSQL with CREATEDB"]
    async fn concurrent_policy_changes_and_registration_cutover() -> Result<()> {
        let options: PgConnectOptions = std::env::var("TEST_DATABASE_URL")?.parse()?;
        let admin = PgPool::connect_with(options.clone()).await?;
        let name = format!("policy_{}", u64::from_be_bytes(random()));
        sqlx::query(&format!("create database {name}"))
            .execute(&admin)
            .await?;
        let db = PgPool::connect_with(options.database(&name)).await?;
        let result = tokio::time::timeout(Duration::from_secs(30), exercise(&db)).await;
        db.close().await;
        sqlx::query(&format!("drop database {name} with (force)"))
            .execute(&admin)
            .await?;
        result?
    }

    async fn exercise(db: &PgPool) -> Result<()> {
        sqlx::migrate!().run(db).await?;
        let defaults = policy(db).await?;
        assert!(defaults.registration_open);
        assert_eq!(
            (
                defaults.password_min_chars,
                defaults.session_seconds,
                defaults.login_limit
            ),
            (15, 7200, 12)
        );
        let edit = |min: i32| {
            sqlx::query_scalar::<_, Option<Value>>("select auth.update_policy(1,null,$1,null,null)")
                .bind(min)
                .fetch_one(db)
        };
        assert!(edit(14).await.is_err());
        let (a, b) = tokio::join!(edit(21), edit(22));
        assert_ne!(a?.is_some(), b?.is_some());
        let mut tx = db.begin().await?;
        let email = "new@example.test";
        let link = issue_link(&mut tx, email, "signup").await?.unwrap();
        tx.commit().await?;
        let mut tx = db.begin().await?;
        let short = hash_password("a long passphrase".into()).await?;
        let rejected = redeem(&mut tx, &link, "signup", short).await.unwrap_err();
        assert!(rejected.is::<PasswordRejected>());
        tx.rollback().await?;

        // A failed audit insert must roll back the policy and its cancellations.
        sqlx::query("alter table auth.events add constraint reject_change check(event<>'policy_updated') not valid")
            .execute(db).await?;
        let close = || {
            sqlx::query_scalar::<_, Value>("select auth.update_policy(2,false,null,null,null)")
                .fetch_one(db)
        };
        assert!(close().await.is_err());
        assert!(policy(db).await?.registration_open);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("select count(*) from auth.links")
                .fetch_one(db)
                .await?,
            1
        );
        sqlx::query("alter table auth.events drop constraint reject_change")
            .execute(db)
            .await?;

        let mut issuance = db.begin().await?;
        issue_link(&mut issuance, "race@example.test", "signup")
            .await?
            .unwrap();
        let (changed, commit) = tokio::join!(close(), async {
            while !sqlx::query_scalar::<_, bool>(
                "select exists(select from pg_locks where not granted and
                pg_backend_pid() = any(pg_blocking_pids(pid)))",
            )
            .fetch_one(&mut *issuance)
            .await?
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            issuance.commit().await
        });
        commit?;
        assert_eq!(changed?["revision"], 3);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("select count(*) from auth.links")
                .fetch_one(db)
                .await?,
            0
        );
        let mut tx = db.begin().await?;
        assert!(issue_link(&mut tx, email, "signup").await?.is_none());
        tx.commit().await?;
        sqlx::query("select auth.update_policy(3,true,null,null,null)")
            .execute(db)
            .await?;
        let mut tx = db.begin().await?;
        let err = redeem(&mut tx, &link, "signup", hash_password(token()).await?)
            .await
            .unwrap_err();
        assert!(err.is::<InvalidLink>());
        tx.rollback().await?;
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "select count(*) from auth.events where event='policy_updated'"
            )
            .fetch_one(db)
            .await?,
            3
        );

        // Neither untrusted labels nor historical arbitrary strings reach a reader.
        assert!(
            event(&mut *db.acquire().await?, None, "private_marker")
                .await
                .is_err()
        );
        sqlx::raw_sql(
            "insert into auth.events(event) select 'login_failed' from generate_series(1,50);
            insert into auth.events(event) values('private_marker')",
        )
        .execute(db)
        .await?;
        let first: Vec<Value> = sqlx::query_scalar("select * from auth.audit_history(null)")
            .fetch_all(db)
            .await?;
        assert_eq!(first.len(), 50);
        assert_eq!(first[0]["action"], "legacy");
        let cursor = first.last().unwrap()["id"]
            .as_str()
            .unwrap()
            .parse::<i64>()?;
        let rest: Vec<Value> = sqlx::query_scalar("select * from auth.audit_history($1)")
            .bind(cursor)
            .fetch_all(db)
            .await?;
        assert_eq!(rest.len(), 5);
        assert_eq!(rest[0]["id"], (cursor - 1).to_string());

        // The policy writer must see password-only sessions committed while it waited.
        let set_mode = |mode: &'static str| {
            sqlx::query(
                "select auth.apply_policy((select revision from auth.policy),
                 null,null,null,null,null,$1)",
            )
            .bind(mode)
            .execute(db)
        };
        set_mode("disabled").await?;
        let mut login = db.begin().await?;
        assert_eq!(policy(&mut *login).await?.mfa_mode, "disabled");
        let user:Uuid=sqlx::query_scalar("insert into auth.users(email,verified_at) values('race@example.test',now()) returning id")
            .fetch_one(&mut *login).await?;
        session(&mut login, user, false, 300).await?;
        session(&mut login, user, true, 300).await?;
        let mut update = Box::pin(set_mode("required"));
        assert!(
            tokio::time::timeout(Duration::from_millis(100), &mut update)
                .await
                .is_err()
        );
        login.commit().await?;
        update.await?;
        set_mode("disabled").await?;
        let remaining: Vec<bool> =
            sqlx::query_scalar("select mfa from auth.sessions where user_id=$1")
                .bind(user)
                .fetch_all(db)
                .await?;
        assert_eq!(remaining, vec![true]);
        Ok(())
    }
}
