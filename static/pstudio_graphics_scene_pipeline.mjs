function releaseAll(leases) {
  for (let i = leases.length - 1; i >= 0; i -= 1) {
    try { leases[i].release(); } catch (_) {}
  }
}

/**
 * Resolves the PStudio-owned Scene graph into a validated, leased draw list.
 * It deliberately produces backend-neutral packets; a renderer adapter decides
 * how to bind buffers, textures and pipelines for its concrete graphics API.
 */
export function buildPStudioSceneDrawList(core, sceneId, options = {}) {
  if (!core?.scene || !core?.geometry || !core?.materials || !core?.assets) {
    throw new TypeError("A composed PStudio Graphics Core with Scene, Geometry, Material and Asset cores is required.");
  }
  const snapshot = core.scene.snapshot(sceneId);
  const leases = [];
  const draws = [];
  let released = false;
  try {
    const layerMask = options.layerMask == null ? 0xffffffff : Number(options.layerMask);
    if (!Number.isSafeInteger(layerMask) || layerMask < 0 || layerMask > 0xffffffff) throw new RangeError("Scene draw-list layerMask must be a uint32.");
    for (const entity of snapshot.entities) {
      if (!entity.visible || !entity.geometryId) continue;
      if ((entity.layerMask & layerMask) === 0) continue;
      if (typeof options.filterEntity === "function" && options.filterEntity(entity) === false) continue;

      const geometryLease = core.geometry.retain(entity.geometryId);
      leases.push(geometryLease);
      const geometry = geometryLease.descriptor;
      if (!geometry || geometry.id !== entity.geometryId) throw new Error("Scene entity " + entity.id + " references unavailable geometry.");

      if (!Array.isArray(entity.materialIds) || entity.materialIds.length === 0) {
        throw new Error("Renderable entity " + entity.id + " has no PStudio material assignments.");
      }
      const materialDescriptors = [];
      const materialLeases = [];
      for (const materialId of entity.materialIds) {
        const lease = core.materials.retain(materialId);
        leases.push(lease);
        materialLeases.push(lease);
        materialDescriptors.push(lease.descriptor);
      }
      let maxMaterialSlot = 0;
      const groupBindings = geometry.groups.map(group => {
        maxMaterialSlot = Math.max(maxMaterialSlot, group.materialSlot);
        const material = materialDescriptors[group.materialSlot];
        if (!material) throw new Error("Geometry " + geometry.id + " group references missing material slot " + group.materialSlot + ".");
        return Object.freeze({ start: group.start, count: group.count, materialSlot: group.materialSlot, material });
      });
      if (maxMaterialSlot >= materialDescriptors.length) throw new Error("Renderable entity " + entity.id + " does not provide all geometry material slots.");

      const assetLeases = [];
      for (const assetId of entity.assetIds) {
        const lease = core.assets.retain(assetId);
        leases.push(lease);
        assetLeases.push(lease);
      }
      const gpuGeometryLease = core.geometryUploader?.retain(entity.geometryId, geometry.revision) || null;
      if (gpuGeometryLease) leases.push(gpuGeometryLease);
      const gpuGeometry = gpuGeometryLease?.value || null;
      if (options.requireGpuUploads === true && !gpuGeometry) {
        throw new Error("Geometry " + geometry.id + " has not been uploaded to the active PGEI GPU resource backend.");
      }
      draws.push(Object.freeze({
        entityId: entity.id,
        name: entity.name,
        geometryId: geometry.id,
        geometryRevision: geometry.revision,
        geometry,
        gpuGeometry,
        worldMatrix: entity.worldMatrix,
        layerMask: entity.layerMask,
        castShadow: entity.castShadow,
        receiveShadow: entity.receiveShadow,
        materialIds: entity.materialIds,
        materials: Object.freeze(materialDescriptors),
        materialUniforms: Object.freeze(materialDescriptors.map(material => core.materials.packUniforms(material.id))),
        groups: Object.freeze(groupBindings),
        assetIds: entity.assetIds
      }));
    }
    const drawList = {
      kind: "pstudio-scene-draw-list",
      sceneId: snapshot.id,
      sceneName: snapshot.name,
      sceneRevision: snapshot.revision,
      drawCount: draws.length,
      draws: Object.freeze(draws),
      release() {
        if (released) return false;
        released = true;
        releaseAll(leases);
        return true;
      },
      get released() { return released; }
    };
    return Object.freeze(drawList);
  } catch (error) {
    releaseAll(leases);
    throw error;
  }
}

/**
 * Submits a leased scene draw list through the PStudio Renderer Core.
 * The caller keeps the returned lease until the backend has finished consuming it.
 * No production canvas or legacy renderer is changed by this helper.
 */
export function submitPStudioScene(core, sceneId, input = {}) {
  if (!core?.renderer || typeof core.renderer.submit !== "function") throw new TypeError("PStudio Graphics Core Renderer is required.");
  const drawList = buildPStudioSceneDrawList(core, sceneId, input);
  let accepted = false;
  try {
    accepted = core.renderer.submit({
      ...input,
      scene: Object.freeze({ id: drawList.sceneId, revision: drawList.sceneRevision, drawCount: drawList.drawCount }),
      metadata: Object.freeze({ ...(input.metadata || {}), pstudioSceneDrawList: drawList })
    }) === true;
    if (!accepted) drawList.release();
    return Object.freeze({
      accepted,
      drawList: accepted ? drawList : null,
      release: () => drawList.release()
    });
  } catch (error) {
    drawList.release();
    throw error;
  }
}
