# @authrook/client

Build your own forms. Use one client per app and proxy `/api/auth/*` on the same origin. Match the SDK, Core, CLI and worker releases. Keep server-side checks on every protected request.

## Sign in

~~~js
import { createClient } from '@authrook/client';

const auth = createClient();
const unsubscribe = auth.onAuthStateChange((event, user) => render(event, user));
await auth.ready();

// On password form submission
const result = await auth.signIn({email, password});
switch (result.nextStep) {
  case 'DONE': showDashboard(result.user); break;
  case 'VERIFY_MFA': showCodeForm(); break;
  case 'VERIFY_ENROLLMENT_EMAIL': showEnrollmentRequest(); break;
}
~~~

Submit a code with `await auth.confirmSignIn({code})`. A combined form can instead call `auth.signIn({email, password, code})`. Both return the signed-in user on success. An unused recovery code works in place of an authenticator code. Drop the password after submission. A sign-in challenge lasts five minutes and allows five attempts.

## Register and enroll

1. Read `auth.getPolicy()` to check registration and password limits. Call `auth.signUp({email})` and show a generic acknowledgment. Use `auth.requestPasswordReset({email})` for recovery.
2. For an existing user who needs a first factor, call `auth.requestEnrollment({email})` on explicit request. Optional users can use the same action to opt in. This sends a dedicated link to the configured verification page. Ask for the current password on that page. Registration and password reset ask for a new password.
3. Capture the fragment on entry to a trusted email page before routing, analytics or third-party scripts. This removes it from the URL without submitting it. Keep the same client until completion.

~~~js
const kind = auth.captureEmailLink();
if (!kind) showExpiredLink();
else showPasswordForm({current: kind === 'enroll'});

async function submitPassword(password) {
  const result = isResetPage
    ? await auth.resetPassword({password})
    : await auth.verifyEmail({password});
  if (result.nextStep === 'SIGN_IN') return showSignIn();
  showSetupKeyPrivately(result.enrollment.secret);
}

async function submitAuthenticatorCode(code) {
  const {codes} = await auth.confirmEnrollment({code});
  showCodesForOfflineStorage(codes);
}
~~~

The app supplies the display functions and identifies its configured reset page. Use six-digit SHA-1 TOTP with a 30-second period. Enrollment lasts ten minutes. A mistyped code can be retried. Clear the setup key and recovery codes from the screen when finished. Never log or persist proofs, codes, passwords or setup keys.

Each client owns one pending workflow. A new flow, reload or sign-out discards it. On `restart_required`, restart login or request a new email. For interrupted first enrollment use a dedicated enrollment email. A timeout can occur after a write commits. Do not automatically replay writes.

## Sessions and events

- Construction is idle. `ready()` resolves initial identity. `currentUser` reads memory. An unknown identity is undefined and a signed-out identity is null. `getUser()` verifies with Core. Overlapping checks share a request.
- Events include INITIAL_SESSION, SIGNED_IN, SIGNED_OUT, REVALIDATING and UNAVAILABLE. Hide protected content when identity is unknown. A 401 from the identity endpoint clears the user. A 503 preserves the cookie. Offer an explicit retry.
- Supported tabs send change signals through BroadcastChannel. Sign-out clears local state and sign-in prompts a fresh check. Other tabs and remote revocations are detected on normal checks when notifications are unavailable. There is no polling. Call `unsubscribe()` to remove a listener and `auth.dispose()` when discarding the client.
- Use `listSessions()`, `revokeSession(id)`, `signOut()` and `signOutAll()`. After revocation recheck identity if the current session might have ended.
- To replace a factor, call `beginReplacement({password,code})`, display the returned secret, then call `confirmReplacement({code})`. Keep the old factor until confirmation. Save the new codes and sign in again. `regenerateRecoveryCodes({password,code})` requires a fresh authenticator code and invalidates the old codes.
- Handle AuthError using its status and code. For a 429 respect retryAfterSeconds. For invalid_password refresh policy and retry with the same unexpired proof. Measure new passwords in Unicode code points and UTF-8 bytes without trimming.

## Migrating

Replace verify with verifyEmail. Use captureEmailLink at page entry. Replace the second password submission with confirmSignIn. Branch on nextStep. Remove grant arguments from enrollment and replacement. The user mfa flag reports how the session was authenticated. A password-only session can be valid.
