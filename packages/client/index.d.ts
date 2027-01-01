export interface User { id: string; email: string; mfa: boolean }
export interface Session { id: string; created: string; expires: string; current: boolean }
export interface Enrollment { secret: string }
export type SignedIn = { nextStep: 'DONE'; signedIn: true; user: User; codes: [] };
export type SignInResult = { nextStep: 'VERIFY_ENROLLMENT_EMAIL' } | { nextStep: 'VERIFY_MFA' } | SignedIn;
export type Verification = {nextStep:'ENROLL_MFA'; enrollment:Enrollment} | {nextStep:'SIGN_IN'; enrollment:null};
export type AuthEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'SIGNED_OUT' | 'REVALIDATING' | 'UNAVAILABLE';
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
  readonly currentUser: User | null | undefined;
  ready(): Promise<User | null>;
  onAuthStateChange(listener:(event:AuthEvent,user:User|null|undefined)=>void): () => void;
  dispose(): void;
  captureEmailLink(): 'password' | 'enroll' | null;
  confirmSignIn(input:{code:string}): Promise<SignedIn>;
  verifyEmail(input:{token?:string; password:string}): Promise<Verification>;
  requestEnrollment(input:{email:string}): Promise<{accepted:true}>;
  requestPasswordReset(input: { email: string }): Promise<{ accepted: true }>;
  resetPassword(input:{token?:string; password:string}): Promise<Verification>;
  confirmEnrollment(input: { code: string }): Promise<{ nextStep:"DONE"; signedIn: true; user: User; codes: string[] }>;
  beginReplacement(input: { password: string; code: string }): Promise<Enrollment>;
  confirmReplacement(input: { code: string }): Promise<{ replaced: true; codes: string[] }>;
  regenerateRecoveryCodes(input: { password: string; code: string }): Promise<{ codes: string[] }>;
  getUser(): Promise<User | null>;
  listSessions(): Promise<Session[]>;
  revokeSession(id: string): Promise<true>;
  signOut(): Promise<true>;
  signOutAll(): Promise<true>;
};
