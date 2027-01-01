use super::*;
use identity::Factor;
use mail::Notice;

#[derive(Deserialize)]
pub(super) struct Confirmation {
    grant: String,
    code: String,
}

#[derive(Deserialize)]
pub(super) struct Reauth {
    password: String,
    code: String,
}

pub(super) fn setup((grant, secret): (String, String)) -> Value {
    json!({"grant":grant,"secret":secret})
}

pub(super) async fn confirm(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(body): Payload<Confirmation>,
) -> Result<Response, Failure> {
    finish(db, h, body, false).await
}

pub(super) async fn confirm_replacement(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(body): Payload<Confirmation>,
) -> Result<Response, Failure> {
    finish(db, h, body, true).await
}

async fn finish(
    db: Db,
    h: HeaderMap,
    body: Confirmation,
    replacing: bool,
) -> Result<Response, Failure> {
    let session = if replacing { Some(cookie(&h)?) } else { None };
    limit(&db, &h, "mfa-confirm", &body.grant, 8).await?;
    let mut tx = db.begin().await?;
    let policy = identity::policy(&mut *tx).await?;
    if policy.mfa_mode == "disabled" {
        return Err(Failure::InvalidCredentials);
    }
    let seconds = policy.session_seconds;
    let Some((id, email, codes)) = identity::confirm_setup(
        &mut tx,
        &config().keys,
        &body.grant,
        body.code.trim(),
        session.as_deref(),
    )
    .await?
    else {
        return Err(Failure::InvalidCredentials);
    };
    let (cookie, data) = if replacing {
        mail::notify(&mut tx, id, &email, Notice::Replaced).await?;
        (set_cookie("", 0), json!({"replaced":true,"codes":codes}))
    } else {
        mail::notify(&mut tx, id, &email, Notice::Enrolled).await?;
        let token = identity::session(&mut tx, id, true, seconds).await?;
        (
            set_cookie(&token, seconds as u32),
            json!({"signedIn":true,"codes":codes,"user":{"id":id,"email":email,"mfa":true}}),
        )
    };
    tx.commit().await?;
    Ok(([(header::SET_COOKIE, cookie)], Json(json!({"data":data}))).into_response())
}

pub(super) async fn replace(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(body): Payload<Reauth>,
) -> ApiResult {
    change(db, h, body, true).await
}

pub(super) async fn regenerate(
    State(db): State<Db>,
    h: HeaderMap,
    Payload(body): Payload<Reauth>,
) -> ApiResult {
    change(db, h, body, false).await
}

async fn change(db: Db, h: HeaderMap, body: Reauth, replacing: bool) -> ApiResult {
    let session = cookie(&h)?;
    let (id, email, true) = actor(&db, &session).await? else {
        return Err(Failure::InvalidCredentials);
    };
    limit(&db, &h, "mfa-change", &email, 8).await?;
    // Do expensive password work before taking a connection or user lock.
    let proof = identity::verify_password(&db, email.clone(), body.password)
        .await?
        .ok_or(Failure::InvalidCredentials)?;
    let mut tx = db.begin().await?;
    if identity::policy(&mut *tx).await?.mfa_mode == "disabled" {
        return Err(Failure::InvalidCredentials);
    }
    lock_owner(&mut tx, &session).await?;
    if actor(&mut *tx, &session).await?.0 != id
        || identity::authenticate(&mut tx, &proof).await? != Some(id)
    {
        return Err(Failure::InvalidCredentials);
    }
    match identity::second_factor(&mut tx, id, &config().keys, body.code.trim()).await? {
        Factor::Totp => {}
        Factor::Recovery if replacing => {
            mail::notify(&mut tx, id, &email, Notice::RecoveryUsed).await?
        }
        _ => return Err(Failure::InvalidCredentials),
    }
    identity::upgrade_password(&mut tx, &proof).await?;
    let result = if replacing {
        let pending = identity::begin_setup(&mut tx, id, &config().keys, Some(&session))
            .await?
            .ok_or(Failure::InvalidCredentials)?;
        setup(pending)
    } else {
        let codes = identity::regenerate_codes(&mut tx, id).await?;
        identity::event(&mut tx, Some(id), "recovery_codes_regenerated").await?;
        mail::notify(&mut tx, id, &email, Notice::CodesRegenerated).await?;
        json!({"codes":codes})
    };
    tx.commit().await?;
    Ok(Json(json!({"data":result})))
}
