export class AuthUnavailable extends Error {
  constructor() {
    super('Session validation unavailable');
    this.name = 'AuthUnavailable';
  }
}

export function createAuth({ url, secure = true, timeoutMs = 3000, fetch: send = globalThis.fetch }) {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.pathname !== '/' || target.search || target.hash) {
    throw new TypeError('Use a trusted HTTP(S) service origin');
  }
  const name = secure ? '__Host-ferrulatch=' : 'ferrulatch=';
  async function getUser(request) {
    const headers = request.headers;
    const raw = typeof headers.get === 'function' ? headers.get('cookie') : headers.cookie;
    if (typeof raw !== 'string') return null;
    const cookies = raw.split(';').map(v => v.trim()).filter(v => v.startsWith(name));
    if (cookies.length !== 1 || !/^[a-zA-Z0-9_-]{43}$/.test(cookies[0].slice(name.length))) return null;
    try {
      const response = await send(new URL('/api/auth/me', target), {
        headers: { cookie: cookies[0] },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 401) return null;
      if (response.ok) {
        const { data } = await response.json();
        if (typeof data?.id === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.id)
            && typeof data.email === 'string' && data.email && data.mfa === true) {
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
      let user;
      try { user = await getUser(req); }
      catch {
        res.statusCode = 503;
        res.end('Session validation unavailable');
        return;
      }
      if (!user) {
        res.statusCode = 401;
        res.end('Sign in required');
        return;
      }
      req.user = user;
      next();
    };
  }
  return { getUser, requireUser };
}
