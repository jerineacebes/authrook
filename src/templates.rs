//! Plain text only. A link must be a standalone, server-generated line.
use super::*;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    pub subject: String,
    pub body: String,
}

fn prose(s: &str) -> bool {
    s.chars()
        .all(|c| c.is_alphanumeric() || " .,!?'-()’".contains(c))
        && s.split_whitespace()
            .all(|word| !word.trim_end_matches('.').contains('.'))
}

impl Template {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.subject.len() <= 100 && !self.subject.trim().is_empty() && prose(&self.subject),
            "Invalid subject"
        );
        ensure!(
            self.body.len() <= 1200
                && self.body.matches("{{link}}").count() == 1
                && self
                    .body
                    .split('\n')
                    .all(|line| line == "{{link}}" || prose(line)),
            "Invalid template"
        );
        Ok(())
    }

    pub fn render(&self, link: &str) -> Result<String> {
        self.validate()?;
        Ok(self.body.replace("{{link}}", link))
    }
}

pub async fn read(
    c: &mut sqlx::PgConnection,
    pages: &pages::Pages,
    kind: &str,
) -> Result<(String, Template)> {
    if kind == "enroll" {
        let template = Template {
            subject: "Set up your authenticator".into(),
            body: "Use your existing password to set up an authenticator.\n{{link}}\nIgnore this email if you did not request setup.".into(),
        };
        return Ok((pages.path("signup")?.to_owned(), template));
    }
    let (path, subject, body): (String, String, String) =
        sqlx::query_as("select path,subject,body from auth.email_settings where kind=$1")
            .bind(kind)
            .fetch_one(c)
            .await?;
    let template = Template { subject, body };
    template.validate()?;
    Ok((pages.resolve(kind, &path)?.to_owned(), template))
}

pub async fn check(db: &Db, pages: &pages::Pages) -> Result<()> {
    let mut c = db.acquire().await?;
    for kind in ["signup", "reset"] {
        read(&mut c, pages, kind).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_standalone_link_and_no_header_injection() {
        let make = |title: &str, body: &str| Template {
            subject: title.into(),
            body: body.into(),
        };
        let template = make("Activate", "Welcome!\n\n{{link}}");
        assert_eq!(
            template
                .render("https://example.test/verify#proof")
                .unwrap(),
            "Welcome!\n\nhttps://example.test/verify#proof"
        );
        for title in [
            "",
            "  ",
            "Title\r\nBcc: another",
            "{{link}}",
            "evil.test",
            &"x".repeat(101),
        ] {
            assert!(make(title, "{{link}}").validate().is_err());
        }
        for body in [
            "missing",
            "{{link}}\n{{link}}",
            "{{link}}?extra",
            "{{other}}\n{{link}}",
            "<a>\n{{link}}",
            "https://other.test\n{{link}}",
            "evil.test\n{{link}}",
            "test\u{202e}\n{{link}}",
            &format!("{}\n{{{{link}}}}", "x".repeat(1200)),
        ] {
            assert!(make("Title", body).validate().is_err());
        }
    }
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL with CREATEDB"]
async fn revisions_audit_and_single_claim() -> anyhow::Result<()> {
    test_database(async |db| {
        sqlx::migrate!().run(db).await?;
        sqlx::raw_sql("update studio.owner set phc='fixture',sealed='fixture';
             select auth.observe_relay(true);
             alter table auth.events add constraint no_edit check(event<>'email_signup_updated')")
             .execute(db).await?;
        let save=||sqlx::query_scalar::<_,Option<i64>>(
            "select studio.save_email('signup',1,'','New title','{{link}}')").fetch_one(db);
        assert!(save().await.is_err());
        sqlx::query("alter table auth.events drop constraint no_edit").execute(db).await?;
        let (a,b)=tokio::try_join!(save(),save())?;
        assert_eq!(a.or(b),Some(2));
        assert!(a.is_none() || b.is_none());
        let request=||sqlx::query_scalar::<_,i32>("select studio.request_test('signup',2)").fetch_one(db);
        assert_eq!(request().await?,0);
        assert!(request().await?>0);
        let take=||sqlx::query_scalar::<_,Uuid>("select id from auth.take_test()").fetch_optional(db);
        let (a,b)=tokio::try_join!(take(),take())?;
        assert_ne!(a.is_some(),b.is_some());
        let id=a.or(b).unwrap();
        sqlx::query("select auth.report_relay($1,'accepted')").bind(id).execute(db).await?;
        let info:Value=sqlx::query_scalar("select studio.email_settings()").fetch_one(db).await?;
        assert_eq!(info["delivery"]["testState"],"accepted");
        assert_eq!(info["templates"]["signup"]["subject"],"New title");
        let events:i64=sqlx::query_scalar("select count(*) from auth.events where admin_id is not null and event in ('email_signup_updated','email_signup_test')").fetch_one(db).await?;
        assert_eq!(events,2);
        Ok(())
    }).await
}
