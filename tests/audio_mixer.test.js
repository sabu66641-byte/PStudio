const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/pstudio_audio_mixer.js', 'utf8');

function loadMixer() {
  const window = {};
  vm.runInNewContext(source, { window, Map, Set, WeakMap, Number, String, Object, Array, Math });
  return window.PStudioAudioMixer;
}

test('master and category bus gains compose without losing per-sound source volume', () => {
  const mixer = loadMixer();
  const audio = { volume: 0 };
  assert.equal(mixer.track('player', audio, 0.8, 'music'), true);
  assert.equal(audio.volume, 0.8);

  assert.equal(mixer.setMasterVolume(0.5), 0.5);
  assert.equal(audio.volume, 0.4);
  assert.equal(mixer.setBusVolume('music', 0.25), true);
  assert.equal(audio.volume, 0.1);
  assert.equal(mixer.setSoundVolume('player', audio, 0.4), true);
  assert.equal(audio.volume, 0.05);

  const state = mixer.getState();
  assert.equal(state.masterVolume, 0.5);
  assert.equal(state.busVolumes.music, 0.25);
  assert.equal(state.soundCount, 1);
  assert.equal(state.busSoundCounts.music, 1);
});

test('owner bus overrides asset defaults and updates already playing sounds', () => {
  const mixer = loadMixer();
  const audio = { volume: 0 };
  mixer.track('npc-1', audio, 0.8, 'music');
  mixer.setMasterVolume(0.5);
  mixer.setBusVolume('music', 0.25);
  mixer.setBusVolume('voice', 0.25);
  assert.equal(mixer.setOwnerBus('npc-1', 'voice'), true);
  assert.equal(audio.volume, 0.1);

  mixer.setBusVolume('voice', 0.5);
  assert.equal(audio.volume, 0.2);
  assert.equal(mixer.clearOwnerBus('npc-1'), true);
  assert.equal(audio.volume, 0.1, 'clearing an emitter override restores the asset default music bus');
  assert.equal(mixer.getState().ownerBusCount, 0);
  assert.equal(mixer.getState().busSoundCounts.music, 1);
  assert.equal(mixer.getState().busSoundCounts.voice, 0);
});

test('reapplying an unchanged owner bus is a no-op for active sound gains', () => {
  const mixer = loadMixer();
  const audio = { volume: 0 };
  mixer.track('npc-1', audio, 0.8, 'sfx');
  mixer.setMasterVolume(0.5);
  mixer.setBusVolume('voice', 0.25);
  assert.equal(mixer.setOwnerBus('npc-1', 'voice'), true);
  assert.equal(audio.volume, 0.1);
  mixer.setBusVolume('voice', 0.5);
  assert.equal(audio.volume, 0.2);
  assert.equal(mixer.setOwnerBus('npc-1', 'voice'), true);
  assert.equal(audio.volume, 0.2);
});

test('invalid bus names are rejected and gain inputs are safely clamped', () => {
  const mixer = loadMixer();
  const audio = { volume: 0 };
  mixer.track('owner', audio, 4, 'unknown');
  assert.equal(audio.volume, 1);
  assert.equal(mixer.setBusVolume('master', 0), false);
  assert.equal(mixer.setBusVolume('sfx', -2), true);
  assert.equal(audio.volume, 0);
  mixer.setMasterVolume(4);
  assert.equal(mixer.getState().masterVolume, 1);
  assert.equal(mixer.setOwnerBus('owner', '__proto__'), false);
});

test('forget and clear release mixer tracking without mutating playback objects', () => {
  const mixer = loadMixer();
  const audio = { volume: 0.3 };
  mixer.track('owner', audio, 0.6, 'ui');
  assert.equal(mixer.forget('owner', audio), true);
  assert.equal(mixer.getState().soundCount, 0);
  assert.equal(audio.volume, 0.6);

  mixer.track('owner', audio, 0.6, 'ui');
  assert.equal(mixer.clearOwner('owner'), 1);
  assert.equal(mixer.getState().ownerCount, 0);
  mixer.track('another', { volume: 0 }, 0.5, 'ambience');
  mixer.setMasterVolume(0.6);
  mixer.setBusVolume('ambience', 0.3);
  assert.equal(mixer.clearPlayback(), true);
  assert.equal(mixer.getState().soundCount, 0);
  assert.equal(mixer.getState().ownerBusCount, 0);
  assert.equal(mixer.getState().masterVolume, 0.6);
  assert.equal(mixer.getState().busVolumes.ambience, 0.3);
  mixer.setMasterVolume(0.6);
  assert.equal(mixer.clear(), true);
  assert.equal(mixer.getState().masterVolume, 1);
  assert.equal(mixer.getState().busVolumes.ambience, 1);
});

test('engine service exposes the mixer and releases naturally ended audio records', () => {
  const engine = fs.readFileSync('static/pstudio_engine.js', 'utf8');
  const html = fs.readFileSync('templates/index.html', 'utf8');
  assert.ok(html.indexOf('pstudio_audio_mixer.js') < html.indexOf('pstudio_engine.js'),
    'the mixer must load before the game runtime publishes the Audio service');
  for (const method of ['setMasterVolume', 'setBusVolume', 'setOwnerBus', 'clearOwnerBus', 'getMixerState']) {
    assert.ok(engine.includes(method), method + ' is exposed by PStudioAudioService');
  }
  assert.match(engine, /PStudioAudioMixer\?\.forget\?\.\(ownerId,audio\)/);
});
