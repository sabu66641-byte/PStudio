import {
  assertPStudioGraphicsStateTransition,
  createPStudioGraphicsFrame,
  createPStudioGraphicsView
} from './pstudio_graphics_contract.mjs';
import { createPStudioWebGPUSceneAdapter } from './pstudio_graphics_webgpu_scene_renderer.mjs';

const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function finiteVector3(value, label, fallback = [0, 0, 3]) {
  const source = Array.isArray(value) || ArrayBuffer.isView(value)
    ? Array.from(value)
    : value && typeof value === 'object' ? [value.x, value.y, value.z] : fallback;
  if (source.length !== 3 || !source.every(item => Number.isFinite(Number(item)))) {
    throw new TypeError(label + ' must contain exactly three finite numbers.');
  }
  return Object.freeze(source.map(Number));
}

function normalizeView(input) {
  if (!input || typeof input !== 'object') throw new TypeError('A PGEI camera view descriptor is required.');
  const viewMatrix = input.viewMatrix || IDENTITY;
  const projectionMatrix = input.projectionMatrix;
  if (!projectionMatrix) throw new TypeError('PGEI camera requires an explicit projectionMatrix.');
  const viewport = input.viewport || {};
  const view = createPStudioGraphicsView({
    id: input.id || 'main',
    viewport: {
      width: viewport.width,
      height: viewport.height,
      pixelRatio: viewport.pixelRatio == null ? 1 : viewport.pixelRatio
    },
    viewMatrix,
    projectionMatrix,
    near: input.near,
    far: input.far,
    camera: input.camera ? { ...input.camera } : null,
    metadata: input.metadata
  });
  return Object.freeze({
    ...view,
    cameraPosition: finiteVector3(input.cameraPosition || input.camera?.position, 'cameraPosition')
  });
}

function normalizeScene(scene) {
  if (!scene || scene.kind !== 'pstudio-graphics-scene-asset') {
    throw new TypeError('PGEI runtime requires a PStudio-owned pstudio-graphics-scene-asset.');
  }
  return scene;
}

/**
 * Three.js-free production runtime for PGEI scene assets.
 *
 * The caller supplies PStudio-owned scene data and explicit camera matrices.
 * This module owns the direct WebGPU scene adapter but does not own or mutate
 * the caller's legacy renderer. Rollback is delegated to onRollbackRequested,
 * allowing the existing engine to keep its current renderer alive until cutover.
 */
export function createPStudioGraphicsProductionRuntime(options = {}) {
  const canvas = options.canvas;
  if (!canvas) throw new TypeError('PGEI production runtime requires a dedicated canvas.');
  const createAdapter = options.createAdapter || createPStudioWebGPUSceneAdapter;
  const adapter = createAdapter({
    ...(options.adapterOptions || {}),
    canvas,
    navigatorRef: options.navigatorRef,
    gpu: options.gpu,
    enableTimestampQuery: options.enableTimestampQuery === true,
    device: options.device,
    adapter: options.gpuAdapter
  });

  let state = 'idle';
  let scene = options.scene ? normalizeScene(options.scene) : null;
  let view = options.view ? normalizeView(options.view) : null;
  let handle = null;
  let disposed = false;
  let frameId = 0;
  let previousTimeMs = null;
  let initialization = null;
  let lastError = null;
  let lastRollbackReason = null;
  let rollbackRequested = false;

  function publish(next, detail = {}) {
    assertPStudioGraphicsStateTransition(state, next);
    state = next;
    try {
      options.onStateChange?.(Object.freeze({
        state,
        backend: state === 'ready' ? 'webgpu' : null,
        frameId,
        lastError: lastError ? String(lastError.message || lastError) : null,
        ...detail
      }));
    } catch (_) {}
  }

  function assertLive() {
    if (disposed || state === 'disposed') throw new Error('PGEI production runtime has been disposed.');
  }

  function requestRollback(reason) {
    const error = reason instanceof Error ? reason : new Error(String(reason || 'PGEI requested renderer rollback.'));
    if (typeof options.onRollbackRequested !== 'function') return false;
    const reasonText = String(error.message || error);
    try {
      const accepted = options.onRollbackRequested(Object.freeze({
        reason: reasonText,
        error,
        state,
        frameId
      })) !== false;
      if (accepted) {
        lastRollbackReason = reasonText;
        rollbackRequested = true;
      }
      return accepted;
    } catch (_) {
      return false;
    }
  }

  async function initialize() {
    assertLive();
    if (state === 'ready') return handle;
    if (initialization) return initialization;
    if (state === 'lost' || state === 'failed') {
      // A lost device or failed adapter requires a new runtime instance. Keeping
      // retries explicit avoids reusing stale GPU handles from the prior device.
      throw new Error('Create a new PGEI production runtime after a lost or failed device.');
    }
    publish('initializing');
    initialization = (async () => {
      try {
        if (typeof adapter.supports === 'function' && !adapter.supports({ canvas, navigatorRef: options.navigatorRef })) {
          throw new Error('The direct PGEI WebGPU adapter does not support this runtime context.');
        }
        handle = await adapter.initialize({ canvas, navigatorRef: options.navigatorRef });
        if (!handle || typeof handle.render !== 'function') throw new TypeError('PGEI scene adapter must provide render(frame).');
        if (disposed) {
          handle.dispose?.();
          handle = null;
          throw new Error('PGEI production runtime was disposed during initialization.');
        }
        publish('ready', { capabilities: handle.getCapabilities?.() || null });
        if (handle.deviceLost && typeof handle.deviceLost.then === 'function') {
          handle.deviceLost.then(info => {
            if (disposed || state !== 'ready') return;
            publish('lost', { deviceLoss: info || null });
            requestRollback(new Error(String(info?.message || 'PGEI WebGPU device was lost.')));
            try { options.onDeviceLost?.(info || null); } catch (_) {}
          }).catch(error => {
            if (disposed || state !== 'ready') return;
            lastError = error;
            publish('failed', { error });
            requestRollback(error);
          });
        }
        return handle;
      } catch (error) {
        lastError = error;
        if (!disposed) {
          publish('failed', { error });
          requestRollback(error);
        }
        throw error;
      } finally {
        initialization = null;
      }
    })();
    return initialization;
  }

  function setScene(nextScene) {
    assertLive();
    scene = nextScene == null ? null : normalizeScene(nextScene);
    return scene;
  }

  function setView(nextView) {
    assertLive();
    view = normalizeView(nextView);
    if (handle && typeof handle.resize === 'function') {
      handle.resize(view.viewport.width, view.viewport.height, view.viewport.pixelRatio);
    }
    return view;
  }

  function resize(width, height, pixelRatio = view?.viewport.pixelRatio || 1) {
    assertLive();
    const w = Number(width), h = Number(height), ratio = Number(pixelRatio);
    if (!Number.isSafeInteger(w) || w < 1 || !Number.isSafeInteger(h) || h < 1 || !Number.isFinite(ratio) || ratio <= 0) {
      throw new TypeError('PGEI viewport dimensions and pixel ratio must be positive and finite.');
    }
    if (view) {
      view = normalizeView({
        ...view,
        viewport: { width: w, height: h, pixelRatio: ratio },
        viewMatrix: view.viewMatrix,
        projectionMatrix: view.projectionMatrix,
        cameraPosition: view.cameraPosition
      });
    }
    return handle ? handle.resize(w, h, ratio) !== false : true;
  }

  function render(input = {}) {
    assertLive();
    if (state !== 'ready' || !handle) return false;
    if (input.scene !== undefined) setScene(input.scene);
    if (input.view !== undefined) setView(input.view);
    if (!scene) throw new Error('PGEI production runtime has no scene asset.');
    if (!view) throw new Error('PGEI production runtime has no camera view.');

    const now = input.timeMs != null
      ? Number(input.timeMs)
      : input.timeSeconds != null
        ? Number(input.timeSeconds) * 1000
        : (typeof options.now === 'function' ? Number(options.now()) : Date.now());
    if (!Number.isFinite(now) || now < 0) throw new TypeError('PGEI frame time must be a non-negative finite number.');
    const deltaMs = input.deltaMs != null
      ? Number(input.deltaMs)
      : input.deltaSeconds != null
        ? Number(input.deltaSeconds) * 1000
        : (previousTimeMs == null ? 0 : Math.max(0, now - previousTimeMs));
    if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new TypeError('PGEI frame delta must be a non-negative finite number.');
    previousTimeMs = now;
    const requestedFrameId = Number(input.frameId);
    frameId = Number.isSafeInteger(requestedFrameId) && requestedFrameId > frameId
      ? requestedFrameId
      : frameId + 1;

    const frameContract = createPStudioGraphicsFrame({
      frameId,
      timeMs: now,
      deltaMs,
      viewport: view.viewport,
      scene,
      view,
      environment: input.environment ?? scene.environment ?? null,
      quality: input.quality ?? null,
      metadata: input.metadata
    });
    const frame = Object.freeze({
      ...frameContract,
      timeSeconds: now / 1000,
      deltaSeconds: deltaMs / 1000,
      animation: input.animation || null,
      gi: input.gi || null,
      toneMapping: input.toneMapping || null,
      renderTarget: input.renderTarget || null,
      readbackRequest: input.readbackRequest || null,
      signal: input.signal || null
    });
    try {
      return handle.render(frame) !== false;
    } catch (error) {
      lastError = error;
      publish('failed', { error });
      requestRollback(error);
      throw error;
    }
  }

  function getState() {
    return Object.freeze({
      state,
      backend: state === 'ready' ? 'webgpu' : null,
      initialized: !!handle && state === 'ready',
      disposed,
      frameId,
      sceneId: scene?.id || null,
      sceneRevision: scene?.revision ?? null,
      viewId: view?.id || null,
      lastError: lastError ? String(lastError.message || lastError) : null,
      rollbackRequested,
      rollbackReason: lastRollbackReason
    });
  }

  function dispose() {
    if (disposed) return false;
    disposed = true;
    try { handle?.dispose?.(); } catch (_) {}
    handle = null;
    if (state !== 'disposed') publish('disposed');
    return true;
  }

  return Object.freeze({
    kind: 'pstudio-pgei-production-runtime',
    initialize,
    setScene,
    setView,
    resize,
    render,
    requestRollback,
    waitIdle: () => handle?.waitIdle?.() || Promise.resolve(false),
    getCapabilities: () => handle?.getCapabilities?.() || null,
    getDevice: () => handle?.getDevice?.() || null,
    getCurrentSurfaceView: () => handle?.getCurrentSurfaceView?.() || null,
    getCurrentSurfaceTexture: () => handle?.getCurrentSurfaceTexture?.() || null,
    getMetrics: () => handle?.getMetrics?.() || null,
    getState,
    dispose
  });
}
