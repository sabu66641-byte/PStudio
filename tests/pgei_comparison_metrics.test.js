"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { compareFrames, rgbToLab } = require("./pgei_comparison_metrics.js");

function solid(r, g, b, width = 2, height = 2) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  }
  return { width, height, data };
}

test("identical captures have zero error and SSIM 1", () => {
  const frame = solid(120, 80, 40);
  const result = compareFrames(frame, frame);
  assert.equal(result.meanAbsoluteDifference, 0);
  assert.equal(result.changedPixelRatio, 0);
  assert.equal(result.meanDeltaE76, 0);
  assert.equal(result.ssim, 1);
  assert.equal(result.meanLuminanceDifference, 0);
});

test("changed captures report pixel, structural, luminance and color differences", () => {
  const result = compareFrames(solid(255, 0, 0), solid(0, 0, 255));
  assert.ok(result.meanAbsoluteDifference > 0);
  assert.equal(result.changedPixelRatio, 1);
  assert.ok(result.ssim < 1);
  assert.ok(result.meanDeltaE76 > 0);
  assert.ok(result.meanLuminanceDifference > 0);
});

test("dimension mismatch is rejected instead of resampled silently", () => {
  assert.throws(() => compareFrames(solid(0, 0, 0, 2, 2), solid(0, 0, 0, 4, 2)), /dimensions/);
});

test("malformed frame data is rejected", () => {
  assert.throws(() => compareFrames({ width: 2, height: 2, data: [0, 0, 0] }, solid(0, 0, 0)), /RGBA frame/);
});

test("Lab conversion is deterministic", () => {
  const rounded = rgbToLab(255, 255, 255).map(value => {
    const result = Math.round(value * 100) / 100;
    return result === 0 ? 0 : result;
  });
  assert.deepEqual(rounded, [100, 0, 0]);
});
