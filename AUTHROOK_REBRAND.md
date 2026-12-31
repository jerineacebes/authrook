# AuthRook rebrand

**PR 21 · One clean break for the alpha**

**Branch** `authrook-rebrand` · **Starting point** `8cf1f73` · **Candidate** `v0.2.0-alpha.1`

Ship one coherent AuthRook repository. A developer should be able to clone, build, install, configure and run AuthRook without encountering another product identity. Core stays headless. Studio remains optional and private. The demo remains separate.

## Decision and boundary

- Assume no production deployments and require a **fresh installation** for this alpha. There is no supported in-place upgrade from earlier branding. State that plainly in the release notes and quick start.
- Use one naming scheme. Remove the alternate settings, cookie profiles, installer detection, template importers and cross-brand rollback code added for the earlier migration plan. Keep useful safeguards and tests that apply to AuthRook itself.
- Leave existing local projects, volumes, keys, databases, backups and Git history untouched. Use a clean checkout, a fresh project identity, isolated cookies and an empty database. If old data must be retained, stop before switching that installation and reassess the fresh-install assumption.
- Keep the verified baseline and compatibility revisions in Git as recovery points. No extra compatibility PR, split rollout or history rewrite is needed.
- Keep repository renaming, registry changes, public publishing and production rollout outside this implementation. They require separate approval.

## Canonical names

| Surface | Target |
|---|---|
| Products | AuthRook, AuthRook Core, AuthRook Studio, AuthRook CLI, AuthRook Demo |
| Repository and OCI source | `jerineacebes/authrook` |
| Rust package, crate and executable | `authrook` |
| npm | `authrook-workspace` (private), `authrook`, `@authrook/client`, `@authrook/server` |
| Commands | `npx authrook start --studio`, `npx authrook samples`, existing npm scripts |
| Images | `authrook:local`, `authrook:dev`, `ghcr.io/jerineacebes/authrook` |
| Settings and local files | `AUTHROOK_*`, `.authrook/`, `authrook-<id>` |
| Cookie names | `authrook` on local HTTP, `__Host-authrook` on HTTPS, `__Host-authrook-admin` for Studio |
| Database and roles | `authrook` locally, `authrook_*` least-privilege roles in production |
| Artifacts | `authrook-`, `authrook-client-`, `authrook-server-`, `authrook-deployment-` followed by the version and `.tgz` |

## Implementation in one branch

Use reviewable local commits. Update coupled references and their tests together. Keep unrelated fixes, redesigns and CI optimization out of this change.

### 1. Core and stored data

- [x] Rename Cargo metadata, crate references, binary, subcommands in examples, Docker stages, entrypoint, labels and health checks. Regenerate lockfiles without unrelated dependency updates.
- [x] Use one environment prefix. Keep strict production settings, secret-file handling, validation, redacted diagnostics and proxy behavior. Remove profile flags and duplicate alias translation from Core, CLI, Compose and SDKs.
- [x] Set fixed AuthRook session names in Core, Studio and the server SDK. Keep duplicate and malformed credential rejection, host scope, expiry, logout and revocation. Preserve public routes, JSON contracts, SDK exports and application-owned email pages.
- [x] Establish the AuthRook storage format on fresh databases. Update branded MFA, setup, owner and mail binding constants, key checks, retry Message-ID domain and fixtures together. Preserve key rotation, retry stability and recovery tests. Remove the superseded product-specific password entries and keep the general password checks and AuthRook variants.
- [x] Update the branded migration comment and establish checksums on a fresh database. Keep migration order, schema behavior and version 12. Do not rewrite the migration table in any existing database. Run migrations twice and verify the second run makes no changes.

### 2. Installation, SDKs and deployment

- [x] Rename npm packages, workspace links, bin mappings, SDK imports, declaration examples, archive filenames and release assertions. Install packed archives into an empty consumer and type-check both SDKs.
- [x] Simplify the CLI to one directory, one project naming scheme and one set of stock templates. Remove obsolete image labels, importer fingerprints, alias adapters and user-facing migration prompts. Keep operation locking, incomplete-project refusal, private file handling, explicit project identity and safe interruption recovery.
- [x] Update local and production Compose, init, development scripts, SQL bootstrap, grants, role scripts, proxy upstreams, probes and image verification. Keep the production separation of privileges and optional Studio. Test compatible AuthRook updates and rollback using isolated AuthRook artifacts.
- [x] Exclude private project state from Git, Docker contexts, scans and distributions. Use a clean build checkout so pre-existing untracked alpha state cannot enter artifacts.

### 3. Studio, demo and documentation

- [x] Review the supplied `brand/` SVGs, then use the wordmark, compact mark and favicons across both appearance modes. Update titles, accessible names, setup, navigation, sign-in, CLI prompts, demo, sample commands and test mail. Use a single AuthRook sign-out channel.
- [x] Update the main and package READMEs, examples, security and contribution guides, release instructions and production runbooks. Document fresh setup and the alpha reset requirement. Remove cross-brand migration instructions.
- [x] Preserve the original MIT copyright line, Apache license and Geist attribution. The MIT copyright line is the only historical name exception.

### 4. Verification and distribution

- [x] Remove obsolete baseline inventories, legacy YAML snapshots, cross-brand fixtures and the CI build of the historical image. Retain SMTP fixes, PostgreSQL teardown fixes and useful regression coverage for account state, encrypted jobs, recovery, interrupted operations and revocation.
- [x] Update image builds, pack scripts, CI paths, workflow references, qualification evidence, component inventory, provenance expectations, scanner caches and release metadata. Check external runner and publisher prerequisites before enabling release jobs.
- [x] Check tracked filenames, text, generated pages, package contents, image metadata and executable help for the previous identity in any case. Derive the old name from the baseline Cargo manifest for a one-time audit. Review abbreviations and visual marks separately. Report any attribution exception. Do not retain an old-name inventory in the shipped tree.

## Test and review once

1. Run focused checks locally during implementation. Keep intermediate commits local.
2. From a clean candidate, run locked Rust tests including PostgreSQL, formatting, Clippy, npm clean install, audit, SDK and Studio tests, workflow lint, packaging and deployment checks.
3. Exercise Core alone, Studio onboarding, demo, samples, TLS, SMTP retries, MFA, session revocation, key rotation, restart and rollback using disposable AuthRook resources. Run the security scan, short load, failover and restore drills. Validate evidence against the candidate image and commit.
4. Review the identity audit, all four archives and the fresh-install guide. Push the complete candidate once for GitHub Verify. The current workflow can also run on PR events. Keep required checks on the final revision and batch any necessary corrections.
5. Merge the complete change as one unit. If verification fails, keep the last verified revision available. Never start an older binary against a new-format database or overwrite an older installation.

## Separate release decision

After approval, confirm control of repository, package and image destinations, review attribution and branding clearance, and configure trusted publishers and signing identities. Verify required runners, repository links, clean downloads and provenance. Follow the [qualification procedure](deploy/production/QUALIFICATION.md) for full release testing. Use a new prerelease tag and keep historical releases intact.
