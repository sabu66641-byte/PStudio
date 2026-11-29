'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('PStudio Meshopt decoder validates metadata and owns decompressed bytes', async () => {
  const { decodePStudioMeshoptBufferView } = await import('../static/pstudio_graphics_gltf_codecs.mjs');
  const decoder = {
    ready: Promise.resolve(),
    decodeGltfBuffer(target, count, stride, source, mode, filter) {
      assert.equal(count, 3);
      assert.equal(stride, 4);
      assert.equal(mode, 'ATTRIBUTES');
      assert.equal(filter, undefined);
      target.set(source);
    }
  };
  const result = await decodePStudioMeshoptBufferView({
    bytes: new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12]),
    extension: { count: 3, byteStride: 4, mode: 'ATTRIBUTES', filter: 'NONE' }
  }, { decoder });
  assert.deepEqual(Array.from(result.data), [1,2,3,4,5,6,7,8,9,10,11,12]);
  assert.equal(result.count, 3);
  assert.equal(result.byteStride, 4);
});

test('PStudio GLTF codec adapter exposes only installed decoder capabilities and validates CPU outputs', async () => {
  const { createPStudioGLTFCodecAdapter } = await import('../static/pstudio_graphics_gltf_codecs.mjs');
  const adapter = createPStudioGLTFCodecAdapter({
    meshoptDecoder: { ready: Promise.resolve(), decodeGltfBuffer(target) { target.fill(3); } },
    decodeDracoPrimitive: async () => ({
      attributes: { POSITION: { data: new Float32Array([0,0,0]), components: 3, componentType: 5126 } },
      indices: new Uint16Array([0,0,0])
    }),
    decodeBasisTexture: async () => ({ width: 1, height: 1, data: new Uint8Array([1,2,3,255]) })
  });
  assert.equal(adapter.meshoptAvailable, true);
  assert.equal(adapter.dracoAvailable, true);
  assert.equal(adapter.basisAvailable, true);
  const draco = await adapter.decodeDracoPrimitive({ bytes: new Uint8Array([1]) });
  assert.equal(draco.attributes.POSITION.components, 3);
  const basis = await adapter.decodeBasisTexture({ bytes: new Uint8Array([1]) });
  assert.deepEqual(Array.from(basis.data), [1,2,3,255]);
});

test('PStudio Draco and Basis codecs fail closed when no native WASM decoder is installed', async () => {
  const { createPStudioGLTFCodecAdapter } = await import('../static/pstudio_graphics_gltf_codecs.mjs');
  const adapter = createPStudioGLTFCodecAdapter();
  assert.equal(adapter.meshoptAvailable, true);
  assert.equal(adapter.dracoAvailable, false);
  assert.equal(adapter.basisAvailable, false);
  await assert.rejects(adapter.decodeDracoPrimitive({ bytes: new Uint8Array([1]) }), /requires a Web Worker/);
  await assert.rejects(adapter.decodeBasisTexture({ bytes: new Uint8Array([1]) }), /requires a Web Worker/);
});


test('PStudio codec adapter routes Draco and Basis decoding through its isolated WASM worker', async () => {
  const { createPStudioGLTFCodecAdapter } = await import('../static/pstudio_graphics_gltf_codecs.mjs');
  const messages = [];
  class FakeWorker {
    constructor(url) { this.url = url; this.terminated = false; FakeWorker.instance = this; }
    postMessage(message) {
      messages.push(message);
      const result = message.type === 'DECODE_BASIS'
        ? { width: 1, height: 1, data: new Uint8Array([11,22,33,255]) }
        : {
            attributes: { POSITION: { data: new Float32Array([0,0,0]), components: 3, componentType: 5126 } },
            indices: new Uint32Array([0,0,0])
          };
      queueMicrotask(() => this.onmessage?.({ data: { id: message.id, ok: true, result } }));
    }
    terminate() { this.terminated = true; }
  }
  const adapter = createPStudioGLTFCodecAdapter({ WorkerConstructor: FakeWorker });
  assert.equal(adapter.dracoAvailable, true);
  assert.equal(adapter.basisAvailable, true);
  const draco = await adapter.decodeDracoPrimitive({
    bytes: new Uint8Array([1,2,3]), attributes: { POSITION: 0 }
  });
  assert.equal(draco.attributes.POSITION.components, 3);
  const basis = await adapter.decodeBasisTexture({
    bytes: new Uint8Array([4,5,6]), mimeType: 'image/ktx2', textureIndex: 2, slot: 'baseColor'
  });
  assert.deepEqual(Array.from(basis.data), [11,22,33,255]);
  assert.deepEqual(messages.map(message => message.type), ['DECODE_DRACO','DECODE_BASIS']);
  assert.ok(FakeWorker.instance.url.endsWith('pstudio_graphics_codec_worker.js'));
  adapter.dispose();
  assert.equal(FakeWorker.instance.terminated, true);
});

test('PStudio Meshopt decoder rejects oversize and malformed compressed view metadata', async () => {
  const { decodePStudioMeshoptBufferView } = await import('../static/pstudio_graphics_gltf_codecs.mjs');
  const decoder = { decodeGltfBuffer() {} };
  await assert.rejects(decodePStudioMeshoptBufferView({
    bytes: new Uint8Array([1]), extension: { count: 0, byteStride: 4, mode: 'ATTRIBUTES' }
  }, { decoder }), /metadata is invalid/);
  await assert.rejects(decodePStudioMeshoptBufferView({
    bytes: new Uint8Array([1]), extension: { count: 1000, byteStride: 1024, mode: 'ATTRIBUTES' }
  }, { decoder, maxDecodedBytes: 1024 }), /byte budget/);
});
