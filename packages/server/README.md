# @ferrulatch/server

Node 22+ ESM library with TypeScript declarations. Forward the single FerruLatch session cookie to your trusted service for every protected request.

~~~js
import { createAuth } from '@ferrulatch/server';

const auth = createAuth({ url: 'http://auth:8080' });
app.get('/profile', auth.requireUser(), (req, res) => res.json(req.user));
~~~

For Web Request or Node incoming messages use await auth.getUser(request). Anonymous or expired sessions return null. Unavailable or malformed identity responses throw AuthUnavailable. Express-compatible middleware sends 401 or 503 and only calls next after verification.

The default secure cookie is __Host-ferrulatch. Use secure: false only for local HTTP origins, even if your internal connection uses HTTP. Configure a fixed trusted URL, never a user-supplied URL. Use TLS on untrusted networks. timeoutMs defaults to 3000. The application must enforce its own authorization rules and protect state-changing operations against CSRF.
