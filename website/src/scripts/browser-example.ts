import { createClient } from '@authrook/client';

const auth = createClient();

export async function requestSignup(email: string) {
  const policy = await auth.getPolicy();
  if (policy.registrationOpen) {
    await auth.signUp({ email });
  }
}
