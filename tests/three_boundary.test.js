'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const staticRoot = path.join(root, 'static');

test('PStudio-owned Graphics Core and Render Graph remain free of direct Three.js imports', () => {
  const protectedFiles = [
    'pstudio_graphics_contract.mjs',
    'pstudio_graphics_scene_core.mjs',
    'pstudio_graphics_asset_core.mjs',
    'pstudio_pvcs_calibration.mjs',
    'pstudio_graphics_renderer_core.mjs',
    'pstudio_graphics_resource_core.mjs',
    'pstudio_graphics_shader_core.mjs',
    'pstudio_graphics_compute_core.mjs',
    'pstudio_graphics_lighting_core.mjs',
    'pstudio_graphics_clustered_lighting_core.mjs',
    'pstudio_graphics_core.mjs',
    'pstudio_graphics_webgpu_backend.mjs',
    'pstudio_graphics_world_core.mjs',
    'pstudio_graphics_advanced_core.mjs',
    'pstudio_render_graph.mjs',
    'pstudio_pvcs.mjs',
    'pstudio_pvcs_governor.mjs',
    'pstudio_visual_compensation_graph.mjs',
    'pstudio_visual_difference.mjs',
    'pstudio_graphics_scene_asset.mjs',
    'pstudio_graphics_webgpu_scene_renderer.mjs',
    'pstudio_pvcs_browser_runner.mjs',
    'pstudio_graphics_animation_core.mjs',
    'pstudio_graphics_bvh.mjs',
    'pstudio_graphics_gltf_loader.mjs',
    'pstudio_graphics_rendering_suite.mjs',
    'pstudio_graphics_editor_bridge.mjs',
    'pstudio_graphics_production_runtime.mjs',
    'pstudio_graphics_production_session.mjs',
    'pstudio_graphics_camera.mjs',
    'pstudio_graphics_ps_command_runtime.mjs'
  ];
  const patterns = [
    /from\s*['"]three(?:\/[^'"]*)?['"]/,
    /import\s*\(\s*['"]three(?:\/[^'"]*)?['"]\s*\)/,
    /(?:window|globalThis)\s*\.\s*THREE\b/,
    /\bTHREE\s*\.\s*[A-Za-z_$]/
  ];
  for (const filename of protectedFiles) {
    const source = fs.readFileSync(path.join(staticRoot, filename), 'utf8');
    for (const pattern of patterns) assert.doesNotMatch(source, pattern, filename + ' must not import Three.js');
  }
});

test('Three.js WebGPU runtime import is isolated behind the optional legacy runtime loader', async () => {
  const loaderSource = fs.readFileSync(path.join(staticRoot, 'pstudio_three_legacy_runtime.mjs'), 'utf8');
  const backendSource = fs.readFileSync(path.join(staticRoot, 'pstudio_rendering_backend.mjs'), 'utf8');
  assert.match(loaderSource, /await import\(PSTUDIO_LEGACY_THREE_WEBGPU_SPECIFIER\)/);
  assert.match(loaderSource, /PSTUDIO_LEGACY_THREE_REVISION = "187"/);
  assert.doesNotMatch(backendSource, /from\s*['"]three\//);
  assert.match(backendSource, /loadPStudioLegacyThreeWebGPU/);
  const { loadPStudioLegacyThreeWebGPU } = await import('../static/pstudio_three_legacy_runtime.mjs');
  const fake = { REVISION: '187', WebGPURenderer: function FakeRenderer() {} };
  assert.equal(await loadPStudioLegacyThreeWebGPU({ threeRuntime: fake }), fake);
  await assert.rejects(loadPStudioLegacyThreeWebGPU({ threeRuntime: { ...fake, REVISION: '186' } }), /requires r187/);
});

test('importing PStudio-owned Graphics Core modules does not require a Three.js global', async () => {
  const previous = globalThis.THREE;
  try {
    delete globalThis.THREE;
    const modules = await Promise.all([
      import('../static/pstudio_graphics_contract.mjs'),
      import('../static/pstudio_graphics_scene_core.mjs'),
      import('../static/pstudio_graphics_asset_core.mjs'),
      import('../static/pstudio_pvcs_calibration.mjs'),
      import('../static/pstudio_graphics_renderer_core.mjs'),
      import('../static/pstudio_graphics_resource_core.mjs'),
      import('../static/pstudio_graphics_shader_core.mjs'),
      import('../static/pstudio_graphics_compute_core.mjs'),
      import('../static/pstudio_graphics_lighting_core.mjs'),
      import('../static/pstudio_graphics_clustered_lighting_core.mjs'),
      import('../static/pstudio_graphics_core.mjs'),
      import('../static/pstudio_graphics_webgpu_backend.mjs'),
      import('../static/pstudio_graphics_world_core.mjs'),
      import('../static/pstudio_graphics_advanced_core.mjs'),
      import('../static/pstudio_render_graph.mjs'),
      import('../static/pstudio_graphics_scene_asset.mjs'),
      import('../static/pstudio_graphics_texture_mips.mjs'),
      import('../static/pstudio_graphics_animation_core.mjs'),
      import('../static/pstudio_graphics_bvh.mjs'),
      import('../static/pstudio_graphics_gi.mjs'),
      import('../static/pstudio_graphics_gltf_codecs.mjs'),
      import('../static/pstudio_graphics_gltf_loader.mjs'),
      import('../static/pstudio_graphics_webgpu_scene_renderer.mjs'),
      import('../static/pstudio_graphics_webgpu_render_graph_executor.mjs'),
      import('../static/pstudio_graphics_rendering_suite.mjs'),
      import('../static/pstudio_graphics_editor_bridge.mjs'),
      import('../static/pstudio_renderer_parity.mjs'),
      import('../static/pstudio_pvcs.mjs'),
      import('../static/pstudio_pvcs_browser_runner.mjs'),
      import('../static/pstudio_graphics_production_runtime.mjs'),
      import('../static/pstudio_graphics_production_session.mjs'),
      import('../static/pstudio_graphics_camera.mjs'),
      import('../static/pstudio_graphics_ps_command_runtime.mjs')
    ]);
    assert.equal(modules.length, 33);
    assert.equal(globalThis.THREE, undefined);
  } finally {
    if (previous !== undefined) globalThis.THREE = previous;
  }
});


test('legacy Three.js WebGPU adapter imports its runtime only when explicitly initialized', async () => {
  const { createPStudioWebGPUBackend, isPStudioWebGPUAvailable } = await import('../static/pstudio_rendering_backend.mjs');
  let initialized = 0;
  let disposed = 0;
  class FakeWebGPURenderer {
    constructor(options) {
      this.options = options;
      this.backend = { isWebGPUBackend: true };
    }
    async init() { initialized++; }
    setAnimationLoop() {}
    dispose() { disposed++; }
  }
  const runtime = { REVISION: '187', WebGPURenderer: FakeWebGPURenderer };
  const navigatorRef = { gpu: {} };
  assert.equal(isPStudioWebGPUAvailable(navigatorRef, runtime), true);
  const backend = await createPStudioWebGPUBackend({
    canvas: { getContext() { return null; } },
    navigatorRef,
    threeRuntime: runtime
  });
  assert.equal(initialized, 1);
  assert.equal(backend.kind, 'webgpu');
  assert.equal(backend.dispose(), true);
  assert.equal(backend.dispose(), false);
  assert.equal(disposed, 1);
});


test('PStudio Graphics Core exports the independent PGEI production entry points', async () => {
  const core = await import('../static/pstudio_graphics_core.mjs');
  assert.equal(typeof core.createPStudioGraphicsProductionRuntime, 'function');
  assert.equal(typeof core.createPStudioGraphicsProductionSession, 'function');
  assert.equal(typeof core.createPStudioGraphicsCamera, 'function');
});


test('template defers legacy Three.js imports behind a syntactically valid explicit loader', () => {
  const template = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8');
  const match = template.match(/<script(?: type="module")?>\s*(window\.PStudioLoadLegacyThree[\s\S]*?)<\/script>/);
  assert.ok(match, 'lazy Three.js loader module must exist');
  assert.match(match[1], /window\.PStudioLegacyThreeLoadPromise/);
  assert.equal((match[1].match(/const THREE = await import\('three'\)/g) || []).length, 1);
  assert.doesNotMatch(match[1].split('window.PStudioLegacyThreeLoadPromise = (async () => {')[0], /import\('three'\)/);
  assert.doesNotThrow(() => new Function('window', 'return (async () => {' + match[1] + '\n})();'));
});

test('PGEI PS runtime keeps the protected GENESIS environment on the rollback renderer', () => {
  const adapter = fs.readFileSync(path.join(staticRoot, 'pstudio_graphics_ps_command_runtime.mjs'), 'utf8');
  assert.match(adapter, /PSTUDIO_PGEI_ENVIRONMENT_PARITY_REQUIRED/);
  assert.match(adapter, /fallbackLocked/);
  assert.match(adapter, /legacyCanvas\.style\.display = 'block'/);
});


test('PStudio editor 3D preview starts through PGEI before the lazy legacy renderer', () => {
  const engine = fs.readFileSync(path.join(staticRoot, 'pstudio_engine.js'), 'utf8');
  const start = engine.indexOf('function setViewMode(mode)');
  const end = engine.indexOf('function renderHud(commands)', start);
  assert.ok(start >= 0 && end > start, 'editor 3D view-mode controller must exist');
  const preview = engine.slice(start, end);
  assert.match(preview, /window\.PStudioPGEI\?\.render/);
  assert.match(preview, /ensurePStudioPGEI\(\)/);
  assert.doesNotMatch(preview, /if\s*\(\s*!window\.PStudio3D\s*\)/);
});
