'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioGraphicsSceneAsset } = require('../static/pstudio_graphics_scene_asset.mjs');

function createScene(lighting) {
  return createPStudioGraphicsSceneAsset({
    id: 'scene.light-input-bounds',
    geometries: [],
    materials: [],
    entities: [],
    lighting
  });
}

test('PGEI rejects non-finite and out-of-envelope direct-light energy before GPU packing', () => {
  assert.throws(() => createScene({
    lights: [{ type: 'point', intensity: Number.MAX_VALUE }]
  }), /Scene light intensity must be finite, non-negative and at most/);

  assert.throws(() => createScene({
    lights: [{ type: 'point', range: Number.MAX_VALUE }]
  }), /Scene light range must be finite, non-negative and at most/);

  assert.throws(() => createScene({
    sunIntensity: Number.MAX_VALUE
  }), /Scene sun intensity must be finite, non-negative and at most/);

  assert.throws(() => createScene({
    ambientIntensity: Number.POSITIVE_INFINITY
  }), /Scene ambient intensity must be finite, non-negative and at most/);
});

test('PGEI rejects invalid HDR radiance vectors while retaining ordinary HDR values', () => {
  assert.throws(() => createScene({
    lights: [{ type: 'point', color: [Number.MAX_VALUE, 1, 1] }]
  }), /Scene light color components must be within/);

  assert.throws(() => createScene({
    sunColor: [10001, 1, 1]
  }), /Scene sun color components must be within/);

  assert.throws(() => createScene({
    ambientSkyColor: [0.1, -0.01, 0.1]
  }), /Scene ambient sky color components must be within/);

  const scene = createScene({
    lights: [{ type: 'point', color: [5000, 100, 1], intensity: 100000, range: 100000 }],
    sunColor: [10, 2, 1],
    sunIntensity: 100000,
    ambientSkyColor: [1.5, 1.2, 0.9]
  });
  assert.deepEqual(scene.lighting.lights[0].color, [5000, 100, 1]);
  assert.equal(scene.lighting.lights[0].intensity, 100000);
  assert.equal(scene.lighting.sunIntensity, 100000);
});


test('PGEI rejects frame uniform values that overflow Float32 before queue upload', async () => {
  const { validatePStudioFrameUniforms } = await import('../static/pstudio_graphics_webgpu_scene_renderer.mjs');
  assert.equal(validatePStudioFrameUniforms(new Float32Array([0, 1, 10000, 0.5])), true);
  const overflowing = new Float32Array([1, Number.MAX_VALUE, 0, 1]);
  assert.equal(Number.isFinite(overflowing[1]), false);
  assert.throws(
    () => validatePStudioFrameUniforms(overflowing),
    /not representable as a finite Float32 value/
  );
  assert.throws(
    () => validatePStudioFrameUniforms([1, 2, 3]),
    /must be a Float32Array/
  );
});


test('PGEI rejects Float32 geometry and other typed payloads before GPU buffer allocation', async () => {
  const { validatePStudioFloat32Payload } = await import('../static/pstudio_graphics_webgpu_scene_renderer.mjs');
  const valid = new Float32Array([0, 1, -1, 10000]);
  assert.equal(validatePStudioFloat32Payload(valid, 'geometry vertices'), true);

  const overflowingVertex = new Float32Array([0, Number.MAX_VALUE, 1]);
  assert.equal(Number.isFinite(overflowingVertex[1]), false);
  assert.throws(
    () => validatePStudioFloat32Payload(overflowingVertex, 'geometry vertices'),
    /geometry vertices component 1 is not representable as a finite Float32 value/
  );
});


test('PGEI validates spatial probe fields before the dedicated GPU upload', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'static', 'pstudio_graphics_webgpu_scene_renderer.mjs'), 'utf8');
  const validation = renderer.indexOf("validatePStudioFloat32Payload(floats, 'PGEI spatial SH probe field')");
  const upload = renderer.indexOf('device.queue.writeBuffer(state.shProbeBuffer, 0, state.shProbeStagingBuffer)');
  assert.ok(validation >= 0, 'spatial SH field must be validated');
  assert.ok(upload > validation, 'validation must run before the GPU upload');
});
