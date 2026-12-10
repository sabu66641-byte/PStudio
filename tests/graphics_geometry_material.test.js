const test = require("node:test");
const assert = require("node:assert/strict");
const { createPStudioGraphicsGeometryCore } = require("../static/pstudio_graphics_geometry_core.mjs");
const { createPStudioGraphicsMaterialCore } = require("../static/pstudio_graphics_material_core.mjs");
const { createPStudioGraphicsGeometryUploader } = require("../static/pstudio_graphics_geometry_uploader.mjs");
const { createPStudioGraphicsSceneCore } = require("../static/pstudio_graphics_scene_core.mjs");
const { createPStudioGraphicsAssetCore } = require("../static/pstudio_graphics_asset_core.mjs");
const { createPStudioGraphicsResourceCore } = require("../static/pstudio_graphics_resource_core.mjs");
const { createPStudioGraphicsCore } = require("../static/pstudio_graphics_core.mjs");

function triangleGeometry(id = "geo.triangle") {
  return {
    id,
    attributes: {
      position: { data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), itemSize: 3 },
      normal: { data: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), itemSize: 3 },
      uv: { data: new Float32Array([0, 0, 1, 0, 0, 1]), itemSize: 2 }
    },
    indices: new Uint16Array([0, 1, 2]),
    morphTargets: [{ name: "raise", attributes: { position: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]) } }],
    morphTargetsRelative: true
  };
}
function mockHal() {
  let lastFrame = null;
  return {
    initialize: async () => ({ state: "ready", backend: "webgpu" }),
    render: frame => { lastFrame = frame; return true; },
    resize: () => true,
    dispose: () => true,
    getState: () => ({ state: "ready", backend: "webgpu" }),
    getLastFrame: () => lastFrame
  };
}

test("Geometry Core copies input and output arrays and computes stable bounds", () => {
  const core = createPStudioGraphicsGeometryCore();
  const input = triangleGeometry();
  const original = input.attributes.position.data;
  const descriptor = core.register(input);
  original[0] = 99;
  assert.equal(descriptor.vertexCount, 3);
  assert.equal(descriptor.indexCount, 3);
  assert.deepEqual(descriptor.bounds.min, [0, 0, 0]);
  assert.deepEqual(descriptor.bounds.max, [1, 1, 0]);
  const output = core.get("geo.triangle");
  output.attributes.position.data[0] = 77;
  assert.equal(core.get("geo.triangle").attributes.position.data[0], 0);
  assert.equal(core.stats().geometryCount, 1);
  core.dispose();
});

test("Geometry Core rejects malformed vertex streams, out-of-range indices and overlapping groups", () => {
  const core = createPStudioGraphicsGeometryCore();
  assert.throws(() => core.register({
    id: "bad.count",
    attributes: { position: { data: new Float32Array([0, 0, 0, 1]), itemSize: 3 } }
  }), /multiple of itemSize/);
  assert.throws(() => core.register({
    id: "bad.index",
    attributes: { position: { data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), itemSize: 3 } },
    indices: new Uint16Array([0, 1, 9])
  }), /outside the geometry/);
  assert.throws(() => core.register({
    ...triangleGeometry("bad.groups"),
    groups: [{ start: 0, count: 3, materialSlot: 0 }, { start: 1, count: 2, materialSlot: 1 }]
  }), /cannot overlap/);
  core.dispose();
});

test("Geometry Uploader creates aligned GPU buffers and releases them transactionally", async () => {
  const geometry = createPStudioGraphicsGeometryCore();
  geometry.register(triangleGeometry());
  let created = 0, destroyed = 0, recoverySources = 0;
  const backend = {
    createResource: async (descriptor, config) => {
      created += 1;
      assert.equal(config.initialData.byteLength % 4, 0);
      assert.equal(typeof config.getRecoveryData, "function");
      assert.deepEqual(
        Array.from(config.getRecoveryData()),
        Array.from(config.initialData),
        "each uploaded GPU buffer must be restorable from Geometry Core CPU ownership"
      );
      recoverySources += 1;
      return {
        handle: { id: descriptor.id, byteLength: config.initialData.byteLength },
        dispose: () => { destroyed += 1; }
      };
    },
    destroyResource: resource => { resource?.dispose?.(); return true; }
  };
  const resources = createPStudioGraphicsResourceCore({ backend, gpuBudgetBytes: 1024 * 1024 });
  const uploader = createPStudioGraphicsGeometryUploader({ geometry, resources });
  const [first, second] = await Promise.all([uploader.upload("geo.triangle"), uploader.upload("geo.triangle")]);
  assert.equal(first, second);
  assert.equal(first.vertexCount, 3);
  assert.equal(first.indexBuffer.format, "uint16");
  assert.equal(first.indexBuffer.byteLength, 6);
  assert.equal(first.morphTargetsRelative, true);
  assert.equal(first.morphTargets.length, 1);
  assert.ok(first.morphTargets[0].attributes.position.buffer);
  assert.equal(uploader.stats().uploadCount, 1);
  assert.equal(created, 5);
  assert.equal(recoverySources, 5);
  const uploadLease = uploader.retain("geo.triangle");
  assert.ok(uploadLease);
  assert.throws(() => uploader.release("geo.triangle"), /draw list retains/);
  assert.equal(uploadLease.release(), true);
  assert.equal(uploader.release("geo.triangle"), 1);
  assert.equal(destroyed, 5);
  assert.equal(geometry.stats().retainedReferenceCount, 0);
  uploader.dispose();
  resources.dispose();
  geometry.dispose();
});

test("Material Core retains texture assets and protects in-flight descriptors", () => {
  const assets = createPStudioGraphicsAssetCore();
  assets.register({ id: "texture.albedo", type: "texture", estimatedBytes: 64 }, { source: "owned" });
  const materials = createPStudioGraphicsMaterialCore({ assets });
  materials.register({
    id: "mat.stone",
    model: "pbr",
    baseColorFactor: [0.8, 0.7, 0.6, 1],
    metallicFactor: 0.1,
    roughnessFactor: 0.72,
    alphaMode: "OPAQUE",
    textures: { baseColor: { assetId: "texture.albedo", texCoord: 0, colorSpace: "srgb" } }
  });
  assert.throws(() => assets.remove("texture.albedo"), /dependent assets|retained asset/);
  const lease = materials.retain("mat.stone");
  assert.throws(() => materials.update("mat.stone", { roughnessFactor: 0.2 }), /retained material/);
  assert.equal(materials.packUniforms("mat.stone").length, 40);
  assert.ok(Math.abs(materials.packUniforms("mat.stone")[9] - 0.72) < 1e-6);
  lease.release();
  materials.update("mat.stone", { roughnessFactor: 0.2 });
  assert.equal(materials.get("mat.stone").roughnessFactor, 0.2);
  materials.remove("mat.stone");
  assert.equal(assets.remove("texture.albedo"), true);
  materials.dispose();
  assets.dispose();
});

test("Scene pipeline resolves and leases geometry/material/asset references into a render submission", async () => {
  const hal = mockHal();
  const core = createPStudioGraphicsCore({ hal });
  core.scene.createScene({ id: "scene.main" });
  core.geometry.register(triangleGeometry());
  core.assets.register({ id: "asset.albedo", type: "texture", estimatedBytes: 32 }, { pixels: "opaque" });
  core.materials.register({
    id: "mat.albedo",
    roughnessFactor: 0.65,
    textures: { baseColor: "asset.albedo" }
  });
  core.scene.createEntity({
    id: "entity.triangle", sceneId: "scene.main",
    geometryId: "geo.triangle", materialIds: ["mat.albedo"]
  });
  await core.renderer.initialize();
  const submission = core.submitScene("scene.main", {
    frameId: 1, timeMs: 16, deltaMs: 16,
    viewport: { width: 64, height: 64, pixelRatio: 1 }
  });
  assert.equal(submission.accepted, true);
  const frame = hal.getLastFrame();
  assert.equal(frame.metadata.pstudioSceneDrawList.drawCount, 1);
  assert.equal(frame.metadata.pstudioSceneDrawList.draws[0].geometryId, "geo.triangle");
  assert.equal(frame.metadata.pstudioSceneDrawList.draws[0].materials[0].id, "mat.albedo");
  assert.throws(() => core.geometry.remove("geo.triangle"), /retained geometry/);
  assert.throws(() => core.materials.update("mat.albedo", { roughnessFactor: 0.1 }), /retained material/);
  assert.throws(() => core.dispose(), /retained geometry|retained material/);
  submission.release();
  assert.equal(core.dispose(), true);
});

test("Scene pipeline rejects unresolved references and releases partial leases on failure", () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  core.scene.createScene({ id: "scene.invalid" });
  core.geometry.register(triangleGeometry());
  core.scene.createEntity({ id: "entity.invalid", sceneId: "scene.invalid", geometryId: "geo.triangle", materialIds: ["mat.missing"] });
  assert.throws(() => core.buildSceneDrawList("scene.invalid"), /material not found/);
  assert.equal(core.geometry.stats().retainedReferenceCount, 0);
  assert.equal(core.dispose(), true);
});


test("Scene draw lists retain uploaded GPU geometry until explicit release", async () => {
  const hal = mockHal();
  const backend = {
    backend: "webgpu",
    createResource: async descriptor => ({
      handle: { id: descriptor.id },
      dispose: () => true
    }),
    destroyResource: () => true
  };
  const core = createPStudioGraphicsCore({ hal, gpuRuntime: backend });
  core.scene.createScene({ id: "scene.gpu" });
  core.geometry.register(triangleGeometry());
  core.materials.register({ id: "mat.gpu", roughnessFactor: 0.5 });
  core.scene.createEntity({
    id: "entity.gpu", sceneId: "scene.gpu",
    geometryId: "geo.triangle", materialIds: ["mat.gpu"]
  });
  await core.geometryUploader.upload("geo.triangle");
  const drawList = core.buildSceneDrawList("scene.gpu", { requireGpuUploads: true });
  assert.equal(drawList.draws[0].gpuGeometry.vertexCount, 3);
  assert.equal(core.geometryUploader.stats().retainedReferenceCount, 1);
  assert.throws(() => core.geometryUploader.release("geo.triangle"), /draw list retains/);
  assert.throws(() => core.dispose(), /retained geometry leases/);
  drawList.release();
  assert.equal(core.geometryUploader.stats().retainedReferenceCount, 0);
  assert.equal(core.geometryUploader.release("geo.triangle"), 1);
  assert.equal(core.dispose(), true);
});


test("Geometry Uploader draw data resolves replacement vertex, index and morph handles after GPU resource recovery", async () => {
  const geometry = createPStudioGraphicsGeometryCore();
  geometry.register(triangleGeometry());
  function backend(name) {
    return {
      createResource(descriptor, config) {
        return {
          id: descriptor.id,
          handle: { id: descriptor.id, owner: name, bytes: config.initialData?.byteLength || 0 },
          dispose() { return true; }
        };
      },
      destroyResource(resource) { resource?.dispose?.(); return true; }
    };
  }
  const resources = createPStudioGraphicsResourceCore({ backend: backend("old"), gpuBudgetBytes: 1024 * 1024 });
  const uploader = createPStudioGraphicsGeometryUploader({ geometry, resources });
  try {
    const uploaded = await uploader.upload("geo.triangle");
    const oldVertex = uploaded.vertexBuffers.position.buffer;
    const oldIndex = uploaded.indexBuffer.buffer;
    const oldMorph = uploaded.morphTargets[0].attributes.position.buffer;
    assert.equal(oldVertex.owner, "old");

    const staged = await resources.prepareRehydrateGPU(backend("replacement"));
    assert.equal(staged.requested, uploader.stats().bufferCount);
    assert.equal(staged.commit(), uploader.stats().bufferCount);

    assert.notStrictEqual(uploaded.vertexBuffers.position.buffer, oldVertex);
    assert.notStrictEqual(uploaded.indexBuffer.buffer, oldIndex);
    assert.notStrictEqual(uploaded.morphTargets[0].attributes.position.buffer, oldMorph);
    assert.equal(uploaded.vertexBuffers.position.buffer.owner, "replacement");
    assert.equal(uploaded.indexBuffer.buffer.owner, "replacement");
    assert.equal(uploaded.morphTargets[0].attributes.position.buffer.owner, "replacement");
  } finally {
    uploader.dispose();
    resources.dispose({ force: true });
    geometry.dispose();
  }
});


test("Geometry Core recovery leases expose isolated morph-attribute copies", () => {
  const core = createPStudioGraphicsGeometryCore();
  core.register(triangleGeometry());
  const lease = core.retain("geo.triangle");
  const first = lease.getMorphAttribute(0, "position");
  assert.ok(first instanceof Float32Array);
  const original = first[0];
  first[0] = original + 1000;
  assert.equal(lease.getMorphAttribute(0, "position")[0], original);
  assert.equal(lease.release(), true);
  assert.throws(() => lease.getMorphAttribute(0, "position"), /lease has been released/);
  core.dispose();
});
