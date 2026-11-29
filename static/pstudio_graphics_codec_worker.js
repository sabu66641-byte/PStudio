/* PStudio-owned classic Worker for renderer-neutral glTF codec decoding. */
'use strict';
let dracoModulePromise = null;
let basisModulePromise = null;
const jobs = new Map();

function decoderBase(value) {
  const url = String(value || 'https://www.gstatic.com/draco/versioned/decoders/1.5.9/');
  return url.endsWith('/') ? url : url + '/';
}
async function getDracoModule(baseUrl) {
  if (!dracoModulePromise) {
    dracoModulePromise = (async () => {
      const base = decoderBase(baseUrl);
      if (typeof self.DracoDecoderModule !== 'function') {
        importScripts(base + 'draco_wasm_wrapper.js');
      }
      if (typeof self.DracoDecoderModule !== 'function') {
        throw new Error('The standalone Draco WASM wrapper did not expose DracoDecoderModule.');
      }
      return self.DracoDecoderModule({ locateFile: path => base + path });
    })().catch(error => {
      dracoModulePromise = null;
      throw error;
    });
  }
  return dracoModulePromise;
}
async function getBasisModule(baseUrl) {
  if (!basisModulePromise) {
    basisModulePromise = (async () => {
      const base = decoderBase(baseUrl || 'https://cdn.jsdelivr.net/gh/BinomialLLC/basis_universal@073eb6a0a34a23d77e75e54f41dcd9653a52da83/webgl/transcoder/build/');
      if (typeof self.BASIS !== 'function') importScripts(base + 'basis_transcoder.js');
      if (typeof self.BASIS !== 'function') throw new Error('The Basis Universal transcoder did not expose BASIS().');
      const module = await self.BASIS({ locateFile: path => base + path });
      if (!module || typeof module.KTX2File !== 'function') throw new TypeError('The Basis Universal module is missing KTX2File.');
      if (typeof module.initializeBasis === 'function') await module.initializeBasis();
      return module;
    })().catch(error => {
      basisModulePromise = null;
      throw error;
    });
  }
  return basisModulePromise;
}
async function decodeBasis(payload) {
  const module = await getBasisModule(payload.decoderBaseUrl);
  const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
  if (!bytes.byteLength) throw new RangeError('Basis KTX2 input buffer is empty.');
  const file = new module.KTX2File(bytes);
  try {
    if (!file.isValid()) throw new TypeError('Basis Universal rejected the KTX2 texture container.');
    const width = Number(file.getWidth()), height = Number(file.getHeight());
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Basis KTX2 base level dimensions are invalid.');
    }
    if (Number(file.getFaces()) !== 1 || Number(file.getLayers()) > 1) {
      throw new TypeError('PStudio GLTF Basis transcoding currently accepts a single 2D image per texture.');
    }
    if (!file.startTranscoding()) throw new Error('Basis KTX2 startTranscoding() failed.');
    const format = 13; // transcoder_texture_format::cTFRGBA32
    const decodedBytes = Number(file.getImageTranscodedSizeInBytes(0, 0, 0, format));
    if (!Number.isSafeInteger(decodedBytes) || decodedBytes !== width * height * 4) {
      throw new RangeError('Basis Universal returned an unexpected RGBA32 output size.');
    }
    const data = new Uint8Array(decodedBytes);
    const success = file.transcodeImageWithFlags(data, 0, 0, 0, format, 0, -1, -1);
    if (!success) throw new Error('Basis Universal KTX2 RGBA32 transcode failed.');
    return { width, height, data };
  } finally {
    try { file.close?.(); } catch (_) {}
    try { file.delete?.(); } catch (_) {}
  }
}

function semanticComponentType(semantic) {
  return String(semantic).startsWith('JOINTS_') ? 5123 : 5126;
}
async function decodeDraco(payload) {
  const module = await getDracoModule(payload.decoderBaseUrl);
  const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
  if (!bytes.byteLength) throw new RangeError('Draco input buffer is empty.');
  const decoder = new module.Decoder();
  const decoderBuffer = new module.DecoderBuffer();
  const mesh = new module.Mesh();
  let status = null;
  try {
    decoderBuffer.Init(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes.byteLength);
    const geometryType = decoder.GetEncodedGeometryType(decoderBuffer);
    if (geometryType !== module.TRIANGULAR_MESH) throw new TypeError('KHR_draco_mesh_compression must decode a triangular mesh.');
    status = decoder.DecodeBufferToMesh(decoderBuffer, mesh);
    if (!status || !status.ok() || mesh.num_points() < 1) {
      throw new Error('Draco mesh decoding failed: ' + (status?.error_msg?.() || 'invalid mesh payload'));
    }
    const pointCount = mesh.num_points();
    const attributes = {};
    for (const [semantic, uniqueIdValue] of Object.entries(payload.attributes || {})) {
      const uniqueId = Number(uniqueIdValue);
      if (!Number.isSafeInteger(uniqueId) || uniqueId < 0) throw new TypeError('Draco attribute unique id is invalid: ' + semantic);
      const attribute = decoder.GetAttributeByUniqueId(mesh, uniqueId);
      if (!attribute) throw new Error('Draco compressed primitive is missing the declared attribute: ' + semantic);
      const components = attribute.num_components();
      if (!Number.isSafeInteger(components) || components < 1 || components > 4) throw new RangeError('Draco attribute component count is invalid: ' + semantic);
      const data = new Float32Array(pointCount * components);
      decoder.GetAttributeFloatForAllPoints(mesh, attribute, data);
      attributes[semantic] = {
        data, components, componentType: semanticComponentType(semantic)
      };
    }
    const faceCount = mesh.num_faces();
    const indices = new Uint32Array(faceCount * 3);
    if (indices.length) decoder.GetTrianglesUInt32Array(mesh, indices.byteLength, indices);
    return { attributes, indices, pointCount, faceCount };
  } finally {
    try { status?.__destroy__?.(); } catch (_) {}
    try { mesh.__destroy__?.(); } catch (_) {}
    try { decoderBuffer.__destroy__?.(); } catch (_) {}
    try { decoder.__destroy__?.(); } catch (_) {}
  }
}
function send(id, payload, transfer = []) {
  self.postMessage({ id, ...payload }, transfer);
}
self.onmessage = async event => {
  const message = event.data || {};
  const id = message.id;
  try {
    if (message.type === 'DECODE_BASIS') {
      const result = await decodeBasis(message.payload || {});
      send(id, { ok: true, result }, [result.data.buffer]);
      return;
    }
    if (message.type === 'DECODE_DRACO') {
      const result = await decodeDraco(message.payload || {});
      const transfer = [];
      for (const attribute of Object.values(result.attributes)) transfer.push(attribute.data.buffer);
      if (result.indices) transfer.push(result.indices.buffer);
      send(id, { ok: true, result }, transfer);
      return;
    }
    if (message.type === 'DISPOSE') {
      dracoModulePromise = null;
      send(id, { ok: true, result: true });
      self.close();
      return;
    }
    throw new TypeError('Unknown PStudio codec worker message type: ' + String(message.type));
  } catch (error) {
    send(id, { ok: false, error: String(error?.message || error) });
  }
};
