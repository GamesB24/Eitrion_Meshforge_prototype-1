"""Ethri Particle System — Deterministic Memory & Disk Cache Manager.

Tracks (settings_hash, geometry_hash) per attachment so any setting change or
source geometry edit automatically invalidates the cache. Supports sync &
background baking, unbaking, frame seeking, and optional gzipped disk storage.
"""
from __future__ import annotations

import gzip
import json
import threading
import time
from pathlib import Path
from typing import Any, Callable

CACHE_DIR = Path(__file__).resolve().parent.parent.parent / "session" / "particle_cache"


class AttachmentCache:
    def __init__(self, attachment_id: str) -> None:
        self.attachment_id = attachment_id
        self.status: str = "unbaked"   # unbaked | baking | baked | invalidated
        self.settings_hash: str = ""
        self.geometry_hash: str = ""
        self.start_frame: int = 1
        self.end_frame: int = 120
        self.progress: float = 0.0
        self.frames: dict[int, dict[str, Any]] = {}
        self.disk_path: str | None = None
        self.updated_at: float = time.time()
        self._lock = threading.Lock()

    def info(self) -> dict[str, Any]:
        return {
            "attachment_id": self.attachment_id,
            "status": self.status,
            "settings_hash": self.settings_hash,
            "geometry_hash": self.geometry_hash,
            "start_frame": self.start_frame,
            "end_frame": self.end_frame,
            "progress": round(self.progress, 3),
            "frame_count": len(self.frames),
            "disk_path": self.disk_path,
            "updated_at": self.updated_at,
        }


class ParticleCacheManager:
    def __init__(self) -> None:
        self._caches: dict[str, AttachmentCache] = {}

    def get(self, attachment_id: str) -> AttachmentCache:
        c = self._caches.get(attachment_id)
        if c is None:
            c = AttachmentCache(attachment_id)
            self._caches[attachment_id] = c
        return c

    def status(self, attachment_id: str) -> dict[str, Any]:
        return self.get(attachment_id).info()

    def invalidate(self, attachment_id: str, reason: str = "settings_changed") -> dict[str, Any]:
        c = self.get(attachment_id)
        with c._lock:
            had_data = bool(c.frames) or c.status == "baked"
            c.frames.clear()
            c.progress = 0.0
            c.status = "invalidated" if had_data else "unbaked"
            c.updated_at = time.time()
            if c.disk_path:
                try:
                    Path(c.disk_path).unlink(missing_ok=True)
                except OSError:
                    pass
                c.disk_path = None
        return c.info()

    def invalidate_for_asset(self, attachment_ids: list[str]) -> None:
        for aid in attachment_ids:
            self.invalidate(aid)

    def unbake(self, attachment_id: str) -> dict[str, Any]:
        c = self.get(attachment_id)
        with c._lock:
            c.frames.clear()
            c.progress = 0.0
            c.status = "unbaked"
            c.updated_at = time.time()
            if c.disk_path:
                try:
                    Path(c.disk_path).unlink(missing_ok=True)
                except OSError:
                    pass
                c.disk_path = None
        return c.info()

    def check_valid(self, attachment_id: str, settings_hash: str, geometry_hash: str) -> bool:
        c = self.get(attachment_id)
        if c.status != "baked":
            return False
        if c.settings_hash != settings_hash or (geometry_hash and c.geometry_hash and c.geometry_hash != geometry_hash):
            self.invalidate(attachment_id)
            return False
        return True

    def seek(self, attachment_id: str, frame: int, settings_hash: str, geometry_hash: str) -> dict[str, Any] | None:
        if not self.check_valid(attachment_id, settings_hash, geometry_hash):
            return None
        c = self.get(attachment_id)
        if frame in c.frames:
            return c.frames[frame]
        if c.disk_path and Path(c.disk_path).is_file():
            try:
                with gzip.open(c.disk_path, "rt", encoding="utf-8") as fh:
                    disk_data = json.load(fh)
                c.frames = {int(k): v for k, v in disk_data.get("frames", {}).items()}
                return c.frames.get(frame)
            except Exception:
                return None
        return None

    def bake(
        self,
        attachment_id: str,
        *,
        start_frame: int,
        end_frame: int,
        settings_hash: str,
        geometry_hash: str,
        disk_cache: bool,
        background: bool,
        frame_fn: Callable[[int], dict[str, Any]],
        on_done: Callable[[str], None] | None = None,
    ) -> dict[str, Any]:
        c = self.get(attachment_id)
        sf = max(1, int(start_frame))
        ef = max(sf, min(sf + 600, int(end_frame)))

        def _run() -> None:
            with c._lock:
                c.status = "baking"
                c.start_frame = sf
                c.end_frame = ef
                c.settings_hash = settings_hash
                c.geometry_hash = geometry_hash
                c.frames.clear()
                c.progress = 0.0
            total = max(1, ef - sf + 1)
            for idx, f in enumerate(range(sf, ef + 1)):
                payload = frame_fn(f)
                with c._lock:
                    c.frames[f] = payload
                    c.progress = (idx + 1) / total
            disk_file: str | None = None
            if disk_cache:
                CACHE_DIR.mkdir(parents=True, exist_ok=True)
                p = CACHE_DIR / f"{attachment_id}.json.gz"
                try:
                    with gzip.open(p, "wt", encoding="utf-8") as fh:
                        json.dump({
                            "attachment_id": attachment_id,
                            "settings_hash": settings_hash,
                            "geometry_hash": geometry_hash,
                            "frames": {str(k): v for k, v in c.frames.items()},
                        }, fh)
                    disk_file = str(p)
                except OSError:
                    disk_file = None
            with c._lock:
                c.disk_path = disk_file
                c.status = "baked"
                c.progress = 1.0
                c.updated_at = time.time()
            if on_done:
                on_done("baked")

        if background:
            t = threading.Thread(target=_run, daemon=True)
            t.start()
            return c.info()
        _run()
        return c.info()


CACHE = ParticleCacheManager()
