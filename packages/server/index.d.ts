export interface User { id: string; email: string; mfa: true }
export interface Incoming { headers: { cookie?: string } | Headers }
export class AuthUnavailable extends Error {}
export declare function createAuth(options: {
  url: string; secure?: boolean; timeoutMs?: number; fetch?: typeof fetch;
}): {
  getUser(request: Incoming): Promise<User | null>;
  requireUser(): (
    req: Incoming,
    res: { statusCode: number; end(message: string): unknown },
    next: () => void
  ) => Promise<void>;
};
