# Security policy

Only the current main branch receives fixes during the alpha. FerruLatch has not undergone an independent security audit. Use synthetic identities and a disposable database when evaluating it.

## Report a vulnerability

Use [private vulnerability reporting](https://github.com/jerineacebes/ferrulatch/security/advisories/new). Include the commit, affected route, expected behavior and a minimal reproduction with synthetic data. Please keep security details out of public issues. Never send passwords, session cookies, MFA material, email links, database dumps or environment files. Test only systems you control.

## Operational boundaries

- Each deployment trusts one exact public origin. Keep the HTTP listener private behind a TLS proxy. Forward the original Origin unchanged. Enforce request timeouts, size limits and client IP limits at that edge. Built-in peer throttling sees the proxy address behind a gateway.
- Restrict the service, database and email system to one project. The sample Compose database user can run migrations. Use separate migration and least-privilege runtime credentials outside the demo. Require verified TLS for remote database connections.
- Use a private random 32-byte key for each installation. Protect it separately from encrypted backups and rehearse restoration. There is no automated seed re-encryption or lost-factor administrator recovery in this alpha. Password reset retains confirmed factors.
- Mailpit grants access to account setup and recovery. Never publish its ports or use it with real identities. Use authenticated STARTTLS with a verified sender for external mail. Delivery is asynchronous and best effort.
- Do not log authentication requests, responses, cookies or mail bodies. Manage retention for auth.events and backups. Restrict access to application logs and secrets.
- Enforce roles, resource ownership, revocation policy and recent authentication for sensitive operations in your application. Revalidate sessions on protected requests. Protect your frontend against script injection. Each deployment needs a distinct cookie host since cookies cross ports.
- Review dependency advisories, deployment configuration and incident procedures before considering real users.
