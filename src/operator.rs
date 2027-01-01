use super::*;
use anyhow::{Result, ensure};

#[derive(Default)]
pub struct Patch {
    revision: i64,
    open: Option<bool>,
    minimum: Option<i32>,
    lifetime: Option<i32>,
    attempts: Option<i32>,
}

fn number(s: &str, min: i32, max: i32) -> Result<i32> {
    let n = s.parse()?;
    ensure!(
        (min..=max).contains(&n),
        "Setting must be between {min} and {max}"
    );
    Ok(n)
}

impl Patch {
    pub fn parse(mut args: impl Iterator<Item = String>) -> Result<Self> {
        let revision = args
            .next()
            .ok_or_else(|| anyhow::anyhow!("Expected policy revision"))?
            .parse()?;
        ensure!(revision > 0, "Expected positive policy revision");
        let mut patch = Self {
            revision,
            ..Self::default()
        };
        let mut changed = false;
        for field in args {
            let Some((key, value)) = field.split_once('=') else {
                anyhow::bail!("Expected setting=value")
            };
            match key {
                "registration_open" if patch.open.is_none() => patch.open = Some(value.parse()?),
                "password_min_chars" if patch.minimum.is_none() => {
                    patch.minimum = Some(number(value, 15, 64)?)
                }
                "session_seconds" if patch.lifetime.is_none() => {
                    patch.lifetime = Some(number(value, 300, 7200)?)
                }
                "login_limit" if patch.attempts.is_none() => {
                    patch.attempts = Some(number(value, 4, 12)?)
                }
                _ => anyhow::bail!("Unknown or duplicate policy setting"),
            }
            changed = true;
        }
        ensure!(changed, "Expected at least one policy setting");
        Ok(patch)
    }

    pub async fn apply(self, db: &Db) -> Result<()> {
        let result: Option<Value> = sqlx::query_scalar("select auth.update_policy($1,$2,$3,$4,$5)")
            .bind(self.revision)
            .bind(self.open)
            .bind(self.minimum)
            .bind(self.lifetime)
            .bind(self.attempts)
            .fetch_one(db)
            .await?;
        let updated = result
            .ok_or_else(|| anyhow::anyhow!("Stale revision. Read policy-show before retrying"))?;
        println!("{updated}");
        Ok(())
    }
}

pub async fn show(db: &Db) -> Result<()> {
    let settings: Value = sqlx::query_scalar(
        "select to_jsonb(p) from (select revision,mfa_mode,registration_open,
        password_min_chars,session_seconds,login_limit from auth.read_policy()) p",
    )
    .fetch_one(db)
    .await?;
    println!("{settings}");
    Ok(())
}

pub async fn history(db: &Db, before: Option<i64>) -> Result<()> {
    let events: Vec<Value> = sqlx::query_scalar("select * from auth.audit_history($1)")
        .bind(before)
        .fetch_all(db)
        .await?;
    println!("{}", json!(events));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_edits_reject_unknown_duplicate_and_unsafe_settings() {
        let parse = |s: &str| Patch::parse(s.split_whitespace().map(str::to_owned));
        assert!(
            parse(
                "1 registration_open=false password_min_chars=64 login_limit=4 session_seconds=300"
            )
            .is_ok()
        );
        for input in [
            "",
            "0 login_limit=4",
            "1",
            "1 registration_open=yes",
            "1 registration_open=false registration_open=true",
            "1 password_min_chars=14",
            "1 password_min_chars=65",
            "1 session_seconds=299",
            "1 session_seconds=7201",
            "1 login_limit=3",
            "1 login_limit=13",
            "1 smtp_password=secret",
            "1 require_mfa=false",
        ] {
            assert!(parse(input).is_err());
        }
    }
}
