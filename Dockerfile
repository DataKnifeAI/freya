# Shared builder compiles all Freya binaries once. Final stages only copy one
# binary. With BuildKit registry cache (GitLab CI), packaging targets after the
# first rebuild are near-instant because the builder layer is reused.
#
# Do NOT add a `# syntax=docker/dockerfile:…` line: under GitLab's
# moby/buildkit:rootless + nested rootlesskit buildkitd, the external
# dockerfile frontend fails immediately with "failed to solve: exit code: 1"
# pointing at that directive (moby/buildkit#4073 / #4556).

FROM rust:1.88-bookworm AS chef
WORKDIR /src
RUN cargo install cargo-chef --locked --version 0.1.72

FROM chef AS planner
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
COPY packs ./packs
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
# Pin toolchain before cook so deps and final build use the same rustc
# (avoid cooking on image default then rebuilding after rust-toolchain.toml).
COPY rust-toolchain.toml ./
COPY --from=planner /src/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY packs ./packs
RUN cargo build --release \
      -p freya-operator \
      -p freya-api \
      -p freya-worker \
      -p freya-mcp

FROM gcr.io/distroless/cc-debian12:nonroot AS operator
COPY --from=builder /src/target/release/freya-operator /usr/local/bin/freya-operator
USER nonroot:nonroot
ENTRYPOINT ["/usr/local/bin/freya-operator"]

# debian slim (not distroless) so gif modality can run ffmpeg.
# UID 65532 matches the previous distroless nonroot and gallery PVC ownership.
FROM debian:bookworm-slim AS api
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 65532 nonroot \
    && useradd --uid 65532 --gid 65532 --no-create-home --shell /usr/sbin/nologin nonroot
COPY --from=builder /src/target/release/freya-api /usr/local/bin/freya-api
COPY packs /packs
USER 65532:65532
ENV FREYA_PACKS_DIR=/packs
ENTRYPOINT ["/usr/local/bin/freya-api"]

FROM gcr.io/distroless/cc-debian12:nonroot AS worker
COPY --from=builder /src/target/release/freya-worker /usr/local/bin/freya-worker
USER nonroot:nonroot
ENTRYPOINT ["/usr/local/bin/freya-worker"]

FROM gcr.io/distroless/cc-debian12:nonroot AS mcp
COPY --from=builder /src/target/release/freya-mcp /usr/local/bin/freya-mcp
USER nonroot:nonroot
ENV FREYA_MCP_BIND=0.0.0.0:8090
ENTRYPOINT ["/usr/local/bin/freya-mcp"]
