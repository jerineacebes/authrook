# @ferrulatch/client

Browser ESM library with TypeScript declarations. Proxy /api/auth/* under the application's origin. Configure PUBLIC_ORIGIN to match. Cookies stay in the browser.

~~~js
import { createClient } from '@ferrulatch/client';

const auth = createClient();
await auth.signUp({ email });
// After mailbox verification, on the sign-in screen:
const challenge = await auth.signIn({ email, password });
if (challenge.mfa) {
  // Show challenge.secret privately only during first enrollment.
  const result = await auth.signIn({ email, password, code });
  // Show any result.codes once for secure offline storage.
}
const user = await auth.getUser();
~~~

Supply the second code via your form and never persist the password, seed or codes. getUser returns null for a 401. API errors throw AuthError with status. Also available: verify, requestPasswordReset, resetPassword, listSessions, revokeSession, signOut and signOutAll. See [the service API](https://github.com/jerineacebes/ferrulatch#http-api).
