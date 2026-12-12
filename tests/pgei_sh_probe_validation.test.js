'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('SH radiance sanitization bounds finite coefficients and clears non-finite values', async () => {
  const { sanitizePStudioSHCoefficients } = await import('../static/pstudio_graphics_gi.mjs');
  const input = Array.from({ length: 9 }, (_, index) => [
    index === 0 ? 25000 : Number.NaN,
    index === 0 ? -25000 : Number.POSITIVE_INFINITY,
    index === 0 ? 42 : Number.NEGATIVE_INFINITY
  ]);
  const result = sanitizePStudioSHCoefficients(input);

  assert.deepEqual(result.slice(0, 6), [10000, -10000, 42, 0, 0, 0]);
  assert.equal(result.length, 27);
  assert.ok(result.every(Number.isFinite));
  assert.ok(result.every(value => value >= -10000 && value <= 10000));
  assert.ok(Object.isFrozen(result));
});

test('PGEI scene assets sanitize SH inputs and multi-bounce propagation remains bounded', async () => {
  const [
    { createPStudioGraphicsSceneAsset },
    { solvePStudioSHMultiBounce }
  ] = await Promise.all([
    import('../static/pstudio_graphics_scene_asset.mjs'),
    import('../static/pstudio_graphics_gi.mjs')
  ]);
  const source = Array.from({ length: 9 }, () => [25000, -25000, Number.NaN]);
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.sh-radiance-bounds',
    geometries: [{ id: 'geo', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    lighting: {
      shGrid: { min: [0, 0, 0], max: [1, 1, 1], dimensions: [2, 1, 1] },
      shProbes: [
        { position: [0, 0, 0], coefficients: source, albedo: [1, 1, 1] },
        { position: [1, 0, 0], coefficients: source, albedo: [1, 1, 1] }
      ]
    },
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });

  assert.deepEqual(scene.lighting.shProbes[0].coefficients.slice(0, 3), [10000, -10000, 0]);
  const propagated = solvePStudioSHMultiBounce({
    probes: scene.lighting.shProbes,
    bounces: 4,
    bounceEnergy: 0.5,
    radius: 8
  });
  for (const probe of propagated.probes) {
    assert.ok(probe.coefficients.every(Number.isFinite));
    assert.ok(probe.coefficients.every(value => value >= -10000 && value <= 10000));
  }
});

test('the independent WebGPU renderer sanitizes SH values at the GPU upload boundary', () => {
  const renderer = fs.readFileSync(path.join(root, 'static', 'pstudio_graphics_webgpu_scene_renderer.mjs'), 'utf8');
  assert.match(renderer, /import \{ sanitizePStudioSHCoefficients, solvePStudioSHMultiBounce \} from ['"]\.\/pstudio_graphics_gi\.mjs['"]/);
  assert.match(renderer, /const safeCoefficients = sanitizePStudioSHCoefficients\([\s\S]*?floats\[target\] = safeCoefficients\[source\]/);
});


test('PGEI scene assets retain validated directional SH visibility for the runtime solver', async () => {
  const { createPStudioGraphicsSceneAsset } = await import('../static/pstudio_graphics_scene_asset.mjs');
  const coefficients = Array.from({ length: 9 }, () => [0, 0, 0]);
  coefficients[0] = [1, 1, 1];
  const scene = createPStudioGraphicsSceneAsset({
    id: 'scene.sh-visibility',
    geometries: [{ id: 'geo', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }],
    materials: [{ id: 'mat', model: 'pbr' }],
    lighting: {
      shProbes: [
        { position: [0, 0, 0], coefficients, albedo: [1, 1, 1] },
        { position: [1, 0, 0], coefficients: Array.from({ length: 9 }, () => [0, 0, 0]), albedo: [1, 1, 1] }
      ],
      shVisibility: [[1, 0], [0.25, 1]]
    },
    entities: [{ id: 'entity', geometryId: 'geo', materialId: 'mat' }]
  });
  assert.deepEqual(scene.lighting.shVisibility, [[1, 0], [0.25, 1]]);
  assert.ok(Object.isFrozen(scene.lighting.shVisibility));
  assert.ok(scene.lighting.shVisibility.every(Object.isFrozen));
  assert.throws(() => createPStudioGraphicsSceneAsset({
    id: 'scene.sh-visibility-invalid',
    lighting: {
      shProbes: [
        { position: [0, 0, 0], coefficients, albedo: [1, 1, 1] },
        { position: [1, 0, 0], coefficients, albedo: [1, 1, 1] }
      ],
      shVisibility: [[1, 2], [0, 1]]
    }
  }), /within \\[0, 1\\]/);
});
