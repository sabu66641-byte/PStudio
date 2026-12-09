'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('static/pstudio_ecs_inspector.js', 'utf8');

test('ECS Inspector fits the responsive editor sidebar without a fixed 275px minimum', () => {
  assert.match(source, /\.ecs-inspector\{display:block;min-width:0;width:100%;max-width:100%;flex:0 1 auto/);
  assert.doesNotMatch(source, /min-width:275px|flex:0 0 275px/);
  assert.match(source, /\.ecs-row\{[^}]*min-width:0/);
  assert.match(source, /\.ecs-row select,\.ecs-row input\{flex:1 1 0\}/);
  assert.match(source, /@media\(max-width:760px\)/);
});

test('ECS Inspector exposes its region and selected-entity status to assistive technology', () => {
  assert.match(source, /panel\.setAttribute\('role', 'region'\)/);
  assert.match(source, /panel\.setAttribute\('aria-labelledby', heading\.id\)/);
  assert.match(source, /selectedInfo\.setAttribute\('role', 'status'\)/);
  assert.match(source, /selectedInfo\.setAttribute\('aria-live', 'polite'\)/);
  assert.match(source, /button:focus-visible/);
  assert.match(source, /prefers-reduced-motion:reduce/);
});
