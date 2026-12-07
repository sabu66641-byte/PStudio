const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/pstudio_audio_spatial.js', 'utf8');

class AudioParamMock {
  constructor(value = 0) { this.value = value; }
  setTargetAtTime(value) { this.value = value; }
}
class PannerMock {
  constructor() {
    this.positionX = new AudioParamMock();
    this.positionY = new AudioParamMock();
    this.positionZ = new AudioParamMock();
    this.connections = [];
    this.disconnected = false;
  }
  connect(target) { this.connections.push(target); }
  disconnect() { this.connections = []; this.disconnected = true; }
}
class SourceMock {
  constructor(audio) { this.audio = audio; this.connections = []; }
  connect(target) { this.connections.push(target); }
  disconnect() { this.connections = []; }
}
class GainMock {
  constructor() { this.gain = new AudioParamMock(1); this.connections = []; }
  connect(target) { this.connections.push(target); }
}
class AudioContextMock {
  static instances = [];
  constructor() {
    this.state = 'suspended';
    this.currentTime = 0;
    this.destination = {};
    this.listener = {
      positionX: new AudioParamMock(), positionY: new AudioParamMock(), positionZ: new AudioParamMock(),
      forwardX: new AudioParamMock(), forwardY: new AudioParamMock(), forwardZ: new AudioParamMock(),
      upX: new AudioParamMock(), upY: new AudioParamMock(), upZ: new AudioParamMock()
    };
    this.panners = [];
    this.sources = [];
    this.master = [];
    AudioContextMock.instances.push(this);
  }
  createGain() { const gain = new GainMock(); this.master.push(gain); return gain; }
  createPanner() { const panner = new PannerMock(); this.panners.push(panner); return panner; }
  createMediaElementSource(audio) { const source = new SourceMock(audio); this.sources.push(source); return source; }
  resume() { this.state = 'running'; return Promise.resolve(); }
}

function loadSpatialAudio(AudioContext = AudioContextMock) {
  const window = {};
  if (AudioContext) window.AudioContext = AudioContext;
  vm.runInNewContext(source, { window, Map, Set, WeakMap, Promise, Number, Math, Object, Array, String });
  return window.PStudioSpatialAudio;
}

test('spatial audio attaches a PannerNode and updates listener/emitter poses', async () => {
  AudioContextMock.instances.length = 0;
  const api = loadSpatialAudio();
  api.setListenerPosition([1, 2, 3], [0, 0, -1], [0, 1, 0]);
  api.setEmitterPosition('npc-1', [5, 0, -2], { minDistance: 2, maxDistance: 60, rolloff: 1.5 });
  const audio = { paused: false };
  assert.equal(await api.connect('npc-1', audio, { spatial: true, minDistance: 2, maxDistance: 60, rolloff: 1.5 }), true);

  const context = AudioContextMock.instances[0];
  const sourceNode = context.sources[0];
  const panner = context.panners[0];
  const master = context.master[0];
  assert.equal(sourceNode.connections[0], panner);
  assert.equal(panner.connections[0], master);
  assert.equal(panner.positionX.value, 5);
  assert.equal(panner.positionY.value, 0);
  assert.equal(panner.positionZ.value, -2);
  assert.equal(panner.refDistance, 2);
  assert.equal(panner.maxDistance, 60);
  assert.equal(panner.rolloffFactor, 1.5);
  assert.equal(context.listener.positionX.value, 1);
  assert.equal(context.listener.positionY.value, 2);
  assert.equal(context.listener.positionZ.value, 3);
  assert.equal(context.listener.forwardZ.value, -1);

  api.setEmitterPosition('npc-1', [8, 1, 4], { minDistance: 3, maxDistance: 90, rolloff: 2 });
  assert.equal(panner.positionX.value, 8);
  assert.equal(panner.positionY.value, 1);
  assert.equal(panner.positionZ.value, 4);
  assert.equal(panner.refDistance, 3);
  assert.equal(api.getStats().spatialSources, 1);
  assert.equal(await api.connect('npc-1', audio, { spatial: true }), true);
  assert.equal(context.sources.length, 1, 'an already connected media element must not get a duplicate source node');
});

test('disabling spatial audio bypasses the PannerNode without interrupting media output', async () => {
  AudioContextMock.instances.length = 0;
  const api = loadSpatialAudio();
  const audio = { paused: false };
  api.setEmitterPosition('npc-2', [1, 2, 3]);
  assert.equal(await api.connect('npc-2', audio, { spatial: true }), true);
  const context = AudioContextMock.instances[0];
  const source = context.sources[0];
  const panner = context.panners[0];
  const master = context.master[0];

  api.clearEmitterPosition('npc-2');
  assert.equal(api.getStats().spatialSources, 0);
  assert.equal(source.connections[0], master, 'the media source stays connected to the master output');
  assert.equal(panner.connections.length, 0);

  api.setEmitterPosition('npc-2', [4, 5, 6]);
  assert.equal(api.getStats().spatialSources, 1);
  assert.equal(source.connections[0], panner, 're-enabling spatial output reconnects the existing source');
  assert.equal(panner.connections[0], master);
  assert.equal(context.sources.length, 1);
});

test('spatial connection can wait for the first owner transform after playback starts', async () => {
  AudioContextMock.instances.length = 0;
  const api = loadSpatialAudio();
  const audio = { paused: false };
  assert.equal(await api.connect('npc-3', audio, { spatial: true }), false);
  assert.equal(AudioContextMock.instances[0].state, 'running');
  api.setEmitterPosition('npc-3', [3, 2, 1]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(api.getStats().spatialSources, 1);
  assert.equal(AudioContextMock.instances[0].sources.length, 1);
});

test('unsupported browsers keep the native HTMLAudio playback path', async () => {
  const api = loadSpatialAudio(null);
  const audio = { paused: false };
  api.setEmitterPosition('npc-4', [1, 2, 3]);
  assert.equal(await api.connect('npc-4', audio, { spatial: true }), false);
  assert.deepEqual(JSON.parse(JSON.stringify(api.getStats())), {
    available: false, contextState: 'uninitialized', spatialOwners: 0, spatialSources: 0,
    audioGraphSources: 0, emitters: 1
  });
  assert.equal(audio.paused, false);
});

test('failed AudioContext resume leaves the source unconnected for native fallback', async () => {
  AudioContextMock.instances.length = 0;
  class BlockedContext extends AudioContextMock {
    resume() { return Promise.reject(new Error('autoplay blocked')); }
  }
  const api = loadSpatialAudio(BlockedContext);
  const audio = { paused: false };
  api.setEmitterPosition('npc-5', [0, 0, 0]);
  assert.equal(await api.connect('npc-5', audio, { spatial: true }), false);
  assert.equal(BlockedContext.instances[0].sources.length, 0);
  assert.equal(audio.paused, false);
});
