import { createAuth } from '@authrook/server';

export function sessionReader(coreUrl: string) {
  const auth = createAuth({ url: coreUrl });

  return async (request: Request) => {
    const user = await auth.getUser(request);
    return user?.id ?? null;
  };
}
