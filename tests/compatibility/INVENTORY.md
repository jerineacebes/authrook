# Identifier inventory at 1cb9774

The 139 tracked files contain **829 occurrences on 694 lines in 95 files**. No tracked path contains the product name. The table uses line numbers at the pinned commit. A line with multiple identifiers can appear under two decisions. Reproduce the matches with `git grep -nIi ferrulatch 1cb9774`. See the [compatibility notes](README.md) for generated resources and transition rules.

- **Rename** the product, commands, examples, package references, release plumbing and test defaults.
- **Transition** config, deployed infrastructure, credentials and client coordination. Rename fresh defaults together and support legacy installations explicitly.
- **Preserve** immutable formats, historic test inputs, blocked passwords and attribution. The [exception list](allowlist.json) identifies literal owners and retirement conditions.

| Path | Hits | Rename | Transition | Preserve |
|---|---:|---|---|---|
| [.github/actionlint.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/.github/actionlint.yaml) | 1 | 3 | — | — |
| [.github/workflows/ci.yml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/.github/workflows/ci.yml) | 3 | 81 | 56–57 | — |
| [.github/workflows/qualification.yml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/.github/workflows/qualification.yml) | 3 | 15, 41, 47 | — | — |
| [.github/workflows/release.yml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/.github/workflows/release.yml) | 4 | 56, 58, 61, 104 | — | — |
| [.gitignore](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/.gitignore) | 1 | — | 14 | — |
| [CONTRIBUTING.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/CONTRIBUTING.md) | 4 | 17–18, 24, 30 | — | — |
| [Cargo.lock](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/Cargo.lock) | 1 | 341 | — | — |
| [Cargo.toml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/Cargo.toml) | 2 | 2, 7 | — | — |
| [Dockerfile](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/Dockerfile) | 10 | 10–11, 16, 19–20, 23 | 18 | — |
| [LICENSE-MIT](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/LICENSE-MIT) | 1 | — | — | 3 |
| [PRODUCTION_READINESS.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/PRODUCTION_READINESS.md) | 2 | 1, 181 | — | — |
| [README.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/README.md) | 43 | 1, 3, 15, 25, 31, 35, 38–40, 43, 47, 50–55, 58, 65–66, 97–98, 106, 123–124, 174, 176, 180, 185–188, 194, 211 | — | — |
| [RELEASING.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/RELEASING.md) | 10 | 6, 13, 23, 30, 39, 42–44, 47 | — | — |
| [SECURITY.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/SECURITY.md) | 3 | 3, 7, 11 | — | — |
| [compose.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/compose.yaml) | 17 | 4 | 13–14, 18, 29, 38–41, 51 | — |
| [deploy/production/ACCOUNTS.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/ACCOUNTS.md) | 1 | 7 | — | — |
| [deploy/production/KEY_ROTATION.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/KEY_ROTATION.md) | 4 | 1, 8–9 | — | — |
| [deploy/production/MAIL.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/MAIL.md) | 4 | 5, 8, 57 | — | — |
| [deploy/production/MANAGEMENT.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/MANAGEMENT.md) | 1 | 85 | — | — |
| [deploy/production/POLICIES.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/POLICIES.md) | 1 | 57 | — | — |
| [deploy/production/QUALIFICATION.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/QUALIFICATION.md) | 2 | 15, 22 | — | — |
| [deploy/production/README.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/README.md) | 26 | 1, 9, 19, 24, 33–39, 60, 75–76, 78–80, 82, 93, 106 | — | — |
| [deploy/production/STUDIO.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/STUDIO.md) | 3 | 8, 25, 114 | — | — |
| [deploy/production/admin-role.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/admin-role.sql) | 6 | — | 4–9 | — |
| [deploy/production/bootstrap.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/bootstrap.sql) | 30 | — | 5–20, 23–34 | — |
| [deploy/production/check-pages.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/check-pages.mjs) | 4 | — | 3, 6 | — |
| [deploy/production/compose.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/compose.yaml) | 31 | — | 11, 16–19, 28, 40, 50, 53, 62, 65, 68, 76, 81, 100, 110, 112, 114, 116, 118, 120, 122, 124, 126, 128, 130, 132 | — |
| [deploy/production/grants.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/grants.sql) | 92 | — | 1, 4–17, 19–27, 29–30, 32–39, 41–52, 54, 57–67, 69, 74–79 | — |
| [deploy/production/nginx.conf](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/nginx.conf) | 2 | 20, 44 | — | — |
| [deploy/production/operator-role.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/operator-role.sql) | 5 | — | 4–8 | — |
| [deploy/production/rotation-role.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/rotation-role.sql) | 5 | — | 4–8 | — |
| [deploy/production/studio.conf](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/studio.conf) | 2 | 20, 43 | — | — |
| [deploy/production/studio.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/studio.yaml) | 15 | — | 12, 18, 22–25, 27, 50, 52, 54, 56 | — |
| [deploy/production/worker-role.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/deploy/production/worker-role.sql) | 4 | — | 4–7 | — |
| [init.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/init.mjs) | 4 | — | 7–8, 13 | — |
| [migrations/0001_auth.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/migrations/0001_auth.sql) | 1 | — | — | 1 |
| [package-lock.json](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/package-lock.json) | 9 | 2, 7, 237, 241, 303, 570, 574, 581, 589 | — | — |
| [package.json](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/package.json) | 1 | 2 | — | — |
| [packages/cli/README.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/README.md) | 29 | 1, 3, 7, 10–11, 14, 18, 22, 25–27, 32, 34, 38, 40, 43–44, 47, 51, 56, 60–61, 69, 71 | — | — |
| [packages/cli/bin.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/bin.js) | 17 | 11–17, 88, 121, 130, 142 | 19, 44, 50, 80, 117, 145 | — |
| [packages/cli/compose.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/compose.yaml) | 23 | 14, 39 | 3, 12–13, 17, 28, 37–40, 50–52 | — |
| [packages/cli/local.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/local.js) | 2 | — | 49–50 | — |
| [packages/cli/local/app.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/local/app.mjs) | 1 | 11 | — | — |
| [packages/cli/local/index.html](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/local/index.html) | 3 | 6, 12, 29 | — | — |
| [packages/cli/local/setup.html](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/local/setup.html) | 3 | 6, 11, 15 | — | — |
| [packages/cli/package.json](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/package.json) | 4 | 2–3, 9, 19 | — | — |
| [packages/cli/project.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/project.js) | 28 | 11, 123 | 5, 26–27, 30, 49–50, 58, 63–64, 66, 68, 70, 78, 81, 90, 108–109, 111–113, 123, 140 | — |
| [packages/cli/samples.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/samples.js) | 1 | 40 | — | — |
| [packages/cli/stack.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/stack.js) | 10 | 76, 124 | 11, 33, 47, 63, 71, 81 | — |
| [packages/cli/studio.conf](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/studio.conf) | 2 | 19, 41 | — | — |
| [packages/cli/studio.sql](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/studio.sql) | 14 | — | 3–9, 11, 16–21 | — |
| [packages/cli/studio.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/studio.yaml) | 13 | 21 | 4, 11, 14–16, 34, 43 | — |
| [packages/cli/upgrade.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/cli/upgrade.js) | 17 | — | 20, 23, 33, 35–36, 50, 56, 65–66, 68–69, 93, 95 | — |
| [packages/client/README.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/client/README.md) | 3 | 1, 10, 54 | — | — |
| [packages/client/package.json](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/client/package.json) | 3 | 2–3, 9 | — | — |
| [packages/server/README.md](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/server/README.md) | 4 | 1, 3, 6, 16 | — | — |
| [packages/server/index.js](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/server/index.js) | 2 | — | 16 | — |
| [packages/server/package.json](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/packages/server/package.json) | 3 | 2–3, 9 | — | — |
| [scripts/check-image.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/scripts/check-image.mjs) | 3 | 18 | 15–16 | — |
| [scripts/dev.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/scripts/dev.mjs) | 2 | 7 | 12 | — |
| [scripts/evidence.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/scripts/evidence.mjs) | 2 | 40, 45 | — | — |
| [scripts/pack.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/scripts/pack.mjs) | 3 | 15, 43 | — | — |
| [scripts/security.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/scripts/security.mjs) | 2 | 9, 11 | — | — |
| [src/admin.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/admin.rs) | 3 | 5 | 16, 82 | — |
| [src/admin/dashboard/index.html](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/admin/dashboard/index.html) | 2 | 7, 15 | — | — |
| [src/admin/dashboard/studio.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/admin/dashboard/studio.mjs) | 1 | — | 26 | — |
| [src/admin/dashboard/views.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/admin/dashboard/views.mjs) | 1 | 32 | — | — |
| [src/common-passwords-v1.txt](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/common-passwords-v1.txt) | 3 | — | — | 55–57 |
| [src/deployment.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/deployment.rs) | 2 | — | 9, 12 | — |
| [src/error.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/error.rs) | 2 | 118, 120 | — | — |
| [src/factor.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/factor.rs) | 1 | — | — | 66 |
| [src/http.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/http.rs) | 1 | 7 | — | — |
| [src/http/tests.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/http/tests.rs) | 2 | — | 6 | — |
| [src/keys.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/keys.rs) | 3 | 331 | — | 19, 101 |
| [src/mail.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/mail.rs) | 22 | 70, 86, 124–126, 225, 253, 318, 360, 426, 599–601, 603, 621, 640–641, 646 | 51 | 99, 337, 424 |
| [src/main.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/main.rs) | 11 | 9, 90, 108, 207, 308 | 71, 74, 76, 78–79, 272 | — |
| [src/monitor.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/monitor.rs) | 3 | 13, 30, 34 | — | — |
| [src/pages.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/pages.rs) | 4 | — | 49–50, 53–54 | — |
| [src/studio.rs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/src/studio.rs) | 4 | — | — | 36, 48, 55, 64 |
| [tests/cli.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/cli.mjs) | 28 | 14–15, 297–298 | 19, 22–23, 41, 113, 115, 163–164, 198–199, 215, 223, 228, 237, 249–252, 281, 291, 293 | — |
| [tests/deployment.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/deployment.mjs) | 8 | 9, 11 | 19–21 | — |
| [tests/legacy-cli.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/legacy-cli.yaml) | 11 | — | — | 3, 12–14, 17, 28, 37 |
| [tests/local.test.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/local.test.mjs) | 2 | — | 96, 101 | — |
| [tests/mail/compose.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/mail/compose.yaml) | 8 | — | 7, 25–28, 34–36 | — |
| [tests/mail/run.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/mail/run.mjs) | 2 | 7, 133 | — | — |
| [tests/outbox-cli.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/outbox-cli.yaml) | 15 | — | — | 3, 12–14, 17, 28, 37–38, 48 |
| [tests/packages.test.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/packages.test.mjs) | 28 | 10–11, 14, 26, 261 | 20, 23–25, 53, 65, 99, 167, 171, 177, 181–182, 270, 273–274, 276, 278–279, 281, 296 | — |
| [tests/production/client.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/production/client.mjs) | 2 | — | 61, 69 | — |
| [tests/production/compose.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/production/compose.yaml) | 3 | — | 16–17, 36 | — |
| [tests/production/run.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/production/run.mjs) | 75 | 9, 25 | 19, 21–23, 25–26, 90, 92, 94, 96–97, 99, 101–103, 107, 109–110, 115, 118–121, 124, 127–135, 141, 143–153, 156, 158–161, 171–173, 184, 194–197, 237, 277, 323, 350, 357 | — |
| [tests/production/studio.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/production/studio.mjs) | 2 | — | 11, 101 | — |
| [tests/qualification.test.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/qualification.test.mjs) | 5 | 71, 79 | 78, 84 | — |
| [tests/qualification/compose.yaml](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/qualification/compose.yaml) | 7 | — | 13–15, 57–58, 65, 67 | — |
| [tests/qualification/run.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/qualification/run.mjs) | 7 | 17 | 62, 85, 87, 134 | — |
| [tests/smoke.mjs](https://github.com/jerineacebes/ferrulatch/blob/1cb977465521e8d95da559042721107d2b45dbd8/tests/smoke.mjs) | 9 | 137–138, 181, 193 | 13–14, 110, 123, 150 | — |
