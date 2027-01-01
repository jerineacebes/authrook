FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS studio
WORKDIR /build
COPY package.json package-lock.json vite.config.mjs ./
COPY packages/cli/package.json packages/cli/
COPY packages/client/package.json packages/client/
COPY packages/server/package.json packages/server/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY src/admin/dashboard src/admin/dashboard
COPY brand brand
RUN npm run studio:build

FROM rust:1.101-bookworm@sha256:2c873f08f668851095c2df73442a1a3097ba696d5a3ad46b05b52b69cf6b2e19 AS builder
# Release target is Linux amd64. Keep build tools and the distro out of the runtime.
RUN rustup target add x86_64-unknown-linux-musl && apt-get update && apt-get install -y --no-install-recommends musl-tools
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
COPY migrations migrations
COPY src src
COPY --from=studio /build/.studio-build .studio-build
COPY brand brand
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/build/target \
    cargo build --locked --release --target x86_64-unknown-linux-musl && \
    cp target/x86_64-unknown-linux-musl/release/authrook /authrook && \
    ! readelf -l /authrook | grep -q INTERP

FROM scratch
ENV PATH=/usr/local/bin
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
LABEL org.opencontainers.image.source="https://github.com/jerineacebes/authrook"
LABEL org.opencontainers.image.licenses="MIT OR Apache-2.0"
LABEL io.authrook.cli="1" io.authrook.schema="14"
COPY LICENSE-* /usr/share/doc/authrook/
COPY --from=builder /authrook /usr/local/bin/authrook
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["authrook"]
CMD ["serve"]
