const test = require("node:test");
const assert = require("node:assert/strict");
const { createPStudioGraphicsCore } = require("../static/pstudio_graphics_core.mjs");

function makeGLB(document, binary = new Uint8Array()) {
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = Math.ceil(json.byteLength / 4) * 4;
  const binLength = Math.ceil(binary.byteLength / 4) * 4;
  const hasBinary = binary.byteLength > 0;
  const totalLength = 12 + 8 + jsonLength + (hasBinary ? 8 + binLength : 0);
  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + jsonLength);
  output.set(json, 20);
  if (hasBinary) {
    const header = 20 + jsonLength;
    view.setUint32(header, binLength, true);
    view.setUint32(header + 4, 0x004e4942, true);
    output.set(binary, header + 8);
  }
  return output;
}
function simpleDocument(binaryByteLength = 42) {
  return {
    asset: { version: "2.0", generator: "PGEI-test" },
    buffers: [{ byteLength: binaryByteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }
    ],
    meshes: [{ name: "Triangle", primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    nodes: [{ name: "Translated triangle", mesh: 0, translation: [1, 2, 3] }],
    scenes: [{ name: "Minimal scene", nodes: [0] }],
    scene: 0
  };
}
function simpleBinary() {
  const bytes = new Uint8Array(42);
  new Float32Array(bytes.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Uint16Array(bytes.buffer, 36, 3).set([0, 1, 2]);
  return bytes;
}
function mockHal() {
  return {
    initialize: async () => ({ state: "ready", backend: "webgpu" }),
    render: () => true, resize: () => true, dispose: () => true,
    getState: () => ({ state: "ready", backend: "webgpu" })
  };
}

test("PGEI GLB parser ingests static glTF geometry and scene transforms without legacy loaders", async () => {
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  const glb = makeGLB(simpleDocument(), simpleBinary());
  const inspection = core.inspectGLB(glb);
  assert.equal(inspection.version, "2.0");
  assert.equal(inspection.meshCount, 1);
  const result = await core.loadGLB(glb, { sceneId: "scene.gltf" });
  assert.equal(result.sceneId, "scene.gltf");
  assert.equal(result.entityCount, 2);
  assert.equal(result.geometryIds.length, 1);
  const drawList = core.buildSceneDrawList("scene.gltf");
  assert.equal(drawList.drawCount, 1);
  assert.equal(drawList.draws[0].geometry.vertexCount, 3);
  assert.equal(drawList.draws[0].geometry.indexCount, 3);
  assert.deepEqual(drawList.draws[0].worldMatrix.slice(12, 15), [1, 2, 3]);
  assert.equal(drawList.draws[0].materials[0].model, "pbr");
  drawList.release();
  core.dispose();
});

test("PGEI GLB parser applies sparse accessors and preserves matrix node transforms", async () => {
  const binary = new Uint8Array(42 + 1 + 1 + 12);
  new Float32Array(binary.buffer, 0, 9).set([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  new Uint16Array(binary.buffer, 36, 3).set([0, 1, 2]);
  binary[42] = 1;
  new Float32Array(binary.buffer, 44, 3).set([2, 3, 4]);
  const document = simpleDocument(binary.byteLength);
  document.bufferViews.push({ buffer: 0, byteOffset: 42, byteLength: 1 }, { buffer: 0, byteOffset: 44, byteLength: 12 });
  document.accessors[0].bufferView = undefined;
  document.accessors[0].sparse = {
    count: 1,
    indices: { bufferView: 2, componentType: 5121 },
    values: { bufferView: 3 }
  };
  const matrix = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 5, 6, 7, 1];
  document.nodes[0] = { name: "Matrix node", mesh: 0, matrix };
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  await core.loadGLB(makeGLB(document, binary), { sceneId: "scene.sparse" });
  const drawList = core.buildSceneDrawList("scene.sparse");
  const position = core.geometry.get(drawList.draws[0].geometryId).attributes.position.data;
  assert.deepEqual(Array.from(position.slice(3, 6)), [2, 3, 4]);
  assert.deepEqual(drawList.draws[0].worldMatrix.slice(12, 15), [5, 6, 7]);
  assert.equal(drawList.draws[0].geometry.bounds.max[0], 2);
  drawList.release();
  core.dispose();
});

test("PGEI GLB parser rejects unsupported required extensions and rolls back", async () => {
  const document = simpleDocument();
  document.extensionsRequired = ["KHR_draco_mesh_compression"];
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  await assert.rejects(core.loadGLB(makeGLB(document, simpleBinary()), { sceneId: "scene.unsupported" }), /Required glTF extension is not supported/);
  assert.equal(core.scene.stats().sceneCount, 0);
  assert.equal(core.geometry.stats().geometryCount, 0);
  core.dispose();
});

test("PGEI GLB parser rejects malformed bufferView bounds", async () => {
  const document = simpleDocument();
  document.bufferViews[0].byteLength = 4;
  const core = createPStudioGraphicsCore({ hal: mockHal() });
  await assert.rejects(core.loadGLB(makeGLB(document, simpleBinary()), { sceneId: "scene.bad-view" }), /outside its declared bounds/);
  assert.equal(core.scene.stats().sceneCount, 0);
  assert.equal(core.geometry.stats().geometryCount, 0);
  core.dispose();
});
