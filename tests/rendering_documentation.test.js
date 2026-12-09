const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
const renderer = fs.readFileSync(path.join(root, "static", "pstudio_3d_engine.js"), "utf8");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

test("rendering documentation identifies the pinned Three.js r187 compatibility backend", () => {
  assert.equal(packageJson.devDependencies.three, "0.187.0");
  assert.match(readme, /default compatibility renderer uses Three\.js r187/);
  assert.doesNotMatch(readme, /Three\.js r160/);
  assert.match(readme, /PGEI is a separate PStudio-owned graphics path/);
});

test("documented renderer presets match the implemented nominal profile targets", () => {
  const profiles = [
    ["mobile", 1, 1024],
    ["balanced", 1.5, 2048],
    ["high", 2, 3072],
    ["maximum", 2.1, 4096],
    ["ultra", 4.2, 8192]
  ];
  for (const [name, pixelRatio, shadowSize] of profiles) {
    assert.match(renderer, new RegExp(name + ":\\{pixelRatio:" + pixelRatio + ",shadowSize:" + shadowSize));
    assert.ok(readme.includes("`" + name + "`"), name + " documented");
  }
  assert.match(readme, /PStudio3D\.setQualityPreset\("auto" \| "mobile" \| "balanced" \| "high" \| "maximum" \| "ultra"\)/);
});

test("GI documentation distinguishes a single probe from the spatial SH probe volume API", () => {
  assert.match(renderer, /bakeEnvironmentGI:async options=>/);
  assert.match(renderer, /bakeLightProbeVolume,/);
  assert.match(readme, /bakeEnvironmentGI\(options\)/);
  assert.match(readme, /trilinear interpolation/);
  assert.match(readme, /not UV lightmaps or path-traced multi-bounce GI/);
});
