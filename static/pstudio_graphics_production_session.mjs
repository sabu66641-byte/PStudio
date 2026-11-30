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

  let camera = options.camera || null;
  let view = options.view || (camera && typeof camera.getView === 'function' ? camera.getView() : null);
  if (!view) throw new TypeError('PGEI production session requires a view or an independent camera.');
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
    camera = null;
    view = nextView;
    return runtime.setView(view);
  }

  function setCamera(nextCamera) {
    assertLive();
    if (!nextCamera || typeof nextCamera.getView !== 'function') {
      throw new TypeError('PGEI camera must implement getView(viewport).');
    }
    camera = nextCamera;
    view = typeof camera.setViewport === 'function' ? camera.setViewport(view.viewport) : camera.getView(view.viewport);
    return runtime.setView(view);
  }

  function resize(width, height, pixelRatio = view.viewport?.pixelRatio || 1) {
    assertLive();
    const nextViewport = { ...(view.viewport || {}), width, height, pixelRatio };
    if (camera) {
      view = typeof camera.setViewport === 'function' ? camera.setViewport(nextViewport) : camera.getView(nextViewport);
    } else view = { ...view, viewport: nextViewport };
    runtime.setView(view);
    return true;
  }

  function render(frame = {}) {
    assertLive();
    if (frame.camera) setCamera(frame.camera);
    if (frame.view) setView(frame.view);
    else if (camera) {
      view = camera.getView(view.viewport);
      runtime.setView(view);
    }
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
      sceneId,
      cameraId: camera?.getState?.().id || null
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
    setCamera,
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
