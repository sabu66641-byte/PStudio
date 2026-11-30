const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const MATERIAL_MAPS = Object.freeze([
  ["map", "baseColor"], ["metalnessMap", "metalness"], ["roughnessMap", "roughness"],
  ["normalMap", "normal"], ["aoMap", "occlusion"], ["emissiveMap", "emissive"], ["alphaMap", "alpha"],
  ["clearcoatMap", "clearcoat"], ["clearcoatRoughnessMap", "clearcoatRoughness"],
  ["clearcoatNormalMap", "clearcoatNormal"], ["transmissionMap", "transmission"],
  ["thicknessMap", "thickness"], ["sheenColorMap", "sheenColor"],
  ["sheenRoughnessMap", "sheenRoughness"], ["specularIntensityMap", "specular"],
  ["specularColorMap", "specularColor"], ["iridescenceMap", "iridescence"],
  ["iridescenceThicknessMap", "iridescenceThickness"]
]);

function assertId(value, label) {
  const id = String(value || "").trim();
  if (!ID.test(id)) throw new TypeError(label + " must be a stable 1–128 character identifier.");
  return id;
}
function tuple(value, keys, fallback) {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return Array.from(value, Number);
  if (value && typeof value === "object") return keys.map((key, index) => Number(value[key] ?? fallback[index]));
  return [...fallback];
}
function finiteTuple(value, length, fallback, label) {
  const result = value == null ? [...fallback] : Array.from(value);
  if (result.length !== length || result.some(item => !Number.isFinite(Number(item)))) {
    throw new TypeError("Legacy " + label + " must contain " + length + " finite numbers.");
  }
  return result.map(Number);
}
function legacyId(prefix, source, index) {
  const suffix = String(source?.uuid || source?.id || index).replace(/[^a-zA-Z0-9._:/-]/g, "_");
  return prefix + ":" + suffix;
}
function extractAttribute(attribute, name) {
  if (!attribute) return null;
  const itemSize = Number(attribute.itemSize);
  if (!Number.isSafeInteger(itemSize) || itemSize < 1 || itemSize > 4) throw new TypeError("Unsupported legacy geometry attribute itemSize: " + name);
  let source = attribute.array || attribute.data?.array;
  if (!ArrayBuffer.isView(source) || source instanceof DataView) throw new TypeError("Legacy geometry attribute has no typed-array storage: " + name);
  const count = Number(attribute.count ?? (attribute.data?.stride ? source.length / attribute.data.stride : source.length / itemSize));
  let data;
  let normalized = attribute.normalized === true;
  if (attribute.isInterleavedBufferAttribute === true) {
    const stride = Number(attribute.data?.stride), offset = Number(attribute.offset);
    if (!Number.isSafeInteger(stride) || stride < itemSize || !Number.isSafeInteger(offset) || offset < 0 || offset + itemSize > stride) {
      throw new TypeError("Legacy interleaved attribute layout is invalid: " + name);
    }
    const Ctor = source.constructor;
    data = new Ctor(count * itemSize);
    for (let vertex = 0; vertex < count; vertex += 1) {
      for (let component = 0; component < itemSize; component += 1) data[vertex * itemSize + component] = source[vertex * stride + offset + component];
    }
  } else {
    data = new source.constructor(source);
  }
  if (data instanceof Float64Array) { data = new Float32Array(data); normalized = false; }
  if (name === "position" && !(data instanceof Float32Array)) { data = new Float32Array(data); normalized = false; }
  if (name === "color" && itemSize === 3 && !(data instanceof Float32Array)) {
    const converted = new Float32Array(data.length);
    const scale = attribute.normalized === true ? (data instanceof Uint8Array || data instanceof Uint8ClampedArray ? 1 / 255 : data instanceof Uint16Array ? 1 / 65535 : 1) : 1;
    for (let i = 0; i < data.length; i += 1) converted[i] = data[i] * scale;
    data = converted;
    normalized = false;
  }
  return { data, itemSize, normalized };
}
function extractGeometry(geometry, id) {
  const sourceAttributes = geometry?.attributes || {};
  const names = ["position", "normal", "tangent", "uv", "uv1", "uv2", "color", "skinIndex", "skinWeight"];
  const attributes = Object.create(null);
  for (const name of names) {
    const attribute = sourceAttributes[name];
    if (!attribute) continue;
    const semantic = name === "uv1" ? "uv2" : name === "skinIndex" ? "joints0" : name === "skinWeight" ? "weights0" : name;
    attributes[semantic] = extractAttribute(attribute, semantic);
  }
  if (!attributes.position) throw new TypeError("Legacy mesh geometry has no position attribute.");
  let indices = geometry.index?.array || geometry.index || null;
  if (indices != null) {
    if (!ArrayBuffer.isView(indices) || indices instanceof DataView) throw new TypeError("Legacy geometry index has no typed-array storage.");
    if (indices instanceof Uint8Array || indices instanceof Uint8ClampedArray) indices = new Uint16Array(indices);
    else indices = new indices.constructor(indices);
    if (!(indices instanceof Uint16Array) && !(indices instanceof Uint32Array)) indices = new Uint32Array(indices);
  }
  const elementCount = indices ? indices.length : attributes.position.data.length / attributes.position.itemSize;
  const drawStart = Math.max(0, Math.floor(Number(geometry.drawRange?.start) || 0));
  const rawCount = Number(geometry.drawRange?.count);
  const drawCount = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : elementCount - drawStart;
  const groups = Array.isArray(geometry.groups) && geometry.groups.length
    ? geometry.groups.map(group => ({ start: Math.floor(Number(group.start)), count: Math.floor(Number(group.count)), materialSlot: Math.floor(Number(group.materialIndex ?? 0)) }))
    : null;
  const morphTargets = [];
  const morphAttributes = geometry.morphAttributes || {};
  const morphCount = Math.max(0, ...Object.values(morphAttributes).map(values => Array.isArray(values) ? values.length : 0));
  for (let index = 0; index < morphCount; index += 1) {
    const target = { name: "morph." + index, attributes: {} };
    for (const [sourceName, semantic] of [["position", "position"], ["normal", "normal"], ["tangent", "tangent"]]) {
      const attribute = morphAttributes[sourceName]?.[index];
      if (attribute) target.attributes[semantic] = extractAttribute(attribute, "morph " + semantic).data;
    }
    morphTargets.push(target);
  }
  return {
    id, topology: "triangle-list", attributes, indices,
    drawRange: { start: drawStart, count: Math.min(drawCount, Math.max(0, elementCount - drawStart)) },
    groups, morphTargets, morphTargetsRelative: geometry.morphTargetsRelative === true
  };
}
function color(value, fallback) {
  const rgb = tuple(value, ["r", "g", "b"], fallback);
  return rgb.length >= 3 && rgb.slice(0, 3).every(Number.isFinite) ? rgb.slice(0, 3) : [...fallback];
}
function filterName(value) {
  // Three.js numeric constants: NearestFilter=1003; linear and mipmapped-linear variants use linear sampling.
  return [1003, 1004, 1005].includes(Number(value)) ? "nearest" : "linear";
}
function wrapName(value) {
  // Three.js numeric constants: Repeat=1000, ClampToEdge=1001, MirroredRepeat=1002.
  const number = Number(value);
  return number === 1000 ? "repeat" : number === 1002 ? "mirror-repeat" : "clamp";
}
function textureSampler(texture) {
  return {
    magFilter: filterName(texture.magFilter),
    minFilter: filterName(texture.minFilter),
    wrapU: wrapName(texture.wrapS),
    wrapV: wrapName(texture.wrapT),
    anisotropy: Math.max(1, Math.min(16, Number(texture.anisotropy) || 1))
  };
}
function textureColorSpace(texture, slot) {
  const value = String(texture.colorSpace || "").toLowerCase();
  if (value.includes("srgb")) return "srgb";
  if (value.includes("linear")) return "linear";
  return ["baseColor", "emissive", "sheenColor", "specularColor"].includes(slot) ? "srgb" : "linear";
}
function legacyMaterialModel(material) {
  if (material?.isMeshBasicMaterial) return "unlit";
  if (material?.isMeshToonMaterial) return "toon";
  if (material?.isMeshStandardMaterial || material?.isMeshPhysicalMaterial) return "pbr";
  throw new TypeError("Legacy material type is not supported by the PGEI importer: " + String(material?.type || "unknown"));
}

/**
 * One-way, opt-in compatibility importer from a Three.js-like Scene object into
 * PStudio-owned Scene/Geometry/Material/Asset cores. It never stores legacy
 * Object3D, BufferGeometry, Material or Texture instances. Texture decoding is
 * injected because pixel extraction/transcoding must be explicit and lossless.
 */
export async function importPStudioLegacyScene(core, sourceScene, options = {}) {
  if (!core?.scene || !core?.geometry || !core?.materials || !core?.assets) {
    throw new TypeError("A composed PStudio Graphics Core is required.");
  }
  if (!sourceScene || !Array.isArray(sourceScene.children)) throw new TypeError("A legacy Scene-like root with children is required.");
  const sceneId = assertId(options.sceneId || "imported.scene", "PStudio scene id");
  const prefix = "legacy:" + sceneId;
  const textureImporter = options.textureImporter;
  const created = { geometries: [], materials: [], assets: [] };
  const entityIds = [];
  const geometryIds = new Map();
  const materialIds = new Map();
  const textureIds = new WeakMap();
  let index = 0;
  let sceneCreated = false;

  async function importTexture(texture, slot) {
    if (!texture || typeof texture !== "object") throw new TypeError("Legacy material texture slot " + slot + " is invalid.");
    if (textureIds.has(texture)) return textureIds.get(texture);
    if (typeof textureImporter !== "function") throw new Error("Legacy texture " + String(texture.uuid || slot) + " requires an injected PGEI textureImporter; texture data will not be silently dropped.");
    const id = legacyId(prefix + ":texture", texture, created.assets.length);
    const imported = await textureImporter(texture, Object.freeze({ id, slot, colorSpace: textureColorSpace(texture, slot), sampler: textureSampler(texture) }));
    if (!imported || imported.value == null || !imported.descriptor) throw new Error("PGEI textureImporter must return { descriptor, value } for " + id + ".");
    if (imported.value === texture || imported.value?.isTexture || imported.value?.isMaterial || imported.value?.isObject3D) {
      throw new TypeError("PGEI textureImporter must return owned pixel/encoded data, not a Three.js object.");
    }
    const descriptor = {
      ...imported.descriptor, id, type: "texture",
      domain: imported.descriptor.domain === "gpu" ? "gpu" : "cpu"
    };
    core.assets.register(descriptor, imported.value, { dispose: imported.dispose });
    created.assets.push(id);
    textureIds.set(texture, id);
    return id;
  }
  async function importMaterial(material) {
    if (!material || typeof material !== "object") throw new TypeError("Legacy mesh material is missing.");
    if (materialIds.has(material)) return materialIds.get(material);
    const id = legacyId(prefix + ":material", material, created.materials.length);
    const model = legacyMaterialModel(material);
    if (Number(material.side) === 1) throw new TypeError("PGEI importer does not yet support legacy BackSide-only materials.");
    const textures = Object.create(null);
    for (const [sourceKey, slot] of MATERIAL_MAPS) {
      const texture = material[sourceKey];
      if (texture) {
        const assetId = await importTexture(texture, slot);
        textures[slot] = {
          assetId, colorSpace: textureColorSpace(texture, slot),
          sampler: textureSampler(texture), texCoord: 0
        };
      }
    }
    const opacity = Number.isFinite(Number(material.opacity)) ? Number(material.opacity) : 1;
    const emissive = color(material.emissive, [0, 0, 0]);
    const base = color(material.color, [1, 1, 1]);
    const pbr = {
      id, name: String(material.name || id), model,
      baseColorFactor: [base[0], base[1], base[2], opacity],
      metallicFactor: Number.isFinite(Number(material.metalness)) ? Number(material.metalness) : 0,
      roughnessFactor: Number.isFinite(Number(material.roughness))
        ? Number(material.roughness)
        : Math.sqrt(2 / (Math.max(0, Number(material.shininess) || 30) + 2)),
      emissiveFactor: emissive,
      emissiveStrength: Number.isFinite(Number(material.emissiveIntensity)) ? Number(material.emissiveIntensity) : 1,
      normalScale: tuple(material.normalScale, ["x", "y"], [1, 1]),
      alphaMode: material.transparent === true ? "BLEND" : Number(material.alphaTest) > 0 ? "MASK" : "OPAQUE",
      alphaCutoff: Number(material.alphaTest) > 0 ? Number(material.alphaTest) : 0.5,
      doubleSided: Number(material.side) === 2,
      clearcoatFactor: Number(material.clearcoat) || 0,
      clearcoatRoughnessFactor: Number(material.clearcoatRoughness) || 0,
      transmissionFactor: Number(material.transmission) || 0,
      thicknessFactor: Number(material.thickness) || 0,
      ior: Number(material.ior) || 1.5,
      attenuationColor: color(material.attenuationColor, [1, 1, 1]),
      attenuationDistance: Number(material.attenuationDistance) > 0 ? Number(material.attenuationDistance) : 1000000,
      specularFactor: Number.isFinite(Number(material.specularIntensity)) ? Number(material.specularIntensity) : 1,
      specularColorFactor: color(material.specularColor, [1, 1, 1]),
      sheenColorFactor: color(material.sheenColor, [0, 0, 0]),
      sheenRoughnessFactor: Number(material.sheenRoughness) || 0,
      iridescenceFactor: Number(material.iridescence) || 0,
      iridescenceIor: Number(material.iridescenceIOR) || 1.3,
      iridescenceThicknessRange: Array.isArray(material.iridescenceThicknessRange) ? material.iridescenceThicknessRange : [100, 400],
      textures,
      extensions: { sourceMaterialType: String(material.type || "unknown") }
    };
    core.materials.register(pbr);
    created.materials.push(id);
    materialIds.set(material, id);
    return id;
  }
  function transformFor(object) {
    return {
      position: finiteTuple(tuple(object.position, ["x", "y", "z"], [0, 0, 0]), 3, [0, 0, 0], "position"),
      rotation: finiteTuple(tuple(object.quaternion, ["x", "y", "z", "w"], [0, 0, 0, 1]), 4, [0, 0, 0, 1], "rotation"),
      scale: finiteTuple(tuple(object.scale, ["x", "y", "z"], [1, 1, 1]), 3, [1, 1, 1], "scale")
    };
  }
  async function visit(object, parentId = null) {
    if (!object || typeof object !== "object") return;
    const currentIndex = index++;
    if (object.matrixAutoUpdate === false && object.matrix?.elements) {
      throw new TypeError("Legacy objects with manually-authored matrices require an explicit matrix decomposition adapter.");
    }
    if (object.isSkinnedMesh || object.isInstancedMesh || object.isPoints || object.isLine || object.isLineSegments) {
      throw new TypeError("Unsupported legacy renderable type in PGEI scene import: " + String(object.type || "unknown"));
    }
    const id = legacyId(prefix + ":entity", object, currentIndex);
    let geometryId = null, materialIdsForEntity = [];
    if (object.isMesh || (object.geometry && object.material)) {
      const geometry = object.geometry;
      if (!geometryIds.has(geometry)) {
        const nextGeometryId = legacyId(prefix + ":geometry", geometry, created.geometries.length);
        core.geometry.register(extractGeometry(geometry, nextGeometryId));
        geometryIds.set(geometry, nextGeometryId);
        created.geometries.push(nextGeometryId);
      }
      geometryId = geometryIds.get(geometry);
      const sourceMaterials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of sourceMaterials) materialIdsForEntity.push(await importMaterial(material));
    }
    const components = Object.create(null);
    if (object.isPerspectiveCamera || object.isOrthographicCamera) {
      components.camera = Object.freeze({
        projection: object.isOrthographicCamera ? "orthographic" : "perspective",
        near: Number(object.near) || 0.1, far: Number(object.far) || 1000,
        fov: Number(object.fov) || 50, zoom: Number(object.zoom) || 1,
        left: Number(object.left) || -1, right: Number(object.right) || 1,
        top: Number(object.top) || 1, bottom: Number(object.bottom) || -1
      });
    }
    if (object.isLight) {
      components.light = Object.freeze({
        type: String(object.type || "Light"),
        color: color(object.color, [1, 1, 1]),
        intensity: Number(object.intensity) || 0,
        distance: Number(object.distance) || 0,
        decay: Number(object.decay) || 0,
        angle: Number(object.angle) || 0,
        penumbra: Number(object.penumbra) || 0
      });
    }
    const legacyData = {
      type: String(object.type || "Object3D"),
      renderOrder: Number(object.renderOrder) || 0,
      frustumCulled: object.frustumCulled !== false
    };
    core.scene.createEntity({
      id, sceneId, name: String(object.name || object.type || id), parentId,
      transform: transformFor(object), visible: object.visible !== false,
      layerMask: Number(object.layers?.mask ?? 0xffffffff) >>> 0,
      castShadow: object.castShadow === true, receiveShadow: object.receiveShadow !== false,
      geometryId, materialIds: materialIdsForEntity,
      components: { ...components, legacy: legacyData }
    });
    entityIds.push(id);
    if (Array.isArray(object.children)) {
      for (const child of object.children) await visit(child, id);
    }
  }

  try {
    core.scene.createScene({ id: sceneId, name: String(sourceScene.name || sceneId), metadata: { source: "legacy-three-compatible-import", sourceVersion: String(options.sourceVersion || "unknown") } });
    sceneCreated = true;
    for (const child of sourceScene.children) await visit(child, null);
    return Object.freeze({
      sceneId,
      entityIds: Object.freeze(entityIds),
      geometryIds: Object.freeze(created.geometries),
      materialIds: Object.freeze(created.materials),
      assetIds: Object.freeze(created.assets),
      entityCount: entityIds.length
    });
  } catch (error) {
    if (sceneCreated) {
      try { core.scene.removeScene(sceneId, { recursive: true }); } catch (_) {}
    }
    for (let i = created.materials.length - 1; i >= 0; i -= 1) {
      try { core.materials.remove(created.materials[i], { force: true }); } catch (_) {}
    }
    for (let i = created.geometries.length - 1; i >= 0; i -= 1) {
      try { core.geometry.remove(created.geometries[i], { force: true }); } catch (_) {}
    }
    for (let i = created.assets.length - 1; i >= 0; i -= 1) {
      try { core.assets.remove(created.assets[i], { force: true, reason: "legacy-import-rollback" }); } catch (_) {}
    }
    throw error;
  }
}
