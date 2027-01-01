# Farm arena

`farm-arena.mfproj` was saved by `scripts/build_farm_arena.mjs` (landscape mode + object tools, 134 props, player, spawn, and the companion with its default Grok body). Open it with **File > Open project**, or `MeshForge.openProject('/scenes/farm-arena/farm-arena.mfproj')`.

`*.mfproj` is in `.gitignore`, so this sample was added with `git add -f`. To rebuild it from scratch:

```bash
node scripts/build_farm_arena.mjs http://127.0.0.1:8000/?noautosave=1 "$PWD/data/scenes/farm-arena/farm-arena.mfproj"
```

Known limit: the six house groups come back as loose `mesh_N` objects when the project is opened again (older scene loader).
