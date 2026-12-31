export class AuthError extends Error {
  constructor(status, message, code = 'request_failed', retryAfterSeconds) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

const setup = value => typeof value?.grant === 'string' && /^[\w-]{43}$/.test(value.grant) &&
  typeof value.secret === 'string' && /^[A-Z2-7]{32}$/.test(value.secret) && Object.keys(value).length === 2;
const recoverySet = codes => Array.isArray(codes) && codes.length === 8 && new Set(codes).size === 8 &&
  codes.every(code => typeof code === 'string' && /^[\w-]{22}$/.test(code));

function validResult(route, data) {
  switch (route) {
    case 'policy':
      return typeof data?.registrationOpen === 'boolean' && Number.isInteger(data.passwordMinChars) &&
        data.passwordMinChars >= 15 && data.passwordMinChars <= 64 && data.passwordMaxBytes === 512 &&
        Object.keys(data).length === 3;
    case 'me':
      return uuid(data?.id) && nonempty(data.email) && data.mfa === true;
    case 'sessions':
      return Array.isArray(data) && data.every(s => uuid(s?.id) &&
        nonempty(s.created) && nonempty(s.expires) && typeof s.current === 'boolean');
    case 'login':
      if (data?.mfa === true || data?.enrollmentRequired === true) return Object.keys(data).length === 1;
      return data?.signedIn === true && Array.isArray(data.codes) && !data.codes.length &&
        Object.keys(data).length === 2;
    case 'mfa/confirm':
      return data?.signedIn === true && recoverySet(data.codes) && Object.keys(data).length === 2;
    case 'mfa/replace':
      return setup(data);
    case 'mfa/replace/confirm':
      return data?.replaced === true && recoverySet(data.codes) && Object.keys(data).length === 2;
    case 'mfa/recovery-codes':
      return recoverySet(data?.codes) && Object.keys(data).length === 1;
    case 'signup':
    case 'forgot-password':
      return data?.accepted === true;
    case 'verify':
    case 'reset-password':
      return data?.updated === true && Object.keys(data).length === 2 &&
        (setup(data.enrollment) || (route === 'reset-password' && data.enrollment === null));
    default:
      return data === true;
  }
}

function unavailable() {
  return new AuthError(503, 'Authentication unavailable', 'unavailable');
}

// Call only on the application's verification and reset pages, before
// mounting routers or analytics. Reading a fragment never redeems a link.
export function takeEmailToken() {
  const { location, history } = globalThis;
  if (!location?.hash) return null;
  const token = location.hash.slice(1);
  const clean = new URL(location.href);
  clean.hash = '';
  history.replaceState(history.state, '', clean.href);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export function createClient({ baseURL = '/api/auth', timeoutMs = 10000, fetch: send = globalThis.fetch } = {}) {
  if (!/^\/(?!\/)[a-z0-9/_-]*$/i.test(baseURL)) {
    throw new TypeError('Use a same-origin path such as /api/auth');
  }
  const base = baseURL.replace(/\/+$/, '');
  async function request(route, body) {
    let response;
    try {
      response = await send(base + '/' + route, {
        method: body ? 'POST' : 'GET',
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
        ...(body && {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      });
    } catch {
      throw unavailable();
    }
    if (!response || response.redirected || !response.status || typeof response.json !== 'function') {
      throw unavailable();
    }
    let result;
    try {
      result = await response.json();
    } catch {
      // A proxy may return a non-JSON error. Preserve its HTTP status.
      if (response.ok) throw unavailable();
    }
    if (!response.ok) {
      const retry = response.headers?.get?.('retry-after');
      const seconds = retry && /^\d+$/.test(retry) && Number.isSafeInteger(Number(retry))
        ? Number(retry) : undefined;
      const code = nonempty(result?.code) ? result.code : 'request_failed';
      const message = nonempty(result?.message) ? result.message : 'Authentication request failed';
      throw new AuthError(response.status, message, code, seconds);
    }
    if (response.status !== 200 || !validResult(route, result?.data)) throw unavailable();
    return result.data;
  }
  return {
    getPolicy: () => request('policy'),
    signUp: ({ email }) => request('signup', { email }),
    signIn: ({ email, password, code = '' }) => request('login', { email, password, code }),
    verify: ({ token, password }) => request('verify', { token, password }),
    requestPasswordReset: ({ email }) => request('forgot-password', { email }),
    resetPassword: ({ token, password }) => request('reset-password', { token, password }),
    confirmEnrollment: ({ grant, code }) => request('mfa/confirm', { grant, code }),
    beginReplacement: ({ password, code }) => request('mfa/replace', { password, code }),
    confirmReplacement: ({ grant, code }) => request('mfa/replace/confirm', { grant, code }),
    regenerateRecoveryCodes: ({ password, code }) => request('mfa/recovery-codes', { password, code }),
    getUser: async () => {
      try { return await request('me'); }
      catch (error) {
        if (error instanceof AuthError && error.status === 401) return null;
        throw error;
      }
    },
    listSessions: () => request('sessions'),
    revokeSession: id => request('revoke', { id }),
    signOut: () => request('logout', {}),
    signOutAll: () => request('logout-all', {}),
  };
}
