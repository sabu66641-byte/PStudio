'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = fs.readFileSync(path.join(__dirname, '..', 'static', 'pstudio_engine.js'), 'utf8');

test('PGEI is the default renderer preference while explicit WebGL2 remains available', () => {
  assert.match(engine, /PGEI is the preferred production renderer/);
  assert.match(engine, /if \(requested === 'webgl2'\) return false/);
  assert.match(engine, /if \(requested === 'pgei'\) return true/);
  assert.match(engine, /typeof configured === 'boolean' \? configured : true/);
  assert.match(engine, /return configured !== false/);
});

test('PGEI promotion remains compatibility-gated and preserves legacy rollback', () => {
  assert.match(engine, /inspectPStudioPGEICompatibility|pgeiRenderer\?\.render/);
  assert.match(engine, /onFallback: detail =>/);
  assert.match(engine, /ensureLegacyPStudio3D\(\)\.then\(ready =>/);
  assert.match(engine, /renderLegacyOrLoad\(commands, true\)/);
});
