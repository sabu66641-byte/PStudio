'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPStudioGraphicsAssetCore } = require('../static/pstudio_graphics_asset_core.mjs');
const { createPStudioGraphicsGeometryCore } = require('../static/pstudio_graphics_geometry_core.mjs');

test('Asset Core admission failure does not evict cache entries before it knows the asset fits', () => {
  const core = createPStudioGraphicsAssetCore({ cpuBudgetBytes: 100, gpuBudgetBytes: 100 });
  const heldValue = { token: 'held' };
  const cacheValue = { token: 'cache' };
  core.register({ id: 'asset.held', type: 'buffer', estimatedBytes: 80 }, heldValue);
  const lease = core.retain('asset.held');
  core.register({ id: 'asset.cache', type: 'buffer', estimatedBytes: 20 }, cacheValue);

  assert.throws(
    () => core.register({ id: 'asset.too-large', type: 'buffer', estimatedBytes: 30 }, { token: 'new' }),
    /cannot admit/
  );
  assert.strictEqual(core.get('asset.cache'), cacheValue, 'a failed registration must leave the LRU cache intact');
  assert.equal(core.stats().cpuBytes, 100);

  lease.release();
  assert.equal(core.dispose(), true);
});

test('Asset Core pins dependencies throughout asynchronous loading and transfers the dependency edge atomically', async () => {
  const core = createPStudioGraphicsAssetCore({ cpuBudgetBytes: 16, gpuBudgetBytes: 16 });
  const dependencyValue = { token: 'dependency' };
  core.register({ id: 'asset.dependency', type: 'buffer', estimatedBytes: 8 }, dependencyValue);
  let finishLoader;
  const gate = new Promise(resolve => { finishLoader = resolve; });

  const pending = core.load(
    { id: 'asset.derived', type: 'derived', estimatedBytes: 8, dependencies: ['asset.dependency'] },
    async (_descriptor, dependencies) => {
      assert.strictEqual(dependencies['asset.dependency'], dependencyValue);
      await gate;
      return { token: 'derived' };
    }
  );

  await Promise.resolve();
  assert.equal(core.stats().retainedReferenceCount, 1);
  core.trim('cpu', 0);
  assert.ok(core.describe('asset.dependency'), 'an in-flight loader must keep its source dependency resident');

  finishLoader();
  const loaded = await pending;
  assert.equal(loaded.token, 'derived');
  assert.equal(core.stats().retainedReferenceCount, 0, 'the temporary load lease must be released after registration');
  assert.ok(core.describe('asset.dependency'));
  assert.ok(core.describe('asset.derived'));
  assert.equal(core.dispose(), true);
});

test('Asset Core releases loader-created resources when budget admission fails', async () => {
  const core = createPStudioGraphicsAssetCore({ cpuBudgetBytes: 8, gpuBudgetBytes: 8 });
  core.register({ id: 'asset.pinned', type: 'buffer', estimatedBytes: 8 }, { token: 'pinned' }, { pinned: true });
  let disposeCalls = 0;

  await assert.rejects(
    core.load(
      { id: 'asset.rejected', type: 'buffer', estimatedBytes: 1 },
      async () => ({
        value: { token: 'temporary' },
        dispose(value, reason) {
          disposeCalls += 1;
          assert.equal(value.token, 'temporary');
          assert.equal(reason, 'load-failed');
        }
      })
    ),
    /cannot admit/
  );
  assert.equal(disposeCalls, 1);
  assert.equal(core.describe('asset.rejected'), null);
  assert.equal(core.dispose(), true);
});

test('Asset Core refuses disposal while an asynchronous load is in flight', async () => {
  const core = createPStudioGraphicsAssetCore();
  let finishLoader;
  const gate = new Promise(resolve => { finishLoader = resolve; });
  const pending = core.load(
    { id: 'asset.pending', type: 'buffer', estimatedBytes: 4 },
    async () => { await gate; return { token: 'ready' }; }
  );

  await Promise.resolve();
  assert.throws(() => core.dispose({ force: true }), /in-flight asset loads/);
  finishLoader();
  assert.deepEqual(await pending, { token: 'ready' });
  assert.equal(core.dispose(), true);
});

test('Asset Core rejects unknown memory domains instead of silently treating them as CPU', () => {
  const core = createPStudioGraphicsAssetCore();
  assert.throws(
    () => core.register({ id: 'asset.bad-domain', type: 'buffer', domain: 'vram', estimatedBytes: 4 }, {}),
    /domain must be cpu or gpu/
  );
  core.dispose();
});

test('Geometry Core rejects vertex formats that contradict the typed-array storage', () => {
  const core = createPStudioGraphicsGeometryCore();
  const base = {
    id: 'geometry.bad-format',
    attributes: {
      position: { data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), itemSize: 3 }
    }
  };

  assert.throws(
    () => core.register({
      ...base,
      attributes: {
        ...base.attributes,
        color: { data: new Uint16Array([0, 0, 0, 65535, 65535, 0, 0, 65535, 0, 0, 65535, 65535]), itemSize: 4, normalized: true, vertexFormat: 'float32x4' }
      }
    }),
    /does not match its typed-array storage/
  );
  const valid = core.register({
    id: 'geometry.valid-format',
    attributes: {
      position: base.attributes.position,
      color: { data: new Uint16Array([0, 0, 0, 65535, 65535, 0, 0, 65535, 0, 0, 65535, 65535]), itemSize: 4, normalized: true, vertexFormat: 'unorm16x4' }
    }
  });
  assert.equal(valid.attributes.color.vertexFormat, 'unorm16x4');
  core.dispose();
});

test('Asset Core registers a pending load before invoking a re-entrant synchronous loader', async () => {
  const core = createPStudioGraphicsAssetCore();
  let disposeBlocked = false;

  const pending = core.load(
    { id: 'asset.reentrant', type: 'buffer', estimatedBytes: 4 },
    () => {
      assert.throws(() => core.dispose({ force: true }), /in-flight asset loads/);
      disposeBlocked = true;
      return { token: 'ready' };
    }
  );

  assert.equal(disposeBlocked, false, 'the loader must start after the pending record is installed');
  assert.deepEqual(await pending, { token: 'ready' });
  assert.equal(disposeBlocked, true);
  assert.equal(core.dispose(), true);
});
