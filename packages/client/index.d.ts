export interface User { id: string; email: string; mfa: true }
export interface Session { id: string; created: string; expires: string; current: boolean }
export type SignInResult = { mfa: true; secret?: string } | { signedIn: true; codes: string[] };
export class AuthError extends Error {
  constructor(status: number, message: string);
  readonly status: number;
}
export declare function createClient(options?: { baseURL?: string; fetch?: typeof fetch }): {
  signUp(input: { email: string }): Promise<{ accepted: true }>;
  signIn(input: { email: string; password: string; code?: string }): Promise<SignInResult>;
  verify(input: { token: string; password: string }): Promise<{ updated: true }>;
  requestPasswordReset(input: { email: string }): Promise<{ accepted: true }>;
  resetPassword(input: { token: string; password: string }): Promise<{ updated: true }>;
  getUser(): Promise<User | null>;
  listSessions(): Promise<Session[]>;
  revokeSession(id: string): Promise<true>;
  signOut(): Promise<true>;
  signOutAll(): Promise<true>;
};
