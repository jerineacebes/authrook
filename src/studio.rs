//! Pending and active owner bindings are persisted formats independent of product naming.
//! Studio uses a distinct encryption key and never reads Core's user tables.
use super::*;
use totp_rs::Secret;

pub const MINIMUM: i32 = 20;

pub async fn new_password(value: String) -> Result<String> {
    ensure!(
        acceptable_password(&value, MINIMUM),
        PasswordRejected(MINIMUM)
    );
    Ok(hash_password(value).await?.0)
}

pub async fn verify(value: String, phc: Option<String>) -> Result<bool> {
    if value.len() > 512 {
        return Ok(false);
    }
    let known = phc.is_some();
    Ok(password(value, phc).await?.is_some() && known)
}

pub struct Authenticator(FactorKeys);

impl Authenticator {
    pub fn load(key: &str) -> Result<Self> {
        ensure!(
            !key.trim_start().starts_with('['),
            "Expected one independent Studio key"
        );
        Ok(Self(FactorKeys::parse(key, true)?))
    }

    pub fn begin(&self, id: Uuid, grant_digest: &str) -> Result<(Vec<u8>, String)> {
        let seed = random::<20>();
        let aad = format!("FerruLatch:Studio:pending:{id}:{grant_digest}");
        let sealed = self.0.seal(1, aad.as_bytes(), &seed)?;
        Ok((sealed, Secret::Raw(seed.to_vec()).to_encoded().to_string()))
    }

    pub fn confirm(
        &self,
        id: Uuid,
        grant_digest: &str,
        pending: &[u8],
        code: &str,
    ) -> Result<Option<(Vec<u8>, i64)>> {
        let aad = format!("FerruLatch:Studio:pending:{id}:{grant_digest}");
        let seed = self.0.open(1, aad.as_bytes(), pending)?;
        let Some(step) = factor::matching_step(seed.clone(), code, -1)? else {
            return Ok(None);
        };
        let sealed = self.0.seal(
            1,
            format!("FerruLatch:Studio:active:{id}").as_bytes(),
            &seed,
        )?;
        Ok(Some((sealed, step)))
    }

    pub fn check(&self, id: Uuid, sealed: &[u8], code: &str, last: i64) -> Result<Option<i64>> {
        let seed = self.0.open(
            1,
            format!("FerruLatch:Studio:active:{id}").as_bytes(),
            sealed,
        )?;
        ensure!(seed.len() == 20, "Invalid Studio authenticator");
        factor::matching_step(seed, code, last)
    }
}
