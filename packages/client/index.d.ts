export interface User { id: string; email: string; mfa: true }
export interface Session { id: string; created: string; expires: string; current: boolean }
export interface Enrollment { grant: string; secret: string }
export type SignInResult = { enrollmentRequired: true } | { mfa: true } | { signedIn: true; codes: [] };
export class AuthError extends Error {
  constructor(status: number, message: string, code?: string, retryAfterSeconds?: number);
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
}
/** Read and clear an email link fragment without submitting it. */
export declare function takeEmailToken(): string | null;
export declare function createClient(options?: { baseURL?: string; timeoutMs?: number; fetch?: typeof fetch }): {
  getPolicy(): Promise<{ registrationOpen: boolean; passwordMinChars: number; passwordMaxBytes: 512 }>;
  signUp(input: { email: string }): Promise<{ accepted: true }>;
  signIn(input: { email: string; password: string; code?: string }): Promise<SignInResult>;
  verify(input: { token: string; password: string }): Promise<{ updated: true; enrollment: Enrollment }>;
  requestPasswordReset(input: { email: string }): Promise<{ accepted: true }>;
  resetPassword(input: { token: string; password: string }): Promise<{ updated: true; enrollment: Enrollment | null }>;
  confirmEnrollment(input: { grant: string; code: string }): Promise<{ signedIn: true; codes: string[] }>;
  beginReplacement(input: { password: string; code: string }): Promise<Enrollment>;
  confirmReplacement(input: { grant: string; code: string }): Promise<{ replaced: true; codes: string[] }>;
  regenerateRecoveryCodes(input: { password: string; code: string }): Promise<{ codes: string[] }>;
  getUser(): Promise<User | null>;
  listSessions(): Promise<Session[]>;
  revokeSession(id: string): Promise<true>;
  signOut(): Promise<true>;
  signOutAll(): Promise<true>;
};
