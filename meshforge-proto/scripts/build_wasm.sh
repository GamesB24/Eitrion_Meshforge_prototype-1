#!/bin/sh
# Build ethri-kernels for the browser and commit the glue next to the page.
# wasm-pack is only needed on the machine that rebuilds. run.sh does not need Rust.
set -eu
cd "$(dirname "$0")/.."
rustup target add wasm32-unknown-unknown
wasm-pack build rust/ethri-kernels --target web --release --out-dir ../../frontend/wasm/ethri_kernels
rm -f frontend/wasm/ethri_kernels/.gitignore
