FROM rust:1.96-bookworm AS builder
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
COPY migrations migrations
COPY src src
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/build/target \
    cargo build --locked --release && cp target/release/ferrulatch /ferrulatch

FROM debian:bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/jerineacebes/ferrulatch"
LABEL org.opencontainers.image.licenses="MIT OR Apache-2.0"
COPY LICENSE-* /usr/share/doc/ferrulatch/
COPY --from=builder /ferrulatch /usr/local/bin/ferrulatch
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["ferrulatch"]
CMD ["serve"]
