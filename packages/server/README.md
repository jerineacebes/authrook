# @ferrulatch/server

Node 22+ ESM library with TypeScript declarations. Forward the single FerruLatch session cookie to your trusted service for every protected request.

~~~js
import { createAuth } from '@ferrulatch/server';

const auth = createAuth({ url: 'http://auth:8080' });
app.get('/profile', auth.requireUser(), (req, res) => res.json(req.user));
~~~

For Web Request or Node incoming messages use await auth.getUser(request). Anonymous or expired sessions return null. Unavailable or malformed identity responses throw AuthUnavailable. Express-compatible middleware sends 401 or 503 and only calls next after verification.

Missing, duplicate and malformed session cookies return null without an upstream request. The middleware now sends a JSON body containing `code` and `message` with `Cache-Control: no-store`. A missing identity produces HTTP 401 and `sign_in_required`. Transport failures, timeouts, unexpected upstream statuses and malformed success responses produce HTTP 503 and `unavailable`, matching `AuthUnavailable.status` and `AuthUnavailable.code`. Preserve the session cookie during outages.

The default secure cookie is __Host-ferrulatch. Use secure: false only for local HTTP origins, even if your internal connection uses HTTP. Configure a fixed trusted URL, never a user-supplied URL. Use TLS on untrusted networks. timeoutMs defaults to 3000. The application must enforce its own authorization rules and protect state-changing operations against CSRF.

For a deployment explicitly configured with the AuthRook cookie profile, use `createAuth({ url: 'http://auth:8080', cookieProfile: 'authrook' })`. This selects `__Host-authrook` on HTTPS or `authrook` with `secure: false`. Leave `cookieProfile` at its default `'ferrulatch'` on upgraded installations. A request containing both families for the selected transport fails authentication. The browser SDK uses same-origin cookies automatically.
