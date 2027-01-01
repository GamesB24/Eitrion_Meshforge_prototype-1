"""Ethri Audio System (v24) verification in headless Chromium with muted audio output.
Covers: sound import (file picker + drag-drop, WAV/MP3/OGG), Content Browser preview, audio component
playback state (3D/2D, volume, pitch, loop, distances), mixer buses, save/reopen (.mfproj), older projects,
Play Mode cues (autoplay, footsteps, pickup, level tracks, stop on exit), script audio calls, agent actions,
the Audio logo, and zero page/console errors. Starts its own local server. Original MIT code.

    python scripts/test_v24_audio.py
"""
import base64
import json
import math
import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROTO = HERE.parent
PY = sys.executable
SHOT = Path(os.environ.get("AUDIO_SCREENSHOT", str(PROTO.parent / "audio_system_preview.png")))

res = []
procs = []


def check(name, ok, detail=None):
    res.append({"name": name, "ok": bool(ok), "detail": detail})
    print(("PASS" if ok else "FAIL") + ": " + name + ("" if detail is None else " -> " + json.dumps(detail, default=str)[:600]), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def start(port, log):
    f = open(log, "w")
    p = subprocess.Popen([PY, "-m", "meshforge.server", "--port", str(port), "--no-fallback"], cwd=str(PROTO),
                         env=dict(os.environ), stdout=f, stderr=subprocess.STDOUT)
    procs.append(p)
    for _ in range(150):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/index.html", timeout=1).read()
            return p
        except Exception:
            if p.poll() is not None:
                break
            time.sleep(0.2)
    raise RuntimeError(f"server on {port} did not start; see {log}")


def make_samples(tmp):
    """A 1 s sine WAV, plus MP3 and OGG copies made locally with ffmpeg when it is installed."""
    wav = Path(tmp) / "tone.wav"
    with wave.open(str(wav), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(22050)
        w.writeframes(b"".join(struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * i / 22050))) for i in range(22050)))
    out = {"wav": wav}
    for ext, codec in (("mp3", "libmp3lame"), ("ogg", "libvorbis")):
        dst = Path(tmp) / f"tone_{ext}.{ext}"
        try:
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-c:a", codec, str(dst)], check=True, timeout=60)
            out[ext] = dst
        except Exception:
            pass
    return out


SAVE = """async () => { const b = await window.__meshforge.buildProject(); const u = new Uint8Array(await b.arrayBuffer());
  let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }"""
OPEN_B64 = """async (b) => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return window.MeshForge.openProject(u.buffer); }"""
STATE = "() => window.MeshForge.audio.state()"
DISMISS = """() => { for (const b of document.querySelectorAll('button')) {
  if (/discard|start fresh|not now/i.test(b.textContent || '') && b.offsetParent) b.click(); } }"""


def voices(pg, **kw):
    vs = pg.evaluate(STATE)["voices"]
    return [v for v in vs if all(v.get(k) == val for k, val in kw.items())]


def run(port, samples):
    from playwright.sync_api import sync_playwright
    base = f"http://127.0.0.1:{port}"
    farm = base + "/scenes/farm-arena/farm-arena-character.mfproj"
    errors = {"page": [], "console": []}
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                              args=["--mute-audio", "--autoplay-policy=no-user-gesture-required", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = b.new_context(viewport={"width": 1600, "height": 900}, accept_downloads=True)
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errors["page"].append(str(e)[:300]))
        pg.on("console", lambda m: errors["console"].append(m.text[:300]) if m.type == "error" else None)
        pg.goto(base + "/index.html?noautosave=1")
        pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.audio && window.MeshForge.contentBrowser)", timeout=60000)
        pg.wait_for_timeout(1500)
        pg.evaluate(DISMISS)

        # ---- built-in sounds and logo
        sounds = pg.evaluate("() => window.MeshForge.audio.sounds()")
        ids = [s["id"] for s in sounds]
        check("Built-in procedural sounds are available (footstep, pickup, UI click, ambient wind, music loop)",
              all(x in ids for x in ["builtin:footstep", "builtin:pickup", "builtin:ui_click", "builtin:ambient_wind", "builtin:music_loop"]), ids)
        cb_audio = [i for i in pg.evaluate("() => window.MeshForge.contentBrowser.state().items") if i["type"] == "audio"]
        check("Content Browser lists the built-in sounds in Beginner content", len([i for i in cb_audio if i["folder"] == "beginner"]) == 5, cb_audio)
        logo = pg.evaluate("""async () => { const b = document.getElementById('audioBtn'); const i = b && b.querySelector('img[data-ethri-logo="audio"]');
          if (i && !i.complete) await new Promise(r => { i.onload = r; i.onerror = r; });
          const man = await (await fetch('assets/ethri-logos/manifest.json')).json();
          return { button: !!b, logo: !!i && i.complete && i.naturalWidth > 0, attached: man.attached.some(e => e.file === 'Audio_Systems Logo.svg'),
                   reserved: man.reserved.some(e => e.file === 'Audio_Systems Logo.svg') }; }""")
        check("Audio Systems logo is attached to the Audio button and moved to 'attached' in the manifest",
              logo["button"] and logo["logo"] and logo["attached"] and not logo["reserved"], logo)

        # ---- import through the Content Browser file picker (right-click > Import Asset... uses this input)
        pg.evaluate("() => window.MeshForge.contentBrowser.openFolder('content')")
        files = [str(samples[k]) for k in ("wav", "mp3", "ogg") if k in samples]
        pg.set_input_files("#contentDock .cb-file", files)
        pg.wait_for_timeout(1000)
        imported = pg.evaluate("() => window.MeshForge.contentBrowser.audioAssets()")
        check(f"Import: {len(files)} audio file(s) ({', '.join(k for k in ('wav','mp3','ogg') if k in samples)}) imported into Content as Sound assets",
              len(imported) == len(files) and all(a["size"] > 0 for a in imported), imported)
        accepts = pg.evaluate("() => document.querySelector('#contentDock .cb-file').accept")
        check("Import: the Content Browser file picker accepts .wav, .mp3 and .ogg", all(x in accepts for x in (".wav", ".mp3", ".ogg")), accepts)

        # ---- drag and drop import
        drop_src = samples.get("ogg") or samples["wav"]
        payload = base64.b64encode(drop_src.read_bytes()).decode()
        pg.evaluate("""([b64, name]) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          const dt = new DataTransfer(); dt.items.add(new File([u], name));
          const dock = document.getElementById('contentDock');
          dock.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); }""", [payload, "dropped_" + drop_src.name])
        pg.wait_for_timeout(1000)
        imported2 = pg.evaluate("() => window.MeshForge.contentBrowser.audioAssets()")
        check("Import: drag-and-drop of an audio file onto the Content Browser adds a Sound asset",
              len(imported2) == len(imported) + 1 and any(a["fileName"].startswith("dropped_") for a in imported2), imported2)

        # ---- right-click menu on a sound tile + preview
        tile = pg.locator('#contentDock .cb-tile.cb-asset[data-type="audio"]:not([data-id^="builtin:"])').first
        tile.scroll_into_view_if_needed()
        tile.click(button="right")
        pg.wait_for_timeout(300)
        menu = pg.evaluate("() => [...document.querySelectorAll('#cbMenu button')].map(b => b.dataset.cb)")
        check("Content Browser: right-click menu on a sound offers Play Preview, Stop Preview, Add to Level, Attach to Selected",
              all(k in menu for k in ("audio-play", "audio-stop", "audio-place", "audio-attach")), menu)
        wav_asset = next(a for a in imported2 if a["fileName"] == "tone.wav")
        pg.mouse.click(800, 300)
        pg.evaluate("(id) => window.MeshForge.audio.preview(id)", wav_asset["id"])
        pg.wait_for_timeout(300)
        st = pg.evaluate(STATE)
        check("Preview: playing an imported WAV decodes it and starts a preview voice",
              st["preview"] == wav_asset["id"] and any(v["kind"] == "preview" and v["playing"] for v in st["voices"]), st["voices"])
        decoded = {}
        for a in imported2:
            r = pg.evaluate("(id) => window.MeshForge.audio.preview(id)", a["id"])
            decoded[a["fileName"]] = r.get("ok") and 0.8 < (r.get("duration") or 0) < 1.3
            pg.wait_for_timeout(150)
        check("Preview: every imported format (WAV/MP3/OGG) decodes to about 1 s of audio", all(decoded.values()), decoded)
        pg.evaluate("() => window.MeshForge.audio.stopPreview()")
        pg.wait_for_timeout(200)
        st = pg.evaluate(STATE)
        check("Preview: Stop Preview stops the preview", st["preview"] is None and not voices(pg, kind="preview"), st["voices"])
        pg.evaluate("() => window.MeshForge.audio.stop('all')")

        # ---- audio component
        pg.evaluate("(u) => window.MeshForge.openProject(u)", farm)
        pg.wait_for_timeout(2500)
        pg.mouse.click(700, 300)
        comp = pg.evaluate("""() => { const A = window.MeshForge.actions;
          const r = A.addComponent('primitive_2', { type: 'audio', sound: 'builtin:ambient_wind', loop: true, volume: 0.6, pitch: 1.25, minDistance: 2, maxDistance: 25, rolloff: 1.5 });
          const two = A.addComponent('primitive_3', { type: 'audio', sound: 'builtin:pickup', spatial: false, autoplay: false, bus: 'voice' });
          return [r, two]; }""")
        c = comp[0].get("component") or {}
        check("Component: audio component added with sound, loop, volume, pitch, min/max distance and falloff",
              comp[0].get("ok") and c.get("type") == "audio" and c.get("spatial") is True and c.get("minDistance") == 2 and c.get("maxDistance") == 25 and c.get("rolloff") == 1.5, comp)
        pr = pg.evaluate("() => window.MeshForge.actions.audioPlay('primitive_2')")
        pg.wait_for_timeout(300)
        v3d = voices(pg, actorId="primitive_2")
        check("Component: playing the actor starts a 3D positional voice with its volume, pitch, loop and panner distances",
              pr.get("ok") and len(v3d) == 1 and v3d[0]["spatial"] and v3d[0]["playing"] and abs(v3d[0]["volume"] - 0.6) < 1e-3
              and abs(v3d[0]["pitch"] - 1.25) < 1e-3 and v3d[0]["loop"] and v3d[0]["panner"]["refDistance"] == 2
              and v3d[0]["panner"]["maxDistance"] == 25 and v3d[0]["panner"]["rolloff"] == 1.5, v3d)
        pg.evaluate("() => window.MeshForge.actions.audioSetVolume('primitive_2', 0.2)")
        pg.wait_for_timeout(100)
        v3d = voices(pg, actorId="primitive_2")
        check("Component: audioSetVolume changes the playing component's volume", len(v3d) == 1 and abs(v3d[0]["volume"] - 0.2) < 1e-3, v3d)
        pg.evaluate("() => window.MeshForge.actions.audioPlay('primitive_3')")
        pg.wait_for_timeout(200)
        v2d = voices(pg, actorId="primitive_3")
        check("Component: a non-spatial component plays in 2D on its chosen bus (Voice)", len(v2d) == 1 and not v2d[0]["spatial"] and v2d[0]["bus"] == "voice", v2d)
        sr = pg.evaluate("() => window.MeshForge.actions.audioStop('primitive_2')")
        pg.wait_for_timeout(200)
        check("Component: audioStop stops the actor's sound", sr.get("stopped") == 1 and not voices(pg, actorId="primitive_2"), pg.evaluate(STATE)["voices"])
        pg.evaluate("() => window.MeshForge.actions.audioStop('all')")

        # component UI in the Actor panel
        ui = pg.evaluate("""() => { const A = window.MeshForge.actions; return null; }""")
        pg.evaluate("""() => { const t = document.querySelector('#outliner [data-id="primitive_2"], .outliner [data-id="primitive_2"]'); if (t) t.click(); }""")

        # ---- mixer
        pg.click("#audioBtn")
        pg.wait_for_timeout(300)
        buses = pg.evaluate("() => [...document.querySelectorAll('#audioPanel [data-bus]')].map(e => e.dataset.bus)")
        check("Mixer: panel shows Master, Music, SFX, Ambient and Voice buses", buses == ["master", "music", "sfx", "ambient", "voice"], buses)
        pg.evaluate("""() => { const r = document.querySelector('#audioPanel [data-bus-vol="music"]'); r.value = 0.35; r.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('#audioPanel [data-bus-mute="ambient"]').click(); }""")
        pg.wait_for_timeout(400)
        st = pg.evaluate(STATE)
        check("Mixer: slider sets Music volume and Mute silences the Ambient bus",
              abs(st["mixer"]["music"]["volume"] - 0.35) < 1e-3 and st["mixer"]["ambient"]["mute"] is True
              and abs(st["busGain"]["music"] - 0.35) < 0.02 and st["busGain"]["ambient"] < 0.02, {"mixer": st["mixer"], "gain": st["busGain"]})
        pg.evaluate("() => window.MeshForge.actions.audioSetMixer('sfx', { volume: 0.5 })")
        pg.wait_for_timeout(300)
        st = pg.evaluate(STATE)
        check("Mixer: audioSetMixer sets a bus volume", abs(st["mixer"]["sfx"]["volume"] - 0.5) < 1e-3 and abs(st["busGain"]["sfx"] - 0.5) < 0.02, st["busGain"])
        bad = pg.evaluate("() => window.MeshForge.actions.audioSetMixer('bogus', { volume: 0.5 })")
        check("Mixer: unknown bus is refused", bad.get("ok") is False, bad)

        # ---- level tracks
        tr = pg.evaluate("() => [window.MeshForge.actions.audioAddTrack({ kind: 'music', name: 'Theme', fadeIn: 0.5 }), window.MeshForge.actions.audioAddTrack({ kind: 'ambient', name: 'Forest wind' })]")
        check("Level tracks: music and ambient tracks added", all(x.get("ok") for x in tr) and len(pg.evaluate("() => window.MeshForge.audio.tracks()")) == 2, tr)

        # screenshot of the audio UI
        pg.click('#audioPanel .au-tab[data-tab="mixer"]')
        pg.wait_for_timeout(300)
        pg.evaluate("() => window.MeshForge.contentBrowser.openFolder('beginner')")
        pg.wait_for_timeout(500)
        SHOT.parent.mkdir(parents=True, exist_ok=True)
        pg.screenshot(path=str(SHOT))
        check("Screenshot of the audio UI written", SHOT.exists(), str(SHOT))

        # ---- save / reopen
        saved = base64.b64decode(pg.evaluate(SAVE))
        import io
        import zipfile
        z = zipfile.ZipFile(io.BytesIO(saved))
        names = z.namelist()
        audio_json = json.loads(z.read("audio.json")) if "audio.json" in names else None
        check("Save: .mfproj contains audio.json with mixer and level tracks",
              audio_json is not None and abs(audio_json["mixer"]["music"]["volume"] - 0.35) < 1e-3 and audio_json["mixer"]["ambient"]["mute"] is True
              and len(audio_json["tracks"]) == 2, audio_json)
        pg.evaluate("async (u) => window.MeshForge.openProject(u)", base + "/scenes/farm-arena/farm-arena.mfproj")
        pg.wait_for_timeout(2000)
        st = pg.evaluate(STATE)
        check("Older project without audio data opens with default mixer, no tracks, default cues",
              st["mixer"]["music"]["volume"] == 0.8 and st["mixer"]["sfx"]["volume"] == 1 and not st["mixer"]["ambient"]["mute"] and st["tracks"] == []
              and st["cues"]["footsteps"] is True, {"mixer": st["mixer"], "tracks": st["tracks"]})
        pg.evaluate(OPEN_B64, base64.b64encode(saved).decode())
        pg.wait_for_timeout(2500)
        st = pg.evaluate(STATE)
        comps = pg.evaluate("() => window.MeshForge.actions.listComponents('primitive_2')")
        check("Reopen: mixer, mute and level tracks restored from the saved project",
              abs(st["mixer"]["music"]["volume"] - 0.35) < 1e-3 and st["mixer"]["ambient"]["mute"] is True and abs(st["mixer"]["sfx"]["volume"] - 0.5) < 1e-3
              and sorted(t["name"] for t in st["tracks"]) == ["Forest wind", "Theme"], {"mixer": st["mixer"], "tracks": st["tracks"]})
        cl = [x for x in (comps.get("components") or []) if x["type"] == "audio"]
        check("Reopen: audio component restored on its actor with its settings",
              len(cl) == 1 and cl[0]["sound"] == "builtin:ambient_wind" and cl[0]["loop"] is True and cl[0]["minDistance"] == 2, comps)

        # imported sound stored with the project
        pg.evaluate("() => window.MeshForge.contentBrowser.openFolder('content')")
        pg.set_input_files("#contentDock .cb-file", str(samples["wav"]))
        pg.wait_for_timeout(800)
        saved2 = base64.b64decode(pg.evaluate(SAVE))
        z2 = zipfile.ZipFile(io.BytesIO(saved2))
        audio_files = [n for n in z2.namelist() if n.startswith("content-browser/audio_")]
        pg.evaluate("async (u) => window.MeshForge.openProject(u)", base + "/scenes/farm-arena/farm-arena.mfproj")
        pg.wait_for_timeout(1500)
        pg.evaluate(OPEN_B64, base64.b64encode(saved2).decode())
        pg.wait_for_timeout(2500)
        back = pg.evaluate("() => window.MeshForge.contentBrowser.audioAssets()")
        check("Save/reopen: imported sound file is stored in the .mfproj and restored",
              len(audio_files) == 1 and len(back) == 1 and back[0]["fileName"] == "tone.wav" and back[0]["size"] == samples["wav"].stat().st_size,
              {"files": audio_files, "restored": back})
        if back:
            r = pg.evaluate("(id) => window.MeshForge.audio.preview(id)", back[0]["id"])
            check("Reopen: restored imported sound still decodes and plays", r.get("ok") is True, r)
        pg.evaluate("() => window.MeshForge.audio.stop('all')")

        # ---- Play Mode cues
        pg.evaluate("() => window.MeshForge.actions.audioSetMixer('ambient', { mute: false })")
        pg.evaluate("""() => { const A = window.MeshForge.actions;
          A.setScript('primitive_4', 'let done = false;\\nfunction onUpdate(dt) { if (!done) { done = true; api.playSound("UI Click", { loop: true }); } }'); }""")
        pg.mouse.click(700, 300)
        pg.evaluate("window.MeshForge.runPlay()")
        pg.wait_for_function("document.body.dataset.meshforgePlaying === '1'", timeout=30000)
        pg.wait_for_timeout(1800)
        st = pg.evaluate(STATE)
        check("Play Mode: autoplay audio component starts when Play starts", st["playing"] and len(voices(pg, actorId="primitive_2", kind="component")) == 1, st["voices"])
        check("Play Mode: component with autoplay off does not start", not voices(pg, actorId="primitive_3"), st["voices"])
        check("Play Mode: autoplay level tracks (music + ambient) start", len([t for t in st["tracks"] if t["playing"]]) == 2, st["tracks"])
        check("Play Mode: script api.playSound() plays a sound", len(voices(pg, sound="builtin:ui_click")) == 1, st["voices"])
        pg.keyboard.down("w")
        pg.wait_for_timeout(2200)
        body = pg.evaluate("() => window.MeshForge.characterBodies.info()")
        st = pg.evaluate(STATE)
        pg.keyboard.up("w")
        check("Play Mode: footsteps play while the character walk animation is active", st["stats"]["footsteps"] >= 2, {"body": body, "footsteps": st["stats"]["footsteps"]})
        pg.wait_for_timeout(600)
        before = pg.evaluate(STATE)["stats"]["footsteps"]
        pg.wait_for_timeout(1200)
        after = pg.evaluate(STATE)["stats"]["footsteps"]
        check("Play Mode: footsteps stop when the character stops walking", after - before <= 1, {"before": before, "after": after})
        pg.keyboard.press("e")
        pg.wait_for_timeout(400)
        st = pg.evaluate(STATE)
        check("Play Mode: pickup sound plays on interact (E)", st["stats"]["pickups"] >= 1, st["cueLog"][-4:])
        pg.evaluate("() => window.MeshForge.actions.stopPlay()")
        pg.wait_for_timeout(1500)
        st = pg.evaluate(STATE)
        check("Play Mode: leaving Play stops all audio cleanly", st["playing"] is False and st["voices"] == [], st["voices"])

        # ---- agent actions
        acts = pg.evaluate("() => Object.keys(window.MeshForge.actions).filter(k => k.startsWith('audio')).sort()")
        check("Agent API: audio actions are registered on MeshForge.actions",
              acts == ["audioAddActor", "audioAddTrack", "audioList", "audioPlay", "audioSetMixer", "audioSetVolume", "audioState", "audioStop"], acts)
        lst = pg.evaluate("() => window.MeshForge.actions.audioList()")
        check("Agent API: audioList returns sounds, tracks and mixer", lst.get("ok") and len(lst["sounds"]) >= 5 and "master" in lst["mixer"], {"sounds": len(lst.get("sounds", []))})
        pl = pg.evaluate("() => window.MeshForge.actions.audioPlay({ target: 'Music Loop', loop: true })")
        pg.wait_for_timeout(300)
        vl = pg.evaluate("() => window.MeshForge.actions.audioSetVolume('Music Loop', 0.4)")
        pg.wait_for_timeout(100)
        vm = voices(pg, sound="builtin:music_loop")
        sp = pg.evaluate("() => window.MeshForge.actions.audioStop('Music Loop')")
        pg.wait_for_timeout(200)
        check("Agent API: audioPlay / audioSetVolume / audioStop work by sound name",
              pl.get("ok") and vl.get("updated") == 1 and len(vm) == 1 and abs(vm[0]["volume"] - 0.4) < 1e-3 and sp.get("stopped") == 1 and not voices(pg, sound="builtin:music_loop"),
              {"play": pl, "vol": vl, "stop": sp})
        aa = pg.evaluate("() => window.MeshForge.actions.audioAddActor({ sound: 'builtin:pickup', position: [2, 0, 2] })")
        check("Agent API: audioAddActor places an audio actor with an audio component",
              aa.get("ok") and (aa.get("component") or {}).get("type") == "audio", aa)
        missing = pg.evaluate("() => window.MeshForge.actions.audioPlay('no_such_sound')")
        check("Agent API: playing an unknown sound returns an error instead of throwing", missing.get("ok") is False, missing)

        check("Zero page errors", not errors["page"], errors["page"][:5])
        check("Zero console errors", not errors["console"], errors["console"][:5])
        b.close()


def main():
    tmp = tempfile.mkdtemp(prefix="ethri-audio-")
    samples = make_samples(tmp)
    port = int(os.environ.get("PORT") or free_port())
    if not os.environ.get("BASE"):
        start(port, os.path.join(tmp, "server.log"))
    else:
        port = int(os.environ["BASE"].rsplit(":", 1)[1])
    try:
        run(port, samples)
    finally:
        for p in procs:
            p.terminate()
    passed = sum(c["ok"] for c in res)
    print(f"{passed}/{len(res)} checks passed")
    sys.exit(0 if passed == len(res) and res else 1)


if __name__ == "__main__":
    main()
