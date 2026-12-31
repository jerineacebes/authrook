# Contributing

Please discuss API or schema changes in an issue first. Follow [SECURITY.md](SECURITY.md) for security reports.

1. Work from a fresh checkout with Rust 1.96, Node 22 or newer and Docker Compose.
2. Keep the service application-neutral. Add new numbered SQL migrations instead of editing a released migration.
3. Run `cargo fmt --check` and `cargo test --locked`. Run the disposable integration test in the [quick start](README.md#quick-start).
4. Include tests for failure paths and update the API documentation. Keep credentials and personal records out of fixtures.

By submitting code, you agree to license your contributions under MIT OR Apache-2.0.
