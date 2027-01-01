import { createClient, type User } from '@authrook/client';
import { createAuth } from '@authrook/server';

const auth = createClient();
const stop = auth.onAuthStateChange((_event, current: User | null | undefined) => {
  if (current?.mfa) current.id.toUpperCase();
});
stop();

async function login(email: string, password: string, code: string) {
  const result = await auth.signIn({ email, password });
  switch (result.nextStep) {
    case 'DONE': return result.user;
    case 'VERIFY_MFA': return (await auth.confirmSignIn({ code })).user;
    case 'VERIFY_ENROLLMENT_EMAIL': return auth.requestEnrollment({ email });
    default: return result satisfies never;
  }
}

async function enroll(password: string, code: string) {
  const result = await auth.verifyEmail({ password });
  if (result.nextStep === 'SIGN_IN') return;
  // @ts-expect-error Only the SDK may access a pending grant.
  result.enrollment.grant;
  return auth.confirmEnrollment({ code });
}

async function check(request: Request, url: string): Promise<User | null> {
  return createAuth({ url }).getUser(request);
}
