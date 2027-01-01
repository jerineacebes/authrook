# AuthRook roadmap

AuthRook is in [early development](CHANGELOG.md). Use disposable projects and synthetic accounts. These milestones follow the [production readiness plan](PRODUCTION_READINESS.md) and depend on evidence, with no committed dates.

| Milestone | What needs to happen |
| --- | --- |
| Synthetic staging | Exercise Core alone and with private Studio. Verify isolation, alert routing and deployment settings. Run the [extended workload](deploy/production/QUALIFICATION.md) at the approved peak. |
| First real-user pilot | Complete independent assessment and retesting, resolve critical and high findings, rehearse recovery and rollback, and obtain pilot approval. |
| Wider rollout | Observe at least seven days of stable opt-in use with representative traffic. Review incidents and support cases before expanding. |
| Production readiness | Complete staged rollout, verify release artifacts and publish an upgrade path, support window and security response owners. |

## Scope

Keep sign-in pages and authorization in the application. Core must keep working when Studio is offline. Prebuilt user interfaces, themes and generators are deferred.

[Propose a feature](https://github.com/jerineacebes/authrook/issues/new/choose) or read the [contribution guide](CONTRIBUTING.md). Send vulnerabilities through the [private reporting channel](SECURITY.md).
