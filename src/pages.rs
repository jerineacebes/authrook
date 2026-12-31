//! Only the operator chooses email destinations. The origin is validated
//! separately and authenticated by the mail envelope.
use anyhow::{Result, bail, ensure};
use std::env::{VarError, var};

pub struct Pages {
    verify: Vec<String>,
    reset: Vec<String>,
}

pub fn validate_path(path: &str) -> Result<()> {
    let Some(relative) = path.strip_prefix('/') else {
        bail!("Expected an absolute application path");
    };
    // Use the same unambiguous representation at the API, proxy and client.
    // Exclude encoded separators, dot segments, queries and fragments.
    ensure!(
        path.len() <= 512
            && relative.split('/').all(|part| {
                !part.is_empty()
                    && part != "."
                    && part != ".."
                    && part.bytes().all(|c| {
                        c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'~')
                    })
            }),
        "Invalid email application path"
    );
    let lower = path.to_ascii_lowercase();
    for prefix in ["/api/auth", "/health", "/metrics"] {
        ensure!(
            lower != prefix && !lower.starts_with(&format!("{prefix}/")),
            "Email application path is reserved"
        );
    }
    Ok(())
}

impl Pages {
    pub fn load(production: bool) -> Result<Self> {
        let read = |name: &str, fallback: &str| -> Result<String> {
            match var(name) {
                Ok(value) => Ok(value),
                Err(VarError::NotPresent) if !production => Ok(fallback.to_owned()),
                Err(_) => bail!("Set {name} to an application path"),
            }
        };
        let mut pages = Self::new(
            read("FERRULATCH_VERIFY_PATH", "/verify-email")?,
            read("FERRULATCH_RESET_PATH", "/reset-password")?,
        )?;
        for (kind, name) in [
            ("signup", "FERRULATCH_VERIFY_ALTERNATES"),
            ("reset", "FERRULATCH_RESET_ALTERNATES"),
        ] {
            let list = match var(name) {
                Ok(s) => s,
                Err(VarError::NotPresent) => continue,
                Err(e) => return Err(e.into()),
            };
            if !list.is_empty() {
                for path in list.split(',') {
                    pages.add(kind, path)?;
                }
            }
        }
        Ok(pages)
    }

    fn add(&mut self, kind: &str, path: &str) -> Result<()> {
        validate_path(path)?;
        ensure!(
            !self
                .verify
                .iter()
                .chain(&self.reset)
                .any(|p| p.eq_ignore_ascii_case(path)),
            "Duplicate application path"
        );
        let options = if kind == "signup" {
            &mut self.verify
        } else {
            &mut self.reset
        };
        ensure!(options.len() < 10, "Too many application paths");
        options.push(path.into());
        Ok(())
    }

    fn new(verify: String, reset: String) -> Result<Self> {
        validate_path(&verify)?;
        validate_path(&reset)?;
        ensure!(
            !verify.eq_ignore_ascii_case(&reset),
            "Use distinct email application paths"
        );
        Ok(Self {
            verify: vec![verify],
            reset: vec![reset],
        })
    }

    pub fn path(&self, kind: &str) -> Result<&str> {
        Ok(&self.options(kind)?[0])
    }

    pub fn resolve(&self, kind: &str, selected: &str) -> Result<&str> {
        if selected.is_empty() {
            return self.path(kind);
        }
        self.options(kind)?
            .iter()
            .find(|p| p.as_str() == selected)
            .map(String::as_str)
            .ok_or_else(|| anyhow::anyhow!("Unapproved application path"))
    }

    pub fn options(&self, kind: &str) -> Result<&[String]> {
        match kind {
            "signup" => Ok(&self.verify),
            "reset" => Ok(&self.reset),
            _ => bail!("Invalid link purpose"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_distinct_application_paths() {
        for bad in [
            "",
            "/",
            "verify",
            "//other.test",
            "https://other.test/reset",
            "/a//b",
            "/a/../b",
            "/./c",
            "/%2f%2fother",
            "/a%5cb",
            "/a\\b",
            "/a?redirect=/b",
            "/a#token",
            "/a\n",
            "/a b",
            "/api/auth",
            "/API/AUTH/verify",
            "/api/auth/reset-password",
            "/health/ready",
            "/metrics",
        ] {
            assert!(validate_path(bad).is_err(), "{bad:?}");
        }
        assert!(validate_path(&format!("/{}", "x".repeat(512))).is_err());
        assert!(Pages::new("/same".into(), "/SAME".into()).is_err());
        let mut pages =
            Pages::new("/account/verify-email".into(), "/account/reset.html".into()).unwrap();
        assert_eq!(pages.path("signup").unwrap(), "/account/verify-email");
        assert_eq!(pages.path("reset").unwrap(), "/account/reset.html");
        assert!(pages.path("security").is_err());
        pages.add("signup", "/activate").unwrap();
        assert!(pages.add("reset", "/ACTIVATE").is_err());
        assert_eq!(pages.resolve("signup", "/activate").unwrap(), "/activate");
        assert!(pages.resolve("reset", "/activate").is_err());
        assert!(pages.resolve("signup", "/wrong").is_err());
    }
}
