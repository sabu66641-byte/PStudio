'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioGraphicsCore } = require('../static/pstudio_graphics_core.mjs');
const { createPStudioGraphicsSceneAsset } = require('../static/pstudio_graphics_scene_asset.mjs');
const { createPStudioGraphicsProductionSession } = require('../static/pstudio_graphics_production_session.mjs');

function mockHal() {
  let state = 'idle';
  return {
    initialize: async () => { state = 'ready'; return { state, backend: 'webgpu' }; },
    render: () => true,
    resize: () => true,
    dispose: () => { state = 'disposed'; return true; },
    getState: () => ({ state, backend: state === 'ready' ? 'webgpu' : null })
  };
}
function makeView() {
  return {
    id: 'core-test-camera',
    viewport: { width: 640, height: 360, pixelRatio: 1 },
    viewMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    projectionMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    cameraPosition: [0, 0, 3]
  };
}
function makeAdapter(state) {
  return {
    descriptor: { id: 'pstudio.test.core-scene', backend: 'webgpu', priority: 1 },
    supports: ({ canvas }) => !!canvas,
    async initialize() {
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
function triangle(id = 'geo.triangle') {
  return {
    id,
    attributes: {
      position: { data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), itemSize: 3 },
      normal: { data: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), itemSize: 3 },
      uv: { data: new Float32Array([0, 0, 1, 0, 0, 1]), itemSize: 2 }
    },
    indices: new Uint16Array([0, 1, 2])
  };
}
function registerCoreScene(core, sceneId = 'world') {
  core.scene.createScene({ id: sceneId, metadata: { clearColor: [0.02, 0.03, 0.05, 1] } });
  core.assets.register({
    id: 'texture.albedo', type: 'texture', domain: 'cpu', estimatedBytes: 16,
    metadata: { width: 2, height: 2, format: 'rgba8unorm-srgb' }
  }, {
    width: 2, height: 2, format: 'rgba8unorm-srgb',
    data: new Uint8Array([255, 80, 40, 255, 240, 100, 50, 255, 220, 70, 45, 255, 250, 90, 60, 255])
  });
  core.assets.register({
    id: 'texture.shared-data', type: 'texture', domain: 'cpu', estimatedBytes: 16,
    metadata: { width: 2, height: 2, format: 'rgba8unorm' }
  }, {
    width: 2, height: 2, format: 'rgba8unorm',
    data: new Uint8Array([128, 128, 255, 255, 128, 128, 255, 255, 128, 128, 255, 255, 128, 128, 255, 255])
  });
  core.geometry.register(triangle());
  core.materials.register({
    id: 'mat.stone', model: 'pbr',
    baseColorFactor: [0.8, 0.7, 0.6, 1],
    metallicFactor: 0.1, roughnessFactor: 0.72,
    textures: {
      baseColor: {
        assetId: 'texture.albedo', texCoord: 0, colorSpace: 'srgb',
        sampler: { wrapU: 'repeat', wrapV: 'repeat', magFilter: 'linear', minFilter: 'linear' }
      },
      metallicRoughness: { assetId: 'texture.shared-data', colorSpace: 'linear' },
      normal: { assetId: 'texture.shared-data', colorSpace: 'linear' }
    }
  });
  core.scene.createEntity({
    id: 'entity.triangle', sceneId,
    geometryId: 'geo.triangle', materialIds: ['mat.stone'],
    transform: { position: [1, 0, 0] }
  });
}

function makeTriangleGlb({ extensionsRequired = [] } = {}) {
  const bin = new ArrayBuffer(36), binView = new DataView(bin);
  [0,0,0, 1,0,0, 0,1,0].forEach((value, index) => binView.setFloat32(index * 4, value, true));
  const document = {
    asset: { version: '2.0' },
    ...(extensionsRequired.length ? { extensionsRequired } : {}),
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [1,1,0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    nodes: [{ mesh: 0, translation: [2,0,0] }],
    scenes: [{ nodes: [0] }],
    scene: 0
  };
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = (json.length + 3) & ~3;
  const total = 12 + 8 + jsonLength + 8 + 36;
  const glb = new ArrayBuffer(total), view = new DataView(glb);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(glb, 20, json.length).set(json);
  view.setUint32(20 + jsonLength, 36, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true);
  new Uint8Array(glb, 28 + jsonLength, 36).set(new Uint8Array(bin));
  return glb;
}

function sceneAssetForImport() {
  return createPStudioGraphicsSceneAsset({
    id: 'source.asset', revision: 7,
    textures: [{
      id: 'source.texture', width: 2, height: 2,
      data: new Uint8Array([255, 255, 255, 255, 220, 220, 220, 255, 180, 180, 180, 255, 140, 140, 140, 255]),
      format: 'rgba8unorm-srgb', addressModeU: 'repeat', addressModeV: 'repeat',
      magFilter: 'linear', minFilter: 'linear', anisotropy: 1, mipSemantic: 'color-srgb'
    }],
    geometries: [{
      id: 'source.geometry',
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      uvs: [0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2]
    }],
    materials: [{
      id: 'source.material', model: 'pbr',
      baseColor: [0.7, 0.8, 0.9, 1], metallic: 0.15, roughness: 0.45,
      textureIds: { baseColor: 'source.texture' },
      textureTransforms: { baseColor: { offset: [0, 0], scale: [1, 1], rotation: 0, texCoord: 0 } }
    }],
    nodes: [{
      id: 'source.node', name: 'Source Node', parentId: null,
      translation: [2, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1],
      worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1],
      matrixAuthored: false
    }],
    entities: [{
      id: 'source.primitive', nodeId: 'source.node',
      geometryId: 'source.geometry', materialId: 'source.material',
      matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1],
      visible: true
    }]
  });
}


test('PGEI production session rejects mixed Core ownership before allocating a runtime', () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const other = createPStudioGraphicsCore({ hal: mockHal() });
  try {
    registerCoreScene(core);
    other.scene.createScene({ id: 'world' });
    assert.throws(() => createPStudioGraphicsProductionSession({
      canvas: {}, graphicsCore: core, sceneCore: other.scene,
      sceneId: 'world', view: makeView(), createAdapter: () => makeAdapter({ frames: [] })
    }), /same Graphics Core composition/);
    assert.equal(core.geometry.stats().retainedReferenceCount, 0);
    assert.equal(core.materials.stats().retainedCount, 0);
    assert.equal(core.assets.stats().retainedReferenceCount, 3);
  } finally {
    core.dispose({ forceResources: true });
    other.dispose({ forceResources: true });
  }
});

test('PGEI production session renders Scene/Asset/Geometry/Material Core data without retaining edit locks', async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const state = { frames: [] };
  const previous = globalThis.THREE;
  try {
    delete globalThis.THREE;
    registerCoreScene(core);
    const session = createPStudioGraphicsProductionSession({
      canvas: {}, graphicsCore: core, sceneId: 'world',
      view: makeView(), createAdapter: () => makeAdapter(state), now: () => 100
    });
    await session.initialize();
    const animation = { clipId: 'walk', timeSeconds: 0.25 };
    const gi = { enabled: true, probeRevision: 4 };
    const renderTarget = { id: 'preview-target' };
    const quality = { preset: 'high' };
    const environment = { preset: 'evening' };
    assert.equal(session.render({
      timeSeconds: 1, deltaSeconds: 1 / 60,
      animation, gi, renderTarget, quality, environment
    }), true);
    assert.equal(state.frames.length, 1);
    assert.strictEqual(state.frames[0].animation, animation);
    assert.strictEqual(state.frames[0].gi, gi);
    assert.strictEqual(state.frames[0].renderTarget, renderTarget);
    assert.deepEqual(state.frames[0].quality, quality);
    assert.deepEqual(state.frames[0].environment, environment);
    const first = state.frames[0].scene;
    assert.equal(first.kind, 'pstudio-graphics-scene-asset');
    assert.equal(first.entities.length, 1);
    assert.deepEqual(first.entities[0].matrixWorld.slice(12, 15), [1, 0, 0]);
    assert.equal(first.geometries[0].vertexCount, 3);
    assert.equal(first.materials[0].roughness, 0.72);
    assert.equal(first.textures[0].data.byteLength, 16);
    const sharedTextureDescriptors = first.textures.filter(texture => texture.data[0] === 128 && texture.data[1] === 128);
    assert.equal(sharedTextureDescriptors.length, 2);
    assert.deepEqual(new Set(sharedTextureDescriptors.map(texture => texture.mipSemantic)), new Set(['data', 'normal']));
    assert.notEqual(sharedTextureDescriptors[0].id, sharedTextureDescriptors[1].id);
    assert.equal(session.inspect('entity.triangle').assets.length, 2);

    // Core payloads are copied into the immutable Scene Asset. The editor can
    // update materials immediately after a frame; the adapter does not pin them.
    core.materials.update('mat.stone', { roughnessFactor: 0.35 });
    assert.equal(session.render({ timeSeconds: 2, deltaSeconds: 1 / 60 }), true);
    const second = state.frames[1].scene;
    assert.equal(second.revision, first.revision + 1);
    assert.equal(second.materials[0].roughness, 0.35);

    assert.equal(session.dispose(), true);
    assert.equal(core.geometry.stats().retainedReferenceCount, 0);
    assert.equal(core.materials.stats().retainedCount, 0);
    // Material Core intentionally keeps its texture dependency alive while the
    // material exists; session-scoped leases must still be released.
    assert.equal(core.assets.stats().retainedReferenceCount, core.materials.stats().textureLeaseCount);
    assert.equal(core.assets.stats().retainedReferenceCount, 3);
  } finally {
    if (previous !== undefined) globalThis.THREE = previous;
    core.dispose({ forceResources: true });
  }
});

test('PGEI Scene Asset importer registers textures, geometry, materials and hierarchy transactionally', async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  try {
    const imported = core.importSceneAsset(sceneAssetForImport(), { sceneId: 'imported.world' });
    assert.equal(imported.entityCount, 1);
    assert.equal(imported.geometryCount, 1);
    assert.equal(imported.materialCount, 1);
    assert.equal(imported.textureCount, 1);
    const snapshot = core.scene.snapshot('imported.world');
    const mesh = snapshot.entities.find(entity => entity.geometryId);
    assert.ok(mesh);
    assert.deepEqual(mesh.worldMatrix.slice(12, 15), [2, 0, 0]);
    assert.equal(core.geometry.stats().geometryCount, 1);
    assert.equal(core.materials.stats().materialCount, 1);
    assert.equal(core.assets.stats().assetCount, 1);

    const state = { frames: [] };
    const session = createPStudioGraphicsProductionSession({
      canvas: {}, graphicsCore: core, sceneId: 'imported.world',
      view: makeView(), createAdapter: () => makeAdapter(state)
    });
    await session.initialize();
    assert.equal(session.render(), true);
    assert.equal(state.frames[0].scene.entities.length, 1);
    assert.deepEqual(state.frames[0].scene.entities[0].matrixWorld.slice(12, 15), [2, 0, 0]);
    assert.equal(state.frames[0].scene.materials[0].roughness, 0.45);
    session.dispose();
  } finally {
    core.dispose({ forceResources: true });
  }
});

test('PGEI Scene Asset importer rejects lossy shear transforms and rolls back newly registered resources', () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const source = sceneAssetForImport();
  const invalid = createPStudioGraphicsSceneAsset({
    ...source,
    id: 'source.sheared',
    nodes: [{
      ...source.nodes[0],
      matrixAuthored: true,
      matrix: [1, 0, 0, 0, 0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    }]
  });
  assert.throws(() => core.importSceneAsset(invalid, { sceneId: 'invalid.world' }), /shear|TRS/);
  assert.equal(core.scene.stats().sceneCount, 0);
  assert.equal(core.geometry.stats().geometryCount, 0);
  assert.equal(core.materials.stats().materialCount, 0);
  assert.equal(core.assets.stats().assetCount, 0);
  assert.equal(core.dispose(), true);
});


test('PGEI importer refuses Scene Assets carrying unsupported source features before allocating Core resources', () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const source = sceneAssetForImport();
  const unsupported = createPStudioGraphicsSceneAsset({
    id: 'source.unsupported',
    revision: source.revision,
    textures: source.textures,
    geometries: source.geometries,
    materials: source.materials,
    nodes: source.nodes,
    entities: source.entities,
    metadata: { unsupportedFeatures: [{ feature: 'extra-skin-influences', count: 8 }] }
  });
  assert.throws(
    () => core.importSceneAsset(unsupported, { sceneId: 'blocked.world' }),
    error => error.code === 'PSTUDIO_PGEI_IMPORT_UNSUPPORTED_FEATURES'
  );
  assert.equal(core.scene.stats().sceneCount, 0);
  assert.equal(core.geometry.stats().geometryCount, 0);
  assert.equal(core.materials.stats().materialCount, 0);
  assert.equal(core.assets.stats().assetCount, 0);
  core.dispose();
});

test('PGEI texture adapter rejects float data even when its byte length matches RGBA8 dimensions', async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const state = { frames: [] };
  core.scene.createScene({ id: 'world.float-texture' });
  core.assets.register({
    id: 'texture.float', type: 'texture', domain: 'cpu', estimatedBytes: 16,
    metadata: { width: 2, height: 2, format: 'rgba8unorm-srgb' }
  }, {
    width: 2, height: 2, format: 'rgba8unorm-srgb',
    data: new Float32Array([1, 1, 1, 1])
  });
  core.geometry.register(triangle());
  core.materials.register({
    id: 'mat.float', textures: {
      baseColor: { assetId: 'texture.float', colorSpace: 'srgb' }
    }
  });
  core.scene.createEntity({
    id: 'entity.float', sceneId: 'world.float-texture',
    geometryId: 'geo.triangle', materialIds: ['mat.float']
  });
  const session = createPStudioGraphicsProductionSession({
    canvas: {}, graphicsCore: core, sceneId: 'world.float-texture',
    view: makeView(), createAdapter: () => makeAdapter(state)
  });
  await session.initialize();
  assert.throws(() => session.render(), /exact RGBA8 pixels/);
  assert.equal(state.frames.length, 0);
  session.dispose();
  core.dispose({ forceResources: true });
});


test('GraphicsCore.loadGLB imports through the standalone PGEI loader into owned cores', async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  try {
    const loaded = await core.loadGLB(makeTriangleGlb(), { sceneId: 'loaded.glb.world' });
    assert.equal(loaded.report.supported, true);
    assert.equal(loaded.imported.geometryCount, 1);
    assert.equal(loaded.imported.materialCount, 1);
    assert.equal(loaded.imported.entityCount, 1);
    const snapshot = core.scene.snapshot('loaded.glb.world');
    const mesh = snapshot.entities.find(entity => entity.geometryId);
    assert.ok(mesh);
    assert.deepEqual(mesh.worldMatrix.slice(12, 15), [2, 0, 0]);
    assert.equal(core.geometry.describe(mesh.geometryId).vertexCount, 3);
    assert.equal(core.materials.describe(mesh.materialIds[0]).model, 'pbr');

    const state = { frames: [] };
    const session = createPStudioGraphicsProductionSession({
      canvas: {}, graphicsCore: core, sceneId: 'loaded.glb.world',
      view: makeView(), createAdapter: () => makeAdapter(state)
    });
    await session.initialize();
    assert.equal(session.render(), true);
    assert.equal(state.frames[0].scene.entities.length, 1);
    assert.deepEqual(state.frames[0].scene.entities[0].matrixWorld.slice(12, 15), [2, 0, 0]);
    session.dispose();
  } finally {
    core.dispose({ forceResources: true });
  }
});



test('GraphicsCore refuses strict:false GLB/glTF promotion when the loader reports unsupported features', async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  try {
    const unsupportedGlb = makeTriangleGlb({ extensionsRequired: ['EXT_vendor_required'] });
    await assert.rejects(
      core.loadGLB(unsupportedGlb, { sceneId: 'blocked.glb', strict: false }),
      error => error.code === 'PSTUDIO_PGEI_IMPORT_UNSUPPORTED_FEATURES' &&
        error.report?.supported === false
    );
    await assert.rejects(
      core.loadGLTF(unsupportedGlb, { sceneId: 'blocked.gltf', strict: false }),
      error => error.code === 'PSTUDIO_PGEI_IMPORT_UNSUPPORTED_FEATURES' &&
        error.report?.supported === false
    );
    assert.equal(core.scene.stats().sceneCount, 0);
    assert.equal(core.geometry.stats().geometryCount, 0);
    assert.equal(core.materials.stats().materialCount, 0);
    assert.equal(core.assets.stats().assetCount, 0);
  } finally {
    core.dispose({ forceResources: true });
  }
});

test('PGEI promotion failure during Core-to-scene conversion requests legacy rollback', async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const state = { frames: [], disposed: false };
  let rollbackReason = null;
  try {
    core.scene.createScene({ id: 'unsupported.material.world' });
    core.geometry.register(triangle());
    core.materials.register({
      id: 'mat.custom', model: 'custom',
      shader: { vertexShaderId: 'shader.vertex', fragmentShaderId: 'shader.fragment' }
    });
    core.scene.createEntity({
      id: 'entity.custom', sceneId: 'unsupported.material.world',
      geometryId: 'geo.triangle', materialIds: ['mat.custom']
    });
    const session = createPStudioGraphicsProductionSession({
      canvas: {}, graphicsCore: core, sceneId: 'unsupported.material.world',
      view: makeView(), createAdapter: () => makeAdapter(state),
      onRollbackRequested: detail => { rollbackReason = detail.reason; return true; }
    });
    await session.initialize();
    assert.throws(() => session.render(), /Custom PGEI shader materials require a production shader adapter/);
    assert.equal(state.frames.length, 0);
    assert.match(rollbackReason, /Custom PGEI shader materials/);
    assert.equal(session.getState().runtime.rollbackRequested, true);
    session.dispose();
    assert.equal(state.disposed, true);
  } finally {
    core.dispose({ forceResources: true });
  }
});
