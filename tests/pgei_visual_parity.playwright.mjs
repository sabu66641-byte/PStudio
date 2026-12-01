import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const baseUrl = process.env.PSTUDIO_TEST_URL || "http://127.0.0.1:5000/";
const outputDir = process.env.PGEI_CAPTURE_DIR || "artifacts/pgei-visual-parity";
const browser = await chromium.launch({
  headless: true,
  args: [
    "--enable-unsafe-webgpu",
    "--enable-features=Vulkan",
    "--use-angle=swiftshader",
    "--enable-dawn-features=allow_unsafe_apis"
  ]
});

try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1
  });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(String(error?.stack || error)));
  page.on("console", message => {
    if (message.type() === "error") pageErrors.push(message.text());
  });

  const url = new URL(baseUrl);
  url.searchParams.set("renderer", "pgei");
  await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 60000 });

  const result = await page.evaluate(async () => {
    let currentStage = "bootstrap";
    const withTimeout = (promise, label, milliseconds = 60000) => Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out during " + label + " after " + milliseconds + "ms.")), milliseconds))
    ]);
    const waitFrames = async (count = 3) => {
      for (let index = 0; index < count; index += 1) {
        await new Promise(resolve => requestAnimationFrame(() => resolve()));
      }
    };
    const capturePixels = async (source, width = 320, height = 180) => {
      const bitmap = await createImageBitmap(source);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("2D readback context is unavailable.");
      context.drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
      const pixels = context.getImageData(0, 0, width, height);
      return {
        width,
        height,
        data: Array.from(pixels.data),
        dataUrl: canvas.toDataURL("image/png")
      };
    };
    const metrics = frame => {
      const data = frame.data;
      let luminance = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        luminance += 0.2126 * data[offset] + 0.7152 * data[offset + 1] + 0.0722 * data[offset + 2];
      }
      return luminance / (data.length / 4) / 255;
    };
    const imageDifference = (left, right) => {
      if (left.width !== right.width || left.height !== right.height) {
        throw new Error("Renderer captures do not share the same dimensions.");
      }
      let absolute = 0;
      let changed = 0;
      const pixels = left.width * left.height;
      for (let offset = 0; offset < left.data.length; offset += 4) {
        let maximum = 0;
        for (let channel = 0; channel < 3; channel += 1) {
          const delta = Math.abs(left.data[offset + channel] - right.data[offset + channel]);
          absolute += delta;
          maximum = Math.max(maximum, delta);
        }
        if (maximum >= 4) changed += 1;
      }
      return {
        meanAbsoluteDifference: absolute / (pixels * 3),
        changedPixelRatio: changed / pixels
      };
    };

    currentStage = "legacy-three-module";
    const THREE = await withTimeout(import("three"), "Three.js r187 module loading", 60000);
    if (String(THREE.REVISION) !== "187") {
      throw new Error("The browser parity reference requires Three.js r187; received r" + String(THREE.REVISION || "unknown") + ".");
    }
    window.THREE = THREE;
    window.dispatchEvent(new Event("pstudio-three-ready"));
    currentStage = "legacy-three-ready";
    const legacyReady = await Promise.race([
      Promise.resolve(window.PStudio3DReady),
      new Promise(resolve => setTimeout(() => resolve(false), 10000))
    ]);
    if (!legacyReady || typeof window.PStudio3D?.render !== "function") {
      throw new Error("The preserved Three.js renderer did not become ready. [stage=" + currentStage + "]");
    }
    currentStage = "pgei-initialize";
    const pgeiReady = await Promise.race([
      Promise.resolve(window.PStudioPGEIReady),
      new Promise(resolve => setTimeout(() => resolve(false), 60000))
    ]);
    currentStage = "renderer-setup";
    if (!pgeiReady || typeof window.PStudioPGEI?.render !== "function") {
      throw new Error("The PGEI WebGPU renderer did not become ready.");
    }
    const pgei = window.PStudioPGEI;
    const legacyCanvas = document.getElementById("game-3d-canvas");
    if (!legacyCanvas || !pgei.canvas) throw new Error("Both renderer canvases are required.");

    window.switchWorkspaceView?.("game");
    window.PStudioEngine?.setViewMode?.("3d");
    legacyCanvas.style.display = "block";
    legacyCanvas.width = 960;
    legacyCanvas.height = 540;
    await waitFrames(3);

    const commands = new Map([
      ["__scene__", [
        { type: "camera", x: 6.2, y: 4.4, z: 8.6, targetX: 0, targetY: -0.1, targetZ: 0 },
        { type: "light", kind: "directional", x: -4, y: 7, z: 5, targetX: 0, targetY: 0, targetZ: 0, color: "#fff1d8", intensity: 2.1 },
        { type: "light", kind: "point", x: 2.5, y: 2.2, z: 1.2, targetX: 0, targetY: 0, targetZ: 0, color: "#5f91ff", intensity: 9, distance: 12 }
      ]],
      ["pgei-parity-materials", [
        { type: "material", color: "#8dbde8", metalness: 0.08, roughness: 0.2 },
        { type: "sphere", x: -1.55, y: 0, z: 0, radius: 0.78 },
        { type: "material", color: "#c7834f", metalness: 0.78, roughness: 0.27 },
        { type: "cube", x: 0, y: 0, z: 0, size: 1.35, rotationX: 0.18, rotationY: 0.42 },
        { type: "material", color: "#d9e0e9", metalness: 0.66, roughness: 0.12 },
        { type: "cylinder", x: 1.65, y: -0.05, z: 0, height: 1.6, radius: 0.58 },
        { type: "material", color: "#536271", metalness: 0.02, roughness: 0.92 },
        { type: "plane", x: 0, y: -0.92, z: 0, width: 10, depth: 10 }
      ]]
    ]);

    legacyCanvas.style.display = "block";
    pgei.canvas.style.display = "none";
    window.PStudio3D.render(commands);
    await waitFrames(8);
    const legacyCapture = await capturePixels(legacyCanvas);
    const legacyMeanLuminance = metrics(legacyCapture);

    const compatible = pgei.inspect(commands);
    if (!compatible?.compatible) {
      throw new Error("PGEI rejected the parity scene: " + JSON.stringify(compatible?.blockers || []) + " [stage=" + currentStage + "]");
    }
    const accepted = pgei.render(commands, { timeSeconds: 0.25, deltaSeconds: 1 / 60 });
    if (!accepted) {
      throw new Error("PGEI did not accept the parity scene. [stage=" + currentStage + "] state=" +
        JSON.stringify(pgei.getState?.() || null) + " compatibility=" + JSON.stringify(pgei.inspect(commands) || null));
    }
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("PGEI did not present a frame within 30 seconds. [stage=" + currentStage + "]")), 30000);
      const poll = () => {
        if (pgei.isActive() && pgei.canvas.style.display !== "none") {
          clearTimeout(timeout);
          resolve();
          return;
        }
        requestAnimationFrame(poll);
      };
      poll();
    });
    await waitFrames(5);
    const pgeiCapture = await capturePixels(pgei.canvas);
    const pgeiMeanLuminance = metrics(pgeiCapture);
    const visual = imageDifference(legacyCapture, pgeiCapture);

    pgei.render(commands, { timeSeconds: 0.2666667, deltaSeconds: 1 / 60 });
    await waitFrames(5);
    const pgeiNextCapture = await capturePixels(pgei.canvas);
    const temporal = imageDifference(pgeiCapture, pgeiNextCapture);

    const rollbackCommands = new Map(commands);
    rollbackCommands.set("pgei-parity-materials", [
      ...commands.get("pgei-parity-materials"),
      { type: "water", x: 0, y: -0.8, z: 0, width: 8, depth: 8 }
    ]);
    const rejected = pgei.render(rollbackCommands, { timeSeconds: 0.28, deltaSeconds: 1 / 60 });
    await waitFrames(3);
    const rolledBack = !pgei.isActive() && legacyCanvas.style.display !== "none";

    return {
      webgpu: {
        available: !!navigator.gpu,
        state: pgei.getState()?.runtime?.state || null,
        capabilities: pgei.getState()?.runtime?.capabilities || null
      },
      legacy: {
        ready: !!legacyReady,
        meanLuminance: legacyMeanLuminance
      },
      pgei: {
        ready: !!pgeiReady,
        active: true,
        meanLuminance: pgeiMeanLuminance,
        metrics: pgei.getMetrics?.() || null
      },
      visual,
      temporal,
      rollback: {
        incompatibleFrameRejected: rejected === false,
        restoredLegacyCanvas: rolledBack
      },
      captures: {
        legacy: legacyCapture.dataUrl,
        pgei: pgeiCapture.dataUrl,
        pgeiNext: pgeiNextCapture.dataUrl
      }
    };
  });

  assert.ok(result.webgpu.available, "WebGPU must be available in the browser test.");
  assert.equal(result.pgei.ready, true);
  assert.ok(result.legacy.meanLuminance > 0.015, "Legacy reference image must not be blank.");
  assert.ok(result.pgei.meanLuminance > 0.015, "PGEI image must not be blank.");
  assert.ok(result.visual.meanAbsoluteDifference > 1, "PGEI must produce a measurable image difference from the reference.");
  assert.equal(result.rollback.incompatibleFrameRejected, true);
  assert.equal(result.rollback.restoredLegacyCanvas, true);

  await mkdir(outputDir, { recursive: true });
  for (const [name, dataUrl] of Object.entries(result.captures)) {
    const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    await writeFile(`${outputDir}/${name}.png`, Buffer.from(base64, "base64"));
  }
  delete result.captures;
  console.log("PGEI_BROWSER_VISUAL_PARITY=" + JSON.stringify(result));
  if (pageErrors.length) {
    console.log("PGEI_BROWSER_PAGE_ERRORS=" + JSON.stringify(pageErrors.slice(0, 20)));
  }
} finally {
  await browser.close();
}
