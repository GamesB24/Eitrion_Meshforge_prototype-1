# Audio System (v24)

Ethri's Audio System plays sounds in the editor and in Play Mode. It uses the browser's Web Audio API through Three.js `Audio` and `PositionalAudio`. All default sounds are synthesised in code (`frontend/audio.js`), so nothing is downloaded and there are no third-party licences to track. Original MIT code.

## Where it lives

- **Audio button**: in the Content Browser header, next to *Save level*. It opens the **Audio** panel with four tabs: *Mixer*, *Level Tracks*, *Sounds* and *Play Cues*.
- **Content Browser**: imported sounds are a *Sound* asset type. The five built-in sounds are listed in *Beginner content*.
- **Actor panel**: select an actor, then use *Components > Add > audio* to give it an audio component.

## Sounds in the Content Browser

- **Import**: drag WAV, MP3 or OGG files onto the Content Browser, or right-click an empty area and choose *Import Asset...*. The sound is stored in the project folder you dropped it into.
- **Preview**: right-click a sound and choose *Play Preview* or *Stop Preview*. Double-clicking a sound also plays it.
- **Use it**: right-click and choose *Add to Level as Audio Actor* (places a small marker sphere with an audio component), or *Attach to Selected Actor*. You can also drag a sound tile into the viewport to place an audio actor.
- Imported audio bytes are written into the `.mfproj` under `content-browser/audio_N.<ext>`.

Built-in sounds: `builtin:footstep`, `builtin:pickup`, `builtin:ui_click`, `builtin:ambient_wind`, `builtin:music_loop`.

## Audio component

| Field | Meaning |
|---|---|
| Sound | Built-in id or imported sound (id or name) |
| Role | `sfx` (3D by default), `ambient`, `music`, `voice` (2D) |
| Bus | Mixer bus: SFX, Music, Ambient or Voice |
| Volume | 0 to 2 |
| Pitch | Playback rate, 0.05 to 4 |
| Loop | Repeat until stopped |
| Autoplay on Play | Start when Play Mode starts |
| 3D positional | On: the sound comes from the actor's position and fades with distance. Off: 2D, same everywhere |
| Min distance | Distance at which falloff begins |
| Max distance | Distance used by the panner's clamp |
| Falloff | Rolloff factor of the inverse distance model |

The component's Play and Stop buttons audition it in the editor. Components are saved in `scene.json` with the actor, like other components.

Ambient and music can also be audio actors: place a sound with role *ambient* or *music*, and it plays in 2D across the level.

## Level tracks

Level tracks are music or ambience for the whole level. Each track has a sound, volume, loop, autoplay on Play, and fade-in and fade-out times in seconds. Music tracks play through the Music bus, ambient tracks through the Ambient bus. They are saved in `audio.json`.

## Play Mode cues

- **Footsteps**: while the character's walk animation is playing (the character body state is `walk`), a footstep plays at a walking pace. The pace follows the character's speed.
- **Pickup**: pressing **E** (interact) in Play Mode plays the pickup sound. This is the same input that plays the character's pickup animation.
- Both cues can be switched off or pointed at other sounds in *Play Cues*.

When Play stops, every sound started for Play fades out quickly and is released.

## Mixer

Five buses: **Master**, **Music**, **SFX**, **Ambient** and **Voice**. Each has a volume slider (0 to 100%) and a mute button. Bus settings are saved per project in `audio.json`.

## Scripts and blueprints

Actor scripts, blueprint scripts and Game Systems can call:

```js
function onStart() {
  api.playSound('Pickup');                 // a sound by name or id
  api.playSound();                         // this actor's own audio component
  api.playSound('Theme', { loop: true });  // a level track by name
}

function onInteract(who) {
  api.playSound('builtin:ui_click');
}

function onHit(other) {
  api.setSoundVolume('Theme', 0.3);
  api.stopSound('Theme', 1.0);             // optional fade in seconds
}
```

`api.emit('sound:play', { sound: 'Pickup' })`, `api.emit('sound:stop', ...)` and `api.emit('sound:volume', ...)` do the same thing.

## Agent actions

Available on `window.MeshForge.actions`:

| Action | Arguments | Result |
|---|---|---|
| `audioList` | none | Sounds, level tracks, mixer and cues |
| `audioPlay` | target, or `{ target, volume, pitch, loop, bus, spatial, actor }` | Starts a sound, an actor's audio component, or a level track |
| `audioStop` | target, or `{ target, fade }`; `'all'` stops everything | Stops matching sounds |
| `audioSetVolume` | target, volume, or `{ target, volume }`; a bus name sets that bus | Changes volume |
| `audioSetMixer` | bus, `{ volume, mute }`, or `{ bus, volume, mute }` | Changes a mixer bus |
| `audioAddTrack` | `{ kind: 'music' \| 'ambient', name, sound, volume, loop, autoplay, fadeIn, fadeOut }` | Adds a level track |
| `audioAddActor` | sound, or `{ sound, role, position, name }` | Places an audio actor |
| `audioState` | none | Playing voices, buses, mixer, cues and recent cue events |

Audio components can also be added with the existing `addComponent(actorId, { type: 'audio', sound, ... })`, `setComponent` and `removeComponent`.

`window.MeshForge.audio` exposes the same features for UI code and tests.

## Browser autoplay rules

Browsers block sound until the user interacts with the page. Ethri creates the audio context lazily and resumes it on the first click, tap or key press. The Audio panel shows *Audio ready* once sound is allowed.

## Project files

- `audio.json`: `{ version, mixer, tracks, cues }`.
- `content-browser/audio_N.<ext>`: imported sound files.
- `scene.json`: audio components on actors.

Projects saved before the Audio System have no `audio.json` and open with the default mixer, no level tracks and the default cues.

## Not in this version

- Audio zones, reverb and occlusion.
- Per-surface footstep sets.
- Recording or microphone input.
