import { createPStudioGraphicsEditorBridge } from './pstudio_graphics_editor_bridge.mjs';
import { createPStudioGraphicsProductionRuntime } from './pstudio_graphics_production_runtime.mjs';

/**
 * Joins the PStudio-owned Scene Core / Asset Core editor pipeline to the
 * independent PGEI WebGPU production runtime. No Three.js objects, loaders,
 * renderer, or global namespace are accepted by this session.
 */
export function createPStudioGraphicsProductionSession(options = {}) {
  const { canvas, sceneCore, assetCore } = options;
  const sceneId = String(options.sceneId || '').trim();
  if (!canvas) throw new TypeError('PGEI production session requires a dedicated canvas.');
  if (!sceneCore || typeof sceneCore.snapshot !== 'function' || typeof sceneCore.createEntity !== 'function') {
    throw new TypeError('PGEI production session requires PStudio Graphics Scene Core.');
  }
  if (!assetCore || typeof assetCore.describe !== 'function' || typeof assetCore.retain !== 'function') {
    throw new TypeError('PGEI production session requires PStudio Graphics Asset Core.');
  }
  if (!sceneId) throw new TypeError('PGEI production session requires a sceneId.');
  if (!options.view) throw new TypeError('PGEI production session requires an explicit camera view.');

  let view = options.view;
  let disposed = false;
  const runtime = createPStudioGraphicsProductionRuntime({
    ...options,
    canvas,
    view,
    scene: null
  });
  let editor;
  try {
    editor = createPStudioGraphicsEditorBridge({
      sceneCore,
      assetCore,
      sceneId,
      renderer: runtime,
      clearColor: options.clearColor,
      lighting: options.lighting,
      lights: options.lights,
      bvhOptions: options.bvhOptions,
      onPick: options.onPick,
      onSelectionChange: options.onSelectionChange,
      onModeChange: options.onModeChange,
      ownsRenderer: false
    });
  } catch (error) {
    runtime.dispose();
    throw error;
  }

  function assertLive() {
    if (disposed) throw new Error('PGEI production session has been disposed.');
  }

  async function initialize() {
    assertLive();
    await runtime.initialize();
    return getState();
  }

  function setView(nextView) {
    assertLive();
    view = nextView;
    return runtime.setView(view);
  }

  function resize(width, height, pixelRatio = view.viewport?.pixelRatio || 1) {
    assertLive();
    const next = {
      ...view,
      viewport: { ...(view.viewport || {}), width, height, pixelRatio }
    };
    setView(next);
    return true;
  }

  function render(frame = {}) {
    assertLive();
    if (frame.view) setView(frame.view);
    return editor.render({
      ...frame,
      view,
      timeSeconds: Number(frame.timeSeconds) || 0,
      deltaSeconds: Math.max(0, Number(frame.deltaSeconds) || 0)
    });
  }

  function getState() {
    return Object.freeze({
      disposed,
      runtime: runtime.getState(),
      editor: editor.getState(),
      sceneId
    });
  }

  function dispose() {
    if (disposed) return false;
    disposed = true;
    editor.dispose();
    runtime.dispose();
    return true;
  }

  return Object.freeze({
    kind: 'pstudio-pgei-production-session',
    initialize,
    render,
    resize,
    setView,
    select: editor.select,
    raycast: editor.raycast,
    selectFromRay: editor.selectFromRay,
    inspect: editor.inspect,
    createEntity: editor.createEntity,
    updateEntity: editor.updateEntity,
    reparentEntity: editor.reparentEntity,
    removeEntity: editor.removeEntity,
    setMode: editor.setMode,
    serialize: editor.serialize,
    getCollisionStats: editor.getCollisionStats,
    getCapabilities: runtime.getCapabilities,
    getMetrics: runtime.getMetrics,
    getState,
    requestRollback: runtime.requestRollback,
    dispose
  });
}
