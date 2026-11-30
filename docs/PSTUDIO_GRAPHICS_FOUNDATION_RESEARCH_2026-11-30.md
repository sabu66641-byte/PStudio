# PStudio Independent Graphics Engine — Research & Foundation Decisions
**Date:** 2026-11-30 · **Reference:** PR #138 / \`b0ef806d29fd0bf850c53b13685def6ae758ae1f\`  
**Visual identity:** Reality 55 : Anime 45 · **Protected:** 2026-11-24 sky and current GENESIS/water behavior

This is an engineering translation of high-end real-time rendering research, not a claim that the current PStudio renderer already matches those systems.

## Research conclusions applied to PStudio

**Virtualized geometry (Nanite).** Treat detail as a hierarchy of screen-space-visible clusters, not a raw polygon count. Build PStudio mesh clusters with geometric error, bounds, material section and compressed data; select by projected error, then frustum/occlusion, then stream only needed clusters. Existing world LOD/chunk APIs are a foundation, not a complete GPU-driven meshlet renderer. Streaming pools need budgets and thrash/overflow telemetry.

**Hybrid GI and reflections (Lumen).** Screen traces give inexpensive local detail but need a more reliable fallback. PStudio should combine SH probes with visibility/relocation/confidence, a world-space radiance/surface cache and screen-space high-frequency detail. Optional hardware ray tracing may improve supported platforms, but browser WebGPU cannot be assumed to expose a portable RT path; SDF/voxel/probe fallback is required.

**Temporal reconstruction (TSR).** Reduced internal resolution only works when history is reconstructed correctly. PStudio needs motion vectors, jittered/unjittered matrices, depth/normals, reactive masks, disocclusion rejection, neighborhood clipping, exposure/history confidence and temporal stability tests before temporal upscale or dynamic resolution is promoted.

**Many-light sampling (clustered shading/ReSTIR).** Cluster assignment is the first stage, not the final solution. Stable light overflow accounting and material/visibility integration come before temporal/spatial reservoir reuse. ReSTIR-like sampling must not be represented as a simple light-count optimization.

**Asset and GPU-format capability.** glTF supports external buffers and extension-defined geometry/material/texture features. WebGPU's BC, ETC2, ASTC and timestamp-query capabilities are optional and must be queried. PStudio needs separate parse/decode/semantic/upload stages, offline/versioned codecs and format fallbacks.

## PR #138 current-state audit

| Area | Existing base | Remaining production gap |
|---|---|---|
| Renderer ownership | PStudio contracts, native Scene/Asset Core, editor bridge, direct WebGPU scene renderer and new Three.js-free production session | Existing full game-engine production entry still requires Three.js Scene/Camera; website and package still load Three.js/GLTFLoader |
| Geometry | BVH, instancing, world LOD and streaming APIs | No complete PStudio meshlet/cluster visibility pipeline with GPU culling/occlusion and production executor |
| Assets | GLB + JSON glTF loader, sparse accessors, caller-controlled URI resolver for external buffers/images, codec adapter seams | Offline/versioned vendored Draco/Basis/Meshopt distributions remain; resolver policy and fetch lifecycle belong to the host application |
| Materials | PBR, toon/unlit, clearcoat, sheen, specular, transmission/volume slots | Anisotropy, iridescence, dispersion, diffuse transmission; extension texture-array mip/format validation |
| Animation | Animation sampling and GPU vertex skinning | GPU morph-target path and full GPU-resident palette pipeline need completion/validation |
| GI | SH-probe diffusion and depth-aware screen-space approximation | Not visibility-complete multi-bounce GI; add visibility, relocation, cache invalidation and temporal confidence |
| Water | Fresnel/Beer–Lambert helpers, planar reflection and water graph | Refraction remains screen-space UV displacement/absorption, not validated physical scene refraction |
| Temporal | Render Graph/history helpers | No demonstrated motion-vector-driven TAA/temporal upscale in independent production path |
| PVCS | Separated metrics, reversible frame-budget override and A/B runners | Production candidate calibration/registry and evidence-backed actuation remain |
| Native | C++17 runtime contracts and platform compile jobs | Compile is not proof of actual rendering, compute, RT, image parity or device performance |



## External glTF resource loading update

The PStudio-native glTF entry point accepts either a GLB byte container or a JSON glTF document/string. External buffer and image URIs are resolved only through the host-provided `resolveUri(uri, context)` callback; the loader does not perform implicit network access. The resolver receives a resource kind and index, and must return an ArrayBuffer or typed-array view. This supports browser, desktop, offline, sandboxed and authenticated asset systems without coupling the renderer to Three.js or a particular fetch policy. Meshopt and Draco bufferView decoding now consume any resolved glTF buffer index, not only GLB BIN buffer zero.

## Ordered implementation path

1. Asset residency: glTF JSON/GLB, URI resolver, Worker decoding, offline codecs, content hashes, semantic mip chains, bounded CPU/GPU cache and async uploads.
2. Visibility: cluster hierarchy, projected-error LOD, frustum culling, hierarchical Z/occlusion, visible cluster buffers and indirect draw, with overflow safeguards.
3. Shading: energy-consistent GGX/Smith/Schlick PBR, correct tangent frames, complete material extensions and authored material scenes.
4. Lighting: clustered light lists, stable cascaded shadows, HDR IBL, diffuse convolution, roughness-indexed GGX prefilter mips and BRDF integration.
5. GI: visible/relocated SH probes, radiance cache, screen-space detail supplement, temporal reuse/rejection, optional software RT.
6. Water/reflection: planar + screen-space + environment fallback; depth-aware refraction and absorption; preserve the shrine river identity.
7. Environment: keep GENESIS and Nov-24 sky snapshot; connect atmosphere, clouds, sky IBL and fog through one normalized environment state.
8. Temporal: motion vectors, jitter, TAA, disocclusion, reactive masks, history confidence and only then temporal upscale/dynamic resolution.
9. PVCS: separately measure CPU execution/submission, GPU execution, async and estimated memory; only reversible cadence/precision/cache/streaming/render-scale controls.
10. Cutover: migrate editor/gameplay/scene/assets in vertical slices; same-scene captures; one-step rollback; remove Three.js only after every production entry and asset path is PStudio-owned.

## Patch in this foundation slice

Regular WebGPU material textures now have asset-time mip chains:
- sRGB colors are filtered in linear light with alpha-aware weighting.
- Tangent-space normal mips are averaged as vectors and renormalized.
- Odd dimensions use area weighting so edge texels are retained.
- Mips are computed at asset construction, not per render frame, then all levels are uploaded to WebGPU. Mip level zero shares the asset-owned base image to avoid a duplicate full-resolution CPU allocation.
- Samplers use the actual mip range and preserve glTF mip filter choices. Anisotropy 8 is requested only when mag/min/mip filters are all linear; the implementation clamps to hardware support.
- Default mip-chain memory budget is 512 MiB and can be explicitly overridden; glTF textures whose sampler does not request mip filtering remain non-mipmapped.

The packed extension texture array now allocates and uploads semantic mip chains as well: clearcoat normal maps are renormalized, sheen/specular color maps filter in linear light, and scalar/data maps remain linear data. Unused array layers are not uploaded. A glTF image referenced as both a normal map and another slot is intentionally uploaded as distinct mip-semantic variants; color-space equality alone is not enough to share mip data.

## Non-negotiable preservation and promotion gates

- Do not change, replace or regenerate the 2026-11-24 sky, GENESIS transitions, water reflection composition, shrine layout, lighting defaults or quality presets as a side effect.
- Keep Reality 55 : Anime 45 as whole-image art direction, not a numeric shader blend.
- Never promote by disabling effects to make a benchmark look faster.
- Keep the legacy renderer until the independent renderer passes same-scene image, temporal, resource, compatibility and rollback gates.
- Fake-device tests, static checks and native compile jobs do not prove browser/GPU image quality or hardware performance.

Promotion evidence must include: exact matching scene/camera/time/environment/exposure/output size; linear-light image comparison and perceptual review; motion/disocclusion/flicker sequences; fresh GPU timestamps separated from CPU submission; p50/p95/p99 timing; resource estimates separated from hardware VRAM; capability matrix; and verified rollback.

## Primary references

- Epic: [Nanite Virtualized Geometry](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-virtualized-geometry-in-unreal-engine), [Nanite Technical Details](https://dev.epicgames.com/documentation/en-us/unreal-engine/nanite-technical-details)
- Epic: [Lumen GI and Reflections](https://dev.epicgames.com/documentation/unreal-engine/lumen-global-illumination-and-reflections-in-unreal-engine), [Lumen Technical Details](https://dev.epicgames.com/documentation/en-us/unreal-engine/lumen-technical-details)
- Epic: [Temporal Super Resolution](https://dev.epicgames.com/documentation/unreal-engine/temporal-super-resolution-in-unreal-engine)
- NVIDIA: [RTXDI / ReSTIR SDK](https://github.com/NVIDIA-RTX/RTXDI)
- W3C: [WebGPU Candidate Recommendation Draft, 2026-05-12](https://www.w3.org/TR/2026/CRD-webgpu-20260512/)
- Khronos: [glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html), [extension registry](https://github.com/KhronosGroup/glTF/blob/main/extensions/README.md), [Meshopt compression](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_meshopt_compression/README.md)


## PGEI production session integration (2026-11-30)

A Three.js-free vertical slice now connects the PStudio-owned Scene Core and Asset Core to the direct PGEI WebGPU scene renderer:

- \`static/pstudio_graphics_production_runtime.mjs\` owns the direct PGEI scene adapter lifecycle, explicit camera view matrices, frame construction, resize, GPU metrics, device-loss reporting and rollback notification. It accepts only a PStudio scene asset and a PGEI view descriptor; it does not accept a Three.js Scene or Camera.
- \`static/pstudio_graphics_production_session.mjs\` composes that runtime with \`pstudio_graphics_editor_bridge.mjs\`. Scene Core snapshots and Asset Core geometry/material descriptors are synchronized to a PStudio-owned scene asset and passed directly to the renderer.
- The session preserves editor operations (selection, inspection, hierarchy mutation, play/pause and BVH picking) and releases Asset Core leases on disposal.
- The runtime accepts editor-frame timing (\`timeSeconds\`, \`deltaSeconds\`, \`frameId\`) as well as direct frame timing, so the native editor bridge can call it as a renderer without a Three.js adapter.
- On initialization, render, or WebGPU device-loss failure, an optional \`onRollbackRequested\` callback notifies the application. The PGEI session does not destroy or own the legacy renderer; the application retains responsibility for switching back. This makes rollback non-destructive while migration is in progress.
- The dependency-boundary test now imports 32 PStudio-owned modules without \`globalThis.THREE\`, including the new runtime and production session. Dedicated tests cover direct adapter initialization, scene/camera updates, editor synchronization, pause behavior, resizing and lease release.

This is a functioning independent PGEI production-session path for the PStudio-native Scene Core / Asset Core editor pipeline. It is **not** the complete replacement of the existing full game engine: \`static/pstudio_3d_engine.js\`, the old production bridge, site CDN imports and pinned npm dependencies still contain Three.js responsibilities. They remain as the compatibility path until their scene, camera, assets, effects and editor integrations are migrated and verified. Do not remove the CDN or npm dependencies on the strength of these tests alone.

The fake-adapter tests validate lifecycle and data flow, not real browser WebGPU rendering, shader validity on a physical GPU, visual parity, performance, memory or device-loss recovery on hardware. Those remain production promotion gates.


- Added \`static/pstudio_graphics_camera.mjs\`: a renderer-independent perspective/orthographic camera with validated pose, look-at view matrices and WebGPU \`[0, 1]\` depth projection. Camera updates are transactional: invalid pose/projection changes do not corrupt the previous camera state.
- The production session accepts this camera directly, refreshes its view matrices per frame, and updates viewport dimensions on resize. \`createPStudioGraphicsCamera\`, \`createPStudioGraphicsProductionRuntime\` and \`createPStudioGraphicsProductionSession\` are exported from the PStudio Graphics Core public entry point.


## Standalone dependency-free validation (2026-11-30)

- Added the \`npm run test:pgei\` convenience script and a separate GitHub Actions job named \`PGEI standalone tests (no Three.js or npm install)\`.
- The isolated job checks out the source, installs only Node.js, and runs the PGEI camera, runtime, production-session and dependency-boundary tests directly. It deliberately does not run \`npm install\`, so these PGEI paths are verified without resolving \`three\`, \`three-mesh-bvh\` or other npm packages.
- The full repository CI still installs its pinned legacy Three.js dependencies for the existing production renderer smoke tests. The isolated job proves independence of the PGEI path; it does not prove that the whole PStudio application has removed Three.js.
