/**
 * Three.js-free glTF extension codec adapters.
 *
 * Meshopt uses the upstream standalone ESM decoder. Draco and Basis Universal
 * are supplied as explicit decoder callbacks so the host may run their WASM
 * decoders in a bounded worker without binding the GLB loader to any renderer.
 */
const DEFAULT_MESHOPT_MODULE_URL = 'https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/meshopt_decoder.mjs';
let meshoptDecoderPromise = null;

function byteView(value, label) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(label + ' must be an ArrayBuffer or byte view.');
}

export async function loadPStudioMeshoptDecoder(options = {}) {
  if (options.decoder) {
    const decoder = options.decoder;
    if (decoder.ready) await decoder.ready;
    if (typeof decoder.decodeGltfBuffer !== 'function') throw new TypeError('Meshopt decoder is missing decodeGltfBuffer().');
    return decoder;
  }
  const url = String(options.moduleUrl || DEFAULT_MESHOPT_MODULE_URL);
  if (!meshoptDecoderPromise || options.reload === true) {
    meshoptDecoderPromise = import(url).then(async module => {
      const decoder = module.MeshoptDecoder || module.default?.MeshoptDecoder || module.default;
      if (!decoder || typeof decoder.decodeGltfBuffer !== 'function' || !decoder.ready) {
        throw new TypeError('The standalone Meshopt module does not expose MeshoptDecoder.');
      }
      await decoder.ready;
      return decoder;
    }).catch(error => {
      meshoptDecoderPromise = null;
      throw error;
    });
  }
  return meshoptDecoderPromise;
}

export async function decodePStudioMeshoptBufferView(input = {}, options = {}) {
  const extension = input.extension || input;
  const source = byteView(input.bytes ?? input.source, 'Meshopt compressed buffer');
  const count = Number(extension.count);
  const byteStride = Number(extension.byteStride);
  const mode = String(extension.mode || '').toUpperCase();
  const filter = String(extension.filter || 'NONE').toUpperCase();
  if (!Number.isSafeInteger(count) || count < 1 ||
      !Number.isSafeInteger(byteStride) || byteStride < 1 ||
      !['ATTRIBUTES', 'TRIANGLES', 'INDICES'].includes(mode) ||
      !['NONE', 'OCTAHEDRAL', 'QUATERNION', 'EXPONENTIAL'].includes(filter)) {
    throw new TypeError('EXT_meshopt_compression metadata is invalid.');
  }
  const outputBytes = count * byteStride;
  const maxBytes = Math.max(1024, Math.min(512 * 1024 * 1024, Number(options.maxDecodedBytes) || 256 * 1024 * 1024));
  if (!Number.isSafeInteger(outputBytes) || outputBytes > maxBytes) throw new RangeError('Meshopt decoded buffer exceeds the configured byte budget.');
  const decoder = await loadPStudioMeshoptDecoder(options);
  const target = new Uint8Array(outputBytes);
  decoder.decodeGltfBuffer(target, count, byteStride, source, mode, filter === 'NONE' ? undefined : filter);
  return Object.freeze({ data: target, byteStride, count, mode, filter });
}

/**
 * Create callbacks consumed by loadPStudioGLB. Draco and Basis decoders must
 * return renderer-neutral CPU data; no Three.js object is accepted or retained.
 */
export function createPStudioGLTFCodecAdapter(options = {}) {
  const meshoptOptions = {
    decoder: options.meshoptDecoder,
    moduleUrl: options.meshoptModuleUrl,
    maxDecodedBytes: options.maxDecodedBytes
  };
  return Object.freeze({
    meshoptAvailable: true,
    dracoAvailable: typeof options.decodeDracoPrimitive === 'function',
    basisAvailable: typeof options.decodeBasisTexture === 'function',
    async decodeMeshoptBufferView(input) {
      return decodePStudioMeshoptBufferView(input, meshoptOptions);
    },
    async decodeDracoPrimitive(input) {
      if (typeof options.decodeDracoPrimitive !== 'function') {
        throw new Error('KHR_draco_mesh_compression requires a PStudio Draco WASM decoder callback.');
      }
      const decoded = await options.decodeDracoPrimitive(input);
      if (!decoded || typeof decoded !== 'object' || !decoded.attributes || !decoded.attributes.POSITION) {
        throw new TypeError('PStudio Draco decoder must return semantic attributes including POSITION.');
      }
      return decoded;
    },
    async decodeBasisTexture(input) {
      if (typeof options.decodeBasisTexture !== 'function') {
        throw new Error('KHR_texture_basisu requires a PStudio Basis Universal transcoder callback.');
      }
      const decoded = await options.decodeBasisTexture(input);
      if (!decoded || !Number.isSafeInteger(decoded.width) || !Number.isSafeInteger(decoded.height) ||
          !(decoded.data instanceof Uint8Array) || decoded.data.length !== decoded.width * decoded.height * 4) {
        throw new TypeError('PStudio Basis transcoder must return owned RGBA8 pixels.');
      }
      return decoded;
    }
  });
}

export const PSTUDIO_GLTF_CODEC_DEFAULTS = Object.freeze({
  meshoptModuleUrl: DEFAULT_MESHOPT_MODULE_URL,
  maxDecodedBytes: 256 * 1024 * 1024,
  meshopt: true,
  draco: 'injectable-wasm',
  basisu: 'injectable-wasm'
});
