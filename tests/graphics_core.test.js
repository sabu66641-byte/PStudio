const test=require('node:test');
const assert=require('node:assert/strict');
const {
  createPStudioGraphicsScene,createPStudioGraphicsView,createPStudioGraphicsMaterial,
  createPStudioGraphicsResourceDescriptor,createPStudioGraphicsCommandEncoder
}=require('../static/pstudio_graphics_contract.mjs');
const {createPStudioGraphicsResourceCore}=require('../static/pstudio_graphics_resource_core.mjs');
const {createPStudioGraphicsShaderCore}=require('../static/pstudio_graphics_shader_core.mjs');
const {createPStudioGraphicsComputeCore}=require('../static/pstudio_graphics_compute_core.mjs');
const {createPStudioGraphicsLightingCore}=require('../static/pstudio_graphics_lighting_core.mjs');
const {createPStudioGraphicsClusteredLightingCore}=require('../static/pstudio_graphics_clustered_lighting_core.mjs');
const {createPStudioGraphicsCore}=require('../static/pstudio_graphics_core.mjs');

test('Scene/View/Material/Resource and command contracts validate PStudio-owned data',()=>{
  assert.equal(createPStudioGraphicsScene({id:'scene.main',revision:2}).revision,2);
  assert.equal(createPStudioGraphicsView({viewport:{width:1280,height:720}}).viewport.width,1280);
  assert.equal(createPStudioGraphicsMaterial({id:'mat.water',model:'pbr',roughness:.1}).roughness,.1);
  assert.equal(createPStudioGraphicsResourceDescriptor({id:'rt.main',type:'render-target',width:1280,height:720,domain:'gpu'}).width,1280);
  assert.throws(()=>createPStudioGraphicsMaterial({id:'bad',metallic:2}),/range/);
  const encoder=createPStudioGraphicsCommandEncoder(5);encoder.record({op:'begin-pass',passId:'main'});encoder.record({op:'draw',count:3});
  assert.equal(encoder.finish().commandCount,2);assert.throws(()=>encoder.record({op:'present'}),/finished/);
});

test('Resource Core provides leases and independent CPU/GPU budget accounting with LRU disposal',()=>{
  const core=createPStudioGraphicsResourceCore({cpuBudgetBytes:100,gpuBudgetBytes:100}),reasons=[];
  core.register({id:'cpu.a',type:'buffer',domain:'cpu',estimatedBytes:60},{},{dispose:(v,reason)=>reasons.push(reason)});
  const lease=core.retain('cpu.a');
  core.register({id:'gpu.a',type:'texture',domain:'gpu',estimatedBytes:80},{});
  core.register({id:'cpu.b',type:'buffer',domain:'cpu',estimatedBytes:60},{});
  assert.ok(core.get('cpu.a'));assert.ok(core.get('cpu.b'));assert.equal(core.stats().gpuBytes,80);assert.equal(core.stats().cpuBytes,120);
  assert.equal(lease.release(),true);core.get('cpu.b');assert.equal(core.trim('cpu',60),1);assert.deepEqual(reasons,['budget']);
  assert.equal(core.stats().cpuBytes,60);core.dispose();
});

test('Resource Core deduplicates concurrent factories and disposes creations that finish after shutdown',async()=>{
  const core=createPStudioGraphicsResourceCore();let created=0;
  const descriptor={id:'model.shared',type:'buffer',domain:'cpu',estimatedBytes:16};
  const [a,b]=await Promise.all([core.getOrCreate(descriptor,async()=>{created++;return {value:1};}),core.getOrCreate(descriptor,async()=>{created++;return {value:2};})]);
  assert.equal(a,b);assert.equal(created,1);core.dispose();
  const late=createPStudioGraphicsResourceCore();let finish,disposed=0;
  const pending=late.getOrCreate({id:'late',type:'texture'},()=>new Promise(resolve=>{finish=resolve;}),{dispose:()=>{disposed++;}});
  await Promise.resolve();late.dispose({force:true});finish({});await assert.rejects(pending,/disposed/);assert.equal(disposed,1);
});

test('Shader Core deduplicates concurrent compiles and invalidates variants',async()=>{
  let compiled=0,disposed=0;const core=createPStudioGraphicsShaderCore({compile:async({descriptor,variant})=>{compiled++;return {id:descriptor.id,variant,dispose(){disposed++;}};}});
  core.register({id:'pbr.vertex',stage:'vertex',language:'wgsl',source:'@vertex fn main() -> @builtin(position) vec4f { return vec4f(0.0); }'});
  const [a,b]=await Promise.all([core.compile('pbr.vertex',{defines:{SKINNED:false}},{backend:'webgpu'}),core.compile('pbr.vertex',{defines:{SKINNED:false}},{backend:'webgpu'})]);
  assert.equal(a,b);assert.equal(compiled,1);assert.equal(core.invalidate('pbr.vertex'),1);assert.equal(disposed,1);core.dispose();
});

test('Compute Core validates dispatch dimensions and delegates to an injected executor',async()=>{
  let received;const core=createPStudioGraphicsComputeCore({executor:async value=>{received=value;return 42;},capabilities:{features:['subgroups']}});
  core.register({id:'particles.integrate',shaderId:'particles.cs',workgroupSize:[64,1,1],requiredFeatures:['subgroups']});
  assert.equal(await core.dispatch('particles.integrate',{groups:[4,1,1]}),42);assert.equal(received.groups[0],4);
  await assert.rejects(core.dispatch('particles.integrate',{groups:[0,1,1]}),/positive/);
  core.dispose();
});

test('Lighting Core normalizes direction and emits stable packed snapshots',()=>{
  const core=createPStudioGraphicsLightingCore();
  core.set({id:'sun',type:'directional',intensity:2,direction:[0,-2,0],castsShadow:true,layerMask:0xffffffff});
  core.set({id:'lamp',type:'point',position:[1,2,3],range:8,color:[1,.8,.6]});
  const snapshot=core.snapshot();assert.equal(snapshot.lightCount,2);assert.equal(snapshot.records[0].id,'lamp');
  assert.equal(snapshot.packed.length,32);assert.equal(snapshot.layerMasks[1],0xffffffff);assert.ok(Math.abs(snapshot.records[1].direction[1]+1)<1e-6);
  assert.throws(()=>core.set({id:'bad',type:'spot',innerConeRadians:1,outerConeRadians:.5}),/cone/);core.dispose();
});

test('Graphics Core composes independently-owned cores around a supplied HAL',async()=>{
  const hal={initialize:async()=>({state:'ready',backend:'webgl2'}),render:()=>true,resize:()=>true,dispose:()=>true,getState:()=>({state:'ready',backend:'webgl2'})};
  const core=createPStudioGraphicsCore({hal});await core.renderer.initialize();
  assert.equal(core.renderer.submit({viewport:{width:640,height:480}}),true);
  assert.equal(core.stats().renderer.frameId,1);assert.equal(core.stats().resources.resourceCount,0);
  assert.equal(core.dispose(),true);
});

test('Shader Core discards late compiler results after variant invalidation',async()=>{
  let resolveCompile,disposed=0;const core=createPStudioGraphicsShaderCore({compile:()=>new Promise(resolve=>{resolveCompile=resolve;})});
  core.register({id:'terrain.fragment',stage:'fragment',language:'wgsl',source:'@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }'});
  const pending=core.compile('terrain.fragment',{quality:'high'},{backend:'webgpu'});
  await Promise.resolve();core.invalidate('terrain.fragment');
  resolveCompile({dispose(){disposed++;}});
  await assert.rejects(pending,error=>error.code==='PSTUDIO_GRAPHICS_SHADER_INVALIDATED');
  assert.equal(disposed,1);core.dispose();
});


test('Resource Core stores the latest GPU buffer contents in a fixed-size recovery shadow', async () => {
  const calls = [];
  function backend(name) {
    return {
      name,
      createResource(descriptor, config = {}) {
        const initialData = config.initialData ? Array.from(new Uint8Array(config.initialData.buffer || config.initialData, config.initialData.byteOffset || 0, config.initialData.byteLength || config.initialData.byteLength)) : [];
        const resource = { id: descriptor.id, owner: name, initialData: config.initialData || null, destroyed: false };
        calls.push([name, 'create', descriptor.id, initialData]);
        return resource;
      },
      writeResource(resource, data, offset) {
        calls.push([name, 'write', resource.id, offset, Array.from(data)]);
      },
      destroyResource(resource) {
        resource.destroyed = true;
        calls.push([name, 'destroy', resource.id]);
        return true;
      }
    };
  }
  const original = backend('original');
  const replacement = backend('replacement');
  const core = createPStudioGraphicsResourceCore({ backend: original, cpuBudgetBytes: 16 });
  const resource = await core.createGPU(
    { id: 'buffer.retained', type: 'buffer', estimatedBytes: 4, size: 4 },
    { retainCpuCopy: true, initialData: new Uint8Array([1, 2, 3, 4]) }
  );
  const originalHandle = resource.handle;
  for (let index = 0; index < 1000; index += 1) {
    resource.write(new Uint8Array([index & 255, 8, 7, 6]), 0);
  }
  resource.write(new Uint8Array([9, 5, 4, 3]), 0);
  assert.equal(core.stats().cpuShadowBytes, 4, 'overlapping writes must replace shadow bytes rather than append history');

  const staged = await core.prepareRehydrateGPU(replacement);
  assert.equal(staged.requested, 1);
  assert.equal(staged.restored, 1);
  assert.strictEqual(resource.handle, originalHandle);
  assert.equal(originalHandle.destroyed, false);
  const replacementCreate = calls.find(call => call[0] === 'replacement' && call[1] === 'create');
  assert.deepEqual(replacementCreate[3], [9, 5, 4, 3], 'the replacement resource must be initialized from the latest shadow');
  assert.equal(calls.filter(call => call[0] === 'replacement' && call[1] === 'write').length, 0,
    'overlapping write history must not be replayed separately');

  assert.equal(staged.rollback(), true);
  assert.strictEqual(resource.handle, originalHandle);
  assert.equal(originalHandle.destroyed, false);
  assert.ok(calls.some(call => call[0] === 'replacement' && call[1] === 'destroy'));
  assert.equal(core.stats().cpuShadowBytes, 4);
  core.dispose({ force: true });
});

test('Resource Core keeps O(1) CPU/GPU byte counters coherent through register, remove, trim and dispose', () => {
  const core = createPStudioGraphicsResourceCore({ cpuBudgetBytes: 1000, gpuBudgetBytes: 1000 });
  core.register({ id: 'cpu.a', type: 'buffer', domain: 'cpu', estimatedBytes: 120 }, {});
  core.register({ id: 'cpu.b', type: 'buffer', domain: 'cpu', estimatedBytes: 80 }, {});
  core.register({ id: 'gpu.a', type: 'texture', domain: 'gpu', estimatedBytes: 256 }, {});
  assert.equal(core.stats().cpuBytes, 200);
  assert.equal(core.stats().gpuBytes, 256);
  assert.equal(core.remove('cpu.a'), true);
  assert.equal(core.stats().cpuBytes, 80);
  assert.equal(core.trim('gpu', 0), 1);
  assert.equal(core.stats().gpuBytes, 0);
  assert.equal(core.stats().cpuBytes, 80);
  assert.equal(core.dispose(), true);
  assert.equal(core.stats().cpuBytes, 0);
  assert.equal(core.stats().gpuBytes, 0);
});

test('Shader Core stages new variants without replacing active handles until commit', async () => {
  const oldHandles = [];
  const newHandles = [];
  const core = createPStudioGraphicsShaderCore({
    compile: async ({ descriptor }) => {
      const handle = { id: 'old:' + descriptor.id, dispose() { oldHandles.push(this.id); } };
      return handle;
    }
  });
  core.register({ id: 'shader.vertex', stage: 'vertex', language: 'wgsl', source: '@vertex fn main() -> @builtin(position) vec4f { return vec4f(0.0); }' });
  core.register({ id: 'shader.fragment', stage: 'fragment', language: 'wgsl', source: '@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }' });
  const oldVertex = await core.compile('shader.vertex', { quality: 'high' }, { backend: 'old' });
  await core.compile('shader.fragment', {}, { backend: 'old' });

  const compiler = async ({ descriptor }) => {
    const handle = { id: 'new:' + descriptor.id, dispose() { newHandles.push(this.id); } };
    return handle;
  };
  const staged = await core.prepareRecompileAll({ backend: 'new' }, compiler);
  assert.equal(core.isCompiled('shader.vertex'), true);
  assert.deepEqual(oldHandles, []);
  assert.equal(staged.requested, 2);
  assert.equal(staged.compiled, 2);
  assert.equal(staged.rollback(), true);
  assert.deepEqual(newHandles.sort(), ['new:shader.fragment', 'new:shader.vertex']);
  assert.deepEqual(oldHandles, []);
  assert.strictEqual(await core.compile('shader.vertex', { quality: 'high' }, { backend: 'old' }), oldVertex);

  const committed = await core.prepareRecompileAll({ backend: 'new' }, compiler);
  assert.equal(committed.commit(), true);
  assert.deepEqual(oldHandles.sort(), ['old:shader.fragment', 'old:shader.vertex']);
  core.dispose();
});

test('Shader Core activates staged handles reversibly and defers old-handle disposal until finalization', async () => {
  const oldDisposed = [];
  const stagedDisposed = [];
  const core = createPStudioGraphicsShaderCore({
    compile: async ({ descriptor }) => ({
      id: 'old:' + descriptor.id,
      dispose() { oldDisposed.push(this.id); }
    })
  });
  core.register({ id: 'shader.transaction', stage: 'vertex', language: 'wgsl', source: 'old source' });
  const oldHandle = await core.compile('shader.transaction', { quality: 'high' }, { backend: 'old' });
  const compiler = async ({ descriptor }) => ({
    id: 'new:' + descriptor.id,
    dispose() { stagedDisposed.push(this.id); }
  });

  const rolledBack = await core.prepareRecompileAll({ backend: 'replacement' }, compiler);
  assert.equal(rolledBack.validate(), true);
  assert.equal(rolledBack.activate(), true);
  assert.deepEqual(oldDisposed, [], 'old shader handles remain alive while recovery is reversible');
  assert.equal(rolledBack.rollback(), true);
  assert.deepEqual(oldDisposed, []);
  assert.deepEqual(stagedDisposed, ['new:shader.transaction']);
  assert.strictEqual(await core.compile('shader.transaction', { quality: 'high' }, { backend: 'old' }), oldHandle);

  const committed = await core.prepareRecompileAll({ backend: 'replacement' }, compiler);
  assert.equal(committed.validate(), true);
  assert.equal(committed.activate(), true);
  assert.deepEqual(oldDisposed, [], 'activation alone must not dispose the old shader');
  assert.equal(committed.finalize(), true);
  assert.deepEqual(oldDisposed, ['old:shader.transaction']);
  core.dispose();
});

test('Shader Core cleans every staged shader when a later replacement compilation fails', async () => {
  const oldHandles = [];
  const stagedHandles = [];
  const core = createPStudioGraphicsShaderCore({
    compile: async ({ descriptor }) => ({ id: 'old:' + descriptor.id, dispose() { oldHandles.push(this.id); } })
  });
  core.register({ id: 'shader.a', stage: 'vertex', language: 'wgsl', source: 'a' });
  core.register({ id: 'shader.b', stage: 'fragment', language: 'wgsl', source: 'b' });
  const oldA = await core.compile('shader.a', {}, { backend: 'old' });
  await core.compile('shader.b', {}, { backend: 'old' });
  let calls = 0;
  await assert.rejects(core.prepareRecompileAll({ backend: 'new' }, async ({ descriptor }) => {
    calls += 1;
    if (calls === 2) throw new Error('simulated replacement shader failure');
    return { id: 'new:' + descriptor.id, dispose() { stagedHandles.push(this.id); } };
  }), /simulated replacement shader failure/);
  assert.deepEqual(stagedHandles, ['new:shader.a']);
  assert.deepEqual(oldHandles, []);
  assert.strictEqual(await core.compile('shader.a', {}, { backend: 'old' }), oldA);
  core.dispose();
});

function makeRecoveryRuntime(name, options = {}) {
  const resources = new Map();
  const compute = new Map();
  const render = new Map();
  const shaderHandles = [];
  const state = { initialized: 0, disposed: 0, destroyedResources: [], destroyedCompute: [], destroyedRender: [], createdResources: [], shaderHandles };
  return {
    backend: name,
    state,
    async initialize() { state.initialized += 1; return { state: 'ready', backend: name }; },
    getCapabilities() { return { backend: name, features: options.features || [] }; },
    async compileShader({ descriptor }) {
      const handle = { id: name + ':' + descriptor.id, dispose() { shaderHandles.push(this.id); } };
      return handle;
    },
    createResource(descriptor, config = {}) {
      if (options.failResourceId === descriptor.id) throw new Error('simulated replacement resource failure');
      const initialData = config.initialData == null
        ? null
        : Array.from(new Uint8Array(
            config.initialData.buffer || config.initialData,
            config.initialData.byteOffset || 0,
            config.initialData.byteLength ?? config.initialData.length
          ));
      const native = { id: descriptor.id, owner: name, initialData: config.initialData || null, destroyed: false };
      state.createdResources.push({ id: descriptor.id, initialData });
      resources.set(descriptor.id, native);
      return native;
    },
    writeResource(resource, data, offset = 0) {
      state.lastWrite = { id: resource.id, offset, data: Array.from(data) };
      return true;
    },
    async dispatchCompute(input) {
      if (options.dispatchCompute) return options.dispatchCompute(input);
      return true;
    },
    destroyResource(resource) {
      resource.destroyed = true;
      resources.delete(resource.id);
      state.destroyedResources.push(resource.id);
      return true;
    },
    async createComputePipeline(id, descriptor) {
      if (options.failCompute === true) throw new Error('simulated replacement compute pipeline failure');
      const handle = { id: name + ':compute:' + id, descriptor };
      compute.set(String(id), handle);
      return handle;
    },
    destroyComputePipeline(id, handle) {
      compute.delete(String(id));
      state.destroyedCompute.push(String(id));
      return true;
    },
    async createRenderPipeline(id, descriptor) {
      if (options.failRender === true) throw new Error('simulated replacement render pipeline failure');
      const handle = { id: name + ':render:' + id, descriptor };
      render.set(String(id), handle);
      return handle;
    },
    destroyRenderPipeline(id, handle) {
      render.delete(String(id));
      state.destroyedRender.push(String(id));
      return true;
    },
    async uploadLightingSnapshot(snapshot) {
      state.lightingRevision = snapshot.revision;
      return options.failLighting ? false : { revision: snapshot.revision };
    },
    async uploadClusteredLightingSnapshot(snapshot) {
      state.clusterRevision = snapshot.revision;
      return options.failClusteredLighting ? false : { revision: snapshot.revision };
    },
    async dispose() { state.disposed += 1; return true; }
  };
}

function makeRecoveryCore(runtime, options = {}) {
  const hal = {
    async initialize() { return { state: 'ready', backend: 'webgl2' }; },
    render() { return true; },
    resize() { return true; },
    dispose() { return true; },
    getState() { return { state: 'ready', backend: 'webgl2' }; }
  };
  return createPStudioGraphicsCore({ hal, gpuRuntime: runtime, resources: { cpuBudgetBytes: 1024, gpuBudgetBytes: 1024 }, ...options });
}

test('Graphics Core rolls back every staged object when replacement pipeline creation fails', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime);
  core.shaders.register({ id: 'shader.vertex', stage: 'vertex', language: 'wgsl', source: 'vertex' });
  core.shaders.register({ id: 'shader.fragment', stage: 'fragment', language: 'wgsl', source: 'fragment' });
  core.shaders.register({ id: 'compute.kernel', stage: 'compute', language: 'wgsl', source: 'compute' });
  await core.compileShader('shader.vertex', {}, { backend: 'old' });
  await core.compileShader('shader.fragment', {}, { backend: 'old' });
  await core.compileShader('compute.kernel', {}, { backend: 'old' });
  await core.createRenderPipeline('scene.pipeline', {
    vertex: { shaderId: 'shader.vertex' },
    fragment: { shaderId: 'shader.fragment' }
  });
  core.compute.register({ id: 'compute.kernel', shaderId: 'compute.kernel', workgroupSize: [1, 1, 1] });
  await core.createComputePipeline('compute.kernel', { entryPoint: 'main' });
  const buffer = await core.resources.createGPU(
    { id: 'scene.buffer', type: 'buffer', size: 4, estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true }
  );
  const oldHandle = buffer.handle;
  const oldRenderHandle = core.stats().pipelines.renderHandles;
  const candidate = makeRecoveryRuntime('replacement', { failRender: true });

  await assert.rejects(core.recoverGPUBackend(candidate), error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_FAILED');
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.strictEqual(buffer.handle, oldHandle);
  assert.equal(oldHandle.destroyed, false);
  assert.equal(oldRuntime.state.disposed, 0);
  assert.equal(candidate.state.disposed, 1);
  assert.equal(core.stats().pipelines.renderHandles, oldRenderHandle);
  assert.equal(candidate.state.destroyedCompute.length, 1, 'staged compute pipelines must be released');
  assert.ok(core.shaders.isCompiled('shader.vertex'));
  core.dispose({ forceResources: true });
});

test('Graphics Core rolls back staged shaders when a GPU resource refuses coordinated activation', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime);
  core.shaders.register({ id: 'shader.coordinated', stage: 'vertex', language: 'wgsl', source: 'vertex source' });
  const oldShader = await core.compileShader('shader.coordinated', {}, { backend: 'old' });

  core.resources.register(
    { id: 'gpu.coordinated.activation-refusal', type: 'buffer', domain: 'gpu', estimatedBytes: 4 },
    {
      async prepareRehydrate() {
        return {
          validate() { return true; },
          activate() { return false; },
          finalize() { throw new Error('refused GPU resource must not finalize'); },
          rollback() { return true; }
        };
      }
    }
  );

  const candidate = makeRecoveryRuntime('replacement');
  await assert.rejects(
    core.recoverGPUBackend(candidate),
    error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_FAILED'
  );
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.strictEqual(await core.compileShader('shader.coordinated', {}, { backend: 'old' }), oldShader,
    'shader cache must remain on the previous backend when Resource Core activation fails');
  assert.equal(oldRuntime.state.disposed, 0);
  assert.equal(candidate.state.disposed, 1);
  assert.equal(core.resources.stats().resourceCount, 1);
  core.dispose({ forceResources: true });
});

test('Graphics Core commits a fully staged GPU recovery and releases the old handles', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime);
  core.shaders.register({ id: 'shader.vertex', stage: 'vertex', language: 'wgsl', source: 'vertex' });
  core.shaders.register({ id: 'shader.fragment', stage: 'fragment', language: 'wgsl', source: 'fragment' });
  core.shaders.register({ id: 'compute.kernel', stage: 'compute', language: 'wgsl', source: 'compute' });
  await core.compileShader('shader.vertex', {}, { backend: 'old' });
  await core.compileShader('shader.fragment', {}, { backend: 'old' });
  await core.compileShader('compute.kernel', {}, { backend: 'old' });
  await core.createRenderPipeline('scene.pipeline', {
    vertex: { shaderId: 'shader.vertex' },
    fragment: { shaderId: 'shader.fragment' }
  });
  core.compute.register({ id: 'compute.kernel', shaderId: 'compute.kernel', workgroupSize: [1, 1, 1] });
  await core.createComputePipeline('compute.kernel', { entryPoint: 'main' });
  const buffer = await core.resources.createGPU(
    { id: 'scene.buffer', type: 'buffer', size: 4, estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true }
  );
  buffer.write(new Uint8Array([4, 3, 2, 1]), 0);
  const oldHandle = buffer.handle;
  const candidate = makeRecoveryRuntime('replacement');
  const result = await core.recoverGPUBackend(candidate);

  assert.equal(result.success, true);
  assert.strictEqual(core.gpuRuntime, candidate);
  assert.notStrictEqual(buffer.handle, oldHandle);
  assert.equal(oldHandle.destroyed, true);
  const restoredBuffer = candidate.state.createdResources.find(resource => resource.id === 'scene.buffer');
  assert.deepEqual(restoredBuffer?.initialData, [4, 3, 2, 1],
    'replacement backend must receive the latest bounded recovery shadow as initial data');
  assert.equal(result.pipelineResult.computePipelinesRestored, 1);
  assert.equal(result.pipelineResult.renderPipelinesRestored, 1);
  assert.equal(core.stats().pipelines.computeHandles, 1);
  assert.equal(core.stats().pipelines.renderHandles, 1);
  assert.equal(oldRuntime.state.destroyedCompute.length, 1);
  assert.equal(oldRuntime.state.destroyedRender.length, 1);
  core.dispose({ forceResources: true });
});


test('GPU Resource Core restores from an explicit CPU owner without retaining a duplicate initial-data copy', async () => {
  const source = new Uint8Array([8, 7, 6, 5]);
  let sourceReads = 0;
  let created = null;
  const original = {
    createResource(descriptor, config) { return { id: descriptor.id, initialData: config.initialData }; },
    destroyResource() { return true; }
  };
  const replacement = {
    createResource(descriptor, config) {
      created = { id: descriptor.id, initialData: new Uint8Array(config.initialData) };
      return created;
    },
    destroyResource() { return true; }
  };
  const core = createPStudioGraphicsResourceCore({ backend: original, cpuBudgetBytes: 64 });
  const resource = await core.createGPU(
    { id: 'geometry.vertex', type: 'buffer', estimatedBytes: 4, size: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), getRecoveryData() { sourceReads += 1; return source; } }
  );
  assert.equal(core.stats().cpuShadowBytes, 0, 'provider-backed data must not be duplicated in the resource core');
  const oldHandle = resource.handle;
  const staged = await core.prepareRehydrateGPU(replacement);
  assert.equal(sourceReads, 1);
  assert.deepEqual(Array.from(created.initialData), [8, 7, 6, 5]);
  assert.strictEqual(resource.handle, oldHandle);
  assert.equal(staged.commit(), 1);
  assert.notStrictEqual(resource.handle, oldHandle);
  core.dispose({ force: true });
});

test('Resource Core validates every staged GPU resource before the first handle is switched', async () => {
  const original = {
    createResource(descriptor, config) { return { id: descriptor.id, owner: 'old', initialData: config.initialData }; },
    destroyResource() { return true; },
    writeResource() { return true; }
  };
  const replacement = {
    createResource(descriptor, config) { return { id: descriptor.id, owner: 'replacement', initialData: config.initialData }; },
    destroyResource() { return true; }
  };
  const core = createPStudioGraphicsResourceCore({ backend: original, cpuBudgetBytes: 64 });
  const resource = await core.createGPU(
    { id: 'gpu.preflight.valid', type: 'buffer', estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true }
  );
  const previousHandle = resource.handle;
  let customRollbackCount = 0;
  core.register(
    { id: 'gpu.preflight.invalid', type: 'buffer', domain: 'gpu', estimatedBytes: 4 },
    {
      async prepareRehydrate() {
        return {
          validate() { return false; },
          activate() { throw new Error('invalid transaction must not activate'); },
          finalize() { throw new Error('invalid transaction must not finalize'); },
          rollback() { customRollbackCount += 1; return true; }
        };
      }
    }
  );

  const transaction = await core.prepareRehydrateGPU(replacement);
  assert.throws(
    () => transaction.commit(),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_COMMIT_INVALIDATED'
  );
  assert.strictEqual(resource.handle, previousHandle, 'preflight failure must happen before any resource handle changes');
  assert.equal(previousHandle.owner, 'old');
  assert.equal(customRollbackCount, 1);
  assert.equal(core.remove('gpu.preflight.invalid'), true, 'failed commit must release the Resource Core mutation lock');
  assert.equal(core.remove('gpu.preflight.valid'), true);
  core.dispose();
});

test('Resource Core keeps a fully activated GPU replacement when old-handle finalization fails', async () => {
  const original = {
    createResource(descriptor, config) { return { id: descriptor.id, owner: 'old', initialData: config.initialData }; },
    destroyResource() { return true; },
    writeResource() { return true; }
  };
  const replacement = {
    createResource(descriptor, config) { return { id: descriptor.id, owner: 'replacement', initialData: config.initialData }; },
    destroyResource() { return true; }
  };
  const core = createPStudioGraphicsResourceCore({ backend: original, cpuBudgetBytes: 64 });
  const resource = await core.createGPU(
    { id: 'gpu.finalize.resource', type: 'buffer', estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true }
  );
  core.register(
    { id: 'gpu.finalize.cleanup', type: 'buffer', domain: 'gpu', estimatedBytes: 4 },
    {
      async prepareRehydrate() {
        return {
          validate() { return true; },
          activate() { return true; },
          finalize() { throw new Error('old external resource cleanup failed'); },
          rollback() { return true; }
        };
      }
    }
  );

  const previousHandle = resource.handle;
  const transaction = await core.prepareRehydrateGPU(replacement);
  assert.equal(transaction.commit(), 2);
  assert.notStrictEqual(resource.handle, previousHandle);
  assert.equal(resource.handle.owner, 'replacement');
  assert.equal(core.stats().disposeErrors, 1, 'failed old-resource cleanup must remain observable');
  assert.equal(core.remove('gpu.finalize.cleanup'), true);
  assert.equal(core.remove('gpu.finalize.resource'), true);
  core.dispose();
});

test('Resource Core reverses earlier GPU activations when a later resource refuses activation', async () => {
  const original = {
    createResource(descriptor, config) { return { id: descriptor.id, owner: 'old', initialData: config.initialData }; },
    destroyResource() { return true; },
    writeResource() { return true; }
  };
  const replacement = {
    createResource(descriptor, config) { return { id: descriptor.id, owner: 'replacement', initialData: config.initialData }; },
    destroyResource(resource) { resource.destroyed = true; return true; }
  };
  const core = createPStudioGraphicsResourceCore({ backend: original, cpuBudgetBytes: 64 });
  const resource = await core.createGPU(
    { id: 'gpu.activation.first', type: 'buffer', estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true }
  );
  const previousHandle = resource.handle;
  let rollbackCount = 0;
  let finalizeCount = 0;
  core.register(
    { id: 'gpu.activation.refused', type: 'buffer', domain: 'gpu', estimatedBytes: 4 },
    {
      async prepareRehydrate() {
        return {
          validate() { return true; },
          activate() { return false; },
          finalize() { finalizeCount += 1; return true; },
          rollback() { rollbackCount += 1; return true; }
        };
      }
    }
  );

  const transaction = await core.prepareRehydrateGPU(replacement);
  assert.throws(
    () => transaction.commit(),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_COMMIT_FAILED'
  );
  assert.strictEqual(resource.handle, previousHandle,
    'a prior successful activation must be reversed when a later resource refuses activation');
  assert.equal(previousHandle.owner, 'old');
  assert.equal(finalizeCount, 0, 'no old handles are finalized until every resource activates');
  assert.equal(rollbackCount, 1);
  assert.equal(core.remove('gpu.activation.refused'), true, 'failed activation must release the recovery lock');
  assert.equal(core.remove('gpu.activation.first'), true);
  core.dispose();
});

test('GPU Resource Core fails closed when any registered GPU resource lacks a transactional recovery provider', async () => {
  const core = createPStudioGraphicsResourceCore();
  core.register(
    { id: 'gpu.unrecoverable.external', type: 'buffer', domain: 'gpu', estimatedBytes: 16 },
    { handle: { id: 'external.gpu.handle' } }
  );
  let allocations = 0;
  await assert.rejects(
    core.prepareRehydrateGPU({
      createResource() { allocations += 1; return { handle: {} }; }
    }),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNAVAILABLE' &&
      error.details?.resourceIds?.includes('gpu.unrecoverable.external')
  );
  assert.equal(allocations, 0, 'recovery must reject before allocating a partial replacement');
  assert.equal(core.stats().gpuBytes, 16);
  assert.equal(core.stats().resourceCount, 1);
  core.dispose({ force: true });
});

test('GPU Resource Core refuses to claim recovery when mutable buffer data has no source or bounded CPU shadow', async () => {
  const backend = {
    createResource(descriptor, config) { return { id: descriptor.id, initialData: config.initialData }; },
    writeResource() { return true; },
    destroyResource() { return true; }
  };
  const replacement = { createResource(descriptor, config) { return { id: descriptor.id, initialData: config.initialData }; } };
  const core = createPStudioGraphicsResourceCore({ backend });
  const initialized = await core.createGPU(
    { id: 'buffer.initialized', type: 'buffer', estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]) }
  );
  const initializedHandle = initialized.handle;
  await assert.rejects(
    core.prepareRehydrateGPU(replacement),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_RECOVERY_DATA_UNAVAILABLE'
  );
  assert.strictEqual(initialized.handle, initializedHandle);
  assert.equal(core.remove('buffer.initialized'), true);

  const mutable = await core.createGPU(
    { id: 'buffer.mutable', type: 'buffer', estimatedBytes: 4 },
    { getRecoveryData: () => new Uint8Array([1, 2, 3, 4]) }
  );
  mutable.write(new Uint8Array([4, 3, 2, 1]));
  await assert.rejects(
    core.prepareRehydrateGPU(replacement),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_RECOVERY_WRITES_UNTRACKED'
  );
  core.dispose({ force: true });
});

test('GPU Resource Core includes retained CPU shadows in the shared CPU budget and enforces per-resource caps', async () => {
  let writes = 0;
  const backend = {
    createResource(descriptor, config) { return { id: descriptor.id, initialData: config.initialData }; },
    writeResource() { writes += 1; return true; },
    destroyResource() { return true; }
  };
  const core = createPStudioGraphicsResourceCore({ backend, cpuBudgetBytes: 8, gpuBudgetBytes: 64 });
  const resource = await core.createGPU(
    { id: 'buffer.shadow-budget', type: 'buffer', estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true, maxRetainedCpuBytes: 8 }
  );
  assert.equal(core.stats().cpuBytes, 4);
  assert.equal(core.stats().cpuShadowBytes, 4);
  for (let index = 0; index < 100; index += 1) resource.write(new Uint8Array([5, 6, 7, 8]));
  assert.equal(core.stats().cpuBytes, 4, 'overwriting the same bytes must not grow CPU accounting');
  assert.equal(core.stats().cpuShadowBytes, 4);
  resource.write(new Uint8Array([9, 10, 11, 12]), 4);
  assert.equal(core.stats().cpuBytes, 8, 'extending the buffer shadow must reserve only the new range');
  assert.equal(core.stats().cpuShadowBytes, 8);
  assert.throws(
    () => resource.write(new Uint8Array([13, 14, 15, 16]), 8),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET'
  );
  assert.equal(writes, 101, 'an out-of-budget write must be rejected before reaching the GPU');
  assert.equal(core.remove('buffer.shadow-budget'), true);
  assert.equal(core.stats().cpuBytes, 0);
  assert.equal(core.stats().cpuShadowBytes, 0);
  core.dispose();
});

test('GPU Resource Core does not evict cached CPU data when a shadow cannot fit', async () => {
  const backend = { createResource(descriptor, config) { return { id: descriptor.id }; }, destroyResource() { return true; } };
  const core = createPStudioGraphicsResourceCore({ backend, cpuBudgetBytes: 8, gpuBudgetBytes: 64 });
  const cached = { keep: true };
  core.register({ id: 'cpu.pinned', type: 'buffer', domain: 'cpu', estimatedBytes: 8 }, cached, { pinned: true });
  await assert.rejects(
    core.createGPU(
      { id: 'gpu.shadow', type: 'buffer', estimatedBytes: 4 },
      { initialData: new Uint8Array([1, 2, 3, 4]), retainCpuCopy: true }
    ),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_CPU_SHADOW_BUDGET'
  );
  assert.strictEqual(core.get('cpu.pinned'), cached);
  assert.equal(core.stats().cpuBytes, 8);
  assert.equal(core.stats().cpuShadowBytes, 0);
  core.dispose({ force: true });
});


test('Resource Core freezes resource mutations while an asynchronous restore source is pending', async () => {
  let resolveSource;
  const original = {
    createResource(descriptor, config) { return { id: descriptor.id, initialData: config.initialData }; },
    destroyResource() { return true; }
  };
  const replacement = {
    createResource(descriptor, config) { return { id: descriptor.id, initialData: config.initialData }; },
    destroyResource() { return true; }
  };
  const core = createPStudioGraphicsResourceCore({ backend: original });
  await core.createGPU(
    { id: 'resource.locked', type: 'buffer', estimatedBytes: 4 },
    { initialData: new Uint8Array([1, 2, 3, 4]), getRecoveryData: () => new Promise(resolve => { resolveSource = resolve; }) }
  );
  const resource = core.get('resource.locked');
  await assert.rejects(
    resource.prepareRehydrate(replacement),
    error => error.code === 'PSTUDIO_GRAPHICS_GPU_RESOURCE_REHYDRATE_UNMANAGED'
  );
  const pending = core.prepareRehydrateGPU(replacement);
  for (let attempt = 0; attempt < 10 && typeof resolveSource !== 'function'; attempt += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(typeof resolveSource, 'function', 'the recovery provider must be reached before testing the mutation lock');
  await assert.throws(
    () => core.remove('resource.locked'),
    error => error.code === 'PSTUDIO_GRAPHICS_RESOURCE_RECOVERY_BUSY'
  );
  await assert.rejects(
    core.createGPU({ id: 'resource.racing', type: 'buffer', estimatedBytes: 4 }, {}),
    error => error.code === 'PSTUDIO_GRAPHICS_RESOURCE_RECOVERY_BUSY'
  );
  await assert.throws(
    () => resource.write(new Uint8Array([5, 5, 5, 5])),
    error => error.code === 'PSTUDIO_GRAPHICS_RESOURCE_RECOVERY_BUSY'
  );
  assert.throws(
    () => resource.dispose(),
    error => error.code === 'PSTUDIO_GRAPHICS_RESOURCE_RECOVERY_BUSY'
  );
  resolveSource(new Uint8Array([4, 3, 2, 1]));
  const staged = await pending;
  assert.equal(staged.rollback(), true);
  assert.equal(core.remove('resource.locked'), true);
  core.dispose();
});

test('Shader Core freezes source and compilation mutations during staged replacement compilation', async () => {
  let resolveReplacement;
  const core = createPStudioGraphicsShaderCore({
    compile: async ({ descriptor }) => ({ id: 'old:' + descriptor.id, dispose() {} })
  });
  core.register({ id: 'shader.locked', stage: 'vertex', language: 'wgsl', source: 'old source' });
  await core.compile('shader.locked', {}, { backend: 'old' });
  const stagedPromise = core.prepareRecompileAll({ backend: 'new' }, () => new Promise(resolve => { resolveReplacement = resolve; }));
  await Promise.resolve();
  await assert.throws(
    () => core.register({ id: 'shader.racing', stage: 'fragment', language: 'wgsl', source: 'new source' }),
    error => error.code === 'PSTUDIO_GRAPHICS_SHADER_RECOVERY_BUSY'
  );
  await assert.rejects(
    core.compile('shader.locked', {}, { backend: 'another' }),
    error => error.code === 'PSTUDIO_GRAPHICS_SHADER_RECOVERY_BUSY'
  );
  resolveReplacement({ id: 'new:shader.locked', dispose() {} });
  const staged = await stagedPromise;
  assert.equal(staged.rollback(), true);
  core.register({ id: 'shader.after', stage: 'fragment', language: 'wgsl', source: 'after recovery' });
  core.dispose();
});


test('Graphics Core rejects recovery while compute is in flight and keeps the old runtime active', async () => {
  let finishDispatch;
  const oldRuntime = makeRecoveryRuntime('old', {
    dispatchCompute: () => new Promise(resolve => { finishDispatch = resolve; })
  });
  const core = makeRecoveryCore(oldRuntime);
  core.compute.register({ id: 'kernel.running', shaderId: 'kernel.running', workgroupSize: [1, 1, 1] });
  const pendingDispatch = core.compute.dispatch('kernel.running');
  await Promise.resolve();
  assert.equal(core.compute.stats().inFlight, 1);
  const candidate = makeRecoveryRuntime('replacement');
  await assert.rejects(
    core.recoverGPUBackend(candidate),
    error => error.code === 'PSTUDIO_GRAPHICS_COMPUTE_IN_FLIGHT'
  );
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.equal(candidate.state.initialized, 0);
  finishDispatch(true);
  assert.equal(await pendingDispatch, true);
  core.dispose();
});

test('Graphics Core quiesces compute, lighting, clustered lighting and scene submissions during recovery', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime);
  core.compute.register({ id: 'kernel.paused', shaderId: 'kernel.paused', workgroupSize: [1, 1, 1] });
  core.lighting.set({ id: 'sun', type: 'directional', intensity: 2, direction: [0, -1, 0] });
  core.clusteredLighting.configure({ tilesX: 1, tilesY: 1, tilesZ: 1 });
  core.clusteredLighting.setCluster(0, [0]);

  let finishInitialization;
  const candidate = makeRecoveryRuntime('replacement');
  candidate.initialize = () => new Promise(resolve => { finishInitialization = resolve; });
  const recovery = core.recoverGPUBackend(candidate);
  await Promise.resolve();

  assert.equal(core.compute.stats().paused, true);
  assert.equal(core.lighting.stats().recoveryLocked, true);
  assert.equal(core.clusteredLighting.stats().recoveryLocked, true);
  await assert.rejects(
    core.compute.dispatch('kernel.paused'),
    error => error.code === 'PSTUDIO_GRAPHICS_COMPUTE_RECOVERY_BUSY'
  );
  assert.throws(
    () => core.lighting.set({ id: 'late', type: 'point', position: [0, 1, 0], range: 5 }),
    error => error.code === 'PSTUDIO_GRAPHICS_LIGHTING_RECOVERY_BUSY'
  );
  assert.throws(
    () => core.clusteredLighting.setCluster(0, [1]),
    error => error.code === 'PSTUDIO_GRAPHICS_CLUSTERED_LIGHTING_RECOVERY_BUSY'
  );
  assert.throws(
    () => core.submitScene('scene.during-recovery'),
    error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_BUSY'
  );
  assert.throws(
    () => core.dispose(),
    error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_BUSY'
  );

  finishInitialization({ state: 'ready' });
  const result = await recovery;
  assert.equal(result.success, true);
  assert.equal(core.compute.stats().paused, false);
  assert.equal(core.lighting.stats().recoveryLocked, false);
  assert.equal(core.clusteredLighting.stats().recoveryLocked, false);
  core.dispose();
});

test('Graphics Core rolls back on a replacement lighting upload refusal', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime);
  core.lighting.set({ id: 'sun', type: 'directional', intensity: 2, direction: [0, -1, 0] });
  const candidate = makeRecoveryRuntime('replacement', { failLighting: true });
  await assert.rejects(
    core.recoverGPUBackend(candidate),
    error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_FAILED'
  );
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.equal(candidate.state.disposed, 1);
  assert.equal(core.lighting.stats().lightCount, 1);
  core.dispose();
});

test('Graphics Core rolls back on a replacement clustered-lighting upload refusal', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime);
  core.clusteredLighting.configure({ tilesX: 1, tilesY: 1, tilesZ: 1 });
  core.clusteredLighting.setCluster(0, [0]);
  const candidate = makeRecoveryRuntime('replacement', { failClusteredLighting: true });
  await assert.rejects(
    core.recoverGPUBackend(candidate),
    error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_FAILED'
  );
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.equal(candidate.state.disposed, 1);
  assert.equal(core.clusteredLighting.stats().configured, true);
  core.dispose();
});


test('Lighting Core and Clustered Lighting Core reject recovery locks while uploads are in flight', async () => {
  let finishLighting;
  const lighting = createPStudioGraphicsLightingCore({
    uploadSnapshot: () => new Promise(resolve => { finishLighting = resolve; })
  });
  lighting.set({ id: 'sun', type: 'directional', direction: [0, -1, 0] });
  const lightingUpload = lighting.upload();
  await Promise.resolve();
  assert.equal(lighting.stats().uploadsInFlight, 1);
  assert.throws(
    () => lighting.setRecoveryLocked(true),
    error => error.code === 'PSTUDIO_GRAPHICS_LIGHTING_UPLOAD_IN_FLIGHT'
  );
  finishLighting(true);
  await lightingUpload;
  lighting.setRecoveryLocked(true);
  await assert.rejects(
    lighting.upload(),
    error => error.code === 'PSTUDIO_GRAPHICS_LIGHTING_RECOVERY_BUSY'
  );
  lighting.setRecoveryLocked(false);
  lighting.dispose();

  let finishCluster;
  const clustered = createPStudioGraphicsClusteredLightingCore({
    uploadSnapshot: () => new Promise(resolve => { finishCluster = resolve; })
  });
  clustered.configure({ tilesX: 1, tilesY: 1, tilesZ: 1 });
  clustered.setCluster(0, [0]);
  const clusterUpload = clustered.upload();
  await Promise.resolve();
  assert.equal(clustered.stats().uploadsInFlight, 1);
  assert.throws(
    () => clustered.setRecoveryLocked(true),
    error => error.code === 'PSTUDIO_GRAPHICS_CLUSTERED_LIGHTING_UPLOAD_IN_FLIGHT'
  );
  finishCluster(true);
  await clusterUpload;
  clustered.setRecoveryLocked(true);
  await assert.rejects(
    clustered.upload(),
    error => error.code === 'PSTUDIO_GRAPHICS_CLUSTERED_LIGHTING_RECOVERY_BUSY'
  );
  clustered.setRecoveryLocked(false);
  clustered.dispose();
});


test('Graphics Core releases already-acquired recovery locks when a lighting upload is in flight', async () => {
  let finishUpload;
  const oldRuntime = makeRecoveryRuntime('old');
  const core = makeRecoveryCore(oldRuntime, {
    uploadLightingSnapshot: () => new Promise(resolve => { finishUpload = resolve; })
  });
  core.lighting.set({ id: 'sun', type: 'directional', direction: [0, -1, 0] });
  const pendingUpload = core.lighting.upload();
  await Promise.resolve();
  assert.equal(core.lighting.stats().uploadsInFlight, 1);

  const candidate = makeRecoveryRuntime('replacement');
  await assert.rejects(
    core.recoverGPUBackend(candidate),
    error => error.code === 'PSTUDIO_GRAPHICS_LIGHTING_UPLOAD_IN_FLIGHT'
  );
  assert.equal(candidate.state.initialized, 0);
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.equal(core.compute.stats().paused, false);
  assert.equal(core.lighting.stats().recoveryLocked, false);
  assert.equal(core.clusteredLighting.stats().recoveryLocked, false);

  finishUpload(true);
  await pendingUpload;
  core.dispose();
});


test('Graphics Core fails closed when an injected subsystem cannot participate in recovery quiescence', async () => {
  const oldRuntime = makeRecoveryRuntime('old');
  const legacyCompute = {
    stats() { return { inFlight: 0, kernels: [] }; },
    setCapabilities() { return null; },
    dispose() { return true; }
  };
  const core = makeRecoveryCore(oldRuntime, { compute: legacyCompute });
  const candidate = makeRecoveryRuntime('replacement');
  await assert.rejects(
    core.recoverGPUBackend(candidate),
    error => error.code === 'PSTUDIO_GRAPHICS_RECOVERY_QUIESCE_UNAVAILABLE'
  );
  assert.strictEqual(core.gpuRuntime, oldRuntime);
  assert.equal(candidate.state.initialized, 0);
  core.dispose();
});
