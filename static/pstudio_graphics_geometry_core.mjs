const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const TOPOLOGIES = new Set(["triangle-list", "triangle-strip", "line-list", "line-strip", "point-list"]);
const ARRAY_CTORS = new Set([Float32Array, Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array]);
const GPU_VERTEX_FORMATS = new Set(["float32", "float32x2", "float32x3", "float32x4", "uint32", "uint32x2", "uint32x3", "uint32x4", "sint32", "sint32x2", "sint32x3", "sint32x4", "uint16", "uint16x2", "uint16x4", "sint16", "sint16x2", "sint16x4", "unorm16x2", "unorm16x4", "snorm16x2", "snorm16x4", "uint8x2", "uint8x4", "sint8x2", "sint8x4", "unorm8x2", "unorm8x4", "snorm8x2", "snorm8x4"]);

function assertId(value, label) {
  const id = String(value || "").trim();
  if (!ID.test(id)) throw new TypeError(label + " must be a stable 1–128 character identifier.");
  return id;
}
function copyTypedArray(value, label) {
  if (!ArrayBuffer.isView(value) || value instanceof DataView || !ARRAY_CTORS.has(value.constructor)) {
    throw new TypeError(label + " must be a supported numeric typed array.");
  }
  const output = new value.constructor(value);
  if (output instanceof Float32Array) {
    for (let i = 0; i < output.length; i += 1) if (!Number.isFinite(output[i])) throw new TypeError(label + " contains a non-finite value at index " + i + ".");
  }
  return output;
}
function finiteInteger(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new RangeError(label + " must be an integer in [" + min + ", " + max + "].");
  return number;
}
function inferVertexFormat(data, itemSize, normalized) {
  const name = data.constructor.name;
  const suffix = itemSize === 1 ? "" : "x" + itemSize;
  if (data instanceof Float32Array) return "float32" + suffix;
  if (data instanceof Uint32Array) return "uint32" + suffix;
  if (data instanceof Int32Array) return "sint32" + suffix;
  if (data instanceof Uint16Array) return (normalized ? "unorm16" : "uint16") + suffix;
  if (data instanceof Int16Array) return (normalized ? "snorm16" : "sint16") + suffix;
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) return (normalized ? "unorm8" : "uint8") + suffix;
  if (data instanceof Int8Array) return (normalized ? "snorm8" : "sint8") + suffix;
  return null;
}
function normalizeAttribute(name, input) {
  const source = ArrayBuffer.isView(input) ? { data: input, itemSize: name === "position" || name === "normal" ? 3 : 1 } : input;
  if (!source || typeof source !== "object") throw new TypeError("Geometry attribute " + name + " must contain typed-array data.");
  const data = copyTypedArray(source.data, "Geometry attribute " + name);
  const itemSize = finiteInteger(source.itemSize ?? (name === "position" ? 3 : 1), "Geometry attribute itemSize", 1, 4);
  if (data.length === 0 || data.length % itemSize !== 0) throw new RangeError("Geometry attribute " + name + " length must be a non-zero multiple of itemSize.");
  const normalized = source.normalized === true;
  const inferred = inferVertexFormat(data, itemSize, normalized);
  if (source.vertexFormat != null) {
    const requested = String(source.vertexFormat);
    if (!GPU_VERTEX_FORMATS.has(requested)) {
      throw new TypeError("Geometry attribute " + name + " has an unsupported WebGPU vertex format.");
    }
    if (requested !== inferred) {
      throw new TypeError("Geometry attribute " + name + " vertex format does not match its typed-array storage and itemSize.");
    }
  }
  const vertexFormat = inferred != null && GPU_VERTEX_FORMATS.has(inferred) ? inferred : null;
  return Object.freeze({ data, itemSize, count: data.length / itemSize, normalized, vertexFormat, gpuCompatible: vertexFormat != null });
}
function normalizeAttributes(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Geometry attributes must be a record.");
  const attributes = Object.create(null);
  for (const name of Object.keys(input).sort()) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)) throw new TypeError("Geometry attribute names must be stable semantic identifiers.");
    attributes[name] = normalizeAttribute(name, input[name]);
  }
  if (!attributes.position) throw new TypeError("Geometry requires a position attribute.");
  if (!(attributes.position.data instanceof Float32Array) || attributes.position.itemSize !== 3) {
    throw new TypeError("Geometry position must use Float32Array with itemSize 3.");
  }
  const vertexCount = attributes.position.count;
  for (const [name, attribute] of Object.entries(attributes)) {
    if (attribute.count !== vertexCount) throw new RangeError("Geometry attribute " + name + " has a different vertex count.");
  }
  if (attributes.normal && attributes.normal.itemSize !== 3) throw new TypeError("Geometry normal must use itemSize 3.");
  if (attributes.uv && attributes.uv.itemSize !== 2) throw new TypeError("Geometry uv must use itemSize 2.");
  if (attributes.uv2 && attributes.uv2.itemSize !== 2) throw new TypeError("Geometry uv2 must use itemSize 2.");
  if (attributes.tangent && attributes.tangent.itemSize !== 4) throw new TypeError("Geometry tangent must use itemSize 4.");
  if (!!attributes.joints0 !== !!attributes.weights0) throw new TypeError("Geometry joints0 and weights0 must be provided together.");
  return { attributes, vertexCount };
}
function normalizeIndices(value, vertexCount) {
  if (value == null) return null;
  const indices = copyTypedArray(value, "Geometry indices");
  if (!(indices instanceof Uint16Array) && !(indices instanceof Uint32Array)) {
    throw new TypeError("Geometry indices must use Uint16Array or Uint32Array.");
  }
  for (let i = 0; i < indices.length; i += 1) {
    if (indices[i] >= vertexCount) throw new RangeError("Geometry index " + i + " references a vertex outside the geometry.");
  }
  return indices;
}
function normalizeRange(input, total, label) {
  const start = finiteInteger(input?.start ?? 0, label + " start", 0, total);
  const count = finiteInteger(input?.count ?? total - start, label + " count", 0, total);
  if (start + count > total) throw new RangeError(label + " exceeds the available draw elements.");
  return Object.freeze({ start, count });
}
function normalizeGroups(input, range) {
  const groups = input == null ? [{ start: range.start, count: range.count, materialSlot: 0 }] : input;
  if (!Array.isArray(groups)) throw new TypeError("Geometry groups must be an array.");
  if (groups.length === 0) throw new RangeError("Geometry must contain at least one draw group.");
  const normalized = groups.map((group, index) => {
    const start = finiteInteger(group?.start ?? 0, "Geometry group start", 0);
    const count = finiteInteger(group?.count, "Geometry group count", 1);
    const materialSlot = finiteInteger(group?.materialSlot ?? 0, "Geometry group materialSlot", 0, 65535);
    if (start < range.start || start + count > range.start + range.count) throw new RangeError("Geometry group " + index + " must be contained by the draw range.");
    return Object.freeze({ start, count, materialSlot });
  }).sort((a, b) => a.start - b.start || a.materialSlot - b.materialSlot);
  for (let i = 1; i < normalized.length; i += 1) {
    if (normalized[i].start < normalized[i - 1].start + normalized[i - 1].count) throw new RangeError("Geometry groups cannot overlap.");
  }
  return Object.freeze(normalized);
}
function bounds(position) {
  const data = position.data;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < data.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], data[i + axis]);
      max[axis] = Math.max(max[axis], data[i + axis]);
    }
  }
  const center = min.map((value, axis) => (value + max[axis]) * 0.5);
  let radiusSquared = 0;
  for (let i = 0; i < data.length; i += 3) {
    const dx = data[i] - center[0], dy = data[i + 1] - center[1], dz = data[i + 2] - center[2];
    radiusSquared = Math.max(radiusSquared, dx * dx + dy * dy + dz * dz);
  }
  return Object.freeze({
    min: Object.freeze(min), max: Object.freeze(max),
    sphere: Object.freeze({ center: Object.freeze(center), radius: Math.sqrt(radiusSquared) })
  });
}
function normalizeMorphTargets(input, attributes, vertexCount) {
  if (input == null) return Object.freeze([]);
  if (!Array.isArray(input)) throw new TypeError("Geometry morphTargets must be an array.");
  return Object.freeze(input.map((target, index) => {
    const name = String(target?.name || "morph." + index);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(name)) throw new TypeError("Morph target name is invalid.");
    const targetAttributes = Object.create(null);
    for (const semantic of ["position", "normal", "tangent"]) {
      if (target?.attributes?.[semantic] == null) continue;
      if (!attributes[semantic]) throw new TypeError("Morph target " + name + " has " + semantic + " data but the base geometry does not.");
      const data = copyTypedArray(target.attributes[semantic], "Morph target " + name + " " + semantic);
      if (data.length !== vertexCount * attributes[semantic].itemSize) throw new RangeError("Morph target " + name + " " + semantic + " length does not match the base geometry.");
      targetAttributes[semantic] = data;
    }
    if (!targetAttributes.position && !targetAttributes.normal && !targetAttributes.tangent) throw new TypeError("Morph target " + name + " has no supported attributes.");
    return Object.freeze({ name, attributes: targetAttributes });
  }));
}
function clonePayload(record, includeData) {
  const attributes = Object.create(null);
  for (const [name, attribute] of Object.entries(record.attributes)) {
    attributes[name] = Object.freeze({
      itemSize: attribute.itemSize, count: attribute.count, normalized: attribute.normalized,
      vertexFormat: attribute.vertexFormat, gpuCompatible: attribute.gpuCompatible,
      data: includeData ? new attribute.data.constructor(attribute.data) : null
    });
  }
  const morphTargets = record.morphTargets.map(target => {
    const values = Object.create(null);
    for (const [name, data] of Object.entries(target.attributes)) values[name] = includeData ? new data.constructor(data) : null;
    return Object.freeze({ name: target.name, attributes: Object.freeze(values) });
  });
  return Object.freeze({
    descriptor: record.descriptor,
    attributes: Object.freeze(attributes),
    indices: includeData && record.indices ? new record.indices.constructor(record.indices) : null,
    morphTargets: Object.freeze(morphTargets)
  });
}
function normalizeGeometry(input = {}, revision = 1) {
  const id = assertId(input.id, "geometry id");
  const topology = String(input.topology || "triangle-list").toLowerCase();
  if (!TOPOLOGIES.has(topology)) throw new TypeError("Unsupported geometry topology: " + topology);
  const normalized = normalizeAttributes(input.attributes || {});
  const indices = normalizeIndices(input.indices, normalized.vertexCount);
  const elementCount = indices ? indices.length : normalized.vertexCount;
  const drawRange = normalizeRange(input.drawRange, elementCount, "Geometry drawRange");
  if (drawRange.count === 0) throw new RangeError("Geometry drawRange must contain at least one draw element.");
  if (topology === "triangle-list" && drawRange.count % 3 !== 0) throw new RangeError("Triangle-list draw count must be divisible by 3.");
  if (topology === "line-list" && drawRange.count % 2 !== 0) throw new RangeError("Line-list draw count must be divisible by 2.");
  if (topology === "triangle-strip" && drawRange.count < 3) throw new RangeError("Triangle-strip draw count must be at least 3.");
  if (topology === "line-strip" && drawRange.count < 2) throw new RangeError("Line-strip draw count must be at least 2.");
  const groups = normalizeGroups(input.groups, drawRange);
  const morphTargets = normalizeMorphTargets(input.morphTargets, normalized.attributes, normalized.vertexCount);
  const attributeDescriptors = Object.create(null);
  let estimatedBytes = indices?.byteLength || 0;
  for (const [name, attribute] of Object.entries(normalized.attributes)) {
    estimatedBytes += attribute.data.byteLength;
    attributeDescriptors[name] = Object.freeze({
      itemSize: attribute.itemSize, count: attribute.count, normalized: attribute.normalized,
      vertexFormat: attribute.vertexFormat, gpuCompatible: attribute.gpuCompatible, byteLength: attribute.data.byteLength,
      arrayType: attribute.data.constructor.name
    });
  }
  for (const target of morphTargets) for (const data of Object.values(target.attributes)) estimatedBytes += data.byteLength;
  const descriptor = Object.freeze({
    id, revision, topology, vertexCount: normalized.vertexCount, indexCount: indices?.length || 0,
    indexed: !!indices, drawRange, groups, attributes: Object.freeze(attributeDescriptors),
    morphTargetCount: morphTargets.length, morphTargetsRelative: input.morphTargetsRelative === true, bounds: bounds(normalized.attributes.position),
    estimatedBytes
  });
  return { id, descriptor, attributes: normalized.attributes, indices, morphTargets, refs: 0 };
}

/**
 * PStudio-owned CPU geometry store. Input arrays are copied on ingress and egress,
 * so callers cannot mutate registered geometry or invalidate bounds/cache metadata.
 */
export function createPStudioGraphicsGeometryCore(options = {}) {
  const records = new Map();
  const maxGeometries = Math.max(1, Math.min(1000000, Math.floor(Number(options.maxGeometries) || 100000)));
  let revision = 0, disposed = false;

  function assertLive() {
    if (disposed) throw new Error("PStudio Graphics Geometry Core is disposed.");
  }
  function register(input = {}) {
    assertLive();
    const id = assertId(input.id, "geometry id");
    if (records.has(id)) throw new Error("PStudio geometry already exists: " + id);
    if (records.size >= maxGeometries) throw new RangeError("PStudio geometry limit has been reached.");
    const record = normalizeGeometry(input, ++revision);
    records.set(id, record);
    return record.descriptor;
  }
  function describe(id) {
    assertLive();
    return records.get(String(id || ""))?.descriptor || null;
  }
  function get(id) {
    assertLive();
    const record = records.get(String(id || ""));
    return record ? clonePayload(record, true) : null;
  }
  function retain(id) {
    assertLive();
    const record = records.get(String(id || ""));
    if (!record) throw new Error("PStudio geometry not found: " + id);
    record.refs += 1;
    let released = false;
    return Object.freeze({
      descriptor: record.descriptor,
      getAttribute(name) {
        if (released) throw new Error("Geometry lease has been released.");
        const attribute = record.attributes[String(name || "")];
        return attribute ? new attribute.data.constructor(attribute.data) : null;
      },
      getIndices() {
        if (released) throw new Error("Geometry lease has been released.");
        return record.indices ? new record.indices.constructor(record.indices) : null;
      },
      getMorphAttribute(targetIndex, semantic) {
        if (released) throw new Error("Geometry lease has been released.");
        const attribute = record.morphTargets[Number(targetIndex)]?.attributes?.[String(semantic || "")];
        return attribute ? new attribute.constructor(attribute) : null;
      },
      release() {
        if (released) return false;
        released = true;
        record.refs = Math.max(0, record.refs - 1);
        return true;
      }
    });
  }
  function remove(id, config = {}) {
    assertLive();
    const record = records.get(String(id || ""));
    if (!record) return false;
    if (record.refs > 0 && config.force !== true) throw new Error("Cannot remove retained geometry: " + id);
    records.delete(record.id);
    return true;
  }
  function stats() {
    let retainedCount = 0, retainedReferenceCount = 0, estimatedBytes = 0;
    for (const record of records.values()) {
      if (record.refs > 0) { retainedCount += 1; retainedReferenceCount += record.refs; }
      estimatedBytes += record.descriptor.estimatedBytes;
    }
    return Object.freeze({ geometryCount: records.size, retainedCount, retainedReferenceCount, estimatedBytes, disposed });
  }
  function dispose(config = {}) {
    if (disposed) return false;
    if (stats().retainedCount > 0 && config.force !== true) throw new Error("PStudio Geometry Core has retained geometry leases.");
    records.clear();
    disposed = true;
    return true;
  }
  return Object.freeze({ kind: "pstudio-graphics-geometry-core", register, describe, get, retain, remove, stats, dispose });
}
