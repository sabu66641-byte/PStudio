"use strict";

function assertFrame(frame, label) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) ||
      frame.width <= 0 || frame.height <= 0 || !frame.data ||
      frame.data.length !== frame.width * frame.height * 4) {
    throw new TypeError(label + " must contain an RGBA frame with matching dimensions.");
  }
}

function srgbToLinear(value) {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function rgbToLab(r, g, b) {
  const R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b);
  const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const y = R * 0.2126729 + G * 0.7151522 + B * 0.0721750;
  const z = (R * 0.0193339 + G * 0.1191920 + B * 0.9503041) / 1.08883;
  const f = t => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
  const fx = f(x), fy = f(y), fz = f(z);
  const lightness = 116 * fy - 16;
  const labA = 500 * (fx - fy);
  const labB = 200 * (fy - fz);
  // Suppress floating-point noise around mathematical zero (including -0).
  const canonicalize = value => Math.abs(value) < 1e-12 ? 0 : value;
  return [canonicalize(lightness), canonicalize(labA), canonicalize(labB)];
}

function compareFrames(left, right, changedThreshold = 4) {
  assertFrame(left, "left");
  assertFrame(right, "right");
  if (left.width !== right.width || left.height !== right.height) {
    throw new Error("Renderer captures do not share dimensions: " +
      left.width + "x" + left.height + " vs " + right.width + "x" + right.height + ".");
  }

  const pixels = left.width * left.height;
  let absolute = 0, changed = 0, deltaE = 0;
  let leftLum = 0, rightLum = 0, leftLumSq = 0, rightLumSq = 0, crossLum = 0;
  for (let offset = 0; offset < left.data.length; offset += 4) {
    const lr = left.data[offset], lg = left.data[offset + 1], lb = left.data[offset + 2];
    const rr = right.data[offset], rg = right.data[offset + 1], rb = right.data[offset + 2];
    let maximum = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const d = Math.abs(left.data[offset + channel] - right.data[offset + channel]);
      absolute += d;
      maximum = Math.max(maximum, d);
    }
    if (maximum >= changedThreshold) changed += 1;
    const lLab = rgbToLab(lr, lg, lb), rLab = rgbToLab(rr, rg, rb);
    deltaE += Math.hypot(lLab[0] - rLab[0], lLab[1] - rLab[1], lLab[2] - rLab[2]);
    const lY = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    const rY = 0.2126 * rr + 0.7152 * rg + 0.0722 * rb;
    leftLum += lY; rightLum += rY;
    leftLumSq += lY * lY; rightLumSq += rY * rY; crossLum += lY * rY;
  }
  const meanL = leftLum / pixels, meanR = rightLum / pixels;
  const varianceL = Math.max(0, leftLumSq / pixels - meanL * meanL);
  const varianceR = Math.max(0, rightLumSq / pixels - meanR * meanR);
  const covariance = crossLum / pixels - meanL * meanR;
  const c1 = (0.01 * 255) ** 2, c2 = (0.03 * 255) ** 2;
  const ssim = ((2 * meanL * meanR + c1) * (2 * covariance + c2)) /
    ((meanL * meanL + meanR * meanR + c1) * (varianceL + varianceR + c2));
  return {
    width: left.width,
    height: left.height,
    meanAbsoluteDifference: absolute / (pixels * 3),
    changedPixelRatio: changed / pixels,
    ssim,
    meanDeltaE76: deltaE / pixels,
    leftMeanLuminance: meanL / 255,
    rightMeanLuminance: meanR / 255,
    meanLuminanceDifference: Math.abs(meanL - meanR) / 255
  };
}

module.exports = { compareFrames, rgbToLab };
