import { createPStudioGraphicsEditorBridge } from './pstudio_graphics_editor_bridge.mjs';
import { createPStudioGraphicsProductionRuntime } from './pstudio_graphics_production_runtime.mjs';
import { createPStudioGraphicsSceneAssetAdapter } from './pstudio_graphics_scene_asset_adapter.mjs';

/**
 * Joins the PStudio-owned Scene Core / Asset Core editor pipeline to the
 * independent PGEI WebGPU production runtime. No Three.js objects, loaders,
 * renderer, or global namespace are accepted by this session.
 */
export function createPStudioGraphicsProductionSession(options = {}) {
  const { canvas } = options;
  const graphicsCore = options.graphicsCore || options.core || null;
  const sceneCore = options.sceneCore || graphicsCore?.scene || null;
  const assetCore = options.assetCore || graphicsCore?.assets || null;
  const geometryCore = options.geometryCore || graphicsCore?.geometry || null;
  const materialCore = options.materialCore || graphicsCore?.materials || null;
  const sceneId = String(options.sceneId || '').trim();
  if (!canvas) throw new TypeError('PGEI production session requires a dedicated canvas.');
  if (!sceneCore || typeof sceneCore.snapshot !== 'function' || typeof sceneCore.createEntity !== 'function') {
    throw new TypeError('PGEI production session requires PStudio Graphics Scene Core.');
  }
  if (!assetCore || typeof assetCore.describe !== 'function' || typeof assetCore.retain !== 'function') {
    throw new TypeError('PGEI production session requires PStudio Graphics Asset Core.');
  }
  if (!sceneId) throw new TypeError('PGEI production session requires a sceneId.');
  if (graphicsCore && (
    sceneCore !== graphicsCore.scene ||
    assetCore !== graphicsCore.assets ||
    geometryCore !== graphicsCore.geometry ||
    materialCore !== graphicsCore.materials
  )) {
    throw new TypeError('PGEI production session cores must all come from the same Graphics Core composition.');
  }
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
  let sceneAssetAdapter = options.sceneAssetAdapter || null;
  try {
    if (!sceneAssetAdapter && graphicsCore && geometryCore && materialCore) {
      sceneAssetAdapter = createPStudioGraphicsSceneAssetAdapter({
        core: graphicsCore,
        sceneId,
        assetId: options.assetId,
        clearColor: options.clearColor,
        lighting: options.lighting,
        skins: options.skins,
        animations: options.animations,
        resolveSceneMetadata: options.resolveSceneMetadata,
        resolveTextureAsset: options.resolveTextureAsset
      });
    }
    editor = createPStudioGraphicsEditorBridge({
      sceneCore,
      assetCore,
      geometryCore,
      materialCore,
      sceneAssetAdapter,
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
    try { sceneAssetAdapter?.dispose?.(); } catch (_) {}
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
    try {
      return editor.render({
        ...frame,
        view,
        timeSeconds: Number(frame.timeSeconds) || 0,
        deltaSeconds: Math.max(0, Number(frame.deltaSeconds) || 0)
      });
    } catch (error) {
      // Scene/material/asset conversion can fail before the WebGPU adapter sees
      // a frame. Treat that as a promotion failure too, so the caller can restore
      // the still-owned legacy renderer instead of remaining on a blank canvas.
      try {
        if (!runtime.getState().rollbackRequested) runtime.requestRollback(error);
      } catch (_) {}
      throw error;
    }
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
