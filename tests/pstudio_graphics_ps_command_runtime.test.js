'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const { buildPStudioGraphicsSceneFromCommands, computePStudioPGEIShadowViewProjection, decodePStudioImageRgba8, inspectPStudioPGEICompatibility } = require('../static/pstudio_graphics_ps_command_runtime.mjs');
const { loadPStudioGLTF } = require('../static/pstudio_graphics_gltf_loader.mjs');
const { createPStudioGraphicsSceneAsset } = require('../static/pstudio_graphics_scene_asset.mjs');
const { createPStudioWebGPURenderGraphExecutor } = require('../static/pstudio_graphics_webgpu_render_graph_executor.mjs');
const { evaluatePStudioSceneBindPose } = require('../static/pstudio_graphics_animation_core.mjs');

test('PGEI sky, IBL convolution and PBR lookup share the same vertical lat-long orientation', () => {
  const executor = fs.readFileSync(path.join(root, 'static/pstudio_graphics_webgpu_render_graph_executor.mjs'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'static/pstudio_graphics_webgpu_scene_renderer.mjs'), 'utf8');
  const atmosphere = fs.readFileSync(path.join(root, 'static/pstudio_graphics_atmosphere.mjs'), 'utf8');

  assert.match(executor, /let longitude = \(input\.uv\.x - 0\.5\) \* 6\.28318530718;[\s\S]*?let latitude = \(0\.5 - input\.uv\.y\) \* 3\.14159265359;/,
    'sky generation writes a lat-long equirectangular environment map with +Y at the top');
  assert.equal((executor.match(/let latitude = \(0\.5 - input\.uv\.y\) \* 3\.14159265359;/g) || []).length, 3,
    'sky generation, diffuse IBL and GGX prefilter share the same +Y-at-top orientation');
  assert.equal((executor.match(/0\.5 - asin\(clamp\((?:direction|lightDirection)\.y, -1\.0, 1\.0\)\) \/ 3\.14159265359/g) || []).length, 2,
    'diffuse IBL and GGX prefilter sample the sky top row for +Y directions');
  assert.match(renderer, /0\.5 - asin\(clamp\(d\.y, -1\.0, 1\.0\)\) \/ 3\.14159265359/,
    'PBR material lookups must use the same sky orientation');
});

test('PGEI final presentation matches Three.js r187 ACES RRT/ODT and exposure transform', () => {
  const executor = fs.readFileSync(path.join(root, 'static/pstudio_graphics_webgpu_render_graph_executor.mjs'), 'utf8');
  assert.match(executor, /params\.data\[9\]\.w, 0\.0\) \/ 0\.6/);
  assert.match(executor, /vec3<f32>\(0\.59719, 0\.07600, 0\.02840\)/);
  assert.match(executor, /vec3<f32>\(0\.35458, 0\.90834, 0\.13383\)/);
  assert.match(executor, /vec3<f32>\(0\.04823, 0\.01566, 0\.83777\)/);
  assert.match(executor, /vec3<f32>\(1\.60475, -0\.10208, -0\.00327\)/);
  assert.match(executor, /0\.0245786/);
  assert.match(executor, /0\.983729/);
  assert.match(executor, /0\.4329510/);
  assert.doesNotMatch(executor, /2\.51 \* linear|2\.43 \* linear/,
    'the previous Narkowicz curve must not replace the r187 renderer ACES transform');
});

test('PGEI atmospheric scattering stays within a tone-map-safe radiance range', async () => {
  const { PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL } = await import('../static/pstudio_graphics_atmosphere.mjs');
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /PSTUDIO_ATMOSPHERE_RADIANCE_SCALE: f32 = 0.45/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /localScatter \* \(1\.0 - extinction\) \* PSTUDIO_ATMOSPHERE_RADIANCE_SCALE/);
  assert.doesNotMatch(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /18000\.0/);
});

test('PGEI sky pass keeps celestial sun and scattering controls separate from PBR lighting', async () => {
  const writes = [];
  const samplerDescriptors = [];
  const scene = createPStudioGraphicsSceneAsset({
    id: 'graph.sky-profile', geometries: [], materials: [], textures: [], entities: [],
    lighting: {
      sunDirection: [-0.35, -0.89, -0.28],
      sunColor: [1, 0.96, 0.9], sunIntensity: 2.55,
      atmosphereSunColor: [1, 0.96, 0.88],
      atmosphereMoonColor: [0.58, 0.72, 1]
    }
  });
  const fakeDevice = {
    createTexture() { return { createView() { return {}; }, destroy() {} }; },
    createSampler(descriptor) { samplerDescriptors.push(descriptor); return descriptor; },
    createBindGroupLayout(descriptor) { return { descriptor }; },
    createPipelineLayout(descriptor) { return { descriptor }; },
    createShaderModule(descriptor) { return { descriptor }; },
    createRenderPipeline(descriptor) { return { descriptor }; },
    createBuffer(descriptor) { return { descriptor, destroy() {} }; },
    createBindGroup(descriptor) { return { descriptor }; },
    createCommandEncoder() {
      return {
        beginRenderPass() { return { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }; },
        finish() { return {}; }
      };
    },
    queue: {
      writeBuffer(_buffer, _offset, data) { writes.push(Array.from(data)); },
      submit() {}
    }
  };
  const atmosphere = {
    name: 'day',
    skySunX: 0.35, skySunY: 0.89, skySunZ: 0.28, sunIntensity: 1.24,
    moonDirectionX: 0, moonDirectionY: 1, moonDirectionZ: 0, moonIntensity: 0.18,
    skyTurbidity: 2.05, skyExposure: 0.56, skyRayleigh: 2.6,
    skyMieCoefficient: 0.0042, skyMieDirectionalG: 0.82, sunAngularRadius: 0.28,
    ground: '#313B3D', horizon: '#CDE5EF',
    fogColor: '#7A8A99', fogDensity: 0.015, fogNear: 100, fogFar: 1200, fogHeightFalloff: 0.025,
    atmosphereSunColor: '#FFF7E5', moonColor: '#C7DCFF'
  };
  const viewMatrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const projectionMatrix = [1.6,0,0,0, 0,1.8,0,0, 0,0,1,0, 0,0,0,1];
  const executor = createPStudioWebGPURenderGraphExecutor({
    device: fakeDevice, sceneAsset: scene,
    frame: { scene, atmosphere, cameraHeight: 2, view: { viewMatrix, projectionMatrix } }
  });
  try {
    await executor.handlers['sky-atmosphere']({
      resourceIds: { skyRadiance: 'sky' },
      resources: { sky: { view: { sky: true }, width: 256, height: 128, format: 'rgba16float' } }
    });
    await executor.handlers['sky-background']({
      resourceIds: { skyRadiance: 'sky', skyBackground: 'screenSky' },
      resources: {
        sky: { view: { environment: true }, width: 256, height: 128, format: 'rgba16float' },
        screenSky: { view: { background: true }, width: 640, height: 360, format: 'rgba16float' }
      }
    });
  } finally {
    executor.dispose();
  }
  assert.equal(writes.length, 2);
  assert.ok(samplerDescriptors.some(descriptor =>
    descriptor.addressModeU === 'repeat' && descriptor.addressModeV === 'clamp-to-edge'),
  'environment-map passes must wrap longitude and clamp latitude');
  const params = writes[0];
  assert.equal(params.length, 56, 'the shared fullscreen shader receives fourteen aligned vec4 parameter blocks, including depth-aware fog controls');
  assert.ok(params[42] > params[40], 'the imported day panorama top color preserves its blue channel');
  assert.ok(params[46] > params[44], 'the imported day panorama middle color preserves its blue channel');
  assert.equal(params[47], 0, 'the day preset selects the production panorama palette');
  assert.ok(params[48] > 0 && params[49] > 0 && params[50] > 0, 'fog color is converted into finite positive linear-light values');
  assert.equal(params[51], 100, 'fog near distance is passed to the fullscreen ABI');
  assert.equal(params[52], 1200, 'fog far distance is passed to the fullscreen ABI');
  assert.ok(Math.abs(params[53] - 0.025) < 1e-6, 'fog height falloff is passed to the fullscreen ABI');
  assert.ok(Math.abs(params[54] - (1 / 1.6)) < 1e-6, 'fog reconstructs horizontal perspective rays from the active projection');
  assert.ok(Math.abs(params[55] - (1 / 1.8)) < 1e-6, 'fog reconstructs vertical perspective rays from the active projection');
  assert.ok(Math.abs(params[27] - 0.015) < 1e-6, 'fog density uses the normalized and clamped atmosphere state');
  assert.ok(Math.abs(params[39] - 1.12) < 1e-5, 'PGEI preserves the authored 1.12 exposure so A/B comparisons use the same exposure as Three.js r187');
  const backgroundParams = writes[1];
  assert.equal(backgroundParams.length, 40);
  assert.ok(Math.abs(backgroundParams[0] - 1.6) < 1e-6);
  assert.ok(Math.abs(backgroundParams[1] - 1.8) < 1e-6);
  assert.equal(backgroundParams[2],0);
  assert.equal(backgroundParams[3],0);
  assert.deepEqual(backgroundParams.slice(4,8),[1,0,0,0]);
  assert.deepEqual(backgroundParams.slice(8,12),[0,1,0,0]);
  assert.deepEqual(backgroundParams.slice(12,16),[0,0,1,0],
    'camera basis must be reconstructed from the column-major view matrix');
  assert.ok(params[1] > 0.8, 'sky sun direction stays above the horizon, unlike the downward PBR light direction');
  assert.ok(Math.abs(params[3] - 1.24) < 1e-5, 'sky sun intensity is distinct from the PBR key-light intensity');
  assert.ok(Math.abs(params[11] - 2.05) < 1e-5, 'skyTurbidity is forwarded');
  assert.ok(Math.abs(params[31] - 0.82) < 1e-5, 'Mie anisotropy is forwarded');
  assert.ok(Math.abs(params[35] - 0.56) < 1e-5, 'sky exposure is forwarded');
  assert.ok(Math.abs(params[36] - 2.6) < 1e-5, 'Rayleigh strength is forwarded');
  assert.ok(Math.abs(params[37] - 0.0042) < 1e-5, 'Mie coefficient is forwarded');
  assert.ok(Math.abs(params[38] - 0.28) < 1e-5, 'sun angular radius is forwarded');
  assert.ok(params[14] > params[12], 'moon color is decoded into linear blue-dominant RGB');
});

test('PGEI atmosphere uses the shared preset ground and horizon below the skyline', async () => {
  const { PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, normalizePStudioAtmosphereState } =
    await import('../static/pstudio_graphics_atmosphere.mjs');
  const state = normalizePStudioAtmosphereState({
    name: 'day',
    skyTop: '#1C5A92', skyMid: '#438FC3',
    ground: '#313B3D', horizon: '#CDE5EF',
    skySunX: 0.35, skySunY: 0.89, skySunZ: 0.28, sunIntensity: 1.24,
    skyTurbidity: 2.05, skyExposure: 0.56, skyRayleigh: 2.6,
    skyMieCoefficient: 0.0042, skyMieDirectionalG: 0.82, sunAngularRadius: 0.28,
    atmosphereSunColor: '#FFF7E5', moonColor: '#C7DCFF'
  });
  assert.ok(state.groundColor[0] > 0.03 && state.groundColor[0] < 0.034
    && state.groundColor[1] > 0.043 && state.groundColor[1] < 0.045
    && state.groundColor[2] > 0.046 && state.groundColor[2] < 0.048,
    'explicit shared scene-environment ground color must override the generic named-preset fallback; actual=' + JSON.stringify(state.groundColor));
  assert.ok(state.horizonColor[0] > 0.6 && state.horizonColor[1] > 0.78
    && state.horizonColor[2] > 0.86,
    'explicit shared scene-environment horizon color must be preserved in linear RGB');
  assert.ok(state.horizonColor[0] > state.groundColor[0],
    'the horizon band must remain distinct from the ground hemisphere');
  assert.ok(state.sunDirection[1] > 0, 'the atmosphere uses the upward celestial sun direction');
  assert.equal(state.sunIntensity, 1.24);
  assert.equal(state.turbidity, 2.05, 'skyTurbidity must be read from the shared environment profile');
  assert.equal(state.skyExposure, 0.56);
  assert.equal(state.skyRayleigh, 2.6);
  assert.equal(state.skyMieCoefficient, 0.0042);
  assert.equal(state.skyMieDirectionalG, 0.82);
  assert.equal(state.sunAngularRadius, 0.28);
  assert.ok(state.skyTopColor[2] > state.skyTopColor[0], 'the explicit shared scene-environment top color is preserved');
  assert.ok(state.skyMidColor[2] > state.skyMidColor[0], 'the explicit shared scene-environment middle color is preserved');
  assert.ok(state.groundColor[2] > state.groundColor[0], 'the named day preset retains the blue panorama ground instead of the atmosphere fallback');
  assert.equal(state.skyPaletteId, 0);
  assert.equal(normalizePStudioAtmosphereState({
    name: 'studio', skyPaletteId: -1,
    skyTop: '#414B5B', skyMid: '#788493',
    horizon: '#ADB8C4', ground: '#58616D'
  }).skyPaletteId, -1, 'an explicit -1 palette ID must sample the supplied profile colors instead of the built-in 13-stop approximation');
  assert.equal(normalizePStudioAtmosphereState({ name: 'dusk' }).skyPaletteId, 1);
  assert.equal(normalizePStudioAtmosphereState({ name: 'night' }).skyPaletteId, 2);
  assert.equal(normalizePStudioAtmosphereState({ name: 'studio' }).skyPaletteId, 3);
  assert.equal(normalizePStudioAtmosphereState({}).skyPaletteId, -1);
  assert.ok(state.sunColor[0] > 0.9 && state.sunColor[2] > 0.7);
  assert.ok(state.moonColor[2] > state.moonColor[0], 'hex moon color is decoded to linear RGB');
  const vectorState = normalizePStudioAtmosphereState({ groundColor: [0.03, 0.04, 0.05] });
  assert.deepEqual(vectorState.groundColor, [0.03, 0.04, 0.05],
    'already-linear environment vectors must not be decoded from sRGB a second time');
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /fn pstudioAtmosphereStarField/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /nightVisibility = 1\.0 - smoothstep\(-0\.22, 0\.08, normalize\(sunDirection\)\.y\)/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /starRadiance = pstudioAtmosphereStarField\(ray, timeSeconds\) \* nightVisibility/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /pstudioAtmospherePresetPalette/);
  assert.equal(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL.includes('NaN'), false,
    'every compiled sky palette color channel must be a finite numeric constant');
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /cloudZone = smoothstep\(0\.02, 0\.2, ray\.y\) \* \(1\.0 - smoothstep\(0\.82, 0\.96, ray\.y\)\)/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /cloudMask = clamp\(cloud \* cloudZone, 0\.0, 0\.84\)/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /sun \* 0\.88/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /moon \* 0\.42/);
  assert.match(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /array<f32, 13>/);
  assert.doesNotMatch(PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, /cloudLighting, clamp\(cloud \* smoothstep\(0\.02, 0\.2, ray\.y\), 0\.0, 0\.92\)/);
});

test('PS command stream is converted into an independent PGEI scene asset', () => {
  const commands = new Map([
    ['__scene__', [
      { type: 'grid', size: 20, divisions: 10 },
      { type: 'camera', x: 6, y: 5, z: 8, targetX: 0, targetY: 0, targetZ: 0 },
      { type: 'environment', preset: 'day', timeOfDay: 12 },
      { type: 'light', kind: 'directional', x: -3, y: -8, z: -4, targetX: 0, targetY: 0, targetZ: 0, intensity: 1.2 }
    ]],
    ['box-owner', [
      { type: 'material', shader: 'standard', roughness: 0.42, metalness: 0.26 },
      { type: 'box', x: 1, y: 2, z: 3, width: 2, height: 3, depth: 4, color: '#c08040' }
    ]],
    ['sphere-owner', [{ type: 'sphere', x: -2, y: 1, z: 0, radius: 0.75, color: '#80a0ff' }]]
  ]);
  const result = buildPStudioGraphicsSceneFromCommands(commands, {
    revision: 7, timeSeconds: 4,
    environmentProfile: {
      name: 'day', lightX: -0.35, lightY: -0.89, lightZ: -0.28,
      lightColor: '#FFF5E2', lightIntensity: 2.55,
      hemisphereSky: '#E0F1FF', hemisphereGround: '#78846F', hemisphereIntensity: 1.02,
      environmentIntensity: 0.92, atmosphereSunColor: '#FFF7E5', moonColor: '#C7DCFF'
    }
  });
  assert.equal(result.scene.kind, 'pstudio-graphics-scene-asset');
  assert.equal(result.scene.revision, 7);
  assert.equal(result.scene.entities.length, 3);
  assert.equal(result.scene.geometries.length, 3);
  assert.equal(result.scene.materials.length, 3);
  assert.equal(result.scene.lighting.lights.length, 1);
  assert.deepEqual(Array.from(result.scene.lighting.sunDirection), [-0.35, -0.89, -0.28]);
  assert.equal(result.scene.lighting.sunIntensity, 2.55);
  assert.equal(result.scene.lighting.ambientIntensity, 1.02);
  assert.equal(result.scene.lighting.environmentIntensity, 0.92);
  assert.ok(result.scene.lighting.ambientSkyColor[2] > result.scene.lighting.ambientGroundColor[2]);
  assert.ok(result.scene.lighting.atmosphereSunColor[0] > 0.9);
  assert.ok(result.scene.lighting.atmosphereMoonColor[2] > result.scene.lighting.atmosphereMoonColor[0]);
  assert.equal(result.cameraCommand.x, 6);
  assert.equal(result.environment.preset, 'day');
  const box = result.scene.entities.find(entity => entity.id.startsWith('ps.entity.box-owner'));
  assert.deepEqual(Array.from(box.matrixWorld.slice(12, 15)), [1, 2, 3]);
  const boxGeometry = result.scene.geometries.find(geometry => geometry.id === box.geometryId);
  assert.equal(boxGeometry.vertexCount, 24);
  assert.equal(boxGeometry.indexCount, 36);
  const boxMaterial = result.scene.materials.find(material => material.id === box.materialIds[0]);
  assert.equal(boxMaterial.roughness, 0.42);
  assert.equal(boxMaterial.metallic, 0.26);
  assert.ok(boxMaterial.baseColor[0] > 0.5 && boxMaterial.baseColor[0] < 0.55);
  const sphere = result.scene.entities.find(entity => entity.id.startsWith('ps.entity.sphere-owner'));
  const sphereMaterial = result.scene.materials.find(material => material.id === sphere.materialIds[0]);
  assert.ok(sphereMaterial.baseColor[2] > sphereMaterial.baseColor[0]);
});

test('PGEI preserves legacy PS material semantics: color belongs to primitive commands', () => {
  const scene = buildPStudioGraphicsSceneFromCommands(new Map([
    ['owner', [
      { type: 'material', color: '#ff0000', roughness: 0.4, metalness: 0.2 },
      { type: 'cube', size: 1 }
    ]]
  ])).scene;
  const material = scene.materials.find(item => item.id.includes('owner'));
  assert.ok(material.baseColor[0] > 0.5 && material.baseColor[1] > 0.5 && material.baseColor[2] > 0.5,
    'legacy material.color is ignored; the default primitive color remains in effect');
  assert.equal(material.roughness, 0.4);
  assert.equal(material.metallic, 0.2);
});

test('PGEI disables primitive and imported-asset shadow flags when the graph shadow feature is off', () => {
  const scene = buildPStudioGraphicsSceneFromCommands(new Map([
    ['crate', [{ type: 'cube', size: 1 }]],
    ['ground', [{ type: 'plane', width: 8, depth: 8 }]]
  ]), { shadows: false }).scene;
  assert.ok(scene.entities.length > 0);
  assert.ok(scene.entities.every(entity => entity.castShadow === false && entity.receiveShadow === false));
});

test('PGEI builds a finite scene-fitted directional shadow matrix and assigns shadow flags', () => {
  const scene = buildPStudioGraphicsSceneFromCommands(new Map([
    ['__scene__', [{ type: 'grid', size: 20, divisions: 10 }]],
    ['crate', [{ type: 'box', x: 2, y: 1, z: -3, width: 2, height: 3, depth: 4 }]],
    ['ground', [{ type: 'plane', width: 8, depth: 8 }]]
  ])).scene;
  const crate = scene.entities.find(entity => entity.id.includes('crate'));
  const grid = scene.entities.find(entity => entity.id.includes('__scene__'));
  const ground = scene.entities.find(entity => entity.id.includes('ground'));
  assert.equal(crate.castShadow, true);
  assert.equal(crate.receiveShadow, true);
  assert.equal(grid.castShadow, false);
  assert.equal(grid.receiveShadow, false);
  assert.equal(ground.castShadow, false, 'A coplanar ground plane must not cast self-shadow acne.');
  assert.equal(ground.receiveShadow, true, 'The ground plane must still receive shadows from scene objects.');
  const shadow = computePStudioPGEIShadowViewProjection(scene);
  assert.equal(shadow.length, 16);
  assert.ok(shadow.every(Number.isFinite));
  assert.notDeepEqual(shadow, [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  assert.equal(computePStudioPGEIShadowViewProjection(null), null);
});

test('PS primitive geometry revision changes when the authored dimensions change', () => {
  const original = buildPStudioGraphicsSceneFromCommands(new Map([
    ['owner', [{ type: 'box', width: 1, height: 2, depth: 3 }]]
  ])).scene.geometries[0];
  const updated = buildPStudioGraphicsSceneFromCommands(new Map([
    ['owner', [{ type: 'box', width: 2, height: 2, depth: 3 }]]
  ])).scene.geometries[0];
  assert.notEqual(original.revision, updated.revision);
  assert.notDeepEqual(Array.from(original.positions), Array.from(updated.positions));
});

test('PS terrain, cylinder and capsule commands produce valid indexed PGEI geometry', () => {
  for (const [type, command] of [
    ['terrain', { type: 'terrain', width: 12, depth: 9, segments: 8, height: 2 }],
    ['cylinder', { type: 'cylinder', radius: 0.5, height: 2 }],
    ['capsule', { type: 'capsule', radius: 0.4, height: 1.8 }]
  ]) {
    const result = buildPStudioGraphicsSceneFromCommands(new Map([['owner', [command]]]));
    assert.equal(result.scene.geometries.length, 1, type);
    const geometry = result.scene.geometries[0];
    assert.ok(geometry.positions.length > 0, type);
    assert.ok(geometry.indices.length > 0, type);
    assert.ok(geometry.normals.length === geometry.positions.length, type);
  }
});

test('PGEI water commands build a separate mask scene and keep the opaque scene water-free', () => {
  const converted = buildPStudioGraphicsSceneFromCommands(new Map([
    ['__scene__', [{ type: 'camera', x: 6, y: 5, z: 8 }]],
    ['world', [{ type: 'cube', size: 1, color: '#8dbde8' }, {
      type: 'mirror_water', x: 0, y: -0.8, z: 0, width: 12, depth: 10,
      reflectivity: 0.94, waveStrength: 0.12
    }]]
  ]), {
    revision: 4,
    environmentProfile: { waterWaveSpeed: 1.2, waterReflectivity: 0.9, windDirection: [0.8, 0.6] }
  });
  assert.equal(converted.scene.entities.length, 1, 'water must not be drawn in the opaque PBR pass');
  assert.equal(converted.waterScene.entities.length, 1, 'water must have a dedicated mask draw');
  assert.equal(converted.water.planeY, -0.8);
  assert.equal(converted.water.waveAmplitude, 0.12);
  assert.equal(converted.water.reflectivity, 0.94);
  assert.deepEqual(converted.water.windDirection, [0.8, 0.6]);
  const waterEntity = converted.waterScene.entities[0];
  const waterGeometry = converted.waterScene.geometries.find(item => item.id === waterEntity.geometryId);
  assert.ok(waterGeometry.positions.length > 0);
  assert.ok(waterGeometry.indices.length > 0);
  assert.equal(converted.waterScene.materials[0].model, 'unlit');
  assert.equal(converted.waterScene.materials[0].doubleSided, true);
});

test('PGEI default feature policy enables the direct WebGPU planar-water render graph', () => {
  const valid = inspectPStudioPGEICompatibility(new Map([
    ['world', [{ type: 'water', x: 0, y: 0, z: 0, width: 8, depth: 8 }]]
  ]));
  assert.equal(valid.compatible, true);
  assert.equal(valid.waterCount, 1);
  assert.ok(!valid.blockers.some(item => item.code.startsWith('water-')));
});

test('PGEI water compatibility is limited to one horizontal surface and requires its Render Graph path', () => {
  const waterCommands = list => new Map([['water-owner', list]]);
  const valid = inspectPStudioPGEICompatibility(waterCommands([
    { type: 'water', x: 0, y: 0, z: 0, width: 8, depth: 8 }
  ]), { graphFeatures: { water: true }, renderGraphAvailable: true });
  assert.equal(valid.compatible, true);
  assert.equal(valid.waterCount, 1);
  const multiple = inspectPStudioPGEICompatibility(waterCommands([
    { type: 'water', width: 8, depth: 8 },
    { type: 'mirror_water', width: 4, depth: 4 }
  ]), { graphFeatures: { water: true }, renderGraphAvailable: true });
  assert.ok(multiple.blockers.some(item => item.code === 'water-reflector-limit'));
  const tilted = inspectPStudioPGEICompatibility(waterCommands([
    { type: 'water', width: 8, depth: 8, rotationX: 0.2 }
  ]), { graphFeatures: { water: true }, renderGraphAvailable: true });
  assert.ok(tilted.blockers.some(item => item.code === 'water-plane-orientation'));
  const noGraph = inspectPStudioPGEICompatibility(waterCommands([
    { type: 'water', width: 8, depth: 8 }
  ]), { graphFeatures: { water: true }, renderGraphAvailable: false });
  assert.ok(noGraph.blockers.some(item => item.code === 'water-render-graph-unavailable'));
});

test('unsupported PS rendering commands are surfaced instead of silently approximated', () => {
  for (const command of [
    { type: 'particle_emitter', enabled: true },
    { type: 'postfx', bloom: true },
    { type: 'material', shader: 'custom', fragmentShader: 'void main() {}' }
  ]) {
    assert.throws(
      () => buildPStudioGraphicsSceneFromCommands(new Map([['owner', [command]]])),
      error => error.code === 'PSTUDIO_PGEI_COMMAND_UNSUPPORTED'
    );
  }
});

test('PGEI applies supported named PBR GLTF material overrides from the Editor/Inspector command stream', () => {
  const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const asset = createPStudioGraphicsSceneAsset({
    id: 'model.hero-materials',
    geometries: [{
      id: 'geometry.body',
      positions: [-1,0,0, 1,0,0, 0,1,0],
      indices: [0,1,2]
    }],
    materials: [{
      id: 'material.body',
      baseColor: [1,1,1,1],
      metallic: 0.05,
      roughness: 0.82,
      metadata: { sourceName: 'Body' }
    }],
    textures: [],
    entities: [{
      id: 'entity.body', geometryId: 'geometry.body',
      materialIds: ['material.body'], matrixWorld: identity
    }],
    nodes: [], skins: [], animations: []
  });
  const models = new Map([['hero', { asset, revision: 7, report: { unsupported: [] } }]]);
  const commands = new Map([['hero-owner', [
    { type: 'model_material', name: 'Body', roughness: 0.24, metalness: 0.68,
      color: '#80a0ff', doubleSide: true, emissive: '#204080', emissiveIntensity: 1.8 },
    { type: 'model', name: 'hero' }
  ]]]);
  const compatibility = inspectPStudioPGEICompatibility(commands, { models });
  assert.equal(compatibility.compatible, true);
  const converted = buildPStudioGraphicsSceneFromCommands(commands, { models }).scene;
  const material = converted.materials.find(item => item.metadata?.sourceName === 'Body');
  assert.ok(material, 'the imported GLTF material identity must survive scene conversion');
  assert.equal(material.roughness, 0.24);
  assert.equal(material.metallic, 0.68);
  assert.equal(material.doubleSided, true);
  assert.equal(material.emissiveStrength, 1.8);
  assert.ok(material.baseColor[2] > material.baseColor[0], 'Inspector color is decoded and applied as linear-light PBR base color');
});

test('PGEI keeps unsupported advanced Inspector material operations fail-closed', () => {
  const commands = new Map([['hero-owner', [
    { type: 'model_material', name: '*', diffuseRoughness: 0.4 },
    { type: 'model', name: 'hero' }
  ]]]);
  const result = inspectPStudioPGEICompatibility(commands);
  assert.equal(result.compatible, false);
  assert.ok(result.blockers.some(item => item.code === 'unsupported-material-override'));
});

test('PGEI production preflight accepts only implemented command paths', () => {
  const compatible = inspectPStudioPGEICompatibility(new Map([
    ['__scene__', [{ type: 'camera', x: 6, y: 5, z: 8 }]],
    ['world', [{ type: 'box', width: 2, height: 1, depth: 3 }, { type: 'sphere', radius: 0.5 }]]
  ]));
  assert.equal(compatible.compatible, true);
  assert.equal(compatible.route, 'pgei');
  assert.equal(compatible.blockers.length, 0);
  assert.equal(compatible.commandTypes.box, 1);
  assert.equal(compatible.commandTypes.sphere, 1);
});

test('PGEI preflight accepts directional, point and spot lights supported by the scene converter', () => {
  const result = inspectPStudioPGEICompatibility(new Map([
    ['__scene__', [
      { type: 'light', kind: 'directional', x: -3, y: -8, z: -4, targetX: 0, targetY: 0, targetZ: 0, intensity: 1.2 },
      { type: 'light', kind: 'point', x: 2, y: 3, z: 4, intensity: 4, distance: 12 },
      { type: 'light', kind: 'spot', x: 0, y: 5, z: 2, targetX: 0, targetY: 0, targetZ: 0, intensity: 2 }
    ]],
    ['world', [{ type: 'box', width: 2, height: 1, depth: 3 }]]
  ]));
  assert.equal(result.compatible, true);
  assert.equal(result.lightCount, 3);
  assert.equal(result.blockers.length, 0);
});

test('PGEI Studio preview is explicit and never overrides the protected GENESIS environment', () => {
  const studio = new Map([['__scene__', [{ type: 'environment', preset: 'studio' }]]]);
  const explicitPreview = inspectPStudioPGEICompatibility(studio, { allowStudioEnvironment: true });
  assert.equal(explicitPreview.compatible, true);
  assert.equal(explicitPreview.route, 'pgei');
  assert.equal(explicitPreview.warnings[0].code, 'studio-environment-preview');

  const protectedGenesis = inspectPStudioPGEICompatibility(studio, {
    allowStudioEnvironment: true,
    isProtectedEnvironmentActive: true
  });
  assert.equal(protectedGenesis.compatible, false);
  assert.equal(protectedGenesis.route, 'preserved-legacy');
  assert.ok(protectedGenesis.blockers.some(item => item.code === 'environment-parity'));

  const normalDay = inspectPStudioPGEICompatibility(new Map([
    ['__scene__', [{ type: 'environment', preset: 'day', timeOfDay: 12 }]]
  ]), { allowStudioEnvironment: true });
  assert.equal(normalDay.compatible, false);
  assert.ok(normalDay.blockers.some(item => item.code === 'environment-parity'));
});

test('PGEI production preflight preserves legacy rendering for environment and unported effects', () => {
  const compatibility = inspectPStudioPGEICompatibility(new Map([
    ['__scene__', [{ type: 'environment', preset: 'day', timeOfDay: 12 }]],
    ['world', [{ type: 'water' }, { type: 'postfx', bloom: true }, { type: 'custom_draw' }]]
  ]));
  assert.equal(compatibility.compatible, false);
  assert.equal(compatibility.route, 'preserved-legacy');
  assert.deepEqual(
    [...new Set(compatibility.blockers.map(item => item.code))].sort(),
    ['environment-parity', 'unsupported-command']
  );
  assert.ok(compatibility.blockers.some(item => item.code === 'environment-parity'));
  assert.equal(compatibility.waterCount, 1, 'the masked planar-water path is active; the environment parity guard still keeps this scene on legacy rendering');
  assert.ok(!compatibility.blockers.some(item => item.code === 'water-graph-disabled'),
    'the one-horizontal-plane water graph is enabled for the independent PGEI route');
});

test('PGEI production preflight enforces the light budget and allows morphs handled by the deformation evaluator', () => {
  const lights = Array.from({ length: 9 }, (_, index) => ({ type: 'light', intensity: 1, x: index }));
  const models = new Map([['face', {
    report: { unsupported: [] },
    asset: { geometries: [{ id: 'geometry.face', morphTargets: [{ name: 'smile' }] }] }
  }]]);
  const compatibility = inspectPStudioPGEICompatibility(new Map([
    ['world', [...lights, { type: 'model', name: 'face' }]]
  ]), { models });
  assert.equal(compatibility.compatible, false);
  assert.ok(compatibility.blockers.some(item => item.code === 'light-budget'));
  assert.ok(!compatibility.blockers.some(item => item.code === 'morph-target-runtime'));

  const morphOnly = inspectPStudioPGEICompatibility(new Map([
    ['world', [{ type: 'model', name: 'face' }]]
  ]), { models });
  assert.equal(morphOnly.compatible, true);
  assert.equal(morphOnly.route, 'pgei');
});

test('PGEI production preflight distinguishes pending model assets from unsupported content', () => {
  const compatibility = inspectPStudioPGEICompatibility(new Map([
    ['world', [{ type: 'model', name: 'character.glb' }]]
  ]));
  assert.equal(compatibility.compatible, true);
  assert.deepEqual(compatibility.pendingAssets, ['character.glb']);
});

test('PGEI PS conversion does not access a Three.js global', () => {
  const previous = globalThis.THREE;
  try {
    delete globalThis.THREE;
    const result = buildPStudioGraphicsSceneFromCommands(new Map([['owner', [{ type: 'cube', size: 1 }]]]));
    assert.equal(result.scene.entities.length, 1);
    assert.equal(globalThis.THREE, undefined);
  } finally {
    if (previous !== undefined) globalThis.THREE = previous;
  }
});


function makeAnimatedGlb() {
  const bin = new ArrayBuffer(68), binView = new DataView(bin);
  [0,0,0, 1,0,0, 0,1,0].forEach((value,index)=>binView.setFloat32(index*4,value,true));
  binView.setFloat32(36,0,true);binView.setFloat32(40,1,true);
  [0,0,0, 1,0,0].forEach((value,index)=>binView.setFloat32(44+index*4,value,true));
  const json = {
    asset:{version:'2.0'},
    buffers:[{byteLength:68}],
    bufferViews:[
      {buffer:0,byteOffset:0,byteLength:36},
      {buffer:0,byteOffset:36,byteLength:8},
      {buffer:0,byteOffset:44,byteLength:24}
    ],
    accessors:[
      {bufferView:0,componentType:5126,count:3,type:'VEC3'},
      {bufferView:1,componentType:5126,count:2,type:'SCALAR',min:[0],max:[1]},
      {bufferView:2,componentType:5126,count:2,type:'VEC3'}
    ],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    nodes:[{mesh:0,translation:[0,0,0]}],
    animations:[{name:'Walk',samplers:[{input:1,output:2,interpolation:'LINEAR'}],channels:[{sampler:0,target:{node:0,path:'translation'}}]}],
    scenes:[{nodes:[0]}],scene:0
  };
  const encoded = new TextEncoder().encode(JSON.stringify(json)), padded = (encoded.length+3)&~3;
  const total=12+8+padded+8+68, glb=new ArrayBuffer(total), view=new DataView(glb);
  view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,total,true);
  view.setUint32(12,padded,true);view.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
  view.setUint32(20+padded,68,true);view.setUint32(24+padded,0x004e4942,true);new Uint8Array(glb,28+padded,68).set(new Uint8Array(bin));
  return glb;
}

test('PGEI imports GLB clips into the scene and resolves a PS animation command', async () => {
  const loaded = await loadPStudioGLTF(makeAnimatedGlb(), { id: 'model.hero' });
  assert.equal(loaded.asset.animations.length, 1);
  assert.equal(loaded.asset.animations[0].metadata.name, 'Walk');
  const commands = new Map([['hero-owner', [
    { type: 'model', name: 'hero', x: 0, y: 0, z: 0, scale: 1 },
    { type: 'animation', clipName: 'Walk', loop: true, speed: 1.5 }
  ]]]);
  const models = new Map([['hero', loaded]]);
  const compatibility = inspectPStudioPGEICompatibility(commands, { models });
  assert.equal(compatibility.compatible, true);
  assert.equal(compatibility.animationCount, 1);
  const result = buildPStudioGraphicsSceneFromCommands(commands, { models, revision: 4 });
  assert.equal(result.scene.animations.length, 1);
  assert.ok(result.scene.animations[0].id.startsWith('psmodel.hero.'));
  assert.ok(result.scene.animations[0].tracks[0].targetId.startsWith('psmodel.hero.'));
  assert.equal(result.animation.clipId, result.scene.animations[0].id);
  assert.equal(result.animation.loop, true);
  assert.equal(result.animation.speed, 1.5);
});

test('PGEI rejects animation clips which are missing and multiple active clip commands', async () => {
  const loaded = await loadPStudioGLTF(makeAnimatedGlb(), { id: 'model.hero' });
  const models = new Map([['hero', loaded]]);
  const missing = inspectPStudioPGEICompatibility(new Map([['hero-owner', [
    { type: 'model', name: 'hero' }, { type: 'animation', clipName: 'NotThere' }
  ]]]), { models });
  assert.equal(missing.compatible, false);
  assert.ok(missing.blockers.some(item => item.code === 'animation-clip-missing'));

  const multiple = inspectPStudioPGEICompatibility(new Map([['hero-owner', [
    { type: 'model', name: 'hero' },
    { type: 'animation', clipName: 'Walk' },
    { type: 'animation', clipName: 'Walk' }
  ]]]), { models });
  assert.equal(multiple.compatible, false);
  assert.ok(multiple.blockers.some(item => item.code === 'animation-multiplex-limit'));

  const unsupportedBlend = inspectPStudioPGEICompatibility(new Map([['hero-owner', [
    { type: 'model', name: 'hero' }, { type: 'animation_blend', first: 'Walk', second: 'Walk', weight: 0.5 }
  ]]]), { models });
  assert.equal(unsupportedBlend.compatible, false);
  assert.ok(unsupportedBlend.blockers.some(item => item.code === 'unsupported-command'));
});

test('PGEI measures the visible legacy viewport while its cloned canvas is hidden', async () => {
  const { createPStudioPSCommandRenderer } = await import('../static/pstudio_graphics_ps_command_runtime.mjs');
  const resizes = [];
  const pgeiCanvas = {
    style: { display: 'none' },
    setAttribute() {},
    getBoundingClientRect() { return { width: 0, height: 0 }; },
    remove() {}
  };
  const legacyCanvas = {
    style: { display: 'block' },
    clientWidth: 960,
    clientHeight: 540,
    getBoundingClientRect() { return { width: 754, height: 424 }; },
    cloneNode() { return pgeiCanvas; },
    insertAdjacentElement() {}
  };
  const adapter = {
    supports: () => true,
    async initialize() {
      return {
        render() { return true; },
        resize(width, height, pixelRatio) { resizes.push([width, height, pixelRatio]); return true; },
        getCapabilities() { return { backend: 'webgpu' }; },
        dispose() { return true; }
      };
    }
  };
  const renderer = createPStudioPSCommandRenderer({
    legacyCanvas,
    createAdapter: () => adapter,
    enableRenderGraph: false
  });
  try {
    assert.equal(await renderer.initialize(), true);
    assert.deepEqual(resizes[0], [754, 424, 1],
      'the PGEI render targets must use the actual visible viewport, not a hidden-canvas fallback size');
  } finally {
    renderer.dispose();
  }
});

test('PGEI PS renderer forwards active GLB animation timing to the independent runtime', async () => {
  const frames = [];
  const canvas = {
    style:{}, setAttribute(){}, getBoundingClientRect(){return {width:640,height:360};}, remove(){}
  };
  const legacyCanvas = {
    style:{}, clientWidth:640, clientHeight:360,
    cloneNode(){return canvas;}, insertAdjacentElement(){}
  };
  const assetStore = { async get(name) {
    return name === 'hero' ? new Blob([makeAnimatedGlb()], {type:'model/gltf-binary'}) : null;
  }};
  const adapter = {
    supports:()=>true,
    async initialize() { return {
      deviceLost:new Promise(()=>{}),
      render(frame){frames.push(frame);return true;},
      resize(){return true;},
      getCapabilities(){return {backend:'webgpu'};},
      getDevice(){return null;}, getCurrentSurfaceView(){return null;},
      dispose(){return true;}
    }; }
  };
  const { createPStudioPSCommandRenderer } = await import('../static/pstudio_graphics_ps_command_runtime.mjs');
  const renderer = createPStudioPSCommandRenderer({
    legacyCanvas, assetStore:()=>assetStore, createAdapter:()=>adapter
  });
  try {
    assert.equal(await renderer.initialize(), true);
    const commands = new Map([['hero-owner', [
      {type:'model',name:'hero',x:0,y:0,z:0,scale:1},
      {type:'animation',clipName:'Walk',loop:false,speed:2}
    ]]]);
    assert.equal(renderer.render(commands,{timeSeconds:10,deltaSeconds:1/60}), true);
    for(let i=0;i<100 && renderer.getModelStatus('hero').state!=='ready';i++) await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(renderer.getModelStatus('hero').state,'ready');
    const played = frames.at(-1);
    assert.equal(played.animation.clipId.includes('glb.animation.0'),true);
    assert.equal(played.animation.loop,false);
    assert.equal(played.animation.timeSeconds,0);
    assert.equal(played.scene.animations.length,1);
  } finally {
    renderer.dispose();
  }
});

function makeStaticGlb(translationX = 2) {
  const bin = new ArrayBuffer(36), binView = new DataView(bin);
  [0,0,0, 1,0,0, 0,1,0].forEach((value,index)=>binView.setFloat32(index*4,value,true));
  const json = {asset:{version:'2.0'},buffers:[{byteLength:36}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36}],
    accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'}],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],nodes:[{mesh:0,translation:[translationX,0,0]}],
    scenes:[{nodes:[0]}],scene:0};
  const encoded = new TextEncoder().encode(JSON.stringify(json)), padded = (encoded.length+3)&~3;
  const total=12+8+padded+8+36, glb=new ArrayBuffer(total), view=new DataView(glb);
  view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,total,true);
  view.setUint32(12,padded,true);view.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
  view.setUint32(20+padded,36,true);view.setUint32(24+padded,0x004e4942,true);new Uint8Array(glb,28+padded,36).set(new Uint8Array(bin));
  return glb;
}

test('PGEI command adapter composes stored GLB scene assets without Three.js objects', async () => {
  const loaded = await loadPStudioGLTF(makeStaticGlb(), { id: 'model.bird' });
  const result = buildPStudioGraphicsSceneFromCommands(
    new Map([['player',[{type:'model',name:'bird',x:10,y:2,z:-3,scale:2}]]]),
    { models: new Map([['bird',loaded]]) }
  );
  assert.equal(result.modelRequests.length,0);
  assert.equal(result.scene.entities.length,1);
  assert.equal(result.scene.geometries.length,1);
  assert.equal(result.scene.nodes.length,1);
  const entity=result.scene.entities[0];
  assert.ok(entity.geometryId.startsWith('psmodel.bird.'));
  assert.deepEqual(Array.from(entity.matrixWorld.slice(12,15)),[14,2,-3]);
  assert.equal(result.scene.kind,'pstudio-graphics-scene-asset');
});


test('existing PGEI Render Graph executor updates the active PS scene frame without rebuilding the executor', () => {
  const fakeDevice = {
    createTexture() { return {}; },
    createShaderModule() { return {}; },
    createRenderPipeline() { return {}; },
    createBindGroupLayout() { return {}; },
    createPipelineLayout() { return {}; },
    createCommandEncoder() { return {}; },
    createSampler() { return {}; }
  };
  const first = createPStudioGraphicsSceneAsset({ id: 'graph.first', geometries: [], materials: [], textures: [], entities: [] });
  const second = createPStudioGraphicsSceneAsset({ id: 'graph.second', geometries: [], materials: [], textures: [], entities: [] });
  const executor = createPStudioWebGPURenderGraphExecutor({
    device: fakeDevice, sceneAsset: first, frame: { scene: first, timeSeconds: 0 }
  });
  const next = executor.setFrame({ scene: second, timeSeconds: 12, features: { water: false, post: false } });
  assert.equal(next.scene.id, 'graph.second');
  assert.equal(next.timeSeconds, 12);
  assert.equal(next.features.water, false);
  assert.equal(typeof executor.createSuite, 'function');
  assert.equal(typeof executor.execute, 'function');
  executor.dispose();
});


test('PGEI Render Graph clamps IBL roughness uniforms before recording fullscreen passes', async () => {
  const writes = [];
  const scene = createPStudioGraphicsSceneAsset({
    id: 'graph.clamp.scene', geometries: [], materials: [], textures: [], entities: []
  });
  const fakeDevice = {
    createTexture() { return { createView() { return {}; }, destroy() {} }; },
    createSampler() { return {}; },
    createBindGroupLayout(descriptor) { return { descriptor }; },
    createPipelineLayout(descriptor) { return { descriptor }; },
    createShaderModule(descriptor) { return { descriptor }; },
    createRenderPipeline(descriptor) { return { descriptor }; },
    createBuffer(descriptor) { return { descriptor, destroy() {} }; },
    createBindGroup(descriptor) { return { descriptor }; },
    createCommandEncoder() {
      return {
        beginRenderPass() { return { setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }; },
        finish() { return {}; }
      };
    },
    queue: {
      writeBuffer(_buffer, _offset, data) { writes.push(Array.from(data)); },
      submit() {}
    }
  };
  const executor = createPStudioWebGPURenderGraphExecutor({
    device: fakeDevice,
    sceneAsset: scene,
    frame: { scene, iblRoughness: -10 }
  });
  try {
    await executor.handlers['ibl-prefilter']({
      resourceIds: { skyRadiance: 'sky', iblSpecular: 'output' },
      resources: {
        sky: { view: { sky: true } },
        output: { view: { output: true }, width: 16, height: 16, format: 'rgba16float', mipLevelCount: 1 }
      }
    });
    assert.equal(writes.length, 1);
    assert.ok(Math.abs(writes[0][22] - 0.045) < 1e-6, 'roughness must be clamped to the supported GGX minimum within Float32 precision');
  } finally {
    executor.dispose();
  }
});


test('PGEI shadow/depth passes prune animated geometry and transform buffers after scene replacement', async () => {
  const makePass = () => ({
    setPipeline(){}, setBindGroup(){}, setVertexBuffer(){}, setIndexBuffer(){},
    draw(){}, drawIndexed(){}, end(){}
  });
  const fakeDevice = {
    createTexture(){return {createView(){return {};},destroy(){}};},
    createSampler(){return {};},
    createShaderModule(){return {};},
    createBindGroupLayout(){return {};},
    createPipelineLayout(){return {};},
    createRenderPipeline(){return {};},
    createBindGroup(){return {};},
    createBuffer(){return {destroy(){this.destroyed=true;}};},
    createCommandEncoder(){return {beginRenderPass:makePass,finish(){return {};}};},
    queue:{writeBuffer(){},submit(){}}
  };
  const first = buildPStudioGraphicsSceneFromCommands(new Map([
    ['__scene__',[{type:'grid',size:20,divisions:10}]],
    ['crate',[{type:'box',width:2,height:2,depth:2}]]
  ]),{revision:1}).scene;
  const second = buildPStudioGraphicsSceneFromCommands(new Map([
    ['other',[{type:'sphere',radius:1}]]
  ]),{revision:2}).scene;
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const executor=createPStudioWebGPURenderGraphExecutor({
    device:fakeDevice,sceneAsset:first,
    frame:{scene:first,shadowViewProjection:identity,view:{viewProjectionMatrix:identity}}
  });
  const resource = name => ({view:{name},format:'depth32float'});
  try {
    await executor.handlers['shadow-map']({
      resourceIds:{shadowDepth:'shadow'},
      resources:{shadow:resource('shadow')}
    });
    assert.equal(executor.getDiagnostics().depthGeometryCount,1,'shadow-only pass draws only shadow casters');
    await executor.handlers['depth-prepass']({
      resourceIds:{sceneDepth:'depth'},
      resources:{depth:resource('depth')}
    });
    assert.equal(executor.getDiagnostics().depthGeometryCount,2);
    assert.equal(executor.getDiagnostics().depthTransformCount,2);

    executor.setFrame({scene:second,shadowViewProjection:identity,view:{viewProjectionMatrix:identity}});
    await executor.handlers['shadow-map']({
      resourceIds:{shadowDepth:'shadow'},
      resources:{shadow:resource('shadow')}
    });
    await executor.handlers['depth-prepass']({
      resourceIds:{sceneDepth:'depth'},
      resources:{depth:resource('depth')}
    });
    assert.equal(executor.getDiagnostics().depthGeometryCount,1);
    assert.equal(executor.getDiagnostics().depthTransformCount,1);
    assert.equal(executor.getDiagnostics().sceneId,second.id);
  } finally {
    executor.dispose();
  }
});

test('PGEI Render Graph GPU resource allocation preserves bounded mip chains', async () => {
  const textureDescriptors = [];
  const fakeDevice = {
    createTexture(descriptor) {
      textureDescriptors.push(descriptor);
      return { createView() { return {}; }, destroy() {} };
    },
    createSampler() { return {}; },
    createShaderModule() { return {}; },
    createRenderPipeline() { return {}; },
    createBindGroupLayout() { return {}; },
    createPipelineLayout() { return {}; },
    createCommandEncoder() { return {}; }
  };
  const scene = createPStudioGraphicsSceneAsset({
    id: 'graph.mips.scene', geometries: [], materials: [], textures: [], entities: []
  });
  const executor = createPStudioWebGPURenderGraphExecutor({ device: fakeDevice, sceneAsset: scene });
  const resource = await executor.backend.createResource({
    id: 'ibl-specular-test', width: 64, height: 32, format: 'rgba16float', mipLevelCount: 6
  });
  assert.equal(textureDescriptors[0].mipLevelCount, 6);
  assert.equal(resource.mipLevelCount, 6);
  const bounded = await executor.backend.createResource({
    id: 'oversized-mip-test', width: 16, height: 8, format: 'rgba16float', mipLevelCount: 99
  });
  assert.equal(textureDescriptors[1].mipLevelCount, 5);
  assert.equal(bounded.mipLevelCount, 5);
  const depthResource = await executor.backend.createResource({
    id: 'depth-no-storage-test', width: 16, height: 8, format: 'depth32float', usage: ['storage-write']
  });
  const storageResource = await executor.backend.createResource({
    id: 'color-storage-test', width: 16, height: 8, format: 'rgba16float', usage: ['storage-write']
  });
  const storageBinding = globalThis.GPUTextureUsage?.STORAGE_BINDING ?? 8;
  assert.equal((textureDescriptors[2].usage & storageBinding) !== 0, false,
    'depth formats must not receive the incompatible storage binding usage');
  assert.equal((textureDescriptors[3].usage & storageBinding) !== 0, true,
    'color resources that request storage writes must retain storage binding usage');
  resource.texture.destroy();
  bounded.texture.destroy();
  depthResource.texture.destroy();
  storageResource.texture.destroy();
  executor.dispose();
});


test('PGEI converts encoded GLTF image bytes into owned RGBA8 texture data', async () => {
  let closed = false, drawn = null;
  class FakeCanvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        drawImage(image, x, y, width, height) { drawn = { image, x, y, width, height }; },
        getImageData() { return { data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128]) }; }
      };
    }
  }
  const bitmap = { width: 2, height: 1, close() { closed = true; } };
  const result = await decodePStudioImageRgba8(new Uint8Array([1, 2, 3]), 'image/png', {
    createImageBitmap: async blob => {
      assert.equal(blob.type, 'image/png');
      return bitmap;
    },
    OffscreenCanvas: FakeCanvas
  });
  assert.equal(result.width, 2);
  assert.equal(result.height, 1);
  assert.deepEqual(Array.from(result.data), [255, 0, 0, 255, 0, 255, 0, 128]);
  assert.equal(drawn.image, bitmap);
  assert.equal(closed, true);
});

test('PGEI rejects invalid or excessive decoded image dimensions', async () => {
  class FakeCanvas {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {}, getImageData() { return { data: new Uint8ClampedArray(4) }; } }; }
  }
  await assert.rejects(decodePStudioImageRgba8(new Uint8Array([1]), 'image/png', {
    createImageBitmap: async () => ({ width: 0, height: 1 }),
    OffscreenCanvas: FakeCanvas
  }), /dimensions/);
  await assert.rejects(decodePStudioImageRgba8(new Uint8Array([1]), 'image/png', {
    createImageBitmap: async () => ({ width: 9000, height: 9000 }),
    OffscreenCanvas: FakeCanvas
  }), /64-megapixel/);
});


test('PStudio PS command runtime drives the independent PGEI session and rolls unsupported scenes back', async () => {
  const previous = globalThis.THREE;
  const frames = [];
  let disposed = false, fallbacks = 0, activations = 0, lastFallback = null, reads = 0, modelTranslationX = 2;
  const assetStore = {
    async get(name) {
      if (name !== 'bird') return null;
      reads++;
      return new Blob([makeStaticGlb(modelTranslationX)], { type: 'model/gltf-binary' });
    }
  };
  const pgeiCanvas = {
    id: '',
    style: {},
    setAttribute() {},
    getBoundingClientRect() { return { width: 640, height: 360 }; },
    remove() { this.removed = true; }
  };
  const legacyCanvas = {
    style: {},
    clientWidth: 640, clientHeight: 360,
    cloneNode() { return pgeiCanvas; },
    insertAdjacentElement(position, element) { this.inserted = element; }
  };
  const adapter = {
    supports: () => true,
    async initialize() {
      return {
        backend: 'webgpu',
        deviceLost: new Promise(() => {}),
        render(frame) { frames.push(frame); return true; },
        resize() { return true; },
        getCapabilities() { return { backend: 'webgpu', testAdapter: true }; },
        getDevice() { return null; },
        getCurrentSurfaceView() { return null; },
        getMetrics() { return null; },
        dispose() { disposed = true; return true; }
      };
    }
  };
  try {
    delete globalThis.THREE;
    const { createPStudioPSCommandRenderer } = await import('../static/pstudio_graphics_ps_command_runtime.mjs');
    const renderer = createPStudioPSCommandRenderer({
      legacyCanvas,
      assetStore: () => assetStore,
      createAdapter: () => adapter,
      onActivation(detail) { activations++; assert.equal(detail.backend, 'webgpu'); },
      onFallback(detail) { fallbacks++; lastFallback = detail; }
    });
    assert.equal(await renderer.initialize(), true);
    assert.equal(renderer.getState().runtime.state, 'ready');
    assert.equal(renderer.getState().graphAvailable, false);
    const commands = new Map([
      ['__scene__', [{ type: 'camera', x: 6, y: 5, z: 8, targetX: 0, targetY: 0, targetZ: 0 }]],
      ['player', [{ type: 'box', x: 1, y: 2, z: 3, width: 2, height: 3, depth: 4, color: '#c08040' }]]
    ]);
    assert.equal(renderer.render(commands, { timeSeconds: 1, deltaSeconds: 1 / 60 }), true);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].scene.entities.length, 1);
    assert.equal(frames[0].scene.geometries.length, 1);
    assert.equal(pgeiCanvas.style.display, 'block');
    assert.equal(legacyCanvas.style.display, 'none');
    assert.equal(activations, 1, 'PGEI activation is reported only after a frame is accepted');
    assert.equal(renderer.getState().compatibility.compatible, true);

    const modelCommands = new Map([['bird-owner', [{ type: 'model', name: 'bird', x: 10, y: 0, z: 0, scale: 1 }]]]);
    assert.equal(renderer.render(modelCommands), true);
    for (let attempt = 0; attempt < 40 && renderer.getModelStatus('bird').state !== 'ready'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.equal(renderer.getModelStatus('bird').state, 'ready');
    const firstModelRevision = renderer.getModelStatus('bird').revision;
    const firstModelEntity = frames.at(-1).scene.entities[0];
    assert.ok(firstModelEntity.geometryId.startsWith('psmodel.bird.' + firstModelRevision + '.'));
    assert.deepEqual(Array.from(firstModelEntity.matrixWorld.slice(12, 15)), [12, 0, 0]);

    modelTranslationX = 3;
    assert.equal(renderer.invalidateAsset('bird'), true);
    for (let attempt = 0; attempt < 100 &&
      (renderer.getModelStatus('bird').state !== 'ready' || renderer.getModelStatus('bird').revision === firstModelRevision);
      attempt++) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.equal(renderer.getModelStatus('bird').state, 'ready');
    const secondModelRevision = renderer.getModelStatus('bird').revision;
    const secondModelEntity = frames.at(-1).scene.entities[0];
    assert.notEqual(secondModelRevision, firstModelRevision);
    assert.ok(secondModelEntity.geometryId.startsWith('psmodel.bird.' + secondModelRevision + '.'));
    assert.deepEqual(Array.from(secondModelEntity.matrixWorld.slice(12, 15)), [13, 0, 0]);
    assert.equal(reads, 2);

    const protectedScene = new Map([['__scene__', [{ type: 'environment', preset: 'day' }]]]);
    assert.equal(renderer.render(protectedScene), false);
    assert.equal(fallbacks, 1);
    assert.equal(lastFallback.compatibility.compatible, false);
    assert.equal(lastFallback.compatibility.blockers[0].code, 'environment-parity');
    assert.equal(renderer.inspect(protectedScene).route, 'preserved-legacy');
    assert.equal(pgeiCanvas.style.display, 'none');
    assert.equal(legacyCanvas.style.display, 'block');
    assert.equal(renderer.getState().compatibility.compatible, false);
    assert.equal(renderer.getState().fallbackLocked, true);
    assert.equal(renderer.render(protectedScene), false);
    assert.equal(fallbacks, 1);

    // A scene whose command values change must get a fresh PGEI attempt.
    // The previous type-only signature incorrectly kept this scene locked on legacy.
    const changedScene = new Map([['__scene__', [{ type: 'environment', preset: 'day', timeOfDay: 13 }]]]);
    assert.equal(renderer.render(changedScene), false);
    assert.equal(fallbacks, 2);
    assert.equal(renderer.getState().fallbackLocked, true);
    assert.equal(renderer.dispose(), true);
    assert.equal(disposed, true);
    assert.equal(pgeiCanvas.removed, true);
    assert.equal(globalThis.THREE, undefined);
  } finally {
    if (previous !== undefined) globalThis.THREE = previous;
  }
});


test('PGEI opaque pass composites the atmosphere image before submitting PBR draws', async () => {
  const copies = [], submissions = [];
  const fakeDevice = {
    createTexture() { return {}; },
    createShaderModule() { throw new Error('stop after verifying the sky copy'); },
    createRenderPipeline() { return {}; },
    createBindGroupLayout() { return {}; },
    createPipelineLayout() { return {}; },
    createSampler() { return {}; },
    createCommandEncoder() {
      return {
        copyTextureToTexture(source, destination, size) { copies.push({ source, destination, size }); },
        finish() { return { kind: 'fake-command-buffer' }; }
      };
    },
    queue: { submit(items) { submissions.push(items); } }
  };
  const scene = createPStudioGraphicsSceneAsset({
    id: 'graph.sky-composite', geometries: [], materials: [], textures: [], entities: []
  });
  const executor = createPStudioWebGPURenderGraphExecutor({
    device: fakeDevice, sceneAsset: scene,
    frame: { scene, view: { viewProjectionMatrix: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1] } }
  });
  const texture = name => ({ name });
  const resource = name => ({
    texture: texture(name), view: { name: name + '-view' },
    width: 8, height: 4, format: 'rgba16float'
  });
  const resources = {
    sky: resource('sky'), skyBackground: resource('skyBackground'),
    opaque: resource('opaque'), depth: resource('depth'),
    ibl: resource('ibl'), brdf: resource('brdf'), diffuse: resource('diffuse')
  };
  await assert.rejects(executor.handlers['opaque-forward']({
    resourceIds: {
      skyRadiance: 'sky', skyBackground: 'skyBackground',
      opaqueHdr: 'opaque', sceneDepth: 'depth',
      iblSpecular: 'ibl', iblBrdfLut: 'brdf', iblDiffuse: 'diffuse'
    },
    resources
  }));
  assert.equal(copies.length, 1);
  assert.equal(copies[0].source.texture.name, 'skyBackground');
  assert.equal(copies[0].destination.texture.name, 'opaque');
  assert.deepEqual(copies[0].size, { width: 8, height: 4, depthOrArrayLayers: 1 });
  assert.equal(submissions.length, 1);
  executor.dispose();
});

function makeMorphTargetGlb() {
  const base = [0,0,0, 1,0,0, 0,1,0];
  const delta = [0,0,1, 0,0,1, 0,0,1];
  const bin = new ArrayBuffer(72), binView = new DataView(bin);
  [...base, ...delta].forEach((value,index)=>binView.setFloat32(index*4,value,true));
  const json = {
    asset:{version:'2.0'},
    buffers:[{byteLength:72}],
    bufferViews:[
      {buffer:0,byteOffset:0,byteLength:36},
      {buffer:0,byteOffset:36,byteLength:36}
    ],
    accessors:[
      {bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]},
      {bufferView:1,componentType:5126,count:3,type:'VEC3'}
    ],
    meshes:[{primitives:[{attributes:{POSITION:0},targets:[{POSITION:1}]}],weights:[1]}],
    nodes:[{mesh:0,weights:[1]}],
    scenes:[{nodes:[0]}],scene:0
  };
  const encoded=new TextEncoder().encode(JSON.stringify(json)),padded=(encoded.length+3)&~3;
  const total=12+8+padded+8+72,glb=new ArrayBuffer(total),view=new DataView(glb);
  view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,total,true);
  view.setUint32(12,padded,true);view.setUint32(16,0x4e4f534a,true);
  new Uint8Array(glb,20,encoded.length).set(encoded);
  view.setUint32(20+padded,72,true);view.setUint32(24+padded,0x004e4942,true);
  new Uint8Array(glb,28+padded,72).set(new Uint8Array(bin));
  return glb;
}

test('PGEI GLB morph targets survive command conversion and bind-pose deformation', async () => {
  const loaded = await loadPStudioGLTF(makeMorphTargetGlb(), { id:'model.face' });
  assert.equal(loaded.asset.geometries[0].morphTargets.length,1);
  assert.deepEqual(loaded.asset.entities[0].morphWeights,[1]);
  const commands = new Map([['face-owner',[{type:'model',name:'face',x:0,y:0,z:0,scale:1}]]]);
  const models = new Map([['face',loaded]]);
  const compatibility = inspectPStudioPGEICompatibility(commands,{models});
  assert.equal(compatibility.compatible,true);
  const converted = buildPStudioGraphicsSceneFromCommands(commands,{models,revision:9}).scene;
  assert.equal(converted.geometries.length,1);
  assert.equal(converted.geometries[0].morphTargets.length,1);
  assert.deepEqual(converted.entities[0].morphWeights,[1]);
  const deformed = evaluatePStudioSceneBindPose(converted,{gpuSkinning:false});
  assert.equal(deformed.metadata.bindPoseResolved,true);
  const deformedGeometry = deformed.geometries.find(item => item.id === deformed.entities[0].geometryId);
  assert.ok(deformedGeometry, 'the entity must reference its evaluated morph geometry');
  assert.ok(deformedGeometry.positions[2] > converted.geometries[0].positions[2]);
});


test('PGEI forwards fresh WebGPU timestamp samples to PVCS with the originating frame context', async () => {
  const gpuSamples = [];
  const frames = [];
  let metrics = {
    gpuRenderMs: null, gpuTimingFresh: false, gpuTimingAvailable: false,
    gpuRenderSampleSequence: 0, gpuRenderSourceFrameSequence: 0,
    gpuRenderFrameSequence: 0, gpuTimingSource: 'timestamp-query'
  };
  const context = Object.freeze({
    backend: 'webgpu', scene: 'pvcs-timestamp-scene', quality: 'high',
    renderWidth: 640, renderHeight: 360, renderPixelRatio: 1, effects: Object.freeze({})
  });
  const profiler = {
    isMonitoringEnabled: () => true,
    beginFrame: () => context,
    getMonitoringGeneration: () => 7,
    recordStage() { return true; },
    recordFrameMetrics() { return true; },
    recordGpuFrameMetrics(value, capturedContext, generation) {
      gpuSamples.push({ value, context: capturedContext, generation });
      return true;
    }
  };
  const canvas = {
    style: {}, width: 640, height: 360,
    setAttribute() {},
    getBoundingClientRect() { return { width: 640, height: 360 }; },
    remove() {}
  };
  const legacyCanvas = {
    style: {}, clientWidth: 640, clientHeight: 360,
    cloneNode() { return canvas; },
    insertAdjacentElement() {}
  };
  const adapter = {
    supports: () => true,
    async initialize() {
      return {
        deviceLost: new Promise(() => {}),
        render(frame) {
          frames.push(frame);
          const sequence = Number(frame.frameId);
          metrics = {
            gpuRenderMs: 4.25, gpuTimingFresh: true, gpuTimingAvailable: true,
            gpuRenderSampleSequence: sequence, gpuRenderSourceFrameSequence: sequence,
            gpuRenderFrameSequence: sequence, gpuTimingSource: 'timestamp-query'
          };
          return true;
        },
        resize() { return true; },
        getCapabilities() { return { backend: 'webgpu' }; },
        getDevice() { return null; },
        getCurrentSurfaceView() { return null; },
        getMetrics() { return metrics; },
        dispose() { return true; }
      };
    }
  };
  const { createPStudioPSCommandRenderer } = await import('../static/pstudio_graphics_ps_command_runtime.mjs');
  const renderer = createPStudioPSCommandRenderer({
    legacyCanvas,
    createAdapter: () => adapter,
    getPVCS: () => profiler,
    enableRenderGraph: false,
    enableTimestampQuery: true
  });
  try {
    assert.equal(await renderer.initialize(), true);
    const commands = new Map([
      ['__scene__', [{ type: 'camera', x: 6, y: 5, z: 8 }]],
      ['pvcs-owner', [{ type: 'box', size: 1, color: '#8dbde8' }]]
    ]);
    assert.equal(renderer.render(commands, { timeSeconds: 0.1, deltaSeconds: 1 / 60 }), true);
    assert.equal(renderer.render(commands, { timeSeconds: 0.1167, deltaSeconds: 1 / 60 }), true);
    assert.equal(frames.length, 2);
    assert.equal(gpuSamples.length, 1);
    assert.equal(gpuSamples[0].value, 4.25);
    assert.equal(gpuSamples[0].context, context);
    assert.equal(gpuSamples[0].generation, 7);
    const stats = renderer.getPerformanceStats();
    assert.equal(stats.gpuTimingFresh, true);
    assert.equal(stats.gpuRenderMs, 4.25);
    assert.equal(stats.gpuRenderSampleSequence, 2);
    assert.equal(stats.gpuRenderFrameSequence, 2);
  } finally {
    renderer.dispose();
  }
});


test('PGEI production defaults activate the full independent lighting and post frame graph', () => {
  const runtime = fs.readFileSync(path.join(root, 'static/pstudio_graphics_ps_command_runtime.mjs'), 'utf8');
  const suiteSource = fs.readFileSync(path.join(root, 'static/pstudio_graphics_rendering_suite.mjs'), 'utf8');
  assert.match(runtime, /fog: true, water: true, gi: true, volumetrics: true, post: true, present: true/,
    'production PS command frames must enable fog, water, GI, volumetrics and post-processing together');
  for (const stage of ['gi-probes', 'volumetric-lighting', 'post-processing', 'tone-map-present']) {
    assert.match(suiteSource, new RegExp('id:\\"' + stage + '\\"'),
      'the canonical PGEI graph must own the ' + stage + ' pass');
  }
});
