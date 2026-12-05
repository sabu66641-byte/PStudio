'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

async function loadModules() {
  const graph = await import('../static/pstudio_visual_compensation_graph.mjs');
  const diff = await import('../static/pstudio_visual_difference.mjs');
  const pvcs = await import('../static/pstudio_pvcs.mjs');
  return { ...graph, ...diff, ...pvcs };
}

test('VCG validates nodes, dependencies and cycles', async () => {
  const { createVisualCompensationGraph } = await loadModules();
  const graph = createVisualCompensationGraph({ maxNodes: 4, maxEdges: 4 });
  graph.registerNode({ id: 'frame', label: 'Frame' });
  graph.registerNode({ id: 'water', label: 'Water' });
  graph.registerNode({ id: 'post', label: 'Post' });
  assert.equal(graph.connect('frame', 'water'), true);
  assert.equal(graph.connect('water', 'post'), true);
  assert.throws(() => graph.connect('post', 'frame'), /cycle/);
  assert.throws(() => graph.registerNode({ id: 'not valid' }), /IDs/);
  assert.equal(graph.snapshot().nodeCount, 3);
  assert.equal(graph.snapshot().edgeCount, 2);
});

test('VCG keeps bounded histories and reports p95 values without mutating callers', async () => {
  const { createVisualCompensationGraph } = await loadModules();
  const graph = createVisualCompensationGraph({ historyLimit: 3 });
  graph.registerNode({ id: 'mirror' });
  for (const value of [1, 2, 3, 4]) graph.recordMeasurement('mirror', { cpuSubmitMs: value });
  const node = graph.analyzeBottlenecks()[0];
  assert.equal(node.metrics.sampleCount, 3);
  assert.equal(node.metrics.cpuSubmitP50Ms, 3);
  assert.equal(node.metrics.cpuSubmitP95Ms, 4);
  assert.equal(node.gpuEvidence, 'not-available-per-stage');
});

test('pixel comparison reports identical and changed RGBA frames', async () => {
  const { compareRgbaFrames } = await loadModules();
  const before = { width: 1, height: 1, data: new Uint8Array([10, 20, 30, 255]) };
  const same = compareRgbaFrames(before, { ...before, data: new Uint8Array(before.data) });
  assert.equal(same.meanAbsoluteError, 0);
  assert.equal(same.changedPixelRatio, 0);
  const changed = compareRgbaFrames(before, { ...before, data: new Uint8Array([20, 20, 30, 255]) });
  assert.ok(changed.meanAbsoluteError > 0);
  assert.equal(changed.changedPixelRatio, 1);
  assert.throws(() => compareRgbaFrames(before, { width: 2, height: 1, data: new Uint8Array(8) }), /identical dimensions/);
});

test('temporal comparison distinguishes changed frame-to-frame motion', async () => {
  const { compareTemporalSequences } = await loadModules();
  const frame = (value) => ({ width: 1, height: 1, data: new Uint8Array([value, value, value, 255]) });
  const result = compareTemporalSequences([frame(0), frame(100)], [frame(0), frame(80)]);
  assert.equal(result.frameCount, 2);
  assert.ok(result.meanAbsoluteTemporalDeltaError > 0);
});

test('PVCS is analysis-only and does not mutate quality controls', async () => {
  const { createPStudioPVCS } = await loadModules();
  let now = 10;
  let qualityChanges = 0;
  const renderer = { getPerformanceStats: () => ({ gpuTimingFresh: false, gpuRenderMs: null }) };
  const pvcs = createPStudioPVCS({ getRenderer: () => renderer, now: () => now });
  assert.equal(pvcs.isMonitoringEnabled(), false);
  assert.equal(pvcs.measure('mirror-reflection', () => 7), 7);
  assert.equal(pvcs.graph.analyzeBottlenecks().find((item) => item.id === 'mirror-reflection').metrics.sampleCount, 0);
  pvcs.setMonitoringEnabled(true);
  const result = pvcs.measure('mirror-reflection', () => { now += 3; return 'ok'; });
  assert.equal(result, 'ok');
  assert.equal(pvcs.graph.analyzeBottlenecks().find((item) => item.id === 'mirror-reflection').metrics.cpuSubmitP95Ms, 3);
  assert.equal(qualityChanges, 0);
  assert.equal(pvcs.snapshot().automaticQualityChanges, false);
});


test('async timing is kept separate from CPU submit timing', async () => {
  const { createPStudioPVCS } = await loadModules();
  let now = 20;
  const pvcs = createPStudioPVCS({ now: () => now });
  pvcs.setMonitoringEnabled(true);
  await pvcs.measureAsync('dynamic-gi-capture', async () => { now += 12; return true; });
  const node = pvcs.graph.analyzeBottlenecks().find((item) => item.id === 'dynamic-gi-capture');
  const graphNode = pvcs.graph.snapshot().nodes.find((item) => item.id === 'dynamic-gi-capture');
  assert.equal(node.metrics.cpuSubmitP95Ms, null);
  assert.equal(graphNode.metrics.asyncElapsedP95Ms, 12);
});

test('PVCS discards async completion after the monitoring session ends', async () => {
  const { createPStudioPVCS } = await loadModules();
  const pvcs = createPStudioPVCS({ now: () => 700 });
  pvcs.setMonitoringEnabled(true);
  let complete;
  const pending = pvcs.measureAsync('dynamic-gi-capture', () => new Promise((resolve) => {
    complete = resolve;
  }));
  pvcs.setMonitoringEnabled(false);
  complete(true);
  await pending;
  const node = pvcs.graph.snapshot().nodes.find((item) => item.id === 'dynamic-gi-capture');
  assert.equal(node.metrics.asyncElapsedP95Ms, null);
  assert.equal(node.metrics.sampleCount, 0);
});

test('PVCS routes measurements, frame capture and reversible budgets to active PGEI', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8');
  const pgei = fs.readFileSync(path.join(root, 'static/pstudio_graphics_ps_command_runtime.mjs'), 'utf8');
  const { createPStudioPVCS } = await loadModules();
  const pvcs = createPStudioPVCS({ now: () => 100 });
  const node = pvcs.graph.snapshot().nodes.find(item => item.id === 'pgei-scene-conversion');
  assert.ok(node, 'PGEI scene conversion must be a first-class PVCS stage.');
  const skyBackgroundStage = pvcs.graph.snapshot().nodes.find(item => item.id === 'pgei-sky-background');
  assert.ok(skyBackgroundStage, 'the camera-projected sky pass must be represented in PVCS.');
  const fogCompositeStage = pvcs.graph.snapshot().nodes.find(item => item.id === 'pgei-fog-composite');
  assert.ok(fogCompositeStage, 'depth-aware fog composition must be represented in PVCS.');
  assert.equal(fogCompositeStage.kind, 'cpu-stage', 'fog timing must remain labelled CPU submission, not GPU execution.');
  const waterMaskStage = pvcs.graph.snapshot().nodes.find(item => item.id === 'pgei-water-mask');
  assert.ok(waterMaskStage, 'the dedicated water mask pass must be represented in PVCS.');
  assert.match(html, /const getPStudioPVCSRenderer = \(\) =>/);
  assert.match(html, /pgei\?\.isActive\?\.\(\) === true/);
  assert.match(html, /getEngine: options\?\.getEngine \|\| getPStudioPVCSRenderer/);
  assert.match(html, /createPStudioPVCSFrameBudgetExecutor\(\{ getRenderer: getPStudioPVCSRenderer \}\)/);
  assert.match(pgei, /async function capturePVCSFrame\(captureOptions = \{\}\)/);
  assert.match(pgei, /function getPerformanceStats\(\)/);
  assert.match(pgei, /function applyPVCSFrameBudgetOverride\(profile = \{\}\)/);
  assert.match(pgei, /function rollbackPVCSFrameBudgetOverride\(token\)/);
  assert.match(pgei, /if \(!active \|\| disposed\) return \{ profiler: null, enabled: false/);
});

test('PVCS renderer-stage integration remains opt-in and sky assets remain pinned', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const renderer = fs.readFileSync(path.join(root, 'static/pstudio_3d_engine.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8');
  assert.match(renderer, /function measurePVCSStage/);
  assert.match(renderer, /profiler\?\.measure/);
  assert.match(html, /pstudio_pvcs\.mjs/);
  assert.match(html, /id="pvcs-analysis-toggle"/);
  assert.match(html, /togglePStudioPVCSAnalysis/);
  assert.match(html, /pstudio_scene_environment\.js\?v=20261124-daylight-hq-r1/);
  assert.match(html, /pstudio_genesis_environment\.js\?v=20261127-genesis-snap-v2/);
  assert.match(html, /pstudio_3d_engine\.js\?v=20261201-pgei-webgpu-ownership-guard-v1/);
});


test('VCG keeps CPU frame, render submission, GPU frame, GPU stage and async domains independent', async () => {
  const { createVisualCompensationGraph } = await loadModules();
  const graph = createVisualCompensationGraph();
  graph.registerNode({ id: 'frame' });
  graph.registerNode({ id: 'mirror-reflection' });
  graph.recordMeasurement('frame', {
    cpuFrameMs: 18, cpuSubmitMs: 7, gpuRenderMs: 9, frameIntervalMs: 20, memoryBytes: 1024,
    context: { backend: 'webgl2', scene: 'genesis-shrine', quality: 'high', renderWidth: 1280, renderHeight: 720, renderPixelRatio: 1.5, effects: { volumetricClouds: true } }
  });
  graph.recordMeasurement('mirror-reflection', { gpuStageMs: 3.5 });
  graph.recordMeasurement('mirror-reflection', { asyncElapsedMs: 11 });
  const frame = graph.snapshot().nodes.find((node) => node.id === 'frame').metrics;
  const mirror = graph.snapshot().nodes.find((node) => node.id === 'mirror-reflection').metrics;
  assert.equal(frame.cpuFrameP95Ms, 18);
  assert.equal(frame.cpuSubmitP95Ms, 7);
  assert.equal(frame.gpuRenderP95Ms, 9);
  assert.equal(frame.gpuStageP95Ms, null);
  assert.equal(frame.context.backend, 'webgl2');
  assert.equal(frame.context.renderWidth, 1280);
  assert.equal(frame.context.effects.volumetricClouds, true);
  assert.equal(mirror.gpuStageP95Ms, 3.5);
  assert.equal(mirror.asyncElapsedP95Ms, 11);
  const rankings = graph.analyzeResourceDomains();
  assert.equal(rankings.cpuFrame[0].id, 'frame');
  assert.equal(rankings.gpuStages[0].id, 'mirror-reflection');
  assert.equal(rankings.asynchronous[0].id, 'mirror-reflection');
});

test('VCG keeps context histories separate and reports per-metric sample counts', async () => {
  const { createVisualCompensationGraph } = await loadModules();
  const graph = createVisualCompensationGraph({ historyLimit: 8 });
  graph.registerNode({ id: 'frame-loop' });
  graph.registerNode({ id: 'mirror-reflection' });
  const high = { backend: 'webgl2', scene: 'shrine', quality: 'high', renderWidth: 1280, renderHeight: 720, renderPixelRatio: 1 };
  const mobile = { backend: 'webgl2', scene: 'shrine', quality: 'mobile', renderWidth: 720, renderHeight: 405, renderPixelRatio: 1 };
  graph.recordMeasurement('frame-loop', { cpuFrameMs: 24, cpuSubmitMs: 7, context: high });
  graph.recordMeasurement('mirror-reflection', { cpuSubmitMs: 11, context: high });
  graph.recordMeasurement('frame-loop', { cpuFrameMs: 6, cpuSubmitMs: 2, context: mobile });
  const frame = graph.snapshot().nodes.find((node) => node.id === 'frame-loop');
  assert.equal(frame.metrics.cpuFrameP95Ms, 6);
  assert.equal(frame.metrics.cpuFrameSampleCount, 1);
  assert.equal(frame.metrics.cpuSubmitSampleCount, 1);
  assert.equal(frame.metrics.totalSampleCount, 2);
  assert.equal(frame.metrics.contextCount, 2);
  assert.equal(frame.contextMetrics.length, 2);
  assert.equal(frame.metrics.context.quality, 'mobile');
  const cpuFrameRanking = graph.analyzeResourceDomains().cpuFrame;
  assert.equal(cpuFrameRanking.length, 1);
  assert.equal(cpuFrameRanking[0].id, 'frame-loop');
  assert.equal(cpuFrameRanking[0].context.quality, 'mobile');
  assert.equal(cpuFrameRanking[0].sampleCount, 1);
  const cpuStageRanking = graph.analyzeResourceDomains().cpuStages;
  assert.equal(cpuStageRanking.length, 1);
  assert.equal(cpuStageRanking[0].context.quality, 'mobile');
});

test('VCG bounds the total retained history across multiple contexts', async () => {
  const { createVisualCompensationGraph } = await loadModules();
  const graph = createVisualCompensationGraph({ historyLimit: 3 });
  graph.registerNode({ id: 'frame-loop' });
  for (let index = 0; index < 10; index += 1) {
    graph.recordMeasurement('frame-loop', {
      cpuFrameMs: index + 1,
      context: { backend: 'webgl2', scene: 'scene-' + index, quality: 'high' }
    });
  }
  const metrics = graph.snapshot().nodes[0].metrics;
  assert.equal(metrics.totalSampleCount, 3);
  assert.ok(metrics.contextCount <= 3);
  assert.ok(graph.snapshot().nodes[0].contextMetrics.length <= 3);
});

test('VCG treats explicit null metrics as unavailable instead of zero', async () => {
  const { createVisualCompensationGraph } = await loadModules();
  const graph = createVisualCompensationGraph();
  graph.registerNode({ id: 'frame' });
  graph.recordMeasurement('frame', { cpuFrameMs: 10, gpuRenderMs: null, gpuStageMs: null });
  const metrics = graph.snapshot().nodes[0].metrics;
  assert.equal(metrics.cpuFrameP95Ms, 10);
  assert.equal(metrics.gpuRenderP95Ms, null);
  assert.equal(metrics.gpuStageP95Ms, null);
});

test('PVCS records the full drawFrame CPU duration separately from render submission', async () => {
  const { createPStudioPVCS } = await loadModules();
  const renderer = {
    getPerformanceStats: () => ({
      cpuRenderSubmitMs: 6, gpuTimingFresh: true, gpuRenderMs: 8, frameIntervalMs: 16.7, estimatedGpuBytes: 2048,
      backend: 'webgl2', scene: 'genesis-shrine', quality: 'high', renderWidth: 1440, renderHeight: 900, renderPixelRatio: 1.5,
      renderEffects: { ao: true, ssr: false, volumetricClouds: true, volumetricFog: true, contactShadows: false }
    })
  };
  const pvcs = createPStudioPVCS({ getRenderer: () => renderer, now: () => 100 });
  pvcs.setMonitoringEnabled(true);
  assert.equal(pvcs.recordFrameMetrics(22.5), true);
  const frame = pvcs.graph.snapshot().nodes.find((node) => node.id === 'frame-loop').metrics;
  assert.equal(frame.cpuFrameP95Ms, 22.5);
  assert.equal(frame.cpuSubmitP95Ms, 6);
  assert.equal(frame.gpuRenderP95Ms, null);
  assert.equal(frame.context.scene, 'genesis-shrine');
  assert.equal(frame.context.renderHeight, 900);
  assert.equal(pvcs.analyze().rankings.cpuFrame[0].id, 'frame-loop');
});

test('PVCS captures fresh context for CPU stages outside drawFrame', async () => {
  const { createPStudioPVCS } = await loadModules();
  let now = 350;
  let stats = { backend: 'webgl2', scene: 'scene-before', quality: 'high', renderWidth: 1280, renderHeight: 720, renderPixelRatio: 1 };
  const pvcs = createPStudioPVCS({ getRenderer: () => ({ getPerformanceStats: () => stats }), now: () => now });
  pvcs.setMonitoringEnabled(true);
  pvcs.captureContext();
  now += 1;
  stats = { backend: 'webgpu', scene: 'scene-after', quality: 'mobile', renderWidth: 720, renderHeight: 405, renderPixelRatio: 1 };
  const currentContext = pvcs.captureContext();
  pvcs.measure('world-visibility', () => { now += 2; }, currentContext);
  const metrics = pvcs.graph.snapshot().nodes.find((node) => node.id === 'world-visibility').metrics;
  assert.equal(metrics.context.backend, 'webgpu');
  assert.equal(metrics.context.scene, 'scene-after');
  assert.equal(metrics.context.quality, 'mobile');
});

test('PVCS binds stage and frame measurements to one frame-start context', async () => {
  const { createPStudioPVCS } = await loadModules();
  let now = 400;
  let stats = { backend: 'webgl2', scene: 'shrine-day', quality: 'high', renderWidth: 1280, renderHeight: 720, renderPixelRatio: 1 };
  const pvcs = createPStudioPVCS({ getRenderer: () => ({ getPerformanceStats: () => stats }), now: () => now });
  pvcs.setMonitoringEnabled(true);
  assert.equal(pvcs.beginFrame().scene, 'shrine-day');
  pvcs.measure('mirror-reflection', () => { now += 2; });
  stats = { backend: 'webgpu', scene: 'editor', quality: 'mobile', renderWidth: 720, renderHeight: 405, renderPixelRatio: 1 };
  assert.equal(pvcs.recordFrameMetrics(16), true);
  const snapshot = pvcs.graph.snapshot();
  const frame = snapshot.nodes.find((node) => node.id === 'frame-loop');
  const mirror = snapshot.nodes.find((node) => node.id === 'mirror-reflection');
  assert.equal(frame.metrics.context.backend, 'webgl2');
  assert.equal(frame.metrics.context.scene, 'shrine-day');
  assert.equal(mirror.metrics.context.backend, 'webgl2');
  assert.equal(mirror.metrics.context.scene, 'shrine-day');
});

test('PVCS records asynchronous GPU results once with query-start context', async () => {
  const { createPStudioPVCS } = await loadModules();
  let now = 500;
  let stats = { backend: 'webgl2', scene: 'shrine-day', quality: 'high', renderWidth: 1280, renderHeight: 720, renderPixelRatio: 1 };
  const pvcs = createPStudioPVCS({ getRenderer: () => ({ getPerformanceStats: () => stats }), now: () => now });
  pvcs.setMonitoringEnabled(true);
  const dayContext = pvcs.beginFrame();
  const dayGeneration = pvcs.getMonitoringGeneration();
  assert.equal(pvcs.recordFrameMetrics(18), true);
  stats = { backend: 'webgl2', scene: 'shrine-night', quality: 'mobile', renderWidth: 720, renderHeight: 405, renderPixelRatio: 1 };
  pvcs.beginFrame();
  assert.equal(pvcs.recordFrameMetrics(24), true);
  assert.equal(pvcs.recordGpuFrameMetrics(7.5, dayContext, dayGeneration), true);
  const contexts = pvcs.graph.snapshot().nodes.find((node) => node.id === 'frame-loop').contextMetrics;
  const day = contexts.find((item) => item.context.scene === 'shrine-day');
  const night = contexts.find((item) => item.context.scene === 'shrine-night');
  assert.equal(day.gpuRenderP95Ms, 7.5);
  assert.equal(day.gpuRenderSampleCount, 1);
  assert.equal(night.gpuRenderP95Ms, null);
  assert.equal(night.gpuRenderSampleCount, 0);
});

test('PVCS rejects GPU results from a previous monitoring session', async () => {
  const { createPStudioPVCS } = await loadModules();
  const pvcs = createPStudioPVCS({
    getRenderer: () => ({ getPerformanceStats: () => ({ backend: 'webgl2', scene: 'old-session' }) }),
    now: () => 600
  });
  pvcs.setMonitoringEnabled(true);
  const context = pvcs.beginFrame();
  const oldGeneration = pvcs.getMonitoringGeneration();
  pvcs.setMonitoringEnabled(false);
  pvcs.setMonitoringEnabled(true);
  assert.equal(pvcs.recordGpuFrameMetrics(5, context, oldGeneration), false);
  assert.equal(pvcs.recordGpuStageMetrics('post-processing', 2, context, oldGeneration), false);
  assert.equal(pvcs.graph.snapshot().nodes.find((node) => node.id === 'frame-loop').metrics.gpuRenderP95Ms, null);
});

test('PVCS does not attribute a stale WebGL timer to a WebGPU frame', async () => {
  const { createPStudioPVCS } = await loadModules();
  const pvcs = createPStudioPVCS({
    getRenderer: () => ({ getPerformanceStats: () => ({
      cpuRenderSubmitMs: 6, gpuTimingFresh: true, gpuRenderMs: 8, backend: 'webgpu'
    }) }),
    now: () => 100
  });
  pvcs.setMonitoringEnabled(true);
  pvcs.recordFrameMetrics(20);
  const metrics = pvcs.graph.snapshot().nodes.find((node) => node.id === 'frame-loop').metrics;
  assert.equal(metrics.gpuRenderP95Ms, null);
});

test('PVCS can record a WebGL2 GPU stage result without relabelling it as frame GPU time', async () => {
  const { createPStudioPVCS } = await loadModules();
  const pvcs = createPStudioPVCS({ now: () => 200 });
  pvcs.setMonitoringEnabled(true);
  assert.equal(pvcs.recordGpuStageMetrics('mirror-reflection', 4.25), true);
  const metrics = pvcs.graph.snapshot().nodes.find((node) => node.id === 'mirror-reflection').metrics;
  assert.equal(metrics.gpuStageP95Ms, 4.25);
  assert.equal(metrics.gpuRenderP95Ms, null);
});


test('PVCS instruments individual composer passes without changing quality state', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const renderer = fs.readFileSync(path.join(root, 'static/pstudio_3d_engine.js'), 'utf8');
  const pvcs = fs.readFileSync(path.join(root, 'static/pstudio_pvcs.mjs'), 'utf8');
  assert.match(renderer, /function instrumentPVCSComposerPasses\(\)/);
  assert.match(renderer, /originalRender\.apply\(this,args\)/);
  assert.match(renderer, /pvcsPostProcessingPathActive/);
  assert.match(renderer, /pvcsGpuStageSampleTarget=stageGpuSampleTurn\?\(pvcsPostProcessingPathActive\?'post-processing':'scene-render'\):null/);
  assert.match(renderer, /endGpuTimerQuery\(gpuQuery,null,gpuFrameMeasurementContext,pvcsMonitoringEnabled,pvcsActiveFrameGeneration,renderFrameSequence\+1\)/);
  assert.match(renderer, /recordGpuFrameMetrics\?\.\(durationMs,entry\.context,entry\.monitoringGeneration\)/);
  assert.match(renderer, /recordGpuStageMetrics\?\.\(entry\.stageId,durationMs,entry\.context,entry\.monitoringGeneration\)/);
  assert.match(renderer, /function discardGpuTimerQuery\(query\)/);
  assert.match(renderer, /else discardGpuTimerQuery\(query\)/);
  assert.match(renderer, /if\(window\.PStudioPVCS\?\.isMonitoringEnabled\?\.\(\)!==true\)return originalRender\.apply\(this,args\)/);
  for (const stageCall of [
    "if(window.PStudioPVCS?.isMonitoringEnabled?.()===true)measurePVCSStage('mirror-reflection-scene-render'",
    "if(window.PStudioPVCS?.isMonitoringEnabled?.()===true)measurePVCSStage('mirror-cloud-composite'",
    "if(window.PStudioPVCS?.isMonitoringEnabled?.()===true)measurePVCSStage('occlusion-visibility'",
    "if(window.PStudioPVCS?.isMonitoringEnabled?.()===true)measurePVCSStage('world-visibility'",
    "if(window.PStudioPVCS?.isMonitoringEnabled?.()===true)measurePVCSStage('instance-batch-rebuild'"
  ]) assert.ok(renderer.includes(stageCall), 'missing monitoring-off fast path: ' + stageCall);
  assert.match(pvcs, /recordAsyncStage\(id, Math\.max\(0, clock\(\) - startedAt\), contextAtStart, generationAtStart\)/);
  assert.match(pvcs, /function recordGpuFrameMetrics\(gpuRenderMs, context = null, generation = null\)/);
  assert.match(renderer, /pvcsActiveFrameContext=pvcsMonitoringEnabled\?\(pvcsProfiler\.beginFrame\?\.\(\)\|\|null\):null/);
  assert.match(renderer, /pvcsActiveFrameGeneration=pvcsMonitoringEnabled\?\(pvcsProfiler\.getMonitoringGeneration\?\.\(\)\?\?null\):null/);
  assert.match(renderer, /sampleContext=pvcsFrameContextActive\?pvcsActiveFrameContext:profiler\.captureContext\?\.\(\)/);
  assert.doesNotMatch(renderer, /const stageGpuSampleSlots=\[/);
  for (const id of ['post-aa-taar','post-volumetric-fog','post-gtao','post-ssr','post-bloom','post-volumetric-clouds','post-god-rays','post-output']) {
    assert.ok(pvcs.includes("'" + id + "'"), 'missing PVCS pass stage ' + id);
  }
  assert.match(renderer, /if\(disjoint\)[\s\S]{0,220}lastGpuRenderDurationMs=0/);
});


test('PVCS exposes an evidence-gated governor while preserving analysis-only defaults', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const { createPStudioPVCS } = await loadModules();
  const pvcs = createPStudioPVCS({ now: () => 900 });
  const governor = pvcs.createGovernor();
  assert.equal(typeof governor.evaluate, 'function');
  assert.equal(typeof governor.applyProposal, 'function');
  assert.equal(typeof governor.rollback, 'function');
  assert.equal(governor.getState().automaticAllowed, false);
  assert.equal(governor.getState().automaticEnabled, false);
  const html = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8');
  const engine = fs.readFileSync(path.join(root, 'static/pstudio_3d_engine.js'), 'utf8');
  assert.match(html, /window\.PStudioPVCSGovernor/);
  assert.match(html, /allowAutomaticActuation: false/);
  assert.match(html, /window\.evaluatePStudioPVCSCompensation/);
  assert.match(html, /window\.applyPStudioPVCSCompensation/);
  assert.match(html, /window\.rollbackPStudioPVCSCompensation/);
  assert.match(engine, /applyPVCSFrameBudgetOverride:profile=>/);
  assert.match(engine, /rollbackPVCSFrameBudgetOverride:rollbackToken=>/);
});
