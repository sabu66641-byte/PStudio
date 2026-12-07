const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = path => fs.readFileSync(path, 'utf8');

function createAudioRuntime(objects = [{ id: 'player', name: 'Player' }]) {
  const played = [];
  const stopped = [];
  const volumes = [];
  const active = new Set();
  const events = [];
  const busChanges = [];
  const clearedBuses = [];
  const spatial = { listeners: [], emitters: [], cleared: [], setListenerPosition(...args) { this.listeners.push(args); return true; },
    setSpatialPosition(...args) { this.emitters.push(args); return true; },
    clearSpatialPosition(ownerId) { this.cleared.push(String(ownerId)); return true; } };
  const window = {
    PStudioSpatialAudio: spatial,
    PStudioAudioService: {
      hasAsset: name => name === 'footstep' || name === 'music',
      hasSound: (owner, name) => active.has(String(owner) + ':' + String(name)),
      play(owner, name, volume, loop) {
        played.push({ owner, name, volume, loop });
        active.add(String(owner) + ':' + String(name));
        return true;
      },
      stop(owner, name) {
        stopped.push({ owner, name });
        return active.delete(String(owner) + ':' + String(name));
      },
      setVolume(owner, name, volume) {
        volumes.push({ owner, name, volume });
        return active.has(String(owner) + ':' + String(name));
      },
      setListenerPosition(...args) { spatial.listeners.push(args); return true; },
      setSpatialPosition(...args) { spatial.emitters.push(args); return true; },
      clearSpatialPosition(ownerId) { spatial.cleared.push(String(ownerId)); return true; },
      setOwnerBus(ownerId, bus) { busChanges.push({ ownerId: String(ownerId), bus }); return true; },
      clearOwnerBus(ownerId) { clearedBuses.push(String(ownerId)); return true; }
    },
    PStudioEvents: { emit(type, payload) { events.push({ type, payload }); } }
  };
  const sandbox = {
    window, console, Math, Number, Map, Set, WeakMap, Date,
    Object, Array, String, Boolean, TypeError, Error, Promise, JSON
  };
  vm.runInNewContext(read('static/pstudio_ecs.js'), sandbox, { filename: 'pstudio_ecs.js' });
  vm.runInNewContext(read('static/pstudio_ecs_audio.js'), sandbox, { filename: 'pstudio_ecs_audio.js' });
  const ecs = window.PStudioECS;
  const audio = window.PStudioECSAudio;
  ecs.syncSceneObjects(objects);
  return { ecs, audio, objects, played, stopped, volumes, active, events, spatial, busChanges, clearedBuses, window };
}

test('AudioEmitter exposes the supported audio buses as a bounded inspector enum', () => {
  const { ecs } = createAudioRuntime();
  const schema = ecs.getComponentDefinition('AudioEmitter').schema;
  assert.equal(schema.bus.type, 'enum');
  assert.equal(schema.bus.default, 'sfx');
  assert.deepEqual(JSON.parse(JSON.stringify(schema.bus.options)), ['music', 'sfx', 'ui', 'ambience', 'voice']);
});

test('AudioEmitter is persistent authoring data while AudioCommand is transient runtime data', () => {
  const { ecs } = createAudioRuntime();
  const emitter = ecs.getComponentDefinition('AudioEmitter');
  const command = ecs.getComponentDefinition('AudioCommand');
  assert.equal(emitter.persistent, true);
  assert.equal(emitter.internal, false);
  assert.equal(command.persistent, false);
  assert.equal(command.internal, true);
});


test('spatial AudioEmitter follows camera listener and Scene Object world transforms', () => {
  const { ecs, audio, objects, spatial } = createAudioRuntime();
  assert.equal(audio.attachEmitter('player', {
    spatial: true, minDistance: 2, maxDistance: 40, rolloff: 1.5
  }), true);
  const commands = new Map([
    ['camera', [{ type: 'camera', x: 1, y: 2, z: 3, targetX: 1, targetY: 2, targetZ: -7 }]],
    ['player', [{ type: 'model', x: 7, y: 8, z: 9 }]]
  ]);
  assert.equal(audio.updateSpatial(objects, commands), true);
  assert.equal(JSON.stringify(spatial.listeners[0]), JSON.stringify([[1, 2, 3], [0, 0, -10], [0, 1, 0]]));
  assert.equal(spatial.emitters.length, 1);
  assert.equal(spatial.emitters[0][0], 'player');
  assert.equal(JSON.stringify(spatial.emitters[0][1]), JSON.stringify([7, 8, 9]));
  assert.equal(spatial.emitters[0][2].minDistance, 2);
  assert.equal(spatial.emitters[0][2].maxDistance, 40);
  assert.equal(spatial.emitters[0][2].rolloff, 1.5);

  const playerEntity = ecs.getEntityForSceneObject('player');
  ecs.setComponent(playerEntity, 'AudioEmitter', {
    enabled: true, muted: false, volume: 1, spatial: false,
    minDistance: 1, maxDistance: 100, rolloff: 1
  });
  audio.updateSpatial(objects, commands);
  assert.deepEqual(spatial.cleared, ['player'], 'direct ECS component edits clear stale spatial state without deleting the emitter');
});

test('Audio play requests dispatch through the Audio service during postUpdate', () => {
  const { ecs, audio, played } = createAudioRuntime();
  assert.equal(audio.play('player', 'footstep', 0.75, false), true);
  assert.equal(played.length, 0, 'AudioCommand is queued, not played inline');
  assert.equal(ecs.query(['AudioCommand']).length, 1);

  ecs.updatePhase('postUpdate', 1 / 60, {});
  assert.deepEqual(played, [{ owner: 'player', name: 'footstep', volume: 0.75, loop: false }]);
  assert.equal(ecs.query(['AudioCommand']).length, 0);
  assert.deepEqual(audio.getState().pendingCount, 0);
});

test('AudioEmitter settings scale volume and mute without taking ownership of Audio resources', () => {
  const { ecs, audio, played } = createAudioRuntime();
  assert.equal(audio.attachEmitter('player', { volume: 0.4, muted: false }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(audio.getEmitter('player'))), {
    enabled: true, muted: false, volume: 0.4, spatial: false, minDistance: 1, maxDistance: 100, rolloff: 1, bus: 'sfx'
  });

  audio.play('player', 'footstep', 0.5, true);
  ecs.updatePhase('postUpdate', 1 / 60, {});
  assert.equal(played[0].volume, 0.2);
  assert.equal(played[0].loop, true);

  audio.attachEmitter('player', { volume: 0.8, muted: true });
  audio.play('player', 'music', 1, true);
  ecs.updatePhase('postUpdate', 1 / 60, {});
  assert.equal(played[1].volume, 0);
  assert.equal(audio.detachEmitter('player'), true);
  assert.equal(audio.getEmitter('player'), null);
});

test('stop and set-volume commands preserve ordering for a newly queued play', () => {
  const { ecs, audio, played, stopped, volumes } = createAudioRuntime();
  assert.equal(audio.play('player', 'music', 1, true), true);
  assert.equal(audio.setVolume('player', 'music', 0.3), true);
  assert.equal(audio.stop('player', 'music'), true);

  ecs.updatePhase('postUpdate', 1 / 60, {});
  assert.equal(played.length, 1);
  assert.equal(volumes.length, 1);
  assert.equal(volumes[0].volume, 0.3);
  assert.deepEqual(stopped, [{ owner: 'player', name: 'music' }]);
  assert.equal(ecs.query(['AudioCommand']).length, 0);
  assert.equal(audio.stop('player', 'music'), false);
});

test('missing audio assets fail synchronously and clearing drops pending commands', () => {
  const { ecs, audio, played } = createAudioRuntime();
  assert.throws(() => audio.play('player', 'missing', 1, false), /音声アセットが見つかりません/);
  assert.equal(audio.play('player', 'footstep', 1, false), true);
  assert.equal(ecs.query(['AudioCommand']).length, 1);
  assert.equal(audio.clear(), true);
  assert.equal(ecs.query(['AudioCommand']).length, 0);
  ecs.updatePhase('postUpdate', 1 / 60, {});
  assert.equal(played.length, 0);
});

test('Inspector-side AudioEmitter bus edits propagate to active owner audio', () => {
  const { ecs, audio, busChanges } = createAudioRuntime();
  assert.equal(audio.attachEmitter('player', { bus: 'music' }), true);
  const entity = ecs.getEntityForSceneObject('player');
  const current = ecs.getComponent(entity, 'AudioEmitter');
  ecs.setComponent(entity, 'AudioEmitter', { ...current, bus: 'ambience' });

  assert.equal(audio.updateSpatial([{ id: 'player', x: 0, y: 0, z: 0 }], new Map()), false);
  assert.deepEqual(busChanges.slice(-1), [{ ownerId: 'player', bus: 'ambience' }]);
});

test('AudioEmitter assigns a validated mixer bus and clears its owner override on detach', () => {
  const { audio, busChanges, clearedBuses } = createAudioRuntime();
  assert.equal(audio.attachEmitter('player', { bus: 'voice' }), true);
  assert.equal(audio.getEmitter('player').bus, 'voice');
  assert.deepEqual(busChanges, [{ ownerId: 'player', bus: 'voice' }]);

  assert.equal(audio.attachEmitter('player', { bus: '__proto__' }), true);
  assert.equal(audio.getEmitter('player').bus, 'sfx');
  assert.deepEqual(busChanges[1], { ownerId: 'player', bus: 'sfx' });

  assert.equal(audio.detachEmitter('player'), true);
  assert.deepEqual(clearedBuses, ['player']);
});

test('removed Scene Objects release persistent category bus overrides', () => {
  const { audio, busChanges, clearedBuses } = createAudioRuntime();
  assert.equal(audio.attachEmitter('player', { bus: 'ambience' }), true);
  assert.equal(audio.updateSpatial([], new Map()), false);
  assert.deepEqual(busChanges, [{ ownerId: 'player', bus: 'ambience' }]);
  assert.deepEqual(clearedBuses, ['player']);
  assert.equal(audio.updateSpatial([], new Map()), false);
  assert.deepEqual(clearedBuses, ['player'], 'removed owners are released only once');
});

test('AudioEmitter attachment follows Scene Object identity and detaches safely', () => {
  const { ecs, audio } = createAudioRuntime();
  assert.equal(audio.attachEmitter('missing'), false);
  assert.equal(audio.attachEmitter('player'), true);
  const entity = ecs.getEntityForSceneObject('player');
  assert.ok(ecs.hasComponent(entity, 'AudioEmitter'));
  assert.equal(audio.detachEmitter('player'), true);
  assert.equal(ecs.hasComponent(entity, 'AudioEmitter'), false);
});
