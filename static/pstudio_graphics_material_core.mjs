const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const MODELS = new Set(["pbr", "unlit", "toon", "custom"]);
const ALPHA = new Set(["OPAQUE", "MASK", "BLEND"]);
const TEXTURE_SLOTS = new Set([
  "baseColor", "metallicRoughness", "normal", "occlusion", "emissive",
  "clearcoat", "clearcoatRoughness", "clearcoatNormal", "transmission",
  "thickness", "sheenColor", "sheenRoughness", "specular", "specularColor", "metalness", "roughness", "alpha",
  "iridescence", "iridescenceThickness"
]);
const SRGB_SLOTS = new Set(["baseColor", "emissive", "sheenColor", "specularColor"]);

function assertId(value, label) {
  const id = String(value || "").trim();
  if (!ID.test(id)) throw new TypeError(label + " must be a stable 1–128 character identifier.");
  return id;
}
function scalar(value, fallback, label, min = -Infinity, max = Infinity) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number < min || number > max) throw new RangeError(label + " must be finite and in [" + min + ", " + max + "].");
  return number;
}
function vector(value, length, fallback, label, min = -Infinity, max = Infinity) {
  const source = value == null ? fallback : value;
  if ((!Array.isArray(source) && !ArrayBuffer.isView(source)) || source.length !== length) {
    throw new TypeError(label + " must contain exactly " + length + " numbers.");
  }
  return Object.freeze(Array.from(source, (item, index) => scalar(item, 0, label + "[" + index + "]", min, max)));
}
function plainRecord(value, label) {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError(label + " must be a plain record.");
  }
  return value;
}
function normalizeSampler(input = {}) {
  const source = plainRecord(input, "Texture sampler");
  const filter = (value, fallback, label) => {
    const result = String(value ?? fallback).toLowerCase();
    if (!["nearest", "linear"].includes(result)) throw new TypeError(label + " must be nearest or linear.");
    return result;
  };
  const wrap = (value, fallback, label) => {
    const result = String(value ?? fallback).toLowerCase();
    if (!["clamp", "repeat", "mirror-repeat"].includes(result)) throw new TypeError(label + " has an unsupported wrap mode.");
    return result;
  };
  return Object.freeze({
    magFilter: filter(source.magFilter, "linear", "Texture magFilter"),
    minFilter: filter(source.minFilter, "linear", "Texture minFilter"),
    wrapU: wrap(source.wrapU, "repeat", "Texture wrapU"),
    wrapV: wrap(source.wrapV, "repeat", "Texture wrapV"),
    anisotropy: scalar(source.anisotropy, 1, "Texture anisotropy", 1, 16)
  });
}
function normalizeTextures(input) {
  const source = plainRecord(input, "Material textures");
  const textures = Object.create(null);
  for (const [slot, raw] of Object.entries(source).sort(([a], [b]) => a.localeCompare(b))) {
    if (!TEXTURE_SLOTS.has(slot)) throw new TypeError("Unsupported PStudio texture slot: " + slot);
    const value = typeof raw === "string" ? { assetId: raw } : plainRecord(raw, "Texture binding " + slot);
    const assetId = assertId(value.assetId, "Texture asset id");
    const texCoord = Number(value.texCoord ?? 0);
    if (!Number.isSafeInteger(texCoord) || texCoord < 0 || texCoord > 7) throw new RangeError("Texture texCoord must be an integer from 0 to 7.");
    const colorSpace = String(value.colorSpace || (SRGB_SLOTS.has(slot) ? "srgb" : "linear")).toLowerCase();
    if (!["srgb", "linear"].includes(colorSpace)) throw new TypeError("Texture colorSpace must be srgb or linear.");
    const uvTransform = vector(value.uvTransform, 6, [1, 0, 0, 0, 1, 0], "Texture uvTransform");
    textures[slot] = Object.freeze({ assetId, texCoord, colorSpace, uvTransform, sampler: normalizeSampler(value.sampler) });
  }
  return Object.freeze(textures);
}
function normalizeShader(input, model) {
  if (input == null) {
    if (model === "custom") throw new TypeError("Custom materials require registered PStudio vertex and fragment shader ids.");
    return null;
  }
  const source = plainRecord(input, "Material shader");
  const vertexShaderId = assertId(source.vertexShaderId, "Vertex shader id");
  const fragmentShaderId = assertId(source.fragmentShaderId, "Fragment shader id");
  return Object.freeze({
    vertexShaderId, fragmentShaderId,
    vertexEntryPoint: String(source.vertexEntryPoint || "vs_main"),
    fragmentEntryPoint: String(source.fragmentEntryPoint || "fs_main")
  });
}
function normalizeExtensions(input) {
  const source = plainRecord(input, "Material extensions");
  const output = Object.create(null);
  for (const [key, value] of Object.entries(source)) {
    if (!/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(key)) throw new TypeError("Material extension keys must be stable identifiers.");
    if (typeof value === "boolean" || typeof value === "string" || value == null) output[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) output[key] = value;
    else if (Array.isArray(value) && value.length <= 16 && value.every(item => Number.isFinite(Number(item)))) output[key] = Object.freeze(value.map(Number));
    else throw new TypeError("Material extensions must contain finite scalar or short numeric-array values.");
  }
  return Object.freeze(output);
}
function normalizeDescriptor(input = {}, revision = 1) {
  const id = assertId(input.id, "material id");
  const model = String(input.model || "pbr").toLowerCase();
  if (!MODELS.has(model)) throw new TypeError("Unsupported PStudio material model: " + model);
  const alphaMode = String(input.alphaMode || "OPAQUE").toUpperCase();
  if (!ALPHA.has(alphaMode)) throw new TypeError("Material alphaMode must be OPAQUE, MASK or BLEND.");
  const descriptor = {
    id, revision, name: String(input.name || id), model,
    baseColorFactor: vector(input.baseColorFactor, 4, [1, 1, 1, 1], "Material baseColorFactor", 0, 1),
    metallicFactor: scalar(input.metallicFactor, 1, "Material metallicFactor", 0, 1),
    roughnessFactor: scalar(input.roughnessFactor, 1, "Material roughnessFactor", 0, 1),
    emissiveFactor: vector(input.emissiveFactor, 3, [0, 0, 0], "Material emissiveFactor", 0, 1000000),
    emissiveStrength: scalar(input.emissiveStrength, 1, "Material emissiveStrength", 0, 1000000),
    normalScale: vector(input.normalScale, 2, [1, 1], "Material normalScale", -100, 100),
    occlusionStrength: scalar(input.occlusionStrength, 1, "Material occlusionStrength", 0, 1),
    alphaMode, alphaCutoff: scalar(input.alphaCutoff, 0.5, "Material alphaCutoff", 0, 1),
    doubleSided: input.doubleSided === true,
    clearcoatFactor: scalar(input.clearcoatFactor, 0, "Material clearcoatFactor", 0, 1),
    clearcoatRoughnessFactor: scalar(input.clearcoatRoughnessFactor, 0, "Material clearcoatRoughnessFactor", 0, 1),
    clearcoatNormalScale: scalar(input.clearcoatNormalScale, 1, "Material clearcoatNormalScale", 0, 16),
    transmissionFactor: scalar(input.transmissionFactor, 0, "Material transmissionFactor", 0, 1),
    thicknessFactor: scalar(input.thicknessFactor, 0, "Material thicknessFactor", 0, 1000000),
    ior: scalar(input.ior, 1.5, "Material ior", 1, 2.5),
    attenuationColor: vector(input.attenuationColor, 3, [1, 1, 1], "Material attenuationColor", 0, 1),
    attenuationDistance: scalar(input.attenuationDistance, 1000000, "Material attenuationDistance", 0.000001, 1000000000),
    specularFactor: scalar(input.specularFactor, 1, "Material specularFactor", 0, 1),
    specularColorFactor: vector(input.specularColorFactor, 3, [1, 1, 1], "Material specularColorFactor", 0, 1),
    sheenColorFactor: vector(input.sheenColorFactor, 3, [0, 0, 0], "Material sheenColorFactor", 0, 1),
    sheenRoughnessFactor: scalar(input.sheenRoughnessFactor, 0, "Material sheenRoughnessFactor", 0, 1),
    iridescenceFactor: scalar(input.iridescenceFactor, 0, "Material iridescenceFactor", 0, 1),
    iridescenceIor: scalar(input.iridescenceIor, 1.3, "Material iridescenceIor", 1, 2.5),
    iridescenceThicknessRange: vector(input.iridescenceThicknessRange, 2, [100, 400], "Material iridescenceThicknessRange", 0, 10000),
    textures: normalizeTextures(input.textures),
    shader: normalizeShader(input.shader, model),
    extensions: normalizeExtensions(input.extensions)
  };
  return Object.freeze(descriptor);
}
function acquireTextureLeases(descriptor, assets) {
  const leases = [];
  try {
    for (const [slot, binding] of Object.entries(descriptor.textures)) {
      if (!assets || typeof assets.retain !== "function" || typeof assets.describe !== "function") {
        throw new Error("Material texture bindings require a PStudio Asset Core.");
      }
      const asset = assets.describe(binding.assetId);
      if (!asset) throw new Error("Material texture asset is not registered: " + binding.assetId);
      leases.push(assets.retain(binding.assetId));
    }
    return leases;
  } catch (error) {
    for (let i = leases.length - 1; i >= 0; i -= 1) leases[i].release();
    throw error;
  }
}
function releaseLeases(leases) {
  for (let i = leases.length - 1; i >= 0; i -= 1) leases[i].release();
}

/**
 * PStudio-owned material descriptors. Texture references are retained through
 * Asset Core leases; no renderer/vendor material object crosses this boundary.
 */
export function createPStudioGraphicsMaterialCore(options = {}) {
  const records = new Map();
  const assets = options.assets || null;
  let revision = 0, disposed = false;

  function assertLive() {
    if (disposed) throw new Error("PStudio Graphics Material Core is disposed.");
  }
  function register(input = {}) {
    assertLive();
    const descriptor = normalizeDescriptor(input, ++revision);
    if (records.has(descriptor.id)) throw new Error("PStudio material already exists: " + descriptor.id);
    const leases = acquireTextureLeases(descriptor, assets);
    records.set(descriptor.id, { descriptor, leases, refs: 0 });
    return descriptor;
  }
  function describe(id) {
    assertLive();
    return records.get(String(id || ""))?.descriptor || null;
  }
  function get(id) {
    return describe(id);
  }
  function retain(id) {
    assertLive();
    const record = records.get(String(id || ""));
    if (!record) throw new Error("PStudio material not found: " + id);
    record.refs += 1;
    let released = false;
    return Object.freeze({
      descriptor: record.descriptor,
      release() {
        if (released) return false;
        released = true;
        record.refs = Math.max(0, record.refs - 1);
        return true;
      }
    });
  }
  function update(id, patch = {}) {
    assertLive();
    const record = records.get(String(id || ""));
    if (!record) throw new Error("PStudio material not found: " + id);
    if (record.refs > 0) throw new Error("Cannot update a retained material; wait for active scene submissions to release it: " + id);
    const nextDescriptor = normalizeDescriptor({ ...record.descriptor, ...plainRecord(patch, "Material update"), id: record.descriptor.id }, ++revision);
    const nextLeases = acquireTextureLeases(nextDescriptor, assets);
    const previousLeases = record.leases;
    record.descriptor = nextDescriptor;
    record.leases = nextLeases;
    releaseLeases(previousLeases);
    return nextDescriptor;
  }
  function remove(id, config = {}) {
    assertLive();
    const record = records.get(String(id || ""));
    if (!record) return false;
    if (record.refs > 0 && config.force !== true) throw new Error("Cannot remove retained material: " + id);
    records.delete(record.descriptor.id);
    releaseLeases(record.leases);
    return true;
  }
  function packUniforms(id) {
    const material = describe(id);
    if (!material) throw new Error("PStudio material not found: " + id);
    // Stable 40-float ABI for the PGEI material uniform block (160 bytes).
    const output = new Float32Array(40);
    output.set(material.baseColorFactor, 0);
    output.set(material.emissiveFactor, 4);
    output[7] = material.emissiveStrength;
    output[8] = material.metallicFactor;
    output[9] = material.roughnessFactor;
    output[10] = material.normalScale[0];
    output[11] = material.normalScale[1];
    output[12] = material.occlusionStrength;
    output[13] = material.alphaCutoff;
    output[14] = material.clearcoatFactor;
    output[15] = material.clearcoatRoughnessFactor;
    output[16] = material.transmissionFactor;
    output[17] = material.thicknessFactor;
    output[18] = material.ior;
    output[19] = material.specularFactor;
    output.set(material.specularColorFactor, 20);
    output.set(material.attenuationColor, 23);
    output[26] = material.attenuationDistance;
    output.set(material.sheenColorFactor, 27);
    output[30] = material.sheenRoughnessFactor;
    output[31] = material.alphaMode === "BLEND" ? 2 : material.alphaMode === "MASK" ? 1 : 0;
    output[32] = material.doubleSided ? 1 : 0;
    output[33] = material.iridescenceFactor;
    output[34] = material.iridescenceIor;
    output[35] = material.iridescenceThicknessRange[0];
    output[36] = material.iridescenceThicknessRange[1];
    output[37] = material.clearcoatNormalScale;
    return output;
  }
  function stats() {
    let retainedCount = 0, textureBindingCount = 0, textureLeaseCount = 0;
    for (const record of records.values()) {
      if (record.refs > 0) retainedCount += 1;
      textureBindingCount += Object.keys(record.descriptor.textures).length;
      textureLeaseCount += record.leases.length;
    }
    return Object.freeze({ materialCount: records.size, retainedCount, textureBindingCount, textureLeaseCount, disposed });
  }
  function dispose(config = {}) {
    if (disposed) return false;
    if (stats().retainedCount > 0 && config.force !== true) throw new Error("PStudio Material Core has retained material leases.");
    for (const record of records.values()) releaseLeases(record.leases);
    records.clear();
    disposed = true;
    return true;
  }
  return Object.freeze({
    kind: "pstudio-graphics-material-core", register, get, describe, retain,
    update, remove, packUniforms, stats, dispose
  });
}
