"""Smart UI System (v28) — Python-first rule/template Game UI generator + FastAPI router.

Original MIT code. Generates editable HTML/CSS HUD overlays from plain-English descriptions
with zero paid AI calls, wired directly to Ethri's Control & Controller system actions,
Phone/Touch responsive layout, and Gamepad focus navigation.
"""
from __future__ import annotations

import copy
import html as _html
import threading
import uuid
from typing import Any
from fastapi import APIRouter, Body, HTTPException

THEMES: dict[str, dict[str, str]] = {
    "dark-tactical": {
        "bg": "rgba(18, 22, 28, 0.82)",
        "border": "rgba(148, 163, 184, 0.35)",
        "accent": "#3b82f6",
        "health": "#ef4444",
        "stamina": "#22c55e",
        "text": "#f1f5f9",
        "radius": "6px",
    },
    "neon-arcade": {
        "bg": "rgba(12, 10, 26, 0.86)",
        "border": "rgba(56, 189, 248, 0.65)",
        "accent": "#38bdf8",
        "health": "#f43f5e",
        "stamina": "#a855f7",
        "text": "#e0f2fe",
        "radius": "10px",
    },
    "rpg-gold": {
        "bg": "rgba(28, 22, 16, 0.86)",
        "border": "rgba(217, 179, 98, 0.6)",
        "accent": "#d97706",
        "health": "#dc2626",
        "stamina": "#16a34a",
        "text": "#fef3c7",
        "radius": "4px",
    },
    "minimal-clean": {
        "bg": "rgba(24, 24, 27, 0.72)",
        "border": "rgba(255, 255, 255, 0.2)",
        "accent": "#e4e4e7",
        "health": "#f87171",
        "stamina": "#4ade80",
        "text": "#fafafa",
        "radius": "12px",
    },
}


def _detect_theme(low: str) -> str:
    if any(w in low for w in ("neon", "cyber", "sci-fi", "scifi", "arcade", "futuristic", "space")):
        return "neon-arcade"
    if any(w in low for w in ("rpg", "fantasy", "medieval", "gold", "quest", "adventure")):
        return "rpg-gold"
    if any(w in low for w in ("minimal", "clean", "simple", "cozy", "sleek")):
        return "minimal-clean"
    return "dark-tactical"


def _detect_widgets(low: str) -> list[str]:
    widgets: list[str] = []
    checks = [
        ("health_bar", ("health", "hp", "life", "heart", "shooter", "rpg", "action", "hud")),
        ("stamina_bar", ("stamina", "energy", "mana", "sprint", "rpg", "survival")),
        ("score", ("score", "points", "coin", "gold", "kill", "arcade", "shooter", "hud")),
        ("timer", ("timer", "clock", "time", "race", "speedrun")),
        ("minimap", ("minimap", "radar", "map", "compass", "open world", "city", "shooter")),
        ("objective", ("objective", "quest", "mission", "goal", "task", "rpg")),
        ("action_bar", ("button", "action", "ability", "jump", "interact", "hotbar", "control", "hud")),
        ("pause_menu", ("pause", "menu", "settings", "stop")),
        ("mobile_touch", ("mobile", "phone", "touch", "responsive")),
    ]
    for wid, kws in checks:
        if any(k in low for k in kws):
            widgets.append(wid)
    if not widgets:
        widgets = ["health_bar", "score", "minimap", "action_bar", "pause_menu"]
    # Always include action_bar & pause_menu when user asks for a full game UI/HUD
    if "action_bar" not in widgets:
        widgets.append("action_bar")
    if "pause_menu" not in widgets:
        widgets.append("pause_menu")
    return widgets


def build_hud_code(prompt: str, name: str, theme_key: str, widgets: list[str],
                   custom_actions: list[str] | None = None) -> tuple[str, str, list[str]]:
    t = THEMES.get(theme_key, THEMES["dark-tactical"])
    title = _html.escape(name or "Game HUD")
    wired: list[str] = []

    top_left: list[str] = []
    if "health_bar" in widgets:
        top_left.append(
            '<div class="sui-card sui-bar-wrap"><span class="sui-lbl">HP</span>'
            '<div class="sui-track"><div class="sui-fill sui-hp" style="width:82%"></div></div>'
            '<span class="sui-val" data-bind="hp">82</span></div>'
        )
    if "stamina_bar" in widgets:
        top_left.append(
            '<div class="sui-card sui-bar-wrap"><span class="sui-lbl">STA</span>'
            '<div class="sui-track"><div class="sui-fill sui-sta" style="width:68%"></div></div>'
            '<span class="sui-val" data-bind="stamina">68</span></div>'
        )
    if "objective" in widgets:
        top_left.append(
            '<div class="sui-card sui-obj"><div class="sui-sub">OBJECTIVE</div>'
            '<div class="sui-obj-txt">Explore the level &amp; interact (E)</div></div>'
        )

    top_right: list[str] = []
    if "score" in widgets:
        top_right.append(
            '<div class="sui-card sui-stat"><span class="sui-sub">SCORE</span>'
            '<strong class="sui-num" data-bind="score">1,250</strong></div>'
        )
    if "timer" in widgets:
        top_right.append(
            '<div class="sui-card sui-stat"><span class="sui-sub">TIME</span>'
            '<strong class="sui-num" data-bind="timer">02:45</strong></div>'
        )
    if "minimap" in widgets:
        top_right.append(
            '<div class="sui-card sui-minimap" aria-label="Minimap placeholder">'
            '<div class="sui-map-dot"></div><span class="sui-map-n">N</span></div>'
        )

    buttons_html: list[str] = []
    default_btns = [
        ("jump", "Jump"),
        ("interact", "Interact"),
        ("sprint", "Sprint"),
        ("toggle_view", "Camera"),
    ]
    for act in (custom_actions or []):
        if act not in [b[0] for b in default_btns]:
            default_btns.append((act, act.replace("_", " ").title()))
    for act_id, lbl in default_btns[:6]:
        wired.append(act_id)
        buttons_html.append(
            f'<button type="button" class="sui-btn" data-smart-action="{_html.escape(act_id)}" '
            f'data-focusable="1" tabindex="0">{_html.escape(lbl)}</button>'
        )
    wired.append("stop")
    buttons_html.append(
        '<button type="button" class="sui-btn sui-btn-pause" data-smart-action="pause_toggle" '
        'data-focusable="1" tabindex="0">Pause</button>'
    )

    pause_html = ""
    if "pause_menu" in widgets:
        pause_html = (
            '<div class="sui-pause" data-smart-pause="1" hidden>'
            f'<div class="sui-pause-card"><h3>{title} · Paused</h3>'
            '<button type="button" class="sui-btn" data-smart-action="pause_toggle" data-focusable="1" tabindex="0">Resume</button>'
            '<button type="button" class="sui-btn" data-smart-action="stop" data-focusable="1" tabindex="0">Exit Play Mode</button>'
            '</div></div>'
        )

    html_out = '\n'.join([
        f'<div class="sui-root" data-theme="{_html.escape(theme_key)}">',
        f'  <div class="sui-tl">{"".join(top_left)}</div>',
        f'  <div class="sui-tr">{"".join(top_right)}</div>',
        f'  <div class="sui-bc">{"".join(buttons_html)}</div>',
        f'  {pause_html}',
        '</div>',
    ])

    css_out = '\n'.join([
        f".sui-root {{ position:absolute; inset:0; pointer-events:none; font-family:system-ui,sans-serif; color:{t['text']}; }}",
        ".sui-tl { position:absolute; top:14px; left:14px; display:flex; flex-direction:column; gap:8px; pointer-events:auto; }",
        ".sui-tr { position:absolute; top:14px; right:14px; display:flex; flex-direction:column; align-items:flex-end; gap:8px; pointer-events:auto; }",
        ".sui-bc { position:absolute; bottom:18px; left:50%; transform:translateX(-50%); display:flex; gap:8px; flex-wrap:wrap; justify-content:center; pointer-events:auto; }",
        f".sui-card {{ background:{t['bg']}; border:1px solid {t['border']}; border-radius:{t['radius']}; padding:6px 10px; backdrop-filter:blur(6px); }}",
        ".sui-bar-wrap { display:flex; align-items:center; gap:8px; min-width:190px; }",
        ".sui-lbl { font-size:11px; font-weight:700; width:28px; opacity:.85; }",
        ".sui-track { flex:1; height:10px; background:rgba(255,255,255,.12); border-radius:99px; overflow:hidden; }",
        ".sui-fill { height:100%; border-radius:99px; }",
        f".sui-hp {{ background:{t['health']}; }}",
        f".sui-sta {{ background:{t['stamina']}; }}",
        ".sui-val { font-size:11px; font-variant-numeric:tabular-nums; }",
        ".sui-sub { font-size:10px; letter-spacing:.06em; opacity:.7; display:block; }",
        ".sui-num { font-size:16px; font-variant-numeric:tabular-nums; }",
        ".sui-minimap { width:92px; height:92px; border-radius:50%; position:relative; display:flex; align-items:center; justify-content:center; }",
        f".sui-map-dot {{ width:8px; height:8px; border-radius:50%; background:{t['accent']}; box-shadow:0 0 8px {t['accent']}; }}",
        ".sui-map-n { position:absolute; top:4px; font-size:10px; font-weight:700; opacity:.8; }",
        f".sui-btn {{ background:{t['bg']}; color:{t['text']}; border:1px solid {t['border']}; border-radius:{t['radius']}; padding:7px 13px; font-size:12px; font-weight:600; cursor:pointer; }}",
        f".sui-btn:hover, .sui-btn.smart-ui-focus {{ border-color:{t['accent']}; box-shadow:0 0 0 2px {t['accent']}; outline:none; }}",
        ".sui-pause { position:absolute; inset:0; background:rgba(0,0,0,.55); display:flex; align-items:center; justify-content:center; pointer-events:auto; }",
        ".sui-pause[hidden] { display:none; }",
        f".sui-pause-card {{ background:{t['bg']}; border:1px solid {t['border']}; border-radius:{t['radius']}; padding:18px 22px; display:flex; flex-direction:column; gap:10px; min-width:220px; text-align:center; }}",
        ".smart-ui-mobile .sui-bc { bottom:12px; gap:10px; }",
        ".smart-ui-mobile .sui-btn { padding:11px 16px; font-size:13px; min-width:72px; }",
    ])
    return html_out, css_out, wired


class SmartUIManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._uis: dict[str, dict[str, Any]] = {}
        self._active_id: str | None = None

    def state(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "version": 1,
                "activeId": self._active_id,
                "uis": copy.deepcopy(list(self._uis.values())),
            }

    def generate(self, prompt: str, *, name: str | None = None, ui_id: str | None = None,
                 theme: str | None = None, custom_actions: list[str] | None = None,
                 activate: bool = True) -> dict[str, Any]:
        text = (prompt or "Action game HUD with health bar, score, minimap and action buttons").strip()
        low = text.lower()
        t_key = theme if theme in THEMES else _detect_theme(low)
        widgets = _detect_widgets(low)
        uid = str(ui_id or f"ui_{uuid.uuid4().hex[:8]}").strip()
        label = (name or text[:36]).strip() or "Game UI"
        html_out, css_out, wired = build_hud_code(text, label, t_key, widgets, custom_actions=custom_actions)

        rec = {
            "id": uid,
            "name": label,
            "prompt": text,
            "theme": t_key,
            "widgets": widgets,
            "bindings": wired,
            "html": html_out,
            "css": css_out,
        }
        with self._lock:
            self._uis[uid] = rec
            if activate or self._active_id is None:
                self._active_id = uid
            return {"ok": True, "ui": copy.deepcopy(rec), "activeId": self._active_id}

    def update(self, ui_id: str, *, html: str | None = None, css: str | None = None,
               name: str | None = None) -> dict[str, Any]:
        with self._lock:
            rec = self._uis.get(ui_id)
            if not rec:
                raise ValueError(f"Unknown Game UI: {ui_id}")
            if html is not None:
                rec["html"] = str(html)
            if css is not None:
                rec["css"] = str(css)
            if name is not None and str(name).strip():
                rec["name"] = str(name).strip()
            return {"ok": True, "ui": copy.deepcopy(rec), "activeId": self._active_id}

    def set_active(self, ui_id: str | None) -> dict[str, Any]:
        with self._lock:
            if ui_id is not None and ui_id not in self._uis:
                raise ValueError(f"Unknown Game UI: {ui_id}")
            self._active_id = ui_id
            return self.state()

    def delete(self, ui_id: str) -> dict[str, Any]:
        with self._lock:
            if ui_id not in self._uis:
                raise ValueError(f"Unknown Game UI: {ui_id}")
            del self._uis[ui_id]
            if self._active_id == ui_id:
                self._active_id = next(iter(self._uis.keys()), None)
            return self.state()

    def export_dict(self) -> dict[str, Any]:
        st = self.state()
        st.pop("ok", None)
        return st

    def load_dict(self, data: dict[str, Any] | None) -> dict[str, Any]:
        with self._lock:
            self._uis.clear()
            self._active_id = None
            if isinstance(data, dict) and isinstance(data.get("uis"), list):
                for rec in data["uis"]:
                    if isinstance(rec, dict) and rec.get("id"):
                        self._uis[str(rec["id"])] = copy.deepcopy(rec)
                aid = data.get("activeId")
                if aid in self._uis:
                    self._active_id = str(aid)
                elif self._uis:
                    self._active_id = next(iter(self._uis.keys()))
            return self.state()


manager = SmartUIManager()

get_state = manager.state
generate_ui = manager.generate
update_ui = manager.update
set_active_ui = manager.set_active
delete_ui = manager.delete
export_dict = manager.export_dict
load_dict = manager.load_dict

router = APIRouter(prefix="/api/smart-ui", tags=["smart-ui"])


@router.get("/state")
def api_smart_ui_state():
    return manager.state()


@router.post("/generate")
def api_smart_ui_generate(body: dict = Body(default={})):
    body = body or {}
    return manager.generate(
        str(body.get("prompt") or ""),
        name=body.get("name"),
        ui_id=body.get("id"),
        theme=body.get("theme"),
        custom_actions=body.get("customActions"),
        activate=bool(body.get("activate", True)),
    )


@router.post("/update")
def api_smart_ui_update(body: dict = Body(default={})):
    body = body or {}
    try:
        return manager.update(str(body.get("id") or ""), html=body.get("html"), css=body.get("css"), name=body.get("name"))
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.post("/activate")
def api_smart_ui_activate(body: dict = Body(default={})):
    body = body or {}
    try:
        return manager.set_active(body.get("id"))
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.post("/delete")
def api_smart_ui_delete(body: dict = Body(default={})):
    body = body or {}
    try:
        return manager.delete(str(body.get("id") or ""))
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.post("/load")
def api_smart_ui_load(body: dict = Body(default={})):
    return manager.load_dict(body)
