export class AuthUnavailable extends Error {
  constructor() {
    super('Session validation unavailable');
    this.name = 'AuthUnavailable';
    this.status = 503;
    this.code = 'unavailable';
  }
}

export function createAuth({ url, secure = true, cookieProfile = 'ferrulatch', timeoutMs = 3000, fetch: send = globalThis.fetch }) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.pathname !== '/' || target.search || target.hash) {
    throw new TypeError('Use a trusted HTTP(S) service origin');
  }
  if (cookieProfile !== 'ferrulatch' && cookieProfile !== 'authrook')
    throw new TypeError('Expected cookieProfile to be ferrulatch or authrook');
  const legacy = secure ? '__Host-ferrulatch=' : 'ferrulatch=';
  const current = secure ? '__Host-authrook=' : 'authrook=';
  const name = cookieProfile === 'authrook' ? current : legacy;
  async function getUser(request) {
    const headers = request.headers;
    const raw = typeof headers.get === 'function' ? headers.get('cookie') : headers.cookie;
    if (typeof raw !== 'string' || /[^\t\x20-\x7e]|,/.test(raw)) return null;
    const cookies = raw.split(';').map(v => v.trim())
      .filter(v => {
        const key = v.split('=', 1)[0].trimEnd() + '=';
        return key === legacy || key === current;
      });
    if (cookies.length !== 1 || !cookies[0].startsWith(name) ||
        !/^[a-zA-Z0-9_-]{43}$/.test(cookies[0].slice(name.length))) return null;
    try {
      const response = await send(new URL('/api/auth/me', target), {
        headers: { cookie: cookies[0] },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.redirected) throw new AuthUnavailable();
      if (response.status === 401) return null;
      if (response.status === 200) {
        const { data } = await response.json();
        if (typeof data?.id === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.id)
            && typeof data.email === 'string' && data.email.trim() && data.mfa === true) {
          return { id: data.id, email: data.email, mfa: true };
        }
      }
    } catch {
      // Transport errors can include sensitive details. Return a uniform error.
    }
    throw new AuthUnavailable();
  }
  function requireUser() {
    return async (req, res, next) => {
      function reject(status, code, message) {
        res.statusCode = status;
        res.setHeader?.('Cache-Control', 'no-store');
        res.setHeader?.('Content-Type', 'application/json');
        res.end(JSON.stringify({ code, message }));
      }
      let user;
      try { user = await getUser(req); }
      catch {
        return reject(503, 'unavailable', 'Session validation unavailable');
      }
      if (!user) {
        return reject(401, 'sign_in_required', 'Sign in required');
      }
      req.user = user;
      next();
    };
  }
  return { getUser, requireUser };
}
