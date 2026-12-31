use super::*;
use axum::http::header::RETRY_AFTER;

#[derive(Debug)]
pub enum Failure {
    InvalidRequest,
    InvalidEmail,
    InvalidPassword(i32),
    InvalidLink,
    SignInRequired,
    InvalidCredentials,
    InvalidOrigin,
    RecentRequired,
    NotFound,
    Conflict,
    MethodNotAllowed,
    TooLarge,
    UnsupportedMedia,
    RateLimited(i32),
    Unavailable,
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        use Failure::*;
        let password_message;
        let (status, code, message) = match self {
            InvalidRequest => (
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Invalid request.",
            ),
            InvalidEmail => (
                StatusCode::BAD_REQUEST,
                "invalid_email",
                "Enter a valid email address.",
            ),
            InvalidPassword(minimum) => {
                password_message = format!(
                    "Use at least {minimum} characters and at most 512 UTF-8 bytes. Avoid common passwords."
                );
                (
                    StatusCode::BAD_REQUEST,
                    "invalid_password",
                    password_message.as_str(),
                )
            }
            InvalidLink => (
                StatusCode::BAD_REQUEST,
                "invalid_link",
                "Invalid or expired link. Request another email.",
            ),
            SignInRequired => (
                StatusCode::UNAUTHORIZED,
                "sign_in_required",
                "Sign in required",
            ),
            InvalidCredentials => (
                StatusCode::UNAUTHORIZED,
                "invalid_credentials",
                "Incorrect email, password or authentication code.",
            ),
            RecentRequired => (
                StatusCode::FORBIDDEN,
                "recent_auth_required",
                "Reauthenticate with your password and authenticator.",
            ),
            InvalidOrigin => (StatusCode::FORBIDDEN, "invalid_origin", "Invalid origin"),
            Conflict => (
                StatusCode::CONFLICT,
                "conflict",
                "State changed or operation unavailable. Refresh and review before retrying.",
            ),
            NotFound => (StatusCode::NOT_FOUND, "not_found", "Route not found."),
            MethodNotAllowed => (
                StatusCode::METHOD_NOT_ALLOWED,
                "method_not_allowed",
                "Method not allowed.",
            ),
            TooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                "Request body too large.",
            ),
            UnsupportedMedia => (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "unsupported_media_type",
                "Send a JSON request.",
            ),
            RateLimited(_) => (
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                "Too many attempts. Try again later.",
            ),
            Unavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "unavailable",
                "Authentication unavailable",
            ),
        };
        let mut response =
            (status, Json(json!({ "code": code, "message": message }))).into_response();
        if let RateLimited(seconds) = self {
            response.headers_mut().insert(RETRY_AFTER, seconds.into());
        }
        response
    }
}

impl From<sqlx::Error> for Failure {
    fn from(_: sqlx::Error) -> Self {
        Self::Unavailable
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        if let Some(rejected) = error.downcast_ref::<ferrulatch::PasswordRejected>() {
            Self::InvalidPassword(rejected.0)
        } else if error.is::<ferrulatch::InvalidLink>() {
            Self::InvalidLink
        } else {
            Self::Unavailable
        }
    }
}
