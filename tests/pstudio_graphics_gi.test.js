'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('PStudio spatial SH multi-bounce solver propagates bounded diffuse energy deterministically', async () => {
  const { solvePStudioSHMultiBounce, evaluatePStudioSHIrradiance } = await import('../static/pstudio_graphics_gi.mjs');
  const coefficients = new Array(27).fill(0);
  coefficients[0] = 1;
  coefficients[1] = 0.8;
  coefficients[2] = 0.6;
  const input = {
    probes: [
      { position: [0,0,0], coefficients, albedo: [0.7,0.65,0.6] },
      { position: [1,0,0], coefficients: new Array(27).fill(0), albedo: [0.65,0.6,0.55] },
      { position: [2,0,0], coefficients: new Array(27).fill(0), albedo: [0.6,0.55,0.5] }
    ],
    bounces: 3, bounceEnergy: 0.22, radius: 3
  };
  const first = solvePStudioSHMultiBounce(input);
  const second = solvePStudioSHMultiBounce(input);
  assert.deepEqual(first, second, 'the Jacobi solver must be deterministic');
  assert.equal(first.probes.length, 3);
  assert.equal(first.diagnostics.bounceCount, 3);
  assert.ok(first.probes[1].coefficients[0] > 0, 'an adjacent probe receives bounced diffuse energy');
  assert.ok(first.probes[2].coefficients[0] > 0, 'later iterations propagate light across the probe field');
  assert.ok(first.probes[1].coefficients[0] < first.probes[0].coefficients[0], 'bounce transport remains energy bounded');
  const irradiance = evaluatePStudioSHIrradiance(first.probes[0].coefficients, [0,1,0]);
  assert.ok(irradiance.every(Number.isFinite));
  assert.ok(irradiance.every(value => value >= 0));
});

test('PStudio SH multi-bounce solver rejects invalid probe fields and caps energy', async () => {
  const { solvePStudioSHMultiBounce } = await import('../static/pstudio_graphics_gi.mjs');
  assert.throws(() => solvePStudioSHMultiBounce({ probes: [] }), /1–32 probes/);
  assert.throws(() => solvePStudioSHMultiBounce({ probes: [{ position: [0,0,0], coefficients: [1,2,3] }] }), /nine RGB SH coefficients/);
  const coefficients = new Array(27).fill(0.1);
  const result = solvePStudioSHMultiBounce({
    probes: [{ position: [0,0,0], coefficients }, { position: [1,0,0], coefficients }],
    bounces: 100, bounceEnergy: 10, radius: 10
  });
  assert.equal(result.diagnostics.bounceCount, 4);
  assert.equal(result.diagnostics.bounceEnergy, 0.5);
});


test('SH probe diffusion remains finite when world coordinates and radii approach numeric limits', async () => {
  const { solvePStudioSHMultiBounce, evaluatePStudioSHIrradiance } = await import('../static/pstudio_graphics_gi.mjs');
  const coefficients = new Array(27).fill(0);
  coefficients[0] = 1;
  const result = solvePStudioSHMultiBounce({
    probes: [
      { position: [1e308, 0, 0], coefficients, albedo: [0.8, 0.8, 0.8] },
      { position: [-1e308, 0, 0], coefficients: new Array(27).fill(0), albedo: [0.8, 0.8, 0.8] }
    ],
    bounces: 4,
    bounceEnergy: 0.5,
    radius: 1e308
  });
  assert.ok(result.probes.every(probe => probe.coefficients.every(Number.isFinite)));
  const extremeNormalIrradiance = evaluatePStudioSHIrradiance(
    coefficients, [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE]
  );
  assert.ok(extremeNormalIrradiance.every(Number.isFinite));
  assert.ok(extremeNormalIrradiance.every(value => value >= 0));
});
