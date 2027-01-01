# Use AuthRook in an application

For the bundled example, follow the [quick start](../README.md#quick-start). For your own application, use Node.js 22.13+ on the 22.x line or Node.js 24+, npm and Docker Compose v2 with Linux amd64 containers. The commands below use a POSIX shell.

**Fresh install only for 0.2.0-alpha.2.** Use a clean project, an empty database and new keys. Keep previous sandboxes and backups separate. There is no import or in-place upgrade from earlier alphas. Use only synthetic accounts.

## Choose a matching image and archives

- **Published alpha.** [Download and verify v0.2.0-alpha.2](../RELEASING.md#verify-a-release). In the verified download directory, run `DIST="$PWD"` and `IMAGE="$(cat IMAGE)"`. This selects the image by digest.
- **Local source.** In the checkout, run `docker build -t authrook:local .` and `npm run packaging`. Set `DIST="$PWD/dist"` and `IMAGE=authrook:local`. Local archives have no release attestations.

## Install and start Core

In the same shell, change to your application's root directory. These filenames match the current alpha. Keep all three packages and the image on the same version.

~~~sh
npm install -D "$DIST/authrook-0.2.0-alpha.2.tgz"
npm install "$DIST/authrook-client-0.2.0-alpha.2.tgz" "$DIST/authrook-server-0.2.0-alpha.2.tgz"
npx authrook init --image "$IMAGE" --origin http://localhost:3000
npx authrook start
npx authrook status
~~~

Replace `http://localhost:3000` with your exact local application origin. Keep `.authrook` private and out of version control. Proxy `/api/auth/*` to the printed Core address. Implement the [email pages and sign-in flow](reference.md) and integrate the [server SDK](../packages/server/README.md). Run `npx authrook stop` to stop the project.

For guided setup, replace the init and start commands above with `npx authrook init --interactive --image "$IMAGE"`. Choose **Connect an existing app** and review the suggested ports. Run `npx authrook doctor` to check prerequisites or `npx authrook` to manage an existing project.

See the [CLI guide](../packages/cli/README.md) for Studio, custom ports and preflight checks. For isolated staging, use the matching deployment archive and [deployment runbook](../deploy/production/README.md).
