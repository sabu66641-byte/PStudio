'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioGraphicsSceneCore } = require('../static/pstudio_graphics_scene_core.mjs');
const { createPStudioGraphicsAssetCore } = require('../static/pstudio_graphics_asset_core.mjs');
const { createPStudioGraphicsProductionSession } = require('../static/pstudio_graphics_production_session.mjs');
const { createPStudioGraphicsCamera } = require('../static/pstudio_graphics_camera.mjs');

function makeView() {
  return {
    id: 'editor-camera',
    viewport: { width: 640, height: 360, pixelRatio: 1 },
    viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    projectionMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    cameraPosition: [0, 0, 3]
  };
}
function makeAdapter(state) {
  return {
    descriptor: { id: 'pstudio.test.session', backend: 'webgpu', priority: 1 },
    supports: ({ canvas }) => !!canvas,
    async initialize(context) {
      state.canvas = context.canvas;
      return {
        backend: 'webgpu',
        deviceLost: new Promise(() => {}),
        render(frame) { state.frames.push(frame); return true; },
        resize(width, height, ratio) { state.resize = [width, height, ratio]; return true; },
        getCapabilities() { return { backend: 'webgpu', independent: true }; },
        getMetrics() { return null; },
        dispose() { state.disposed = true; return true; }
      };
    }
  };
}
function fixture() {
  const sceneCore = createPStudioGraphicsSceneCore();
  sceneCore.createScene({ id: 'world' });
  const assetCore = createPStudioGraphicsAssetCore();
  assetCore.register({ id: 'geo.triangle', type: 'geometry', estimatedBytes: 128 }, {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0]
  });
  assetCore.register({ id: 'mat.stone', type: 'material', estimatedBytes: 32 }, {
    model: 'pbr', baseColor: [0.5, 0.5, 0.5, 1], roughness: 0.7
  });
  sceneCore.createEntity({
    id: 'triangle', sceneId: 'world', geometryId: 'geo.triangle',
    materialIds: ['mat.stone'], transform: { position: [1, 0, 0] }
  });
  return { sceneCore, assetCore };
}

test('PGEI production session connects PStudio Scene Core and Asset Core directly to a Three.js-free renderer', async () => {
  const previous = globalThis.THREE;
  const state = { frames: [] };
  const { sceneCore, assetCore } = fixture();
  try {
    delete globalThis.THREE;
    const session = createPStudioGraphicsProductionSession({
      canvas: {},
      sceneCore,
      assetCore,
      sceneId: 'world',
      view: makeView(),
      createAdapter: () => makeAdapter(state),
      now: () => 100
    });
    await session.initialize();
    assert.equal(session.getState().runtime.state, 'ready');
    assert.equal(session.render({ timeSeconds: 1, deltaSeconds: 1 / 60 }), true);
    assert.equal(state.frames.length, 1);
    assert.equal(state.frames[0].scene.kind, 'pstudio-graphics-scene-asset');
    assert.deepEqual(state.frames[0].scene.entities[0].matrixWorld.slice(12, 15), [1, 0, 0]);
    assert.equal(state.frames[0].view.cameraPosition[2], 3);
    session.updateEntity('triangle', { transform: { position: [2, 0, 0] } });
    assert.equal(session.render({ timeSeconds: 2, deltaSeconds: 1 / 60 }), true);
    assert.deepEqual(state.frames[1].scene.entities[0].matrixWorld.slice(12, 15), [2, 0, 0]);
    session.resize(800, 450, 1.5);
    assert.deepEqual(state.resize, [800, 450, 1.5]);
    assert.equal(session.dispose(), true);
    assert.equal(state.disposed, true);
    assert.equal(assetCore.stats().retainedCount, 0);
  } finally {
    assetCore.dispose({ force: true });
    sceneCore.dispose();
    if (previous !== undefined) globalThis.THREE = previous;
  }
});

test('PGEI production session preserves editor selection and pause controls without a legacy renderer', async () => {
  const state = { frames: [] };
  const { sceneCore, assetCore } = fixture();
  const session = createPStudioGraphicsProductionSession({
    canvas: {}, sceneCore, assetCore, sceneId: 'world', view: makeView(),
    createAdapter: () => makeAdapter(state)
  });
  await session.initialize();
  assert.equal(session.select('triangle').entityId, 'triangle');
  assert.equal(session.inspect().selected, true);
  assert.equal(session.setMode('pause'), 'pause');
  assert.equal(session.render(), false);
  assert.equal(state.frames.length, 0);
  assert.equal(session.setMode('play'), 'play');
  assert.equal(session.render(), true);
  assert.equal(state.frames.length, 1);
  session.dispose();
  assetCore.dispose();
  sceneCore.dispose();
});


test('PGEI production session accepts an independent camera and refreshes its view matrices', async () => {
  const state = { frames: [] };
  const { sceneCore, assetCore } = fixture();
  const camera = createPStudioGraphicsCamera({
    position: [0, 0, 3], target: [0, 0, 0],
    viewport: { width: 640, height: 360, pixelRatio: 1 }
  });
  const session = createPStudioGraphicsProductionSession({
    canvas: {}, sceneCore, assetCore, sceneId: 'world', camera,
    createAdapter: () => makeAdapter(state), now: () => 0
  });
  await session.initialize();
  assert.equal(session.getState().cameraId, 'main');
  camera.setPose({ position: [2, 1, 5], target: [0, 0, 0] });
  assert.equal(session.render({ timeSeconds: 1 }), true);
  assert.deepEqual(Array.from(state.frames[0].view.cameraPosition), [2, 1, 5]);
  session.resize(1280, 720, 2);
  assert.equal(state.frames[0].view.viewport.width, 640);
  assert.equal(session.render({ timeSeconds: 2 }), true);
  assert.equal(state.frames[1].view.viewport.width, 1280);
  assert.equal(state.frames[1].view.viewport.pixelRatio, 2);
  assert.equal(camera.getState().viewport.width, 1280);
  session.dispose();
  assert.equal(assetCore.stats().retainedCount, 0);
  assetCore.dispose();
  sceneCore.dispose();
});
