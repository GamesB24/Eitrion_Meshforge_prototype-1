#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../rust/ethri-native"
cargo build --release
mkdir -p ../../meshforge/native
cp target/release/libethri_native.* ../../meshforge/native/ 2>/dev/null || cp target/release/ethri_native.dll ../../meshforge/native/ 2>/dev/null || true
echo "Built ethri-native into meshforge/native/"
