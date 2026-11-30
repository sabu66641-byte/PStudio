'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPStudioGraphicsSceneFromCommands } = require('../static/pstudio_graphics_ps_command_runtime.mjs');

test('PS command stream is converted into an independent PGEI scene asset', () => {
  const commands = new Map([
    ['__scene__', [
      { type: 'grid', size: 20, divisions: 10 },
      { type: 'camera', x: 6, y: 5, z: 8, targetX: 0, targetY: 0, targetZ: 0 },
      { type: 'environment', preset: 'day', timeOfDay: 12 },
      { type: 'light', kind: 'directional', x: -3, y: -8, z: -4, targetX: 0, targetY: 0, targetZ: 0, intensity: 1.2 }
    ]],
    ['box-owner', [
      { type: 'material', shader: 'standard', roughness: 0.42, metalness: 0.26, color: '#c08040' },
      { type: 'box', x: 1, y: 2, z: 3, width: 2, height: 3, depth: 4 }
    ]],
    ['sphere-owner', [{ type: 'sphere', x: -2, y: 1, z: 0, radius: 0.75, color: '#80a0ff' }]]
  ]);
  const result = buildPStudioGraphicsSceneFromCommands(commands, { revision: 7, timeSeconds: 4 });
  assert.equal(result.scene.kind, 'pstudio-graphics-scene-asset');
  assert.equal(result.scene.revision, 7);
  assert.equal(result.scene.entities.length, 3);
  assert.equal(result.scene.geometries.length, 3);
  assert.equal(result.scene.materials.length, 2);
  assert.equal(result.scene.lighting.lights.length, 1);
  assert.equal(result.cameraCommand.x, 6);
  assert.equal(result.environment.preset, 'day');
  const box = result.scene.entities.find(entity => entity.id.startsWith('ps.entity.box-owner'));
  assert.deepEqual(Array.from(box.matrixWorld.slice(12, 15)), [1, 2, 3]);
  const boxGeometry = result.scene.geometries.find(geometry => geometry.id === box.geometryId);
  assert.equal(boxGeometry.vertexCount, 24);
  assert.equal(boxGeometry.indexCount, 36);
  const boxMaterial = result.scene.materials.find(material => material.id === box.materialIds[0]);
  assert.equal(boxMaterial.roughness, 0.42);
  assert.equal(boxMaterial.metallic, 0.26);
});

test('PS terrain, cylinder and capsule commands produce valid indexed PGEI geometry', () => {
  for (const [type, command] of [
    ['terrain', { type: 'terrain', width: 12, depth: 9, segments: 8, height: 2 }],
    ['cylinder', { type: 'cylinder', radius: 0.5, height: 2 }],
    ['capsule', { type: 'capsule', radius: 0.4, height: 1.8 }]
  ]) {
    const result = buildPStudioGraphicsSceneFromCommands(new Map([['owner', [command]]]));
    assert.equal(result.scene.geometries.length, 1, type);
    const geometry = result.scene.geometries[0];
    assert.ok(geometry.positions.length > 0, type);
    assert.ok(geometry.indices.length > 0, type);
    assert.ok(geometry.normals.length === geometry.positions.length, type);
  }
});

test('unsupported PS rendering commands are surfaced instead of silently approximated', () => {
  for (const command of [
    { type: 'mirror_water', width: 10, depth: 10 },
    { type: 'water', width: 10, depth: 10 },
    { type: 'particle_emitter', enabled: true },
    { type: 'postfx', bloom: true },
    { type: 'material', shader: 'custom', fragmentShader: 'void main() {}' }
  ]) {
    assert.throws(
      () => buildPStudioGraphicsSceneFromCommands(new Map([['owner', [command]]])),
      error => error.code === 'PSTUDIO_PGEI_COMMAND_UNSUPPORTED'
    );
  }
});

test('PGEI PS conversion does not access a Three.js global', () => {
  const previous = globalThis.THREE;
  try {
    delete globalThis.THREE;
    const result = buildPStudioGraphicsSceneFromCommands(new Map([['owner', [{ type: 'cube', size: 1 }]]]));
    assert.equal(result.scene.entities.length, 1);
    assert.equal(globalThis.THREE, undefined);
  } finally {
    if (previous !== undefined) globalThis.THREE = previous;
  }
});
