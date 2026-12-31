# @ferrulatch/client

Browser ESM library with TypeScript declarations. Proxy /api/auth/* under the application's origin. Configure PUBLIC_ORIGIN to match. Cookies stay in the browser.

Send a generic acknowledgment after `auth.signUp({ email })` or `auth.requestPasswordReset({ email })`. The operator sets the two application paths on Core. Each email opens the corresponding page with a token in the URL fragment.

Run this handler once at entry to either page, before the router or analytics. Use the values configured for your deployment. The helper reads and clears the fragment, preserves the path, query and history state, and sends no request. It returns null for missing or malformed tokens. If clearing fails, stop before processing the proof.

~~~js
import { createClient, takeEmailToken } from '@ferrulatch/client';

const auth = createClient();
let token = takeEmailToken();
let grant;
const page = location.pathname;
if (!token) showRequestNewEmail();

// Attach this to the password form's explicit submit action.
async function submitPassword(password) {
  if (!token) return;
  let result;
  if (page === '/verify-email') result = await auth.verify({ token, password });
  else if (page === '/reset-password') result = await auth.resetPassword({ token, password });
  else throw new Error('Unknown email page');

  token = null;
  if (result.enrollment === null) return showSignIn();
  grant = result.enrollment.grant;
  showSetupKeyPrivately(result.enrollment.secret);
}

// Bind a separate action so a mistyped code can be corrected.
async function submitAuthenticatorCode(code) {
  if (!grant) return;
  const { codes } = await auth.confirmEnrollment({ grant, code });
  grant = undefined;
  showCodesForOfflineStorage(codes);
}
~~~

Call `await auth.getPolicy()` before rendering signup or new-password forms. Hide signup when `registrationOpen` is false and keep login and password recovery available. Signup still returns `accepted: true` when closed. Existing signup links stop working when registration closes.

For signup and reset, compare `Array.from(password).length` with `passwordMinChars` (default 15) and `new TextEncoder().encode(password).byteLength` with `passwordMaxBytes` (512). Do not trim the submitted password. Core also checks a local common-password list. The policy can change after the form opens. On `invalid_password`, refresh the requirements and allow another submission with the same unexpired token. Do not apply new-password checks to sign-in.

Your application supplies the form, display and prompt functions. Keep the pending grant for retries of an incorrect authenticator code. Do not replay the password submission. On `invalid_password`, correct the password before retrying. On `invalid_link`, offer a new email. After successful redemption, clear in-memory proof data as soon as each step completes. Keep the grant, password, seed and codes out of logs and persistent browser storage. Setup uses a six-digit SHA-1 TOTP with a 30-second period. The grant expires after ten minutes and cannot authorize application requests.

For subsequent sign-ins call `auth.signIn({ email, password })`. If the response contains `mfa: true`, call again with the same credentials and a fresh `code`. An unused recovery code can substitute for the authenticator. A password-only request never reveals a seed.

- If `enrollmentRequired` is true, use `requestPasswordReset({ email })` and then `resetPassword({ token, password })` with a fresh mailbox link. Follow the confirmation example if the response includes a non-null enrollment. A confirmed account keeps its factor and receives no new seed.
- Call `beginReplacement({ password, code })` with a live session and current TOTP or recovery code. Keep the old authenticator until `confirmReplacement({ grant, code })` succeeds with the same session and a code from the new seed. Save the returned codes and sign in again. A recovery code used at the first step is consumed even if setup is abandoned.
- Call `regenerateRecoveryCodes({ password, code })` with a session and a fresh TOTP to replace all eight codes. This cancels a pending swap. Use it after a lost confirmation response if sign-in with the new authenticator succeeds.
- `getUser()` returns null on HTTP 401. Use `listSessions()`, `revokeSession(id)`, `signOut()` and `signOutAll()` for session management.

Use `AuthError.code` for [service error codes](https://github.com/jerineacebes/ferrulatch#authentication-failures). Errors without a service code use `request_failed`. On HTTP 429, `retryAfterSeconds` gives the numeric Retry-After delay when available. The client never automatically retries a POST.

Transport failures, timeouts and malformed success responses throw `AuthError` with status 503 and code `unavailable`. Keep protected content closed and offer a retry. The default timeout is 10 seconds. Set `timeoutMs` on `createClient` to override it.
