"""Export a static OpenAPI document from the FastAPI app.

Does not load TripoSR weights, does not need a GPU, and does not read API keys.
Original MIT code.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "openapi.json"


def export_openapi(dest: Path = OUT) -> dict:
    os.environ.setdefault("MESHFORGE_DATA", tempfile.mkdtemp(prefix="mf-openapi-"))
    os.environ.setdefault("MESHFORGE_HOST", "127.0.0.1")
    sys.path.insert(0, str(ROOT))
    from meshforge.server import app

    spec = app.openapi()
    spec.setdefault("info", {})
    spec["info"]["title"] = spec["info"].get("title") or "MeshForge prototype"
    spec["info"]["description"] = (
        "Static OpenAPI export of the MeshForge FastAPI app. "
        "The live server listens on http://127.0.0.1:8000 by default. "
        "Plugin keys stay in request headers for the current session and are not stored."
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(spec, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return spec


if __name__ == "__main__":
    spec = export_openapi()
    print(f"wrote {OUT} paths {len(spec.get('paths', {}))}")
