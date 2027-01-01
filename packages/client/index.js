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
      return uuid(data?.id) && nonempty(data.email) && typeof data.mfa === 'boolean' && Object.keys(data).length === 3;
    case 'sessions':
      return Array.isArray(data) && data.every(s => uuid(s?.id) &&
        nonempty(s.created) && nonempty(s.expires) && typeof s.current === 'boolean');
    case 'login/confirm':
      return data?.user?.mfa === true && data.signedIn === true && validResult('login', data);
    case 'login':
      if (data?.mfa === true) return typeof data.challenge === 'string' && /^[\w-]{43}$/.test(data.challenge) && Object.keys(data).length === 2;
      if (data?.enrollmentRequired === true) return Object.keys(data).length === 1;
      return data?.signedIn === true && Array.isArray(data.codes) && !data.codes.length &&
        validResult('me',data.user) && Object.keys(data).length === 3;
    case 'mfa/confirm':
      return data?.signedIn === true && recoverySet(data.codes) && validResult('me',data.user) && data.user.mfa && Object.keys(data).length === 3;
    case 'mfa/replace':
      return setup(data);
    case 'mfa/replace/confirm':
      return data?.replaced === true && recoverySet(data.codes) && Object.keys(data).length === 2;
    case 'mfa/recovery-codes':
      return recoverySet(data?.codes) && Object.keys(data).length === 1;
    case 'mfa/request':
    case 'signup':
    case 'forgot-password':
      return data?.accepted === true && Object.keys(data).length === 1;
    case 'mfa/verify':
    case 'verify':
    case 'reset-password':
      return data?.updated === true && Object.keys(data).length === 2 &&
        (setup(data.enrollment) || (route !== 'mfa/verify' && data.enrollment === null));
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
  return /^(?:enroll\.)?[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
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
  let user, read, pending, expiry, generation = 0;
  const listeners = new Set();
  let channel;
  function publish(event, value) {
    user = value && Object.freeze({id:value.id, email:value.email, mfa:value.mfa});
    for (const listener of [...listeners]) {
      try { listener(event, user); } catch (error) { globalThis.reportError?.(error); }
    }
  }
  function invalidate() {
    generation++;
    clearTimeout(expiry);
    read = pending = undefined;
  }
  function changed(event, value, notify = true) {
    invalidate();
    publish(event, value);
    if (notify) channel?.postMessage(event);
  }
  async function protectedRequest(route, body) {
    const version = generation;
    try { return await request(route, body); }
    catch (error) {
      if (version === generation && error.code === 'sign_in_required') changed('SIGNED_OUT', null, false);
      throw error;
    }
  }
  function getUser() {
    if (read) return read;
    const version = generation;
    read = request('me').catch(error => {
      if (error.status === 401) return null;
      if (version === generation) publish('UNAVAILABLE', undefined);
      throw error;
    }).then(value => {
      if (version !== generation) throw new AuthError(409, 'Session changed', 'superseded');
      const event = user === undefined ? 'INITIAL_SESSION' : value ? 'SIGNED_IN' : 'SIGNED_OUT';
      if (user?.id !== value?.id || user?.mfa !== value?.mfa || user?.email !== value?.email ||
          user === undefined) publish(event, value);
      return user;
    }).finally(() => { if (version === generation) read = undefined; });
    return read;
  }
  if (typeof window !== 'undefined' && typeof BroadcastChannel === 'function') {
    try {
      channel = new BroadcastChannel('authrook:' + base);
      channel.onmessage = ({data}) => {
        if (data === 'SIGNED_OUT') changed(data, null, false);
        if (data === 'SIGNED_IN') {
          changed('REVALIDATING', undefined, false);
          getUser().catch(() => {});
        }
      };
    } catch { /* Partitioned contexts can deny channel access. */ }
  }
  function restart() {
    throw new AuthError(409, 'Start the authentication step again.', 'restart_required');
  }
  function proof(kind) {
    if (pending?.kind !== kind || pending.until <= Date.now()) restart();
    return pending.value;
  }
  function remember(kind, value, minutes = 10) {
    clearTimeout(expiry);
    const lifetime = minutes * 60000;
    pending = {kind, value, until: Date.now() + lifetime};
    expiry = setTimeout(() => { pending = undefined; }, lifetime);
    expiry.unref?.();
  }
  async function run(route, body, start = false) {
    if (start) invalidate();
    const version = generation;
    const result = await request(route, body);
    if (version !== generation) restart();
    if (result.signedIn) {
      changed('SIGNED_IN', result.user);
      return {...result, nextStep:'DONE'};
    }
    if (result.challenge) {
      remember('login', result.challenge, 5);
      return {nextStep:'VERIFY_MFA'};
    }
    if (result.enrollmentRequired) return {nextStep:'VERIFY_ENROLLMENT_EMAIL'};
    if (route === 'reset-password') changed('SIGNED_OUT', null);
    if (result.enrollment) {
      remember('enroll', result.enrollment.grant);
      return {nextStep:'ENROLL_MFA', enrollment:{secret:result.enrollment.secret}};
    }
    if (result.updated) {
      clearTimeout(expiry);
      pending = undefined;
      return {nextStep:'SIGN_IN', enrollment:null};
    }
    return result;
  }
  function emailAction(route, {password, token}) {
    if (!token) {
      if (pending?.kind !== 'email') captureEmailLink();
      token = proof('email');
    }
    if (token.startsWith('enroll.')) {
      if (route !== 'verify') restart();
      route = 'mfa/verify';
      token = token.slice(7);
    }
    return run(route, {token, password}, pending?.kind !== 'email');
  }
  function captureEmailLink() {
    const token = takeEmailToken();
    invalidate();
    if (token) remember('email', token, 15);
    return token?.startsWith('enroll.') ? 'enroll' : token ? 'password' : null;
  }
  async function logout(route) {
    invalidate();
    const version = generation;
    const result = await request(route, {});
    if (version !== generation) restart();
    changed('SIGNED_OUT', null);
    return result;
  }
  return {
    get currentUser() { return user; },
    ready: () => user === undefined ? getUser() : Promise.resolve(user),
    onAuthStateChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      invalidate();
      listeners.clear();
      user = undefined;
      channel?.close();
      channel = undefined;
    },
    captureEmailLink,
    getPolicy: () => request('policy'),
    signUp: ({email}) => run('signup', {email}, true),
    signIn: ({email, password, code = ''}) => run('login', {email, password, code}, true),
    confirmSignIn: async ({code}) => run('login/confirm', {token:proof('login'), code}),
    verifyEmail: async input => emailAction('verify', input),
    requestEnrollment: ({email}) => run('mfa/request', {email}, true),
    requestPasswordReset: ({email}) => run('forgot-password', {email}, true),
    resetPassword: async input => emailAction('reset-password', input),
    confirmEnrollment: async ({code}) => run('mfa/confirm', {grant:proof('enroll'), code}),
    beginReplacement: async ({password, code}) => {
      const {grant, secret} = await run('mfa/replace', {password, code}, true);
      remember('replace', grant);
      return {secret};
    },
    confirmReplacement: async ({code}) => {
      const result = await run('mfa/replace/confirm', {grant:proof('replace'), code});
      changed('SIGNED_OUT', null);
      return result;
    },
    regenerateRecoveryCodes: ({password, code}) => run('mfa/recovery-codes', {password, code}, true),
    getUser,
    listSessions: () => protectedRequest('sessions'),
    revokeSession: id => protectedRequest('revoke', {id}),
    signOut: () => logout('logout'),
    signOutAll: () => logout('logout-all'),
  };
}
