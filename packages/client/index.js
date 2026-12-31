export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

export function createClient({ baseURL = '/api/auth', fetch: send = globalThis.fetch } = {}) {
  if (!/^\/(?!\/)[a-z0-9/_-]*$/i.test(baseURL)) {
    throw new TypeError('Use a same-origin path such as /api/auth');
  }
  const base = baseURL.replace(/\/+$/, '');
  async function request(route, body) {
    const response = await send(base + '/' + route, {
      method: body ? 'POST' : 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      ...(body && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.data == null) {
      throw new AuthError(response.status, result?.message || 'Authentication request failed');
    }
    return result.data;
  }
  return {
    signUp: ({ email }) => request('signup', { email }),
    signIn: ({ email, password, code = '' }) => request('login', { email, password, code }),
    verify: ({ token, password }) => request('verify', { token, password }),
    requestPasswordReset: ({ email }) => request('forgot-password', { email }),
    resetPassword: ({ token, password }) => request('reset-password', { token, password }),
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
