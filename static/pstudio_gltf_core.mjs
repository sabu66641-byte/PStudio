const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const MAX_GLB_BYTES = 1024 * 1024 * 1024;
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_ACCESSOR_ELEMENTS = 20_000_000;
const COMPONENTS = Object.freeze({
  5120: { Type: Int8Array, bytes: 1, get: (view, offset) => view.getInt8(offset) },
  5121: { Type: Uint8Array, bytes: 1, get: (view, offset) => view.getUint8(offset) },
  5122: { Type: Int16Array, bytes: 2, get: (view, offset) => view.getInt16(offset, true) },
  5123: { Type: Uint16Array, bytes: 2, get: (view, offset) => view.getUint16(offset, true) },
  5125: { Type: Uint32Array, bytes: 4, get: (view, offset) => view.getUint32(offset, true) },
  5126: { Type: Float32Array, bytes: 4, get: (view, offset) => view.getFloat32(offset, true) }
});
const TYPE_SIZES = Object.freeze({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 });
const REQUIRED_EXTENSIONS = new Set([
  "KHR_materials_unlit", "KHR_materials_clearcoat", "KHR_materials_transmission",
  "KHR_materials_volume", "KHR_materials_sheen", "KHR_materials_specular",
  "KHR_materials_iridescence", "KHR_materials_ior", "KHR_materials_emissive_strength", "KHR_texture_transform", "KHR_lights_punctual",
  "KHR_mesh_quantization"
]);

function assertId(value, label) {
  const id = String(value || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id)) throw new TypeError(label + " must be a stable 1–128 character identifier.");
  return id;
}
function toBytes(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input) && !(input instanceof DataView)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError("PGEI GLB loader requires an ArrayBuffer or typed-array byte view.");
}
function parseContainer(input) {
  const source = toBytes(input);
  if (source.byteLength < 20) throw new Error("GLB file is too short.");
  if (source.byteLength > MAX_GLB_BYTES) throw new RangeError("GLB exceeds the 1 GiB safety limit.");
  const bytes = new Uint8Array(source);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error("Invalid GLB magic.");
  if (view.getUint32(4, true) !== 2) throw new Error("Only glTF 2.0 binary containers are supported.");
  const declaredLength = view.getUint32(8, true);
  if (declaredLength !== bytes.byteLength) throw new Error("GLB declared length does not match its byte length.");
  let offset = 12, json = null, binary = null, chunkCount = 0;
  while (offset < declaredLength) {
    if (offset + 8 > declaredLength) throw new Error("GLB chunk header is truncated.");
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8, end = start + length;
    if (!length || (length & 3) !== 0 || end > declaredLength) throw new Error("GLB chunk length or alignment is invalid.");
    chunkCount += 1;
    if (chunkCount > 4096) throw new RangeError("GLB contains too many chunks.");
    if (chunkCount === 1 && type !== JSON_CHUNK) throw new Error("GLB JSON must be the first chunk.");
    if (type === JSON_CHUNK) {
      if (json || length > MAX_JSON_BYTES) throw new Error("GLB JSON chunk is duplicated or exceeds 32 MiB.");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end)).replace(/[\u0000\s]+$/g, "");
      try { json = JSON.parse(text); } catch (error) { throw new Error("GLB JSON could not be parsed: " + String(error?.message || error)); }
    } else if (type === BIN_CHUNK) {
      if (binary) throw new Error("GLB contains more than one BIN chunk.");
      binary = bytes.slice(start, end);
    }
    offset = end;
  }
  if (offset !== declaredLength || !json?.asset || !String(json.asset.version || "").startsWith("2.")) {
    throw new Error("GLB does not contain a valid glTF 2.0 asset document.");
  }
  for (const extension of json.extensionsRequired || []) {
    if (!REQUIRED_EXTENSIONS.has(extension)) throw new Error("Required glTF extension is not supported by PGEI: " + extension);
  }
  const buffers = json.buffers || [];
  if (buffers.length > 1) throw new Error("This PGEI GLB slice supports one embedded buffer; external/multiple buffers need a resolver adapter.");
  if (buffers.length) {
    const required = Number(buffers[0].byteLength);
    if (!Number.isSafeInteger(required) || required < 0 || !binary || required > binary.byteLength || binary.byteLength - required > 3) {
      throw new Error("GLB binary buffer is missing or its declared byteLength is invalid.");
    }
  }
  return Object.freeze({ json, binary, byteLength: bytes.byteLength });
}
function componentInfo(accessor) {
  const value = COMPONENTS[Number(accessor.componentType)];
  if (!value) throw new TypeError("Unsupported glTF accessor componentType: " + accessor.componentType);
  return value;
}
function viewSlice(container, bufferViewIndex, byteOffset, byteLength) {
  const definition = container.json.bufferViews?.[bufferViewIndex];
  if (!definition) throw new Error("glTF references missing bufferView " + bufferViewIndex + ".");
  if (definition.buffer !== 0) throw new Error("PGEI GLB loader only accepts buffer 0.");
  if (definition.extensions?.EXT_meshopt_compression) throw new Error("Meshopt-compressed bufferViews require the independent PGEI Meshopt decoder.");
  const viewOffset = Number(definition.byteOffset || 0);
  const viewLength = Number(definition.byteLength);
  if (!Number.isSafeInteger(viewOffset) || viewOffset < 0 || !Number.isSafeInteger(viewLength) || viewLength < 0) {
    throw new RangeError("glTF bufferView byteOffset/byteLength is invalid.");
  }
  if (!container.binary) throw new Error("glTF bufferView has no embedded GLB BIN chunk.");
  const start = viewOffset + Number(byteOffset || 0);
  const length = Number(byteLength);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < viewOffset || length < 0 || start + length > viewOffset + viewLength) {
    throw new RangeError("glTF bufferView accessor range is outside its declared bounds.");
  }
  const absolute = Number(definition.byteOffset || 0) + Number(byteOffset || 0);
  if (absolute + length > container.binary.byteLength) throw new RangeError("glTF bufferView exceeds the GLB BIN chunk.");
  return { view: new DataView(container.binary.buffer, container.binary.byteOffset + absolute, length), definition, absolute };
}
function accessorValues(container, accessorIndex) {
  const accessor = container.json.accessors?.[accessorIndex];
  if (!accessor) throw new Error("glTF references missing accessor " + accessorIndex + ".");
  const component = componentInfo(accessor);
  const itemSize = TYPE_SIZES[accessor.type];
  const count = Number(accessor.count);
  if (!itemSize || !Number.isSafeInteger(count) || count < 1 || count > MAX_ACCESSOR_ELEMENTS) {
    throw new RangeError("glTF accessor count or type is invalid.");
  }
  if (accessor.type.startsWith("MAT")) throw new Error("Matrix vertex attributes are not supported in the current PGEI geometry path.");
  const totalValues = count * itemSize;
  if (!Number.isSafeInteger(totalValues) || totalValues > MAX_ACCESSOR_ELEMENTS * 4) throw new RangeError("glTF accessor is too large.");
  const output = new component.Type(totalValues);
  if (accessor.bufferView != null) {
    const byteOffset = Number(accessor.byteOffset || 0);
    const bufferView = container.json.bufferViews?.[accessor.bufferView];
    if (!bufferView) throw new Error("Accessor references a missing bufferView.");
    const stride = Number(bufferView.byteStride || itemSize * component.bytes);
    if (!Number.isSafeInteger(byteOffset) || byteOffset < 0 || byteOffset % component.bytes !== 0 ||
        !Number.isSafeInteger(stride) || stride < itemSize * component.bytes || stride % component.bytes !== 0) {
      throw new RangeError("glTF accessor byteOffset or byteStride alignment is invalid.");
    }
    const byteLength = count === 0 ? 0 : (count - 1) * stride + itemSize * component.bytes;
    const { view } = viewSlice(container, accessor.bufferView, byteOffset, byteLength);
    for (let row = 0; row < count; row += 1) {
      for (let column = 0; column < itemSize; column += 1) {
        output[row * itemSize + column] = component.get(view, row * stride + column * component.bytes);
      }
    }
  } else if (!accessor.sparse) {
    output.fill(0);
  }
  if (accessor.sparse) {
    const sparse = accessor.sparse;
    const sparseCount = Number(sparse.count);
    if (!Number.isSafeInteger(sparseCount) || sparseCount < 1 || sparseCount > count) throw new RangeError("glTF sparse accessor count is invalid.");
    const sparseIndexAccessor = { bufferView: sparse.indices?.bufferView, byteOffset: sparse.indices?.byteOffset || 0 };
    const sparseType = Number(sparse.indices?.componentType);
    const indexComponent = COMPONENTS[sparseType];
    if (![5121, 5123, 5125].includes(sparseType) || !indexComponent) throw new TypeError("glTF sparse indices must use unsigned integer components.");
    const indexData = viewSlice(container, sparse.indices.bufferView, sparse.indices.byteOffset || 0, sparseCount * indexComponent.bytes).view;
    const sparseValues = viewSlice(container, sparse.values.bufferView, sparse.values.byteOffset || 0, sparseCount * itemSize * component.bytes).view;
    for (let i = 0; i < sparseCount; i += 1) {
      const target = indexComponent.get(indexData, i * indexComponent.bytes);
      if (target >= count || (i > 0 && target <= indexComponent.get(indexData, (i - 1) * indexComponent.bytes))) {
        throw new RangeError("glTF sparse accessor indices must be sorted, unique and in range.");
      }
      for (let column = 0; column < itemSize; column += 1) {
        output[target * itemSize + column] = component.get(sparseValues, (i * itemSize + column) * component.bytes);
      }
    }
  }
  return Object.freeze({
    data: output, itemSize, normalized: accessor.normalized === true,
    componentType: Number(accessor.componentType), count
  });
}
function mapPrimitiveMode(mode = 4) {
  const value = Number(mode);
  const mapping = { 0: "point-list", 1: "line-list", 3: "line-strip", 4: "triangle-list", 5: "triangle-strip" };
  if (!Object.prototype.hasOwnProperty.call(mapping, value)) {
    throw new Error("PGEI does not yet support glTF primitive mode " + value + " (line loop/triangle fan require topology conversion).");
  }
  return mapping[value];
}
function geometryFromPrimitive(container, primitive, id) {
  const input = { id, topology: mapPrimitiveMode(primitive.mode), attributes: {}, morphTargets: [], morphTargetsRelative: true };
  const semantics = {
    POSITION: "position", NORMAL: "normal", TANGENT: "tangent",
    TEXCOORD_0: "uv", TEXCOORD_1: "uv2", COLOR_0: "color",
    JOINTS_0: "joints0", WEIGHTS_0: "weights0"
  };
  for (const [sourceName, accessorIndex] of Object.entries(primitive.attributes || {})) {
    const semantic = semantics[sourceName] || (sourceName.startsWith("_") ? "custom_" + sourceName.slice(1).replace(/[^a-zA-Z0-9_]/g, "_") : null);
    if (!semantic) throw new Error("Unknown glTF vertex semantic cannot be represented: " + sourceName);
    const attribute = accessorValues(container, accessorIndex);
    input.attributes[semantic] = { data: attribute.data, itemSize: attribute.itemSize, normalized: attribute.normalized };
  }
  if (!input.attributes.position) throw new Error("glTF mesh primitive has no POSITION accessor.");
  if (primitive.indices != null) {
    const indexAccessor = accessorValues(container, primitive.indices);
    if (indexAccessor.itemSize !== 1 || indexAccessor.normalized || !(indexAccessor.data instanceof Uint8Array || indexAccessor.data instanceof Uint16Array || indexAccessor.data instanceof Uint32Array)) {
      throw new TypeError("glTF primitive indices must be unnormalized unsigned SCALAR data.");
    }
    input.indices = indexAccessor.data instanceof Uint8Array ? new Uint16Array(indexAccessor.data) : indexAccessor.data;
  }
  if (input.topology === "triangle-list" && !input.indices && input.attributes.position.count % 3 !== 0) {
    throw new RangeError("Non-indexed triangle-list vertex count must be divisible by three.");
  }
  if (Array.isArray(primitive.targets)) {
    input.morphTargets = primitive.targets.map((target, targetIndex) => {
      const attributes = {};
      for (const [sourceName, semantic] of [["POSITION", "position"], ["NORMAL", "normal"], ["TANGENT", "tangent"]]) {
        if (target[sourceName] != null) attributes[semantic] = accessorValues(container, target[sourceName]).data;
      }
      return { name: "morph." + targetIndex, attributes };
    });
  }
  return input;
}
function decomposeMatrix(matrix) {
  if ((!Array.isArray(matrix) && !ArrayBuffer.isView(matrix)) || matrix.length !== 16 ||
      !Array.from(matrix).every(value => Number.isFinite(Number(value)))) {
    throw new TypeError("glTF node matrix must contain 16 finite numbers.");
  }
  const m = Array.from(matrix, Number);
  const position = [m[12], m[13], m[14]];
  let sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
  if (sx < 1e-8 || sy < 1e-8 || sz < 1e-8) throw new RangeError("glTF node matrix has a zero scale axis.");
  const dot01 = (m[0] * m[4] + m[1] * m[5] + m[2] * m[6]) / (sx * sy);
  const dot02 = (m[0] * m[8] + m[1] * m[9] + m[2] * m[10]) / (sx * sz);
  const dot12 = (m[4] * m[8] + m[5] * m[9] + m[6] * m[10]) / (sy * sz);
  if (Math.max(Math.abs(dot01), Math.abs(dot02), Math.abs(dot12)) > 1e-4) {
    throw new Error("glTF node matrix contains shear and requires a matrix-transform backend.");
  }
  const determinant =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  if (determinant < 0) sx = -sx;
  const r00 = m[0] / sx, r01 = m[4] / sy, r02 = m[8] / sz;
  const r10 = m[1] / sx, r11 = m[5] / sy, r12 = m[9] / sz;
  const r20 = m[2] / sx, r21 = m[6] / sy, r22 = m[10] / sz;
  const trace = r00 + r11 + r22;
  let x, y, z, w;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s; x = (r21 - r12) / s; y = (r02 - r20) / s; z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    w = (r21 - r12) / s; x = 0.25 * s; y = (r01 + r10) / s; z = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    w = (r02 - r20) / s; x = (r01 + r10) / s; y = 0.25 * s; z = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
    w = (r10 - r01) / s; x = (r02 + r20) / s; y = (r12 + r21) / s; z = 0.25 * s;
  }
  return { position, rotation: [x, y, z, w], scale: [sx, sy, sz] };
}
function nodeTransform(node) {
  if (node.matrix) return decomposeMatrix(node.matrix);
  return {
    position: node.translation || [0, 0, 0],
    rotation: node.rotation || [0, 0, 0, 1],
    scale: node.scale || [1, 1, 1]
  };
}
function gltfSampler(sampler = {}) {
  const min = Number(sampler.minFilter ?? 9987), mag = Number(sampler.magFilter ?? 9729);
  const wrap = value => value === 10497 ? "repeat" : value === 33648 ? "mirror-repeat" : "clamp";
  const filter = value => [9728, 9984, 9986].includes(value) ? "nearest" : "linear";
  return { minFilter: filter(min), magFilter: filter(mag), wrapU: wrap(Number(sampler.wrapS ?? 10497)), wrapV: wrap(Number(sampler.wrapT ?? 10497)), anisotropy: 1 };
}
function textureTransform(info) {
  const extension = info?.extensions?.KHR_texture_transform;
  const offset = extension?.offset || [0, 0], scale = extension?.scale || [1, 1], rotation = Number(extension?.rotation || 0);
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  return {
    texCoord: Number(extension?.texCoord ?? info?.texCoord ?? 0),
    uvTransform: [scale[0] * cos, -scale[1] * sin, offset[0], scale[0] * sin, scale[1] * cos, offset[1]]
  };
}
function imageSize(bytes) {
  if (bytes.length >= 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }
  return { width: null, height: null };
}

/**
 * Independent glTF 2.0 GLB ingestion into the PGEI-owned Scene/Asset/Geometry/
 * Material cores. No Three.js package, Object3D, BufferGeometry or Texture type
 * is imported or retained. Unsupported required extensions and animated/skinned
 * runtime features fail closed instead of producing an incomplete scene.
 */
export async function loadPStudioGLB(core, input, options = {}) {
  if (!core?.scene || !core?.assets || !core?.geometry || !core?.materials) throw new TypeError("A composed PGEI Graphics Core is required.");
  const container = parseContainer(input);
  const json = container.json;
  const sceneId = assertId(options.sceneId || "gltf.scene", "PGEI scene id");
  const sourceSceneIndex = Number(json.scene ?? 0);
  const sourceScene = json.scenes?.[sourceSceneIndex];
  if (!sourceScene) throw new Error("glTF default scene does not exist.");
  const created = { scenes: false, geometries: [], materials: [], assets: [] };
  const geometryCache = new Map(), materialCache = new Map(), imageCache = new Map();
  const nodeVisit = new Set(), nodeDone = new Set();
  const textureImporter = options.textureImporter;
  const prefix = "gltf:" + sceneId;

  async function importImage(imageIndex, slot) {
    if (imageCache.has(imageIndex)) return imageCache.get(imageIndex);
    const image = json.images?.[imageIndex];
    if (!image) throw new Error("glTF texture references missing image " + imageIndex + ".");
    let bytes, mimeType = String(image.mimeType || "application/octet-stream");
    if (image.bufferView != null) {
      const view = json.bufferViews?.[image.bufferView];
      if (!view) throw new Error("glTF image references missing bufferView.");
      const slice = viewSlice(container, image.bufferView, 0, view.byteLength);
      bytes = new Uint8Array(slice.view.buffer, slice.view.byteOffset, slice.view.byteLength).slice();
    } else if (typeof image.uri === "string" && typeof options.resolveUri === "function") {
      const resolved = await options.resolveUri(image.uri, Object.freeze({ imageIndex, slot, mimeType }));
      bytes = toBytes(resolved?.bytes ?? resolved);
      mimeType = String(resolved?.mimeType || mimeType);
      bytes = bytes.slice();
    } else {
      throw new Error("glTF external image requires options.resolveUri; image data will not be silently skipped.");
    }
    const id = prefix + ":image:" + imageIndex;
    const dimensions = imageSize(bytes);
    const imported = typeof textureImporter === "function"
      ? await textureImporter(bytes, Object.freeze({ id, imageIndex, slot, mimeType, ...dimensions }))
      : { value: Object.freeze({ encodedBytes: bytes, mimeType, ...dimensions }), estimatedBytes: bytes.byteLength };
    if (!imported || imported.value == null) throw new Error("PGEI textureImporter returned no owned image asset for " + id + ".");
    const descriptor = {
      id, type: "texture-source", mimeType,
      domain: "cpu", estimatedBytes: Number(imported.estimatedBytes ?? bytes.byteLength),
      metadata: { width: dimensions.width || 0, height: dimensions.height || 0, encoding: mimeType }
    };
    core.assets.register(descriptor, imported.value, { dispose: imported.dispose });
    created.assets.push(id);
    imageCache.set(imageIndex, id);
    return id;
  }
  async function textureBinding(info, slot) {
    if (!info) return null;
    const textureIndex = Number(info.index);
    const texture = json.textures?.[textureIndex];
    if (!Number.isSafeInteger(textureIndex) || !texture) throw new Error("glTF material references a missing texture.");
    const imageIndex = texture.source ?? texture.extensions?.KHR_texture_basisu?.source ?? texture.extensions?.EXT_texture_webp?.source;
    if (imageIndex == null) throw new Error("glTF texture uses an unsupported source extension.");
    const assetId = await importImage(Number(imageIndex), slot);
    const sampler = json.samplers?.[texture.sampler] || {};
    const transform = textureTransform(info);
    return {
      assetId, texCoord: transform.texCoord, uvTransform: transform.uvTransform,
      colorSpace: ["baseColor", "emissive", "sheenColor", "specularColor"].includes(slot) ? "srgb" : "linear",
      sampler: gltfSampler(sampler)
    };
  }
  async function importMaterial(materialIndex) {
    if (materialIndex == null) return importDefaultMaterial();
    if (materialCache.has(materialIndex)) return materialCache.get(materialIndex);
    const source = json.materials?.[materialIndex];
    if (!source) throw new Error("glTF references missing material " + materialIndex + ".");
    const id = prefix + ":material:" + materialIndex;
    const pbr = source.pbrMetallicRoughness || {};
    const extensions = source.extensions || {};
    const textures = Object.create(null);
    const bindings = [
      ["baseColor", pbr.baseColorTexture],
      ["metallicRoughness", pbr.metallicRoughnessTexture],
      ["normal", source.normalTexture],
      ["occlusion", source.occlusionTexture],
      ["emissive", source.emissiveTexture],
      ["clearcoat", extensions.KHR_materials_clearcoat?.clearcoatTexture],
      ["clearcoatRoughness", extensions.KHR_materials_clearcoat?.clearcoatRoughnessTexture],
      ["clearcoatNormal", extensions.KHR_materials_clearcoat?.clearcoatNormalTexture],
      ["transmission", extensions.KHR_materials_transmission?.transmissionTexture],
      ["thickness", extensions.KHR_materials_volume?.thicknessTexture],
      ["sheenColor", extensions.KHR_materials_sheen?.sheenColorTexture],
      ["sheenRoughness", extensions.KHR_materials_sheen?.sheenRoughnessTexture],
      ["specular", extensions.KHR_materials_specular?.specularTexture],
      ["specularColor", extensions.KHR_materials_specular?.specularColorTexture],
      ["iridescence", extensions.KHR_materials_iridescence?.iridescenceTexture],
      ["iridescenceThickness", extensions.KHR_materials_iridescence?.iridescenceThicknessTexture]
    ];
    for (const [slot, info] of bindings) {
      const binding = await textureBinding(info, slot);
      if (binding) textures[slot] = binding;
    }
    const clearcoat = extensions.KHR_materials_clearcoat || {};
    const transmission = extensions.KHR_materials_transmission || {};
    const volume = extensions.KHR_materials_volume || {};
    const sheen = extensions.KHR_materials_sheen || {};
    const specular = extensions.KHR_materials_specular || {};
    const iridescence = extensions.KHR_materials_iridescence || {};
    const descriptor = {
      id, name: source.name || id,
      model: extensions.KHR_materials_unlit ? "unlit" : "pbr",
      baseColorFactor: pbr.baseColorFactor || [1, 1, 1, 1],
      metallicFactor: pbr.metallicFactor ?? 1,
      roughnessFactor: pbr.roughnessFactor ?? 1,
      emissiveFactor: source.emissiveFactor || [0, 0, 0],
      emissiveStrength: extensions.KHR_materials_emissive_strength?.emissiveStrength ?? 1,
      normalScale: [Number(source.normalTexture?.scale ?? 1), Number(source.normalTexture?.scale ?? 1)],
      occlusionStrength: source.occlusionTexture?.strength ?? 1,
      alphaMode: source.alphaMode || "OPAQUE",
      alphaCutoff: source.alphaCutoff ?? 0.5,
      doubleSided: source.doubleSided === true,
      clearcoatFactor: clearcoat.clearcoatFactor ?? 0,
      clearcoatRoughnessFactor: clearcoat.clearcoatRoughnessFactor ?? 0,
      transmissionFactor: transmission.transmissionFactor ?? 0,
      thicknessFactor: volume.thicknessFactor ?? 0,
      ior: volume.ior ?? extensions.KHR_materials_ior?.ior ?? 1.5,
      attenuationColor: volume.attenuationColor || [1, 1, 1],
      attenuationDistance: volume.attenuationDistance ?? 1000000,
      specularFactor: specular.specularFactor ?? 1,
      specularColorFactor: specular.specularColorFactor || [1, 1, 1],
      sheenColorFactor: sheen.sheenColorFactor || [0, 0, 0],
      sheenRoughnessFactor: sheen.sheenRoughnessFactor ?? 0,
      iridescenceFactor: iridescence.iridescenceFactor ?? 0,
      iridescenceIor: iridescence.iridescenceIor ?? 1.3,
      iridescenceThicknessRange: iridescence.iridescenceThicknessRange || [100, 400],
      textures,
      extensions: { gltfMaterialIndex: materialIndex }
    };
    core.materials.register(descriptor);
    created.materials.push(id);
    materialCache.set(materialIndex, id);
    return id;
  }
  async function importDefaultMaterial() {
    const key = -1;
    if (materialCache.has(key)) return materialCache.get(key);
    const id = prefix + ":material:default";
    core.materials.register({ id, name: "Default PBR", model: "pbr", baseColorFactor: [1, 1, 1, 1], metallicFactor: 1, roughnessFactor: 1 });
    created.materials.push(id);
    materialCache.set(key, id);
    return id;
  }
  async function importPrimitive(meshIndex, primitiveIndex) {
    const key = meshIndex + ":" + primitiveIndex;
    if (geometryCache.has(key)) return geometryCache.get(key);
    const mesh = json.meshes?.[meshIndex];
    const primitive = mesh?.primitives?.[primitiveIndex];
    if (!primitive) throw new Error("glTF references missing mesh primitive " + key + ".");
    const id = prefix + ":geometry:" + key;
    if (primitive.extensions?.KHR_draco_mesh_compression || primitive.extensions?.EXT_meshopt_compression) {
      throw new Error("Draco/Meshopt-compressed primitives require their independent PGEI decoder adapters.");
    }
    const geometryInput = geometryFromPrimitive(container, primitive, id);
    core.geometry.register(geometryInput);
    created.geometries.push(id);
    const materialId = await importMaterial(primitive.material);
    const value = Object.freeze({ geometryId: id, materialId, weights: Object.freeze([...(mesh.weights || [])]) });
    geometryCache.set(key, value);
    return value;
  }
  function componentForNode(node) {
    const components = Object.create(null);
    if (node.camera != null) {
      const camera = json.cameras?.[node.camera];
      if (!camera) throw new Error("glTF node references missing camera.");
      if (camera.type === "perspective") {
        const perspective = camera.perspective || {};
        components.camera = Object.freeze({ projection: "perspective", fov: Number(perspective.yfov || Math.PI / 3) * 180 / Math.PI, near: Number(perspective.znear || 0.1), far: Number(perspective.zfar || 1000), aspectRatio: perspective.aspectRatio == null ? null : Number(perspective.aspectRatio) });
      } else {
        const orthographic = camera.orthographic || {};
        components.camera = Object.freeze({ projection: "orthographic", left: -Number(orthographic.xmag || 1), right: Number(orthographic.xmag || 1), bottom: -Number(orthographic.ymag || 1), top: Number(orthographic.ymag || 1), near: Number(orthographic.znear || 0.1), far: Number(orthographic.zfar || 1000) });
      }
    }
    const lightIndex = node.extensions?.KHR_lights_punctual?.light;
    if (lightIndex != null) {
      const light = json.extensions?.KHR_lights_punctual?.lights?.[lightIndex];
      if (!light) throw new Error("glTF node references missing punctual light.");
      components.light = Object.freeze({
        type: light.type, color: light.color || [1, 1, 1], intensity: light.intensity ?? 1,
        range: light.range ?? 0, innerConeAngle: light.spot?.innerConeAngle ?? 0,
        outerConeAngle: light.spot?.outerConeAngle ?? Math.PI / 4
      });
    }
    if (Array.isArray(node.weights)) components.morphWeights = Object.freeze([...node.weights]);
    if (node.extensions) components.gltfExtensions = Object.freeze(Object.fromEntries(Object.keys(node.extensions).map(key => [key, true])));
    return components;
  }
  async function visitNode(nodeIndex, parentId = null) {
    if (nodeVisit.has(nodeIndex)) throw new Error("glTF node graph contains a cycle.");
    if (nodeDone.has(nodeIndex)) throw new Error("glTF scene reuses a node under multiple parents.");
    const node = json.nodes?.[nodeIndex];
    if (!node) throw new Error("glTF scene references missing node " + nodeIndex + ".");
    if (node.skin != null) throw new Error("Skinned glTF nodes require the PGEI skeleton/animation runtime.");
    nodeVisit.add(nodeIndex);
    const id = prefix + ":node:" + nodeIndex;
    core.scene.createEntity({
      id, sceneId, name: node.name || id, parentId,
      transform: nodeTransform(node), visible: node.extras?.visible !== false,
      components: componentForNode(node)
    });
    if (node.mesh != null) {
      const mesh = json.meshes?.[node.mesh];
      if (!mesh || !Array.isArray(mesh.primitives)) throw new Error("glTF node references invalid mesh.");
      for (let primitiveIndex = 0; primitiveIndex < mesh.primitives.length; primitiveIndex += 1) {
        const primitive = await importPrimitive(node.mesh, primitiveIndex);
        const primitiveId = id + ":primitive:" + primitiveIndex;
        core.scene.createEntity({
          id: primitiveId, sceneId, parentId: id,
          name: (node.name || "Mesh") + " / Primitive " + primitiveIndex,
          geometryId: primitive.geometryId, materialIds: [primitive.materialId],
          components: { morphWeights: node.weights || primitive.weights }
        });
      }
    }
    for (const childIndex of node.children || []) await visitNode(childIndex, id);
    nodeVisit.delete(nodeIndex);
    nodeDone.add(nodeIndex);
  }
  try {
    core.scene.createScene({
      id: sceneId, name: sourceScene.name || json.asset?.generator || sceneId,
      metadata: { format: "glTF 2.0 GLB", generator: String(json.asset?.generator || "unknown"), version: "2.0" }
    });
    created.scenes = true;
    for (const nodeIndex of sourceScene.nodes || []) await visitNode(nodeIndex, null);
    return Object.freeze({
      sceneId,
      entityCount: core.scene.snapshot(sceneId).entities.length,
      geometryIds: Object.freeze([...created.geometries]),
      materialIds: Object.freeze([...created.materials]),
      assetIds: Object.freeze([...created.assets]),
      sourceSceneIndex
    });
  } catch (error) {
    if (created.scenes) {
      try { core.scene.removeScene(sceneId, { recursive: true }); } catch (_) {}
    }
    for (let i = created.materials.length - 1; i >= 0; i -= 1) {
      try { core.materials.remove(created.materials[i], { force: true }); } catch (_) {}
    }
    for (let i = created.geometries.length - 1; i >= 0; i -= 1) {
      try { core.geometry.remove(created.geometries[i], { force: true }); } catch (_) {}
    }
    for (let i = created.assets.length - 1; i >= 0; i -= 1) {
      try { core.assets.remove(created.assets[i], { force: true, reason: "gltf-load-rollback" }); } catch (_) {}
    }
    throw error;
  }
}

export function inspectPStudioGLB(input) {
  const container = parseContainer(input);
  return Object.freeze({
    byteLength: container.byteLength,
    generator: String(container.json.asset?.generator || "unknown"),
    version: String(container.json.asset?.version || ""),
    sceneCount: (container.json.scenes || []).length,
    nodeCount: (container.json.nodes || []).length,
    meshCount: (container.json.meshes || []).length,
    materialCount: (container.json.materials || []).length,
    accessorCount: (container.json.accessors || []).length,
    imageCount: (container.json.images || []).length,
    extensionsRequired: Object.freeze([...(container.json.extensionsRequired || [])]),
    extensionsUsed: Object.freeze([...(container.json.extensionsUsed || [])])
  });
}
