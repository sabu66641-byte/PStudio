'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioGraphicsSceneAsset } = require('../static/pstudio_graphics_scene_asset.mjs');
const { createPStudioGraphicsProductionRuntime } = require('../static/pstudio_graphics_production_runtime.mjs');

function scene(id = 'runtime.scene', revision = 1) {
  return createPStudioGraphicsSceneAsset({
    id, revision,
    geometries: [{ id: 'triangle', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }],
    materials: [{ id: 'surface', model: 'pbr', metallic: 0.15, roughness: 0.65 }],
    entities: [{ id: 'entity', geometryId: 'triangle', materialId: 'surface' }]
  });
}
function view() {
  return {
    id: 'main',
    viewport: { width: 640, height: 360, pixelRatio: 1 },
    viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    projectionMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    cameraPosition: [0, 0, 3]
  };
}
function fakeAdapter(stats) {
  return {
    descriptor: { id: 'pstudio.test.webgpu', backend: 'webgpu', priority: 1 },
    supports: ({ canvas }) => !!canvas,
    async initialize(context) {
      stats.context = context;
      return {
        backend: 'webgpu',
        deviceLost: new Promise(() => {}),
        render(frame) { stats.frames.push(frame); return true; },
        resize(w, h, ratio) { stats.resize = [w, h, ratio]; return true; },
        waitIdle() { return Promise.resolve(true); },
        getCapabilities() { return { backend: 'webgpu', test: true }; },
        getDevice() { return stats.device || null; },
        getCurrentSurfaceView() { return stats.surfaceView || null; },
        getCurrentSurfaceTexture() { return stats.surfaceTexture || null; },
        getMetrics() { return { gpuRenderMs: null, gpuTimingFresh: false }; },
        dispose() { stats.disposed = true; return true; }
      };
    }
  };
}

test('PGEI production runtime initializes a direct adapter without Three.js globals', async () => {
  const previous = globalThis.THREE;
  const stats = { frames: [] };
  try {
    delete globalThis.THREE;
    const runtime = createPStudioGraphicsProductionRuntime({
      canvas: { width: 640, height: 360 },
      scene: scene(),
      view: view(),
      createAdapter: () => fakeAdapter(stats),
      now: () => 100
    });
    await runtime.initialize();
    assert.equal(runtime.getState().state, 'ready');
    assert.equal(runtime.getState().sceneId, 'runtime.scene');
    assert.equal(runtime.render(), true);
    assert.equal(stats.frames.length, 1);
    assert.equal(stats.frames[0].scene.kind, 'pstudio-graphics-scene-asset');
    assert.equal(stats.frames[0].view.cameraPosition[2], 3);
    assert.equal(globalThis.THREE, undefined);
    runtime.dispose();
    assert.equal(stats.disposed, true);
  } finally {
    if (previous !== undefined) globalThis.THREE = previous;
  }
});

test('PGEI production runtime forwards the active WebGPU surface texture for Render Graph readback', async () => {
  const surfaceTexture = { label: 'pgei-active-surface' };
  const stats = { frames: [], surfaceTexture };
  const runtime = createPStudioGraphicsProductionRuntime({
    canvas: {},
    scene: scene('runtime.surface-texture'),
    view: view(),
    createAdapter: () => fakeAdapter(stats)
  });
  await runtime.initialize();
  assert.equal(runtime.getCurrentSurfaceTexture(), surfaceTexture);
  runtime.dispose();
});

test('PGEI runtime accepts scene and camera updates independently of rendering', async () => {
  const stats = { frames: [] };
  const runtime = createPStudioGraphicsProductionRuntime({
    canvas: {},
    scene: scene(),
    view: view(),
    createAdapter: () => fakeAdapter(stats),
    now: () => 200
  });
  await runtime.initialize();
  runtime.setScene(scene('runtime.next', 4));
  runtime.setView({ ...view(), cameraPosition: [4, 2, 1] });
  assert.equal(runtime.getState().sceneId, 'runtime.next');
  assert.equal(runtime.getState().sceneRevision, 4);
  assert.equal(runtime.getState().viewId, 'main');
  assert.equal(runtime.render(), true);
  assert.equal(stats.frames[0].scene.id, 'runtime.next');
  assert.deepEqual(Array.from(stats.frames[0].view.cameraPosition), [4, 2, 1]);
  runtime.resize(800, 450, 1.5);
  assert.deepEqual(stats.resize, [800, 450, 1.5]);
  runtime.dispose();
});

test('PGEI production runtime forwards explicit tone mapping settings', async () => {
  const stats = { frames: [] };
  const runtime = createPStudioGraphicsProductionRuntime({
    canvas: {},
    scene: scene('runtime.tone-mapping'),
    view: view(),
    createAdapter: () => fakeAdapter(stats)
  });
  await runtime.initialize();
  const toneMapping = { mode: 'aces-filmic', exposure: 1.12 };
  assert.equal(runtime.render({ toneMapping }), true);
  assert.equal(stats.frames[0].toneMapping, toneMapping);
  runtime.dispose();
});

test('PGEI runtime forwards GPU readback requests to its independent scene adapter', async () => {
  const stats = { frames: [] };
  const runtime = createPStudioGraphicsProductionRuntime({
    canvas: {},
    scene: scene('runtime.readback'),
    view: view(),
    createAdapter: () => fakeAdapter(stats)
  });
  await runtime.initialize();
  const request = {
    buffer: { label: 'readback' },
    width: 640, height: 360, bytesPerRow: 2560
  };
  assert.equal(runtime.render({ readbackRequest: request }), true);
  assert.equal(stats.frames[0].readbackRequest, request);
  runtime.dispose();
});

test('PGEI runtime rejects Three.js-shaped scene and missing projection matrices', async () => {
  const runtime = createPStudioGraphicsProductionRuntime({ canvas: {}, createAdapter: () => fakeAdapter({ frames: [] }) });
  assert.throws(() => runtime.setScene({ isScene: true }), /PStudio-owned/);
  assert.throws(() => runtime.setView({ viewport: { width: 1, height: 1 }, viewMatrix: view().viewMatrix }), /projectionMatrix/);
  runtime.dispose();
});

test('PGEI render failures request rollback without owning the legacy renderer', async () => {
  let rollback = null;
  const adapter = fakeAdapter({ frames: [] });
  adapter.initialize = async () => ({
    render() { throw new Error('simulated PGEI frame failure'); },
    dispose() { return true; }
  });
  const runtime = createPStudioGraphicsProductionRuntime({
    canvas: {},
    scene: scene(),
    view: view(),
    createAdapter: () => adapter,
    onRollbackRequested: detail => { rollback = detail.reason; return true; }
  });
  await runtime.initialize();
  assert.throws(() => runtime.render(), /simulated PGEI frame failure/);
  assert.equal(runtime.getState().state, 'failed');
  assert.equal(rollback, 'simulated PGEI frame failure');
  runtime.dispose();
});


test('PGEI device loss requests non-destructive rollback and leaves the legacy renderer owned by the caller', async () => {
  const stats = { frames: [], disposed: false };
  let rollback = null, deviceLoss = null;
  const adapter = fakeAdapter(stats);
  adapter.initialize = async context => {
    stats.context = context;
    return {
      backend: 'webgpu',
      deviceLost: Promise.resolve({ reason: 'unknown', message: 'simulated device loss' }),
      render() { return false; },
      resize() { return true; },
      dispose() { stats.disposed = true; return true; }
    };
  };
  const runtime = createPStudioGraphicsProductionRuntime({
    canvas: {}, scene: scene(), view: view(), createAdapter: () => adapter,
    onRollbackRequested: detail => { rollback = detail.reason; return true; },
    onDeviceLost: detail => { deviceLoss = detail.message; }
  });
  await runtime.initialize();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.getState().state, 'lost');
  assert.equal(runtime.getState().rollbackRequested, true);
  assert.equal(rollback, 'simulated device loss');
  assert.equal(deviceLoss, 'simulated device loss');
  assert.equal(stats.disposed, false);
  runtime.dispose();
  assert.equal(stats.disposed, true);
});
