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
  let disposed = false, recoveryInProgress = false;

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
      pipelines: Object.freeze({ compute: computePipelineRecipes.size, render: renderPipelineRecipes.size }),
      recoveryInProgress
    });
  }
  async function compileShader(id, variant={}, context={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    return shaders.compile(id, variant, context);
  }
  async function createComputePipeline(id, descriptor={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (!shaders.get(id)) throw new TypeError('Compute pipelines require a registered PStudio shader.');
    if (!shaders.isCompiled(id)) await shaders.compile(id, descriptor.variant || {}, descriptor.context || { backend: gpuRuntime?.backend || 'webgpu' });
    if (typeof gpuRuntime?.createComputePipeline !== 'function') throw new PStudioGraphicsError('No GPU compute-pipeline compiler is attached.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_BACKEND_UNAVAILABLE' });
    const pipeline = await gpuRuntime.createComputePipeline(id, descriptor);
    computePipelineRecipes.set(String(id), { ...descriptor });
    return pipeline;
  }
  async function createRenderPipeline(id, descriptor={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    if (!descriptor.vertex?.shaderId || (descriptor.fragment && !descriptor.fragment.shaderId)) throw new TypeError('PStudio Graphics Core render pipelines require registered vertex and fragment shader ids for device recovery.');
    if (!shaders.get(descriptor.vertex.shaderId) || (descriptor.fragment && !shaders.get(descriptor.fragment.shaderId))) throw new TypeError('Render pipeline shader ids must be registered in PStudio Shader Core.');
    if (!shaders.isCompiled(descriptor.vertex.shaderId)) await shaders.compile(descriptor.vertex.shaderId, {}, { backend: gpuRuntime?.backend || 'webgpu' });
    if (descriptor.fragment && !shaders.isCompiled(descriptor.fragment.shaderId)) await shaders.compile(descriptor.fragment.shaderId, {}, { backend: gpuRuntime?.backend || 'webgpu' });
    if (typeof gpuRuntime?.createRenderPipeline !== 'function') throw new PStudioGraphicsError('No GPU render-pipeline compiler is attached.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_BACKEND_UNAVAILABLE' });
    const pipeline = await gpuRuntime.createRenderPipeline(id, descriptor);
    renderPipelineRecipes.set(String(id), { ...descriptor, vertex: { ...(descriptor.vertex || {}) }, fragment: { ...(descriptor.fragment || {}) } });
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
    recoveryInProgress = true;
    try {
      if (typeof nextRuntime.initialize === 'function') await nextRuntime.initialize(context);
      gpuRuntime = nextRuntime;
      resources.setBackend(nextRuntime);
      compute.setCapabilities(nextRuntime.getCapabilities?.() || null);
      shaders.invalidateAll();
      const shaderResult = await shaders.recompileAll({ backend: nextRuntime.backend || 'webgpu' });
      const resourceResult = await resources.rehydrateGPU();
      let computeRestored = 0, renderRestored = 0;
      for (const [id, descriptor] of computePipelineRecipes) {
        if (typeof nextRuntime.createComputePipeline !== 'function') throw new PStudioGraphicsError('Replacement backend cannot recreate compute pipelines.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_REHYDRATE_UNAVAILABLE' });
        await nextRuntime.createComputePipeline(id, descriptor);
        computeRestored += 1;
      }
      for (const [id, descriptor] of renderPipelineRecipes) {
        if (typeof nextRuntime.createRenderPipeline !== 'function') throw new PStudioGraphicsError('Replacement backend cannot recreate render pipelines.', { code: 'PSTUDIO_GRAPHICS_PIPELINE_REHYDRATE_UNAVAILABLE' });
        await nextRuntime.createRenderPipeline(id, descriptor);
        renderRestored += 1;
      }
      const pipelineResult = Object.freeze({ computePipelinesRestored: computeRestored, renderPipelinesRestored: renderRestored });
      const lightingResult = lighting.stats().lightCount ? await lighting.upload() : null;
      const clusterResult = clusteredLighting.stats().configured ? await clusteredLighting.upload() : null;
      return Object.freeze({ success: true, shaderResult, resourceResult, pipelineResult, lightingUploaded: !!lightingResult, clusteredLightingUploaded: !!clusterResult, backend: nextRuntime.getCapabilities?.().backend || nextRuntime.backend || 'unknown' });
    } catch (error) {
      throw new PStudioGraphicsError('GPU backend recovery did not complete; the replacement backend remains attached for explicit retry or disposal.', { code: 'PSTUDIO_GRAPHICS_RECOVERY_FAILED', details: { cause: String(error?.message || error) } });
    } finally {
      recoveryInProgress = false;
    }
  }
  function buildSceneDrawList(sceneId, drawOptions={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
    return buildPStudioSceneDrawList(api, sceneId, drawOptions);
  }
  function submitScene(sceneId, frameInput={}) {
    if (disposed) throw new PStudioGraphicsError('Graphics Core is disposed.', { code: 'PSTUDIO_GRAPHICS_CORE_DISPOSED' });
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
