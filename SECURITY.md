# Security policy

Only the current main branch receives fixes during the alpha. FerruLatch has not undergone an independent security audit. Use synthetic identities and a disposable database when evaluating it.

## Report a vulnerability

Use [private vulnerability reporting](https://github.com/jerineacebes/ferrulatch/security/advisories/new). Include the commit, affected route, expected behavior and a minimal reproduction with synthetic data. Please keep security details out of public issues. Never send passwords, session cookies, MFA material, email links, database dumps or environment files. Test only systems you control.

## Operational boundaries

- Each deployment trusts one exact public origin. Keep the HTTP listener private behind a TLS proxy. Forward the original Origin unchanged. Enforce request timeouts, size limits and client IP limits at that edge. The [reference proxy](deploy/production/README.md) must see the actual client socket IP. FerruLatch ignores forwarding headers and applies PEER_POST_LIMIT to the proxy address.
- Restrict the service, database and email system to one project. The sample Compose database user can run migrations. Use separate migration and least-privilege runtime credentials outside the demo. Require verified TLS for remote database connections.
- Use a private random 32-byte key for each installation. Protect it separately from encrypted backups and rehearse restoration. Follow the [key rotation runbook](deploy/production/KEY_ROTATION.md) before changing keys. Keep retired versions for the lifetime of their backups. Suspected seed exposure requires secure re-enrollment. This alpha has no administrator recovery for lost factors. Password reset retains confirmed factors.
- Mailpit grants access to account setup and recovery. Never publish its ports or use it with real identities. Use authenticated STARTTLS with a verified sender for external mail. The [outbox](deploy/production/MAIL.md) encrypts recipients and tokens with a dedicated mail key. Account and link records still contain email addresses. Protect database access and backups. Delivery can repeat after a crash. Retries reuse one single-use link.
- Serve email landing pages from trusted application code on the exact configured origin. Keep them free of redirects, third-party scripts and request logging that could capture credentials. Read and clear the fragment immediately. Only submit a proof after explicit user action. Treat URL changes as an upgrade and keep issued destinations available through expiry.
- Treat setup grants and pending seeds as credentials. Only the application handling mailbox verification or authenticated replacement should receive them. Clear them after confirmation, cancellation or expiry. A reset preserves confirmed MFA. Lost codes can be regenerated with a live session, password and fresh authenticator code. If all factors and codes are gone, deny access.
- Review [authentication policies and audit access](deploy/production/POLICIES.md) before enabling traffic. Registration is open by default. The bundled common-password list is a starter set. Review its coverage and benchmark password operations on the deployment host.
- Keep the [Studio listener](deploy/production/STUDIO.md) on a private network with a dedicated HTTPS host, database login, encryption key and cookie. Protect bootstrap output as a credential. Keep administrator recovery codes offline and separate from operator access. Revoke restored Studio sessions and pending proofs before reopening any private ingress.
- Do not log authentication requests, responses, cookies or mail bodies. Treat Studio user and audit responses as sensitive. Configure [monitoring, backup reporting and audit retention](deploy/production/MANAGEMENT.md) under separate operational credentials. Restrict access to application logs and secrets.
- Isolate the [account operator](deploy/production/ACCOUNTS.md) login from the API, mail worker, rotation job and application. Record actions by immutable user UUID outside the recovery database. Credential revocation preserves confirmed MFA. Disable the account for suspected authenticator compromise.
- Enforce roles, resource ownership, revocation policy and recent authentication for sensitive operations in your application. Revalidate sessions on protected requests. Protect your frontend against script injection. Each deployment needs a distinct cookie host since cookies cross ports.
- Review dependency advisories, deployment configuration and incident procedures before considering real users.

## Release review

Follow the [qualification procedure](deploy/production/QUALIFICATION.md#security-review-record) for each candidate. Keep findings and retests private. Block promotion on high or critical advisories, secret detections, broken provenance or failed revocation. Assign lower risks to a named owner with a deadline. Require independent assessment before real accounts. Repository scanning covers selected source and lockfiles and the exported release image. Review history, external infrastructure, access controls and production secrets separately.
