FROM rust:1.96-bookworm@sha256:a339861ae23e9abb272cea45dfafde21760d2ce6577a70f8a926153677902663 AS builder
# Release target is Linux amd64. Keep build tools and the distro out of the runtime.
RUN rustup target add x86_64-unknown-linux-musl && apt-get update && apt-get install -y --no-install-recommends musl-tools
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
COPY migrations migrations
COPY src src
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
LABEL io.authrook.cli="1" io.authrook.schema="12"
COPY LICENSE-* /usr/share/doc/authrook/
COPY --from=builder /authrook /usr/local/bin/authrook
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["authrook"]
CMD ["serve"]
