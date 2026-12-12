'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

function fakeDevice() {
  const stats = { buffers: 0, bufferLabels: [], textures: 0, submits: 0, indexedDraws: 0, drawCalls: 0, instanceCounts: [], drawRanges: [], clearValues: [], surfaceCopies: [], renderPipelineDescriptors: [], bufferWrites: 0, textureWrites: 0, textureDescriptors: [], textureUploadLevels: [], samplerDescriptors: [], writeSizes: [], shProbeField: null, frameUniforms: null, skinPaletteBufferCreates: 0, skinPaletteBufferWrites: 0, skinPaletteBufferDestroys: 0 };
  const device = {
    queue: {
      writeBuffer(buffer, offset, data, dataOffset, size) {
        stats.bufferWrites++;
        stats.writeSizes.push(size ?? data.byteLength);
        if (String(buffer?.descriptor?.label || '').startsWith('PStudio Skin Palette ')) stats.skinPaletteBufferWrites++;
        if (buffer?.descriptor?.label === 'PStudio Spatial SH Probe Field') {
          const bytes = data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          stats.shProbeField = new Float32Array(bytes.slice().buffer);
        }
        if (buffer?.descriptor?.label === 'PStudio Frame Uniforms') {
          const bytes = data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          stats.frameUniforms = new Float32Array(bytes.slice().buffer);
        }
      },
      writeTexture(destination, data, layout, size) {
        stats.textureWrites++;
        stats.textureUploadLevels.push({
          label: destination?.texture?.descriptor?.label || '',
          mipLevel: Number(destination?.mipLevel || 0),
          layer: Number(destination?.origin?.z || 0),
          width: Number(size?.width || 0), height: Number(size?.height || 0)
        });
      },
      submit() { stats.submits++; }
    },
    createShaderModule() { return {}; },
    createBindGroupLayout(descriptor) { return { descriptor }; },
    createPipelineLayout(descriptor) { return { descriptor }; },
    createRenderPipeline(descriptor) {
      stats.renderPipelineDescriptors.push(descriptor);
      return { descriptor, getBindGroupLayout(index) { return { index }; } };
    },
    createBuffer(descriptor) {
      stats.buffers++;
      stats.bufferLabels.push(String(descriptor.label || ''));
      const isSkinPalette = String(descriptor.label || '').startsWith('PStudio Skin Palette ');
      if (isSkinPalette) stats.skinPaletteBufferCreates++;
      return {
        size: descriptor.size, descriptor,
        destroy() { if (isSkinPalette) stats.skinPaletteBufferDestroys++; }
      };
    },
    createBindGroup(descriptor) { return descriptor; },
    createTexture(descriptor) {
      stats.textures++;
      stats.textureDescriptors.push(descriptor);
      return { descriptor, createView() { return {}; }, destroy() {} };
    },
    createSampler(descriptor) {
      stats.samplerDescriptors.push(descriptor);
      return { descriptor };
    },
    createCommandEncoder() {
      return {
        beginRenderPass(descriptor = {}) {
          stats.clearValues.push(descriptor.colorAttachments?.[0]?.clearValue ?? null);
          return {
            setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {},
            draw(vertexCount, instanceCount = 1, firstVertex = 0) { stats.drawCalls++; stats.instanceCounts.push(instanceCount); stats.drawRanges.push({ first:firstVertex,count:vertexCount,indexed:false }); }, drawIndexed(indexCount, instanceCount = 1, firstIndex = 0) { stats.indexedDraws++; stats.drawCalls++; stats.instanceCounts.push(instanceCount); stats.drawRanges.push({ first:firstIndex,count:indexCount,indexed:true }); }, end() {}
          };
        },
        copyTextureToBuffer(source, destination, size) {
          stats.surfaceCopies.push({
            source: source?.texture || null,
            buffer: destination?.buffer || null,
            bytesPerRow: destination?.bytesPerRow || 0,
            width: size?.width || 0,
            height: size?.height || 0
          });
        },
        finish() { return {}; }
      };
    },
    destroy() {}
  };
  return { device, stats };
}

test('PStudio independent WebGPU scene adapter renders PStudio data without Three.js', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { createPStudioWebGPUSceneAdapter }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.direct-webgpu',
    geometries: [{
      id: 'geo.triangle',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint16Array([0, 1, 2])
    }],
    materials: [{ id: 'mat.pbr', model: 'pbr', baseColor: [0.8, 0.6, 0.4, 1], roughness: 0.5, emissive: [0.02, 0.01, 0.005] }],
    entities: [{ id: 'triangle', geometryId: 'geo.triangle', materialId: 'mat.pbr' }],
    clearColor: [0.2, 0.3, 0.4, 1]
  });
  const { device, stats } = fakeDevice();
  const canvas = { width: 640, height: 360 };
  const surfaceTexture = { createView() { return {}; } };
  const context = { configure() {}, unconfigure() {}, getCurrentTexture() { return surfaceTexture; } };
  const adapter = createPStudioWebGPUSceneAdapter({ device, canvas, context, gpu: { getPreferredCanvasFormat: () => 'rgba8unorm' } });
  const handle = await adapter.initialize({ canvas });
  assert.equal(handle.getCurrentSurfaceTexture(), surfaceTexture,
    'the scene adapter must expose the active surface texture required by Render Graph readback');
  const frame = {
    scene,
    view: {
      viewProjectionMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      cameraPosition: [0, 0, 3]
    }
  };
  assert.equal(handle.render(frame), true);
  assert.equal(stats.submits, 1);
  assert.deepEqual(stats.clearValues[0], { r: 0.2, g: 0.3, b: 0.4, a: 1 },
    'scene clear colors must be converted to the GPUColor dictionary expected by WebGPU');

  const nonRepresentableScene = createPStudioGraphicsSceneAsset({
    id: 'scene.direct-webgpu.non-representable-transform',
    geometries: [{
      id: 'geo.triangle',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint16Array([0, 1, 2])
    }],
    materials: [{ id: 'mat.pbr', model: 'pbr' }],
    entities: [
      { id: 'valid-transform-a', geometryId: 'geo.triangle', materialId: 'mat.pbr' },
      { id: 'valid-transform-b', geometryId: 'geo.triangle', materialId: 'mat.pbr' },
      {
        id: 'invalid-transform', geometryId: 'geo.triangle', materialId: 'mat.pbr',
        matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, Number.MAX_VALUE, 0, 0, 1]
      }
    ]
  });
  const buffersBeforeRejectedScene = stats.buffers;
  const texturesBeforeRejectedScene = stats.textures;
  assert.throws(() => handle.render({ ...frame, scene: nonRepresentableScene }), /representable as finite Float32/);
  assert.equal(stats.buffers, buffersBeforeRejectedScene,
    'a rejected transform must not allocate GPU buffers before the scene is accepted');
  assert.equal(stats.textures, texturesBeforeRejectedScene,
    'a rejected transform must not allocate GPU textures before the scene is accepted');
  const texturesAfterRejectedScene = stats.textures;
  assert.equal(stats.indexedDraws, 1);
  assert.ok(stats.renderPipelineDescriptors.some(pipeline =>
    pipeline.label === 'PStudio Independent Scene PBR Opaque' && pipeline.depthStencil?.depthCompare === 'less-equal'),
    'the opaque color pass must accept equal depth values written by the depth prepass');
  assert.equal(stats.bufferLabels.filter(label => label.startsWith('PStudio Instance Batch ')).length, 1,
    'a rejected batch must not allocate or replace the existing GPU instance buffer');
  assert.ok(texturesAfterRejectedScene >= 16, 'depth, IBL, shadow and material textures are allocated for the scene');
  assert.ok(stats.writeSizes.every(size => size % 4 === 0), 'WebGPU queue writes must be four-byte aligned');
  assert.equal(handle.render(frame), true);
  assert.equal(stats.submits, 2);
  assert.equal(stats.bufferLabels.filter(label => label.startsWith('PStudio Instance Batch ')).length, 1,
    'the rejected scene must not leave a partial instance batch that forces another GPU instance allocation');
  assert.equal(stats.textures, texturesAfterRejectedScene, 'the next valid frame reuses every texture allocated before the rejected scene');

  const steadyMetrics = handle.getMetrics();
  assert.equal(steadyMetrics.instanceCpuBufferAllocations, 1);
  assert.equal(steadyMetrics.instanceCpuCapacityBytes, 128);

  const crowdedScene = createPStudioGraphicsSceneAsset({
    id: 'scene.direct-webgpu.crowded',
    geometries: [{
      id: 'geo.triangle',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint16Array([0, 1, 2])
    }],
    materials: [{ id: 'mat.pbr', model: 'pbr', baseColor: [0.8, 0.6, 0.4, 1], roughness: 0.5, emissive: [0.02, 0.01, 0.005] }],
    entities: ['triangle-a', 'triangle-b', 'triangle-c'].map(id => ({ id, geometryId: 'geo.triangle', materialId: 'mat.pbr' })),
    clearColor: [0.2, 0.3, 0.4, 1]
  });
  assert.equal(handle.render({ ...frame, scene: crowdedScene }), true);
  const grownMetrics = handle.getMetrics();
  assert.equal(grownMetrics.instanceCpuBufferAllocations, 2, 'the CPU staging buffer grows once when the batch exceeds capacity');
  assert.equal(grownMetrics.instanceCpuCapacityBytes, 512, 'instance staging capacity grows geometrically to four entries');
  const uploadBytesBeforeSteadyFrame = grownMetrics.instanceCpuUploadBytes;

  assert.equal(handle.render({ ...frame, scene: crowdedScene }), true);
  const crowdedSteadyMetrics = handle.getMetrics();
  assert.equal(crowdedSteadyMetrics.instanceCpuBufferAllocations, 2, 'steady-state multi-instance frames must not reallocate CPU staging memory');
  assert.equal(crowdedSteadyMetrics.instanceCpuCapacityBytes, 512);
  assert.equal(crowdedSteadyMetrics.instanceCpuUploadBytes - uploadBytesBeforeSteadyFrame, 384,
    'only the active three instance records are uploaded each frame, not the full capacity');

  const hiddenScene = createPStudioGraphicsSceneAsset({
    id: 'scene.direct-webgpu.hidden-batch',
    geometries: [{
      id: 'geo.triangle',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint16Array([0, 1, 2])
    }],
    materials: [{ id: 'mat.pbr', model: 'pbr' }],
    entities: [{ id: 'hidden-triangle', geometryId: 'geo.triangle', materialId: 'mat.pbr', visible: false }]
  });
  assert.equal(handle.render({ ...frame, scene: hiddenScene }), true);
  assert.equal(handle.getMetrics().instanceCpuCapacityBytes, 0,
    'pruning a batch that is no longer present releases its CPU staging memory');

  assert.equal(handle.dispose(), true);
  assert.equal(handle.getMetrics().instanceCpuCapacityBytes, 0,
    'disposing the scene releases all per-batch CPU staging capacity');
});

test('PGEI records calibrated PVCS texture readback in the same scene submission', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.pvcs-readback',
    geometries: [{ id: 'triangle', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }],
    materials: [{ id: 'material', model: 'unlit', baseColor: [0.8, 0.4, 0.2, 1] }],
    entities: [{ id: 'entity', geometryId: 'triangle', materialId: 'material' }]
  });
  const { device, stats } = fakeDevice();
  const surfaceTexture = { createView() { return { surface: true }; } };
  const canvas = { width: 640, height: 360 };
  const readbackBuffer = { label: 'pgei-test-readback' };
  const frame = {
    scene,
    view: {
      viewProjectionMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      cameraPosition: [0, 0, 3]
    },
    readbackRequest: { buffer: readbackBuffer, width: 640, height: 360, bytesPerRow: 2560 }
  };
  assert.equal(renderPStudioGraphicsSceneFrame(frame, {
    device, canvas,
    getCapabilities: () => ({ format: 'bgra8unorm' }),
    getCurrentSurfaceTexture: () => surfaceTexture
  }, {}), true);
  assert.equal(stats.surfaceCopies.length, 1);
  assert.equal(stats.surfaceCopies[0].source, surfaceTexture);
  assert.equal(stats.surfaceCopies[0].buffer, readbackBuffer);
  assert.deepEqual(
    [stats.surfaceCopies[0].width, stats.surfaceCopies[0].height, stats.surfaceCopies[0].bytesPerRow],
    [640, 360, 2560]
  );
});

test('independent WebGPU scene renderer rejects unsupported PBR features instead of silently degrading', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.textured',
    geometries: [{ id: 'geo', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }],
    materials: [{ id: 'mat', model: 'pbr', textures: ['albedo'] }],
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  assert.throws(() => renderPStudioGraphicsSceneFrame({ scene }, { device: {} }, {}), /without legacy texture feature flags/);
});

test('independent WebGPU scene renderer batches repeated geometry and materials into instanced draws', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const entities = Array.from({ length: 128 }, (_, index) => {
    const matrixWorld = identity();
    matrixWorld[12] = index * 1.25;
    return { id: 'foliage-' + index, geometryId: 'geo.shared-tree', materialId: 'mat.shared-leaves', matrixWorld };
  });
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.instanced-foliage',
    geometries: [{
      id: 'geo.shared-tree',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint16Array([0, 1, 2])
    }],
    materials: [{ id: 'mat.shared-leaves', model: 'pbr', baseColor: [0.25, 0.6, 0.2, 1], roughness: 0.8 }],
    entities
  });
  const { device, stats } = fakeDevice();
  const api = {
    device, canvas: { width: 1280, height: 720 },
    getCapabilities: () => ({ format: 'rgba8unorm' }),
    getCurrentSurfaceView: () => ({})
  };
  const state = {};
  const frame = {
    scene,
    view: { viewProjectionMatrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), cameraPosition: [0, 0, 3] }
  };
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  assert.equal(stats.drawCalls, 1, '128 entities sharing geometry/material should submit one draw call');
  assert.deepEqual(stats.instanceCounts, [128], 'all 128 transforms must be submitted as GPU instances');
  assert.equal(stats.buffers, 7, 'geometry, frame, material, instance and shared identity-skin GPU buffers are reused');
  assert.equal(stats.writeSizes.every(size => size % 4 === 0), true, 'instance and uniform uploads must be four-byte aligned');
  renderPStudioGraphicsSceneFrame(frame, api, state);
  assert.equal(stats.drawCalls, 2);
  assert.equal(stats.buffers, 7, 'steady-state instanced frames must reuse their GPU buffers including the identity skin palette');
  assert.equal(stats.textures, 16, 'depth, IBL, shadow, ten base material slots and one extension array must be reused');
});

test('independent WebGPU PBR path samples PStudio-owned sRGB base-color textures', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame, PSTUDIO_WEBGPU_SCENE_WGSL }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.textured-pbr',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0], uvs: [0,0,1,0,0,1], indices: [0,1,2] }],
    textures: [{ id: 'albedo', width: 1, height: 1, data: new Uint8Array([255, 128, 64, 255]), format: 'rgba8unorm-srgb' }],
    materials: [{ id: 'mat', model: 'pbr', baseColor: [0.8,0.8,0.8,1], baseColorTextureId: 'albedo' }],
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device, stats } = fakeDevice();
  const api = { device, canvas: { width: 640, height: 360 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  assert.equal(renderPStudioGraphicsSceneFrame({
    scene,
    view: { viewProjectionMatrix: new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]), cameraPosition: [0,0,3] }
  }, api, {}), true);
  assert.equal(stats.textureWrites, 13, 'Base Color, IBL, diffuse IBL and nine base-map fallback textures upload once');
  assert.equal(stats.textures, 16, 'depth, IBL, shadow, Base Color, nine base fallbacks, one extension array and diffuse IBL are allocated');
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureSample\(baseColorTexture, baseColorSampler/);
  assert.equal(scene.textures[0].format, 'rgba8unorm-srgb', 'the owned Base Color texture retains its sRGB encoding');
});



test('independent WebGPU material samples glTF Transmission and Volume textures', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame, PSTUDIO_WEBGPU_SCENE_WGSL }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.transmission-volume',
    geometries: [{
      id: 'geo.glass',
      positions: [0,0,0,1,0,0,0,1,0],
      uvs: [0,0,1,0,0,1],
      indices: [0,1,2]
    }],
    textures: [
      { id: 'glass.transmission', width: 1, height: 1, data: new Uint8Array([192,0,0,255]), format: 'rgba8unorm' },
      { id: 'glass.thickness', width: 1, height: 1, data: new Uint8Array([0,160,0,255]), format: 'rgba8unorm' },
      { id: 'glass.clearcoat', width: 1, height: 1, data: new Uint8Array([180,0,0,255]), format: 'rgba8unorm' },
      { id: 'glass.clearcoat-roughness', width: 1, height: 1, data: new Uint8Array([0,96,0,255]), format: 'rgba8unorm' },
      { id: 'glass.clearcoat-normal', width: 1, height: 1, data: new Uint8Array([128,128,255,255]), format: 'rgba8unorm' },
      { id: 'glass.sheen-color', width: 1, height: 1, data: new Uint8Array([200,120,180,255]), format: 'rgba8unorm-srgb' },
      { id: 'glass.sheen-roughness', width: 1, height: 1, data: new Uint8Array([0,0,0,210]), format: 'rgba8unorm' },
      { id: 'glass.specular', width: 1, height: 1, data: new Uint8Array([0,0,0,180]), format: 'rgba8unorm' },
      { id: 'glass.specular-color', width: 1, height: 1, data: new Uint8Array([180,190,210,255]), format: 'rgba8unorm-srgb' }
    ],
    materials: [{
      id: 'mat.glass', model: 'pbr', transmission: 0.8, thickness: 0.6, ior: 1.45,
      attenuationDistance: 3, attenuationColor: [0.8,0.9,0.7],
      clearcoat: 0.7, clearcoatRoughness: 0.25, clearcoatNormalScale: 0.6,
      sheen: 0.5, sheenColor: [0.5,0.4,0.6],
      textureIds: {
        transmission: 'glass.transmission', thickness: 'glass.thickness',
        clearcoat: 'glass.clearcoat', clearcoatRoughness: 'glass.clearcoat-roughness',
        clearcoatNormal: 'glass.clearcoat-normal', sheenColor: 'glass.sheen-color',
        sheenRoughness: 'glass.sheen-roughness', specular: 'glass.specular',
        specularColor: 'glass.specular-color'
      },
      textureTransforms: {
        transmission: { offset: [0,0], scale: [1,1], rotation: 0, texCoord: 0 },
        thickness: { offset: [0,0], scale: [1,1], rotation: 0, texCoord: 0 }
      }
    }],
    entities: [{ id: 'entity.glass', geometryId: 'geo.glass', materialId: 'mat.glass' }]
  });
  const { device, stats } = fakeDevice();
  const api = { device, canvas: { width: 640, height: 360 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const state = {};
  const frame = {
    scene,
    view: { viewProjectionMatrix: new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]), cameraPosition: [0,0,3] }
  };
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  for (const id of ['glass.transmission','glass.thickness']) {
    assert.equal(state.textures.has(id), true, 'directly sampled GPU texture must be retained: ' + id);
  }
  const packedExtensions = state.materials.get('mat.glass').extensionTexture;
  assert.ok(packedExtensions, 'the seven extended glTF maps must be packed into one GPU texture array');
  assert.equal(packedExtensions.descriptor.size.depthOrArrayLayers, 7, 'every glTF extension map gets a stable array layer');
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  assert.equal(state.materials.get('mat.glass').extensionTexture, packedExtensions, 'packed extension texture array must survive consecutive frames');
  for (const id of ['glass.transmission','glass.thickness']) {
    assert.equal(state.textures.has(id), true, 'directly sampled GPU texture must survive consecutive frames: ' + id);
  }
  assert.equal(stats.textureWrites, 20, 'seven extension-array maps, two direct extension maps, eight base-map fallbacks, neutral IBL, diffuse IBL and BRDF fallback upload once');
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureSample\(transmissionTexture, transmissionSampler/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureSample\(thicknessTexture, thicknessSampler/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureSample\(extensionMapTexture, extensionMapSampler/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureSample\(extensionMapTexture, extensionMapSampler/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureSample\(extensionMapTexture, extensionMapSampler/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureFlags5\.x/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureFlags5\.y/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /textureFlags5\.z/);
  const shadowFunction = PSTUDIO_WEBGPU_SCENE_WGSL.slice(PSTUDIO_WEBGPU_SCENE_WGSL.indexOf('fn shadowVisibility('), PSTUDIO_WEBGPU_SCENE_WGSL.indexOf('fn evaluateSHProbeIrradiance('));
  assert.ok(PSTUDIO_WEBGPU_SCENE_WGSL.includes('textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[29].z > 0.5), 28u), 4)'));
  assert.ok(PSTUDIO_WEBGPU_SCENE_WGSL.includes('textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[31].z > 0.5), 30u), 5)'));
  assert.ok(PSTUDIO_WEBGPU_SCENE_WGSL.includes('textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[33].z > 0.5), 32u), 6)'));
  assert.ok(shadowFunction.includes('textureDimensions(shadowTexture)'));
  assert.ok(shadowFunction.includes('textureSampleCompare(shadowTexture, shadowSampler, sampleUv, safeDepth)'));
  assert.ok(shadowFunction.includes('visibility / 9.0'));
  assert.ok(shadowFunction.includes('return select(1.0, visibility / 9.0, enabled && inBounds)'));
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /max\(distance \* distance, 0\.01\)/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /let diffuseFresnel = fresnelSchlick\(ndotv,/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /\(vec3<f32>\(1\.0\) - diffuseFresnel\) \* \(1\.0 - metallic\)/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /let clearcoatAttenuation = vec3<f32>\(1\.0\) - clearcoat \* clearcoatFresnel/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /direct = direct \* clearcoatAttenuation \+/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /ambient = ambient \* clearcoatAttenuation \+/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /let specularOcclusion = clamp\(pow\(/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /diffuseAmbient \* ambientOcclusion \+ specularIbl/);
  assert.equal(shadowFunction.includes('if ('), false, 'shadow comparison sampling must remain outside non-uniform control flow');
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /refract\(-v, n/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /volumeAttenuation/);
});


test('independent PBR renderer binds a Render Graph integrated BRDF LUT instead of its neutral fallback', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame, PSTUDIO_WEBGPU_SCENE_WGSL }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.brdf-lut',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr', roughness: 0.45 }],
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device } = fakeDevice();
  const api = { device, canvas: { width: 320, height: 180 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const brdfLutView = { id: 'render-graph-brdf-lut-view' };
  const state = {};
  assert.equal(renderPStudioGraphicsSceneFrame({
    scene,
    view: { viewProjectionMatrix: new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]), cameraPosition: [0,0,3] },
    renderTarget: { brdfLutView }
  }, api, state), true);
  assert.equal(state.frameBindGroup.entries.find(entry => entry.binding === 6).resource, brdfLutView);
  assert.ok(state.brdfLutSampler);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /brdfLutTexture/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /brdfLookup\.x/);
});

test('independent WebGPU renderer draws each geometry material group with correct element ranges', async () => {
  const { createPStudioGraphicsSceneAsset } = await import('../static/pstudio_graphics_scene_asset.mjs');
  const { renderPStudioGraphicsSceneFrame } = await import('../static/pstudio_graphics_webgpu_scene_renderer.mjs');
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.material-groups',
    geometries: [{
      id: 'geo.grouped',
      positions: [0,0,0,1,0,0,0,1,0, 1,0,0,1,1,0,0,1,0],
      indices: [0,1,2,3,4,5],
      groups: [{ start:0,count:3,materialIndex:0 },{ start:3,count:3,materialIndex:1 }]
    }],
    materials: [
      { id:'mat.red',model:'pbr',baseColor:[1,0,0,1] },
      { id:'mat.blue',model:'pbr',baseColor:[0,0,1,1] }
    ],
    entities: [{ id:'mesh',geometryId:'geo.grouped',materialIds:['mat.red','mat.blue'] }]
  });
  const {device,stats}=fakeDevice();
  const api={device,canvas:{width:640,height:360},getCapabilities:()=>({format:'rgba8unorm'}),getCurrentSurfaceView:()=>({})};
  assert.equal(renderPStudioGraphicsSceneFrame({scene,view:{viewProjectionMatrix:new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]),cameraPosition:[0,0,3]}},api,{}),true);
  assert.equal(stats.drawCalls,2);
  assert.deepEqual(stats.drawRanges,[{first:0,count:3,indexed:true},{first:3,count:3,indexed:true}]);
});

test('independent WebGPU PBR frame uniforms include additional directional, point and spot lights', async () => {
  const { createPStudioGraphicsSceneAsset } = await import('../static/pstudio_graphics_scene_asset.mjs');
  const { renderPStudioGraphicsSceneFrame, PSTUDIO_WEBGPU_SCENE_WGSL } = await import('../static/pstudio_graphics_webgpu_scene_renderer.mjs');
  const scene=createPStudioGraphicsSceneAsset({
    id:'scene.lights',
    geometries:[{id:'geo',positions:[0,0,0,1,0,0,0,1,0]}],
    materials:[{id:'mat',model:'pbr'}],
    entities:[{id:'entity',geometryId:'geo',materialId:'mat'}],
    lighting:{lights:[
      {type:'directional',direction:[0,-1,0],color:[1,.9,.8],intensity:2},
      {type:'point',position:[1,2,3],color:[.8,.7,.6],intensity:4,range:15},
      {type:'spot',position:[0,4,0],direction:[0,-1,0],intensity:8,range:20,innerConeCos:.95,outerConeCos:.8}
    ]}
  });
  const {device,stats}=fakeDevice();
  const api={device,canvas:{width:640,height:360},getCapabilities:()=>({format:'rgba8unorm'}),getCurrentSurfaceView:()=>({})};
  renderPStudioGraphicsSceneFrame({scene,view:{viewProjectionMatrix:new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]),cameraPosition:[0,0,3]}},api,{});
  assert.ok(stats.writeSizes.includes(752),'frame uniform buffer must pack lights, hemisphere-ground color, and tone-mapping exposure');
  assert.ok(Math.abs((stats.frameUniforms?.[184] ?? NaN) - 1.12) < 1e-6, 'PGEI defaults to the same 1.12 exposure as the Three.js r187 production renderer');
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/pstudioThreeACESFilmicToneMapping\(linearColor, frame\.toneMapping\.x\)/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/pstudioRRTAndODTFit/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/0\.59719, 0\.35458, 0\.04823/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/frame\.lights\[index\]/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/frame\.ambientGroundColor/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/hemisphereAmbient \* frame\.ambientColor\.w \+ diffuseIbl \* frame\.sunDirection\.w \+ spatialIrradiance/,
    'Hemisphere irradiance must pass through the same Lambertian 1/pi normalization as diffuse IBL and SH irradiance');
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/frame\.sunDirection\.w/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/let rangeRatioSquared = rangeRatio \* rangeRatio/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/let rangeFade = max\(1\.0 - rangeRatioSquared \* rangeRatioSquared, 0\.0\)/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/attenuation \*= rangeFade \* rangeFade/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/smoothstep\(light\.cone\.y, light\.cone\.x/);
  assert.throws(()=>createPStudioGraphicsSceneAsset({
    id:'scene.too-many-lights',geometries:[{id:'g',positions:[0,0,0,1,0,0,0,1,0]}],
    materials:[{id:'m'}],entities:[{id:'e',geometryId:'g',materialId:'m'}],
    lighting:{lights:Array.from({length:9},()=>({type:'point'}))}
  }),/up to eight/);
});

test('independent WebGPU renderer evaluates PStudio animation before scene submission',async()=>{
 const [{createPStudioGraphicsSceneAsset},{createPStudioAnimationClip},{renderPStudioGraphicsSceneFrame}]=await Promise.all([
  import('../static/pstudio_graphics_scene_asset.mjs'),
  import('../static/pstudio_graphics_animation_core.mjs'),
  import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
 ]);
 const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
 const animation=createPStudioAnimationClip({id:'clip.move',tracks:[
  {targetId:'node.mesh',path:'translation',times:[0,1],values:[0,0,0,2,0,0]}
 ]});
 const scene=createPStudioGraphicsSceneAsset({
  id:'scene.animated',
  geometries:[{id:'geo',positions:[0,0,0,1,0,0,0,1,0]}],
  materials:[{id:'mat',model:'pbr'}],
  nodes:[{id:'node.mesh',translation:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1],matrix:identity,worldMatrix:identity}],
  animations:[animation],
  entities:[{id:'entity',nodeId:'node.mesh',geometryId:'geo',materialId:'mat'}]
 });
 const {device,stats}=fakeDevice();
 const api={device,canvas:{width:320,height:180},getCapabilities:()=>({format:'rgba8unorm'}),getCurrentSurfaceView:()=>({})};
 assert.equal(renderPStudioGraphicsSceneFrame({
  scene,animation:{clipId:'clip.move',timeSeconds:.5,loop:false},
  view:{viewProjectionMatrix:new Float32Array(identity),cameraPosition:[0,0,3]}
 },api,{}),true);
 assert.equal(stats.drawCalls,1);
 assert.equal(stats.submits,1);
});

test('independent WebGPU renderer resolves static skin and morph deformation before GPU upload',async()=>{
 const [{createPStudioGraphicsSceneAsset},{createPStudioSkinDescriptor},{renderPStudioGraphicsSceneFrame}]=await Promise.all([
  import('../static/pstudio_graphics_scene_asset.mjs'),
  import('../static/pstudio_graphics_animation_core.mjs'),
  import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
 ]);
 const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
 const meshWorld=identity.slice();meshWorld[12]=2;
 const scene=createPStudioGraphicsSceneAsset({
  id:'scene.static-skinned',
  geometries:[{id:'geo',positions:[0,0,0,1,0,0,0,1,0],jointIndices:[0,0,0,0,0,0,0,0,0,0,0,0],jointWeights:[1,0,0,0,1,0,0,0,1,0,0,0],morphTargets:[{positions:[0,0,0,0,0,0,0,1,0]}]}],
  materials:[{id:'mat',model:'pbr'}],
  nodes:[
   {id:'node.mesh',translation:[2,0,0],rotation:[0,0,0,1],scale:[1,1,1],matrix:meshWorld,worldMatrix:meshWorld},
   {id:'node.joint',translation:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1],matrix:identity,worldMatrix:identity}
  ],
  skins:[createPStudioSkinDescriptor({id:'skin',joints:['node.joint'],inverseBindMatrices:[identity]})],
  entities:[{id:'entity',nodeId:'node.mesh',geometryId:'geo',materialId:'mat',skinId:'skin',morphWeights:[1]}]
 });
 const {device,stats}=fakeDevice();
 const api={device,canvas:{width:320,height:180},getCapabilities:()=>({format:'rgba8unorm'}),getCurrentSurfaceView:()=>({})};
 const state={};
 assert.equal(renderPStudioGraphicsSceneFrame({scene,view:{viewProjectionMatrix:new Float32Array(identity),cameraPosition:[0,0,3]}},api,state),true);
 assert.equal(stats.drawCalls,1);
 assert.equal(stats.submits,1);
 assert.equal(state.bindPoseCache.size,1);
 const resolved=[...state.bindPoseCache.values()][0];
 assert.equal(resolved.entities[0].skinId,'skin','skin remains attached so the vertex stage can execute the joint palette');
 assert.equal(resolved.entities[0].morphWeights.length,0,'morph targets are resolved once before the skinned vertex stream is uploaded');
 assert.ok(Math.abs(resolved.entities[0].skinPalette[0][12]+2)<1e-6,'mesh-local joint palette includes the inverse mesh-world transform');
 const deformed=resolved.geometries.find(item=>item.id===resolved.entities[0].geometryId);
 assert.ok(deformed,'morph deltas are resolved before GPU skinning');
 assert.equal(deformed.jointIndices.length,12);
 assert.equal(deformed.jointWeights.length,12);
 assert.equal(deformed.morphTargets.length,0);
 assert.match((await import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')).PSTUDIO_WEBGPU_SCENE_WGSL,/skin\.matrices\[indices\.x\]/);
});




test('independent WebGPU renderer runs spatial SH multi-bounce before uploading its probe field', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const identity = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const sourceCoefficients = Array.from({ length: 9 }, (_, index) => [index === 0 ? 0.7 : 0, index === 0 ? 0.5 : 0, index === 0 ? 0.3 : 0]);
  const zeroCoefficients = Array.from({ length: 9 }, () => [0,0,0]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.gi-runtime',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    lighting: {
      shGrid: { min: [0,0,0], max: [2,1,1], dimensions: [2,1,1] },
      shProbes: [
        { position: [0,0,0], coefficients: sourceCoefficients, albedo: [0.7,0.6,0.5] },
        { position: [2,0,0], coefficients: zeroCoefficients, albedo: [0.7,0.6,0.5] }
      ]
    },
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device, stats } = fakeDevice();
  const api = { device, canvas: { width: 320, height: 180 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const state = {};
  const frame = {
    scene, gi: { bounces: 3, bounceEnergy: 0.22, radius: 3 },
    view: { viewProjectionMatrix: identity, cameraPosition: [0,0,3] }
  };
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  assert.equal(state.giProbeCache.diagnostics.bounceCount, 3);
  assert.ok(stats.shProbeField, 'multi-bounce SH field should upload to GPU storage');
  assert.ok(stats.shProbeField[60] > 0, 'a neighboring probe should receive propagated low-frequency radiance');
  assert.equal(stats.shProbeField[1296], 1, 'the default visibility matrix is fully open');
  assert.equal(state.shProbeCpuBufferAllocations, 1, 'the CPU SH staging allocation is created once');
  assert.equal(state.shProbeGpuUploadCount, 1, 'the first probe field is uploaded once');
  assert.equal(state.shProbeUploadedBytes, 9280, 'the bounded SH field is transferred once');
  const staging = state.shProbeStagingBuffer;
  const cached = state.giProbeCache;
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  assert.equal(state.giProbeCache, cached, 'unchanged source probes should reuse the multi-bounce solution');
  assert.equal(state.shProbeStagingBuffer, staging, 'steady-state frames reuse the CPU staging allocation');
  assert.equal(state.shProbeCpuBufferAllocations, 1);
  assert.equal(state.shProbeGpuUploadCount, 1, 'unchanged probe data is not uploaded again');
  assert.equal(state.shProbeUploadCacheHits, 1, 'the unchanged immutable probe field takes the cache-hit path');

  const changedCoefficients = sourceCoefficients.map(rgb => rgb.map(value => value * 0.75));
  const updatedScene = createPStudioGraphicsSceneAsset({
    id: 'scene.gi-runtime-updated',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    lighting: {
      shGrid: { min: [0,0,0], max: [2,1,1], dimensions: [2,1,1] },
      shProbes: [
        { position: [0,0,0], coefficients: changedCoefficients, albedo: [0.7,0.6,0.5] },
        { position: [2,0,0], coefficients: zeroCoefficients, albedo: [0.7,0.6,0.5] }
      ]
    },
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  assert.equal(renderPStudioGraphicsSceneFrame({ ...frame, scene: updatedScene }, api, state), true);
  assert.equal(state.shProbeStagingBuffer, staging, 'a changed field reuses the existing staging allocation');
  assert.equal(state.shProbeCpuBufferAllocations, 1);
  assert.equal(state.shProbeGpuUploadCount, 2, 'a new immutable scene lighting descriptor triggers exactly one new upload');
});


test('independent WebGPU GI recomputes when baked directional visibility changes', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const identity = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const source = Array.from({ length: 9 }, (_, index) => [index === 0 ? 1 : 0, 0, 0]);
  const zero = Array.from({ length: 9 }, () => [0, 0, 0]);
  const makeScene = visibility => createPStudioGraphicsSceneAsset({
    id: 'scene.gi-visibility-cache',
    revision: 1,
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    lighting: {
      shProbes: [
        { position: [0,0,0], coefficients: source, albedo: [1,1,1] },
        { position: [1,0,0], coefficients: zero, albedo: [1,1,1] }
      ],
      shVisibility: visibility
    },
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device, stats } = fakeDevice();
  const api = { device, canvas: { width: 320, height: 180 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const state = {};
  const frame = { gi: { bounces: 1, bounceEnergy: 0.4, radius: 2 }, view: { viewProjectionMatrix: identity, cameraPosition: [0,0,3] } };
  const openScene = makeScene([[1,0],[1,1]]);
  assert.equal(renderPStudioGraphicsSceneFrame({ ...frame, scene: openScene }, api, state), true);
  const openCache = state.giProbeCache;
  assert.ok(openCache.probes[1].coefficients[0] > 0);
  const blockedScene = makeScene([[1,0],[0,1]]);
  assert.equal(renderPStudioGraphicsSceneFrame({ ...frame, scene: blockedScene }, api, state), true);
  assert.notEqual(state.giProbeCache, openCache, 'visibility is part of the GI solution cache identity');
  assert.equal(state.giProbeCache.probes[1].coefficients[0], 0, 'a blocked probe path must not reuse stale bounced radiance');
  assert.equal(stats.shProbeField[1297], 0, 'the GPU field carries blocked target-0/source-1 visibility');
  assert.equal(stats.shProbeField[1328], 0, 'the GPU field carries blocked target-1/source-0 visibility');
});

test('independent WebGPU PBR evaluates a validated spatial SH probe volume', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame, PSTUDIO_WEBGPU_SCENE_WGSL }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const identity = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const coefficients = Array.from({ length: 9 }, (_, index) => [index === 0 ? 0.5 : 0, index === 0 ? 0.4 : 0, index === 0 ? 0.3 : 0]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.spatial-sh',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr', baseColor: [0.8,0.7,0.6,1] }],
    lighting: {
      shGrid: { min: [0,0,0], max: [2,1,1], dimensions: [2,1,1] },
      shProbes: [
        { position: [0,0,0], coefficients },
        { position: [2,0,0], coefficients: coefficients.map(rgb => rgb.map(value => value * 0.5)) }
      ]
    },
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device, stats } = fakeDevice();
  const api = { device, canvas: { width: 320, height: 180 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const state = {};
  assert.equal(renderPStudioGraphicsSceneFrame({
    scene,
    view: { viewProjectionMatrix: identity, cameraPosition: [0,0,3] }
  }, api, state), true);
  assert.equal(state.shProbeBuffer.size, 9280, 'the bounded SH field includes the 32×32 visibility matrix');
  assert.equal(state.frameBindGroup.entries.find(entry => entry.binding === 5).resource.buffer, state.shProbeBuffer);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /evaluateSHProbeIrradiance/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /shField\.gridDims/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /shProbeTransmission/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /visibility: array<vec4<f32>, 256>/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /let diffuseAmbient = albedo .*spatialIrradiance/);
  assert.equal(stats.drawCalls, 1);
  assert.equal(renderPStudioGraphicsSceneFrame({
    scene,
    view: { viewProjectionMatrix: identity, cameraPosition: [0,0,3] }
  }, api, state), true);
  assert.equal(stats.buffers, 6, 'steady-state SH probe rendering reuses the single field buffer');
});


test('independent WebGPU renderer measures GPU frame duration with timestamp-query without CPU substitution', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.gpu-timestamp',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device, stats } = fakeDevice();
  device.features = new Set(['timestamp-query']);
  device.createQuerySet = descriptor => ({
    descriptor, values: new BigUint64Array(Number(descriptor.count)),
    destroy() {}
  });
  device.createBuffer = descriptor => {
    stats.buffers++;
    const data = new ArrayBuffer(descriptor.size);
    return {
      size: descriptor.size, descriptor, data,
      mapAsync: async () => true,
      getMappedRange: () => data,
      unmap() {},
      destroy() {}
    };
  };
  const originalEncoder = device.createCommandEncoder;
  device.createCommandEncoder = descriptor => {
    const encoder = originalEncoder(descriptor);
    return {
      ...encoder,
      writeTimestamp(querySet, index) {
        querySet.values[index] = index === 0 ? 1_000_000n : 4_500_000n;
      },
      resolveQuerySet(querySet, firstQuery, queryCount, destination, destinationOffset) {
        new BigUint64Array(destination.data, destinationOffset, queryCount)
          .set(querySet.values.slice(firstQuery, firstQuery + queryCount));
      },
      copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
        new Uint8Array(destination.data, destinationOffset, size)
          .set(new Uint8Array(source.data, sourceOffset, size));
      }
    };
  };
  const api = {
    device, canvas: { width: 320, height: 180 },
    getCapabilities: () => ({ format: 'rgba8unorm' }),
    getCurrentSurfaceView: () => ({})
  };
  const state = {};
  assert.equal(renderPStudioGraphicsSceneFrame({
    scene,
    view: { viewProjectionMatrix: new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]), cameraPosition: [0,0,3] }
  }, api, state), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.gpuTiming.gpuTimingFresh, true);
  assert.equal(state.gpuTiming.gpuTimingSource, 'timestamp-query');
  assert.equal(state.gpuTiming.gpuRenderMs, 3.5);
  assert.equal(state.gpuTiming.gpuRenderSourceFrameSequence, 1);
  assert.equal(state.gpuTiming.gpuRenderSampleSequence, 1);
});

test('independent WebGPU renderer reports GPU timing unavailable when timestamp-query is not supported', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { renderPStudioGraphicsSceneFrame }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.no-gpu-timestamp',
    geometries: [{ id: 'geo', positions: [0,0,0,1,0,0,0,1,0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  const { device } = fakeDevice();
  device.features = new Set();
  const api = { device, canvas: { width: 160, height: 90 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const state = {};
  assert.equal(renderPStudioGraphicsSceneFrame({
    scene,
    view: { viewProjectionMatrix: new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]), cameraPosition: [0,0,3] }
  }, api, state), true);
  assert.equal(state.gpuTimingAvailable, undefined);
  assert.equal(state.gpuTiming?.gpuRenderMs ?? null, null);
  assert.notEqual(state.gpuTiming?.gpuTimingSource, 'cpu-render-submission');
});

test('independent WebGPU renderer validates and uploads GPU joint palettes for skinned draws', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { createPStudioSkinDescriptor }, { renderPStudioGraphicsSceneFrame, PSTUDIO_WEBGPU_SCENE_WGSL }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_animation_core.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.gpu-skinning',
    geometries: [{
      id: 'geo.skinned',
      positions: [0,0,0, 1,0,0, 0,1,0],
      jointIndices: [0,0,0,0, 0,0,0,0, 0,0,0,0],
      jointWeights: [1,0,0,0, 1,0,0,0, 1,0,0,0]
    }],
    materials: [{ id: 'mat', model: 'pbr' }],
    nodes: [
      { id: 'mesh', translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1], matrix: identity, worldMatrix: identity },
      { id: 'joint', translation: [0.5,0,0], rotation: [0,0,0,1], scale: [1,1,1], matrix: identity, worldMatrix: identity }
    ],
    skins: [createPStudioSkinDescriptor({ id: 'skin', joints: ['joint'], inverseBindMatrices: [identity] })],
    entities: [{ id: 'skinned', nodeId: 'mesh', geometryId: 'geo.skinned', materialId: 'mat', skinId: 'skin' }]
  });
  const { device, stats } = fakeDevice();
  const api = { device, canvas: { width: 640, height: 360 }, getCapabilities: () => ({ format: 'rgba8unorm' }), getCurrentSurfaceView: () => ({}) };
  const state = {};
  const frame = {
    scene,
    view: { viewProjectionMatrix: new Float32Array(identity), cameraPosition: [0,0,3] }
  };
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  assert.equal(stats.drawCalls, 1);
  assert.equal(state.skinPalettes.has('skinned'), true);
  assert.equal(state.skinPalettes.get('skinned').buffer.size, 64);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /@group\(2\) @binding\(0\) var<storage, read> skin/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /input\.skinEnabled > 0\.5/);
  assert.match(PSTUDIO_WEBGPU_SCENE_WGSL, /inverseTranspose3x3\(mat3x3<f32>\(skinMatrix/);
  assert.equal(renderPStudioGraphicsSceneFrame(frame, api, state), true);
  assert.equal(state.skinPalettes.size, 1, 'the unchanged joint palette reuses its GPU storage buffer');
  const paletteBuffer = state.skinPalettes.get('skinned').buffer;
  assert.equal(stats.skinPaletteBufferCreates, 1);
  assert.equal(stats.skinPaletteBufferWrites, 1);
  const movedScene = createPStudioGraphicsSceneAsset({
    id: 'scene.gpu-skinning.moved',
    geometries: [{
      id: 'geo.skinned',
      positions: [0,0,0, 1,0,0, 0,1,0],
      jointIndices: [0,0,0,0, 0,0,0,0, 0,0,0,0],
      jointWeights: [1,0,0,0, 1,0,0,0, 1,0,0,0]
    }],
    materials: [{ id: 'mat', model: 'pbr' }],
    nodes: [
      { id: 'mesh', translation: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1], matrix: identity, worldMatrix: identity },
      { id: 'joint', translation: [0.75,0,0], rotation: [0,0,0,1], scale: [1,1,1], matrix: identity, worldMatrix: identity }
    ],
    skins: [createPStudioSkinDescriptor({ id: 'skin', joints: ['joint'], inverseBindMatrices: [identity] })],
    entities: [{ id: 'skinned', nodeId: 'mesh', geometryId: 'geo.skinned', materialId: 'mat', skinId: 'skin' }]
  });
  assert.equal(renderPStudioGraphicsSceneFrame({ ...frame, scene: movedScene }, api, state), true);
  assert.equal(state.skinPalettes.get('skinned').buffer, paletteBuffer, 'animated palette updates retain the same GPU storage allocation');
  assert.equal(stats.skinPaletteBufferCreates, 1, 'changing joint matrices must not allocate another GPU buffer');
  assert.equal(stats.skinPaletteBufferDestroys, 0, 'changing joint matrices must not destroy the previous GPU buffer');
  assert.equal(stats.skinPaletteBufferWrites, 2, 'changed joint matrices upload into the existing GPU buffer');
  assert.equal(stats.buffers, 6, 'one geometry, frame, material, instance, joint palette and SH storage buffers are reused');
});

test('independent WebGPU renderer supports authored toon materials for the anime-facing shading path',async()=>{
 const [{createPStudioGraphicsSceneAsset},{renderPStudioGraphicsSceneFrame,PSTUDIO_WEBGPU_SCENE_WGSL}]=await Promise.all([
  import('../static/pstudio_graphics_scene_asset.mjs'),
  import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
 ]);
 const scene=createPStudioGraphicsSceneAsset({
  id:'scene.toon-material',
  geometries:[{id:'geo',positions:[0,0,0,1,0,0,0,1,0]}],
  materials:[{id:'mat.toon',model:'toon',baseColor:[.9,.72,.82,1],roughness:.8}],
  entities:[{id:'entity',geometryId:'geo',materialId:'mat.toon'}]
 });
 const {device,stats}=fakeDevice();
 const api={device,canvas:{width:320,height:180},getCapabilities:()=>({format:'rgba8unorm'}),getCurrentSurfaceView:()=>({})};
 assert.equal(renderPStudioGraphicsSceneFrame({scene,view:{viewProjectionMatrix:new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]),cameraPosition:[0,0,3]}},api,{}),true);
 assert.equal(stats.drawCalls,1);
 assert.match(PSTUDIO_WEBGPU_SCENE_WGSL,/toonLuminance/);
});


test('independent WebGPU uploads sRGB and renormalized normal mip chains with anisotropic sampling', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { createPStudioWebGPUSceneAdapter }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.texture-mips',
    geometries: [{ id: 'geo.texture-mips', positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]), indices: new Uint16Array([0,1,2]) }],
    textures: [
      { id: 'tex.color-mips', width: 4, height: 4, data: new Uint8Array(64).fill(192), format: 'rgba8unorm-srgb', mipSemantic: 'color-srgb' },
      { id: 'tex.normal-mips', width: 4, height: 4, data: Uint8Array.from({ length: 64 }, (_, index) => [128,128,255,255][index % 4]), format: 'rgba8unorm', mipSemantic: 'normal' }
    ],
    materials: [{ id: 'mat.texture-mips', model: 'pbr', textureIds: { baseColor: 'tex.color-mips', normal: 'tex.normal-mips' } }],
    entities: [{ id: 'entity.texture-mips', geometryId: 'geo.texture-mips', materialId: 'mat.texture-mips' }]
  });
  const { device, stats } = fakeDevice();
  const canvas = { width: 640, height: 360 };
  const context = { configure() {}, unconfigure() {}, getCurrentTexture() { return { createView() { return {}; } }; } };
  const adapter = createPStudioWebGPUSceneAdapter({ device, canvas, context, gpu: { getPreferredCanvasFormat: () => 'rgba8unorm' } });
  const handle = await adapter.initialize({ canvas });
  const frame = { scene, view: { viewProjectionMatrix: new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]), cameraPosition: [0,0,3] } };
  assert.equal(handle.render(frame), true);
  for (const label of ['PStudio Texture tex.color-mips', 'PStudio Texture tex.normal-mips']) {
    const descriptor = stats.textureDescriptors.find(item => item.label === label);
    assert.equal(descriptor?.mipLevelCount, 3);
    assert.deepEqual(stats.textureUploadLevels.filter(item => item.label === label).map(item => [item.mipLevel,item.width,item.height]), [[0,4,4],[1,2,2],[2,1,1]]);
  }
  assert.ok(stats.samplerDescriptors.some(item => item.maxAnisotropy === 8 && item.lodMaxClamp === 2));
  assert.equal(handle.dispose(), true);
});
test('independent WebGPU packs semantic mip chains for PBR extension texture layers', async () => {
  const [{ createPStudioGraphicsSceneAsset }, { createPStudioWebGPUSceneAdapter }] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_webgpu_scene_renderer.mjs')
  ]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.extension-mips',
    geometries: [{ id: 'geo.extension-mips', positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]), indices: new Uint16Array([0,1,2]) }],
    textures: [
      { id: 'tex.coat-normal', width: 4, height: 4, data: Uint8Array.from({ length: 64 }, (_, index) => [128,128,255,255][index % 4]), format: 'rgba8unorm', mipSemantic: 'normal' },
      { id: 'tex.sheen-color', width: 4, height: 4, data: new Uint8Array(64).fill(128), format: 'rgba8unorm-srgb', mipSemantic: 'color-srgb' }
    ],
    materials: [{ id: 'mat.extension-mips', model: 'pbr', textureIds: { clearcoatNormal: 'tex.coat-normal', sheenColor: 'tex.sheen-color' } }],
    entities: [{ id: 'entity.extension-mips', geometryId: 'geo.extension-mips', materialId: 'mat.extension-mips' }]
  });
  const { device, stats } = fakeDevice();
  const canvas = { width: 320, height: 180 };
  const context = { configure() {}, unconfigure() {}, getCurrentTexture() { return { createView() { return {}; } }; } };
  const adapter = createPStudioWebGPUSceneAdapter({ device, canvas, context, gpu: { getPreferredCanvasFormat: () => 'rgba8unorm' } });
  const handle = await adapter.initialize({ canvas });
  const frame = { scene, view: { viewProjectionMatrix: new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]), cameraPosition: [0,0,3] } };
  assert.equal(handle.render(frame), true);
  const descriptor = stats.textureDescriptors.find(item => item.label === 'PStudio Packed Material Extension Maps');
  assert.equal(descriptor?.mipLevelCount, 3);
  const uploads = stats.textureUploadLevels.filter(item => item.label === 'PStudio Packed Material Extension Maps');
  assert.deepEqual(uploads.map(item => [item.layer,item.mipLevel,item.width,item.height]), [
    [2,0,4,4], [2,1,2,2], [2,2,1,1],
    [3,0,4,4], [3,1,2,2], [3,2,1,1]
  ]);
  assert.ok(stats.samplerDescriptors.some(item => item.maxAnisotropy === 8 && item.lodMaxClamp === 2));
  assert.equal(handle.dispose(), true);
});

