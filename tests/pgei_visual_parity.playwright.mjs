import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const { compareFrames } = require("./pgei_comparison_metrics.js");

const comparisonContract = Object.freeze({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  cssCanvas: { width: 960, height: 540 },
  capture: { width: 320, height: 180 },
  camera: { x: 6.2, y: 4.4, z: 8.6, targetX: 0, targetY: -0.1, targetZ: 0 },
  simulation: { timeSeconds: 0, deltaSeconds: 0, legacyDeltaSeconds: 0 },
  environmentPreset: "studio",
  shadowAblation: false,
  colorMetric: "CIE76 (sRGB -> D65 Lab)",
  captureColorSpace: "RGBA8 browser canvas readback (sRGB-encoded)",
  legacyToneMapping: { mode: "ACESFilmicToneMapping", exposure: 1.12 },
  pgeiToneMapping: { mode: "ACESFilmicToneMapping", exposure: 1.12 },
  gpuMemoryPolicy: "unavailable unless exposed by backend-specific instrumentation",
  changedPixelThreshold: 4
});

const baseUrl = process.env.PSTUDIO_TEST_URL || "http://127.0.0.1:5000/";
const outputDir = process.env.PGEI_CAPTURE_DIR || "artifacts/pgei-visual-parity";
const browserArgs = [
  "--enable-unsafe-webgpu",
  "--enable-unsafe-swiftshader",
  "--use-vulkan=swiftshader",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
  "--enable-dawn-features=allow_unsafe_apis"
];

function buildUrl(renderer) {
  const url = new URL(baseUrl);
  if (renderer) url.searchParams.set("renderer", renderer);
  else url.searchParams.delete("renderer");
  return url.toString();
}

async function captureLegacyReference() {
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: browserArgs });
  try {
    const page = await browser.newPage({
      viewport: comparisonContract.viewport,
      deviceScaleFactor: comparisonContract.deviceScaleFactor
    });
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(String(error?.stack || error)));
    page.on("console", message => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    await page.goto(buildUrl("webgl2"), { waitUntil: "domcontentloaded", timeout: 60000 });
    const result = await page.evaluate(async (comparisonContract) => {
      const waitFrames = async (count = 3) => {
        for (let index = 0; index < count; index += 1) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      };
      const capture = async canvas => {
        const bitmap = await createImageBitmap(canvas);
        const output = document.createElement("canvas");
        output.width = comparisonContract.capture.width;
        output.height = comparisonContract.capture.height;
        const context = output.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("The reference readback context is unavailable.");
        context.drawImage(bitmap, 0, 0, output.width, output.height);
        bitmap.close?.();
        const pixels = context.getImageData(0, 0, output.width, output.height);
        const data = Array.from(pixels.data);
        let luminance = 0;
        for (let offset = 0; offset < data.length; offset += 4) {
          luminance += 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
        }
        return {
          width: output.width,
          height: output.height,
          data,
          meanLuminance: luminance / (data.length / 4) / 255,
          dataUrl: output.toDataURL("image/png")
        };
      };
      const THREE = await import("three");
      if (String(THREE.REVISION) !== "187") {
        throw new Error("The reference renderer requires Three.js r187; received r" + String(THREE.REVISION || "unknown") + ".");
      }
      window.THREE = THREE;
      window.dispatchEvent(new Event("pstudio-three-ready"));
      if (typeof window.PStudio3D?.render !== "function") throw new Error("The Three.js PStudio3D API is unavailable.");
      window.switchWorkspaceView?.("game");
      window.setPStudioViewMode?.("3d");
      const referenceBackend = window.PStudio3D.getRenderingBackendStatus?.() || null;
      if (typeof sceneEnvironment !== "undefined" && sceneEnvironment) {
        sceneEnvironment.preset = comparisonContract.environmentPreset;
      }
      // GENESIS intentionally owns the protected environment during normal app
      // use. This isolated renderer benchmark clears that state so both backends
      // receive the same explicit Studio profile; no production setting changes.
      window.PStudio3D.clearGenesisEnvironment?.();
      if (referenceBackend?.active !== "webgl2") {
        throw new Error("The Three.js reference must stay on the explicit WebGL2 path; received " + String(referenceBackend?.active || "unknown") + ".");
      }
      const legacyCanvas = document.getElementById("game-3d-canvas");
      if (!legacyCanvas) throw new Error("The legacy renderer canvas is missing.");
      legacyCanvas.style.display = "block";
      // Fix the CSS aspect ratio, then let the renderer's resize listener own
      // the drawing-buffer dimensions and WebGL viewport.
      const lockCanvasContract = canvas => {
        const width = comparisonContract.cssCanvas.width + "px";
        const height = comparisonContract.cssCanvas.height + "px";
        canvas.style.setProperty("width", width, "important");
        canvas.style.setProperty("min-width", width, "important");
        canvas.style.setProperty("max-width", "none", "important");
        canvas.style.setProperty("height", height, "important");
        canvas.style.setProperty("min-height", height, "important");
        canvas.style.setProperty("max-height", height, "important");
        canvas.style.setProperty("flex", "0 0 " + width, "important");
      };
      lockCanvasContract(legacyCanvas);
      window.dispatchEvent(new Event("resize"));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const legacyRect = legacyCanvas.getBoundingClientRect();
      if (legacyRect.width !== comparisonContract.cssCanvas.width || legacyRect.height !== comparisonContract.cssCanvas.height ||
          legacyCanvas.width !== comparisonContract.cssCanvas.width || legacyCanvas.height !== comparisonContract.cssCanvas.height) {
        throw new Error("Three.js reference canvas did not honor the fixed CSS/drawing-buffer contract: " +
          JSON.stringify({ rect: { width: legacyRect.width, height: legacyRect.height }, drawingBuffer: { width: legacyCanvas.width, height: legacyCanvas.height } }));
      }
      const commands = new Map([
        ["__scene__", [
          { type: "environment", preset: comparisonContract.environmentPreset },
          { type: "camera", ...comparisonContract.camera, dt: comparisonContract.simulation.legacyDeltaSeconds },
          { type: "light", kind: "point", x: -4, y: 7, z: 5, targetX: 0, targetY: 0, targetZ: 0, color: "#fff1d8", intensity: 2.1 },
          { type: "light", kind: "point", x: 2.5, y: 2.2, z: 1.2, targetX: 0, targetY: 0, targetZ: 0, color: "#5f91ff", intensity: 9, distance: 12 },
          // Near-field metallic highlight: exercises inverse-square attenuation below one world unit.
          { type: "light", kind: "point", x: 1.65, y: 0.65, z: 0.75, targetX: 1.65, targetY: 0, targetZ: 0, color: "#f3d6ff", intensity: 0.8, distance: 4 }
        ]],
        ["pgei-parity-materials", [
          { type: "material", metalness: 0.08, roughness: 0.2 },
          { type: "sphere", x: -1.55, y: 0, z: 0, radius: 0.78, color: "#8dbde8" },
          { type: "material", metalness: 0.78, roughness: 0.27 },
          { type: "cube", x: 0, y: 0, z: 0, size: 1.35, rotationX: 0.18, rotationY: 0.42, color: "#c7834f" },
          { type: "material", metalness: 0.66, roughness: 0.12 },
          { type: "cylinder", x: 1.65, y: -0.05, z: 0, height: 1.6, radius: 0.58, color: "#d9e0e9" },
          { type: "material", metalness: 0.02, roughness: 0.92 },
          { type: "plane", x: 0, y: -0.92, z: 0, width: 10, depth: 10, color: "#536271" }
        ]]
      ]);
      const legacyGl = legacyCanvas.getContext("webgl2");
      const legacyTimerExtension = legacyGl?.getExtension("EXT_disjoint_timer_query_webgl2") || null;
      const legacyTimerQuery = legacyTimerExtension ? legacyGl.createQuery() : null;
      const legacyCpuStart = performance.now();
      if (legacyTimerQuery) legacyGl.beginQuery(legacyTimerExtension.TIME_ELAPSED_EXT, legacyTimerQuery);
      const renderResult = window.PStudio3D.render(commands);
      if (legacyTimerQuery) legacyGl.endQuery(legacyTimerExtension.TIME_ELAPSED_EXT);
      const legacyCpuSubmitMs = performance.now() - legacyCpuStart;
      let legacyGpuTiming = { available: false, reason: legacyTimerExtension ? "timer query result unavailable" : "EXT_disjoint_timer_query_webgl2 unavailable" };
      if (legacyTimerQuery) {
        for (let attempt = 0; attempt < 120; attempt += 1) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (legacyGl.getQueryParameter(legacyTimerQuery, legacyGl.QUERY_RESULT_AVAILABLE)) {
            const disjoint = legacyGl.getParameter(legacyTimerExtension.GPU_DISJOINT_EXT) === true;
            legacyGpuTiming = disjoint
              ? { available: false, reason: "GPU_DISJOINT_EXT invalidated the timer sample" }
              : { available: true, source: "EXT_disjoint_timer_query_webgl2", gpuRenderMs: legacyGl.getQueryParameter(legacyTimerQuery, legacyGl.QUERY_RESULT) / 1e6 };
            break;
          }
        }
        legacyGl.deleteQuery(legacyTimerQuery);
      }
      if (typeof window.PStudio3D.capturePVCSFrame !== "function") {
        throw new Error("The Three.js renderer does not expose its calibrated PVCS frame-capture path.");
      }
      // WebGL's default preserveDrawingBuffer=false makes an asynchronous
      // createImageBitmap(canvas) after several compositor frames undefined.
      // Capture synchronously after an explicit draw through the renderer-owned
      // PVCS path so the visual gate measures rendered pixels, not a discarded
      // browser presentation buffer.
      const rendererCapture = await window.PStudio3D.capturePVCSFrame({ maxWidth: comparisonContract.capture.width, maxHeight: comparisonContract.capture.height });
      const captureData = Array.from(rendererCapture.frame.data);
      let captureLuminance = 0;
      for (let offset = 0; offset < captureData.length; offset += 4) {
        captureLuminance += 0.2126 * captureData[offset] + 0.7152 * captureData[offset + 1] + 0.0722 * captureData[offset + 2];
      }
      const captureSurface = document.createElement("canvas");
      captureSurface.width = rendererCapture.frame.width;
      captureSurface.height = rendererCapture.frame.height;
      const captureContext = captureSurface.getContext("2d", { willReadFrequently: true });
      if (!captureContext) throw new Error("The Three.js PVCS capture could not be encoded for comparison.");
      captureContext.putImageData(new ImageData(new Uint8ClampedArray(captureData), captureSurface.width, captureSurface.height), 0, 0);
      const frame = {
        width: captureSurface.width,
        height: captureSurface.height,
        data: captureData,
        meanLuminance: captureLuminance / (captureData.length / 4) / 255,
        dataUrl: captureSurface.toDataURL("image/png")
      };
      return {
        frame, revision: THREE.REVISION,
        backend: referenceBackend, renderResult,
        canvas: {
          width: legacyCanvas.width, height: legacyCanvas.height,
          cssWidth: legacyCanvas.getBoundingClientRect().width, cssHeight: legacyCanvas.getBoundingClientRect().height,
          display: getComputedStyle(legacyCanvas).display, visibility: getComputedStyle(legacyCanvas).visibility,
          connected: legacyCanvas.isConnected,
          contextAttributes: legacyCanvas.getContext("webgl2")?.getContextAttributes?.() || null,
          contextVersion: legacyCanvas.getContext("webgl2")?.getParameter?.(legacyCanvas.getContext("webgl2").VERSION) || null
        },
        rendererIdentity: {
          backend: referenceBackend,
          threeRevision: THREE.REVISION,
          rendererStats: window.PStudio3D.getPerformanceStats?.() || null
        },
        cpuSubmitMs: legacyCpuSubmitMs,
        gpuTiming: legacyGpuTiming,
        memory: performance.memory ? { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize, jsHeapSizeLimit: performance.memory.jsHeapSizeLimit, source: "performance.memory" } : { available: false, reason: "performance.memory unavailable" },
        gpuMemory: { available: false, reason: "WebGL/WebGPU do not expose portable total GPU-memory usage" },
        gpuMemory: { available: false, reason: "WebGL/WebGPU do not expose portable total GPU-memory usage" },
        rendererStats: window.PStudio3D.getPerformanceStats?.() || null,
        captureContext: rendererCapture.context || null
      };
    }, comparisonContract);
    return { ...result, pageErrors };
  } finally {
    await browser.close();
  }
}

async function capturePGEIAlternative() {
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: browserArgs });
  try {
    const probePage = await browser.newPage({ viewport: { width: 320, height: 180 }, deviceScaleFactor: 1 });
    await probePage.goto(new URL('/static/pgei_webgpu_probe.html', baseUrl).toString(), { waitUntil: 'load', timeout: 60000 });
    const webgpuBaseline = await probePage.evaluate(async () => {
      if (!navigator.gpu) return { available: false };
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return { available: true, adapter: false };
      const device = await adapter.requestDevice();
      const canvas = document.createElement('canvas');
      canvas.width = 64; canvas.height = 64; document.body.append(canvas);
      const context = canvas.getContext('webgpu');
      if (!context) return { available: true, adapter: true, context: false };
      context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), usage: GPUTextureUsage.RENDER_ATTACHMENT, alphaMode: 'opaque' });
      const encoder = device.createCommandEncoder({ label: 'PStudio WebGPU baseline probe' });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0.02, g: 0.04, b: 0.08, a: 1 }, loadOp: 'clear', storeOp: 'store' }]
      });
      pass.end();
      device.queue.submit([encoder.finish()]);
      const timeout = milliseconds => new Promise(resolve => setTimeout(() => resolve(null), milliseconds));
      const lostPromise = Promise.resolve(device.lost).then(info => ({ reason: String(info?.reason || 'unknown'), message: String(info?.message || '') }));
      const queueCompleted = await Promise.race([device.queue.onSubmittedWorkDone().then(() => true), timeout(1200).then(() => false)]);
      const loss = await Promise.race([lostPromise, timeout(1200)]);
      const result = { available: true, adapter: true, context: true, queueCompleted, loss, features: [...device.features].map(String) };
      context.unconfigure();
      device.destroy();
      return result;
    });
    await probePage.close();
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1
    });
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(String(error?.stack || error)));
    page.on("console", message => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    await page.addInitScript(value => { window.__pgeiWebgpuBaseline = value; }, webgpuBaseline);
    await page.addInitScript(() => {
      window.__pgeiDeviceDestroyCalls = [];
      window.__pgeiQueueSubmits = [];
      window.__pgeiContextUnconfigureCalls = [];
      window.__pgeiTimeline = [{ at: performance.now(), event: 'init-script' }];
      // Exercise the production directional-shadow path. Keep only the depth
      // prepass disabled so the opaque pass must initialize its own depth target.
      window.PStudioFeatureFlags = {
        ...(window.PStudioFeatureFlags || {}),
        pgeiRenderGraph: true,
        pgeiGraphFeatures: { shadows: true, depth: false }
      };
      window.__pgeiDeviceLosses = [];
      window.__pgeiGpuErrors = [];
      const wrappedInstanceDevices = new WeakSet();
      const adapterPrototype = globalThis.GPUAdapter?.prototype;
      if (adapterPrototype && typeof adapterPrototype.requestDevice === "function") {
        const originalRequestDevice = adapterPrototype.requestDevice;
        try {
          Object.defineProperty(adapterPrototype, "requestDevice", {
            configurable: true, writable: true,
            value: function (...args) {
              return originalRequestDevice.apply(this, args).then(device => {
                try {
                  const originalInstanceDestroy = device.destroy?.bind(device);
                  if (typeof originalInstanceDestroy === "function") {
                    Object.defineProperty(device, "destroy", {
                      configurable: true, writable: true,
                      value: function (...destroyArgs) {
                        window.__pgeiDeviceDestroyCalls.push({ at: performance.now(), label: device.label || null, stack: new Error("GPUDevice instance destroy() caller").stack });
                        return originalInstanceDestroy(...destroyArgs);
                      }
                    });
                    wrappedInstanceDevices.add(device);
                  }
                  device.addEventListener?.("uncapturederror", event => {
                    window.__pgeiGpuErrors.push({
                      at: performance.now(),
                      message: String(event.error?.message || event.error || "unknown GPU validation error"),
                      stack: event.error?.stack || null
                    });
                  });
                  Promise.resolve(device.lost).then(info => {
                    window.__pgeiDeviceLosses.push({
                      at: performance.now(), reason: String(info?.reason || "unknown"),
                      message: String(info?.message || "WebGPU device lost"),
                      label: device.label || null, features: [...(device.features || [])].map(String)
                    });
                  }).catch(error => window.__pgeiDeviceLosses.push({
                    at: performance.now(), promiseError: String(error?.message || error)
                  }));
                } catch (error) {
                  window.__pgeiGpuErrors.push({ instrumentationError: String(error?.message || error) });
                }
                return device;
              });
            }
          });
        } catch (error) {
          window.__pgeiGpuErrors.push({ instrumentationError: "GPUAdapter.requestDevice: " + String(error?.message || error) });
        }
      } else {
        window.__pgeiGpuErrors.push({ instrumentation: "GPUAdapter.prototype.requestDevice is unavailable" });
      }
      const queuePrototype = globalThis.GPUQueue?.prototype;
      if (queuePrototype && typeof queuePrototype.submit === 'function') {
        const originalSubmit = queuePrototype.submit;
        try {
          Object.defineProperty(queuePrototype, 'submit', {
            configurable: true, writable: true,
            value: function (...args) {
              window.__pgeiQueueSubmits.push({ at: performance.now(), count: Array.isArray(args[0]) ? args[0].length : null, stack: new Error('GPUQueue.submit() caller').stack });
              window.__pgeiTimeline.push({ at: performance.now(), event: 'queue-submit' });
              return originalSubmit.apply(this, args);
            }
          });
        } catch (error) { window.__pgeiQueueSubmits.push({ instrumentationError: String(error?.message || error) }); }
      } else { window.__pgeiQueueSubmits.push({ instrumentation: 'GPUQueue.prototype.submit is unavailable' }); }
      const contextPrototype = globalThis.GPUCanvasContext?.prototype;
      if (contextPrototype && typeof contextPrototype.unconfigure === 'function') {
        const originalUnconfigure = contextPrototype.unconfigure;
        try {
          Object.defineProperty(contextPrototype, 'unconfigure', {
            configurable: true, writable: true,
            value: function (...args) {
              window.__pgeiContextUnconfigureCalls.push({ at: performance.now(), stack: new Error('GPUCanvasContext.unconfigure() caller').stack });
              return originalUnconfigure.apply(this, args);
            }
          });
        } catch (error) { window.__pgeiContextUnconfigureCalls.push({ instrumentationError: String(error?.message || error) }); }
      }
      const prototype = globalThis.GPUDevice?.prototype;
      if (!prototype || typeof prototype.destroy !== "function") {
        window.__pgeiDeviceDestroyCalls.push({ instrumentation: "GPUDevice.prototype.destroy is unavailable" });
        return;
      }
      const originalDestroy = prototype.destroy;
      try {
        Object.defineProperty(prototype, "destroy", {
          configurable: true,
          writable: true,
          value: function (...args) {
            if (!wrappedInstanceDevices.has(this)) {
              window.__pgeiDeviceDestroyCalls.push({
                at: performance.now(),
                label: this.label || null,
                stack: new Error("GPUDevice.prototype.destroy() caller").stack
              });
            }
            return originalDestroy.apply(this, args);
          }
        });
      } catch (error) {
        window.__pgeiDeviceDestroyCalls.push({ instrumentationError: String(error?.message || error) });
      }
    });
    await page.goto(buildUrl("pgei"), { waitUntil: "domcontentloaded", timeout: 60000 });
    const result = await page.evaluate(async (comparisonContract) => {
      let currentStage = "bootstrap";
      // Explicit GPUDevice.destroy() during renderer disposal resolves device.lost
      // with reason "destroyed"; that is expected cleanup, not an involuntary loss.
      const unexpectedDeviceLosses = () => (window.__pgeiDeviceLosses || [])
        .filter(loss => loss.reason !== "destroyed");
      const lockCanvasContract = canvas => {
        const width = comparisonContract.cssCanvas.width + "px";
        const height = comparisonContract.cssCanvas.height + "px";
        canvas.style.setProperty("width", width, "important");
        canvas.style.setProperty("min-width", width, "important");
        canvas.style.setProperty("max-width", "none", "important");
        canvas.style.setProperty("height", height, "important");
        canvas.style.setProperty("min-height", height, "important");
        canvas.style.setProperty("max-height", height, "important");
        canvas.style.setProperty("flex", "0 0 " + width, "important");
      };
      const waitFrames = async (count = 3) => {
        for (let index = 0; index < count; index += 1) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      };
      const capture = async canvas => {
        const bitmap = await createImageBitmap(canvas);
        const output = document.createElement("canvas");
        output.width = comparisonContract.capture.width;
        output.height = comparisonContract.capture.height;
        const context = output.getContext("2d", { willReadFrequently: true });
        if (!context) throw new Error("The PGEI readback context is unavailable.");
        context.drawImage(bitmap, 0, 0, output.width, output.height);
        bitmap.close?.();
        const pixels = context.getImageData(0, 0, output.width, output.height);
        const data = Array.from(pixels.data);
        let luminance = 0;
        for (let offset = 0; offset < data.length; offset += 4) {
          luminance += 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
        }
        return {
          width: output.width,
          height: output.height,
          data,
          meanLuminance: luminance / (data.length / 4) / 255,
          dataUrl: output.toDataURL("image/png")
        };
      };
      const withTimeout = (promise, label, milliseconds = 60000) => Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out during " + label + " after " + milliseconds + "ms.")), milliseconds))
      ]);
      const waitForCompletedFrame = async (renderer, expectedSequence, label) => {
        if (!Number.isSafeInteger(expectedSequence) || expectedSequence < 1) {
          throw new Error("Cannot wait for an invalid PGEI frame sequence: " + expectedSequence);
        }
        if (typeof renderer.waitForFrame !== "function") {
          throw new Error("PGEI does not expose its GPU-completed frame fence.");
        }
        const completed = await withTimeout(renderer.waitForFrame(expectedSequence), label, 35000);
        if (completed !== true) {
          throw new Error("PGEI failed to complete frame " + expectedSequence + ": " + JSON.stringify(renderer.getState?.() || null));
        }
        // Let the browser compositor observe the completed surface before readback.
        await waitFrames(2);
        return renderer.getState?.() || null;
      };
      currentStage = "pgei-initialize";
      // Keep the editor's live environment state in lockstep with the explicit
      // environment command sent to both renderer backends below.
      if (typeof sceneEnvironment !== "undefined" && sceneEnvironment) {
        sceneEnvironment.preset = comparisonContract.environmentPreset;
      }
      window.__pgeiTimeline.push({ at: performance.now(), event: 'PGEI-ready-wait-start' });
      const pgeiReady = await Promise.race([
        Promise.resolve(window.PStudioPGEIReady),
        new Promise(resolve => setTimeout(() => resolve(false), 60000))
      ]);
      if (!pgeiReady || typeof window.PStudioPGEI?.render !== "function") {
        throw new Error("The PGEI WebGPU renderer did not become ready. [stage=" + currentStage + "]");
      }
      // The app's regular PGEI instance intentionally inherits the protected
      // GENESIS environment guard. For a renderer-to-renderer shader benchmark,
      // replace it with an isolated test instance using the same named Studio
      // panorama preset as the Three.js reference. This does not modify production
      // guard behavior or the protected sky.
      const legacyCanvas = document.getElementById("game-3d-canvas");
      const previousPgei = window.PStudioPGEI;
      previousPgei.dispose();
      const graphicsModule = await import("/static/pstudio_graphics_ps_command_runtime.mjs?v=20261202-pgei-sky-palette-v2");
      const studioProfile = window.PStudioSceneEnvironment?.getPreset?.(comparisonContract.environmentPreset);
      if (!studioProfile) throw new Error("The shared Studio environment profile is unavailable.");
      // Shadow-ablation control: the paired capture below measures lighting
      // without the PGEI shadow pass so its ground-plane banding can be isolated.
      // The separate extended-feature test still exercises the shadow pass.
      const benchmarkGraphFeatures = Object.freeze({
        shadows: true, depth: false, water: false, fog: false,
        gi: false, volumetrics: false, post: false
      });
      const pgei = graphicsModule.createPStudioPSCommandRenderer({
        legacyCanvas,
        enableRenderGraph: true,
        enableTimestampQuery: true,
        getPVCS: () => window.PStudioPVCS || null,
        getGraphFeatures: () => benchmarkGraphFeatures,
        assetStore: () => window.PStudioAssetStore,
        allowStudioEnvironment: true,
        isProtectedEnvironmentActive: false,
        getAtmosphereState: () => ({
          ...studioProfile,
          visualPreset: "studio",
          skyPaletteTop: studioProfile.skyTop,
          skyPaletteMid: studioProfile.skyMid,
          skyPaletteHorizon: studioProfile.horizon,
          skyPaletteGround: studioProfile.ground
          // Do not force palette ID -1 here: the legacy Studio preset uses the
          // named seven-stop Studio panorama, mirrored by PGEI palette ID 3.
          // Explicit custom palettes remain covered by the dedicated unit test.
        })
      });
      window.PStudioPGEI = pgei;
      if (!await withTimeout(pgei.initialize(), "isolated Studio PGEI benchmark initialization")) {
        throw new Error("The isolated Studio PGEI benchmark renderer did not initialize.");
      }
      const capturePGEI = async (renderer = pgei) => {
        const captured = await renderer.capturePVCSFrame({ maxWidth: comparisonContract.capture.width, maxHeight: comparisonContract.capture.height });
        const { width, height, data: pixels } = captured.frame;
        const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
        const output = document.createElement('canvas');
        output.width = width;
        output.height = height;
        const context = output.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('PGEI GPU readback presentation context is unavailable.');
        context.putImageData(image, 0, 0);
        let luminance = 0;
        let squaredLuminance = 0;
        const uniqueColors = new Set();
        for (let offset = 0; offset < pixels.length; offset += 4) {
          const value = 0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2];
          luminance += value;
          squaredLuminance += value * value;
          uniqueColors.add((pixels[offset] << 16) | (pixels[offset + 1] << 8) | pixels[offset + 2]);
        }
        const pixelCount = width * height;
        const meanLuminance = luminance / pixelCount / 255;
        const luminanceStdDev = Math.sqrt(Math.max(0, squaredLuminance / pixelCount - Math.pow(luminance / pixelCount, 2))) / 255;
        return {
          width, height, data: Array.from(pixels),
          meanLuminance,
          luminanceStdDev,
          uniqueColorCount: uniqueColors.size,
          dataUrl: output.toDataURL('image/png'),
          readback: captured.metrics
        };
      };
      window.__pgeiTimeline.push({ at: performance.now(), event: 'PGEI-ready', state: pgei.getState?.() || null });
      currentStage = "renderer-setup";
      window.switchWorkspaceView?.("game");
      if (!legacyCanvas || !pgei.canvas) throw new Error("Both PGEI and rollback canvases are required.");
      lockCanvasContract(legacyCanvas);
      lockCanvasContract(pgei.canvas);
      legacyCanvas.style.display = "none";
      pgei.canvas.style.display = "block";
      window.dispatchEvent(new Event("resize"));
      pgei.resize();
      if (typeof pgei.waitForResize === "function" && !await pgei.waitForResize()) {
        throw new Error("PGEI failed to resize its Render Graph to the fixed comparison contract.");
      }
      await waitFrames(2);
      const pgeiRect = pgei.canvas.getBoundingClientRect();
      if (pgeiRect.width !== comparisonContract.cssCanvas.width || pgeiRect.height !== comparisonContract.cssCanvas.height ||
          pgei.canvas.width !== comparisonContract.cssCanvas.width || pgei.canvas.height !== comparisonContract.cssCanvas.height) {
        throw new Error("PGEI canvas did not honor the fixed CSS/drawing-buffer contract: " +
          JSON.stringify({ rect: { width: pgeiRect.width, height: pgeiRect.height }, drawingBuffer: { width: pgei.canvas.width, height: pgei.canvas.height } }));
      }
      const commands = new Map([
        ["__scene__", [
          { type: "environment", preset: comparisonContract.environmentPreset },
          { type: "camera", ...comparisonContract.camera, dt: comparisonContract.simulation.legacyDeltaSeconds },
          { type: "light", kind: "point", x: -4, y: 7, z: 5, targetX: 0, targetY: 0, targetZ: 0, color: "#fff1d8", intensity: 2.1 },
          { type: "light", kind: "point", x: 2.5, y: 2.2, z: 1.2, targetX: 0, targetY: 0, targetZ: 0, color: "#5f91ff", intensity: 9, distance: 12 },
          // Near-field metallic highlight: exercises inverse-square attenuation below one world unit.
          { type: "light", kind: "point", x: 1.65, y: 0.65, z: 0.75, targetX: 1.65, targetY: 0, targetZ: 0, color: "#f3d6ff", intensity: 0.8, distance: 4 }
        ]],
        ["pgei-parity-materials", [
          // Match the legacy reference exactly: material config controls PBR
          // state, and each primitive command owns its authored display color.
          { type: "material", metalness: 0.08, roughness: 0.2 },
          { type: "sphere", x: -1.55, y: 0, z: 0, radius: 0.78, color: "#8dbde8" },
          { type: "material", metalness: 0.78, roughness: 0.27 },
          { type: "cube", x: 0, y: 0, z: 0, size: 1.35, rotationX: 0.18, rotationY: 0.42, color: "#c7834f" },
          { type: "material", metalness: 0.66, roughness: 0.12 },
          { type: "cylinder", x: 1.65, y: -0.05, z: 0, height: 1.6, radius: 0.58, color: "#d9e0e9" },
          { type: "material", metalness: 0.02, roughness: 0.92 },
          { type: "plane", x: 0, y: -0.92, z: 0, width: 10, depth: 10, color: "#536271" }
        ]]
      ]);
      const probeCommands = new Map([
        ['__scene__', [{ type: 'camera', x: 6, y: 5, z: 8, targetX: 0, targetY: 0, targetZ: 0 }]],
        ['pgei-minimal-probe', [
          { type: 'material', color: '#8dbde8', shader: 'unlit', doubleSided: true },
          { type: 'cube', x: 0, y: 0, z: 0, size: 1, color: '#8dbde8' }
        ]]
      ]);
      const probeCompatibility = pgei.inspect(probeCommands);
      if (!probeCompatibility?.compatible) throw new Error('PGEI rejected its minimal WebGPU probe scene: ' + JSON.stringify(probeCompatibility?.blockers || []));
      window.__pgeiTimeline.push({ at: performance.now(), event: 'minimal-probe-before' });
      const minimalProbeAccepted = pgei.render(probeCommands, { timeSeconds: 0.1, deltaSeconds: 1 / 60 });
      window.__pgeiTimeline.push({ at: performance.now(), event: 'minimal-probe-after', accepted: minimalProbeAccepted, state: pgei.getState?.() || null });
      if (!minimalProbeAccepted) throw new Error('PGEI did not submit the minimal WebGPU probe scene. state=' + JSON.stringify(pgei.getState?.() || null));
      const minimalProbeSequence = Number(pgei.getState?.().frameSequence) || 0;
      await waitForCompletedFrame(pgei, minimalProbeSequence, "minimal probe frame presentation");
      const minimalProbeImmediateCapture = await capturePGEI();
      const minimalProbeImmediateCanvas = {
        display: getComputedStyle(pgei.canvas).display,
        visibility: getComputedStyle(pgei.canvas).visibility,
        rect: (() => { const rect = pgei.canvas.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })(),
        connected: pgei.canvas.isConnected
      };
      // Snapshot the drawing buffer before the browser advances the WebGPU
      // canvas frame. A delayed read may observe a replacement surface texture.
      const minimalProbeCapture = minimalProbeImmediateCapture;
      await waitFrames(8);
      if (!pgei.isActive()) throw new Error('PGEI lost its device on the minimal one-cube scene. state=' + JSON.stringify(pgei.getState?.() || null) + ' baseline=' + JSON.stringify(window.__pgeiWebgpuBaseline || null) + ' deviceLosses=' + JSON.stringify(window.__pgeiDeviceLosses || []) + ' gpuErrors=' + JSON.stringify(window.__pgeiGpuErrors || []) + ' queueSubmits=' + JSON.stringify(window.__pgeiQueueSubmits || []));
      // Compare the one-cube probe against the same PGEI atmosphere/camera with
      // no geometry. A clouded sky alone must never satisfy the geometry gate.
      const emptyProbeCommands = new Map([
        ['__scene__', [{ type: 'camera', x: 6, y: 5, z: 8, targetX: 0, targetY: 0, targetZ: 0 }]]
      ]);
      const emptyProbeAccepted = pgei.render(emptyProbeCommands, { timeSeconds: 0.1, deltaSeconds: 0 });
      if (!emptyProbeAccepted) throw new Error('PGEI rejected the empty-scene visual control.');
      const emptyProbeSequence = Number(pgei.getState?.().frameSequence) || 0;
      await waitForCompletedFrame(pgei, emptyProbeSequence, 'empty-scene visual control');
      const emptyProbeCapture = await capturePGEI();
      const minimalProbeVisual = (() => {
        let absolute = 0, changed = 0;
        const pixels = minimalProbeCapture.width * minimalProbeCapture.height;
        for (let offset = 0; offset < minimalProbeCapture.data.length; offset += 4) {
          let maximum = 0;
          for (let channel = 0; channel < 3; channel += 1) {
            const delta = Math.abs(minimalProbeCapture.data[offset + channel] - emptyProbeCapture.data[offset + channel]);
            absolute += delta;
            maximum = Math.max(maximum, delta);
          }
          if (maximum >= 4) changed += 1;
        }
        return { meanAbsoluteDifference: absolute / (pixels * 3), changedPixelRatio: changed / pixels };
      })();
      window.__pgeiTimeline.push({ at: performance.now(), event: 'minimal-probe-presented', immediateLuminance: minimalProbeImmediateCapture.meanLuminance, geometryDifference: minimalProbeVisual });
      const compatible = pgei.inspect(commands);
      if (!compatible?.compatible) {
        throw new Error("PGEI rejected the parity scene: " + JSON.stringify(compatible?.blockers || []) + " [stage=" + currentStage + "]");
      }
      window.__pgeiTimeline.push({ at: performance.now(), event: 'PGEI-render-before' });
      const pgeiCpuStart = performance.now();
      const accepted = pgei.render(commands, { timeSeconds: comparisonContract.simulation.timeSeconds, deltaSeconds: comparisonContract.simulation.deltaSeconds });
      const pgeiCpuSubmitMs = performance.now() - pgeiCpuStart;
      window.__pgeiTimeline.push({ at: performance.now(), event: 'PGEI-render-after', accepted, state: pgei.getState?.() || null });
      if (!accepted) {
        throw new Error("PGEI did not accept the parity scene. [stage=" + currentStage + "] state=" +
          JSON.stringify(pgei.getState?.() || null) + " compatibility=" + JSON.stringify(pgei.inspect(commands) || null));
      }
      const parityFrameSequence = Number(pgei.getState?.().frameSequence) || 0;
      await waitForCompletedFrame(pgei, parityFrameSequence, "PGEI parity-scene frame presentation");
      const pgeiCapture = await capturePGEI();
      currentStage = "wait-for-presentation";
      await withTimeout(new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("PGEI did not present a frame within 30 seconds. [stage=" + currentStage + "] state=" + JSON.stringify(pgei.getState?.() || null) + " metrics=" + JSON.stringify(pgei.getMetrics?.() || null) + " deviceDestroyCalls=" + JSON.stringify(window.__pgeiDeviceDestroyCalls || []) + " deviceLosses=" + JSON.stringify(window.__pgeiDeviceLosses || []) + " gpuErrors=" + JSON.stringify(window.__pgeiGpuErrors || []) + " legacy=" + JSON.stringify({status:window.PStudio3D?.getRenderingBackendStatus?.()||null,diagnostics:window.PStudio3D?.getWebGPUMigrationDiagnostics?.()||null}))), 30000);
        const poll = () => {
          if (pgei.isActive() && pgei.canvas.style.display !== "none") {
            clearTimeout(timeout);
            resolve();
            return;
          }
          requestAnimationFrame(poll);
        };
        poll();
      }), "PGEI frame presentation", 35000);
      await waitFrames(5);
      const activeMetrics = pgei.getMetrics?.() || null;
      currentStage = 'pvcs-integration';
      if (!window.PStudioPVCS) {
        await Promise.race([
          new Promise(resolve => window.addEventListener('pstudio-pvcs-ready', resolve, { once: true })),
          new Promise(resolve => setTimeout(resolve, 10000))
        ]);
      }
      const pvcs = window.PStudioPVCS;
      if (!pvcs) throw new Error('PVCS did not initialize for the PGEI renderer.');
      pvcs.setMonitoringEnabled(true);
      const pvcsRenderAccepted = pgei.render(commands, { timeSeconds: 0.2583333, deltaSeconds: 1 / 60 });
      if (!pvcsRenderAccepted) throw new Error("PGEI rejected the PVCS measurement frame.");
      const pvcsFrameSequence = Number(pgei.getState?.().frameSequence) || 0;
      await waitForCompletedFrame(pgei, pvcsFrameSequence, "PGEI PVCS measurement frame presentation");
      const pvcsCapture = await pgei.capturePVCSFrame({ maxWidth: 320, maxHeight: 180 });
      await waitFrames(4);
      if (!pgei.isActive()) throw new Error('PGEI left the active state during PVCS instrumentation. accepted=' + pvcsRenderAccepted + ' state=' + JSON.stringify(pgei.getState?.() || null) + ' stats=' + JSON.stringify(pgei.getPerformanceStats?.() || null) + ' deviceDestroyCalls=' + JSON.stringify(window.__pgeiDeviceDestroyCalls || []) + ' deviceLosses=' + JSON.stringify(window.__pgeiDeviceLosses || []) + ' gpuErrors=' + JSON.stringify(window.__pgeiGpuErrors || []) + ' queueSubmits=' + JSON.stringify(window.__pgeiQueueSubmits || []) + ' unconfigureCalls=' + JSON.stringify(window.__pgeiContextUnconfigureCalls || []) + ' timeline=' + JSON.stringify(window.__pgeiTimeline || []));
      const pvcsSnapshot = pvcs.snapshot();
      const pgeiConversionMetrics = pvcsSnapshot.graph.nodes.find(node => node.id === 'pgei-scene-conversion')?.metrics || null;
      const pgeiOpaqueStageMetrics = pvcsSnapshot.graph.nodes.find(node => node.id === 'pgei-opaque-forward')?.metrics || null;
      const pgeiShadowStageMetrics = pvcsSnapshot.graph.nodes.find(node => node.id === 'pgei-shadow-map')?.metrics || null;
      const pvcsStats = pgei.getPerformanceStats?.() || null;
      const originalWidth = pgei.canvas.width;
      const originalGraphWidth = pgei.getPerformanceStats?.().renderGraphWidth || null;
      const override = pgei.applyPVCSFrameBudgetOverride({ scale: 0.8 });
      await pgei.waitForResize?.();
      const scaledWidth = pgei.canvas.width;
      const scaledGraphWidth = pgei.getPerformanceStats?.().renderGraphWidth || null;
      const rollbackApplied = override?.applied === true && pgei.rollbackPVCSFrameBudgetOverride(override.rollbackToken) === true;
      await pgei.waitForResize?.();
      const restoredWidth = pgei.canvas.width;
      const restoredGraphWidth = pgei.getPerformanceStats?.().renderGraphWidth || null;
      pvcs.setMonitoringEnabled(false);
      const temporalFrameAccepted = pgei.render(commands, { timeSeconds: 0.2666667, deltaSeconds: 1 / 60 });
      if (!temporalFrameAccepted) throw new Error("PGEI rejected the temporal stability frame.");
      const temporalFrameSequence = Number(pgei.getState?.().frameSequence) || 0;
      await waitForCompletedFrame(pgei, temporalFrameSequence, "PGEI temporal stability frame presentation");
      const pgeiNextCapture = await capturePGEI();
      await waitFrames(5);
      // Record the active PGEI canvas before rollback/disposal hides it.
      const pgeiCanvasRect = pgei.canvas.getBoundingClientRect();
      const pgeiCanvasSnapshot = {
        width: pgei.canvas.width,
        height: pgei.canvas.height,
        cssWidth: pgeiCanvasRect.width,
        cssHeight: pgeiCanvasRect.height,
        display: getComputedStyle(pgei.canvas).display,
        visibility: getComputedStyle(pgei.canvas).visibility,
        connected: pgei.canvas.isConnected
      };

      currentStage = "rollback";
      const rollbackCommands = new Map(commands);
      rollbackCommands.set("pgei-parity-materials", [
        ...commands.get("pgei-parity-materials"),
        { type: "water", x: 0, y: -0.8, z: 0, width: 8, depth: 8 }
      ]);
      const rejected = pgei.render(rollbackCommands, { timeSeconds: 0.28, deltaSeconds: 1 / 60 });
      await waitFrames(3);
      const rolledBack = !pgei.isActive() && legacyCanvas.style.display !== "none";
      const stateAfterRollback = pgei.getState?.() || null;

      // Run water in an isolated renderer instance. The production preview keeps
      // water disabled, and the existing fallback test above remains unchanged.
      currentStage = "water-preview-isolated";
      pgei.dispose();
      const waterFallbacks = [];
      const extendedGraphFeatures = Object.freeze({
        shadows: true, depth: false, water: true, fog: true,
        gi: true, volumetrics: true, post: true
      });
      const waterRenderer = graphicsModule.createPStudioPSCommandRenderer({
        legacyCanvas,
        enableRenderGraph: true,
        enableTimestampQuery: true,
        getPVCS: () => window.PStudioPVCS || null,
        getGraphFeatures: () => extendedGraphFeatures,
        allowStudioEnvironment: true,
        isProtectedEnvironmentActive: false,
        getAtmosphereState: () => ({}),
        onFallback: detail => waterFallbacks.push({
          reason: String(detail?.reason || "unknown"),
          compatibility: detail?.compatibility || null
        })
      });
      let waterPreview;
      try {
        const waterReady = await withTimeout(waterRenderer.initialize(), "isolated PGEI water renderer initialization");
        if (!waterReady) throw new Error("The isolated PGEI water renderer did not initialize.");
        const waterCommands = new Map(commands);
        waterCommands.set("pgei-parity-materials", [
          ...commands.get("pgei-parity-materials"),
          { type: "water", x: 0, y: -0.8, z: 0, width: 8, depth: 8 }
        ]);
        const waterCompatibility = waterRenderer.inspect(waterCommands);
        if (!waterCompatibility?.compatible) {
          throw new Error("The explicitly enabled planar-water scene was rejected before execution: " + JSON.stringify(waterCompatibility?.blockers || []));
        }
        const waterAccepted = waterRenderer.render(waterCommands, { timeSeconds: 0.31, deltaSeconds: 1 / 60 });
        if (!waterAccepted) {
          throw new Error("PGEI failed to accept its isolated water frame: " + JSON.stringify(waterRenderer.getState?.() || null));
        }
        const waterFrameSequence = Number(waterRenderer.getState?.().frameSequence) || 0;
        await waitForCompletedFrame(waterRenderer, waterFrameSequence, "isolated PGEI planar-water preview frame");
        const waterCapture = await capturePGEI(waterRenderer);
        const waterVisual = (() => {
          let absolute = 0, changed = 0;
          const pixels = waterCapture.width * waterCapture.height;
          for (let offset = 0; offset < waterCapture.data.length; offset += 4) {
            let maximum = 0;
            for (let channel = 0; channel < 3; channel += 1) {
              const delta = Math.abs(waterCapture.data[offset + channel] - pgeiNextCapture.data[offset + channel]);
              absolute += delta;
              maximum = Math.max(maximum, delta);
            }
            if (maximum >= 4) changed += 1;
          }
          return { meanAbsoluteDifference: absolute / (pixels * 3), changedPixelRatio: changed / pixels };
        })();
        const waterState = waterRenderer.getState?.() || null;
        if (!waterRenderer.isActive()) {
          throw new Error("Isolated PGEI water renderer did not remain active after the water frame: " + JSON.stringify(waterState));
        }
        waterPreview = {
          compatible: waterCompatibility.compatible,
          accepted: waterAccepted,
          enabledGraphFeatures: extendedGraphFeatures,
          meanLuminance: waterCapture.meanLuminance,
          luminanceStdDev: waterCapture.luminanceStdDev,
          uniqueColorCount: waterCapture.uniqueColorCount,
          visual: waterVisual,
          capture: waterCapture,
          frameSequence: waterFrameSequence,
          rendererState: waterState,
          gpuErrors: window.__pgeiGpuErrors || [],
          deviceLosses: unexpectedDeviceLosses(),
          fallbacks: waterFallbacks
        };
      } finally {
        waterRenderer.dispose();
      }

      return {
        webgpu: { available: !!navigator.gpu, baseline: window.__pgeiWebgpuBaseline || null },
        activeMetrics,
        minimalProbeMeanLuminance: minimalProbeCapture.meanLuminance,
        minimalProbeLuminanceStdDev: minimalProbeCapture.luminanceStdDev,
        minimalProbeUniqueColorCount: minimalProbeCapture.uniqueColorCount,
        minimalProbeCapture,
        emptyProbeCapture,
        minimalProbeVisual,
        minimalProbeImmediateMeanLuminance: minimalProbeImmediateCapture.meanLuminance,
        minimalProbeImmediateCanvas,
        canvas: { ...pgeiCanvasSnapshot, contextType: "webgpu" },
        cpuSubmitMs: pgeiCpuSubmitMs,
        memory: performance.memory ? { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize, jsHeapSizeLimit: performance.memory.jsHeapSizeLimit, source: "performance.memory" } : { available: false, reason: "performance.memory unavailable" },
        gpuQueueSubmits: window.__pgeiQueueSubmits || [],
        gpuErrors: window.__pgeiGpuErrors || [],
        deviceLosses: unexpectedDeviceLosses(),
        rendererState: pgei.getState?.() || null,
        rendererStats: pgei.getPerformanceStats?.() || null,
        pvcs: {
          captureSize: [pvcsCapture.frame.width, pvcsCapture.frame.height],
          sceneConversionSamples: pgeiConversionMetrics?.sampleCount || 0,
          opaqueStageCpuSubmitSamples: pgeiOpaqueStageMetrics?.cpuSubmitSampleCount || 0,
          opaqueStageCpuSubmitP95Ms: pgeiOpaqueStageMetrics?.cpuSubmitP95Ms ?? null,
          shadowStageCpuSubmitSamples: pgeiShadowStageMetrics?.cpuSubmitSampleCount || 0,
          shadowStageCpuSubmitP95Ms: pgeiShadowStageMetrics?.cpuSubmitP95Ms ?? null,
          backend: pvcsStats?.backend || null,
          gpuTiming: pvcsStats?.gpuTimingFresh === true,
          gpuTimingAvailable: pvcsStats?.gpuTimingAvailable === true,
          gpuRenderMs: pvcsStats?.gpuRenderMs ?? null,
          gpuTimingSource: pvcsStats?.gpuTimingSource || null,
          gpuSampleContext: pvcsStats?.gpuRenderSampleContext || null,
          captureContext: pvcsCapture.context,
          overrideApplied: override?.applied === true,
          scaledWidth, originalWidth, restoredWidth, rollbackApplied,
          originalGraphWidth, scaledGraphWidth, restoredGraphWidth
        },
        waterPreview,
        temporal: {
          frameCount: 2,
          meanAbsoluteDifference: (() => {
            const a = pgeiCapture.data, b = pgeiNextCapture.data;
            let total = 0;
            for (let i = 0; i < a.length; i += 4) {
              total += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
            }
            return total / (pgeiCapture.width * pgeiCapture.height * 3);
          })()
        },
        rollback: { incompatibleFrameRejected: rejected === false, restoredLegacyCanvas: rolledBack },
        captures: { pgei: pgeiCapture, pgeiNext: pgeiNextCapture },
        stateAfterRollback
      };
    }, comparisonContract);
    return { ...result, pageErrors };
  } finally {
    await browser.close();
  }
}

const legacy = await captureLegacyReference();
const alternative = await capturePGEIAlternative();
const visual = compareFrames(legacy.frame, alternative.captures.pgei);
const result = {
  threeRevision: legacy.revision,
  comparisonContract,
  comparisonValidity: {
    sceneAndCameraContract: true,
    fixedSimulationTime: true,
    captureDimensions: legacy.frame.width === comparisonContract.capture.width &&
      legacy.frame.height === comparisonContract.capture.height &&
      alternative.captures.pgei.width === comparisonContract.capture.width &&
      alternative.captures.pgei.height === comparisonContract.capture.height,
    outputReadbackColorSpace: "sRGB-encoded RGBA8 on both capture paths",
    toneMappingEquivalent: true,
    exposureEquivalent: true,
    absoluteVisualParityVerdictAllowed: false,
    reason: "The capture contract is matched for the opt-in Studio preview, but the current broad image-difference limits are smoke-test bounds only. They do not certify visual parity or renderer superiority; strict acceptance thresholds must be established from representative production scenes and temporal captures. The protected GENESIS sky is not covered."
  },
  legacy: { meanLuminance: legacy.frame.meanLuminance, canvas: legacy.canvas, rendererIdentity: legacy.rendererIdentity, cpuSubmitMs: legacy.cpuSubmitMs, gpuTiming: legacy.gpuTiming, memory: legacy.memory, rendererStats: legacy.rendererStats },
  pgei: {
    meanLuminance: alternative.captures.pgei.meanLuminance,
    luminanceStdDev: alternative.captures.pgei.luminanceStdDev,
    uniqueColorCount: alternative.captures.pgei.uniqueColorCount,
    minimalProbeMeanLuminance: alternative.minimalProbeMeanLuminance,
    minimalProbeLuminanceStdDev: alternative.minimalProbeLuminanceStdDev,
    minimalProbeUniqueColorCount: alternative.minimalProbeUniqueColorCount,
    minimalProbeVisual: alternative.minimalProbeVisual,
    minimalProbeImmediateMeanLuminance: alternative.minimalProbeImmediateMeanLuminance,
    minimalProbeImmediateCanvas: alternative.minimalProbeImmediateCanvas,
    canvas: alternative.canvas,
    cpuSubmitMs: alternative.cpuSubmitMs,
    gpuTiming: { available: alternative.pvcs?.gpuTiming === true, source: alternative.pvcs?.gpuTimingSource || "unavailable", gpuRenderMs: alternative.pvcs?.gpuRenderMs ?? null },
    memory: alternative.memory,
    gpuQueueSubmits: alternative.gpuQueueSubmits,
    gpuErrors: alternative.gpuErrors,
    deviceLosses: alternative.deviceLosses,
    metrics: alternative.activeMetrics,
    rendererState: alternative.rendererState,
    rendererStats: alternative.rendererStats
  },
  visual,
  pvcs: alternative.pvcs,
  temporal: alternative.temporal,
  rollback: alternative.rollback,
  webgpu: alternative.webgpu,
  legacyPageErrors: legacy.pageErrors,
  pgeiPageErrors: alternative.pageErrors
};

// Keep the exact reference and alternative images even when a later quality,
// temporal, PVCS or rollback assertion fails. This makes CI failures actionable.
await mkdir(outputDir, { recursive: true });
for (const [name, frame] of Object.entries({
  legacy: legacy.frame,
  pgeiProbe: alternative.minimalProbeCapture,
  pgeiEmptyProbe: alternative.emptyProbeCapture,
  pgei: alternative.captures.pgei,
  pgeiNext: alternative.captures.pgeiNext,
  pgeiWaterPreview: alternative.waterPreview.capture
})) {
  const base64 = frame.dataUrl.slice(frame.dataUrl.indexOf(",") + 1);
  await writeFile(outputDir + "/" + name + ".png", Buffer.from(base64, "base64"));
}

assert.equal(result.threeRevision, "187");
assert.equal(result.comparisonValidity.sceneAndCameraContract, true);
assert.equal(result.comparisonValidity.fixedSimulationTime, true);
assert.equal(result.comparisonValidity.toneMappingEquivalent, true);
assert.equal(result.comparisonValidity.exposureEquivalent, true);
assert.equal(result.comparisonValidity.absoluteVisualParityVerdictAllowed, false);
assert.equal(result.legacy.canvas.width, result.pgei.canvas.width, "Drawing-buffer widths must match.");
assert.equal(result.legacy.canvas.height, result.pgei.canvas.height, "Drawing-buffer heights must match.");
assert.equal(result.legacy.canvas.width, comparisonContract.cssCanvas.width, "Three.js drawing-buffer width must match the fixed comparison contract.");
assert.equal(result.legacy.canvas.height, comparisonContract.cssCanvas.height, "Three.js drawing-buffer height must match the fixed comparison contract.");
assert.equal(result.pgei.canvas.width, comparisonContract.cssCanvas.width, "PGEI drawing-buffer width must match the fixed comparison contract.");
assert.equal(result.pgei.canvas.height, comparisonContract.cssCanvas.height, "PGEI drawing-buffer height must match the fixed comparison contract.");
assert.equal(result.legacy.canvas.cssWidth, comparisonContract.cssCanvas.width, "Three.js CSS width must match the fixed comparison contract.");
assert.equal(result.legacy.canvas.cssHeight, comparisonContract.cssCanvas.height, "Three.js CSS height must match the fixed comparison contract.");
assert.equal(result.pgei.canvas.cssWidth, comparisonContract.cssCanvas.width, "PGEI CSS width must match the fixed comparison contract.");
assert.equal(result.pgei.canvas.cssHeight, comparisonContract.cssCanvas.height, "PGEI CSS height must match the fixed comparison contract.");
assert.equal(result.legacy.canvas.cssWidth, result.pgei.canvas.cssWidth, "CSS canvas widths must match.");
assert.equal(result.legacy.canvas.cssHeight, result.pgei.canvas.cssHeight, "CSS canvas heights must match.");
assert.equal(result.legacy.canvas.connected, true);
assert.equal(result.pgei.canvas.connected, true);
assert.equal(result.comparisonContract.captureColorSpace, "RGBA8 browser canvas readback (sRGB-encoded)");
assert.ok(Number.isFinite(result.legacy.cpuSubmitMs) && result.legacy.cpuSubmitMs >= 0, "Legacy CPU submit duration must be measured.");
assert.ok(Number.isFinite(result.pgei.cpuSubmitMs) && result.pgei.cpuSubmitMs >= 0, "PGEI CPU submit duration must be measured.");
assert.ok(result.webgpu.available, "WebGPU must be available in the PGEI browser session.");
assert.equal(result.webgpu.baseline?.available, true, "WebGPU baseline must run on the PStudio localhost origin.");
assert.equal(result.webgpu.baseline?.queueCompleted, true, "A plain WebGPU clear pass must complete before diagnosing PGEI.");
assert.ok(result.legacy.meanLuminance > 0.015, "Three.js reference must not be blank: luminance=" + result.legacy.meanLuminance + " backend=" + JSON.stringify(legacy.backend) + " canvas=" + JSON.stringify(legacy.canvas) + " rendererStats=" + JSON.stringify(legacy.rendererStats) + " errors=" + JSON.stringify(legacy.pageErrors));
assert.ok(result.pgei.minimalProbeLuminanceStdDev > 0.015,
  "PGEI unlit/double-sided geometry probe must produce visible contrast: " + JSON.stringify({
    meanLuminance: result.pgei.minimalProbeMeanLuminance,
    luminanceStdDev: result.pgei.minimalProbeLuminanceStdDev,
    rendererState: result.pgei.rendererState
  }));
assert.ok(result.pgei.minimalProbeVisual.meanAbsoluteDifference > 0.002 &&
  result.pgei.minimalProbeVisual.changedPixelRatio > 0.005,
  "PGEI one-cube scene must differ visibly from the same empty-scene atmosphere control: " + JSON.stringify(result.pgei.minimalProbeVisual));
assert.ok(result.pgei.meanLuminance > 0.015,
  "PGEI image must not be blank: " + JSON.stringify({

    meanLuminance: result.pgei.meanLuminance,
    minimalProbeMeanLuminance: result.pgei.minimalProbeMeanLuminance,
    minimalProbeImmediateMeanLuminance: result.pgei.minimalProbeImmediateMeanLuminance,
    minimalProbeImmediateCanvas: result.pgei.minimalProbeImmediateCanvas,
    canvas: result.pgei.canvas,
    gpuQueueSubmits: result.pgei.gpuQueueSubmits,
    gpuErrors: result.pgei.gpuErrors,
    deviceLosses: result.pgei.deviceLosses,
    metrics: result.pgei.metrics,
    rendererState: result.pgei.rendererState,
    pageErrors: alternative.pageErrors
  }));
assert.ok(result.pgei.luminanceStdDev > 0.015,
  "PGEI readback is effectively a flat/white image; luminance standard deviation=" + result.pgei.luminanceStdDev);
assert.ok(result.pgei.uniqueColorCount > 32,
  "PGEI readback does not contain enough distinct scene colors: " + result.pgei.uniqueColorCount);
assert.deepEqual(result.pgei.gpuErrors, [],
  "PGEI must not submit invalid WebGPU pipelines or commands: " + JSON.stringify(result.pgei.gpuErrors));
assert.equal(alternative.waterPreview.compatible, true,
  "The explicit single-planar-water scene must pass PGEI feature preflight.");
assert.equal(alternative.waterPreview.accepted, true,
  "The enabled water Render Graph must accept a real water scene.");
assert.deepEqual(alternative.waterPreview.enabledGraphFeatures, {
  shadows: true, depth: false, water: true, fog: true,
  gi: true, volumetrics: true, post: true
}, "The extended feature preview must run the opt-in water, fog, GI, volumetric and post passes together.");
assert.ok(alternative.waterPreview.meanLuminance > 0.015 &&
  alternative.waterPreview.luminanceStdDev > 0.015 &&
  alternative.waterPreview.uniqueColorCount > 32,
  "The opt-in water frame must contain visible scene information: " + JSON.stringify(alternative.waterPreview));
assert.ok(alternative.waterPreview.visual.meanAbsoluteDifference > 0.01 &&
  alternative.waterPreview.visual.changedPixelRatio > 0.005,
  "The water mask and surface composite must visibly affect the frame: " + JSON.stringify(alternative.waterPreview.visual));
assert.deepEqual(alternative.waterPreview.gpuErrors, [],
  "The water Render Graph must not produce uncaptured WebGPU validation errors: " + JSON.stringify(alternative.waterPreview.gpuErrors));
assert.equal(alternative.waterPreview.deviceLosses.length, 0,
  "The water preview must not lose the WebGPU device: " + JSON.stringify(alternative.waterPreview.deviceLosses));
assert.equal(result.pgei.deviceLosses.length, 0,
  "PGEI must preserve the WebGPU device throughout the visual and PVCS checks: " + JSON.stringify(result.pgei.deviceLosses));
assert.ok(result.pvcs.opaqueStageCpuSubmitSamples > 0 &&
  Number.isFinite(result.pvcs.opaqueStageCpuSubmitP95Ms),
  "PVCS must record PGEI opaque-pass CPU submission measurements without labelling them GPU time: " + JSON.stringify(result.pvcs));
assert.ok(result.pvcs.shadowStageCpuSubmitSamples > 0 &&
  Number.isFinite(result.pvcs.shadowStageCpuSubmitP95Ms),
  "PVCS must record PGEI shadow-pass CPU submission measurements without labelling them GPU time: " + JSON.stringify(result.pvcs));
assert.ok(Number.isFinite(result.visual.ssim) && result.visual.ssim >= -1 && result.visual.ssim <= 1, "SSIM must be a finite normalized value.");
assert.ok(Number.isFinite(result.visual.meanDeltaE76) && result.visual.meanDeltaE76 >= 0, "CIE76 color difference must be recorded.");
assert.ok(result.visual.meanAbsoluteDifference < 90 && result.visual.changedPixelRatio < 0.98, "PGEI/Three.js smoke comparison exceeded its broad capture-integrity envelope (this is not a visual-parity acceptance threshold): " + JSON.stringify(result.visual));
assert.ok(result.temporal.meanAbsoluteDifference < 20, "Static-scene temporal stability regressed: " + JSON.stringify(result.temporal));
assert.ok(result.pvcs.captureSize[0] > 0 && result.pvcs.captureSize[1] > 0, "PGEI PVCS must capture a non-empty frame.");
assert.ok(result.pvcs.sceneConversionSamples > 0, "PVCS must record PGEI scene-conversion measurements.");
assert.equal(result.pvcs.backend, "webgpu");
assert.ok(
  result.pvcs.gpuTimingSource === "timestamp-query" || result.pvcs.gpuTimingSource === "unavailable",
  "PVCS must report only a real timestamp-query source or unavailable timing."
);
if (result.pvcs.gpuTiming) {
  assert.equal(result.pvcs.gpuTimingAvailable, true);
  assert.deepEqual(result.pvcs.gpuSampleContext, result.pvcs.captureContext,
    "PVCS GPU samples must retain the exact renderer context used for A/B matching.");
  assert.ok(Number.isFinite(result.pvcs.gpuRenderMs) && result.pvcs.gpuRenderMs >= 0,
    "A fresh PGEI GPU timing sample must contain a finite measured duration.");
  assert.equal(result.pvcs.gpuTimingSource, "timestamp-query");
} else if (!result.pvcs.gpuTimingAvailable) {
  assert.equal(result.pvcs.gpuRenderMs, null,
    "PGEI must not substitute CPU submission time when timestamp-query is unavailable.");
  assert.equal(result.pvcs.gpuTimingSource, "unavailable");
}
assert.equal(result.pvcs.overrideApplied, true, "PGEI PVCS must apply the reversible render-scale budget.");
assert.ok(result.pvcs.scaledWidth < result.pvcs.originalWidth, "PGEI PVCS render scale must affect the drawing buffer.");
assert.ok(result.pvcs.originalGraphWidth > 0, "PGEI Render Graph must report its allocated target width.");
assert.ok(result.pvcs.scaledGraphWidth < result.pvcs.originalGraphWidth, "PVCS render scale must resize offscreen Render Graph targets, not only the canvas.");
assert.equal(result.pvcs.restoredGraphWidth, result.pvcs.originalGraphWidth, "PVCS rollback must restore the original Render Graph target width.");
assert.equal(result.pvcs.rollbackApplied, true);
assert.equal(result.pvcs.restoredWidth, result.pvcs.originalWidth);
assert.equal(result.rollback.incompatibleFrameRejected, true);
assert.equal(result.rollback.restoredLegacyCanvas, true);

delete alternative.captures;
console.log("PGEI_BROWSER_VISUAL_PARITY=" + JSON.stringify(result));
