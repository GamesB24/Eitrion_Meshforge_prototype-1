// @ts-check
// Minimal play HUD. Removed on Stop. Original MIT code.

export function createHud() {
  let root = null;
  let cross = null;
  let prompt = null;
  let chip = null;
  let line = null;
  let say = '';
  let link = 'idle';

  function mount() {
    if (typeof document === 'undefined') return;
    root = document.getElementById('playHud') || document.createElement('div');
    root.id = 'playHud';
    root.hidden = false;
    root.innerHTML = '';
    cross = document.createElement('div');
    cross.className = 'hud-cross';
    prompt = document.createElement('div');
    prompt.className = 'hud-prompt';
    prompt.hidden = true;
    chip = document.createElement('div');
    chip.className = 'hud-chip';
    line = document.createElement('div');
    line.className = 'hud-companion';
    root.append(cross, prompt, chip, line);
    if (!root.parentElement) document.querySelector('.viewport')?.appendChild(root);
  }

  function update(state) {
    if (!root) return;
    const first = state.mode === 'first';
    cross.hidden = !first;
    chip.textContent = first ? '1st person' : (state.mode === 'third' ? '3rd person' : 'Editor');
    if (state.prompt) {
      prompt.hidden = false;
      prompt.textContent = 'E: ' + state.prompt;
    } else {
      prompt.hidden = true;
      prompt.textContent = '';
    }
    const said = state.say != null ? state.say : say;
    if (state.say != null) say = state.say;
    if (state.link) link = state.link;
    line.textContent = (said ? said + ' · ' : '') + 'AI link: ' + (link === 'connected' ? 'connected' : 'idle');
  }

  function unmount() {
    if (!root) return;
    root.hidden = true;
    root.innerHTML = '';
    cross = prompt = chip = line = null;
    say = '';
    link = 'idle';
  }

  return { mount, update, unmount };
}
