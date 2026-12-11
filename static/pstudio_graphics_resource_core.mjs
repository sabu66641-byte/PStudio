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
  let cpuShadowBytes = 0;
  let clock = 0, evictedCount = 0, disposeErrors = 0, disposed = false, rehydrateInProgress = false;
  function assertLive() {
    if (disposed) throw new PStudioGraphicsError('Graphics Resource Core is disposed.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_CORE_DISPOSED' });
  }
  function assertMutable() {
    assertLive();
    if (rehydrateInProgress) throw new PStudioGraphicsError('GPU resource mutations are paused during staged recovery.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_RECOVERY_BUSY' });
  }
  function getRecord(id) { return records.get(String(id || '').trim()) || null; }
  function total(domain) { return domainBytes[domain] + (domain === 'cpu' ? cpuShadowBytes : 0); }
  function reserveCpuShadow(bytes) {
    const amount = Math.floor(Number(bytes));
    if (!Number.isSafeInteger(amount) || amount < 0) throw new TypeError('CPU recovery-shadow bytes must be a non-negative safe integer.');
    if (!amount) return () => false;
    if (amount > budgets.cpu) throw new PStudioGraphicsError('CPU recovery shadow exceeds the configured CPU budget.', {
      code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET',
      details: { bytes: amount, budgetBytes: budgets.cpu }
    });
    if (total('cpu') + amount > budgets.cpu) {
      const required = total('cpu') + amount - budgets.cpu;
      const evictable = [...records.values()]
        .filter(record => record.descriptor.domain === 'cpu' && record.refs === 0 && !record.pinned)
        .reduce((sum, record) => sum + record.descriptor.estimatedBytes, 0);
      if (evictable < required) {
        throw new PStudioGraphicsError('CPU recovery shadow cannot be admitted without evicting retained or pinned resources.', {
          code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET',
          details: { bytes: amount, usedBytes: total('cpu'), budgetBytes: budgets.cpu, evictableBytes: evictable }
        });
      }
      trim('cpu', budgets.cpu - amount);
    }
    if (total('cpu') + amount > budgets.cpu) {
      throw new PStudioGraphicsError('CPU recovery shadow could not fit within the configured CPU budget.', {
        code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET',
        details: { bytes: amount, usedBytes: total('cpu'), budgetBytes: budgets.cpu }
      });
    }
    cpuShadowBytes += amount;
    let released = false;
    return () => {
      if (released) return false;
      released = true;
      cpuShadowBytes = Math.max(0, cpuShadowBytes - amount);
      return true;
    };
  }
  function releaseRecord(record, reason) {
    if (record.disposed) return false;
    record.disposed = true;
    try { record.dispose?.(record.value, reason); } catch (_) { disposeErrors += 1; }
    return true;
  }
  function trim(domain, targetBytes = budgets[domain], protectId = null) {
    assertMutable();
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
    assertMutable();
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
    assertMutable(); const record = getRecord(id); if (!record) return false;
    if (record.refs > 0 && config.force !== true) throw new PStudioGraphicsError('Cannot remove retained resource: ' + id, { code: 'PSTUDIO_GRAPHICS_RESOURCE_RETAINED' });
    records.delete(record.descriptor.id);
    domainBytes[record.descriptor.domain] = Math.max(0, domainBytes[record.descriptor.domain] - record.descriptor.estimatedBytes);
    releaseRecord(record, config.reason || 'removed'); return true;
  }
  function setBudget(domain, value) {
    assertMutable(); const n = Number(value);
    if (!['cpu', 'gpu'].includes(domain) || !Number.isFinite(n) || n < 0) throw new TypeError('A valid CPU or GPU resource budget is required.');
    budgets[domain] = Math.floor(n); return trim(domain, budgets[domain]);
  }
  async function getOrCreate(input, factory, config = {}) {
    assertMutable();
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
    assertMutable();
    if (nextBackend != null && typeof nextBackend.createResource !== 'function') throw new TypeError('GPU resource backend must implement createResource().');
    backend = nextBackend || null;
    return !!backend;
  }
  async function createGPU(input, config = {}) {
    assertMutable();
    if (!backend || typeof backend.createResource !== 'function') throw new PStudioGraphicsError('No GPU resource backend is configured.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_BACKEND_UNAVAILABLE' });
    const descriptor = createPStudioGraphicsResourceDescriptor({ ...input, domain: 'gpu' });
    const creationBackend = backend;
    return getOrCreate(descriptor, async resourceDescriptor => {
      const keepCpuCopy = config.retainCpuCopy === true;
      const recoveryDataProvider = typeof config.getRecoveryData === 'function' ? config.getRecoveryData : null;
      const inputData = config.initialData;
      const initialDataWasProvided = inputData !== undefined && inputData !== null;
      const byteLengthOf = data => data instanceof ArrayBuffer
        ? data.byteLength
        : (ArrayBuffer.isView(data) ? data.byteLength : 0);
      const copyBytes = data => {
        if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
        if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        return null;
      };
      const maxRetainedCpuBytes = Math.max(0, Math.min(
        64 * 1024 * 1024,
        Math.floor(Number(config.maxRetainedCpuBytes ?? 16 * 1024 * 1024) || 0)
      ));
      if (keepCpuCopy && byteLengthOf(inputData) > maxRetainedCpuBytes) {
        throw new PStudioGraphicsError('Initial GPU resource data exceeds its configured CPU recovery-copy budget.', {
          code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET',
          details: { bytes: byteLengthOf(inputData), limitBytes: maxRetainedCpuBytes }
        });
      }

      const initialDataShadowBytes = keepCpuCopy ? byteLengthOf(inputData) : 0;
      const shadowReleases = [];
      if (initialDataShadowBytes) shadowReleases.push(reserveCpuShadow(initialDataShadowBytes));
      let initialDataShadow;
      try {
        initialDataShadow = keepCpuCopy ? copyBytes(inputData) : null;
      } catch (error) {
        for (const release of shadowReleases) release();
        throw error;
      }
      const writeHistory = keepCpuCopy ? [] : null;
      const recoveryDataIncludesWrites = config.recoveryDataIncludesWrites === true;
      let retainedCpuBytes = initialDataShadow?.byteLength || 0;
      let hasUnretainedWrites = false;
      let resourceBackend = creationBackend;
      let released = false;

      // Do not keep a second copy of initialData in the long-lived wrapper unless
      // the caller explicitly opts in. Recovery can instead ask the CPU owner for
      // the authoritative bytes through getRecoveryData().
      const persistedConfig = { ...config };
      delete persistedConfig.initialData;
      delete persistedConfig.getRecoveryData;
      delete persistedConfig.retainCpuCopy;
      delete persistedConfig.maxRetainedCpuBytes;
      let native;
      try {
        native = await creationBackend.createResource(resourceDescriptor, {
          ...persistedConfig,
          initialData: inputData
        });
        if (!native) throw new PStudioGraphicsError('GPU backend returned no resource handle.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_EMPTY' });
      } catch (error) {
        for (const release of shadowReleases) release();
        throw error;
      }

      const destroyWith = (targetBackend, resource, reason) => {
        try {
          if (resource?.dispose) return resource.dispose(reason) !== false;
          return targetBackend?.destroyResource?.(resource?.handle ?? resource, resourceDescriptor) !== false;
        } catch (_) {
          disposeErrors += 1;
          return false;
        }
      };
      const resolveRecoveryInitialData = async () => {
        if (keepCpuCopy) return initialDataShadow ? new Uint8Array(initialDataShadow) : undefined;
        if (recoveryDataProvider) {
          if (hasUnretainedWrites && !recoveryDataIncludesWrites) {
            throw new PStudioGraphicsError('GPU resource has post-creation writes that its recovery-data provider does not declare as authoritative.', {
              code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_RECOVERY_WRITES_UNTRACKED',
              details: { id: resourceDescriptor.id }
            });
          }
          const data = await recoveryDataProvider(resourceDescriptor);
          if (initialDataWasProvided && data == null) {
            throw new PStudioGraphicsError('GPU recovery data provider returned no data for an initialized resource.', {
              code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_RECOVERY_DATA_MISSING'
            });
          }
          return data;
        }
        if (initialDataWasProvided || hasUnretainedWrites) {
          throw new PStudioGraphicsError('GPU resource content cannot be restored because no CPU recovery copy or source provider was configured.', {
            code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_RECOVERY_DATA_UNAVAILABLE',
            details: { id: resourceDescriptor.id }
          });
        }
        return undefined;
      };
      const replayRetainedWrites = async (targetBackend, replacement) => {
        if (!writeHistory?.length) return;
        if (typeof targetBackend.writeResource !== 'function') {
          throw new PStudioGraphicsError('Replacement backend cannot replay retained GPU buffer writes.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_WRITE_UNAVAILABLE' });
        }
        for (const write of writeHistory) await targetBackend.writeResource(replacement, new Uint8Array(write.data), write.offset);
      };
      const prepareRehydrate = async targetBackend => {
        assertLive();
        if (!rehydrateInProgress) throw new PStudioGraphicsError('GPU resource staging is managed by Resource Core.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNMANAGED' });
        if (released) throw new PStudioGraphicsError('Cannot restore a disposed GPU resource.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_DISPOSED' });
        if (!targetBackend || typeof targetBackend.createResource !== 'function') {
          throw new PStudioGraphicsError('Replacement backend cannot stage GPU resource creation.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNAVAILABLE' });
        }
        const initialData = await resolveRecoveryInitialData();
        const replacement = await targetBackend.createResource(resourceDescriptor, {
          ...persistedConfig,
          initialData
        });
        if (!replacement) throw new PStudioGraphicsError('GPU resource recreation returned no handle.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_EMPTY' });
        try {
          await replayRetainedWrites(targetBackend, replacement);
        } catch (error) {
          destroyWith(targetBackend, replacement, 'rehydrate-rollback');
          throw error;
        }
        let settled = false;
        let activated = false;
        let previousBackend = null;
        let previousNative = null;
        return Object.freeze({
          validate() {
            return !settled && !activated && !released && !disposed && rehydrateInProgress;
          },
          activate() {
            if (settled || activated || released || disposed || !rehydrateInProgress) return false;
            previousBackend = resourceBackend;
            previousNative = native;
            resourceBackend = targetBackend;
            native = replacement;
            activated = true;
            return true;
          },
          finalize() {
            if (settled || !activated) return false;
            settled = true;
            // Old-handle disposal is deliberately non-throwing; destroyWith
            // records cleanup failures without invalidating the new active handle.
            destroyWith(previousBackend, previousNative, 'rehydrated');
            previousBackend = null;
            previousNative = null;
            return true;
          },
          commit() {
            if (!this.validate() || !this.activate()) return false;
            return this.finalize();
          },
          rollback() {
            if (settled) return false;
            if (activated) {
              resourceBackend = previousBackend;
              native = previousNative;
              previousBackend = null;
              previousNative = null;
            }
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
          assertMutable();
          if (released) throw new PStudioGraphicsError('GPU resource is disposed.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_DISPOSED' });
          if (typeof resourceBackend.writeResource !== 'function') throw new PStudioGraphicsError('GPU backend does not support resource writes.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_WRITE_UNAVAILABLE' });
          const incomingBytes = writeHistory ? byteLengthOf(data) : 0;
          if (writeHistory && retainedCpuBytes + incomingBytes > maxRetainedCpuBytes) {
            throw new PStudioGraphicsError('GPU resource writes exceed its configured CPU recovery-copy budget.', {
              code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET',
              details: { bytes: retainedCpuBytes + incomingBytes, limitBytes: maxRetainedCpuBytes }
            });
          }
          const bytes = writeHistory ? copyBytes(data) : null;
          const releaseShadow = writeHistory && bytes ? reserveCpuShadow(bytes.byteLength) : null;
          let result;
          try {
            result = resourceBackend.writeResource(native, data, offset);
          } catch (error) {
            releaseShadow?.();
            throw error;
          }
          if (writeHistory && bytes) {
            writeHistory.push({ data: bytes, offset });
            retainedCpuBytes += bytes.byteLength;
            if (releaseShadow) shadowReleases.push(releaseShadow);
          } else if (!writeHistory) {
            hasUnretainedWrites = true;
          }
          return result;
        },
        async prepareRehydrate(targetBackend) {
          return prepareRehydrate(targetBackend);
        },
        async rehydrate() {
          assertMutable();
          if (released) return false;
          const targetBackend = backend;
          if (typeof targetBackend?.recreateResource !== 'function') {
            throw new PStudioGraphicsError('The active GPU backend cannot recreate resources after device recovery.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNAVAILABLE' });
          }
          const initialData = await resolveRecoveryInitialData();
          const replacement = await targetBackend.recreateResource(resourceDescriptor, native, {
            ...persistedConfig,
            initialData
          });
          if (!replacement) throw new PStudioGraphicsError('GPU resource recreation returned no handle.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_EMPTY' });
          try {
            await replayRetainedWrites(targetBackend, replacement);
          } catch (error) {
            destroyWith(targetBackend, replacement, 'rehydrate-rollback');
            throw error;
          }
          const previousBackend = resourceBackend;
          const previousNative = native;
          resourceBackend = targetBackend;
          native = replacement;
          destroyWith(previousBackend, previousNative, 'rehydrated');
          return true;
        },
        dispose(reason = 'removed') {
          assertMutable();
          if (released) return false;
          released = true;
          for (const release of shadowReleases.splice(0)) release();
          return destroyWith(resourceBackend, native, reason);
        }
      };
      return Object.freeze(wrapper);
    }, { ...config, dispose: value => value?.dispose?.('resource-core') });
  }
  async function prepareRehydrateGPU(targetBackend) {
    assertLive();
    if (rehydrateInProgress) throw new PStudioGraphicsError('GPU resource recovery is already in progress.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_RECOVERY_BUSY' });
    if (pending.size > 0) throw new PStudioGraphicsError('Cannot stage GPU recovery while resource factories are still in flight.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_FACTORY_IN_FLIGHT' });
    if (!targetBackend || typeof targetBackend.createResource !== 'function') {
      throw new PStudioGraphicsError('A replacement GPU resource backend is required.', { code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_BACKEND_UNAVAILABLE' });
    }
    const gpuRecords = [...records.values()].filter(record => record.descriptor.domain === 'gpu');
    const unsupported = gpuRecords.filter(record => typeof record.value?.prepareRehydrate !== 'function');
    if (unsupported.length) {
      throw new PStudioGraphicsError('GPU recovery cannot skip resources without a transactional recovery provider.', {
        code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNAVAILABLE',
        details: { resourceIds: unsupported.map(record => record.descriptor.id) }
      });
    }
    rehydrateInProgress = true;
    const targets = gpuRecords;
    const staged = [];
    try {
      for (const record of targets) {
        const transaction = await record.value.prepareRehydrate(targetBackend);
        if (!transaction || typeof transaction.validate !== 'function' ||
            typeof transaction.activate !== 'function' || typeof transaction.finalize !== 'function' ||
            typeof transaction.rollback !== 'function') {
          try { transaction?.rollback?.(); } catch (_) {}
          throw new PStudioGraphicsError('GPU resource recovery provider returned an invalid or non-transactional activation record.', {
            code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_TRANSACTION_INVALID',
            details: { resourceId: record.descriptor.id }
          });
        }
        staged.push(transaction);
      }
    } catch (error) {
      for (const transaction of staged.reverse()) {
        try { transaction.rollback(); } catch (_) {}
      }
      rehydrateInProgress = false;
      throw error;
    }
    let settled = false;
    let activated = false;
    function validate() {
      if (settled) return false;
      for (const transaction of staged) {
        try { if (transaction.validate() !== true) return false; }
        catch (_) { return false; }
      }
      return true;
    }
    function activate() {
      if (settled || activated) return false;
      if (!validate()) {
        const error = new PStudioGraphicsError('A staged GPU resource is no longer valid before activation.', {
          code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_COMMIT_INVALIDATED'
        });
        try {
          for (const transaction of [...staged].reverse()) transaction.rollback();
        } finally {
          settled = true;
          rehydrateInProgress = false;
        }
        throw error;
      }
      try {
        for (let index = 0; index < staged.length; index += 1) {
          if (staged[index].activate() !== true) {
            throw new PStudioGraphicsError('A staged GPU resource refused activation after validation.', {
              code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_COMMIT_FAILED',
              details: { resourceId: targets[index]?.descriptor?.id || null }
            });
          }
        }
        activated = true;
        return true;
      } catch (error) {
        for (const transaction of [...staged].reverse()) {
          try { transaction.rollback(); } catch (_) {}
        }
        settled = true;
        rehydrateInProgress = false;
        throw error;
      }
    }
    function finalize() {
      if (settled || !activated) return false;
      // Publish the new backend only after every managed resource wrapper has
      // activated successfully. Old-handle cleanup is best-effort and cannot
      // turn a fully activated replacement back into a partial rollback.
      backend = targetBackend;
      for (const transaction of staged) {
        try {
          if (transaction.finalize() !== true) disposeErrors += 1;
        } catch (_) {
          disposeErrors += 1;
        }
      }
      settled = true;
      rehydrateInProgress = false;
      return staged.length;
    }
    function rollback() {
      if (settled) return false;
      try {
        for (const transaction of [...staged].reverse()) {
          try { transaction.rollback(); } catch (_) { disposeErrors += 1; }
        }
        return true;
      } finally {
        settled = true;
        rehydrateInProgress = false;
      }
    }
    function commit() {
      if (!validate()) {
        const error = new PStudioGraphicsError('A staged GPU resource is no longer valid at commit time.', {
          code: 'PSTUDIO_GRAPHICS_GPU_RESOURCE_COMMIT_INVALIDATED'
        });
        rollback();
        throw error;
      }
      activate();
      return finalize();
    }
    return Object.freeze({ requested: targets.length, restored: staged.length, validate, activate, finalize, commit, rollback });
  }
  async function rehydrateGPU() {
    assertMutable();
    if (pending.size > 0) throw new PStudioGraphicsError('Cannot rehydrate GPU resources while resource factories are still in flight.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_FACTORY_IN_FLIGHT' });
    rehydrateInProgress = true;
    const targets = [...records.values()].filter(record =>
      record.descriptor.domain === 'gpu' && typeof record.value?.rehydrate === 'function'
    );
    let restored = 0;
    try {
      for (const record of targets) if (await record.value.rehydrate()) restored += 1;
      return Object.freeze({ requested: targets.length, restored, unavailable: targets.length - restored });
    } finally {
      rehydrateInProgress = false;
    }
  }
  function stats() {
    let retainedCount = 0, retainedReferenceCount = 0, pinnedCount = 0;
    for (const record of records.values()) { if (record.refs > 0) { retainedCount += 1; retainedReferenceCount += record.refs; } if (record.pinned) pinnedCount += 1; }
    return Object.freeze({ resourceCount: records.size, pendingCount: pending.size, retainedCount, retainedReferenceCount, pinnedCount, cpuBytes: total('cpu'), gpuBytes: total('gpu'), cpuShadowBytes, cpuBudgetBytes: budgets.cpu, gpuBudgetBytes: budgets.gpu, evictedCount, disposeErrors, resources: Object.freeze([...records.values()].map(record => Object.freeze({ id: record.descriptor.id, type: record.descriptor.type, domain: record.descriptor.domain, estimatedBytes: record.descriptor.estimatedBytes, retainCount: record.refs, pinned: record.pinned, lifetime: record.descriptor.lifetime }))) });
  }
  function dispose(config = {}) {
    if (disposed) return false;
    assertMutable();
    const retained = [...records.values()].filter(record => record.refs > 0);
    if (retained.length && config.force !== true) throw new PStudioGraphicsError('Graphics Resource Core has retained resources.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_CORE_RETAINED', details: { ids: retained.map(record => record.descriptor.id) } });
    disposed = true;
    for (const record of records.values()) releaseRecord(record, 'core-disposed');
    records.clear();
    domainBytes.cpu = 0;
    domainBytes.gpu = 0;
    cpuShadowBytes = 0;
    return true;
  }
  return Object.freeze({ kind: 'pstudio-graphics-resource-core', register, get, describe, retain, remove, trim, setBudget, getOrCreate, setBackend, createGPU, rehydrateGPU, prepareRehydrateGPU, stats, dispose });
}
