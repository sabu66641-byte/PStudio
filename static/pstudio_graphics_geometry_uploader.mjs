function alignedBytes(value) {
  if (!ArrayBuffer.isView(value) || value instanceof DataView) throw new TypeError("Geometry upload requires a numeric typed array.");
  const source = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  const byteLength = Math.max(4, Math.ceil(source.byteLength / 4) * 4);
  const output = new Uint8Array(byteLength);
  output.set(source);
  return output;
}
function resourceId(geometryId, revision, semantic) {
  return "pstudio.geometry." + geometryId + "." + revision + "." + semantic;
}

/**
 * Uploads PStudio-owned geometry through Graphics Resource Core. Uploads are
 * deduplicated per geometry revision and hold leases on both CPU geometry and
 * GPU buffers until explicitly released.
 */
export function createPStudioGraphicsGeometryUploader(options = {}) {
  const geometry = options.geometry;
  const resources = options.resources;
  if (!geometry || typeof geometry.get !== "function" || typeof geometry.retain !== "function" || typeof geometry.describe !== "function") {
    throw new TypeError("Geometry Uploader requires PStudio Geometry Core.");
  }
  if (!resources || typeof resources.createGPU !== "function" || typeof resources.retain !== "function" || typeof resources.remove !== "function") {
    throw new TypeError("Geometry Uploader requires PStudio Graphics Resource Core with a GPU backend.");
  }
  const uploads = new Map();
  const pending = new Map();
  let disposed = false;

  function assertLive() {
    if (disposed) throw new Error("PStudio Geometry Uploader is disposed.");
  }
  function keyFor(descriptor) {
    return descriptor.id + "@" + descriptor.revision;
  }
  async function uploadOwned(geometryId, descriptor, geometryLease, key) {
    const payload = geometry.get(geometryId);
    if (!payload || payload.descriptor.revision !== descriptor.revision) {
      geometryLease.release();
      throw new Error("Geometry changed while preparing its GPU upload.");
    }
    const bufferLeases = [];
    const bufferViews = Object.create(null);
    let indexBuffer = null;
    const createdIds = [];
    try {
      for (const [semantic, attribute] of Object.entries(payload.attributes)) {
        if (!attribute.vertexFormat) throw new TypeError("Geometry attribute " + semantic + " must be repacked to a WebGPU-compatible vertex format before upload.");
        const bytes = alignedBytes(attribute.data);
        const id = resourceId(descriptor.id, descriptor.revision, "vertex." + semantic);
        await resources.createGPU({
          id, type: "buffer", domain: "gpu", estimatedBytes: bytes.byteLength,
          usage: ["vertex", "copy-dst"], metadata: { geometryId: descriptor.id, revision: descriptor.revision, semantic }
        }, {
          initialData: bytes,
          getRecoveryData: () => {
            if (geometry.describe(geometryId)?.revision !== descriptor.revision) {
              throw new Error("Geometry source changed before GPU buffer recovery: " + geometryId + "/" + semantic);
            }
            const currentAttribute = geometryLease.getAttribute(semantic);
            if (!currentAttribute) throw new Error("Geometry recovery attribute is unavailable: " + semantic);
            return alignedBytes(currentAttribute);
          }
        });
        createdIds.push(id);
        const lease = resources.retain(id);
        bufferLeases.push(lease);
        bufferViews[semantic] = Object.freeze({
          resourceId: id, get buffer() { return lease.value.handle; }, byteLength: attribute.data.byteLength,
          arrayType: attribute.data.constructor.name, itemSize: attribute.itemSize,
          vertexFormat: attribute.vertexFormat
        });
      }
      if (payload.indices) {
        const bytes = alignedBytes(payload.indices);
        const id = resourceId(descriptor.id, descriptor.revision, "index");
        await resources.createGPU({
          id, type: "buffer", domain: "gpu", estimatedBytes: bytes.byteLength,
          usage: ["index", "copy-dst"], metadata: { geometryId: descriptor.id, revision: descriptor.revision, semantic: "index" }
        }, {
          initialData: bytes,
          getRecoveryData: () => {
            if (geometry.describe(geometryId)?.revision !== descriptor.revision) {
              throw new Error("Geometry index source changed before GPU buffer recovery: " + geometryId);
            }
            const currentIndices = geometryLease.getIndices();
            if (!currentIndices) throw new Error("Geometry index recovery data is unavailable: " + geometryId);
            return alignedBytes(currentIndices);
          }
        });
        createdIds.push(id);
        const lease = resources.retain(id);
        bufferLeases.push(lease);
        indexBuffer = Object.freeze({
          resourceId: id, get buffer() { return lease.value.handle; }, byteLength: payload.indices.byteLength,
          format: payload.indices instanceof Uint32Array ? "uint32" : "uint16"
        });
      }
      const morphTargets = [];
      for (let targetIndex = 0; targetIndex < payload.morphTargets.length; targetIndex += 1) {
        const target = payload.morphTargets[targetIndex];
        const attributes = Object.create(null);
        for (const [semantic, data] of Object.entries(target.attributes)) {
          const bytes = alignedBytes(data);
          const id = resourceId(descriptor.id, descriptor.revision, "morph." + targetIndex + "." + semantic);
          await resources.createGPU({
            id, type: "buffer", domain: "gpu", estimatedBytes: bytes.byteLength,
            usage: ["vertex", "copy-dst"],
            metadata: { geometryId: descriptor.id, revision: descriptor.revision, semantic: "morph." + targetIndex + "." + semantic, morphTarget: target.name }
          }, {
            initialData: bytes,
            getRecoveryData: () => {
              if (geometry.describe(geometryId)?.revision !== descriptor.revision) {
                throw new Error("Geometry morph source changed before GPU buffer recovery: " + geometryId + "/" + targetIndex + "/" + semantic);
              }
              const currentData = geometryLease.getMorphAttribute(targetIndex, semantic);
              if (!currentData) throw new Error("Geometry morph recovery data is unavailable: " + targetIndex + "/" + semantic);
              return alignedBytes(currentData);
            }
          });
          createdIds.push(id);
          const lease = resources.retain(id);
          bufferLeases.push(lease);
          attributes[semantic] = Object.freeze({
            resourceId: id, get buffer() { return lease.value.handle; }, byteLength: data.byteLength,
            arrayType: data.constructor.name
          });
        }
        morphTargets.push(Object.freeze({ name: target.name, attributes: Object.freeze(attributes) }));
      }
      if (disposed) throw new Error("PStudio Geometry Uploader was disposed during upload.");
      const entry = {
        key, geometryLease, bufferLeases, createdIds, refs: 0,
        publicValue: Object.freeze({
          kind: "pstudio-geometry-gpu-upload", geometryId: descriptor.id, revision: descriptor.revision,
          topology: descriptor.topology, vertexCount: descriptor.vertexCount, indexCount: descriptor.indexCount,
          drawRange: descriptor.drawRange, groups: descriptor.groups,
          morphTargetsRelative: descriptor.morphTargetsRelative === true,
          morphTargets: Object.freeze(morphTargets),
          vertexBuffers: Object.freeze(bufferViews), indexBuffer
        })
      };
      uploads.set(key, entry);
      return entry.publicValue;
    } catch (error) {
      for (let i = bufferLeases.length - 1; i >= 0; i -= 1) bufferLeases[i].release();
      for (let i = createdIds.length - 1; i >= 0; i -= 1) {
        try { resources.remove(createdIds[i], { reason: "geometry-upload-rollback" }); } catch (_) {}
      }
      geometryLease.release();
      throw error;
    }
  }
  function upload(geometryId) {
    assertLive();
    const descriptor = geometry.describe(geometryId);
    if (!descriptor) return Promise.reject(new Error("PStudio geometry not found: " + geometryId));
    const key = keyFor(descriptor);
    const cached = uploads.get(key);
    if (cached) return Promise.resolve(cached.publicValue);
    if (pending.has(key)) return pending.get(key);
    const geometryLease = geometry.retain(geometryId);
    const promise = uploadOwned(geometryId, descriptor, geometryLease, key).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }
  function retain(geometryId, revision = null) {
    assertLive();
    let entry = null;
    for (const value of uploads.values()) {
      if (value.publicValue.geometryId === String(geometryId) && (revision == null || value.publicValue.revision === Number(revision))) {
        entry = value;
        break;
      }
    }
    if (!entry) return null;
    entry.refs += 1;
    let released = false;
    return Object.freeze({
      value: entry.publicValue,
      release() {
        if (released) return false;
        released = true;
        entry.refs = Math.max(0, entry.refs - 1);
        return true;
      }
    });
  }
  function release(geometryId, revision = null) {
    assertLive();
    let removed = 0;
    const matches = [...uploads].filter(([, entry]) =>
      entry.publicValue.geometryId === String(geometryId) &&
      (revision == null || entry.publicValue.revision === Number(revision))
    );
    if (matches.some(([, entry]) => entry.refs > 0)) {
      throw new Error("Cannot release geometry GPU buffers while a scene draw list retains them.");
    }
    for (const [key, entry] of matches) {
      uploads.delete(key);
      for (let i = entry.bufferLeases.length - 1; i >= 0; i -= 1) entry.bufferLeases[i].release();
      for (let i = entry.createdIds.length - 1; i >= 0; i -= 1) {
        try { resources.remove(entry.createdIds[i], { reason: "geometry-upload-released" }); } catch (_) {}
      }
      entry.geometryLease.release();
      removed += 1;
    }
    return removed;
  }
  function get(geometryId, revision = null) {
    assertLive();
    for (const entry of uploads.values()) {
      if (entry.publicValue.geometryId === String(geometryId) && (revision == null || entry.publicValue.revision === Number(revision))) return entry.publicValue;
    }
    return null;
  }
  function stats() {
    let bufferCount = 0, geometryLeaseCount = 0, retainedReferenceCount = 0;
    for (const entry of uploads.values()) { bufferCount += entry.bufferLeases.length; geometryLeaseCount += 1; retainedReferenceCount += entry.refs; }
    return Object.freeze({ uploadCount: uploads.size, pendingCount: pending.size, bufferCount, geometryLeaseCount, retainedReferenceCount, disposed });
  }
  function dispose() {
    if (disposed) return false;
    if (pending.size > 0) throw new Error("PStudio Geometry Uploader has uploads in flight.");
    if ([...uploads.values()].some(entry => entry.refs > 0)) throw new Error("PStudio Geometry Uploader has retained scene draw-list leases.");
    for (const entry of [...uploads.values()]) release(entry.publicValue.geometryId, entry.publicValue.revision);
    disposed = true;
    return true;
  }
  return Object.freeze({ kind: "pstudio-graphics-geometry-uploader", upload, get, retain, release, stats, dispose });
}
