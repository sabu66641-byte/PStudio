const test = require("node:test");
const assert = require("node:assert/strict");
const { createPStudioGraphicsCore } = require("../static/pstudio_graphics_core.mjs");
const { importPStudioLegacyScene } = require("../static/pstudio_graphics_legacy_import.mjs");

function legacyScene({ withTexture = false } = {}) {
  const geometry = {
    uuid: "legacy-geometry-1",
    attributes: {
      position: { array: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), itemSize: 3, count: 3 },
      normal: { array: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), itemSize: 3, count: 3 },
      uv: { array: new Float32Array([0, 0, 1, 0, 0, 1]), itemSize: 2, count: 3 }
    },
    index: { array: new Uint16Array([0, 1, 2]) },
    groups: [],
    drawRange: { start: 0, count: Infinity },
    morphAttributes: {},
    morphTargetsRelative: false
  };
  const texture = { uuid: "legacy-texture-1", colorSpace: "srgb", magFilter: 1006, minFilter: 1008, wrapS: 1001, wrapT: 1001, anisotropy: 4 };
  const material = {
    uuid: "legacy-material-1", type: "MeshStandardMaterial", isMeshStandardMaterial: true,
    color: { r: 0.8, g: 0.7, b: 0.6 }, emissive: { r: 0.02, g: 0.01, b: 0 },
    metalness: 0.15, roughness: 0.48, opacity: 1, transparent: false,
    normalScale: { x: 1, y: 1 }, side: 0,
    map: withTexture ? texture : null
  };
  const mesh = {
    uuid: "legacy-mesh-1", type: "Mesh", isMesh: true, geometry, material,
    position: { x: 0, y: 3, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 },
    scale: { x: 1, y: 1, z: 1 }, visible: true, castShadow: true, receiveShadow: true, children: []
  };
  const group = {
    uuid: "legacy-group-1", type: "Group", position: { x: 2, y: 0, z: 0 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 }, scale: { x: 1, y: 1, z: 1 },
    visible: true, children: [mesh]
  };
  return { name: "Legacy Showcase", children: [group] };
}
function mockHal() {
  return {
    initialize: async () => ({ state: "ready", backend: "webgpu" }),
    render: () => true, resize: () => true, dispose: () => true,
    getState: () => ({ state: "ready", backend: "webgpu" })
  };
}

test("Legacy importer transfers static scene hierarchy, geometry and PBR material into PGEI", async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const source = legacyScene();
  const result = await importPStudioLegacyScene(core, source, { sceneId: "import.scene" });
  assert.equal(result.entityCount, 2);
  assert.equal(result.geometryIds.length, 1);
  assert.equal(result.materialIds.length, 1);
  const drawList = core.buildSceneDrawList("import.scene");
  assert.equal(drawList.drawCount, 1);
  const draw = drawList.draws[0];
  assert.equal(draw.geometry.vertexCount, 3);
  assert.equal(draw.materials[0].model, "pbr");
  assert.equal(draw.materials[0].roughnessFactor, 0.48);
  assert.deepEqual(draw.worldMatrix.slice(12, 15), [2, 3, 0]);
  source.children[0].children[0].geometry.attributes.position.array[0] = 123;
  assert.equal(core.geometry.get(result.geometryIds[0]).attributes.position.data[0], 0);
  drawList.release();
  core.dispose();
});

test("Legacy importer fails closed for material models without an exact PGEI mapping", async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const source = legacyScene();
  source.children[0].children[0].material = {
    uuid: "legacy-phong", type: "MeshPhongMaterial", isMeshPhongMaterial: true,
    color: { r: 1, g: 1, b: 1 }, shininess: 30
  };
  await assert.rejects(
    importPStudioLegacyScene(core, source, { sceneId: "import.phong" }),
    /not supported by the PGEI importer/
  );
  assert.equal(core.scene.stats().sceneCount, 0);
  assert.equal(core.geometry.stats().geometryCount, 0);
  core.dispose();
});

test("Legacy importer requires explicit texture decoding and rolls back incomplete imports", async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  await assert.rejects(
    importPStudioLegacyScene(core, legacyScene({ withTexture: true }), { sceneId: "import.texture.missing" }),
    /requires an injected PGEI textureImporter/
  );
  assert.equal(core.scene.stats().sceneCount, 0);
  assert.equal(core.geometry.stats().geometryCount, 0);
  assert.equal(core.materials.stats().materialCount, 0);
  assert.equal(core.assets.stats().assetCount, 0);
  core.dispose();
});

test("Legacy importer retains decoded texture assets without retaining source Texture objects", async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const source = legacyScene({ withTexture: true });
  const result = await importPStudioLegacyScene(core, source, {
    sceneId: "import.texture",
    textureImporter: async (texture, context) => ({
      descriptor: { estimatedBytes: 4, mimeType: "application/x-rgba8" },
      value: { pixels: new Uint8Array([255, 128, 64, 255]), sourceId: context.id }
    })
  });
  assert.equal(result.assetIds.length, 1);
  assert.equal(core.materials.stats().textureLeaseCount, 1);
  assert.throws(() => core.assets.remove(result.assetIds[0]), /retained asset/);
  const drawList = core.buildSceneDrawList("import.texture");
  assert.equal(drawList.draws[0].materials[0].textures.baseColor.assetId, result.assetIds[0]);
  drawList.release();
  core.dispose();
});
