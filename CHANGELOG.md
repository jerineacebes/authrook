# Changelog

## Unreleased

- Added Studio screenshots, an architecture diagram and separate guides for [local development](docs/local.md), [installation](docs/install.md) and [integration](docs/reference.md).
- Clarified which qualification reports to expect when verifying the published alpha.
- Added issue forms and a pull request checklist.

## [0.2.0-alpha.1](https://github.com/jerineacebes/authrook/releases/tag/v0.2.0-alpha.1) · 2026-12-31 (UTC)

**Breaking change.** Start with a new project, database and keys. Earlier alpha data cannot be imported or upgraded in place.

- Core provides email verification, password recovery, TOTP enrollment, recovery codes and revocable sessions. Applications supply their own pages.
- Studio adds private user and session management, policy controls, email templates, audit history and health reporting.
- The release includes CLI, browser SDK, server SDK and deployment archives, a container image reference, checksums, a component inventory and a short qualification report.

The short synthetic checks passed. Extended soak testing and independent release review were waived for this evaluation release. See [verification instructions](RELEASING.md#verify-a-release) and the [security policy](SECURITY.md).
