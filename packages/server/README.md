# @authrook/server

Node 22+ ESM library with TypeScript declarations. Forward the single AuthRook session cookie to your trusted service for every protected request.

~~~js
import { createAuth } from '@authrook/server';

const auth = createAuth({ url: 'http://auth:8080' });
app.get('/profile', auth.requireUser(), (req, res) => res.json(req.user));
~~~

For Web Request or Node incoming messages use await auth.getUser(request). Anonymous or expired sessions return null. Unavailable or malformed identity responses throw AuthUnavailable. Express-compatible middleware sends 401 or 503 and only calls next after verification.

Missing, duplicate and malformed session cookies return null without an upstream request. The middleware now sends a JSON body containing `code` and `message` with `Cache-Control: no-store`. A missing identity produces HTTP 401 and `sign_in_required`. Transport failures, timeouts, unexpected upstream statuses and malformed success responses produce HTTP 503 and `unavailable`, matching `AuthUnavailable.status` and `AuthUnavailable.code`. Preserve the session cookie during outages.

The default secure cookie is __Host-authrook. Use secure: false only for local HTTP origins, even if your internal connection uses HTTP. Configure a fixed trusted URL, never a user-supplied URL. Use TLS on untrusted networks. timeoutMs defaults to 3000. The application must enforce its own authorization rules and protect state-changing operations against CSRF.

The verified user has an id, email and boolean mfa field. Password-only sessions are valid in some policies. For operations requiring MFA, check req.user.mfa explicitly after requireUser(). An enrolled account can still have a password-only session while MFA is disabled. Never share cached identity across requests.
