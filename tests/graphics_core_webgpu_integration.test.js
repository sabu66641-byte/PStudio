'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioGraphicsAssetCore } = require('../static/pstudio_graphics_asset_core.mjs');
const { createPStudioGraphicsGeometryCore } = require('../static/pstudio_graphics_geometry_core.mjs');
const { createPStudioGraphicsMaterialCore } = require('../static/pstudio_graphics_material_core.mjs');
const { createPStudioGraphicsSceneCore } = require('../static/pstudio_graphics_scene_core.mjs');
const { createPStudioGraphicsSceneAssetAdapter } = require('../static/pstudio_graphics_scene_asset_adapter.mjs');
const { renderPStudioGraphicsSceneFrame } = require('../static/pstudio_graphics_webgpu_scene_renderer.mjs');

function fakeDevice() {
  const stats = {
    buffers: 0, textures: 0, submits: 0, indexedDraws: 0, drawCalls: 0,
    bufferWrites: 0, textureWrites: 0, writeSizes: [], textureDescriptors: [], samplerDescriptors: []
  };
  const device = {
    queue: {
      writeBuffer(buffer, offset, data, dataOffset, size) {
        stats.bufferWrites++;
        stats.writeSizes.push(size ?? data.byteLength);
      },
      writeTexture() { stats.textureWrites++; },
      submit() { stats.submits++; }
    },
    createShaderModule() { return {}; },
    createBindGroupLayout(descriptor) { return { descriptor }; },
    createPipelineLayout(descriptor) { return { descriptor }; },
    createRenderPipeline() { return { getBindGroupLayout(index) { return { index }; } }; },
    createBuffer(descriptor) {
      stats.buffers++;
      return { size: descriptor.size, descriptor, destroy() {} };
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
        beginRenderPass() {
          return {
            setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {},
            draw() { stats.drawCalls++; },
            drawIndexed(count) { stats.indexedDraws++; stats.drawCalls++; stats.lastIndexCount = count; },
            end() {}
          };
        },
        finish() { return {}; }
      };
    },
    destroy() {}
  };
  return { device, stats };
}

test('Scene/Asset/Geometry/Material Core data reaches the PGEI WebGPU PBR renderer with textured indexed geometry', () => {
  const assets = createPStudioGraphicsAssetCore();
  const geometry = createPStudioGraphicsGeometryCore();
  const materials = createPStudioGraphicsMaterialCore({ assets });
  const scene = createPStudioGraphicsSceneCore();
  let sceneAdapter = null;
  try {
    scene.createScene({
      id: 'pgei.integration.world',
      metadata: { clearColor: [0.02, 0.03, 0.05, 1] }
    });
    assets.register({
      id: 'texture.integration.albedo',
      type: 'texture',
      domain: 'cpu',
      estimatedBytes: 16,
      metadata: { width: 2, height: 2, format: 'rgba8unorm-srgb' }
    }, {
      width: 2,
      height: 2,
      format: 'rgba8unorm-srgb',
      data: new Uint8Array([
        255, 100, 50, 255, 220, 80, 40, 255,
        180, 60, 30, 255, 255, 140, 70, 255
      ])
    });
    geometry.register({
      id: 'geometry.integration.triangle',
      attributes: {
        position: {
          data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          itemSize: 3
        },
        normal: {
          data: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          itemSize: 3
        },
        uv: {
          data: new Float32Array([0, 0, 1, 0, 0, 1]),
          itemSize: 2
        }
      },
      indices: new Uint16Array([0, 1, 2])
    });
    materials.register({
      id: 'material.integration.stone',
      model: 'pbr',
      baseColorFactor: [0.82, 0.7, 0.6, 1],
      metallicFactor: 0.15,
      roughnessFactor: 0.45,
      textures: {
        baseColor: {
          assetId: 'texture.integration.albedo',
          texCoord: 0,
          colorSpace: 'srgb',
          sampler: {
            magFilter: 'linear',
            minFilter: 'linear',
            wrapU: 'repeat',
            wrapV: 'repeat',
            anisotropy: 2
          }
        }
      }
    });
    scene.createEntity({
      id: 'entity.integration.triangle',
      sceneId: 'pgei.integration.world',
      geometryId: 'geometry.integration.triangle',
      materialIds: ['material.integration.stone'],
      castShadow: false,
      receiveShadow: false,
      transform: { position: [1, 0, 0] }
    });

    sceneAdapter = createPStudioGraphicsSceneAssetAdapter({
      core: { scene, assets, geometry, materials },
      sceneId: 'pgei.integration.world'
    });
    const sceneAsset = sceneAdapter.sync();
    assert.equal(sceneAsset.kind, 'pstudio-graphics-scene-asset');
    assert.equal(sceneAsset.geometries[0].vertexCount, 3);
    assert.equal(sceneAsset.geometries[0].indexCount, 3);
    assert.equal(sceneAsset.materials[0].roughness, 0.45);
    assert.equal(sceneAsset.materials[0].metallic, 0.15);
    assert.ok(sceneAsset.materials[0].textureIds.baseColor);
    assert.equal(sceneAsset.textures.length, 1);
    assert.equal(sceneAsset.textures[0].format, 'rgba8unorm-srgb');
    assert.equal(sceneAsset.textures[0].data.byteLength, 16);
    assert.deepEqual(sceneAsset.entities[0].matrixWorld.slice(12, 15), [1, 0, 0]);

    const { device, stats } = fakeDevice();
    const api = {
      device,
      canvas: { width: 640, height: 360 },
      getCapabilities: () => ({ format: 'rgba8unorm' }),
      getCurrentSurfaceView: () => ({})
    };
    const frame = {
      scene: sceneAsset,
      view: {
        viewProjectionMatrix: new Float32Array([
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          0, 0, 0, 1
        ]),
        cameraPosition: [0, 0, 3]
      },
      timeSeconds: 1,
      deltaSeconds: 1 / 60
    };
    assert.equal(renderPStudioGraphicsSceneFrame(frame, api, {}), true);
    assert.equal(stats.submits, 1);
    assert.equal(stats.indexedDraws, 1);
    assert.equal(stats.drawCalls, 1);
    assert.equal(stats.lastIndexCount, 3);
    assert.ok(stats.textureWrites > 0, 'the Core-owned decoded texture must reach the GPU texture upload path');
    assert.ok(stats.bufferWrites > 0, 'vertex/index/material/frame data must reach the GPU buffer path');
    assert.ok(stats.writeSizes.every(size => size % 4 === 0), 'WebGPU buffer writes must remain four-byte aligned');
  } finally {
    sceneAdapter?.dispose();
    materials.dispose();
    geometry.dispose();
    assets.dispose();
    scene.dispose();
  }
});
