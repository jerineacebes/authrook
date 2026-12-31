use super::*;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use totp_rs::{Algorithm, Secret, TOTP};

pub enum Factor {
    Enroll(String),
    Required,
    Rejected,
    Verified(Vec<String>),
}

/// Call only after verifying the password and locking the user. Encrypt
/// each independent seed with a fresh nonce and bind it to the user UUID.
pub async fn second_factor(
    c: &mut PgConnection,
    id: Uuid,
    key: &[u8],
    code: &str,
) -> Result<Factor> {
    let cipher = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).map_err(|_| anyhow!("key"))?);
    let aad = Aad::from(id.as_bytes());
    let row: Option<(Vec<u8>, i64, bool)> = sqlx::query_as(
        "select sealed,last_step,confirmed from auth.factors where user_id=$1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *c)
    .await?;
    let (secret, last, confirmed) = if let Some((mut data, last, confirmed)) = row {
        ensure!(data.len() >= 28);
        let nonce = Nonce::try_assume_unique_for_key(&data[..12]).map_err(|_| anyhow!("nonce"))?;
        let plain = cipher
            .open_in_place(nonce, aad, &mut data[12..])
            .map_err(|_| anyhow!("factor"))?;
        (plain.to_vec(), last, confirmed)
    } else {
        let secret = random::<20>().to_vec();
        let nonce = random::<12>();
        let mut buf = secret.clone();
        cipher
            .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), aad, &mut buf)
            .map_err(|_| anyhow!("factor"))?;
        sqlx::query("insert into auth.factors values($1,$2,-1,false)")
            .bind(id)
            .bind([nonce.as_slice(), &buf].concat())
            .execute(&mut *c)
            .await?;
        (secret, -1, false)
    };
    if code.is_empty() {
        return Ok(if confirmed {
            Factor::Required
        } else {
            Factor::Enroll(Secret::Raw(secret).to_encoded().to_string())
        });
    }
    if confirmed && code.len() > 6 {
        let used = sqlx::query("delete from auth.recovery_codes where user_id=$1 and digest=$2")
            .bind(id)
            .bind(digest(code))
            .execute(&mut *c)
            .await?;
        if used.rows_affected() == 0 {
            return Ok(Factor::Rejected);
        }
        event(c, Some(id), "recovery_code_used").await?;
        return Ok(Factor::Verified(vec![]));
    }
    let totp = TOTP::new(Algorithm::SHA1, 6, 0, 30, secret)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs() as i64
        / 30;
    let Some(step) =
        (now - 1..=now + 1).find(|&step| step > last && totp.check(code, step as u64 * 30))
    else {
        return Ok(Factor::Rejected);
    };
    sqlx::query("update auth.factors set confirmed=true,last_step=$2 where user_id=$1")
        .bind(id)
        .bind(step)
        .execute(&mut *c)
        .await?;
    let mut codes = vec![];
    if !confirmed {
        for _ in 0..8 {
            let value = B64.encode(random::<16>());
            sqlx::query("insert into auth.recovery_codes values($1,$2)")
                .bind(id)
                .bind(digest(&value))
                .execute(&mut *c)
                .await?;
            codes.push(value);
        }
        event(c, Some(id), "factor_enrolled").await?;
    }
    Ok(Factor::Verified(codes))
}
