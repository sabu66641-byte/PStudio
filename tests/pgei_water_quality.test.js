'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('PGEI water optics remain physically bounded across grazing and normal views', async () => {
  const {
    evaluatePStudioBeerLambert,
    evaluatePStudioWaterFresnel,
    evaluatePStudioWaterOptics,
    evaluatePStudioWaterWave,
    packPStudioWaterUniforms
  } = await import('../static/pstudio_graphics_water.mjs');

  assert.deepEqual(evaluatePStudioBeerLambert([0.1, 0.2, 0.3], 0), [1, 1, 1]);
  assert.ok(evaluatePStudioWaterFresnel(0, 0.02) > 0.999);
  assert.ok(Math.abs(evaluatePStudioWaterFresnel(1, 0.02) - 0.02) < 1e-12);

  const shallow = evaluatePStudioWaterOptics({
    absorption: [0.08, 0.035, 0.018],
    thickness: 0.2,
    cosViewAngle: 0.9,
    reflectionColor: [0.1, 0.2, 0.3],
    refractionColor: [0.2, 0.3, 0.4],
    scatteringColor: [0.02, 0.16, 0.2]
  });
  const deep = evaluatePStudioWaterOptics({
    absorption: [0.08, 0.035, 0.018],
    thickness: 100,
    cosViewAngle: 0.9,
    reflectionColor: [0.1, 0.2, 0.3],
    refractionColor: [0.2, 0.3, 0.4],
    scatteringColor: [0.02, 0.16, 0.2]
  });
  assert.ok(shallow.transmittance.every(value => value > 0));
  assert.ok(deep.transmittance.every((value, index) => value < shallow.transmittance[index]));
  assert.ok(deep.color.every(value => Number.isFinite(value) && value >= 0 && value <= 16));

  const waveA = evaluatePStudioWaterWave({ worldXZ: [-123.4, 87.6], timeSeconds: 12.5, rainIntensity: 0.8 });
  const waveB = evaluatePStudioWaterWave({ worldXZ: [-123.4, 87.6], timeSeconds: 12.5, rainIntensity: 0.8 });
  assert.equal(waveA, waveB, 'CPU water preview must be deterministic at a fixed simulation time');
  assert.ok(Number.isFinite(waveA));
  assert.ok(Array.from(packPStudioWaterUniforms({ timeSeconds: 2, rainIntensity: 0.5 })).every(Number.isFinite));
});

test('PGEI water render graph declares reflection, depth, refraction and final composite dependencies', async () => {
  const { addPStudioWaterRenderPasses } = await import('../static/pstudio_graphics_water.mjs');
  const resources = [];
  const passes = [];
  const graph = {
    addResource(resource) { resources.push(resource); },
    addPass(pass) { passes.push(pass); }
  };
  const executed = [];
  const result = addPStudioWaterRenderPasses(graph, {
    prefix: 'quality.water',
    width: 640,
    height: 360,
    renderReflection: () => executed.push('reflection'),
    renderDepth: () => executed.push('depth'),
    renderRefraction: () => executed.push('refraction'),
    renderSurface: () => executed.push('surface')
  });

  assert.equal(resources.length, 4);
  assert.deepEqual(passes.map(pass => pass.metadata.stage), [
    'water-reflection', 'water-depth', 'water-refraction', 'water-composite'
  ]);
  assert.deepEqual(passes[3].reads.map(read => read.resource), [
    result.ids.reflection, result.ids.depth, result.ids.refracted
  ]);
  assert.equal(passes[3].writes[0].resource, result.ids.surface);
  for (const pass of passes) pass.execute({});
  assert.deepEqual(executed, ['reflection', 'depth', 'refraction', 'surface']);
  assert.ok(resources.filter(resource => resource.type === 'texture').every(resource =>
    resource.width === 640 && resource.height === 360
  ));
});

test('PGEI water graph rejects missing graph contracts and isolates resource identifiers', async () => {
  const { addPStudioWaterRenderPasses } = await import('../static/pstudio_graphics_water.mjs');
  assert.throws(() => addPStudioWaterRenderPasses(null), /Render Graph is required/);
  const resources = [];
  const passes = [];
  const result = addPStudioWaterRenderPasses({
    addResource(resource) { resources.push(resource); },
    addPass(pass) { passes.push(pass); }
  }, { prefix: 'unsafe prefix/segment' });
  assert.ok(resources.every(resource => !resource.id.includes('/')));
  assert.ok(result.passIds.every(id => !id.includes('/')));
});
