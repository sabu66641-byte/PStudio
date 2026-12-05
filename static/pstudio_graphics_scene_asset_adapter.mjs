import { createPStudioGraphicsSceneAsset } from './pstudio_graphics_scene_asset.mjs';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const GEOMETRY_ATTRIBUTES = new Set(['position', 'normal', 'uv', 'uv2', 'tangent', 'joints0', 'weights0']);
const MATERIAL_TEXTURE_SLOTS = new Set([
  'baseColor', 'normal', 'metallicRoughness', 'metalness', 'roughness',
  'occlusion', 'emissive', 'alpha', 'transmission', 'thickness',
  'clearcoat', 'clearcoatRoughness', 'clearcoatNormal',
  'sheenColor', 'sheenRoughness', 'specular', 'specularColor'
]);
const finiteArray = (value, length, label) => {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== length) {
    throw new TypeError(label + ' must contain exactly ' + length + ' values.');
  }
  const result = Array.from(value, Number);
  if (!result.every(Number.isFinite)) throw new TypeError(label + ' contains a non-finite value.');
  return result;
};
const identityMatrix = value => Array.isArray(value) && value.length === 16 &&
  value.every((entry, index) => Number(entry) === IDENTITY[index]);
function wrapMode(value) {
  if (value === 'clamp') return 'clamp-to-edge';
  if (value === 'repeat' || value === 'mirror-repeat') return value;
  throw new TypeError('Unsupported PGEI sampler wrap mode: ' + value);
}
function transformFromMatrix(value, slot) {
  const m = finiteArray(value, 6, 'Material texture UV transform ' + slot);
  const [a, b, tx, c, d, ty] = m;
  const sx = Math.hypot(a, c);
  const syMagnitude = Math.hypot(b, d);
  if (sx < 1e-10 || syMagnitude < 1e-10) throw new RangeError('Material UV transform has a zero scale: ' + slot);
  const dot = a * b + c * d;
  if (Math.abs(dot) > 1e-5 * sx * syMagnitude) {
    throw new Error('PGEI scene-material schema cannot represent a sheared UV transform: ' + slot);
  }
  const determinant = a * d - b * c;
  const sy = determinant < 0 ? -syMagnitude : syMagnitude;
  const rotation = Math.atan2(c, a);
  return Object.freeze({
    offset: Object.freeze([tx, ty]),
    scale: Object.freeze([sx, sy]),
    rotation,
    texCoord: 0
  });
}
function textureBytes(value, descriptor, resolver, context) {
  const resolved = typeof resolver === 'function' ? resolver(value, descriptor, context) : value;
  if (!resolved || typeof resolved !== 'object') throw new Error('Texture asset has no decoded pixel payload: ' + descriptor.id);
  const pixels = resolved.pixels && typeof resolved.pixels === 'object' ? resolved.pixels : resolved;
  const width = Number(pixels.width ?? descriptor.metadata?.width);
  const height = Number(pixels.height ?? descriptor.metadata?.height);
  const data = pixels.data ?? pixels.rgba8 ?? pixels.bytes;
  const expectedBytes = width * height * 4;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      !Number.isSafeInteger(expectedBytes) ||
      (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) ||
      data.byteLength !== expectedBytes) {
    throw new Error('Texture asset must resolve to exact RGBA8 pixels before PGEI submission: ' + descriptor.id);
  }
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() };
}
function geometryFromCore(core, id) {
  const descriptor = core.geometry.describe(id);
  const payload = core.geometry.get(id);
  if (!descriptor || !payload) throw new Error('PGEI Geometry Core asset is missing: ' + id);
  if (descriptor.topology !== 'triangle-list') {
    throw new Error('PGEI production scene renderer currently accepts triangle-list geometry only: ' + id);
  }
  for (const semantic of Object.keys(payload.attributes || {})) {
    if (!GEOMETRY_ATTRIBUTES.has(semantic)) {
      throw new Error('PGEI scene renderer has no registered vertex-input adapter for geometry attribute "' + semantic + '" (' + id + ').');
    }
  }
  const position = payload.attributes.position?.data;
  if (!(position instanceof Float32Array)) throw new TypeError('PGEI geometry position stream must be Float32Array: ' + id);
  const normal = payload.attributes.normal?.data || null;
  const uv = payload.attributes.uv?.data || null;
  const uv2 = payload.attributes.uv2?.data || null;
  const tangent = payload.attributes.tangent?.data || null;
  const joints = payload.attributes.joints0?.data || null;
  const weights = payload.attributes.weights0?.data || null;
  if (!!joints !== !!weights) throw new Error('PGEI skinned geometry requires both joints0 and weights0: ' + id);
  const drawRange = descriptor.drawRange || { start: 0, count: payload.indices?.length || descriptor.vertexCount };
  const fullCount = payload.indices?.length || descriptor.vertexCount;
  const rangeIsFull = Number(drawRange.start || 0) === 0 && Number(drawRange.count) === fullCount;
  let groups = (descriptor.groups || []).map(group => ({
    start: group.start, count: group.count, materialIndex: group.materialSlot
  }));
  if (!groups.length && !rangeIsFull) {
    groups = [{ start: drawRange.start, count: drawRange.count, materialIndex: 0 }];
  } else if (!rangeIsFull && groups.some(group => group.start < drawRange.start || group.start + group.count > drawRange.start + drawRange.count)) {
    throw new Error('PGEI geometry groups extend beyond the declared draw range: ' + id);
  }
  const morphTargets = (payload.morphTargets || []).map(target => {
    const attributes = target.attributes || {};
    let positions = attributes.position || null;
    let normals = attributes.normal || null;
    if (!descriptor.morphTargetsRelative) {
      if (positions) {
        if (!position || positions.length !== position.length) throw new Error('Absolute morph position stream cannot be converted: ' + id);
        positions = Float32Array.from(positions, (value, index) => value - position[index]);
      }
      if (normals) {
        if (!normal || normals.length !== normal.length) throw new Error('Absolute morph normal stream cannot be converted: ' + id);
        normals = Float32Array.from(normals, (value, index) => value - normal[index]);
      }
    }
    if (attributes.tangent) throw new Error('PGEI production scene adapter does not yet support tangent morph targets: ' + id);
    return { positions, normals };
  });
  return {
    id, revision: descriptor.revision,
    positions: position, normals: normal, uvs: uv, uv2s: uv2, tangents: tangent,
    indices: payload.indices, jointIndices: joints, jointWeights: weights,
    morphTargets, groups
  };
}
function materialFromCore(core, id, textureMap, textureDescriptors, resolveTextureAsset) {
  const material = core.materials.describe(id);
  if (!material) throw new Error('PGEI Material Core asset is missing: ' + id);
  if (material.model === 'custom' || material.shader) {
    throw new Error('Custom PGEI shader materials require a production shader adapter before scene promotion: ' + id);
  }
  if (material.iridescenceFactor > 0 || (material.extensions && Object.keys(material.extensions).length)) {
    throw new Error('Material contains extension data not yet represented by the production scene-material ABI: ' + id);
  }
  if (Math.abs(Number(material.normalScale?.[0] ?? 1) - Number(material.normalScale?.[1] ?? 1)) > 1e-6) {
    throw new Error('PGEI scene-material ABI currently requires uniform normal-map scale: ' + id);
  }
  const textureIds = {}, textureTransforms = {};
  for (const [slot, binding] of Object.entries(material.textures || {})) {
    if (!MATERIAL_TEXTURE_SLOTS.has(slot)) throw new Error('PGEI scene renderer has no texture-slot adapter for "' + slot + '" (' + id + ').');
    const assetDescriptor = core.assets.describe(binding.assetId);
    const textureValue = core.assets.get(binding.assetId);
    if (!assetDescriptor || textureValue == null) throw new Error('Material texture asset is unavailable: ' + binding.assetId);
    const data = textureBytes(textureValue, assetDescriptor, resolveTextureAsset, { materialId: id, slot, binding });
    const sampler = binding.sampler || {};
    const format = binding.colorSpace === 'srgb' ? 'rgba8unorm-srgb' : 'rgba8unorm';
    if (textureValue.format && textureValue.format !== format) {
      throw new Error('Texture color-space format conflicts with its material binding: ' + binding.assetId);
    }
    // Mip generation is semantic: the same CPU image may be bound both as a
    // normal map and as generic data. Those usages must not share one GPU mip chain.
    const mipSemantic = slot === 'normal' || slot === 'clearcoatNormal'
      ? 'normal'
      : binding.colorSpace === 'srgb' ? 'color-srgb' : 'data';
    const textureKey = JSON.stringify([
      binding.assetId, format, mipSemantic,
      sampler.magFilter || 'linear', sampler.minFilter || 'linear',
      sampler.wrapU || 'repeat', sampler.wrapV || 'repeat', sampler.anisotropy || 1
    ]);
    let textureId = textureMap.get(textureKey);
    if (!textureId) {
      let hash = 2166136261;
      for (let index = 0; index < textureKey.length; index += 1) hash = Math.imul(hash ^ textureKey.charCodeAt(index), 16777619) >>> 0;
      textureId = 'pgei.texture.' + hash.toString(16).padStart(8, '0');
      textureMap.set(textureKey, textureId);
    }
    const anisotropy = Number(sampler.anisotropy ?? 1);
    const textureDescriptor = {
      id: textureId, ...data, format,
      addressModeU: wrapMode(sampler.wrapU || 'repeat'),
      addressModeV: wrapMode(sampler.wrapV || 'repeat'),
      magFilter: sampler.magFilter || 'linear',
      minFilter: sampler.minFilter || 'linear',
      anisotropy, mipSemantic, useMipmaps: true
    };
    const existing = textureDescriptors.get(textureId);
    if (!existing) textureDescriptors.set(textureId, textureDescriptor);
    else {
      const samePixels = existing.data.byteLength === textureDescriptor.data.byteLength &&
        existing.data.every((value, index) => value === textureDescriptor.data[index]);
      const sameSampler = existing.addressModeU === textureDescriptor.addressModeU &&
        existing.addressModeV === textureDescriptor.addressModeV &&
        existing.magFilter === textureDescriptor.magFilter &&
        existing.minFilter === textureDescriptor.minFilter &&
        existing.anisotropy === textureDescriptor.anisotropy;
      if (existing.width !== textureDescriptor.width || existing.height !== textureDescriptor.height ||
          existing.format !== textureDescriptor.format || existing.mipSemantic !== textureDescriptor.mipSemantic ||
          !sameSampler || !samePixels) {
        throw new Error('PGEI texture binding hash collision or incompatible texture payload: ' + textureId);
      }
    }
    textureIds[slot] = textureId;
    if (binding.texCoord > 1) throw new Error('PGEI material ABI supports TEXCOORD_0 and TEXCOORD_1 only: ' + id);
    const transform = transformFromMatrix(binding.uvTransform, slot);
    textureTransforms[slot] = Object.freeze({ ...transform, texCoord: binding.texCoord });
  }
  return {
    id, model: material.model,
    baseColor: material.baseColorFactor,
    emissive: material.emissiveFactor,
    emissiveStrength: material.emissiveStrength,
    metallic: material.metallicFactor,
    roughness: material.roughnessFactor,
    opacity: 1,
    alphaMode: material.alphaMode.toLowerCase(),
    alphaCutoff: material.alphaCutoff,
    doubleSided: material.doubleSided,
    textureIds, textureTransforms,
    normalScale: material.normalScale[0],
    occlusionStrength: material.occlusionStrength,
    ior: material.ior,
    transmission: material.transmissionFactor,
    thickness: material.thicknessFactor,
    clearcoat: material.clearcoatFactor,
    clearcoatRoughness: material.clearcoatRoughnessFactor,
    clearcoatNormalScale: material.clearcoatNormalScale,
    sheen: material.sheenRoughnessFactor,
    sheenRoughness: material.sheenRoughnessFactor,
    sheenColor: material.sheenColorFactor,
    specularIntensity: material.specularFactor,
    specularColor: material.specularColorFactor,
    attenuationColor: material.attenuationColor,
    attenuationDistance: material.attenuationDistance,
    metadata: { source: 'pstudio-material-core', revision: material.revision }
  };
}

/**
 * Converts PStudio Scene/Asset/Geometry/Material Core snapshots into the
 * immutable scene-asset ABI consumed by the independent PGEI WebGPU renderer.
 *
 * It is deliberately strict: unsupported topology, attribute streams, shader
 * materials, texture payloads or UV transforms stop promotion rather than
 * silently dropping visual information.
 */
export function createPStudioGraphicsSceneAssetAdapter(options = {}) {
  const core = options.core || options.graphicsCore;
  const sceneId = String(options.sceneId || '').trim();
  if (!core?.scene?.snapshot || !core?.assets?.get || !core?.geometry?.get || !core?.materials?.describe) {
    throw new TypeError('PGEI scene adapter requires composed Scene, Asset, Geometry and Material Cores.');
  }
  if (!sceneId) throw new TypeError('PGEI scene adapter requires a sceneId.');
  let disposed = false, cached = null, cachedSignature = '', revision = 0;
  let leases = [];
  let syncCount = 0, cachedGeometryCount = 0;
  const textureDescriptors = new Map();

  function release(values) {
    for (let index = values.length - 1; index >= 0; index -= 1) {
      try { values[index]?.release?.(); } catch (_) {}
    }
  }
  function assertLive() { if (disposed) throw new Error('PGEI scene adapter is disposed.'); }

  function sync() {
    assertLive();
    const snapshot = core.scene.snapshot(sceneId);
    const renderable = snapshot.entities.filter(entity => entity.visible && entity.geometryId);
    const geometryIds = [...new Set(renderable.map(entity => entity.geometryId))].sort();
    const materialIds = [...new Set(renderable.flatMap(entity => entity.materialIds || []))].sort();
    const assetIds = [...new Set(renderable.flatMap(entity => entity.assetIds || []))].sort();
    const geometrySignatures = geometryIds.map(id => {
      const descriptor = core.geometry.describe(id);
      if (!descriptor) throw new Error('PGEI Geometry Core asset is missing: ' + id);
      return [id, descriptor.revision, descriptor.estimatedBytes];
    });
    const materialSignatures = materialIds.map(id => {
      const descriptor = core.materials.describe(id);
      if (!descriptor) throw new Error('PGEI Material Core asset is missing: ' + id);
      return [id, descriptor.revision];
    });
    const assetSignatures = assetIds.map(id => {
      const descriptor = core.assets.describe(id);
      if (!descriptor) throw new Error('PGEI Asset Core asset is missing: ' + id);
      return [id, descriptor.type, descriptor.estimatedBytes, descriptor.metadata];
    });
    const signature = JSON.stringify([
      snapshot.revision, geometrySignatures, materialSignatures, assetSignatures,
      options.clearColor || snapshot.metadata?.clearColor || null,
      options.lighting || snapshot.metadata?.lighting || null
    ]);
    if (cached && signature === cachedSignature) return cached;

    const temporaryLeases = [];
    const nextAssetLeases = [];
    try {
      for (const id of geometryIds) temporaryLeases.push(core.geometry.retain(id));
      for (const id of materialIds) temporaryLeases.push(core.materials.retain(id));
      for (const id of assetIds) nextAssetLeases.push(core.assets.retain(id));
      const textureMap = new Map();
      textureDescriptors.clear();

      const geometries = geometryIds.map(id => geometryFromCore(core, id));
      const materials = materialIds.map(id => materialFromCore(core, id, textureMap, textureDescriptors, options.resolveTextureAsset));
      const textures = [...textureDescriptors.values()];
      const nodes = snapshot.entities.map(entity => ({
        id: entity.id, name: entity.name, parentId: entity.parentId,
        translation: entity.transform.position, rotation: entity.transform.rotation, scale: entity.transform.scale,
        matrix: entity.localMatrix, worldMatrix: entity.worldMatrix, matrixAuthored: false
      }));
      const geometryLookup = new Map(geometries.map(item => [item.id, item]));
      for (const entity of renderable) {
        const geometry = geometryLookup.get(entity.geometryId);
        if (geometryLookup.has(entity.geometryId) && entity.materialIds.some(id => Object.values(core.materials.describe(id)?.textures || {}).some(binding => binding.texCoord === 0)) && geometry.uvs == null) {
          throw new Error('A material requires TEXCOORD_0 but the assigned geometry has no uv stream: ' + entity.id);
        }
        if (geometry.jointIndices && !entity.components?.skinId) {
          throw new Error('Skinned geometry requires a PGEI skinId component on its scene entity: ' + entity.id);
        }
        if (geometry.uv2s == null && materialIds.some(id => {
          if (!entity.materialIds.includes(id)) return false;
          const material = core.materials.describe(id);
          return Object.values(material.textures || {}).some(binding => binding.texCoord === 1);
        })) {
          throw new Error('A material requires TEXCOORD_1 but the assigned geometry has no uv2 stream: ' + entity.id);
        }
      }
      const sceneMetadata = typeof options.resolveSceneMetadata === 'function'
        ? options.resolveSceneMetadata(snapshot)
        : (snapshot.metadata || {});
      const entities = renderable.map(entity => {
        const components = entity.components || {};
        return {
          id: entity.id,
          geometryId: entity.geometryId,
          materialIds: entity.materialIds,
          matrixWorld: entity.worldMatrix,
          visible: entity.visible,
          castShadow: entity.castShadow,
          receiveShadow: entity.receiveShadow,
          layers: entity.layerMask,
          sourceObjectId: entity.id,
          nodeId: entity.id,
          skinId: components.skinId || null,
          skinPalette: components.skinPalette || null,
          morphWeights: components.morphWeights || []
        };
      });
      const asset = createPStudioGraphicsSceneAsset({
        id: options.assetId || 'pgei.scene.' + sceneId,
        revision: revision + 1,
        geometries, materials, textures, entities, nodes,
        skins: sceneMetadata.skins || options.skins || [],
        animations: sceneMetadata.animations || options.animations || [],
        clearColor: options.clearColor || snapshot.metadata?.clearColor,
        lighting: options.lighting || snapshot.metadata?.lighting,
        metadata: {
          source: 'pstudio-independent-cores',
          sourceSceneId: sceneId,
          sourceSceneRevision: snapshot.revision,
          sourceGeometryRevisions: geometrySignatures,
          sourceMaterialRevisions: materialSignatures
        }
      });
      revision += 1;
      // Scene Asset creation copies vertex streams, material descriptors and RGBA8
      // texture pixels. Geometry/material leases are needed only during conversion;
      // retaining them across frames would prevent safe Inspector updates.
      release(temporaryLeases);
      release(leases);
      leases = nextAssetLeases;
      cached = asset;
      cachedSignature = signature;
      cachedGeometryCount = geometryIds.length;
      syncCount += 1;
      return cached;
    } catch (error) {
      release(temporaryLeases);
      release(nextAssetLeases);
      throw error;
    }
  }

  function dispose() {
    if (disposed) return false;
    release(leases);
    leases = [];
    cached = null;
    textureDescriptors.clear();
    disposed = true;
    return true;
  }
  return Object.freeze({
    kind: 'pstudio-graphics-scene-asset-adapter',
    sync, dispose,
    getState: () => Object.freeze({
      disposed, sceneId, revision, syncCount,
      cachedSignature, leaseCount: leases.length,
      geometryCount: cachedGeometryCount
    })
  });
}
