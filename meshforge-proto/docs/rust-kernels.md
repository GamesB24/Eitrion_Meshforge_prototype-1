# Rust kernels

`rust/ethri-kernels` is original MIT code. It exports `grid_astar` and `line_of_sight` through `wasm-bindgen`. `frontend/runtime/astar_js.js` is the same algorithm and the fallback when the WASM module does not load. Neighbour order, costs (cardinal 1000, diagonal 1414), and the octile heuristic match on purpose.

Build, from `meshforge-proto`:

```bash
./scripts/build_wasm.sh
```

That runs `wasm-pack build rust/ethri-kernels --target web --release --out-dir ../../frontend/wasm/ethri_kernels`. The built `.wasm` and the JS glue are committed so `run.sh` and `run_windows.bat` do not need Rust.

## Measured 256×256

`node scripts/bench_kernels.mjs` on 9 Dec 2026, Node 22, one seeded grid, 22% of cells blocked, 5 warmup runs then 200 timed runs. Both implementations returned the same path (length 147).

| Implementation | Median |
| --- | --- |
| JavaScript `gridAstar` | 0.566 ms |
| WASM `grid_astar` | 0.363 ms |

These medians are measured on this machine. They are not a guess and they are not a phone or a GPU figure. A different grid will take a different time. The benchmark prints the raw JSON, including `pathsMatch`.
