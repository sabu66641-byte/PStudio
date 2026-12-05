import { createPStudioGraphicsSceneAsset } from "./pstudio_graphics_scene_asset.mjs";
import { createPStudioAnimationClip, createPStudioSkinDescriptor } from "./pstudio_graphics_animation_core.mjs";
import { createPStudioGLTFCodecAdapter } from "./pstudio_graphics_gltf_codecs.mjs";

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const COMPONENTS = Object.freeze({ SCALAR:1, VEC2:2, VEC3:3, VEC4:4, MAT2:4, MAT3:9, MAT4:16 });
const COMPONENT_BYTES = Object.freeze({ 5120:1, 5121:1, 5122:2, 5123:2, 5125:4, 5126:4 });
const COMPONENT_READ = Object.freeze({
  5120: (view, offset) => view.getInt8(offset),
  5121: (view, offset) => view.getUint8(offset),
  5122: (view, offset) => view.getInt16(offset, true),
  5123: (view, offset) => view.getUint16(offset, true),
  5125: (view, offset) => view.getUint32(offset, true),
  5126: (view, offset) => view.getFloat32(offset, true)
});
const finite = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError(label + " must be finite.");
  return number;
};
function bytesOf(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError("glTF binary resources must be an ArrayBuffer or typed-array view.");
}
function parseGlb(input) {
  const bytes = bytesOf(input);
  if (bytes.byteLength < 20) throw new RangeError("GLB header is truncated.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new TypeError("GLB magic is invalid.");
  const version = view.getUint32(4, true), declaredLength = view.getUint32(8, true);
  if (version !== 2) throw new TypeError("Only binary glTF 2.0 containers are supported.");
  if (declaredLength !== bytes.byteLength) throw new RangeError("GLB declared length does not match the supplied bytes.");
  let offset = 12, document = null, binary = null;
  while (offset < declaredLength) {
    if (offset + 8 > declaredLength) throw new RangeError("GLB chunk header is truncated.");
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    offset += 8;
    if (length % 4 || offset + length > declaredLength) throw new RangeError("GLB chunk length or alignment is invalid.");
    const chunk = bytes.subarray(offset, offset + length);
    if (type === JSON_CHUNK && document === null) {
      const text = new TextDecoder("utf-8", { fatal:true }).decode(chunk).replace(/[\u0000\u0020]+$/g, "");
      document = JSON.parse(text);
    } else if (type === BIN_CHUNK && binary === null) binary = chunk;
    offset += length;
  }
  if (!document || typeof document !== "object") throw new TypeError("GLB JSON document is missing.");
  return { document, binary, byteLength: bytes.byteLength };
}
function parseGlbInput(input) {
  if (typeof input === 'string') {
    const document = JSON.parse(input);
    return { document, binary: null, byteLength: new TextEncoder().encode(input).byteLength };
  }
  if (input && typeof input === 'object' && !(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input) && input.asset) {
    return { document: input, binary: null, byteLength: 0 };
  }
  return parseGlb(input);
}
function normalizeComponent(value, componentType, signed) {
  if (!signed && componentType === 5121) return value / 255;
  if (!signed && componentType === 5123) return value / 65535;
  if (!signed && componentType === 5125) return value / 4294967295;
  if (signed && componentType === 5120) return Math.max(-1, value / 127);
  if (signed && componentType === 5122) return Math.max(-1, value / 32767);
  return value;
}
function matrixTRS(node) {
  if (node.matrix) {
    if (node.matrix.length !== 16 || !node.matrix.every(Number.isFinite)) throw new TypeError("glTF node matrix must contain 16 finite values.");
    return Array.from(node.matrix);
  }
  const t = node.translation || [0,0,0], q = node.rotation || [0,0,0,1], s = node.scale || [1,1,1];
  if (t.length !== 3 || q.length !== 4 || s.length !== 3 || ![...t,...q,...s].every(Number.isFinite)) throw new TypeError("glTF node TRS transform is invalid.");
  const [x,y,z,w] = q, [sx,sy,sz] = s;
  return [
    (1-2*(y*y+z*z))*sx, 2*(x*y+z*w)*sx, 2*(x*z-y*w)*sx, 0,
    2*(x*y-z*w)*sy, (1-2*(x*x+z*z))*sy, 2*(y*z+x*w)*sy, 0,
    2*(x*z+y*w)*sz, 2*(y*z-x*w)*sz, (1-2*(x*x+y*y))*sz, 0,
    t[0],t[1],t[2],1
  ];
}
function multiply4(a,b) {
  const out=new Array(16).fill(0);
  for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)out[c*4+r]+=a[k*4+r]*b[c*4+k];
  return out;
}
function makeReader(document, binary, decodedBufferViews = new Map(), resolvedBuffers = []) {
  const buffers = (document.buffers || []).map((buffer, index) => {
    const source = resolvedBuffers[index] || (!buffer.uri && index === 0 ? binary : null);
    if (!source) throw new Error("glTF buffer " + index + " has no available binary resource.");
    const data = bytesOf(source);
    const declaredLength = Number(buffer.byteLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) throw new RangeError("glTF buffer byteLength is invalid: " + index);
    if (declaredLength > data.byteLength) throw new RangeError("glTF buffer byteLength exceeds its resolved resource: " + index);
    return data.subarray(0, declaredLength);
  });
  function view(accessorIndex) {
    const accessor = document.accessors?.[accessorIndex];
    if (!accessor) throw new RangeError("glTF accessor does not exist: " + accessorIndex);
    const components = COMPONENTS[accessor.type], bytesPerComponent = COMPONENT_BYTES[accessor.componentType], read = COMPONENT_READ[accessor.componentType];
    if (!components || !bytesPerComponent || !read) throw new TypeError("glTF accessor component or type is unsupported.");
    const count = Number(accessor.count);
    if (!Number.isSafeInteger(count) || count < 1) throw new RangeError("glTF accessor count must be positive.");
    const output = new Array(count * components).fill(0);
    if (accessor.bufferView != null) {
      const bufferView = document.bufferViews?.[accessor.bufferView];
      if (!bufferView) throw new RangeError("glTF accessor references a missing bufferView.");
      const decodedView = decodedBufferViews.get(accessor.bufferView);
      if (bufferView.extensions?.EXT_meshopt_compression && !decodedView) throw new Error('EXT_meshopt_compression bufferView ' + accessor.bufferView + ' was not decoded by the PStudio Meshopt codec.');
      const data = decodedView?.data || buffers[bufferView.buffer || 0];
      if (!data) throw new RangeError("glTF accessor references an unavailable buffer.");
      const bufferOffset = (decodedView ? 0 : Number(bufferView.byteOffset || 0)) + Number(accessor.byteOffset || 0);
      const packedSize = components * bytesPerComponent;
      const stride = Number(decodedView?.byteStride || bufferView.byteStride || packedSize);
      if (stride < packedSize || stride % bytesPerComponent || bufferOffset < 0 || !Number.isSafeInteger(stride)) throw new RangeError("glTF accessor byteStride is invalid.");
      const end = count ? bufferOffset + (count - 1) * stride + packedSize : bufferOffset;
      if (end > data.byteLength) throw new RangeError("glTF accessor exceeds its bufferView.");
      const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let item=0;item<count;item++) for(let component=0;component<components;component++) {
        let value=read(dataView,bufferOffset+item*stride+component*bytesPerComponent);
        if (accessor.normalized && accessor.componentType !== 5126) value=normalizeComponent(value,accessor.componentType,accessor.componentType===5120||accessor.componentType===5122);
        output[item*components+component]=finite(value,"glTF accessor component");
      }
    } else if (accessor.sparse) {
      // Sparse accessors start with zero-filled values and patch the indexed elements.
    } else throw new TypeError("glTF accessor without a bufferView must be sparse.");
    if (accessor.sparse) {
      const sparse=accessor.sparse, countSparse=Number(sparse.count);
      const indexType=Number(sparse.indices?.componentType), indexRead=COMPONENT_READ[indexType], indexBytes=COMPONENT_BYTES[indexType];
      if (!Number.isSafeInteger(countSparse)||countSparse<1||![5121,5123,5125].includes(indexType)||!indexRead)throw new TypeError("glTF sparse accessor indices are invalid.");
      if (countSparse > count) throw new RangeError("glTF sparse accessor count exceeds its base accessor count.");
      const indexView=document.bufferViews?.[sparse.indices.bufferView], valueView=document.bufferViews?.[sparse.values.bufferView];
      if(!indexView||!valueView)throw new RangeError("glTF sparse accessor bufferView is missing.");
      const indexDecoded=decodedBufferViews.get(sparse.indices.bufferView),valueDecoded=decodedBufferViews.get(sparse.values.bufferView);
      if(indexView.extensions?.EXT_meshopt_compression&&!indexDecoded)throw new Error("glTF sparse index bufferView was not decoded by the PStudio Meshopt codec.");
      if(valueView.extensions?.EXT_meshopt_compression&&!valueDecoded)throw new Error("glTF sparse value bufferView was not decoded by the PStudio Meshopt codec.");
      const indexBuffer=indexDecoded?.data||buffers[indexView.buffer||0],valueBuffer=valueDecoded?.data||buffers[valueView.buffer||0];
      if(!indexBuffer||!valueBuffer)throw new RangeError("glTF sparse accessor bufferView references an unavailable buffer.");
      const indexOffset=(indexDecoded?0:Number(indexView.byteOffset||0))+Number(sparse.indices.byteOffset||0);
      const valueOffset=(valueDecoded?0:Number(valueView.byteOffset||0))+Number(sparse.values.byteOffset||0);
      const indexEnd=indexOffset+countSparse*indexBytes;
      const valueEnd=valueOffset+countSparse*components*bytesPerComponent;
      if(!Number.isSafeInteger(indexOffset)||!Number.isSafeInteger(valueOffset)||indexOffset<0||valueOffset<0||
         indexEnd>indexBuffer.byteLength||valueEnd>valueBuffer.byteLength) {
        throw new RangeError("glTF sparse accessor data exceeds its decoded bufferView.");
      }
      const indexDV=new DataView(indexBuffer.buffer,indexBuffer.byteOffset,indexBuffer.byteLength);
      const valueDV=new DataView(valueBuffer.buffer,valueBuffer.byteOffset,valueBuffer.byteLength);
      let previousTarget=-1;
      for(let i=0;i<countSparse;i++){
        const target=indexRead(indexDV,indexOffset+i*indexBytes);
        if(target>=count||target<=previousTarget)throw new RangeError("glTF sparse accessor indices must be in range and strictly increasing.");
        previousTarget=target;
        for(let c=0;c<components;c++){
          let value=read(valueDV,valueOffset+(i*components+c)*bytesPerComponent);
          if(accessor.normalized&&accessor.componentType!==5126)value=normalizeComponent(value,accessor.componentType,accessor.componentType===5120||accessor.componentType===5122);
          output[target*components+c]=finite(value,"glTF sparse accessor value");
        }
      }
    }
    return { data: output, count, components, componentType: accessor.componentType };
  }
  return { accessor: view, buffers };
}
function normalizedDecodedAttribute(value, expectedComponents, label) {
  if (value == null) return null;
  const data = value.data ?? value;
  const components = Number(value.components ?? expectedComponents);
  if ((!Array.isArray(data) && !ArrayBuffer.isView(data)) || data instanceof DataView ||
      components !== expectedComponents || data.length === 0 || data.length % components) {
    throw new TypeError('PStudio Draco decoder returned an invalid ' + label + ' attribute.');
  }
  const values = Array.from(data, Number);
  if (!values.every(Number.isFinite)) throw new TypeError('PStudio Draco ' + label + ' contains non-finite values.');
  let componentType = Number(value.componentType);
  if (!Number.isSafeInteger(componentType)) {
    componentType = data instanceof Uint8Array ? 5121
      : data instanceof Uint16Array ? 5123
      : data instanceof Uint32Array ? 5125 : 5126;
  }
  return { data: values, count: values.length / components, components, componentType };
}

function bytesFromDataUri(uri) {
  const match = /^data:([^;,]+)?;base64,(.*)$/s.exec(String(uri||""));
  if (!match) throw new TypeError("Only base64 embedded glTF image data URIs are supported.");
  const binary = atob(match[2]);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function resolveUriBytes(uri, options, context) {
  if (typeof options.resolveUri !== 'function') {
    throw new Error('External glTF ' + context.kind + ' URI requires options.resolveUri(uri, context): ' + uri);
  }
  const resolved = await options.resolveUri(String(uri), Object.freeze({ ...context, uri: String(uri) }));
  return bytesOf(resolved);
}
async function resolveGlTFBuffers(document, binary, options) {
  return Promise.all((document.buffers || []).map(async (buffer, index) => {
    let bytes;
    if (typeof buffer.uri === 'string') {
      bytes = /^data:/i.test(buffer.uri)
        ? bytesFromDataUri(buffer.uri)
        : await resolveUriBytes(buffer.uri, options, { kind: 'buffer', index });
    } else if (index === 0 && binary) {
      bytes = bytesOf(binary);
    } else {
      throw new Error('glTF buffer ' + index + ' has no URI or matching GLB BIN chunk.');
    }
    const declaredLength = Number(buffer.byteLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > bytes.byteLength) {
      throw new RangeError('glTF buffer byteLength exceeds its resolved resource: ' + index);
    }
    return bytes.subarray(0, declaredLength);
  }));
}
async function extractImage(document, index, buffers, options) {
  const image = document.images?.[index];
  if (!image) throw new RangeError("glTF texture references missing image: " + index);
  if (image.uri) {
    const dataUri = /^data:/i.test(image.uri);
    const bytes = dataUri ? bytesFromDataUri(image.uri) : await resolveUriBytes(image.uri, options, { kind: 'image', index });
    const dataMime = dataUri ? image.uri.slice(5, image.uri.indexOf(';')) : null;
    return { bytes, mimeType: image.mimeType || dataMime || "application/octet-stream" };
  }
  const bufferView = document.bufferViews?.[image.bufferView];
  const buffer = buffers[bufferView?.buffer || 0];
  if (!bufferView || !buffer) throw new RangeError("glTF image bufferView is unavailable.");
  const start = Number(bufferView.byteOffset || 0), end = start + Number(bufferView.byteLength);
  if (!Number.isSafeInteger(end) || start < 0 || end > buffer.byteLength) throw new RangeError("glTF embedded image range is invalid.");
  return { bytes: buffer.slice(start,end), mimeType: image.mimeType || "application/octet-stream" };
}
function samplerOptions(document, texture) {
  const sampler = document.samplers?.[texture.sampler] || {};
  const wrap = value => value === 33071 ? "clamp-to-edge" : value === 33648 ? "mirror-repeat" : "repeat";
  const filter = value => value === 9728 || value === 9984 || value === 9986 ? "nearest" : "linear";
  const mipmapped = [9984, 9985, 9986, 9987].includes(sampler.minFilter);
  const mipmapFilter = [9984, 9985].includes(sampler.minFilter) ? "nearest" : "linear";
  return {
    addressModeU: wrap(sampler.wrapS), addressModeV: wrap(sampler.wrapT),
    magFilter: filter(sampler.magFilter), minFilter: filter(sampler.minFilter),
    useMipmaps: mipmapped, generateMipmaps: mipmapped, mipmapFilter
  };
}

/** Parse a glTF 2.0 GLB or JSON glTF document into a PStudio-owned scene asset. External URI resources require options.resolveUri(uri, context). */
export async function loadPStudioGLB(input, options = {}) {
  const { document, binary, byteLength } = parseGlbInput(input);
  if (String(document.asset?.version || "") !== "2.0") throw new TypeError("glTF asset version 2.0 is required.");
  const unsupported = [];
  const ownsCodecs = options.codecs == null;
  const codecs = options.codecs || createPStudioGLTFCodecAdapter(options);
  try {
  const hasMeshoptDecoder = typeof codecs.decodeMeshoptBufferView === 'function';
  const hasDracoDecoder = typeof codecs.decodeDracoPrimitive === 'function' && codecs.dracoAvailable !== false;
  const hasBasisDecoder = typeof codecs.decodeBasisTexture === 'function' && codecs.basisAvailable !== false;
  const supportedRequiredExtensions = new Set([
    "KHR_lights_punctual", "KHR_texture_transform", "KHR_materials_unlit",
    "KHR_materials_emissive_strength", "KHR_materials_ior", "KHR_materials_transmission",
    "KHR_materials_volume", "KHR_materials_clearcoat", "KHR_materials_sheen",
    "KHR_materials_specular", "EXT_mesh_gpu_instancing",
    ...(hasMeshoptDecoder ? ["EXT_meshopt_compression"] : []),
    ...(hasDracoDecoder ? ["KHR_draco_mesh_compression"] : []),
    ...(hasBasisDecoder ? ["KHR_texture_basisu"] : [])
  ]);
  for (const extension of document.extensionsRequired || []) {
    if (!supportedRequiredExtensions.has(extension)) unsupported.push({ feature: "required-extension", extension });
  }
  const resolvedBuffers = await resolveGlTFBuffers(document, binary, options);
  const decodedBufferViews = new Map();
  const reader = makeReader(document, binary, decodedBufferViews, resolvedBuffers);
  for (let bufferViewIndex = 0; bufferViewIndex < (document.bufferViews || []).length; bufferViewIndex += 1) {
    const view = document.bufferViews[bufferViewIndex];
    const extension = view.extensions?.EXT_meshopt_compression;
    if (!extension) continue;
    if (!hasMeshoptDecoder) throw new Error('EXT_meshopt_compression requires the standalone PStudio Meshopt decoder.');
    const sourceBufferIndex = Number(extension.buffer ?? view.buffer ?? 0);
    const sourceBuffer = resolvedBuffers[sourceBufferIndex];
    if (!Number.isSafeInteger(sourceBufferIndex) || !sourceBuffer) throw new Error('PStudio Meshopt decoder references an unavailable glTF buffer.');
    const start = Number(extension.byteOffset || 0), byteLength = Number(extension.byteLength);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(byteLength) || start < 0 || byteLength < 1 || start + byteLength > sourceBuffer.byteLength) {
      throw new RangeError('EXT_meshopt_compression source range is outside its resolved glTF buffer.');
    }
    const decoded = await codecs.decodeMeshoptBufferView({
      bytes: sourceBuffer.subarray(start, start + byteLength), extension,
      bufferViewIndex, bufferView: view
    });
    const decodedBytes = decoded?.data instanceof Uint8Array ? decoded.data : null;
    const expectedBytes = Number(extension.count) * Number(extension.byteStride);
    if (!decodedBytes || !Number.isSafeInteger(expectedBytes) || decodedBytes.byteLength !== expectedBytes) {
      throw new TypeError('PStudio Meshopt decoder returned an invalid decompressed bufferView.');
    }
    decodedBufferViews.set(bufferViewIndex, Object.freeze({ data: decodedBytes, byteStride: Number(extension.byteStride) }));
  }
  const geometries=new Map(),materials=[],textures=[],entities=[],sceneNodes=[];
  const decodedImages=new Map(), imageSources=new Map();
  async function textureFor(info, slot) {
    if (!info) return null;
    const index = Number(info.index);
    const sourceTexture = document.textures?.[index];
    if (!sourceTexture) throw new RangeError("glTF " + slot + " texture index is invalid: " + index);
    const basisSource = sourceTexture.extensions?.KHR_texture_basisu?.source;
    const imageIndex = basisSource ?? sourceTexture.source;
    let imagePromise = imageSources.get(imageIndex);
    if (!imagePromise) {
      imagePromise = extractImage(document, imageIndex, reader.buffers, options);
      imageSources.set(imageIndex, imagePromise);
    }
    const image = await imagePromise;
    const isBasisTexture = basisSource != null || /ktx2/i.test(String(image.mimeType || ""));
    const decodeKey = String(imageIndex) + (isBasisTexture ? ":basis" : ":image");
    if (isBasisTexture && !hasBasisDecoder) {
      throw new Error("KHR_texture_basisu requires a standalone PStudio Basis Universal transcoder callback.");
    }
    if (!isBasisTexture && typeof options.decodeImage !== "function") {
      throw new Error("An injected decodeImage(bytes, mimeType) function is required to decode GLB images into PStudio RGBA8 textures.");
    }
    let decoded = decodedImages.get(decodeKey);
    if (!decoded) {
      decoded = isBasisTexture
        ? await codecs.decodeBasisTexture({ bytes: image.bytes, mimeType: image.mimeType, textureIndex: index, slot })
        : await options.decodeImage(image.bytes, image.mimeType);
      decodedImages.set(decodeKey, decoded);
    }
    if (!decoded || !Number.isSafeInteger(decoded.width) || !Number.isSafeInteger(decoded.height) ||
        !(decoded.data instanceof Uint8Array) || decoded.data.length !== decoded.width * decoded.height * 4) {
      throw new TypeError("decodeImage must return width, height and owned RGBA8 Uint8Array pixels.");
    }
    const srgb = ["baseColor", "emissive", "sheenColor", "specularColor"].includes(slot);
    const mipSemantic = slot === "normal" || slot === "clearcoatNormal" ? "normal" : srgb ? "color-srgb" : "data";
    const transformExtension = info.extensions?.KHR_texture_transform || {};
    const transform = {
      offset: transformExtension.offset || [0, 0],
      scale: transformExtension.scale || [1, 1],
      rotation: Number(transformExtension.rotation || 0),
      texCoord: Number(transformExtension.texCoord ?? info.texCoord ?? 0)
    };
    if (!Number.isSafeInteger(transform.texCoord) || transform.texCoord < 0 || transform.texCoord > 1 ||
        !Array.isArray(transform.offset) || transform.offset.length !== 2 ||
        !Array.isArray(transform.scale) || transform.scale.length !== 2 ||
        ![...transform.offset, ...transform.scale, transform.rotation].every(Number.isFinite)) {
      unsupported.push({ feature: "texture-transform-" + slot, textureIndex: index });
      return null;
    }
    const id = "glb.texture." + index + "." + (srgb ? "srgb" : "linear") + "." + mipSemantic;
    if (!textures.some(item => item.id === id)) {
      textures.push({
        id, width: decoded.width, height: decoded.height, data: new Uint8Array(decoded.data),
        format: srgb ? "rgba8unorm-srgb" : "rgba8unorm", mipSemantic,
        ...samplerOptions(document, sourceTexture)
      });
    }
    return Object.freeze({ id, transform: Object.freeze({
      offset: Object.freeze(transform.offset.map(Number)),
      scale: Object.freeze(transform.scale.map(Number)),
      rotation: transform.rotation,
      texCoord: transform.texCoord
    }) });
  }
  const materialIndexMap = new Map();
  async function materialFor(index) {
    if (index == null) return materialForDefault();
    if (materialIndexMap.has(index)) return materialIndexMap.get(index);
    const source = document.materials?.[index];
    if (!source) throw new RangeError("glTF primitive references missing material: " + index);
    const pbr = source.pbrMetallicRoughness || {};
    const extensions = source.extensions || {};
    const extensionNames = Object.keys(extensions);
    const supportedExtensions = new Set([
      "KHR_materials_unlit", "KHR_materials_emissive_strength", "KHR_materials_ior",
      "KHR_materials_transmission", "KHR_materials_volume", "KHR_materials_clearcoat",
      "KHR_materials_sheen", "KHR_materials_specular", "KHR_texture_transform"
    ]);
    for (const extension of extensionNames) {
      if (!supportedExtensions.has(extension)) unsupported.push({ feature: "material-extension-" + extension, materialIndex: index });
    }
    const id = "glb.material." + index;
    const slotRecords = {
      baseColor: await textureFor(pbr.baseColorTexture, "baseColor"),
      metallicRoughness: await textureFor(pbr.metallicRoughnessTexture, "metallicRoughness"),
      normal: await textureFor(source.normalTexture, "normal"),
      occlusion: await textureFor(source.occlusionTexture, "occlusion"),
      emissive: await textureFor(source.emissiveTexture, "emissive"),
      transmission: await textureFor(extensions.KHR_materials_transmission?.transmissionTexture, "transmission"),
      thickness: await textureFor(extensions.KHR_materials_volume?.thicknessTexture, "thickness"),
      clearcoat: await textureFor(extensions.KHR_materials_clearcoat?.clearcoatTexture, "clearcoat"),
      clearcoatRoughness: await textureFor(extensions.KHR_materials_clearcoat?.clearcoatRoughnessTexture, "clearcoatRoughness"),
      clearcoatNormal: await textureFor(extensions.KHR_materials_clearcoat?.clearcoatNormalTexture, "clearcoatNormal"),
      sheenColor: await textureFor(extensions.KHR_materials_sheen?.sheenColorTexture, "sheenColor"),
      sheenRoughness: await textureFor(extensions.KHR_materials_sheen?.sheenRoughnessTexture, "sheenRoughness"),
      specular: await textureFor(extensions.KHR_materials_specular?.specularTexture, "specular"),
      specularColor: await textureFor(extensions.KHR_materials_specular?.specularColorTexture, "specularColor")
    };
    const textureIds = Object.fromEntries(Object.entries(slotRecords).map(([slot, record]) => [slot, record?.id || null]));
    const textureTransforms = Object.fromEntries(Object.entries(slotRecords).filter(([, record]) => record).map(([slot, record]) => [slot, record.transform]));
    const alphaMode = String(source.alphaMode || "OPAQUE").toLowerCase();
    const transmissionExtension = extensions.KHR_materials_transmission || {};
    const volumeExtension = extensions.KHR_materials_volume || {};
    const clearcoatExtension = extensions.KHR_materials_clearcoat || {};
    const sheenExtension = extensions.KHR_materials_sheen || {};
    const specularExtension = extensions.KHR_materials_specular || {};
    const emissiveStrengthExtension = extensions.KHR_materials_emissive_strength || {};
    materials.push({
      id, model: extensions.KHR_materials_unlit ? "unlit" : "pbr",
      baseColor: pbr.baseColorFactor || [1, 1, 1, 1],
      metallic: pbr.metallicFactor ?? 1, roughness: pbr.roughnessFactor ?? 1,
      emissive: source.emissiveFactor || [0, 0, 0],
      emissiveStrength: emissiveStrengthExtension.emissiveStrength ?? 1,
      alphaMode: alphaMode === "mask" ? "mask" : alphaMode === "blend" ? "blend" : "opaque",
      alphaCutoff: source.alphaCutoff ?? 0.5,
      doubleSided: source.doubleSided === true,
      metadata: Object.freeze({
        ...(source.extras && typeof source.extras === "object" ? source.extras : {}),
        sourceName: String(source.name || id)
      }),
      textureIds, textureTransforms,
      normalScale: source.normalTexture?.scale ?? 1,
      occlusionStrength: source.occlusionTexture?.strength ?? 1,
      ior: extensions.KHR_materials_ior?.ior ?? 1.5,
      transmission: transmissionExtension.transmissionFactor ?? 0,
      thickness: volumeExtension.thicknessFactor ?? 0,
      clearcoat: clearcoatExtension.clearcoatFactor ?? 0,
      clearcoatNormalScale: clearcoatExtension.clearcoatNormalTexture?.scale ?? 1,
      clearcoatRoughness: clearcoatExtension.clearcoatRoughnessFactor ?? 0,
      sheen: sheenExtension.sheenRoughnessFactor ?? 0,
      sheenRoughness: sheenExtension.sheenRoughnessFactor ?? 0,
      sheenColor: sheenExtension.sheenColorFactor || [0,0,0],
      specularIntensity: specularExtension.specularFactor ?? 1,
      specularColor: specularExtension.specularColorFactor || [1,1,1],
      attenuationColor: volumeExtension.attenuationColor || [1,1,1],
      attenuationDistance: volumeExtension.attenuationDistance ?? null,
      metadata: {
        source: "gltf-2.0", sourceMaterialIndex: index,
        extensions: extensions,
        extensionNames: extensionNames.filter(name => supportedExtensions.has(name))
      }
    });
    materialIndexMap.set(index, id);
    return id;
  }
  async function materialForDefault() {
    const id = "glb.material.default";
    if (!materials.some(item => item.id === id)) materials.push({ id, model: "pbr", baseColor: [1,1,1,1], metallic: 1, roughness: 1 });
    return id;
  }
  const meshPrimitives=[];
  for(let meshIndex=0;meshIndex<(document.meshes||[]).length;meshIndex++){
    const mesh=document.meshes[meshIndex];
    for(let primitiveIndex=0;primitiveIndex<(mesh.primitives||[]).length;primitiveIndex++){
      const primitive=mesh.primitives[primitiveIndex];
      if((primitive.mode??4)!==4){unsupported.push({feature:"primitive-mode",meshIndex,primitiveIndex,mode:primitive.mode});continue;}
      const dracoExtension = primitive.extensions?.KHR_draco_mesh_compression || null;
      let dracoDecoded = null;
      if (dracoExtension && !hasDracoDecoder) {
        throw new Error('KHR_draco_mesh_compression requires the standalone PStudio Draco WASM worker or an injected decoder.');
      }
      if (dracoExtension && hasDracoDecoder) {
        const compressedView = document.bufferViews?.[dracoExtension.bufferView];
        const compressedBuffer = compressedView ? reader.buffers[Number(compressedView.buffer || 0)] : null;
        if (!compressedView || !compressedBuffer) throw new RangeError('KHR_draco_mesh_compression references an unavailable glTF bufferView.');
        const compressedOffset = Number(compressedView.byteOffset || 0);
        const compressedLength = Number(compressedView.byteLength);
        if (!Number.isSafeInteger(compressedOffset) || !Number.isSafeInteger(compressedLength) ||
            compressedOffset < 0 || compressedLength < 1 ||
            compressedOffset + compressedLength > compressedBuffer.byteLength) {
          throw new RangeError('KHR_draco_mesh_compression source bufferView is outside its resolved glTF buffer.');
        }
        const decodedCompressedView = decodedBufferViews.get(dracoExtension.bufferView);
        const source = decodedCompressedView?.data || compressedBuffer.subarray(
          compressedOffset, compressedOffset + compressedLength
        );
        dracoDecoded = await codecs.decodeDracoPrimitive({
          bytes: source, attributes: dracoExtension.attributes || {},
          meshIndex, primitiveIndex, materialIndex: primitive.material ?? null
        });
      }
      const readAttribute = (semantic, accessorIndex, components) => {
        const decoded = dracoDecoded?.attributes?.[semantic];
        if (decoded != null) return normalizedDecodedAttribute(decoded, components, semantic);
        return accessorIndex == null ? null : reader.accessor(accessorIndex);
      };
      const position=readAttribute('POSITION',primitive.attributes?.POSITION,3);
      if(!position)throw new Error('glTF triangle primitive has no decodable POSITION attribute.');
      if(position.components!==3)throw new TypeError("glTF POSITION accessor must be VEC3.");
      const normalAccessor=readAttribute('NORMAL',primitive.attributes?.NORMAL,3);
      const uvAccessor=readAttribute('TEXCOORD_0',primitive.attributes?.TEXCOORD_0,2);
      const uv2Accessor=readAttribute('TEXCOORD_1',primitive.attributes?.TEXCOORD_1,2);
      const normals=normalAccessor?.data||null;
      const uvs=uvAccessor?.data||null;
      const uv2s=uv2Accessor?.data||null;
      if(primitive.attributes?.TEXCOORD_2!=null)unsupported.push({feature:"more-than-two-uv-sets",meshIndex,primitiveIndex});
      const tangentAccessor=readAttribute('TANGENT',primitive.attributes?.TANGENT,4);
      if(tangentAccessor&&tangentAccessor.components!==4)throw new TypeError("glTF TANGENT accessor must be VEC4.");
      const jointAccessor=readAttribute('JOINTS_0',primitive.attributes?.JOINTS_0,4);
      const weightAccessor=readAttribute('WEIGHTS_0',primitive.attributes?.WEIGHTS_0,4);
      if((jointAccessor==null)!==(weightAccessor==null))throw new TypeError("glTF skinning requires both JOINTS_0 and WEIGHTS_0.");
      if(jointAccessor&&jointAccessor.components!==4)throw new TypeError("glTF JOINTS_0 accessor must be VEC4.");
      if(weightAccessor&&weightAccessor.components!==4)throw new TypeError("glTF WEIGHTS_0 accessor must be VEC4.");
      if(jointAccessor&&![5121,5123].includes(jointAccessor.componentType))throw new TypeError("glTF JOINTS_0 must use UNSIGNED_BYTE or UNSIGNED_SHORT components.");
      if(primitive.attributes?.JOINTS_1!=null||primitive.attributes?.WEIGHTS_1!=null)unsupported.push({feature:"more-than-four-skin-influences",meshIndex,primitiveIndex});
      const jointIndices=jointAccessor?jointAccessor.data:null;
      const jointWeights=weightAccessor?weightAccessor.data:null;
      const morphTargets=(primitive.targets||[]).map((target,targetIndex)=>{
        const targetPositions=target.POSITION==null?null:reader.accessor(target.POSITION).data;
        const targetNormals=target.NORMAL==null?null:reader.accessor(target.NORMAL).data;
        if(target.TANGENT!=null)unsupported.push({feature:"morph-tangent",meshIndex,primitiveIndex,targetIndex});
        if(targetPositions&&targetPositions.length!==position.data.length)throw new RangeError("glTF morph POSITION count does not match the base geometry.");
        if(targetNormals&&normals&&targetNormals.length!==normals.length)throw new RangeError("glTF morph NORMAL count does not match the base geometry.");
        return {positions:targetPositions,normals:targetNormals};
      });
      const indices=dracoDecoded?.indices != null
        ? Array.from(dracoDecoded.indices, Number)
        : primitive.indices==null?null:reader.accessor(primitive.indices).data;
      const geometryId="glb.geometry."+meshIndex+"."+primitiveIndex;
      geometries.set(geometryId,{id:geometryId,positions:position.data,normals,uvs,uv2s,tangents:tangentAccessor?.data||null,indices,jointIndices,jointWeights,morphTargets,revision:1});
      const materialId=await materialFor(primitive.material);
      meshPrimitives.push({meshIndex,primitiveIndex,geometryId,materialId});
    }
  }
  const nodes=document.nodes||[],worlds=new Map(),parents=new Map();
  for(let index=0;index<nodes.length;index++)for(const child of nodes[index].children||[]){if(parents.has(child))throw new Error("glTF node has more than one parent.");parents.set(child,index);}
  const sceneIndex=Number(document.scene||0),rootNodes=document.scenes?.[sceneIndex]?.nodes||nodes.map((_,i)=>i).filter(i=>!parents.has(i));
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const instanceNodesBySource = new Map();
  const walk=(nodeIndex,parentWorld,stack)=>{
    if(!Number.isSafeInteger(nodeIndex)||nodeIndex<0||nodeIndex>=nodes.length)throw new RangeError("glTF node reference is invalid.");
    if(stack.has(nodeIndex))throw new Error("glTF node hierarchy contains a cycle.");
    const node=nodes[nodeIndex],local=matrixTRS(node),world=multiply4(parentWorld,local);
    worlds.set(nodeIndex,world);
    const nodeId="glb.node."+nodeIndex;
    sceneNodes.push({
      id:nodeId,name:node.name||"",parentId:parents.has(nodeIndex)?"glb.node."+parents.get(nodeIndex):null,
      translation:node.translation||[0,0,0],rotation:node.rotation||[0,0,0,1],scale:node.scale||[1,1,1],
      matrix:local,worldMatrix:world,matrixAuthored:node.matrix!=null,weights:node.weights||[]
    });
    if(node.mesh==null&&node.extensions?.EXT_mesh_gpu_instancing){
      unsupported.push({feature:"EXT_mesh_gpu_instancing-without-mesh",nodeIndex});
    }
    if(node.mesh!=null){
      const matching=meshPrimitives.filter(item=>item.meshIndex===node.mesh);
      const skinId=node.skin==null?null:"glb.skin."+node.skin;
      if(node.skin!=null&&(!document.skins||!document.skins[node.skin]))throw new RangeError("glTF node references a missing skin: "+node.skin);
      const meshWeights=node.weights||document.meshes[node.mesh]?.weights||[];
      const instancing=node.extensions?.EXT_mesh_gpu_instancing||null;
      let instances=[{nodeId,world,weights:meshWeights}];
      if(instancing){
        if(skinId){
          unsupported.push({feature:"EXT_mesh_gpu_instancing-skinned-mesh",nodeIndex});
        }else{
          const attributes=instancing.attributes||{};
          const supportedSemantics=new Set(["TRANSLATION","ROTATION","SCALE"]);
          for(const semantic of Object.keys(attributes)){
            if(!supportedSemantics.has(semantic))unsupported.push({feature:"EXT_mesh_gpu_instancing-attribute",nodeIndex,semantic});
          }
          const decoded={};
          let instanceCount=null;
          for(const [semantic,components] of [["TRANSLATION",3],["ROTATION",4],["SCALE",3]]){
            if(attributes[semantic]==null)continue;
            const accessor=reader.accessor(attributes[semantic]);
            if(accessor.components!==components)throw new RangeError("EXT_mesh_gpu_instancing "+semantic+" accessor has an invalid component count.");
            if(instanceCount==null)instanceCount=accessor.count;
            else if(instanceCount!==accessor.count)throw new RangeError("EXT_mesh_gpu_instancing attributes must have identical accessor counts.");
            decoded[semantic]=accessor.data;
          }
          if(instanceCount==null||instanceCount<1||instanceCount>100000)throw new RangeError("EXT_mesh_gpu_instancing instance count must be between 1 and 100000.");
          if(instancing.attributes&&Object.keys(instancing.attributes).some(key=>!supportedSemantics.has(key))){
            instances=[];
          }else{
            instances=[];
            const childNodeIds=[];
            for(let instanceIndex=0;instanceIndex<instanceCount;instanceIndex++){
              const translation=decoded.TRANSLATION?Array.from(decoded.TRANSLATION.slice(instanceIndex*3,instanceIndex*3+3)):[0,0,0];
              const rotation=decoded.ROTATION?Array.from(decoded.ROTATION.slice(instanceIndex*4,instanceIndex*4+4)):[0,0,0,1];
              const scale=decoded.SCALE?Array.from(decoded.SCALE.slice(instanceIndex*3,instanceIndex*3+3)):[1,1,1];
              if(![...translation,...rotation,...scale].every(Number.isFinite))throw new TypeError("EXT_mesh_gpu_instancing transform contains a non-finite value.");
              const quaternionLength=Math.hypot(...rotation);
              if(quaternionLength<1e-8)throw new RangeError("EXT_mesh_gpu_instancing rotation quaternion cannot be zero.");
              const normalizedRotation=rotation.map(value=>value/quaternionLength);
              const local=matrixTRS({translation,rotation:normalizedRotation,scale});
              const instanceWorld=multiply4(world,local);
              const instanceNodeId=nodeId+".instance."+instanceIndex;
              sceneNodes.push({
                id:instanceNodeId,name:(node.name||nodeId)+" instance "+instanceIndex,parentId:nodeId,
                translation,rotation:normalizedRotation,scale,matrix:local,worldMatrix:instanceWorld,
                matrixAuthored:false,weights:meshWeights
              });
              childNodeIds.push(instanceNodeId);
              instances.push({nodeId:instanceNodeId,world:instanceWorld,weights:meshWeights});
            }
            instanceNodesBySource.set(nodeIndex,childNodeIds);
          }
        }
      }
      matching.forEach((item,primitiveIndex)=>{
        const geometry=geometries.get(item.geometryId);
        if(skinId&&(!geometry.jointIndices||!geometry.jointWeights))throw new Error("glTF node uses a skin but its mesh primitive has no JOINTS_0/WEIGHTS_0 attributes.");
        if(!skinId&&(geometry.jointIndices||geometry.jointWeights))throw new Error("glTF mesh has skin attributes but its node does not reference a skin.");
        if(meshWeights.length&&meshWeights.length!==geometry.morphTargets.length)throw new RangeError("glTF node morph weight count does not match its mesh targets.");
        for(const instance of instances){
          entities.push({
            id:instance.nodeId+".primitive."+item.primitiveIndex,nodeId:instance.nodeId,
            geometryId:item.geometryId,materialId:item.materialId,
            matrixWorld:instance.world,visible:true,skinId,morphWeights:instance.weights
          });
        }
      });
    }
    const next=new Set(stack);next.add(nodeIndex);
    for(const child of node.children||[])walk(child,world,next);
  };
  for(const root of rootNodes)walk(root,identity,new Set());

  const skinAssets=(document.skins||[]).map((skin,skinIndex)=>{
    if(!Array.isArray(skin.joints)||!skin.joints.length)throw new TypeError("glTF skin must contain at least one joint.");
    const joints=skin.joints.map(index=>{
      if(!Number.isSafeInteger(index)||index<0||index>=nodes.length)throw new RangeError("glTF skin joint node index is invalid.");
      return "glb.node."+index;
    });
    let inverseBindMatrices=joints.map(()=>identity.slice());
    if(skin.inverseBindMatrices!=null){
      const accessor=reader.accessor(skin.inverseBindMatrices);
      if(accessor.components!==16||accessor.count!==joints.length)throw new RangeError("glTF inverse bind matrix accessor must contain one MAT4 per joint.");
      inverseBindMatrices=Array.from({length:accessor.count},(_,index)=>accessor.data.slice(index*16,index*16+16));
    }
    const skeletonRoot=skin.skeleton==null?null:"glb.node."+skin.skeleton;
    if(skin.skeleton!=null&&(!Number.isSafeInteger(skin.skeleton)||skin.skeleton<0||skin.skeleton>=nodes.length))throw new RangeError("glTF skin skeleton root node index is invalid.");
    return createPStudioSkinDescriptor({id:"glb.skin."+skinIndex,joints,inverseBindMatrices,skeletonRoot});
  });

  const animationClips=[];
  for(let animationIndex=0;animationIndex<(document.animations||[]).length;animationIndex++){
    const animation=document.animations[animationIndex],tracks=[];
    for(const [channelIndex,channel] of (animation.channels||[]).entries()){
      const sampler=animation.samplers?.[channel.sampler];
      const target=channel.target||{},path=String(target.path||"");
      if(!sampler||!Number.isSafeInteger(target.node)||target.node<0||target.node>=nodes.length||
          !["translation","rotation","scale","weights"].includes(path)){
        unsupported.push({feature:"animation-channel",animationIndex,channelIndex});
        continue;
      }
      const interpolation=String(sampler.interpolation||"LINEAR").toUpperCase();
      if(!["LINEAR","STEP","CUBICSPLINE"].includes(interpolation)){
        unsupported.push({feature:"animation-interpolation-"+interpolation,animationIndex,channelIndex});
        continue;
      }
      const inputAccessor=reader.accessor(sampler.input),outputAccessor=reader.accessor(sampler.output);
      if(inputAccessor.components!==1)throw new TypeError("glTF animation input accessor must be SCALAR.");
      const times=inputAccessor.data;
      const splineStride=interpolation==="CUBICSPLINE"?3:1;
      const components=path==="rotation"?4:path==="weights"
        ?outputAccessor.data.length/(times.length*splineStride):3;
      if(!Number.isSafeInteger(components)||components<1||components>64||
          (path!=="weights"&&outputAccessor.components!==components)||
          outputAccessor.data.length!==times.length*splineStride*components){
        throw new RangeError("glTF animation output accessor does not match its target channel.");
      }
      const values=[],inTangents=[],outTangents=[];
      for(let key=0;key<times.length;key++){
        const base=key*splineStride*components;
        if(interpolation==="CUBICSPLINE"){
          inTangents.push(...outputAccessor.data.slice(base,base+components));
          values.push(...outputAccessor.data.slice(base+components,base+components*2));
          outTangents.push(...outputAccessor.data.slice(base+components*2,base+components*3));
        }else values.push(...outputAccessor.data.slice(base,base+components));
      }
      const track={
        targetId:"glb.node."+target.node,path,components,times,values,interpolation,
        ...(interpolation==="CUBICSPLINE"?{inTangents,outTangents}:{})
      };
      tracks.push(track);
      if(path==="weights"){
        for(const instanceNodeId of instanceNodesBySource.get(target.node)||[]){
          tracks.push({...track,targetId:instanceNodeId});
        }
      }
    }
    if(tracks.length)animationClips.push(createPStudioAnimationClip({
      id:"glb.animation."+animationIndex,tracks,metadata:{source:"gltf-2.0",name:animation.name||""}
    }));
  }
  const punctualLightDefinitions=document.extensions?.KHR_lights_punctual?.lights||[];
  const importedLights=[];
  for(let nodeIndex=0;nodeIndex<nodes.length;nodeIndex++){
    const lightIndex=nodes[nodeIndex]?.extensions?.KHR_lights_punctual?.light;
    if(lightIndex==null)continue;
    const definition=punctualLightDefinitions[lightIndex];
    if(!definition){throw new RangeError("glTF node references an invalid KHR_lights_punctual light index: "+lightIndex);}
    const world=worlds.get(nodeIndex);
    if(!world)continue;
    const position=[world[12],world[13],world[14]];
    const rawDirection=[-world[8],-world[9],-world[10]];
    const length=Math.hypot(...rawDirection);
    const direction=length>1e-8?rawDirection.map(value=>{const normalized=value/length;return Math.abs(normalized)<1e-12?0:normalized;}):[0,-1,0];
    const color=definition.color||[1,1,1];
    if(!["directional","point","spot"].includes(definition.type)){
      unsupported.push({feature:"KHR_lights_punctual-type",nodeIndex,lightIndex,type:definition.type});
      continue;
    }
    const spot=definition.spot||{};
    importedLights.push({
      type:definition.type,position,direction,color,
      intensity:definition.intensity??1,range:definition.range??0,
      innerConeCos:Math.cos(spot.innerConeAngle??0),
      outerConeCos:Math.cos(spot.outerConeAngle??Math.PI/4)
    });
  }
  if(importedLights.length>8){
    unsupported.push({feature:"KHR_lights_punctual-light-limit",count:importedLights.length,maximum:8});
    importedLights.length=8;
  }
  const asset=createPStudioGraphicsSceneAsset({
    id:options.id||"glb.scene",geometries:[...geometries.values()],materials,textures,entities,
    nodes:sceneNodes,skins:skinAssets,animations:animationClips,
    lighting:{lights:importedLights},
    metadata:{source:"pstudio-glb-loader",glbByteLength:byteLength,gltfVersion:"2.0",unsupportedFeatures:unsupported.map(item=>({...item}))}
  });
  const report=Object.freeze({supported:unsupported.length===0,geometryCount:asset.geometries.length,materialCount:asset.materials.length,textureCount:asset.textures.length,entityCount:asset.entities.length,unsupported:Object.freeze(unsupported.map(item=>Object.freeze({...item})))});
  if(options.strict!==false&&!report.supported){const error=new Error("GLB contains features not yet supported by the PStudio-native loader.");error.code="PSTUDIO_GLB_UNSUPPORTED_FEATURES";error.report=report;throw error;}
  return Object.freeze({asset,report,document});
  } finally {
    if (ownsCodecs) {
      try { codecs.dispose?.(); } catch (_) {}
    }
  }
}

/** Explicit JSON glTF/GLB entry point; GLB callers may continue using loadPStudioGLB. */
export async function loadPStudioGLTF(input, options = {}) {
  return loadPStudioGLB(input, options);
}

/** Registers the native GLB loader through the PStudio-owned Asset Core injection boundary. */
export function createPStudioGLBAssetLoader(options = {}) {
  return async (descriptor, dependencies = {}) => {
    const buffer = options.getBytes?.(descriptor, dependencies) || options.resolveBytes?.(descriptor, dependencies);
    if (!buffer) throw new Error("GLB byte source is unavailable for asset: " + descriptor.id);
    const result = await loadPStudioGLB(buffer, { ...options, id: descriptor.id });
    return { value: result, dispose: () => { try { options.onDispose?.(result); } catch (_) {} } };
  };
}
