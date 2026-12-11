import {createPStudioGraphicsRendererCore} from './pstudio_graphics_renderer_core.mjs';
import {createPStudioGraphicsResourceCore} from './pstudio_graphics_resource_core.mjs';
import {createPStudioGraphicsShaderCore} from './pstudio_graphics_shader_core.mjs';
import {createPStudioGraphicsComputeCore} from './pstudio_graphics_compute_core.mjs';
import {createPStudioGraphicsLightingCore} from './pstudio_graphics_lighting_core.mjs';
import {createPStudioGraphicsClusteredLightingCore} from './pstudio_graphics_clustered_lighting_core.mjs';
import {createPStudioRenderGraph} from './pstudio_render_graph.mjs';
import {PStudioGraphicsError} from './pstudio_graphics_contract.mjs';
import {createPStudioGraphicsSceneCore} from './pstudio_graphics_scene_core.mjs';
import {createPStudioGraphicsAssetCore} from './pstudio_graphics_asset_core.mjs';
import {createPStudioGraphicsGeometryCore} from './pstudio_graphics_geometry_core.mjs';
import {createPStudioGraphicsMaterialCore} from './pstudio_graphics_material_core.mjs';
import {createPStudioGraphicsGeometryUploader} from './pstudio_graphics_geometry_uploader.mjs';
import {buildPStudioSceneDrawList,submitPStudioScene} from './pstudio_graphics_scene_pipeline.mjs';
import {loadPStudioGLB,loadPStudioGLTF} from './pstudio_graphics_gltf_loader.mjs';
import {importPStudioGraphicsSceneAsset} from './pstudio_graphics_scene_asset_import.mjs';
import {importPStudioLegacyScene} from './pstudio_graphics_legacy_import.mjs';

/** Composition root for PStudio-owned graphics subsystems; GPU runtime attachment is opt-in. */
export function createPStudioGraphicsCore(options={}) {
  if (!options.hal) throw new TypeError('Graphics Core requires a PStudio Graphics HAL.');
  const renderer = options.renderer || createPStudioGraphicsRendererCore({ hal: options.hal, onStateChange: options.onStateChange });
  let gpuRuntime = options.gpuRuntime || null;
  const resources = options.resourceCore || createPStudioGraphicsResourceCore({ ...options.resources, backend: options.resources?.backend || gpuRuntime });
  const shaders = options.shaders || createPStudioGraphicsShaderCore({ compile: input => {
    if (options.compileShader) return options.compileShader(input);
    if (typeof gpuRuntime?.compileShader !== 'function') throw new PStudioGraphicsError('No GPU shader compiler is attached.', { code: 'PSTUDIO_GRAPHICS_SHADER_COMPILER_UNAVAILABLE' });
    return gpuRuntime.compileShader(input);
  } });
  const compute = options.compute || createPStudioGraphicsComputeCore({
    executor: input => {
      if (options.computeExecutor) return options.computeExecutor(input);
      if (typeof gpuRuntime?.dispatchCompute !== 'function') throw new PStudioGraphicsError('No GPU compute executor is attached.', { code: 'PSTUDIO_GRAPHICS_COMPUTE_EXECUTOR_UNAVAILABLE' });
      return gpuRuntime.dispatchCompute(input);
    },
    capabilities: options.computeCapabilities || (gpuRuntime?.getCapabilities?.() || null),
    maxWorkgroupInvocations: options.maxWorkgroupInvocations,
    maxWorkgroupsPerDimension: options.maxWorkgroupsPerDimension
  });
  const lighting = options.lighting || createPStudioGraphicsLightingCore({
    maxLights: options.maxLights,
    uploadSnapshot: options.uploadLightingSnapshot || (value => {
      if (typeof gpuRuntime?.uploadLightingSnapshot !== 'function') throw new PStudioGraphicsError('No GPU lighting uploader is attached.', { code: 'PSTUDIO_GRAPHICS_LIGHTING_UPLOAD_UNAVAILABLE' });
      return gpuRuntime.uploadLightingSnapshot(value);
    })
  });
  const clusteredLighting = options.clusteredLighting || createPStudioGraphicsClusteredLightingCore({
    maxClusters: options.maxClusters,
    maxLightsPerCluster: options.maxLightsPerCluster,
    uploadSnapshot: options.uploadClusteredLightingSnapshot || (value => {
      if (typeof gpuRuntime?.uploadClusteredLightingSnapshot !== 'function') throw new PStudioGraphicsError('No GPU clustered-lighting uploader is attached.', { code: 'PSTUDIO_GRAPHICS_CLUSTERED_LIGHTING_UPLOAD_UNAVAILABLE' });
      return gpuRuntime.uploadClusteredLightingSnapshot(value);
    })
  });
  const renderGraph = options.renderGraph || createPStudioRenderGraph(options.renderGraphOptions);
  const scene = options.scene || createPStudioGraphicsSceneCore(options.sceneOptions);
  const assets = options.assets || createPStudioGraphicsAssetCore(options.assetOptions);
  const geometry = options.geometry || createPStudioGraphicsGeometryCore(options.geometryOptions);
  const materials = options.materials || createPStudioGraphicsMaterialCore({ ...options.materialOptions, assets });
  const geometryUploader = options.geometryUploader === false ? null : (options.geometryUploader || createPStudioGraphicsGeometryUploader({ geometry, resources }));
  const computePipelineRecipes = new Map(), renderPipelineRecipes = new Map();
  const computePipelineHandles = new Map(), renderPipelineHandles = new Map();
  let disposed = false, recoveryInProgress = false;

  function cloneRecipe(value) {
    if (Array.isArray(value)) return value.map(cloneRecipe);
    if (ArrayBuffer.isView(value)) return new value.constructor(value);
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneRecipe(item)]));
    }
    return value;
  }
  function releasePipeline(runtime, kind, id, handle) {
    if (!handle) return false;
    try {
      if (typeof handle.dispose === 'function') return handle.dispose() !== false;
      const destroy = kind === 'compute' ? runtime?.destroyComputePipeline : runtime?.destroyRenderPipeline;
      if (typeof destroy === 'function') return destroy.call(runtime, id, handle) !== false;
    } catch (_) {}
    return false;
  }

  function stats() {
    return Object.freeze({
      renderer: renderer.getState(),
      resources: resources.stats(),
      assets: assets.stats(),
      scene: scene.stats(),
      geometry: geometry.stats(),
      materials: materials.stats(),
      geometryUploader: geometryUploader?.stats?.() || null,
      shaders: shaders.stats(),
      compute: compute.stats(),
      lighting: lighting.stats(),
      clusteredLighting: clusteredLighting.stats(),
      renderGraph: renderGraph.stats(),
      gpuRuntime: gpuRuntime?.stats?.() || null,
      pipelines: Object.freeze({ compute: computePipelineRecipes.size, render: renderPipelineRecipes.size, computeHandles: computePipelineHandles.size, renderHandles: renderPipelineHandles.size }),
      recoveryInProgress
    });
  }
  async function compileShader(id, variant={}, context={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (recoveryInProgress) throw new PStudioGraphicsError('Shader compilation is paused during GPU backend recovery.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_BUSY' });
    return shaders.compile(id, variant, context);
  }
  async function createComputePipeline(id, descriptor={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (recoveryInProgress) throw new PStudioGraphicsError('GPU pipeline creation is blocked during backend recovery.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_BUSY' });
    if (!shaders.get(id)) throw new TypeError('Compute pipelines require a registered PStudio shader.');
    if (!shaders.isCompiled(id)) await shaders.compile(id, descriptor.variant || {}, descriptor.context || { backend: gpuRuntime?.backend || 'webgpu' });
    const runtime = gpuRuntime;
    if (typeof runtime?.createComputePipeline !== 'function') throw new PStudioGraphicsError('No GPU compute-pipeline compiler is attached.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_BACKEND_UNAVAILABLE' });
    const pipeline = await runtime.createComputePipeline(id, descriptor);
    if (disposed || recoveryInProgress || runtime !== gpuRuntime) {
      releasePipeline(runtime, 'compute', String(id), pipeline);
      throw new PStudioGraphicsError('Compute pipeline completed after its GPU runtime changed.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_STALE' });
    }
    const key = String(id);
    const previous = computePipelineHandles.get(key);
    computePipelineHandles.set(key, pipeline);
    computePipelineRecipes.set(key, cloneRecipe(descriptor));
    if (previous && previous !== pipeline) releasePipeline(runtime, 'compute', key, previous);
    return pipeline;
  }
  async function createRenderPipeline(id, descriptor={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (recoveryInProgress) throw new PStudioGraphicsError('GPU pipeline creation is blocked during backend recovery.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_BUSY' });
    if (!descriptor.vertex?.shaderId || (descriptor.fragment && !descriptor.fragment.shaderId)) throw new TypeError('PStudio Graphics Core render pipelines require registered vertex and fragment shader ids for device recovery.');
    if (!shaders.get(descriptor.vertex.shaderId) || (descriptor.fragment && !shaders.get(descriptor.fragment.shaderId))) throw new TypeError('Render pipeline shader ids must be registered in PStudio Shader Core.');
    if (!shaders.isCompiled(descriptor.vertex.shaderId)) await shaders.compile(descriptor.vertex.shaderId, {}, { backend: gpuRuntime?.backend || 'webgpu' });
    if (descriptor.fragment && !shaders.isCompiled(descriptor.fragment.shaderId)) await shaders.compile(descriptor.fragment.shaderId, {}, { backend: gpuRuntime?.backend || 'webgpu' });
    const runtime = gpuRuntime;
    if (typeof runtime?.createRenderPipeline !== 'function') throw new PStudioGraphicsError('No GPU render-pipeline compiler is attached.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_BACKEND_UNAVAILABLE' });
    const pipeline = await runtime.createRenderPipeline(id, descriptor);
    if (disposed || recoveryInProgress || runtime !== gpuRuntime) {
      releasePipeline(runtime, 'render', String(id), pipeline);
      throw new PStudioGraphicsError('Render pipeline completed after its GPU runtime changed.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_STALE' });
    }
    const key = String(id);
    const previous = renderPipelineHandles.get(key);
    renderPipelineHandles.set(key, pipeline);
    renderPipelineRecipes.set(key, cloneRecipe(descriptor));
    if (previous && previous !== pipeline) releasePipeline(runtime, 'render', key, previous);
    return pipeline;
  }
  async function rehydrateGPUResources() {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    return resources.rehydrateGPU();
  }
  async function recoverGPUBackend(nextRuntime, context={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (recoveryInProgress) throw new PStudioGraphicsError('GPU backend recovery is already in progress.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_BUSY' });
    if (!nextRuntime || typeof nextRuntime.createResource !== 'function') throw new TypeError('A replacement GPU runtime with createResource() is required.');
    if (nextRuntime === gpuRuntime) throw new TypeError('GPU recovery requires a fresh replacement runtime; the active runtime cannot be staged transactionally.');

    if (compute.stats().inFlight > 0) {
      throw new PStudioGraphicsError('Cannot recover the GPU backend while compute dispatches are in flight.', { code: 'PSTUDIO_GRAPHICS_COMPUTE_IN_FLIGHT' });
    }
    const recoveryLockContracts = [
      [compute, 'setPaused'],
      [lighting, 'setRecoveryLocked'],
      [clusteredLighting, 'setRecoveryLocked']
    ];
    for (const [subsystem, method] of recoveryLockContracts) {
      if (typeof subsystem?.[method] !== 'function') {
        throw new PStudioGraphicsError('A graphics subsystem does not support safe GPU recovery quiescence: ' + method, {
          code: 'PSTUDIO_GRAPHICS_RECOVERY_QUIESCE_UNAVAILABLE'
        });
      }
    }
    const acquiredLocks = [];
    try {
      compute.setPaused(true);
      acquiredLocks.push(() => compute.setPaused(false));
      lighting.setRecoveryLocked(true);
      acquiredLocks.push(() => lighting.setRecoveryLocked(false));
      clusteredLighting.setRecoveryLocked(true);
      acquiredLocks.push(() => clusteredLighting.setRecoveryLocked(false));
    } catch (error) {
      for (const unlock of acquiredLocks.reverse()) {
        try { unlock(); } catch (_) {}
      }
      throw error;
    }

    recoveryInProgress = true;
    const previousRuntime = gpuRuntime;
    let shaderTransaction = null;
    let resourceTransaction = null;
    const stagedComputePipelines = new Map();
    const stagedRenderPipelines = new Map();
    try {
      if (typeof nextRuntime.initialize === 'function') {
        const initialized = await nextRuntime.initialize(context);
        if (initialized === false || initialized?.state === 'error' || initialized?.state === 'lost') {
          throw new PStudioGraphicsError('Replacement GPU runtime did not reach a ready state.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_INITIALIZATION_FAILED' });
        }
      }

      const capabilities = nextRuntime.getCapabilities?.() || null;
      const availableFeatures = capabilities?.features || [];
      const missingByKernel = compute.stats().kernels
        .map(kernel => ({ id: kernel.id, missing: kernel.requiredFeatures.filter(feature => !availableFeatures.includes(feature)) }))
        .filter(item => item.missing.length);
      if (missingByKernel.length) {
        throw new PStudioGraphicsError('Replacement GPU runtime does not support all registered compute-kernel requirements.', {
          code: 'PSTUDIO_GRAPHICS_RECOVERY_FEATURE_MISMATCH',
          details: { missingByKernel }
        });
      }

      const backendName = nextRuntime.backend || capabilities?.backend || 'webgpu';
      if (typeof shaders.prepareRecompileAll !== 'function') {
        if (shaders.stats().compiledVariantCount > 0 || shaders.stats().shaderCount > 0) {
          throw new PStudioGraphicsError('Shader Core does not support staged recompilation.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_TRANSACTION_UNAVAILABLE' });
        }
      } else {
        shaderTransaction = await shaders.prepareRecompileAll(
          { backend: backendName, ...(context.deviceKey ? { deviceKey: context.deviceKey } : {}) },
          typeof nextRuntime.compileShader === 'function' ? input => nextRuntime.compileShader(input) : null
        );
      }

      if (typeof resources.prepareRehydrateGPU === 'function') {
        resourceTransaction = await resources.prepareRehydrateGPU(nextRuntime);
      } else if (resources.stats().gpuBytes > 0) {
        throw new PStudioGraphicsError('Resource Core does not support staged GPU-resource restoration.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_TRANSACTION_UNAVAILABLE' });
      } else {
        resourceTransaction = Object.freeze({ requested: 0, restored: 0, validate: () => true, activate: () => true, finalize: () => 0, commit: () => 0, rollback: () => false });
      }

      for (const [id, descriptor] of computePipelineRecipes) {
        if (typeof nextRuntime.createComputePipeline !== 'function') throw new PStudioGraphicsError('Replacement backend cannot recreate compute pipelines.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_REHYDRATE_UNAVAILABLE' });
        const handle = await nextRuntime.createComputePipeline(id, cloneRecipe(descriptor));
        if (!handle) throw new PStudioGraphicsError('Replacement backend returned an empty compute pipeline.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_REHYDRATE_EMPTY', details: { id } });
        stagedComputePipelines.set(id, handle);
      }
      for (const [id, descriptor] of renderPipelineRecipes) {
        if (typeof nextRuntime.createRenderPipeline !== 'function') throw new PStudioGraphicsError('Replacement backend cannot recreate render pipelines.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_REHYDRATE_UNAVAILABLE' });
        const handle = await nextRuntime.createRenderPipeline(id, cloneRecipe(descriptor));
        if (!handle) throw new PStudioGraphicsError('Replacement backend returned an empty render pipeline.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_REHYDRATE_EMPTY', details: { id } });
        stagedRenderPipelines.set(id, handle);
      }

      const lightStats = lighting.stats();
      const lightingResult = lightStats.lightCount
        ? (typeof nextRuntime.uploadLightingSnapshot === 'function'
            ? await nextRuntime.uploadLightingSnapshot(lighting.snapshot())
            : (() => { throw new PStudioGraphicsError('Replacement backend cannot restore the lighting snapshot.', { code: 'PSTUDIO_GRAPHICS_LIGHTING_UPLOAD_UNAVAILABLE' }); })())
        : null;
      if (lightingResult === false || lightingResult?.success === false) {
        throw new PStudioGraphicsError('Replacement backend rejected the lighting snapshot.', { code: 'PSTUDIO_GRAPHICS_LIGHTING_UPLOAD_FAILED' });
      }
      const clusterStats = clusteredLighting.stats();
      const clusterResult = clusterStats.configured
        ? (typeof nextRuntime.uploadClusteredLightingSnapshot === 'function'
            ? await nextRuntime.uploadClusteredLightingSnapshot(clusteredLighting.snapshot())
            : (() => { throw new PStudioGraphicsError('Replacement backend cannot restore clustered lighting.', { code: 'PSTUDIO_GRAPHICS_CLUSTERED_LIGHTING_UPLOAD_UNAVAILABLE' }); })())
        : null;
      if (clusterResult === false || clusterResult?.success === false) {
        throw new PStudioGraphicsError('Replacement backend rejected the clustered-lighting snapshot.', { code: 'PSTUDIO_GRAPHICS_CLUSTERED_LIGHTING_UPLOAD_FAILED' });
      }

      if (disposed) throw new PStudioGraphicsError('Graphics Core was disposed during GPU recovery.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });

      // Validate both ownership domains before changing either active handle set.
      if (resourceTransaction?.validate?.() !== true) {
        throw new PStudioGraphicsError('GPU resource recovery failed its pre-activation validation.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_COMMIT_INVALIDATED' });
      }
      if (shaderTransaction && shaderTransaction.validate?.() !== true) {
        throw new PStudioGraphicsError('Shader recovery failed its pre-activation validation.', { code: 'PSTUDIO_GRAPHICS_SHADER_INVALIDATED' });
      }

      // Reversibly activate resource and shader handles first. Neither transaction
      // destroys its previous handles until the Graphics Core has switched runtime.
      if (resourceTransaction?.activate?.() !== true) {
        throw new PStudioGraphicsError('GPU resource recovery refused activation.', { code: 'PSTUDIO_GRAPHICS_RESOURCE_COMMIT_FAILED' });
      }
      if (shaderTransaction && shaderTransaction.activate?.() !== true) {
        throw new PStudioGraphicsError('Shader recovery refused activation.', { code: 'PSTUDIO_GRAPHICS_SHADER_ACTIVATION_FAILED' });
      }

      const previousComputePipelines = new Map(computePipelineHandles);
      const previousRenderPipelines = new Map(renderPipelineHandles);
      computePipelineHandles.clear();
      renderPipelineHandles.clear();
      for (const [id, handle] of stagedComputePipelines) computePipelineHandles.set(id, handle);
      for (const [id, handle] of stagedRenderPipelines) renderPipelineHandles.set(id, handle);
      gpuRuntime = nextRuntime;
      compute.setCapabilities(capabilities);

      // All active maps now point at the replacement runtime. Finalizers only
      // release old handles and are best-effort; they must not throw after commit.
      resourceTransaction?.finalize?.();
      // Keep injected Resource Core implementations aligned with the new
      // runtime; the built-in Resource Core also publishes this during finalize.
      resources.setBackend?.(nextRuntime);
      shaderTransaction?.finalize?.();
      for (const [id, handle] of previousComputePipelines) releasePipeline(previousRuntime, 'compute', id, handle);
      for (const [id, handle] of previousRenderPipelines) releasePipeline(previousRuntime, 'render', id, handle);

      return Object.freeze({
        success: true,
        shaderResult: Object.freeze({ requested: shaderTransaction?.requested || 0, compiled: shaderTransaction?.compiled || 0 }),
        resourceResult: Object.freeze({ requested: resourceTransaction?.requested || 0, restored: resourceTransaction?.restored || 0 }),
        pipelineResult: Object.freeze({ computePipelinesRestored: stagedComputePipelines.size, renderPipelinesRestored: stagedRenderPipelines.size }),
        lightingUploaded: !!lightingResult,
        clusteredLightingUploaded: !!clusterResult,
        backend: capabilities?.backend || nextRuntime.backend || 'unknown'
      });
    } catch (error) {
      try { resourceTransaction?.rollback(); } catch (_) {}
      try { shaderTransaction?.rollback(); } catch (_) {}
      for (const [id, handle] of stagedComputePipelines) releasePipeline(nextRuntime, 'compute', id, handle);
      for (const [id, handle] of stagedRenderPipelines) releasePipeline(nextRuntime, 'render', id, handle);
      if (nextRuntime !== previousRuntime) {
        try { await nextRuntime.dispose?.(); } catch (_) {}
      }
      throw new PStudioGraphicsError('GPU backend recovery failed; the previously active runtime, resources and compiled shaders remain attached.', {
        code: 'PSTUDIO_GRAPHICS_RECOVERY_FAILED',
        details: { cause: String(error?.message || error), previousBackend: previousRuntime?.backend || null }
      });
    } finally {
      recoveryInProgress = false;
      for (const unlock of acquiredLocks.reverse()) {
        try { unlock(); } catch (_) {}
      }
    }
  }
  function buildSceneDrawList(sceneId, drawOptions={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    return buildPStudioSceneDrawList(api, sceneId, drawOptions);
  }
  function submitScene(sceneId, frameInput={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (recoveryInProgress) throw new PStudioGraphicsError('Scene submission is paused during GPU backend recovery.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_BUSY' });
    return submitPStudioScene(api, sceneId, frameInput);
  }
  function assertSceneAssetImportSupported(result) {
    if (result?.report?.supported === false || (result?.report?.unsupported?.length || 0) > 0) {
      const error = new PStudioGraphicsError('GLB contains unsupported features and cannot be promoted into the PGEI Scene Core.', {
        code: 'PSTUDIO_PGEI_IMPORT_UNSUPPORTED_FEATURES'
      });
      error.report = result.report;
      throw error;
    }
    return result;
  }
  async function loadGLB(input, loadOptions={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    const result = await loadPStudioGLB(input, loadOptions);
    if (loadOptions.sceneId) {
      assertSceneAssetImportSupported(result);
      const imported = importPStudioGraphicsSceneAsset(api, result.asset, loadOptions);
      return Object.freeze({ ...result, imported });
    }
    return result;
  }
  async function loadGLTF(input, loadOptions={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    const result = await loadPStudioGLTF(input, loadOptions);
    if (loadOptions.sceneId) {
      assertSceneAssetImportSupported(result);
      const imported = importPStudioGraphicsSceneAsset(api, result.asset, loadOptions);
      return Object.freeze({ ...result, imported });
    }
    return result;
  }
  function importSceneAsset(sceneAsset, importOptions={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    return importPStudioGraphicsSceneAsset(api, sceneAsset, importOptions);
  }
  async function importLegacyScene(sourceScene, importOptions={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    return importPStudioLegacyScene(api, sourceScene, importOptions);
  }
  function dispose({ forceResources=false }={}) {
    if (disposed) return false;
    if (recoveryInProgress) throw new PStudioGraphicsError('Cannot dispose Graphics Core during GPU backend recovery.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_BUSY' });
    if (geometryUploader?.stats?.().pendingCount > 0) throw new PStudioGraphicsError('Graphics Core has geometry uploads in flight.', { code: 'PSTUDIO_GRAPHICS_GEOMETRY_UPLOADS_IN_FLIGHT' });
    const geometryLeases = geometry.stats().retainedReferenceCount - (geometryUploader?.stats?.().geometryLeaseCount || 0);
    if (geometryLeases > 0 && !forceResources) throw new PStudioGraphicsError('Graphics Core has retained geometry leases; release scene draw lists first.', { code: 'PSTUDIO_GRAPHICS_CORE_GEOMETRY_LEASES' });
    if (materials.stats().retainedCount > 0 && !forceResources) throw new PStudioGraphicsError('Graphics Core has retained material leases; release scene draw lists first.', { code: 'PSTUDIO_GRAPHICS_CORE_MATERIAL_LEASES' });
    const assetReferences = assets.stats().retainedReferenceCount ?? 0;
    const materialTextureReferences = materials.stats().textureLeaseCount ?? 0;
    if (assetReferences > materialTextureReferences && !forceResources) throw new PStudioGraphicsError('Graphics Core has retained assets; release scene draw lists and external asset leases first.', { code: 'PSTUDIO_GRAPHICS_CORE_ASSET_LEASES' });
    if ((resources.stats().retainedReferenceCount ?? resources.stats().retainedCount) > (geometryUploader?.stats?.().bufferCount || 0) && !forceResources) {
      throw new PStudioGraphicsError('Graphics Core has externally retained GPU resources.', { code: 'PSTUDIO_GRAPHICS_CORE_RESOURCE_LEASES' });
    }
    if (compute.stats().inFlight > 0) throw new PStudioGraphicsError('Graphics Core has active compute dispatches.', { code: 'PSTUDIO_GRAPHICS_COMPUTE_IN_FLIGHT' });
    geometryUploader?.dispose?.();
    for (const [id, handle] of computePipelineHandles) releasePipeline(gpuRuntime, 'compute', id, handle);
    for (const [id, handle] of renderPipelineHandles) releasePipeline(gpuRuntime, 'render', id, handle);
    computePipelineHandles.clear();
    renderPipelineHandles.clear();
    materials.dispose({ force: forceResources });
    geometry.dispose({ force: forceResources });
    assets.dispose({ force: forceResources });
    scene.dispose();
    renderGraph.dispose();
    compute.dispose();
    shaders.dispose();
    lighting.dispose();
    clusteredLighting.dispose();
    resources.dispose({ force: forceResources });
    renderer.dispose();
    disposed = true;
    return true;
  }
  const api = Object.freeze({
    kind: 'pstudio-graphics-core', renderer, resources, assets, scene, geometry, materials, geometryUploader,
    shaders, compute, lighting, clusteredLighting, renderGraph,
    get gpuRuntime() { return gpuRuntime; },
    stats, compileShader, createComputePipeline, createRenderPipeline,
    buildSceneDrawList, submitScene, loadGLB, loadGLTF, importSceneAsset, importLegacyScene, rehydrateGPUResources, recoverGPUBackend, dispose
  });
  return api;
}

// Production session and direct WebGPU camera stay part of the public PGEI API.
export { createPStudioGraphicsProductionRuntime } from './pstudio_graphics_production_runtime.mjs';
export { createPStudioGraphicsProductionSession } from './pstudio_graphics_production_session.mjs';
export { createPStudioGraphicsCamera } from './pstudio_graphics_camera.mjs';
export { createPStudioGraphicsSceneAssetAdapter } from './pstudio_graphics_scene_asset_adapter.mjs';
