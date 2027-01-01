# Changelog

## Unreleased

## [0.2.0-alpha.2](https://github.com/jerineacebes/authrook/releases/tag/v0.2.0-alpha.2)

**Evaluation only.** Start in a fresh directory with disposable data and synthetic accounts. This release uses the short qualification profile. Stable releases require extended qualification and manual approval.

- Migrated Studio to React, Vite, TypeScript and TanStack Query. Dashboard and profile reads use one request each and require schema 13.
- Run `npx authrook@next init` for guided setup with a demo, an existing app or custom settings. Use `-y` to skip prompts.
- Added framework detection, port suggestions, automatic private subnet selection, startup progress and a project menu.
- Added `authrook doctor`, command-specific help and a terminal service dashboard.

- Added Studio screenshots, an architecture diagram and separate guides for [local development](docs/local.md), [installation](docs/install.md) and [integration](docs/reference.md).
- Clarified which qualification reports to expect when verifying the published alpha.
- Added issue forms and a pull request checklist.

## [0.2.0-alpha.1](https://github.com/jerineacebes/authrook/releases/tag/v0.2.0-alpha.1) · 2026-12-31 (UTC)

**Breaking change.** Start with a new project, database and keys. Earlier alpha data cannot be imported or upgraded in place.

- Core provides email verification, password recovery, TOTP enrollment, recovery codes and revocable sessions. Applications supply their own pages.
- Studio adds private user and session management, policy controls, email templates, audit history and health reporting.
- The release includes CLI, browser SDK, server SDK and deployment archives, a container image reference, checksums, a component inventory and a short qualification report.

The short synthetic checks passed. Extended soak testing and independent release review were waived for this evaluation release. See [verification instructions](RELEASING.md#verify-a-release) and the [security policy](SECURITY.md).
