FROM rust:1.96-bookworm@sha256:a339861ae23e9abb272cea45dfafde21760d2ce6577a70f8a926153677902663 AS builder
# Release target is Linux amd64. Keep build tools and the distro out of the runtime.
RUN rustup target add x86_64-unknown-linux-musl && apt-get update && apt-get install -y --no-install-recommends musl-tools
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
COPY migrations migrations
COPY src src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/build/target \
    cargo build --locked --release --target x86_64-unknown-linux-musl && \
    cp target/x86_64-unknown-linux-musl/release/ferrulatch /ferrulatch && \
    ! readelf -l /ferrulatch | grep -q INTERP

FROM scratch
ENV PATH=/usr/local/bin
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
LABEL org.opencontainers.image.source="https://github.com/jerineacebes/ferrulatch"
LABEL org.opencontainers.image.licenses="MIT OR Apache-2.0"
LABEL io.authrook.profiles="1"
LABEL io.ferrulatch.cli="1" io.ferrulatch.schema="12"
COPY LICENSE-* /usr/share/doc/ferrulatch/
COPY --from=builder /ferrulatch /usr/local/bin/ferrulatch
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["ferrulatch"]
CMD ["serve"]
