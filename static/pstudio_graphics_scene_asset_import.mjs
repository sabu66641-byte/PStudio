const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const finite = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError(label + ' must be finite.');
  return number;
};
function safeId(prefix, kind, sourceId) {
  const raw = String(prefix + '.' + kind + '.' + sourceId).replace(/[^a-zA-Z0-9._:/-]/g, '_');
  if (raw.length <= 128 && ID_PATTERN.test(raw)) return raw;
  let hash = 2166136261;
  for (let index = 0; index < raw.length; index += 1) hash = Math.imul(hash ^ raw.charCodeAt(index), 16777619) >>> 0;
  const base = raw.slice(0, 96).replace(/[^a-zA-Z0-9._:/-]/g, '_');
  return base + '.' + hash.toString(16).padStart(8, '0');
}
function mat4Identity() { return IDENTITY.slice(); }
function composeTRS(translation, rotation, scale) {
  const [x, y, z, w] = rotation;
  const [sx, sy, sz] = scale;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    translation[0], translation[1], translation[2], 1
  ];
}
function decomposeMatrix(matrix, label) {
  if ((!Array.isArray(matrix) && !ArrayBuffer.isView(matrix)) || matrix.length !== 16) {
    throw new TypeError(label + ' must be a 4x4 matrix.');
  }
  const m = Array.from(matrix, Number);
  if (!m.every(Number.isFinite) || Math.abs(m[3]) > 1e-6 || Math.abs(m[7]) > 1e-6 ||
      Math.abs(m[11]) > 1e-6 || Math.abs(m[15] - 1) > 1e-6) {
    throw new Error(label + ' is not a finite affine transform.');
  }
  const c0 = [m[0], m[1], m[2]], c1 = [m[4], m[5], m[6]], c2 = [m[8], m[9], m[10]];
  let sx = Math.hypot(...c0), sy = Math.hypot(...c1), sz = Math.hypot(...c2);
  if (sx < 1e-9 || sy < 1e-9 || sz < 1e-9) throw new Error(label + ' contains a zero scale.');
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const determinant = dot(c0, [
    c1[1] * c2[2] - c1[2] * c2[1],
    c1[2] * c2[0] - c1[0] * c2[2],
    c1[0] * c2[1] - c1[1] * c2[0]
  ]);
  if (determinant < 0) sx = -sx;
  const r0 = c0.map(value => value / sx), r1 = c1.map(value => value / sy), r2 = c2.map(value => value / sz);
  if (Math.abs(dot(r0, r1)) > 1e-5 || Math.abs(dot(r0, r2)) > 1e-5 || Math.abs(dot(r1, r2)) > 1e-5) {
    throw new Error(label + ' contains shear and cannot be represented by the PStudio TRS Scene Core.');
  }
  const m00 = r0[0], m01 = r1[0], m02 = r2[0];
  const m10 = r0[1], m11 = r1[1], m12 = r2[1];
  const m20 = r0[2], m21 = r1[2], m22 = r2[2];
  const trace = m00 + m11 + m22;
  let qx, qy, qz, qw;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    qw = 0.25 * s; qx = (m21 - m12) / s; qy = (m02 - m20) / s; qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    qw = (m21 - m12) / s; qx = 0.25 * s; qy = (m01 + m10) / s; qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    qw = (m02 - m20) / s; qx = (m01 + m10) / s; qy = 0.25 * s; qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    qw = (m10 - m01) / s; qx = (m02 + m20) / s; qy = (m12 + m21) / s; qz = 0.25 * s;
  }
  const qLength = Math.hypot(qx, qy, qz, qw);
  const transform = {
    position: [m[12], m[13], m[14]],
    rotation: [qx / qLength, qy / qLength, qz / qLength, qw / qLength],
    scale: [sx, sy, sz]
  };
  const reconstructed = composeTRS(transform.position, transform.rotation, transform.scale);
  if (reconstructed.some((value, index) => Math.abs(value - m[index]) > 2e-5)) {
    throw new Error(label + ' cannot be losslessly decomposed into a PStudio TRS transform.');
  }
  return transform;
}
function textureTransformToMatrix(transform = {}) {
  const offset = transform.offset || [0, 0], scale = transform.scale || [1, 1];
  const rotation = finite(transform.rotation ?? 0, 'Texture rotation');
  const sx = finite(scale[0] ?? 1, 'Texture scale X'), sy = finite(scale[1] ?? 1, 'Texture scale Y');
  const ox = finite(offset[0] ?? 0, 'Texture offset X'), oy = finite(offset[1] ?? 0, 'Texture offset Y');
  const cosine = Math.cos(rotation), sine = Math.sin(rotation);
  return [cosine * sx, -sine * sy, ox, sine * sx, cosine * sy, oy];
}
function registerTexture(core, source, prefix, registered) {
  const id = safeId(prefix, 'texture', source.id);
  const data = source.data;
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
    throw new TypeError('PGEI GLB import requires decoded RGBA8 texture bytes: ' + source.id);
  }
  if (!Number.isSafeInteger(source.width) || source.width < 1 ||
      !Number.isSafeInteger(source.height) || source.height < 1 ||
      data.byteLength !== source.width * source.height * 4) {
    throw new RangeError('PGEI GLB texture dimensions and RGBA8 payload do not match: ' + source.id);
  }
  const format = String(source.format || 'rgba8unorm-srgb');
  if (format !== 'rgba8unorm-srgb' && format !== 'rgba8unorm') throw new TypeError('PGEI GLB texture format is unsupported: ' + source.id);
  const descriptor = {
    id, type: 'texture', domain: 'cpu', estimatedBytes: data.byteLength,
    metadata: { width: source.width, height: source.height, format, sourceTextureId: source.id }
  };
  core.assets.register(descriptor, {
    width: source.width, height: source.height, format,
    data: new Uint8Array(data),
    addressModeU: source.addressModeU || 'repeat',
    addressModeV: source.addressModeV || 'repeat',
    magFilter: source.magFilter || 'linear',
    minFilter: source.minFilter || 'linear',
    anisotropy: source.anisotropy || 1
  });
  registered.textures.push(id);
  return id;
}
function materialToCore(core, source, textureIds, textureDescriptors, prefix, registered) {
  const textures = {};
  if (Number(source.iridescenceFactor || 0) > 0) {
    throw new Error('GLB material uses iridescence, which is not yet represented by the PGEI production material ABI: ' + source.id);
  }
  if (Math.abs(Number(source.clearcoatNormalScale ?? 1) - 1) > 1e-6) {
    // Clearcoat normal scale is now represented by Material Core; this guard
    // protects imported payloads that exceed its supported range.
    if (Number(source.clearcoatNormalScale) < 0 || Number(source.clearcoatNormalScale) > 16) {
      throw new RangeError('GLB clearcoat normal scale is outside the PGEI Material Core range: ' + source.id);
    }
  }
  for (const [slot, textureId] of Object.entries(source.textureIds || {})) {
    if (!textureId) continue;
    if (!textureIds.has(textureId)) throw new Error('GLB material references an unknown texture: ' + textureId);
    const sourceTexture = textureDescriptors.get(textureId) || null;
    const transform = source.textureTransforms?.[slot] || {};
    textures[slot] = {
      assetId: textureIds.get(textureId),
      texCoord: Number(transform.texCoord || 0),
      colorSpace: (sourceTexture?.format || '').includes('srgb') ? 'srgb' : 'linear',
      uvTransform: textureTransformToMatrix(transform),
      sampler: {
        magFilter: sourceTexture?.magFilter || 'linear',
        minFilter: sourceTexture?.minFilter || 'linear',
        wrapU: sourceTexture?.addressModeU === 'clamp-to-edge' ? 'clamp' : sourceTexture?.addressModeU || 'repeat',
        wrapV: sourceTexture?.addressModeV === 'clamp-to-edge' ? 'clamp' : sourceTexture?.addressModeV || 'repeat',
        anisotropy: sourceTexture?.anisotropy || 1
      }
    };
  }
  const id = safeId(prefix, 'material', source.id);
  core.materials.register({
    id,
    model: source.model || 'pbr',
    baseColorFactor: [
      ...(source.baseColor || [1, 1, 1, 1]).slice(0, 3),
      Number(source.baseColor?.[3] ?? 1) * Number(source.opacity ?? 1)
    ],
    metallicFactor: source.metallic ?? 0,
    roughnessFactor: source.roughness ?? 0.7,
    emissiveFactor: source.emissive || [0, 0, 0],
    emissiveStrength: source.emissiveStrength ?? 1,
    normalScale: [source.normalScale ?? 1, source.normalScale ?? 1],
    occlusionStrength: source.occlusionStrength ?? 1,
    alphaMode: String(source.alphaMode || 'opaque').toUpperCase(),
    alphaCutoff: source.alphaCutoff ?? 0.5,
    doubleSided: source.doubleSided === true,
    clearcoatFactor: source.clearcoat ?? 0,
    clearcoatRoughnessFactor: source.clearcoatRoughness ?? 0,
    clearcoatNormalScale: source.clearcoatNormalScale ?? 1,
    transmissionFactor: source.transmission ?? 0,
    thicknessFactor: source.thickness ?? 0,
    ior: source.ior ?? 1.5,
    attenuationColor: source.attenuationColor || [1, 1, 1],
    attenuationDistance: source.attenuationDistance || 1000000,
    specularFactor: source.specularIntensity ?? 1,
    specularColorFactor: source.specularColor || [1, 1, 1],
    sheenColorFactor: source.sheenColor || [0, 0, 0],
    sheenRoughnessFactor: source.sheenRoughness ?? source.sheen ?? 0,
    textures
  });
  registered.materials.push(id);
  return id;
}

/**
 * Imports an immutable PGEI Scene Asset into the independent Scene, Asset,
 * Geometry and Material Cores. Source records are copied and no renderer object
 * crosses this boundary. Registration is transactional: failure removes every
 * newly created record in reverse dependency order.
 */
export function importPStudioGraphicsSceneAsset(core, sceneAsset, options = {}) {
  if (!core?.scene?.createScene || !core?.assets?.register || !core?.geometry?.register || !core?.materials?.register) {
    throw new TypeError('PGEI Scene Asset import requires Scene, Asset, Geometry and Material Cores.');
  }
  if (sceneAsset?.kind !== 'pstudio-graphics-scene-asset') {
    throw new TypeError('A validated PStudio scene asset is required.');
  }
  const unsupported = sceneAsset.metadata?.unsupportedFeatures;
  if (Array.isArray(unsupported) && unsupported.length > 0) {
    const error = new Error('PGEI Scene Asset contains unsupported source features and cannot be imported losslessly.');
    error.code = 'PSTUDIO_PGEI_IMPORT_UNSUPPORTED_FEATURES';
    error.report = Object.freeze(unsupported.map(item => Object.freeze({ ...item })));
    throw error;
  }
  const sceneId = String(options.sceneId || '').trim();
  if (!sceneId) throw new TypeError('PGEI scene import requires a destination sceneId.');
  const prefix = String(options.idPrefix || 'pgei.import.' + sceneId);
  const registered = { textures: [], geometries: [], materials: [], scene: false };
  const textureIds = new Map(), geometryIds = new Map(), materialIds = new Map(), nodeIds = new Map(), entityIds = new Map();
  const sourceTextureMap = new Map((sceneAsset.textures || []).map(texture => [texture.id, texture]));
  try {
    if (core.scene.snapshot) core.scene.snapshot(sceneId) && (() => { throw new Error('Destination PGEI scene already exists: ' + sceneId); })();
  } catch (error) {
    if (String(error?.message || error).includes('not found')) {
      // The destination is absent; proceed with creation.
    } else throw error;
  }
  try {
    for (const texture of sceneAsset.textures || []) {
      textureIds.set(texture.id, registerTexture(core, texture, prefix, registered));
    }
    for (const source of sceneAsset.geometries || []) {
      const id = safeId(prefix, 'geometry', source.id);
      const attributes = {
        position: { data: new Float32Array(source.positions), itemSize: 3 }
      };
      if (source.normals) attributes.normal = { data: new Float32Array(source.normals), itemSize: 3 };
      if (source.uvs) attributes.uv = { data: new Float32Array(source.uvs), itemSize: 2 };
      if (source.uv2s) attributes.uv2 = { data: new Float32Array(source.uv2s), itemSize: 2 };
      if (source.tangents) attributes.tangent = { data: new Float32Array(source.tangents), itemSize: 4 };
      if (source.jointIndices) attributes.joints0 = { data: new Uint16Array(source.jointIndices), itemSize: 4 };
      if (source.jointWeights) attributes.weights0 = { data: new Float32Array(source.jointWeights), itemSize: 4 };
      const morphTargets = (source.morphTargets || []).map((target, index) => {
        const targetAttributes = {};
        if (target.positions) targetAttributes.position = new Float32Array(target.positions);
        if (target.normals) targetAttributes.normal = new Float32Array(target.normals);
        if (!Object.keys(targetAttributes).length) throw new Error('GLB morph target contains no supported attributes: ' + source.id + ':' + index);
        return { name: 'morph.' + index, attributes: targetAttributes };
      });
      core.geometry.register({
        id, topology: 'triangle-list', attributes,
        indices: source.indices ? new (source.indices.constructor)(source.indices) : null,
        groups: Array.isArray(source.groups) && source.groups.length
          ? source.groups.map(group => ({ start: group.start, count: group.count, materialSlot: group.materialIndex }))
          : [{ start: 0, count: source.indices?.length || source.positions.length / 3, materialSlot: 0 }],
        morphTargets, morphTargetsRelative: true
      });
      registered.geometries.push(id);
      geometryIds.set(source.id, id);
    }
    for (const source of sceneAsset.materials || []) {
      const id = materialToCore(core, source, textureIds, sourceTextureMap, prefix, registered);
      materialIds.set(source.id, id);
    }
    const nodes = sceneAsset.nodes || [];
    for (const node of nodes) nodeIds.set(node.id, safeId(prefix, 'node', node.id));
    const sourceSkins = sceneAsset.skins || [];
    const skins = sourceSkins.map(skin => ({
      kind: 'pstudio-skin',
      id: safeId(prefix, 'skin', skin.id),
      joints: skin.joints.map(joint => {
        if (!nodeIds.has(joint)) throw new Error('GLB skin references an unknown node: ' + joint);
        return nodeIds.get(joint);
      }),
      inverseBindMatrices: skin.inverseBindMatrices,
      skeletonRoot: skin.skeletonRoot ? nodeIds.get(skin.skeletonRoot) : null
    }));
    for (let index = 0; index < sourceSkins.length; index += 1) {
      if (sourceSkins[index].skeletonRoot && !skins[index].skeletonRoot) {
        throw new Error('GLB skin references an unknown skeleton root: ' + sourceSkins[index].id);
      }
    }
    const skinIds = new Map(sourceSkins.map((skin, index) => [skin.id, skins[index].id]));
    const animations = (sceneAsset.animations || []).map(animation => ({
      ...animation,
      id: safeId(prefix, 'animation', animation.id),
      tracks: animation.tracks.map(track => {
        if (!nodeIds.has(track.targetId)) throw new Error('GLB animation references an unknown node: ' + track.targetId);
        return { ...track, targetId: nodeIds.get(track.targetId) };
      })
    }));
    const metadata = {
      ...(sceneAsset.metadata || {}),
      clearColor: sceneAsset.clearColor || null,
      lighting: sceneAsset.lighting || {},
      skins, animations,
      sourceAssetId: sceneAsset.id,
      sourceAssetRevision: sceneAsset.revision
    };
    core.scene.createScene({ id: sceneId, name: options.sceneName || sceneAsset.metadata?.name || sceneId, metadata });
    registered.scene = true;
    const pending = nodes.slice();
    const created = new Set();
    while (pending.length) {
      let progressed = false;
      for (let index = pending.length - 1; index >= 0; index -= 1) {
        const node = pending[index];
        if (node.parentId && !created.has(node.parentId)) continue;
        const local = node.matrixAuthored ? decomposeMatrix(node.matrix, 'GLB node matrix ' + node.id) : {
          position: node.translation || [0, 0, 0],
          rotation: node.rotation || [0, 0, 0, 1],
          scale: node.scale || [1, 1, 1]
        };
        core.scene.createEntity({
          id: nodeIds.get(node.id), sceneId,
          name: node.name || node.id,
          parentId: node.parentId ? nodeIds.get(node.parentId) : null,
          transform: local
        });
        created.add(node.id);
        const actualWorld = core.scene.getWorldMatrix(nodeIds.get(node.id));
        if (node.worldMatrix && actualWorld.some((value, matrixIndex) => Math.abs(value - Number(node.worldMatrix[matrixIndex])) > 2e-4)) {
          throw new Error('GLB node transform could not be represented losslessly in PStudio Scene Core: ' + node.id);
        }
        pending.splice(index, 1);
        progressed = true;
      }
      if (!progressed) throw new Error('GLB node hierarchy contains a cycle or missing parent.');
    }
    const nodeWorld = new Map(nodes.map(node => [node.id, node.worldMatrix]));
    for (const source of sceneAsset.entities || []) {
      if (!source.nodeId || !nodeIds.has(source.nodeId)) throw new Error('GLB mesh primitive has no valid owning node: ' + source.id);
      const expectedWorld = nodeWorld.get(source.nodeId);
      if (expectedWorld && source.matrixWorld && expectedWorld.some((value, index) => Math.abs(Number(value) - Number(source.matrixWorld[index])) > 2e-4)) {
        throw new Error('GLB primitive world transform differs from its owning node; refusing to drop a per-primitive transform: ' + source.id);
      }
      const id = safeId(prefix, 'entity', source.id);
      const skinId = source.skinId ? skinIds.get(source.skinId) : null;
      if (source.skinId && !skinId) throw new Error('GLB primitive references an unknown skin: ' + source.id);
      const geometryId = geometryIds.get(source.geometryId);
      if (!geometryId) throw new Error('GLB primitive references an unknown geometry: ' + source.id);
      const materialIdsForEntity = (source.materialIds || (source.materialId ? [source.materialId] : [])).map(materialId => {
        if (!materialIds.has(materialId)) throw new Error('GLB primitive references an unknown material: ' + materialId);
        return materialIds.get(materialId);
      });
      if (!materialIdsForEntity.length) throw new Error('GLB primitive has no material assignment: ' + source.id);
      core.scene.createEntity({
        id, sceneId, parentId: nodeIds.get(source.nodeId),
        geometryId,
        materialIds: materialIdsForEntity,
        visible: source.visible !== false,
        castShadow: source.castShadow === true,
        receiveShadow: source.receiveShadow !== false,
        layerMask: source.layers ?? 0xffffffff,
        components: {
          ...(skinId ? { skinId } : {}),
          ...(source.skinPalette ? { skinPalette: source.skinPalette } : {}),
          morphWeights: source.morphWeights || []
        }
      });
      entityIds.set(source.id, id);
    }
    return Object.freeze({
      sceneId,
      entityIds: Object.freeze(Object.fromEntries(entityIds)),
      geometryIds: Object.freeze(Object.fromEntries(geometryIds)),
      materialIds: Object.freeze(Object.fromEntries(materialIds)),
      textureIds: Object.freeze(Object.fromEntries(textureIds)),
      entityCount: entityIds.size,
      nodeCount: nodes.length,
      geometryCount: geometryIds.size,
      materialCount: materialIds.size,
      textureCount: textureIds.size,
      sceneRevision: core.scene.snapshot(sceneId).revision
    });
  } catch (error) {
    if (registered.scene) {
      try { core.scene.removeScene(sceneId, { recursive: true }); } catch (_) {}
    }
    for (let index = registered.materials.length - 1; index >= 0; index -= 1) {
      try { core.materials.remove(registered.materials[index], { force: true }); } catch (_) {}
    }
    for (let index = registered.geometries.length - 1; index >= 0; index -= 1) {
      try { core.geometry.remove(registered.geometries[index], { force: true }); } catch (_) {}
    }
    for (let index = registered.textures.length - 1; index >= 0; index -= 1) {
      try { core.assets.remove(registered.textures[index], { force: true }); } catch (_) {}
    }
    throw error;
  }
}
