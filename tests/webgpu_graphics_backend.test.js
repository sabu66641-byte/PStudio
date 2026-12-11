const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioWebGPUGraphicsBackend, createPStudioWebGPUCoreAdapter } = require('../static/pstudio_graphics_webgpu_backend.mjs');
const { validatePStudioWebGPUSceneAsset } = require('../static/pstudio_graphics_webgpu_scene_renderer.mjs');
const { createPStudioGraphicsResourceCore } = require('../static/pstudio_graphics_resource_core.mjs');
const { createPStudioGraphicsShaderCore } = require('../static/pstudio_graphics_shader_core.mjs');
const { createPStudioGraphicsComputeCore } = require('../static/pstudio_graphics_compute_core.mjs');
const { createPStudioGraphicsLightingCore } = require('../static/pstudio_graphics_lighting_core.mjs');
const { createPStudioRenderGraph } = require('../static/pstudio_render_graph.mjs');

function fakeDevice() {
  const calls = { buffers: [], textures: [], writes: [], submissions: [], encoders: 0, pipelines: 0, dispatches: 0, passes: 0, draws: 0, bufferCreateCount: 0, failBufferCreateAt: null, writeCount: 0, failBufferWriteAt: null };
  let resolveDeviceLost;
  const lost = new Promise(resolve => { resolveDeviceLost = resolve; });
  const queue = {
    writeBuffer(buffer, offset, data, byteOffset = 0, byteLength = data.byteLength - byteOffset) {
      calls.writeCount += 1;
      if (calls.failBufferWriteAt === calls.writeCount) throw new Error('simulated GPU buffer upload failure');
      calls.writes.push({ buffer, offset, byteLength });
    },
    submit(commands) { calls.submissions.push(commands); },
    async onSubmittedWorkDone() { return true; }
  };
  const device = {
    queue, limits: { maxTextureDimension2D: 8192 }, features: new Set(), lost,
    createBuffer(descriptor) {
      calls.bufferCreateCount += 1;
      if (calls.failBufferCreateAt === calls.bufferCreateCount) throw new Error('simulated GPU buffer allocation failure');
      const value = { ...descriptor, destroyed: false, destroy() { this.destroyed = true; } };
      calls.buffers.push(value);
      return value;
    },
    createTexture(descriptor) { const value = { ...descriptor, destroyed: false, createView() { return { texture: value }; }, destroy() { this.destroyed = true; } }; calls.textures.push(value); return value; },
    createSampler(descriptor) { return { descriptor }; },
    createShaderModule(descriptor) { return { ...descriptor, async getCompilationInfo() { return { messages: [] }; } }; },
    createComputePipeline(descriptor) { calls.pipelines++; return { descriptor, getBindGroupLayout(index) { return { index }; } }; },
    createRenderPipeline(descriptor) { calls.pipelines++; return { descriptor }; },
    createBindGroup(descriptor) { return { descriptor }; },
    createCommandEncoder(descriptor) {
      calls.encoders++;
      return {
        descriptor,
        beginComputePass() { calls.passes++; return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { calls.dispatches++; }, end() {} }; },
        beginRenderPass() { calls.passes++; return { setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, draw() { calls.draws++; }, end() {} }; },
        finish() { return { descriptor }; }
      };
    },
    destroy() { calls.deviceDestroyed = true; }
  };
  return {
    device, calls,
    lose(info = { reason: 'destroyed', message: 'simulated device loss' }) { resolveDeviceLost(info); }
  };
}

test('float16-filterable is requested automatically when the adapter supports HDR filtering', async () => {
  const { device } = fakeDevice();
  let request = null;
  const adapter = {
    features: new Set(['float16-filterable']),
    async requestDevice(value) { request = value; return device; }
  };
  const backend = createPStudioWebGPUGraphicsBackend({ gpu: { async requestAdapter() { return adapter; } } });
  await backend.initialize();
  assert.deepEqual(request?.requiredFeatures, ['float16-filterable']);
  backend.dispose();
});

test('timestamp-query is opt-in and is not requested by default', async () => {
  async function requestedFeatures(enableTimestampQuery) {
    const { device } = fakeDevice();
    let request = null;
    const adapter = {
      features: new Set(['timestamp-query']),
      async requestDevice(value) { request = value; return device; }
    };
    const gpu = { async requestAdapter() { return adapter; } };
    const backend = createPStudioWebGPUGraphicsBackend({ gpu, enableTimestampQuery });
    await backend.initialize();
    backend.dispose();
    return request?.requiredFeatures || [];
  }
  assert.deepEqual(await requestedFeatures(false), []);
  assert.deepEqual(await requestedFeatures(true), ['timestamp-query']);
});

test('direct PGEI scene validation allows an omitted shadow target but validates explicit targets', () => {
  const scene = {
    kind: 'pstudio-graphics-scene-asset',
    geometries: [{ id: 'geometry', vertexCount: 3, indices: new Uint16Array([0, 1, 2]) }],
    materials: [{ id: 'material', model: 'pbr' }],
    entities: [{ id: 'entity', visible: true, geometryId: 'geometry', materialIds: ['material'], castShadow: true, receiveShadow: true }]
  };
  assert.doesNotThrow(() => validatePStudioWebGPUSceneAsset(scene, null));
  assert.throws(() => validatePStudioWebGPUSceneAsset(scene, {}), /requires a Render Graph shadow map/);
});


test('a lost WebGPU backend invalidates old handles and requires replacement before recovery', async () => {
  const first = fakeDevice();
  const backend = createPStudioWebGPUGraphicsBackend({ device: first.device });
  await backend.initialize();
  const resource = backend.createResource({ id: 'device-loss.buffer', type: 'buffer', size: 16 });
  const oldHandle = resource.handle;
  assert.ok(oldHandle);

  first.lose({ reason: 'destroyed', message: 'simulated device removal' });
  const detail = await backend.deviceLost;
  assert.equal(detail.message, 'simulated device removal');
  assert.equal(backend.lost, true);
  assert.equal(backend.device, null);
  assert.equal(resource.destroyed, true);
  assert.equal(resource.handle, null);
  assert.equal(backend.stats().resourceCount, 0);
  await assert.rejects(
    backend.initialize(),
    error => error?.code === 'PSTUDIO_WEBGPU_DEVICE_LOST'
  );

  const second = fakeDevice();
  const replacement = createPStudioWebGPUGraphicsBackend({ device: second.device });
  await replacement.initialize();
  const restored = replacement.createResource({ id: 'device-loss.buffer', type: 'buffer', size: 16 });
  assert.notEqual(restored.handle, oldHandle);
  replacement.dispose();
  backend.dispose();
});

test('direct WebGPU backend creates, writes and destroys GPU-owned resources', async () => {
  const { device, calls } = fakeDevice();
  const runtime = createPStudioWebGPUGraphicsBackend({ device });
  await runtime.initialize();
  const core = createPStudioGraphicsResourceCore({ backend: runtime });
  const buffer = await core.createGPU({ id: 'mesh.vertices', type: 'buffer', estimatedBytes: 16, usage: ['vertex', 'copy-dst'] }, { initialData: new Float32Array([0, 1, 2, 3]) });
  assert.equal(buffer.handle.size, 16);
  assert.equal(calls.writes.length, 1);
  assert.equal(buffer.write(new Float32Array([4, 5, 6, 7])), true);
  assert.equal(calls.writes.length, 2);
  assert.equal(core.remove('mesh.vertices'), true);
  assert.equal(buffer.destroyed, true);
  assert.equal(runtime.stats().resourceCount, 0);
  core.dispose(); runtime.dispose();
});

test('direct WebGPU backend compiles WGSL, dispatches compute and uploads lighting buffers', async () => {
  const { device, calls } = fakeDevice();
  const runtime = createPStudioWebGPUGraphicsBackend({ device }); await runtime.initialize();
  const shaders = createPStudioGraphicsShaderCore({ compile: value => runtime.compileShader(value) });
  shaders.register({ id: 'particles.cs', stage: 'compute', language: 'wgsl', source: '@compute @workgroup_size(1) fn main() {}' });
  await shaders.compile('particles.cs', {}, { backend: 'webgpu' });
  await runtime.createComputePipeline('particles.cs');
  const compute = createPStudioGraphicsComputeCore({ executor: value => runtime.dispatchCompute(value) });
  compute.register({ id: 'particles', shaderId: 'particles.cs', workgroupSize: [1, 1, 1] });
  await compute.dispatch('particles', { groups: [2, 1, 1] });
  assert.equal(calls.dispatches, 1);
  const lighting = createPStudioGraphicsLightingCore({ uploadSnapshot: value => runtime.uploadLightingSnapshot(value) });
  lighting.set({ id: 'sun', type: 'directional', intensity: 2, direction: [0, -1, 0] });
  const uploaded = await lighting.upload();
  assert.equal(uploaded.lightCount, 1);
  assert.equal(calls.writes.length >= 2, true);
  compute.dispose(); shaders.dispose(); lighting.dispose(); runtime.dispose();
});

test('Render Graph records a real WebGPU command buffer and submits it once', async () => {
  const { device, calls } = fakeDevice();
  const runtime = createPStudioWebGPUGraphicsBackend({ device }); await runtime.initialize();
  const graph = createPStudioRenderGraph();
  graph.addResource({ id: 'surface', type: 'surface', lifetime: 'external' });
  graph.addPass({ id: 'clear-surface', type: 'render', writes: [{ resource: 'surface', access: 'color-attachment' }], execute: ({ backend }) => {
    const pass = backend.getCommandEncoder().beginRenderPass({ colorAttachments: [] }); pass.end();
  } });
  const result = runtime.executeRenderGraph(graph.compile());
  assert.equal(result.success, true);
  assert.equal(calls.encoders, 1);
  assert.equal(calls.submissions.length, 1);
  graph.dispose(); runtime.dispose();
});

test('independent WebGPU core adapter does not require a Three.js scene session', async () => {
  const { device } = fakeDevice();
  const adapter = createPStudioWebGPUCoreAdapter({ device });
  assert.equal(adapter.descriptor.metadata.vendorNeutral, true);
  assert.equal(adapter.supports({}), true);
  const handle = await adapter.initialize({});
  assert.equal(handle.backend, 'webgpu');
  assert.equal(handle.getCapabilities().nativeWebGPU, true);
  handle.dispose();
});

test('clustered-light buffers upload stable offset and index arrays', async () => {
  const { device, calls } = fakeDevice();
  const runtime = createPStudioWebGPUGraphicsBackend({ device }); await runtime.initialize();
  const { createPStudioGraphicsClusteredLightingCore } = require('../static/pstudio_graphics_clustered_lighting_core.mjs');
  const clusters = createPStudioGraphicsClusteredLightingCore({ uploadSnapshot: value => runtime.uploadClusteredLightingSnapshot(value) });
  clusters.configure({ tilesX: 2, tilesY: 1, tilesZ: 1, maxLightsPerCluster: 4 });
  clusters.setAll([[0, 2], [1]]);
  const uploaded = await clusters.upload();
  assert.equal(uploaded.clusterCount, 2);
  assert.equal(uploaded.indexCount, 3);
  assert.equal(calls.writes.length, 2);
  assert.equal(uploaded.offsets.size >= 12, true);
  clusters.dispose(); runtime.dispose();
});

test('PBR WGSL lighting ABI matches the packed light and clustered-index layout', () => {
  const { PSTUDIO_PBR_LIGHTING_WGSL, createPStudioPBRLightingWGSL } = require('../static/pstudio_graphics_pbr_wgsl.mjs');
  assert.match(PSTUDIO_PBR_LIGHTING_WGSL, /pstudioLightRecords: array<vec4<f32>>/);
  assert.match(PSTUDIO_PBR_LIGHTING_WGSL, /pstudioLightLayerMasks: array<u32>/);
  assert.match(PSTUDIO_PBR_LIGHTING_WGSL, /pstudioClusterOffsets: array<u32>/);
  assert.match(PSTUDIO_PBR_LIGHTING_WGSL, /pstudioDistributionGGX/);
  assert.match(PSTUDIO_PBR_LIGHTING_WGSL, /pstudioFresnelSchlick/);
  assert.equal(createPStudioPBRLightingWGSL('fn customMaterial() {}').endsWith('fn customMaterial() {}'), true);
});

test('Graphics Core rehydrates GPU resources, shaders, pipelines and lighting on an explicit backend replacement', async () => {
  const first = fakeDevice(), second = fakeDevice();
  const runtimeA = createPStudioWebGPUGraphicsBackend({ device: first.device }); await runtimeA.initialize();
  const runtimeB = createPStudioWebGPUGraphicsBackend({ device: second.device });
  const hal = { async initialize() { return { state: 'ready', backend: 'webgpu' }; }, render() { return true; }, resize() { return true; }, dispose() { return true; }, getState() { return { state: 'ready', backend: 'webgpu' }; } };
  const { createPStudioGraphicsCore } = require('../static/pstudio_graphics_core.mjs');
  const core = createPStudioGraphicsCore({ hal, gpuRuntime: runtimeA });
  const original = await core.resources.createGPU({ id: 'recover.buffer', type: 'buffer', estimatedBytes: 16, usage: ['storage', 'copy-dst'] });
  const originalHandle = original.handle;
  core.shaders.register({ id: 'recover.compute', stage: 'compute', language: 'wgsl', source: '@compute @workgroup_size(1) fn main() {}' });
  core.shaders.register({ id: 'recover.vertex', stage: 'vertex', language: 'wgsl', source: '@vertex fn main() -> @builtin(position) vec4f { return vec4f(0.0); }' });
  core.shaders.register({ id: 'recover.fragment', stage: 'fragment', language: 'wgsl', source: '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }' });
  await core.compileShader('recover.compute', { quality: 'high' }, { backend: 'webgpu', deviceKey: 'gpu-a' });
  await core.compileShader('recover.vertex', {}, { backend: 'webgpu', deviceKey: 'gpu-a' });
  await core.compileShader('recover.fragment', {}, { backend: 'webgpu', deviceKey: 'gpu-a' });
  await core.createComputePipeline('recover.compute');
  await core.createRenderPipeline('recover.render', { layout: 'auto', vertex: { shaderId: 'recover.vertex', entryPoint: 'main' }, fragment: { shaderId: 'recover.fragment', entryPoint: 'main', targets: [{ format: 'bgra8unorm' }] }, primitive: { topology: 'triangle-list' } });
  core.lighting.set({ id: 'sun', type: 'directional', direction: [0, -1, 0] });
  await core.lighting.upload();
  core.clusteredLighting.configure({ tilesX: 1, tilesY: 1, tilesZ: 1 });
  core.clusteredLighting.setCluster(0, [0]);
  await core.clusteredLighting.upload();
  const recovered = await core.recoverGPUBackend(runtimeB);
  assert.equal(recovered.success, true);
  assert.equal(recovered.resourceResult.restored, 1);
  assert.equal(recovered.shaderResult.compiled, 3);
  assert.equal(recovered.pipelineResult.computePipelinesRestored, 1);
  assert.equal(recovered.pipelineResult.renderPipelinesRestored, 1);
  assert.equal(recovered.lightingUploaded, true);
  assert.equal(recovered.clusteredLightingUploaded, true);
  assert.notEqual(core.resources.get('recover.buffer').handle, originalHandle);
  assert.equal(second.calls.pipelines, 2);
  assert.equal(second.calls.writes.length >= 4, true);
  core.dispose({ forceResources: true }); runtimeA.dispose(); runtimeB.dispose();
});


test('independent Graphics Core submits a materialized WebGPU render pass to its configured surface', async () => {
  const { device, calls } = fakeDevice();
  const surfaceTexture = { createView() { return { surfaceView: true }; } };
  let surfaceConfiguration = null;
  const surfaceContext = {
    configure(value) { surfaceConfiguration = value; },
    getCurrentTexture() { return surfaceTexture; },
    unconfigure() {}
  };
  const canvas = { width: 64, height: 64, getContext(type) { return type === 'webgpu' ? surfaceContext : null; } };
  const runtime = createPStudioWebGPUGraphicsBackend({ device, canvas, context: surfaceContext, format: 'bgra8unorm' });
  const hal = {
    async initialize() { await runtime.initialize(); return { state: 'ready', backend: 'webgpu' }; },
    render(frame) { return runtime.render(frame); },
    resize(width, height, pixelRatio) { return runtime.resize(width, height, pixelRatio); },
    dispose() { return true; },
    getState() { return { state: 'ready', backend: 'webgpu' }; }
  };
  const { createPStudioGraphicsCore } = require('../static/pstudio_graphics_core.mjs');
  const core = createPStudioGraphicsCore({ hal, gpuRuntime: runtime });
  await core.renderer.initialize();
  assert.ok((surfaceConfiguration?.usage & 1) === 1,
    'PGEI canvas configuration must include COPY_SRC for calibrated PVCS readback');
  assert.ok((surfaceConfiguration?.usage & 16) === 16,
    'PGEI canvas configuration must retain RENDER_ATTACHMENT usage');
  core.shaders.register({ id: 'slice.vertex', stage: 'vertex', language: 'wgsl', source: '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> { var p = array<vec2<f32>, 3>(vec2<f32>(0.0, 0.5), vec2<f32>(-0.5, -0.5), vec2<f32>(0.5, -0.5)); return vec4<f32>(p[i], 0.0, 1.0); }' });
  core.shaders.register({ id: 'slice.fragment', stage: 'fragment', language: 'wgsl', source: '@fragment fn fs() -> @location(0) vec4<f32> { return vec4<f32>(0.2, 0.4, 0.8, 1.0); }' });
  await core.compileShader('slice.vertex', {}, { backend: 'webgpu' });
  await core.compileShader('slice.fragment', {}, { backend: 'webgpu' });
  const pipeline = await core.createRenderPipeline('slice.pipeline', { layout: 'auto', vertex: { shaderId: 'slice.vertex', entryPoint: 'vs' }, fragment: { shaderId: 'slice.fragment', entryPoint: 'fs', targets: [{ format: 'bgra8unorm' }] }, primitive: { topology: 'triangle-list' } });
  core.renderGraph.addResource({ id: 'surface', type: 'surface', lifetime: 'external' });
  core.renderGraph.addPass({ id: 'draw-triangle', type: 'render', writes: [{ resource: 'surface', access: 'color-attachment' }], execute: ({ backend, getResource }) => {
    const pass = backend.getCommandEncoder().beginRenderPass({ colorAttachments: [{ view: getResource('surface'), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    pass.setPipeline(pipeline);
    pass.draw(3, 1, 0, 0);
    pass.end();
  } });
  const plan = core.renderGraph.compile();
  const materialized = await core.renderGraph.materialize({ plan, backend: runtime, resources: { surface: runtime.getCurrentSurfaceView() } });
  const submitted = core.renderer.submit({ viewport: { width: 64, height: 64, pixelRatio: 1 }, metadata: { graphPlan: plan, resources: materialized.resources } });
  assert.equal(submitted.success, true);
  assert.equal(calls.submissions.length, 1);
  assert.equal(calls.passes, 1);
  assert.equal(calls.draws, 1);
  await materialized.release();
  core.dispose(); runtime.dispose();
});


test('lighting buffer growth preserves the active buffer pair when candidate allocation fails', async () => {
  const { device, calls } = fakeDevice();
  const backend = createPStudioWebGPUGraphicsBackend({ device });
  await backend.initialize();
  const initial = backend.uploadLightingSnapshot({
    packed: new Float32Array([1, 2, 3, 4]),
    layerMasks: new Uint32Array([7]),
    revision: 1,
    lightCount: 1,
    stride: 16
  });
  const previous = new Set([initial.packed, initial.masks]);
  const allocationStart = calls.bufferCreateCount;
  calls.failBufferCreateAt = allocationStart + 2;

  assert.throws(() => backend.uploadLightingSnapshot({
    packed: new Float32Array(16),
    layerMasks: new Uint32Array([9]),
    revision: 2,
    lightCount: 1,
    stride: 16
  }), /simulated GPU buffer allocation failure/);

  assert.equal(initial.packed.destroyed, false);
  assert.equal(initial.masks.destroyed, false);
  const abandoned = calls.buffers.filter(buffer => !previous.has(buffer) && buffer.label === 'PStudio Lighting Records');
  assert.equal(abandoned.length, 1);
  assert.equal(abandoned[0].destroyed, true);
  const retained = backend.uploadLightingSnapshot({
    packed: new Float32Array([5, 6, 7, 8]),
    layerMasks: new Uint32Array([3]),
    revision: 3,
    lightCount: 1,
    stride: 16
  });
  assert.strictEqual(retained.packed, initial.packed);
  assert.strictEqual(retained.masks, initial.masks);
  assert.equal(retained.revision, 3);
  backend.dispose();
});

test('clustered-lighting buffer growth preserves the active pair when candidate allocation fails', async () => {
  const { device, calls } = fakeDevice();
  const backend = createPStudioWebGPUGraphicsBackend({ device });
  await backend.initialize();
  const initial = backend.uploadClusteredLightingSnapshot({
    clusterOffsets: new Uint32Array([0, 1]),
    clusterLightIndices: new Uint32Array([4]),
    revision: 1,
    layout: { clusterCount: 1 },
    indexCount: 1
  });
  const previous = new Set([initial.offsets, initial.indices]);
  const allocationStart = calls.bufferCreateCount;
  calls.failBufferCreateAt = allocationStart + 2;

  assert.throws(() => backend.uploadClusteredLightingSnapshot({
    clusterOffsets: new Uint32Array(16),
    clusterLightIndices: new Uint32Array([5]),
    revision: 2,
    layout: { clusterCount: 15 },
    indexCount: 1
  }), /simulated GPU buffer allocation failure/);

  assert.equal(initial.offsets.destroyed, false);
  assert.equal(initial.indices.destroyed, false);
  const abandoned = calls.buffers.filter(buffer => !previous.has(buffer) && buffer.label === 'PStudio Cluster Offsets');
  assert.equal(abandoned.length, 1);
  assert.equal(abandoned[0].destroyed, true);
  const retained = backend.uploadClusteredLightingSnapshot({
    clusterOffsets: new Uint32Array([0, 1]),
    clusterLightIndices: new Uint32Array([8]),
    revision: 3,
    layout: { clusterCount: 1 },
    indexCount: 1
  });
  assert.strictEqual(retained.offsets, initial.offsets);
  assert.strictEqual(retained.indices, initial.indices);
  assert.equal(retained.revision, 3);
  backend.dispose();
});

test('lighting buffer growth preserves the active pair when candidate data upload fails', async () => {
  const { device, calls } = fakeDevice();
  const backend = createPStudioWebGPUGraphicsBackend({ device });
  await backend.initialize();
  const initial = backend.uploadLightingSnapshot({
    packed: new Float32Array([1]),
    layerMasks: new Uint32Array([2]),
    revision: 1
  });
  const original = new Set([initial.packed, initial.masks]);
  const writeStart = calls.writeCount;
  calls.failBufferWriteAt = writeStart + 2;

  assert.throws(() => backend.uploadLightingSnapshot({
    packed: new Float32Array(16),
    layerMasks: new Uint32Array([3, 4]),
    revision: 2
  }), /simulated GPU buffer upload failure/);

  assert.equal(initial.packed.destroyed, false);
  assert.equal(initial.masks.destroyed, false);
  const candidate = calls.buffers.filter(buffer => !original.has(buffer) && buffer.label.startsWith('PStudio Lighting'));
  assert.equal(candidate.length, 2);
  assert.ok(candidate.every(buffer => buffer.destroyed));
  const retained = backend.uploadLightingSnapshot({
    packed: new Float32Array([9]),
    layerMasks: new Uint32Array([8]),
    revision: 3
  });
  assert.strictEqual(retained.packed, initial.packed);
  assert.strictEqual(retained.masks, initial.masks);
  backend.dispose();
});

test('clustered-lighting buffer growth preserves the active pair when candidate upload fails', async () => {
  const { device, calls } = fakeDevice();
  const backend = createPStudioWebGPUGraphicsBackend({ device });
  await backend.initialize();
  const initial = backend.uploadClusteredLightingSnapshot({
    clusterOffsets: new Uint32Array([0, 1]),
    clusterLightIndices: new Uint32Array([4]),
    revision: 1
  });
  const original = new Set([initial.offsets, initial.indices]);
  const writeStart = calls.writeCount;
  calls.failBufferWriteAt = writeStart + 2;

  assert.throws(() => backend.uploadClusteredLightingSnapshot({
    clusterOffsets: new Uint32Array(16),
    clusterLightIndices: new Uint32Array([5, 6]),
    revision: 2
  }), /simulated GPU buffer upload failure/);

  assert.equal(initial.offsets.destroyed, false);
  assert.equal(initial.indices.destroyed, false);
  const candidate = calls.buffers.filter(buffer => !original.has(buffer) && buffer.label.startsWith('PStudio Cluster'));
  assert.equal(candidate.length, 2);
  assert.ok(candidate.every(buffer => buffer.destroyed));
  const retained = backend.uploadClusteredLightingSnapshot({
    clusterOffsets: new Uint32Array([0, 1]),
    clusterLightIndices: new Uint32Array([7]),
    revision: 3
  });
  assert.strictEqual(retained.offsets, initial.offsets);
  assert.strictEqual(retained.indices, initial.indices);
  backend.dispose();
});

test('WebGPU backend releases superseded pipeline registry entries by identity', async () => {
  const { device } = fakeDevice();
  const adapter = { features: new Set(), async requestDevice() { return device; } };
  const backend = createPStudioWebGPUGraphicsBackend({ gpu: { async requestAdapter() { return adapter; } } });
  await backend.initialize();
  await backend.compileShader({
    descriptor: { id: 'test.shader', stage: 'vertex', language: 'wgsl', source: '@vertex fn main() -> @builtin(position) vec4f { return vec4f(0.0); }' }
  });
  const compute = await backend.createComputePipeline('test.shader', { entryPoint: 'main' });
  const render = await backend.createRenderPipeline('test.render', { vertex: { shaderId: 'test.shader' } });
  assert.equal(backend.stats().computePipelineCount, 1);
  assert.equal(backend.stats().renderPipelineCount, 1);

  assert.equal(backend.destroyComputePipeline('test.shader', {}), false, 'a stale handle must not remove the active pipeline');
  assert.equal(backend.destroyRenderPipeline('test.render', {}), false, 'a stale handle must not remove the active pipeline');
  assert.equal(backend.destroyComputePipeline('test.shader', compute), true);
  assert.equal(backend.destroyRenderPipeline('test.render', render), true);
  assert.equal(backend.stats().computePipelineCount, 0);
  assert.equal(backend.stats().renderPipelineCount, 0);
  backend.dispose();
});
