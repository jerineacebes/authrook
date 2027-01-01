<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/authrook-white.svg">
    <img src="brand/authrook-black.svg" alt="AuthRook" width="290">
  </picture>
</p>

<p align="center"><strong>Self-hosted authentication for one application at a time.</strong><br>
You build the sign-in screens. AuthRook handles email verification, MFA and sessions with Rust and PostgreSQL.</p>

<p align="center">
  <a href="https://github.com/jerineacebes/authrook/actions/workflows/ci.yml"><img alt="Verify on main" src="https://github.com/jerineacebes/authrook/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/jerineacebes/authrook/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/jerineacebes/authrook?color=108765"></a>
  <a href="#license"><img alt="MIT or Apache-2.0" src="https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-526479"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> Â· <a href="#architecture">Architecture</a> Â· <a href="#documentation">Documentation</a> Â· <a href="ROADMAP.md">Roadmap</a> Â· <a href="SECURITY.md">Security</a>
</p>

> **Early development · Evaluation only.** Use synthetic accounts and a disposable database. AuthRook has not been independently audited. [v0.2.0](https://github.com/jerineacebes/authrook/releases/tag/v0.2.0) requires a fresh installation.

![AuthRook Studio overview with hourly sign-ins, recent activity and service health](docs/assets/studio-overview.png)

*Studio with synthetic data.* [Browse users](docs/assets/studio-users.png) Â· [Manage an account and its sessions](docs/assets/studio-account.png)

## Quick start

With Node.js 22.13+ on 22.x or Node.js 24+ and Docker running, open a fresh directory and run the guided setup.

~~~sh
npx authrook init
~~~

Choose **Quick start** to try the demo and Studio. Choose **Connect an existing app** to use your own frontend. Run `npx authrook doctor` to check your environment.

### Run from source

Use a clean checkout, Node.js 22.13+ on the 22.x line or Node.js 24+, and Docker Compose v2 with Linux amd64 containers.

~~~sh
git clone https://github.com/jerineacebes/authrook.git
cd authrook
npm run dev
~~~

1. Open the demo URL printed in the terminal. Use a dedicated browser profile because local cookies can cross ports.
2. Run `npm run samples` in a private terminal. Sign in with a sample email, password and fresh authenticator code.
3. Follow the [Studio setup steps](docs/local.md#try-core-studio-and-the-demo-locally) to revoke the session, then try a protected action in the demo.

Run `npm run stop` to stop the stack and keep its data. Keep `.authrook` private. To resume, run `npm run dev` again.

## What you can build

| Component | What it does |
| --- | --- |
| Core | Verifies email addresses, handles password resets, enrolls TOTP authenticators and issues one-use recovery codes. |
| JavaScript SDKs | Connect your forms to Core and check the session on each protected backend request. |
| Studio | Lets one owner inspect users, revoke sessions, adjust policies and investigate email delivery through a private dashboard. |
| CLI | Manages a local Docker Compose project with PostgreSQL, a mail worker and Mailpit. |

## Architecture

Each application gets its own origin, database and keys. Core runs independently of Studio.

~~~mermaid
flowchart LR
  subgraph publicApp["Application origin"]
    UI["Your sign-in pages"] -->|"/api/auth/*"| Proxy["TLS proxy"]
    UI --> Backend["Your backend"]
  end
  Proxy --> Core["AuthRook Core"]
  Backend -->|"GET /api/auth/me"| Core
  Core --> DB[("PostgreSQL")]
  subgraph privateAdmin["Private network Â· optional"]
    Owner["Owner"] --> Studio["Studio + management API"]
  end
  Studio --> DB
  Worker["Mail worker"] -->|"Read outbox"| DB
  Worker --> SMTP["SMTP / Mailpit"]
~~~

Your backend uses the verified user ID to enforce roles and permissions. Studio uses a separate origin and separate owner sessions.

## Connect your application

[Install the CLI and SDKs](docs/install.md) and proxy `/api/auth/*` to Core on your application's origin. For example, check the registration policy when a visitor submits a signup form.

~~~js
import { createClient } from '@authrook/client';

const auth = createClient();

async function requestSignup(email) {
  const { registrationOpen } = await auth.getPolicy();
  if (registrationOpen) await auth.signUp({ email });
}
~~~

Here `email` comes from a submitted form. Show a generic acknowledgment and handle the [verification link and MFA enrollment](packages/client/README.md) on your own pages. Check each protected request with the [server SDK](packages/server/README.md).

Use the headless SDK with one form or separate screens. On a combined form pass code alongside email and password. On separate screens submit the password once.

~~~js
const result = await auth.signIn({ email, password });
if (result.nextStep === 'VERIFY_MFA') showCodeForm();
if (result.nextStep === 'VERIFY_ENROLLMENT_EMAIL') showEnrollmentRequest();
if (result.nextStep === 'DONE') showDashboard(result.user);
~~~

In the code form call `auth.confirmSignIn({ code })`. The SDK holds the challenge in memory. Use `auth.ready()` for initial identity, `auth.currentUser` for display and `auth.onAuthStateChange(listener)` for updates. Application MFA defaults to Required. Review [mode changes and schema 14 migration](deploy/production/POLICIES.md) before upgrading. Older SDKs must be replaced together with Core.

## Documentation

| Task | Guides |
| --- | --- |
| Run locally | [Demo and smoke test](docs/local.md) Â· [CLI](packages/cli/README.md) |
| Integrate | [Email pages](docs/reference.md#application-email-pages) Â· [Sign-in flow](docs/reference.md#connect-an-application) Â· [HTTP API](docs/reference.md#http-api) |
| Rehearse deployment | [Configuration](docs/reference.md#deployment-contract) Â· [Deployment](deploy/production/README.md) Â· [Key rotation](deploy/production/KEY_ROTATION.md) |
| Operate a project | [Studio](deploy/production/STUDIO.md) Â· [Private API](deploy/production/MANAGEMENT.md) Â· [Accounts](deploy/production/ACCOUNTS.md) Â· [Policies](deploy/production/POLICIES.md) Â· [Mail](deploy/production/MAIL.md) |
| Evaluate a release | [Changelog](CHANGELOG.md) Â· [Verify artifacts](RELEASING.md#verify-a-release) Â· [Qualification](deploy/production/QUALIFICATION.md) Â· [Production readiness](PRODUCTION_READINESS.md) |

## Security and contributions

[Report vulnerabilities privately](https://github.com/jerineacebes/authrook/security/advisories/new). Only `main` receives fixes. Read the [security policy](SECURITY.md) before testing and the [contributing guide](CONTRIBUTING.md) before opening a pull request.

## License

Choose either the [MIT License](LICENSE-MIT) or the [Apache License 2.0](LICENSE-APACHE). Dependencies retain their own licenses.
