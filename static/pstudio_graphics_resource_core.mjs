import { PStudioGraphicsError, createPStudioGraphicsResourceDescriptor } from './pstudio_graphics_contract.mjs';

export function createPStudioGraphicsResourceCore(options = {}) {
  const records = new Map();
  const pending = new Map();
  let backend = options.backend || null;
  const budgets = {
    cpu: Math.max(0, Number(options.cpuBudgetBytes ?? 134217728)),
    gpu: Math.max(0, Number(options.gpuBudgetBytes ?? 134217728))
  };
  const domainBytes = { cpu: 0, gpu: 0 };
  let clock = 0, evictedCount = 0, disposeErrors = 0, disposed = false;
  function assertLive() {
    if (disposed) throw new PStudioGraphicsError('Graphics Resource Core is disposed.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_CORE_DISPOSED' });
  }
  function getRecord(id) { return records.get(String(id || '').trim()) || null; }
  function total(domain) { return domainBytes[domain]; }
  function releaseRecord(record, reason) {
    if (record.disposed) return false;
    record.disposed = true;
    try { record.dispose?.(record.value, reason); } catch (_) { disposeErrors += 1; }
    return true;
  }
  function trim(domain, targetBytes = budgets[domain], protectId = null) {
    assertLive();
    if (!['cpu', 'gpu'].includes(domain)) throw new TypeError('Resource domain must be cpu or gpu.');
    const target = Math.max(0, Math.floor(Number(targetBytes) || 0));
    let current = total(domain), removed = 0;
    const candidates = [...records.values()].filter(record => record.descriptor.domain === domain && record.refs === 0 && !record.pinned && record.descriptor.id !== protectId).sort((a, b) => a.lastUsed - b.lastUsed);
    for (const record of candidates) {
      if (current <= target) break;
      if (records.get(record.descriptor.id) !== record) continue;
      records.delete(record.descriptor.id);
      current -= record.descriptor.estimatedBytes;
      domainBytes[domain] = Math.max(0, domainBytes[domain] - record.descriptor.estimatedBytes);
      if (releaseRecord(record, 'budget')) { removed += 1; evictedCount += 1; }
    }
    return removed;
  }
  function register(input, value, config = {}) {
    assertLive();
    const descriptor = createPStudioGraphicsResourceDescriptor(input);
    if (records.has(descriptor.id)) throw new PStudioGraphicsError('Graphics resource already registered: ' + descriptor.id, { code: 'PSTUDIO_GRAPHICS_RESOURCE_DUPLICATE' });
    const defaultDispose = descriptor.domain === 'gpu' && backend?.destroyResource
      ? (resource, reason) => { if (resource?.dispose) resource.dispose(reason); else backend.destroyResource(resource?.handle ?? resource, descriptor); }
      : null;
    const record = { descriptor, value, dispose: config.dispose || defaultDispose, pinned: config.pinned === true, refs: 0, lastUsed: ++clock, disposed: false };
    records.set(descriptor.id, record);
    domainBytes[descriptor.domain] += descriptor.estimatedBytes;
    trim(descriptor.domain, budgets[descriptor.domain], descriptor.id);
    return Object.freeze({ descriptor, value });
  }
  function get(id) {
    assertLive(); const record = getRecord(id);
    if (!record || record.disposed) return null;
    record.lastUsed = ++clock; return record.value;
  }
  function describe(id) { return getRecord(id)?.descriptor || null; }
  function retain(id) {
    assertLive(); const record = getRecord(id);
    if (!record || record.disposed) throw new Error('Graphics resource not found: ' + id);
    record.refs += 1; record.lastUsed = ++clock; let released = false;
    return Object.freeze({ value: record.value, descriptor: record.descriptor, release() {
      if (released || record.disposed) return false; released = true; record.refs = Math.max(0, record.refs - 1); record.lastUsed = ++clock; return true;
    } });
  }
  function remove(id, config = {}) {
    assertLive(); const record = getRecord(id); if (!record) return false;
    if (record.refs > 0 && config.force !== true) throw new PStudioGraphicsError('Cannot remove retained resource: ' + id, { code: 'PSTUDIO_GRAPHICS_RESOURCE_RETAINED' });
    records.delete(record.descriptor.id);
    domainBytes[record.descriptor.domain] = Math.max(0, domainBytes[record.descriptor.domain] - record.descriptor.estimatedBytes);
    releaseRecord(record, config.reason || 'removed'); return true;
  }
  function setBudget(domain, value) {
    assertLive(); const n = Number(value);
    if (!['cpu', 'gpu'].includes(domain) || !Number.isFinite(n) || n < 0) throw new TypeError('A valid CPU or GPU resource budget is required.');
    budgets[domain] = Math.floor(n); return trim(domain, budgets[domain]);
  }
  async function getOrCreate(input, factory, config = {}) {
    assertLive();
    if (typeof factory !== 'function') throw new TypeError('Resource factory must be a function.');
    const descriptor = createPStudioGraphicsResourceDescriptor(input);
    const cached = getRecord(descriptor.id);
    if (cached && !cached.disposed) { cached.lastUsed = ++clock; return cached.value; }
    if (pending.has(descriptor.id)) return pending.get(descriptor.id);
    const promise = (async () => {
      const value = await factory(descriptor);
      if (value == null) throw new PStudioGraphicsError('Resource factory returned no value.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_FACTORY_EMPTY' });
      if (disposed) { try { config.dispose?.(value, 'core-disposed'); } catch (_) {} throw new PStudioGraphicsError('Resource Core was disposed during creation.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_CORE_DISPOSED' }); }
      const existing = getRecord(descriptor.id);
      if (existing && !existing.disposed) { try { config.dispose?.(value, 'duplicate-factory'); } catch (_) {} return existing.value; }
      register(descriptor, value, config); return value;
    })().finally(() => { if (pending.get(descriptor.id) === promise) pending.delete(descriptor.id); });
    pending.set(descriptor.id, promise); return promise;
  }
  function setBackend(nextBackend) {
    assertLive();
    if (nextBackend != null && typeof nextBackend.createResource !== 'function') throw new TypeError('GPU resource backend must implement createResource().');
    backend = nextBackend || null;
    return !!backend;
  }
  async function createGPU(input, config = {}) {
    assertLive();
    if (!backend || typeof backend.createResource !== 'function') throw new PStudioGraphicsError('No GPU resource backend is configured.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_BACKEND_UNAVAILABLE' });
    const descriptor = createPStudioGraphicsResourceDescriptor({ ...input, domain: 'gpu' });
    const creationBackend = backend;
    return getOrCreate(descriptor, async resourceDescriptor => {
      let resourceBackend = creationBackend;
      let native = await creationBackend.createResource(resourceDescriptor, config);
      if (!native) throw new PStudioGraphicsError('GPU backend returned no resource handle.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_EMPTY' });
      let released = false;
      const keepCpuCopy = config.retainCpuCopy === true;
      const copyBytes = data => {
        if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
        if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        return null;
      };
      const initialDataShadow = keepCpuCopy ? copyBytes(config.initialData) : null;
      const writeHistory = keepCpuCopy ? [] : null;
      const destroyWith = (targetBackend, resource, reason) => {
        try {
          if (resource?.dispose) return resource.dispose(reason) !== false;
          return targetBackend?.destroyResource?.(resource?.handle ?? resource, resourceDescriptor) !== false;
        } catch (_) {
          disposeErrors += 1;
          return false;
        }
      };
      const prepareRehydrate = async targetBackend => {
        if (released) throw new PStudioGraphicsError('Cannot restore a disposed GPU resource.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_DISPOSED' });
        if (!targetBackend || typeof targetBackend.createResource !== 'function') {
          throw new PStudioGraphicsError('Replacement backend cannot stage GPU resource creation.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNAVAILABLE' });
        }
        const targetConfig = keepCpuCopy
          ? { ...config, initialData: initialDataShadow ? new Uint8Array(initialDataShadow) : undefined }
          : config;
        const replacement = await targetBackend.createResource(resourceDescriptor, targetConfig);
        if (!replacement) throw new PStudioGraphicsError('GPU resource recreation returned no handle.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_EMPTY' });
        try {
          if (writeHistory?.length) {
            if (typeof targetBackend.writeResource !== 'function') throw new PStudioGraphicsError('Replacement backend cannot replay retained GPU buffer writes.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_WRITE_UNAVAILABLE' });
            for (const write of writeHistory) await targetBackend.writeResource(replacement, new Uint8Array(write.data), write.offset);
          }
        } catch (error) {
          destroyWith(targetBackend, replacement, 'rehydrate-rollback');
          throw error;
        }
        let settled = false;
        return Object.freeze({
          commit() {
            if (settled) return false;
            if (released) { settled = true; destroyWith(targetBackend, replacement, 'rehydrate-after-dispose'); return false; }
            const previousBackend = resourceBackend;
            const previousNative = native;
            resourceBackend = targetBackend;
            native = replacement;
            settled = true;
            destroyWith(previousBackend, previousNative, 'rehydrated');
            return true;
          },
          rollback() {
            if (settled) return false;
            settled = true;
            destroyWith(targetBackend, replacement, 'rehydrate-rollback');
            return true;
          }
        });
      };
      const wrapper = {
        get id() { return resourceDescriptor.id; },
        get descriptor() { return resourceDescriptor; },
        get handle() { return native?.handle ?? native; },
        get view() { return native?.view ?? null; },
        get destroyed() { return released || native?.destroyed === true; },
        write(data, offset = 0) {
          if (released) throw new PStudioGraphicsError('GPU resource is disposed.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_DISPOSED' });
          if (typeof resourceBackend.writeResource !== 'function') throw new PStudioGraphicsError('GPU backend does not support resource writes.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_WRITE_UNAVAILABLE' });
          const result = resourceBackend.writeResource(native, data, offset);
          if (writeHistory) {
            const bytes = copyBytes(data);
            if (bytes) writeHistory.push({ data: bytes, offset });
          }
          return result;
        },
        async prepareRehydrate(targetBackend) {
          return prepareRehydrate(targetBackend);
        },
        async rehydrate() {
          if (released) return false;
          const targetBackend = backend;
          if (typeof targetBackend?.recreateResource !== 'function') {
            throw new PStudioGraphicsError('The active GPU backend cannot recreate resources after device recovery.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNAVAILABLE' });
          }
          const replacement = await targetBackend.recreateResource(resourceDescriptor, native, config);
          if (!replacement) throw new PStudioGraphicsError('GPU resource recreation returned no handle.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_EMPTY' });
          const previousBackend = resourceBackend;
          const previousNative = native;
          resourceBackend = targetBackend;
          native = replacement;
          destroyWith(previousBackend, previousNative, 'rehydrated');
          return true;
        },
        dispose(reason = 'removed') {
          if (released) return false;
          released = true;
          return destroyWith(resourceBackend, native, reason);
        }
      };
      return Object.freeze(wrapper);
    }, { ...config, dispose: value => value?.dispose?.('resource-core') });
  }
  async function prepareRehydrateGPU(targetBackend) {
    assertLive();
    if (!targetBackend || typeof targetBackend.createResource !== 'function') {
      throw new PStudioGraphicsError('A replacement GPU resource backend is required.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_BACKEND_UNAVAILABLE' });
    }
    const targets = [...records.values()].filter(record =>
      record.descriptor.domain === 'gpu' && typeof record.value?.prepareRehydrate === 'function'
    );
    const staged = [];
    try {
      for (const record of targets) {
        staged.push(await record.value.prepareRehydrate(targetBackend));
      }
    } catch (error) {
      for (const transaction of staged.reverse()) transaction.rollback();
      throw error;
    }
    let settled = false;
    return Object.freeze({
      requested: targets.length,
      restored: staged.length,
      commit() {
        if (settled) return false;
        settled = true;
        let committed = 0;
        for (const transaction of staged) if (transaction.commit()) committed += 1;
        return committed;
      },
      rollback() {
        if (settled) return false;
        settled = true;
        for (const transaction of [...staged].reverse()) transaction.rollback();
        return true;
      }
    });
  }
  async function rehydrateGPU() {
    assertLive();
    const targets = [...records.values()].filter(record =>
      record.descriptor.domain === 'gpu' && typeof record.value?.rehydrate === 'function'
    );
    let restored = 0;
    for (const record of targets) if (await record.value.rehydrate()) restored += 1;
    return Object.freeze({ requested: targets.length, restored, unavailable: targets.length - restored });
  }
  function stats() {
    let retainedCount = 0, retainedReferenceCount = 0, pinnedCount = 0;
    for (const record of records.values()) { if (record.refs > 0) { retainedCount += 1; retainedReferenceCount += record.refs; } if (record.pinned) pinnedCount += 1; }
    return Object.freeze({ resourceCount: records.size, pendingCount: pending.size, retainedCount, retainedReferenceCount, pinnedCount, cpuBytes: total('cpu'), gpuBytes: total('gpu'), cpuBudgetBytes: budgets.cpu, gpuBudgetBytes: budgets.gpu, evictedCount, disposeErrors, resources: Object.freeze([...records.values()].map(record => Object.freeze({ id: record.descriptor.id, type: record.descriptor.type, domain: record.descriptor.domain, estimatedBytes: record.descriptor.estimatedBytes, retainCount: record.refs, pinned: record.pinned, lifetime: record.descriptor.lifetime }))) });
  }
  function dispose(config = {}) {
    if (disposed) return false;
    const retained = [...records.values()].filter(record => record.refs > 0);
    if (retained.length && config.force !== true) throw new PStudioGraphicsError('Graphics Resource Core has retained resources.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_CORE_RETAINED', details: { ids: retained.map(record => record.descriptor.id) } });
    disposed = true;
    for (const record of records.values()) releaseRecord(record, 'core-disposed');
    records.clear();
    domainBytes.cpu = 0;
    domainBytes.gpu = 0;
    return true;
  }
  return Object.freeze({ kind: 'pstudio-graphics-resource-core', register, get, describe, retain, remove, trim, setBudget, getOrCreate, setBackend, createGPU, rehydrateGPU, prepareRehydrateGPU, stats, dispose });
}
