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

test('PStudio SH transport respects directional probe visibility and preserves open paths', async () => {
  const { solvePStudioSHMultiBounce } = await import('../static/pstudio_graphics_gi.mjs');
  const source = new Array(27).fill(0);
  source[0] = 1;
  const probes = [
    { position: [0, 0, 0], coefficients: source, albedo: [0.8, 0.8, 0.8] },
    { position: [1, 0, 0], coefficients: new Array(27).fill(0), albedo: [0.8, 0.8, 0.8] },
    { position: [2, 0, 0], coefficients: new Array(27).fill(0), albedo: [0.8, 0.8, 0.8] }
  ];
  const open = solvePStudioSHMultiBounce({
    probes, bounces: 1, bounceEnergy: 0.4, radius: 4
  });
  const blocked = solvePStudioSHMultiBounce({
    probes, bounces: 1, bounceEnergy: 0.4, radius: 4,
    visibility: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ]
  });
  assert.ok(open.probes[1].coefficients[0] > 0);
  assert.equal(blocked.probes[1].coefficients[0], 0);
  assert.equal(blocked.probes[2].coefficients[0], 0);
  assert.equal(blocked.diagnostics.visibilityAware, true);
  assert.equal(blocked.diagnostics.meanVisibility, 1 / 3);
  assert.equal(blocked.diagnostics.method, 'visibility-weighted-spatial-sh-diffusion');
});

test('PStudio SH visibility accepts partial transmission and rejects malformed matrices', async () => {
  const { solvePStudioSHMultiBounce } = await import('../static/pstudio_graphics_gi.mjs');
  const coefficients = new Array(27).fill(0);
  coefficients[0] = 1;
  const probes = [
    { position: [0, 0, 0], coefficients, albedo: [0.8, 0.8, 0.8] },
    { position: [1, 0, 0], coefficients: new Array(27).fill(0), albedo: [0.8, 0.8, 0.8] }
  ];
  const clear = solvePStudioSHMultiBounce({ probes, bounces: 1, bounceEnergy: 0.4, radius: 4 });
  const filtered = solvePStudioSHMultiBounce({
    probes, bounces: 1, bounceEnergy: 0.4, radius: 4,
    visibility: [[1, 0.25], [0.5, 1]]
  });
  assert.ok(filtered.probes[1].coefficients[0] > 0);
  assert.ok(filtered.probes[1].coefficients[0] < clear.probes[1].coefficients[0]);
  assert.throws(() => solvePStudioSHMultiBounce({ probes, visibility: [[1, 2], [1, 1]] }), /within \[0, 1\]/);
  assert.throws(() => solvePStudioSHMultiBounce({ probes, visibility: [[1, 0]] }), /square probeCount/);
});

test('PStudio SH transport preserves more first-order direction while damping second-order detail', async () => {
  const { solvePStudioSHMultiBounce } = await import('../static/pstudio_graphics_gi.mjs');
  const coefficients = new Array(27).fill(0);
  coefficients[0] = 1;
  coefficients[3] = 1;
  coefficients[12] = 1;
  const result = solvePStudioSHMultiBounce({
    probes: [
      { position: [0,0,0], coefficients, albedo: [1,1,1] },
      { position: [1,0,0], coefficients: new Array(27).fill(0), albedo: [1,1,1] }
    ],
    bounces: 1, bounceEnergy: 0.4, radius: 2
  });
  const bounced = result.probes[1].coefficients;
  assert.ok(bounced[3] > bounced[12], 'first-order directional transfer should retain more detail than second-order transfer');
});

test('PStudio SH transport applies directional visibility without renormalizing blocked paths', async () => {
  const { solvePStudioSHMultiBounce } = await import('../static/pstudio_graphics_gi.mjs');
  const coefficients = new Array(27).fill(0);
  coefficients[0] = 1;
  const probes = [
    { position: [0,0,0], coefficients, albedo: [1,1,1] },
    { position: [1,0,0], coefficients: new Array(27).fill(0), albedo: [1,1,1] }
  ];
  const open = solvePStudioSHMultiBounce({ probes, bounces: 1, bounceEnergy: 0.4, radius: 2, visibility: [[1,0],[1,1]] });
  const blocked = solvePStudioSHMultiBounce({ probes, bounces: 1, bounceEnergy: 0.4, radius: 2, visibility: [[1,0],[0,1]] });
  assert.ok(open.probes[1].coefficients[0] > blocked.probes[1].coefficients[0]);
  assert.equal(blocked.probes[1].coefficients[0], 0);
  assert.equal(open.diagnostics.visibilityAware, true);
});


test('PStudio SH diffuse bounce uses analytic Lambertian convolution factors', async () => {
  const { solvePStudioSHMultiBounce } = await import('../static/pstudio_graphics_gi.mjs');
  const coefficients = new Array(27).fill(0);
  coefficients[0] = 1;
  coefficients[3] = 1;
  coefficients[12] = 1;
  const result = solvePStudioSHMultiBounce({
    probes: [
      { position: [0, 0, 0], coefficients, albedo: [1, 1, 1] },
      { position: [1, 0, 0], coefficients: new Array(27).fill(0), albedo: [1, 1, 1] }
    ],
    bounces: 1,
    bounceEnergy: 0.5,
    radius: 2
  });
  const bounced = result.probes[1].coefficients;
  assert.ok(Math.abs(bounced[0] - 0.5) < 1e-9, 'l=0 keeps the DC response');
  assert.ok(Math.abs(bounced[3] - (0.5 * 2 / 3)) < 1e-9, 'l=1 uses the analytic 2/3 Lambertian band');
  assert.ok(Math.abs(bounced[12] - (0.5 * 1 / 4)) < 1e-9, 'l=2 uses the analytic 1/4 Lambertian band');
});
