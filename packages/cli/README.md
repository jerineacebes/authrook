# FerruLatch CLI

Start a project-local development environment with Docker Compose. Requires Node 22+ and Docker Compose v2 with --wait support. Run from a trusted application directory.

~~~sh
npx ferrulatch@next init --origin http://localhost:3000
npx ferrulatch@next start
npx ferrulatch@next status
~~~

Before npm publication use the [release tarball](https://github.com/jerineacebes/ferrulatch/releases) with npx instead of ferrulatch@next. The initializer writes .ferrulatch/.env and compose.yaml once. Back up this directory securely. It contains the encryption key, database password, random Compose project name and version pin. Never share it. Use a separate local hostname or run one project at a time because cookies cross ports.

Optional init flags are --port 8080, --mail-port 8025, --origin http://localhost:8080 and --subnet 10.234.10.0/24. Choose an unused subnet only if Docker cannot allocate one. Proxy /api/auth/* from the chosen origin to the service. The demo inbox is on localhost port 8025 by default.

Use logs, stop, migrate or status as needed. Stop preserves data. Back up the database and .env before running upgrade with a newer CLI version. Upgrade pins that CLI's matching image and starts Compose including migrations. It does not rewrite the project template. Review release notes first.

Development only. See [security guidance](https://github.com/jerineacebes/ferrulatch/blob/main/SECURITY.md).
