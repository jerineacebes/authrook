export interface User { id: string; email: string; mfa: boolean }
export interface Incoming { headers: { cookie?: string } | Headers }
export class AuthUnavailable extends Error {
  readonly status: 503;
  readonly code: 'unavailable';
}
export declare function createAuth(options: {
  url: string; secure?: boolean; timeoutMs?: number; fetch?: typeof fetch;
}): {
  getUser(request: Incoming): Promise<User | null>;
  requireUser(): (
    req: Incoming,
    res: { statusCode: number; setHeader?(name: string, value: string): unknown; end(message: string): unknown },
    next: () => void
  ) => Promise<void>;
};
