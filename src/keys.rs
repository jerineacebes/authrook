//! Versioned TOTP keys. Only legacy version 1 uses the original UUID-only AAD.
use super::*;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use serde::Deserialize;
use std::collections::BTreeMap;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: i32,
    key: String,
}

pub struct FactorKeys(BTreeMap<i32, LessSafeKey>);

// Historical key-check bytes and TOTP domain are durable data formats.
const CHECK: &[u8] = b"FerruLatch MFA key check";
const BAD_CONFIG: &str = "Invalid MFA key configuration";

impl FactorKeys {
    pub fn parse(value: &str, production: bool) -> Result<Self> {
        Self::parse_excluding(value, production, &[])
    }

    pub fn parse_excluding(value: &str, production: bool, reserved: &[&str]) -> Result<Self> {
        let entries: Vec<Entry> = if value.trim_start().starts_with('[') {
            serde_json::from_str(value).map_err(|_| anyhow!(BAD_CONFIG))?
        } else {
            vec![Entry {
                id: 1,
                key: value.to_owned(),
            }]
        };
        ensure!(!entries.is_empty(), BAD_CONFIG);
        let mut keys = BTreeMap::new();
        let mut seen = std::collections::HashSet::new();
        for entry in entries {
            ensure!(
                !reserved.contains(&entry.key.as_str()),
                "Mail keys must be independent of MFA keys"
            );
            let raw: [u8; 32] = B64
                .decode(entry.key)
                .ok()
                .and_then(|v| v.try_into().ok())
                .ok_or_else(|| anyhow!(BAD_CONFIG))?;
            ensure!(
                !production || raw.iter().any(|v| *v != raw[0]),
                "Replace the test MFA key"
            );
            ensure!(
                entry.id > 0 && !keys.contains_key(&entry.id) && seen.insert(raw),
                BAD_CONFIG
            );
            let key = UnboundKey::new(&AES_256_GCM, &raw).map_err(|_| anyhow!(BAD_CONFIG))?;
            keys.insert(entry.id, LessSafeKey::new(key));
        }
        Ok(Self(keys))
    }

    fn key(&self, version: i32) -> Result<&LessSafeKey> {
        self.0
            .get(&version)
            .ok_or_else(|| anyhow!("Missing MFA key version {version}"))
    }

    pub(crate) fn seal(&self, version: i32, aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
        let nonce = random::<12>();
        let mut buf = plaintext.to_vec();
        self.key(version)?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad),
                &mut buf,
            )
            .map_err(|_| anyhow!("MFA encryption failed"))?;
        Ok([nonce.as_slice(), &buf].concat())
    }

    pub(crate) fn open(&self, version: i32, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>> {
        let mut data = sealed.to_vec();
        let (nonce, ciphertext) = data
            .split_at_mut_checked(12)
            .ok_or_else(|| anyhow!("Invalid MFA record"))?;
        let nonce =
            Nonce::try_assume_unique_for_key(nonce).map_err(|_| anyhow!("Invalid MFA nonce"))?;
        let plain = self
            .key(version)?
            .open_in_place(nonce, Aad::from(aad), ciphertext)
            .map_err(|_| anyhow!("MFA integrity check failed for version {version}"))?;
        Ok(plain.to_vec())
    }

    fn binding(id: Uuid, version: i32) -> Vec<u8> {
        if version == 1 {
            id.as_bytes().to_vec()
        } else {
            [
                b"FerruLatch:TOTP:".as_slice(),
                &version.to_be_bytes(),
                id.as_bytes(),
            ]
            .concat()
        }
    }

    pub(crate) fn encrypt(&self, id: Uuid, version: i32, seed: &[u8]) -> Result<Vec<u8>> {
        self.seal(version, &Self::binding(id, version), seed)
    }

    pub(crate) fn decrypt(&self, id: Uuid, version: i32, data: &[u8]) -> Result<Vec<u8>> {
        let seed = self.open(version, &Self::binding(id, version), data)?;
        ensure!(seed.len() == 20, "Invalid MFA seed for version {version}");
        Ok(seed)
    }

    fn check(&self, version: i32, sealed: &[u8]) -> Result<()> {
        ensure!(
            self.open(version, &version.to_be_bytes(), sealed)? == CHECK,
            "Incorrect MFA key for version {version}"
        );
        Ok(())
    }

    // Do not pin a mistaken key over an existing legacy enrollment. Concurrent
    // replicas must verify the winning check record before accepting requests.
    pub async fn register(&self, db: &PgPool) -> Result<()> {
        let mut tx = db.begin().await?;
        for &version in self.0.keys() {
            let known: Option<Vec<u8>> =
                sqlx::query_scalar("select sealed from auth.factor_key_checks where key_id=$1")
                    .bind(version)
                    .fetch_optional(&mut *tx)
                    .await?;
            if let Some(check) = known {
                self.check(version, &check)?;
                continue;
            }
            let sample: Option<(Uuid, Vec<u8>)> = sqlx::query_as(
                "select user_id,sealed from auth.factors where key_id=$1 order by user_id limit 1",
            )
            .bind(version)
            .fetch_optional(&mut *tx)
            .await?;
            if let Some((id, data)) = sample {
                self.decrypt(id, version, &data)?;
            }
            let check = self.seal(version, &version.to_be_bytes(), CHECK)?;
            sqlx::query("insert into auth.factor_key_checks(key_id,sealed) values($1,$2) on conflict do nothing")
                .bind(version).bind(check).execute(&mut *tx).await?;
        }
        self.validate(&mut tx).await?;
        self.inventory(&mut tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn validate(&self, c: &mut PgConnection) -> Result<i32> {
        let active = writer(c).await?;
        let checks: Vec<(i32, Vec<u8>, bool)> = sqlx::query_as(
            "select k.key_id,k.sealed,(exists(select from auth.factors f where f.key_id=k.key_id)
                or exists(select from auth.mfa_grants g where g.key_id=k.key_id and g.expires>now()))
             from auth.factor_key_checks k",
        )
        .fetch_all(&mut *c)
        .await?;
        ensure!(
            checks.iter().any(|(id, _, _)| *id == active),
            "Missing MFA writer check"
        );
        for (id, check, used) in checks {
            if used || id == active || self.0.contains_key(&id) {
                self.check(id, &check)?;
            }
        }
        Ok(active)
    }

    // Only startup and operator commands scan the complete version inventory.
    async fn inventory(&self, c: &mut PgConnection) -> Result<Vec<(i32, i64)>> {
        let rows: Vec<(i32, i64)> = sqlx::query_as(
            "select key_id,count(*) from auth.factors group by key_id order by key_id",
        )
        .fetch_all(&mut *c)
        .await?;
        for &(version, _) in &rows {
            self.key(version)?;
        }
        Ok(rows)
    }

    pub async fn activate(&self, db: &PgPool, target: i32) -> Result<()> {
        let mut tx = db.begin().await?;
        // The full inventory may take time. Keep it outside the writer lock.
        self.inventory(&mut tx).await?;
        lock_writer(&mut tx, true).await?;
        self.validate(&mut tx).await?;
        self.key(target)?;
        let registered: bool =
            sqlx::query_scalar("select exists(select from auth.factor_key_checks where key_id=$1)")
                .bind(target)
                .fetch_one(&mut *tx)
                .await?;
        ensure!(
            registered,
            "Deploy readers for MFA key version {target} before activation"
        );
        sqlx::query("update auth.factor_writer set key_id=$1 where singleton")
            .bind(target)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Each committed row is its own checkpoint. Skip busy factors so sign-in
    /// and password resets take priority. A later batch revisits those rows.
    pub async fn rotate_batch(&self, db: &PgPool, limit: i64) -> Result<u64> {
        ensure!((1..=1000).contains(&limit), "Batch size must be 1 to 1000");
        let mut tx = db.begin().await?;
        lock_writer(&mut tx, false).await?;
        let active = self.validate(&mut tx).await?;
        let rows: Vec<(Uuid, i32, Vec<u8>)> = sqlx::query_as(
            "select user_id,key_id,sealed from auth.factors where key_id<>$1
             order by key_id,user_id limit $2 for update skip locked",
        )
        .bind(active)
        .bind(limit)
        .fetch_all(&mut *tx)
        .await?;
        let mut ids = Vec::with_capacity(rows.len());
        let mut versions = Vec::with_capacity(rows.len());
        let mut previous = Vec::with_capacity(rows.len());
        let mut replacements = Vec::with_capacity(rows.len());
        for (id, source, old) in rows {
            let seed = self.decrypt(id, source, &old).map_err(|_| {
                anyhow!("MFA integrity failure version={source} failures=1, batch rolled back")
            })?;
            replacements.push(self.encrypt(id, active, &seed)?);
            ids.push(id);
            versions.push(source);
            previous.push(old);
        }
        // One round trip while holding row locks, even on a remote database.
        let changed = sqlx::query(
            "update auth.factors f set key_id=$1, sealed=b.replacement
             from unnest($2::uuid[], $3::int[], $4::bytea[], $5::bytea[])
                 as b(id, version, previous, replacement)
             where f.user_id=b.id and f.key_id=b.version and f.sealed=b.previous",
        )
        .bind(active)
        .bind(ids)
        .bind(versions)
        .bind(previous)
        .bind(replacements)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        tx.commit().await?;
        Ok(changed)
    }

    /// Audit a consistent snapshot in bounded pages without locking factor rows.
    pub async fn verify(&self, db: &PgPool) -> Result<()> {
        let mut tx = db.begin().await?;
        sqlx::query("set transaction isolation level repeatable read, read only")
            .execute(&mut *tx)
            .await?;
        self.validate(&mut tx).await?;
        let mut cursor = None::<Uuid>;
        let mut counts = BTreeMap::<i32, (u64, u64)>::new();
        loop {
            let rows: Vec<(Uuid, i32, Vec<u8>)> = sqlx::query_as(
                "select user_id,key_id,sealed from auth.factors
                 where ($1::uuid is null or user_id > $1) order by user_id limit 500",
            )
            .bind(cursor)
            .fetch_all(&mut *tx)
            .await?;
            if rows.is_empty() {
                break;
            }
            for (id, version, data) in rows {
                let (checked, failed) = counts.entry(version).or_default();
                *checked += 1;
                if self.decrypt(id, version, &data).is_err() {
                    *failed += 1;
                }
                cursor = Some(id);
            }
        }
        tx.commit().await?;
        for (version, (checked, failed)) in &counts {
            println!("version={version} checked={checked} failures={failed}");
        }
        ensure!(
            counts.values().all(|&(_, failed)| failed == 0),
            "MFA integrity verification failed"
        );
        Ok(())
    }

    pub async fn status(&self, db: &PgPool) -> Result<()> {
        let mut tx = db.begin().await?;
        sqlx::query("set transaction isolation level repeatable read, read only")
            .execute(&mut *tx)
            .await?;
        let active = self.validate(&mut tx).await?;
        let counts = self.inventory(&mut tx).await?;
        let pending: i64 = sqlx::query_scalar(
            "select count(*) from auth.mfa_grants where key_id<>$1 and expires>now()",
        )
        .bind(active)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        let mut remaining = 0;
        for (version, count) in counts {
            println!("version={version} factors={count}");
            if version != active {
                remaining += count;
            }
        }
        println!("active={active} remaining={remaining} pending_old_grants={pending}");
        Ok(())
    }
}

// Database-local advisory lock reserved for the FerruLatch MFA writer.
// Read the writer in a separate statement after acquisition (READ COMMITTED).
pub(crate) async fn lock_writer(c: &mut PgConnection, exclusive: bool) -> Result<()> {
    sqlx::query(if exclusive {
        "select pg_advisory_xact_lock(647522, 1)"
    } else {
        "select pg_advisory_xact_lock_shared(647522, 1)"
    })
    .execute(c)
    .await?;
    Ok(())
}

pub(crate) async fn writer(c: &mut PgConnection) -> Result<i32> {
    Ok(
        sqlx::query_scalar("select key_id from auth.factor_writer where singleton")
            .fetch_one(c)
            .await?,
    )
}
