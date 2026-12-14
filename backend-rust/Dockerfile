FROM rust:1.100.1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
RUN cargo build --locked --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 10001 bank && useradd --system -u 10001 -g 10001 bank
COPY --from=build /src/target/release/bank-lab-rust /usr/local/bin/bank-lab-rust
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/bank-lab-rust"]
