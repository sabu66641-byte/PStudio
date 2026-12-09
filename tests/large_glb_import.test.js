const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8');
const start = html.indexOf('const PSTUDIO_MAX_GLB_BYTES=');
const end = html.indexOf('async function importGLTFFile', start);
assert.ok(start >= 0 && end > start, 'GLB import validator source must exist');
const validatorSource = html.slice(start, end);

function createGLB(jsonObject, binary = new Uint8Array([1, 2, 3, 4])) {
  const jsonText = JSON.stringify(jsonObject);
  const jsonPadding = (4 - (new TextEncoder().encode(jsonText).length % 4)) % 4;
  const jsonBytes = new TextEncoder().encode(jsonText + ' '.repeat(jsonPadding));
  const binPadding = (4 - (binary.length % 4)) % 4;
  const binBytes = new Uint8Array(binary.length + binPadding);
  binBytes.set(binary);
  const total = 12 + 8 + jsonBytes.length + 8 + binBytes.length;
  const output = new Uint8Array(total);
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  output.set(jsonBytes, 20);
  const binHeader = 20 + jsonBytes.length;
  view.setUint32(binHeader, binBytes.length, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  output.set(binBytes, binHeader + 8);
  return new Blob([output], { type: 'model/gltf-binary' });
}

function makeValidator() {
  const window = { dispatchEvent() {} };
  const getValidator = new Function('window', 'TextDecoder', 'CustomEvent',
    validatorSource + '; return { validateGLBFile, PSTUDIO_MAX_GLB_BYTES };');
  return getValidator(window, TextDecoder, undefined);
}

test('staged GLB validator accepts a valid file and reports useful resource estimates', async () => {
  const { validateGLBFile } = makeValidator();
  const blob = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0
  });
  const info = await validateGLBFile(blob);
  assert.equal(info.sourceBytes, blob.size);
  assert.equal(info.geometryBytes, 4);
  assert.equal(info.nodeCount, 1);
  assert.equal(info.meshCount, 1);
  assert.equal(info.triangleCount, 1);
  assert.ok(info.estimatedRuntimeBytes > blob.size);
  assert.ok(info.estimatedCpuBytes > blob.size);
});

test('staged GLB validation reads only the header and JSON, not the full BIN payload', async () => {
  const { validateGLBFile } = makeValidator();
  const blob = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 * 1024 * 1024 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 * 1024 * 1024 }],
    accessors: [], meshes: [], nodes: [], scenes: [{ nodes: [] }], scene: 0
  }, new Uint8Array(4 * 1024 * 1024));
  const reads = [];
  const file = {
    name: 'large.glb',
    size: blob.size,
    slice(a, b) {
      reads.push([a, b]);
      const part = blob.slice(a, b);
      return { arrayBuffer: () => part.arrayBuffer() };
    }
  };
  await validateGLBFile(file);
  const binDataStart = reads.find(([a, b]) => b - a === 8 && a > 12)[1] + 8;
  assert.equal(reads.some(([a, b]) => a >= binDataStart && b > binDataStart), false);
});

test('staged validator rejects incorrect GLB headers and mismatched declared lengths', async () => {
  const { validateGLBFile } = makeValidator();
  const good = createGLB({ asset: { version: '2.0' }, buffers: [{ byteLength: 4 }], bufferViews: [{ byteOffset: 0, byteLength: 4 }] });
  const bytes = new Uint8Array(await good.arrayBuffer());
  bytes[0] = 0;
  await assert.rejects(validateGLBFile(new Blob([bytes])), /マジック番号/);
  const wrongLength = new Uint8Array(await good.arrayBuffer());
  new DataView(wrongLength.buffer).setUint32(8, wrongLength.length - 4, true);
  await assert.rejects(validateGLBFile(new Blob([wrongLength])), /一致しません/);
});

test('GLB maximum is exactly one GiB and oversize files are rejected before reading', async () => {
  const { validateGLBFile, PSTUDIO_MAX_GLB_BYTES } = makeValidator();
  assert.equal(PSTUDIO_MAX_GLB_BYTES, 1024 * 1024 * 1024);
  const fake = { size: PSTUDIO_MAX_GLB_BYTES + 1, slice() { throw new Error('should not read'); } };
  await assert.rejects(validateGLBFile(fake), /1GB/);
});

test('GLB validator rejects external resources and out-of-range buffer views', async () => {
  const { validateGLBFile } = makeValidator();
  const external = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4, uri: 'scene.bin' }],
    bufferViews: [{ byteOffset: 0, byteLength: 4 }]
  });
  await assert.rejects(validateGLBFile(external), /外部バッファ/);
  const outOfRange = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ byteOffset: 2, byteLength: 4 }]
  });
  await assert.rejects(validateGLBFile(outOfRange), /範囲外/);
});


test('external .gltf bundling remains capped separately to avoid giant base64 copies',()=>{
  assert.ok(html.includes('const PSTUDIO_MAX_GLTF_BYTES=30*1024*1024'));
  assert.ok(html.includes("if(file.size>PSTUDIO_MAX_GLTF_BYTES)"));
  assert.ok(html.includes('大容量モデルは.glbで読み込んでください。'));
});


test('large GLB metadata inspection is implemented in a dedicated worker and retains a fallback validator',()=>{
  const worker = fs.readFileSync(path.join(root,'static/pstudio_model_worker.js'),'utf8');
  assert.doesNotThrow(()=>new Function(worker));
  for(const token of ["self.onmessage","message.op !== 'inspect-glb'","JSON.parse(jsonText)","bufferView","estimatedGpuBytes"])assert.ok(worker.includes(token),token);
  for(const token of ["new window.Worker('/static/pstudio_model_worker.js')","worker.postMessage({id,op:'inspect-glb',file})","validateGLBFileMainThread(file,options)","worker-inspection"])assert.ok(html.includes(token),token);
});


function makeModelMetadataValidator(imageDimensions = async () => null) {
  const source = fs.readFileSync(path.join(root, 'static', 'pstudio_model_worker.js'), 'utf8');
  const start = source.indexOf('async function inspectGLB(file) {');
  const end = source.indexOf(String.fromCharCode(10) + '}' + String.fromCharCode(10) + String.fromCharCode(10) + 'self.onmessage', start);
  assert.ok(start >= 0 && end > start, 'GLB metadata inspection worker must exist');
  const validatorSource = source.slice(start, end + 2);
  return new Function(
    'MAX_GLB_BYTES', 'GLB_JSON_LIMIT', 'fail', 'imageDimensions',
    validatorSource + '; return inspectGLB;'
  )(1024 * 1024 * 1024, 32 * 1024 * 1024, message => { throw new Error(message); }, imageDimensions);
}

test('GLB metadata worker rejects invalid buffer indices and non-safe bufferView offsets', async () => {
  const inspect = makeModelMetadataValidator();
  const invalidBuffer = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 1, byteOffset: 0, byteLength: 4 }]
  });
  await assert.rejects(inspect(invalidBuffer), /bufferView 0/);

  const fractionalOffset = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 0, byteOffset: 0.5, byteLength: 4 }]
  });
  await assert.rejects(inspect(fractionalOffset), /bufferView 0/);
});

test('GLB metadata worker rejects textures above the decoded dimension ceiling before import', async () => {
  const inspect = makeModelMetadataValidator(async () => ({ width: 16385, height: 1 }));
  const oversizedTexture = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
    images: [{ bufferView: 0, mimeType: 'image/png' }]
  });
  await assert.rejects(inspect(oversizedTexture), /上限16384px/);
});

function makeWorkerGLBValidator() {
  const source = fs.readFileSync(path.join(root, 'static', 'pstudio_gltf_worker.js'), 'utf8');
  const start = source.indexOf('function validateGLBContainer(buffer) {');
  const end = source.indexOf(String.fromCharCode(10) + '}' + String.fromCharCode(10) + String.fromCharCode(10) + 'async function parseGLB', start);
  assert.ok(start >= 0 && end > start, 'GLB worker container validator must exist');
  const validatorSource = source.slice(start, end + 2);
  return new Function(
    'MAX_GLB_BYTES',
    'MAX_GLB_JSON_BYTES',
    validatorSource + '; return validateGLBContainer;'
  )(1024 * 1024 * 1024, 32 * 1024 * 1024);
}

test('GLTF worker validates the complete GLB container before invoking Three.js', async () => {
  const validate = makeWorkerGLBValidator();
  const valid = createGLB({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
    accessors: [], meshes: [], nodes: [], scenes: [{ nodes: [] }], scene: 0
  });
  const info = validate(await valid.arrayBuffer());
  assert.equal(info.chunkCount, 2);
});

test('GLTF worker rejects mismatched file length, wrong chunk type and truncated chunk ranges', () => {
  const validate = makeWorkerGLBValidator();
  const good = createGLB({ asset: { version: '2.0' }, buffers: [{ byteLength: 4 }] });
  const bytesPromise = good.arrayBuffer();
  return bytesPromise.then(async buffer => {
    const wrongTotal = buffer.slice(0);
    new DataView(wrongTotal).setUint32(8, wrongTotal.byteLength - 4, true);
    assert.throws(() => validate(wrongTotal), /total length/);

    const wrongType = buffer.slice(0);
    new DataView(wrongType).setUint32(16, 0x004e4942, true);
    assert.throws(() => validate(wrongType), /first chunk must be JSON/);

    const truncated = buffer.slice(0);
    new DataView(truncated).setUint32(12, 0xfffffffc, true);
    assert.throws(() => validate(truncated), /chunk length|boundary/);
  });
});

test('GLTF worker rejects duplicate JSON chunks and bufferView ranges outside the declared BIN', async () => {
  const validate = makeWorkerGLBValidator();
  const duplicate = new Uint8Array(await createGLB({ asset: { version: '2.0' }, buffers: [{ byteLength: 4 }] }).arrayBuffer());
  const duplicateView = new DataView(duplicate.buffer);
  const secondChunk = 20 + duplicateView.getUint32(12, true);
  duplicateView.setUint32(secondChunk + 4, 0x4e4f534a, true);
  assert.throws(() => validate(duplicate.buffer), /exactly one leading JSON/);

  const invalidView = createGLB({
    asset: { version: '2.0' }, buffers: [{ byteLength: 4 }],
    bufferViews: [{ buffer: 0, byteOffset: 2, byteLength: 4 }]
  });
  const invalidBuffer = await invalidView.arrayBuffer();
  assert.throws(() => validate(invalidBuffer), /bufferView 0/);
});

test('GLTF scene worker source parses as a standalone module body',()=>{
  const worker=fs.readFileSync(path.join(root,'static/pstudio_gltf_worker.js'),'utf8');
  const body=worker.replace(/^import .*;\s*$/gm,'');
  assert.doesNotThrow(()=>new Function(body));
  for(const token of ['async function parseGLB(message)','loader.parseAsync(buffer, \'\')','setMeshoptDecoder','setDRACOLoader','setKTX2Loader','message.textureSupport','serializeGLTF(gltf'])assert.ok(worker.includes(token),token);
});
