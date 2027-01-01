#!/usr/bin/env bash
# Build ethri-kernels (grid_astar, line_of_sight, topo_*) to WebAssembly for frontend/wasm/ethri_kernels/.
# Requires: rustup target add wasm32-unknown-unknown && cargo install wasm-bindgen-cli --version 0.2.93
set -euo pipefail
cd "$(dirname "$0")"
cargo build --target wasm32-unknown-unknown --release
wasm-bindgen --target web --out-dir ../../frontend/wasm/ethri_kernels target/wasm32-unknown-unknown/release/ethri_kernels.wasm
echo "Built frontend/wasm/ethri_kernels/"
