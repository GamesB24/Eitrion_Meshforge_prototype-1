"""Control & Controller input-mapping system (Python-first core + FastAPI router).

Original MIT code. Manages named actions, device profiles (PC, Phone/Touch, Gamepad,
and custom profiles), remappable bindings, auto-detection settings, and raw-to-action
frame resolution so both browser Play Mode and backend AI agents share one source of truth.
"""
from __future__ import annotations

import copy
import math
import threading
from typing import Any
from fastapi import APIRouter, Body, HTTPException

DEFAULT_ACTIONS: list[dict[str, Any]] = [
    {"id": "move_forward", "label": "Move Forward", "kind": "axis_pos", "group": "Movement"},
    {"id": "move_back", "label": "Move Back", "kind": "axis_neg", "group": "Movement"},
    {"id": "move_left", "label": "Move Left", "kind": "axis_neg", "group": "Movement"},
    {"id": "move_right", "label": "Move Right", "kind": "axis_pos", "group": "Movement"},
    {"id": "look_x", "label": "Look Horizontal", "kind": "axis", "group": "Camera"},
    {"id": "look_y", "label": "Look Vertical", "kind": "axis", "group": "Camera"},
    {"id": "jump", "label": "Jump", "kind": "button", "group": "Actions"},
    {"id": "sprint", "label": "Sprint", "kind": "button", "group": "Actions"},
    {"id": "interact", "label": "Interact", "kind": "button", "group": "Actions"},
    {"id": "toggle_view", "label": "Toggle View", "kind": "button", "group": "Camera"},
    {"id": "chat", "label": "Chat", "kind": "button", "group": "System"},
    {"id": "stop", "label": "Pause / Stop", "kind": "button", "group": "System"},
]

DEFAULT_PROFILES: dict[str, dict[str, Any]] = {
    "pc": {
        "id": "pc",
        "name": "PC (Keyboard + Mouse)",
        "kind": "pc",
        "builtin": True,
        "bindings": {
            "move_forward": ["w", "arrowup"],
            "move_back": ["s", "arrowdown"],
            "move_left": ["a", "arrowleft"],
            "move_right": ["d", "arrowright"],
            "look_x": ["mouse_x"],
            "look_y": ["mouse_y"],
            "jump": [" "],
            "sprint": ["shift"],
            "interact": ["e"],
            "toggle_view": ["v"],
            "chat": ["enter"],
            "stop": ["escape"],
        },
    },
    "phone": {
        "id": "phone",
        "name": "Phone / Touch",
        "kind": "phone",
        "builtin": True,
        "bindings": {
            "move_forward": ["stick_left_up"],
            "move_back": ["stick_left_down"],
            "move_left": ["stick_left_left"],
            "move_right": ["stick_left_right"],
            "look_x": ["touch_look_x"],
            "look_y": ["touch_look_y"],
            "jump": ["touch_btn_jump"],
            "sprint": ["touch_btn_sprint"],
            "interact": ["touch_btn_interact"],
            "toggle_view": ["touch_btn_view"],
            "chat": ["touch_btn_chat"],
            "stop": ["touch_btn_stop"],
        },
    },
    "gamepad": {
        "id": "gamepad",
        "name": "Gamepad (Controller)",
        "kind": "gamepad",
        "builtin": True,
        "bindings": {
            "move_forward": ["axis_1_neg"],
            "move_back": ["axis_1_pos"],
            "move_left": ["axis_0_neg"],
            "move_right": ["axis_0_pos"],
            "look_x": ["axis_2"],
            "look_y": ["axis_3"],
            "jump": ["btn_0"],
            "sprint": ["btn_7", "btn_5"],
            "interact": ["btn_1", "btn_2"],
            "toggle_view": ["btn_3"],
            "chat": ["btn_8"],
            "stop": ["btn_9"],
        },
    },
}

DEFAULT_SETTINGS: dict[str, Any] = {
    "autoDetect": True,
    "deadzone": 0.18,
    "sensitivity": 1.0,
    "invertY": False,
    "touchScale": 1.0,
    "touchOpacity": 0.85,
    "showTouchPreview": False,
}


def _norm_key(k: str) -> str:
    s = str(k)
    if s == " ":
        return " "
    low = s.strip().lower()
    if low in ("space", "spacebar"):
        return " "
    return low


def _norm_bindings_list(val: Any) -> list[str]:
    if val is None:
        return []
    if isinstance(val, str):
        items = [val]
    elif isinstance(val, (list, tuple)):
        items = list(val)
    else:
        items = [str(val)]
    out: list[str] = []
    for item in items:
        nk = _norm_key(item)
        if nk != "" and nk not in out:
            out.append(nk)
    return out


class ControlsManager:
    """Thread-safe input-mapping state and frame resolver."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.reset()

    def reset(self, profile_id: str | None = None) -> dict[str, Any]:
        with self._lock:
            if profile_id and profile_id in DEFAULT_PROFILES:
                self._profiles[profile_id] = copy.deepcopy(DEFAULT_PROFILES[profile_id])
                for act in self._actions:
                    self._profiles[profile_id]["bindings"].setdefault(act["id"], [])
                return self.state()
            self._actions: list[dict[str, Any]] = copy.deepcopy(DEFAULT_ACTIONS)
            self._profiles: dict[str, dict[str, Any]] = copy.deepcopy(DEFAULT_PROFILES)
            self._active_profile: str = "auto"
            self._detected_profile: str = "pc"
            self._settings: dict[str, Any] = copy.deepcopy(DEFAULT_SETTINGS)
            return self.state()

    def effective_profile_id(self) -> str:
        with self._lock:
            if self._active_profile == "auto":
                return self._detected_profile if self._detected_profile in self._profiles else "pc"
            return self._active_profile if self._active_profile in self._profiles else "pc"

    def state(self) -> dict[str, Any]:
        with self._lock:
            eff = self.effective_profile_id()
            return {
                "ok": True,
                "version": 1,
                "activeProfile": self._active_profile,
                "detectedProfile": self._detected_profile,
                "effectiveProfile": eff,
                "settings": copy.deepcopy(self._settings),
                "actions": copy.deepcopy(self._actions),
                "profiles": copy.deepcopy(self._profiles),
            }

    def set_profile(self, profile_id: str, *, detected: str | None = None) -> dict[str, Any]:
        with self._lock:
            pid = str(profile_id or "auto").strip()
            if pid != "auto" and pid not in self._profiles:
                raise ValueError(f"Unknown control profile: {pid}")
            self._active_profile = pid
            if detected and detected in self._profiles:
                self._detected_profile = detected
            return self.state()

    def set_detected(self, profile_id: str) -> dict[str, Any]:
        with self._lock:
            if profile_id in self._profiles:
                self._detected_profile = profile_id
            return self.state()

    def create_profile(self, profile_id: str, name: str, kind: str = "pc", base_id: str | None = None) -> dict[str, Any]:
        with self._lock:
            pid = "".join(c if (c.isalnum() or c in "-_") else "_" for c in str(profile_id or "").strip().lower())
            if not pid or pid == "auto":
                raise ValueError("Profile id must be a non-empty slug other than 'auto'")
            if pid in self._profiles:
                raise ValueError(f"Profile '{pid}' already exists")
            kind = kind if kind in ("pc", "phone", "gamepad") else "pc"
            base = self._profiles.get(base_id or kind) or DEFAULT_PROFILES[kind]
            self._profiles[pid] = {
                "id": pid,
                "name": (name or pid).strip(),
                "kind": kind,
                "builtin": False,
                "bindings": copy.deepcopy(base["bindings"]),
            }
            return self.state()

    def delete_profile(self, profile_id: str) -> dict[str, Any]:
        with self._lock:
            p = self._profiles.get(profile_id)
            if not p:
                raise ValueError(f"Unknown control profile: {profile_id}")
            if p.get("builtin"):
                raise ValueError(f"Cannot delete built-in profile '{profile_id}'")
            del self._profiles[profile_id]
            if self._active_profile == profile_id:
                self._active_profile = "auto"
            return self.state()

    def bind_action(self, profile_id: str, action_id: str, bindings: Any) -> dict[str, Any]:
        with self._lock:
            prof = self._profiles.get(profile_id)
            if not prof:
                raise ValueError(f"Unknown control profile: {profile_id}")
            if not any(a["id"] == action_id for a in self._actions):
                raise ValueError(f"Unknown action: {action_id}")
            norm = _norm_bindings_list(bindings)
            conflicts: list[dict[str, str]] = []
            for other_act, other_keys in prof["bindings"].items():
                if other_act == action_id:
                    continue
                for k in norm:
                    if k in other_keys:
                        conflicts.append({"action": other_act, "binding": k})
            prof["bindings"][action_id] = norm
            st = self.state()
            st["conflicts"] = conflicts
            return st

    def add_action(self, action_id: str, label: str | None = None, kind: str = "button",
                   group: str = "Custom", defaults: dict[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            aid = "".join(c if (c.isalnum() or c in "-_") else "_" for c in str(action_id or "").strip().lower())
            if not aid:
                raise ValueError("Action id is required")
            existing = next((a for a in self._actions if a["id"] == aid), None)
            if existing:
                if label:
                    existing["label"] = label.strip()
            else:
                self._actions.append({
                    "id": aid,
                    "label": (label or aid.replace("_", " ").title()).strip(),
                    "kind": kind if kind in ("button", "axis", "axis_pos", "axis_neg") else "button",
                    "group": (group or "Custom").strip(),
                    "custom": True,
                })
            defaults = defaults or {}
            for pid, prof in self._profiles.items():
                if pid in defaults:
                    prof["bindings"][aid] = _norm_bindings_list(defaults[pid])
                elif prof["kind"] in defaults:
                    prof["bindings"][aid] = _norm_bindings_list(defaults[prof["kind"]])
                else:
                    prof["bindings"].setdefault(aid, [f"touch_btn_{aid}"] if prof["kind"] == "phone" else [])
            return self.state()

    def remove_action(self, action_id: str) -> dict[str, Any]:
        with self._lock:
            act = next((a for a in self._actions if a["id"] == action_id), None)
            if not act:
                raise ValueError(f"Unknown action: {action_id}")
            if not act.get("custom"):
                raise ValueError(f"Cannot remove built-in action '{action_id}'")
            self._actions = [a for a in self._actions if a["id"] != action_id]
            for prof in self._profiles.values():
                prof["bindings"].pop(action_id, None)
            return self.state()

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if "autoDetect" in patch:
                self._settings["autoDetect"] = bool(patch["autoDetect"])
            if "deadzone" in patch:
                self._settings["deadzone"] = max(0.02, min(0.6, float(patch["deadzone"])))
            if "sensitivity" in patch:
                self._settings["sensitivity"] = max(0.1, min(5.0, float(patch["sensitivity"])))
            if "invertY" in patch:
                self._settings["invertY"] = bool(patch["invertY"])
            if "touchScale" in patch:
                self._settings["touchScale"] = max(0.6, min(1.6, float(patch["touchScale"])))
            if "touchOpacity" in patch:
                self._settings["touchOpacity"] = max(0.25, min(1.0, float(patch["touchOpacity"])))
            if "showTouchPreview" in patch:
                self._settings["showTouchPreview"] = bool(patch["showTouchPreview"])
            return self.state()

    def export_dict(self) -> dict[str, Any]:
        st = self.state()
        st.pop("ok", None)
        return st

    def load_dict(self, data: dict[str, Any] | None) -> dict[str, Any]:
        with self._lock:
            self.reset()
            if not isinstance(data, dict):
                return self.state()
            if isinstance(data.get("actions"), list):
                known = {a["id"] for a in self._actions}
                for a in data["actions"]:
                    if isinstance(a, dict) and a.get("id") and a["id"] not in known:
                        self._actions.append({
                            "id": str(a["id"]),
                            "label": str(a.get("label") or a["id"]),
                            "kind": str(a.get("kind") or "button"),
                            "group": str(a.get("group") or "Custom"),
                            "custom": True,
                        })
                        known.add(str(a["id"]))
            if isinstance(data.get("profiles"), dict):
                for pid, prof in data["profiles"].items():
                    if not isinstance(prof, dict):
                        continue
                    if pid in self._profiles:
                        if isinstance(prof.get("bindings"), dict):
                            for aid, keys in prof["bindings"].items():
                                self._profiles[pid]["bindings"][aid] = _norm_bindings_list(keys)
                    else:
                        kind = prof.get("kind") if prof.get("kind") in ("pc", "phone", "gamepad") else "pc"
                        self._profiles[pid] = {
                            "id": str(pid),
                            "name": str(prof.get("name") or pid),
                            "kind": kind,
                            "builtin": False,
                            "bindings": {
                                str(aid): _norm_bindings_list(keys)
                                for aid, keys in (prof.get("bindings") or {}).items()
                            },
                        }
            if isinstance(data.get("settings"), dict):
                self.update_settings(data["settings"])
            if data.get("detectedProfile") in self._profiles:
                self._detected_profile = str(data["detectedProfile"])
            ap = data.get("activeProfile")
            if ap == "auto" or ap in self._profiles:
                self._active_profile = str(ap)
            return self.state()

    def resolve_frame(self, raw: dict[str, Any] | None = None, profile_id: str | None = None) -> dict[str, Any]:
        """Resolve raw keys, gamepad axes/buttons, and touch stick/buttons into a normalized action frame."""
        raw = raw or {}
        with self._lock:
            pid = profile_id if (profile_id and profile_id in self._profiles) else self.effective_profile_id()
            prof = self._profiles[pid]
            bindings = prof["bindings"]
            dz = float(self._settings["deadzone"])
            sens = float(self._settings["sensitivity"])
            inv_y = -1.0 if self._settings["invertY"] else 1.0

            keys = {_norm_key(k) for k in (raw.get("keys") or [])}
            touch_btns = {_norm_key(k) for k in (raw.get("touchButtons") or [])}
            stick = raw.get("touchStick") or {}
            sx = float(stick.get("x", 0.0) or 0.0)
            sy = float(stick.get("y", 0.0) or 0.0)
            gp_axes = [float(a or 0.0) for a in (raw.get("gamepadAxes") or [])]
            gp_btns = [bool(b) for b in (raw.get("gamepadButtons") or [])]

            def eval_binding(token: str) -> float:
                if token in keys or token in touch_btns:
                    return 1.0
                if token == "stick_left_right":
                    return max(0.0, sx) if abs(sx) > dz else 0.0
                if token == "stick_left_left":
                    return max(0.0, -sx) if abs(sx) > dz else 0.0
                if token == "stick_left_down":
                    return max(0.0, sy) if abs(sy) > dz else 0.0
                if token == "stick_left_up":
                    return max(0.0, -sy) if abs(sy) > dz else 0.0
                if token.startswith("btn_"):
                    try:
                        idx = int(token[4:])
                        return 1.0 if (0 <= idx < len(gp_btns) and gp_btns[idx]) else 0.0
                    except ValueError:
                        return 0.0
                if token.startswith("axis_"):
                    parts = token.split("_")
                    try:
                        idx = int(parts[1])
                        val = gp_axes[idx] if 0 <= idx < len(gp_axes) else 0.0
                        if abs(val) < dz:
                            return 0.0
                        if len(parts) == 3 and parts[2] == "pos":
                            return max(0.0, val)
                        if len(parts) == 3 and parts[2] == "neg":
                            return max(0.0, -val)
                        return val
                    except (ValueError, IndexError):
                        return 0.0
                return 0.0

            action_vals: dict[str, float] = {}
            for act in self._actions:
                aid = act["id"]
                best = 0.0
                for tok in bindings.get(aid, []):
                    v = eval_binding(tok)
                    if abs(v) > abs(best):
                        best = v
                action_vals[aid] = best

            mx = action_vals.get("move_right", 0.0) - action_vals.get("move_left", 0.0)
            mz = action_vals.get("move_back", 0.0) - action_vals.get("move_forward", 0.0)
            mag = math.hypot(mx, mz)
            if mag > 1.0:
                mx /= mag
                mz /= mag

            lx = (float(raw.get("mouseX", 0.0) or 0.0) + float(raw.get("touchLookX", 0.0) or 0.0)
                  + action_vals.get("look_x", 0.0) * 14.0) * sens
            ly = (float(raw.get("mouseY", 0.0) or 0.0) + float(raw.get("touchLookY", 0.0) or 0.0)
                  + action_vals.get("look_y", 0.0) * 14.0) * sens * inv_y

            return {
                "ok": True,
                "profile": pid,
                "kind": prof["kind"],
                "moveX": round(mx, 4),
                "moveZ": round(mz, 4),
                "lookX": round(lx, 4),
                "lookY": round(ly, 4),
                "jump": action_vals.get("jump", 0.0) > 0.5,
                "sprint": action_vals.get("sprint", 0.0) > 0.5,
                "interact": action_vals.get("interact", 0.0) > 0.5,
                "toggleView": action_vals.get("toggle_view", 0.0) > 0.5,
                "chat": action_vals.get("chat", 0.0) > 0.5,
                "stop": action_vals.get("stop", 0.0) > 0.5,
                "actions": {k: (v > 0.5 if abs(v) <= 1.0 else v) for k, v in action_vals.items()},
            }


manager = ControlsManager()

# Python API convenience aliases
get_state = manager.state
set_profile = manager.set_profile
create_profile = manager.create_profile
delete_profile = manager.delete_profile
bind_action = manager.bind_action
add_action = manager.add_action
remove_action = manager.remove_action
update_settings = manager.update_settings
reset = manager.reset
resolve_frame = manager.resolve_frame
export_dict = manager.export_dict
load_dict = manager.load_dict

router = APIRouter(prefix="/api/controls", tags=["controls"])


@router.get("/state")
def api_controls_state():
    return manager.state()


@router.post("/profile")
def api_controls_profile(body: dict = Body(default={})):
    body = body or {}
    op = str(body.get("op") or "select").lower()
    try:
        if op == "create":
            return manager.create_profile(
                body.get("id", ""),
                body.get("name", ""),
                kind=body.get("kind", "pc"),
                base_id=body.get("base"),
            )
        if op == "delete":
            return manager.delete_profile(body.get("id", ""))
        if op == "detected":
            return manager.set_detected(body.get("profile", "pc"))
        return manager.set_profile(body.get("profile", "auto"), detected=body.get("detected"))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/bind")
def api_controls_bind(body: dict = Body(default={})):
    body = body or {}
    try:
        return manager.bind_action(body.get("profile", "pc"), body.get("action", ""), body.get("bindings"))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/action")
def api_controls_action(body: dict = Body(default={})):
    body = body or {}
    op = str(body.get("op") or "add").lower()
    try:
        if op == "remove":
            return manager.remove_action(body.get("id", ""))
        return manager.add_action(
            body.get("id", ""),
            label=body.get("label"),
            kind=body.get("kind", "button"),
            group=body.get("group", "Custom"),
            defaults=body.get("defaults"),
        )
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/settings")
def api_controls_settings(body: dict = Body(default={})):
    try:
        return manager.update_settings(body or {})
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))


@router.post("/reset")
def api_controls_reset(body: dict = Body(default={})):
    body = body or {}
    return manager.reset(body.get("profile"))


@router.post("/resolve")
def api_controls_resolve(body: dict = Body(default={})):
    body = body or {}
    return manager.resolve_frame(body.get("raw", body), profile_id=body.get("profile"))


@router.post("/load")
def api_controls_load(body: dict = Body(default={})):
    return manager.load_dict(body)
