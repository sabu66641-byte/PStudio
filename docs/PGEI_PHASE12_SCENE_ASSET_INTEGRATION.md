# PGEI Phase 12 — Scene / Asset / Geometry / Material Integration

**Date:** 2026-12-01  
**Integration base:** PR #138 branch `feat/phase11-12-six-slices-20261129`  
**Status:** merged in PR #140 (2026-12-05); independent data and WebGPU production-session path is now the default renderer preference for compatible scenes (2026-12-11), with explicit WebGL2 override and fail-closed per-scene rollback. This is a staged production preference, not proof of complete application-wide feature parity or final removal of the legacy renderer.

## Decision

PR #138 and PR #139 were separate open branches with different responsibilities. This integration keeps PR #138's more complete standalone GLTF/GLB loader, animation pipeline and direct WebGPU renderer/session, while adding PR #139's independent ownership cores. It intentionally does not use PR #139's smaller parallel GLTF parser, which would duplicate and reduce loader capability.

## Data flow

1. `GraphicsCore.loadGLB()` / `loadGLTF()` parses a model through `pstudio_graphics_gltf_loader.mjs` from PR #138.
2. The loader produces an immutable `pstudio-graphics-scene-asset` containing geometry, materials, decoded RGBA8 textures, nodes, skins and animation clips.
3. `GraphicsCore.importSceneAsset(asset, { sceneId })` registers the decoded resources into PGEI-owned Asset, Geometry and Material Cores and constructs the Scene Core hierarchy.
4. `createPStudioGraphicsSceneAssetAdapter({ core, sceneId })` resolves Core-owned records into the renderer's immutable scene-asset ABI.
5. `createPStudioGraphicsProductionSession({ canvas, graphicsCore, sceneId, view })` synchronizes that asset and submits frames to the direct PGEI WebGPU runtime.

## Ownership

| Data | Owner | Lifetime / rule |
|---|---|---|
| Scene / Entity / hierarchy / TRS | Scene Core | Stable IDs, parent-child hierarchy and computed world matrices |
| Geometry / vertex and index streams | Geometry Core | Typed-array copies, validated topology, bounds, groups, morph targets and leases |
| Materials / shader-independent parameters | Material Core | Immutable descriptors, supported PBR fields, texture leases and 40-float packed uniform ABI |
| Textures / decoded pixel payloads | Asset Core | CPU byte payloads, dependency leases, budgets and eviction |
| GPU geometry buffers | Geometry Uploader + Resource Core | Explicit upload, retain and release; no duplicate ownership |
| Per-frame immutable render input | Scene Asset Adapter | Temporary Geometry/Material leases during copy; persistent leases only for entity Asset references |
| GPU execution and device lifecycle | PGEI runtime / WebGPU adapter | Separate canvas, explicit device-loss signal and rollback callback |

## Conversion policy

### Geometry

Supported streams are position, normal, UV0, UV1, tangent, four skin indices/weights, indices, triangle groups and position/normal morph deltas. Triangle-list topology is required by the current production scene renderer. Unknown vertex semantics and unsupported topology fail before promotion. Absolute morph targets are converted to deltas only when the base attribute is available and lengths match.

### Materials and textures

Supported fields include base color, metallic/roughness, emissive, normal/occlusion strength, alpha mode/cutoff, double-sided rendering, clearcoat, transmission, thickness, IOR, attenuation, sheen and specular parameters. Texture conversion retains RGBA8 bytes, sRGB/linear format, sampler filter/address state, mip semantic and supported two-set UV affine transforms. Image decoding is injected into the GLTF loader and must return owned RGBA8 data.

Custom shader materials, iridescence, unknown material extensions, absent decoded pixels, unsupported texture slots/UV sets, non-uniform normal-map scale and sheared UV transforms are rejected. The adapter does not replace a missing field with a visually unrelated default.

### Scene hierarchy and transforms

Node hierarchy, skin references, animation tracks and world transforms are imported. Matrix-authored nodes are decomposed to TRS only if they are affine, have non-zero scales, contain no shear and can be reconstructed within tolerance. Non-representable matrices stop the import and roll back newly registered records.

## Transaction and rollback rules

- Core import validates destination IDs and registers resources in dependency order.
- If any step fails, the importer removes the new Scene, Materials, Geometry and Texture assets in reverse dependency order.
- Geometry and Material leases are held only while the immutable render scene is assembled; releasing them allows the Inspector to update materials between frames.
- Explicit entity Asset references remain retained while the scene adapter is active.
- Unsupported scene data is a promotion blocker, not a warning that lets a partially converted scene render.
- The existing PStudio3D/Three.js renderer remains available and unchanged. No default backend switch, package removal, quality downgrade, sky replacement or water replacement is part of this integration.

## Validation

Deterministic Node tests cover Geometry Core copying and bounds, malformed stream rejection, GPU upload lease lifecycle, Material Core texture dependencies and in-flight edit protection, draw-list ownership, the Core-to-PGEI adapter, material editing between frames, Scene Asset import, hierarchy transforms and transactional rollback on shear. Architecture tests also check that the PGEI ownership modules do not import Three.js or browser-global renderer classes.

These tests use mock GPU adapters and synthetic scenes. They establish API, data ownership and cleanup contracts; they do not prove rendered image parity, real-device GPU performance, temporal stability, or complete compatibility with all existing PStudio scenes.

## Still required before default renderer promotion

1. Wire the PGEI Core/session into the live IDE and project/Inspector workflows behind an explicit feature flag.
2. Port and compare GENESIS time/environment, protected sky panorama and PMREM/IBL, water and planar reflections, GI, volumetrics, CSM/shadows, VFX and post-processing.
3. Audit real production GLB assets and all required codecs/extensions; expand adapter support only with regression coverage.
4. Connect device loss, render exceptions and rollback to the application render loop while preserving current scene and editor state.
5. Compare reference scenes for image difference, temporal stability, material fidelity, resource lifetime and rendering performance.
6. Promote one vertical slice at a time. Keep the existing renderer as the fallback until the slice passes its own compatibility and rollback gates.

**Current decision (2026-12-11):** PGEI Scene/Asset/Geometry/Material ownership and direct WebGPU production session are integrated. The application now prefers PGEI by default for compatible scenes; `?renderer=webgl2` or `PStudioFeatureFlags.pgeiRenderer = false` explicitly selects the preserved renderer. Unsupported commands, protected GENESIS environment states, unsupported GLB features, device loss or render failures must fail closed to the legacy renderer. Application-wide feature parity, protected-sky parity and final Three.js removal remain incomplete.

## Application renderer activation gate (2026-12-01)

The live PS-command bridge prefers PGEI by default. Use `?renderer=webgl2`
or set `window.PStudioFeatureFlags.pgeiRenderer = false` before
`static/pstudio_engine.js` executes to force the preserved renderer.
`?renderer=pgei` and an explicit true feature flag remain supported.

PGEI initialization is not equivalent to scene promotion. The PS-command
compatibility report must accept the complete frame before PGEI is reported as
active. Unsupported commands, protected environment states, unsupported model
features, device loss and render failures return to the preserved renderer.
This makes the default a preference with a fail-closed rollback path, not a
claim that all scenes have already migrated or that the legacy renderer can
now be removed.

Opt-in does not bypass compatibility checks. Commands or environment states
without validated PGEI parity return to the preserved renderer. In particular,
the current GENESIS/time-of-day parity guard intentionally blocks PGEI
promotion; do not disable it to force a visual comparison. Default-renderer
promotion still requires the full scene, image, temporal, resource and
device-loss rollback gates listed above.


## Explicit PGEI Studio preview slice (2026-12-01)

The PS-command bridge now exposes a structured, fail-closed production compatibility report before each frame. It identifies unsupported draw commands, the current eight-additional-light limit, unsupported GLB extensions, animation requests that cannot be resolved, and environment-parity blockers. GLB morph targets are no longer rejected by this PS preflight: the independent animation evaluator performs morph-then-skin deformation before the scene renderer consumes the frame. The application reports PGEI as active only after a frame is accepted; a ready WebGPU device alone is not an active renderer.

With the explicit `?renderer=pgei` opt-in, the isolated `studio` environment preset may render through PGEI only when the protected GENESIS environment is not active. The preview uses PGEI's independent atmosphere and is **not** a parity claim for the protected 2026-11-24 sky. Day/dusk/night GENESIS environments continue to route to the preserved production renderer, as do water, mirror water, particle/trail effects, camera FX, post-processing, unsupported model features and other commands without a validated PGEI implementation.

This is a reversible application preview vertical slice, not the default-renderer cutover. It makes the live PGEI output inspectable for supported Studio scenes without disguising legacy fallback as PGEI success. Before promotion, the actual IDE/Inspector Scene Core integration, production GLB/codec coverage, environment/water/lighting/effects pass parity, real-browser reference captures, temporal stability, device-loss recovery and preserved-scene rollback must still pass.

## Follow-up: GLB clip playback and directional shadow path (2026-12-01)

The following bounded integration slices are now present on the PR #140 branch:

- A PS animation command can select one GLB animation clip by clip id or imported clip name. The bridge remaps clip and track node ids into the per-model scene namespace and forwards loop, playback speed and elapsed clip time to the PGEI frame.
- Missing clips, model-less animation commands, and more than one active clip on a PS owner are explicit compatibility blockers. Animation blending, animation layers, IK and locomotion remain blocked; they are not approximated as ordinary clip playback.
- GLB morph targets use the existing independent morph-then-skin evaluator instead of being rejected by the PS compatibility preflight. Skinning/morphs in depth passes are evaluated to CPU-deformed streams before depth rasterization. This is not a claim that every GLTF animation extension or interpolation behavior is supported.
- The PS scene adapter marks supported model and primitive geometry as shadow casting/receiving (the editor grid is excluded). A scene-fitted directional-light view-projection is generated from visible world bounds; the Render Graph shadow texture and matrix are forwarded to the PGEI PBR draw pass.
- The depth-pass geometry and transform cache prunes stale entries after the complete depth prepass, avoiding unbounded retention as evaluated geometry ids change between frames. Executor diagnostics expose depth geometry/transform/pipeline and fullscreen pipeline counts.

These additions cover a single directional shadow map and one active GLB clip per PS owner. They do **not** establish CSM, contact-shadow parity, VFX, water, full GI, volumetric-lighting or post-processing parity.

## Closure policy — frozen acceptance gates

The seven outstanding migration areas are treated as one promotion program, but each has its own measurable gate. A line is only marked complete when the live IDE/Inspector workflow, the PGEI application path, relevant asset cases, regression tests, resource lifecycle, rollback behavior and visual/temporal acceptance evidence all pass. API declarations or mock-adapter tests alone are not sufficient.

The acceptance scope is frozen for this migration. After a gate is signed off, later code changes do not silently reduce its completion percentage. A verified defect against the frozen acceptance criteria is tracked as a regression/hotfix; a genuinely new requirement is tracked as an explicit scope change. This prevents completion percentages from oscillating because of undocumented scope drift, without pretending that software can never have regressions.

Current promotion blockers remain:

1. **IDE/Inspector:** the production IDE's sceneObjects, selection, property editing, project save/load and ECS data are not yet fully owned/synchronized by the PGEI Scene/Asset/Geometry/Material Cores and live production session.
2. **GENESIS/protected sky:** the Nov 24 protected panorama, day/dusk/night/weather transitions, cloud and moon/sun behavior, PMREM and IBL have no accepted PGEI image/temporal parity package. The studio preview is not a substitute.
3. **Water/GI/volumetrics:** the PS route still disables these graph features and blocks water / mirror_water; water reflection inputs and scene-specific masks are not fully connected. Existing graph shaders are preliminary paths, not full production parity.
4. **Shadows/VFX/post:** a single directional shadow path is integrated, but CSM/contact shadows and quality comparison are outstanding. GPU particles/trails/VFX remain blocked. Bloom, SSAO/GTAO, SSR, TAA/SMAA and production post stack are not integrated into the PS route.
5. **GLB/codecs:** single-clip playback and morph/skin evaluation are connected, but blend/layers/IK/locomotion and complete extension/codec/texture parity are not finished. Draco, Meshopt and Basis worker seams do not equal universal GLTF support; unsupported payloads continue to fail closed.
6. **Image/temporal quality:** no paired real-browser captures have established protected-scene color/image difference, material fidelity, animation/shadow temporal stability, GPU timing or memory behavior against the legacy reference.
7. **Default renderer:** remains legacy by design until all relevant preceding gates pass together. The opt-in flag is not a production cutover.

## GLB morph and instancing follow-up — 2026-12-01

- The live PS-command conversion no longer blocks morph-target geometries after compatibility preflight. Morph weights and target streams remain in the immutable scene asset; the existing morph-then-skin evaluator resolves bind pose and animation deformation before depth/PBR submission where required.
- `EXT_mesh_gpu_instancing` is decoded for `TRANSLATION`, `ROTATION` and `SCALE` accessors and expanded into PGEI-owned child Scene Nodes and render entities that share source Geometry and Material assets. Instance transforms compose with the authored parent-node world transform; weight animation tracks are propagated to the generated instance nodes.
- Production promotion remains fail-closed for skinned instancing, custom per-instance attributes and an instancing extension attached to a node without a mesh. The implementation currently expands instances into scene entities; it does not yet claim a GPU-driven indirect/instance-buffer rendering path.
- Loader regression coverage verifies transformed instance world positions, Scene Node parentage, malformed node rejection, and that morph-enabled GLB data survives PS conversion into the deformation evaluator.

These GLB improvements increase data-path coverage but do not close all GLTF extension/codec, animation blending, or actual-image parity gates.


## 2026-12-02 integration hardening status

- The Render Graph opaque pass now clears its own depth attachment when the depth prepass is disabled. Previously, the pass loaded an uninitialized depth texture, which could reject every scene fragment. The browser regression now compares a one-cube PGEI frame with an empty-scene frame using the same camera and atmosphere, so a detailed sky alone cannot satisfy the geometry-present check.
- PS material compatibility now follows the legacy command contract: `material` updates shader/roughness/metalness state; primitive color belongs to the primitive draw command. PGEI no longer gives `material.color` semantics that the existing renderer does not implement.
- PVCS now records CPU encoding/submission elapsed time for 14 PGEI Render Graph handlers as distinct `cpu-stage` nodes. These values are not GPU execution timings. GPU timing remains timestamp-query-only when supported; otherwise it is reported as unavailable.
- Browser CI verifies the PGEI opaque-pass PVCS sample. The latest observed run at this note, [#46847447594](https://github.com/sabu66641-byte/PStudio/actions/runs/46847447594), passed the repository tests, PGEI standalone tests, and Windows adapter compile, but the real-browser Three.js/PGEI image gate still failed (mean absolute difference 73.998; changed-pixel ratio 0.999757). The macOS compile was still pending at that observation.

**Promotion remains blocked.** The environment/lighting/material image mismatch, protected Nov 24 sky parity, IDE/Inspector ownership, water/GI/volumetrics, production post/VFX, full GLTF codec coverage, temporal stability and device-loss rollback gates must pass before default-renderer promotion. This PR remains Draft; no main merge is authorized by these partial results.


## Follow-up: graphics migration work (2026-12-04)

The current Draft PR adds the following bounded implementation slices without changing the default renderer:

- Restored the missing Rayleigh/Mie phase, atmospheric density and cloud-noise WGSL helper definitions. The atmosphere regression now checks actual function declarations rather than symbol-name occurrence. The sky scattering scale, cloud coverage response and solar/lunar contribution have been recalibrated against the protected authored palette; this remains a candidate adjustment until paired image and temporal evidence passes.
- Added a dedicated water-mask color/depth target and Render Graph stage. The PS adapter can build a separate water mask scene, keep water out of the opaque PBR scene, carry water parameters and construct a reflected camera. The water shader composites only pixels covered by the water mask. One horizontal planar surface is supported by this experimental slice; multiple or tilted surfaces fail closed.
- Declared the reflected sky-radiance, shadow and IBL inputs for the planar-reflection pass. The reflected camera now drives the sky projection before reflected geometry is drawn.
- Added the PGEI water-mask stage to PVCS so its CPU encoding/submission time is separately observable. These samples are not GPU execution time.
- Preserved GLTF source material names and added bounded Inspector/PS-command PBR overrides for base color, roughness, metalness, double-sided state and emissive response. Diffuse roughness, normal regeneration and the legacy Toon stack remain explicit compatibility blockers.
- Water remains opt-in in the PGEI Render Graph by default. PS scenes containing water stay on the preserved renderer unless the experimental water feature is explicitly enabled. This prevents an unvalidated water path from changing ordinary PGEI scenes.

### Verification boundary at this snapshot

- The PGEI standalone test job passed on commit `1975590cd4308c4e71fdb4250c0f363b325c9ad5`.
- The latest Actions run for that commit was still in progress when this note was written; its real-browser visual comparison had not completed.
- The immediately preceding browser run produced a black PGEI probe frame, so image parity is **not accepted**. The subsequent changes address missing graph inputs and keep the unvalidated water path disabled by default; a fresh paired browser capture is still required.
- The protected GENESIS / Nov 24 sky remains behind the legacy compatibility gate. VFX, advanced post-processing, full Inspector/Scene Core ownership, full GLTF codec coverage, CSM/contact shadows, GI/volumetric parity and device-loss/long-run behavior remain outstanding.
- No default renderer cutover or main-branch merge is authorized by these partial changes.


## Fog Render Graph follow-up — 2026-12-04

- Added a dedicated PGEI `fog-composite` WebGPU executor stage. It samples the opaque scene color and the scene depth attachment, reconstructs perspective distance using camera near/far and projection scale, and applies distance- and height-aware exponential transmittance. Pixels at the cleared far plane retain the already-rendered sky, so the fog composite does not wash out the sky background.
- Fog parameters (linear fog color, near/far range and height falloff) are included in the fullscreen parameter ABI. The graph now routes the fogged source into water, GI, volumetrics, post-processing and final presentation according to the active feature set. The water pass input order is aligned with its WGSL bindings.
- PVCS now declares a distinct `pgei-fog-composite` CPU-stage node and causal links from the opaque/sky/depth prerequisites. It deliberately records CPU encoding/submission duration only; it does not represent GPU time.
- This closes the missing-backend and missing-PVCS-node defects found by the real-browser CI path. It does not demonstrate final visual parity with Three.js, production GENESIS parity, fog tuning acceptance or a global renderer cutover; those remain separate gates.


## Chromium paired-frame follow-up — 2026-12-04

- Workflow run `47345704931` (commit `a6b32bdfb97d2732ddb37637f488cb025e0a7709`) completed the actual Chromium WebGPU paired-renderer gate with Three.js r187 and PGEI. The prior all-black PGEI frame was traced to stale 192-byte fullscreen bind-group/mip ranges after the parameter ABI grew to 224 bytes; all allocation and binding ranges are now 224 bytes.
- This run reported mean absolute RGB difference `10.0188/255` and changed-pixel ratio `0.8705`. The existing CI gate is deliberately permissive (`meanAbsoluteDifference < 90`, `changedPixelRatio < 0.98`), so passing it proves the renderer is non-blank and within the current smoke-test envelope; it does **not** establish close visual parity. The large changed-pixel ratio remains a visible-difference task.
- The minimal one-cube probe had luminance standard deviation `0.1111`; the PGEI frame mean luminance was `0.5419` versus `0.5697` for the Three.js reference. The static two-frame comparison returned difference `0`, which covers only that static test scene.
- PVCS recorded a fresh `timestamp-query` GPU frame sample of approximately `138.97 ms` in this hosted CI environment. A reversible scale override resized the canvas and Render Graph from `754` to `603` pixels wide and restored both to `754`. This is not a cross-renderer performance win claim or a target-device benchmark.
- The same calibration run verified zero uncaptured WebGPU errors and zero device losses and exercised the rollback path for a scene rejected by the then-current compatibility gate. That historical result predates the 2026-12-09 single-horizontal-plane water activation documented below; it is not evidence that the current water path is unavailable.
- Remaining acceptance work includes tighter visual-difference thresholds, protected Nov 24 sky/GENESIS day-to-dusk-to-night comparisons, real water scenes, animated/GLTF/VFX compatibility, and Editor workflow parity. The legacy renderer remains the default.


## Device-loss and resource recovery hardening (2026-12-09)

A WebGPU backend instance is terminal after its `GPUDevice.lost` promise resolves. The backend invalidates all GPU-owned resource handles, views, shader modules, pipelines, transient lighting buffers, and command state; subsequent operations and calls to `initialize()` fail with `PSTUDIO_WEBGPU_DEVICE_LOST` rather than silently reusing stale handles.

Recovery is performed by creating a new backend / production session and asking the CPU-side Graphics Resource, Shader, Lighting, Scene, Geometry, and Material owners to rehydrate their records. `PStudioGraphicsCore.recoverGPUBackend()` is the explicit replacement path. The existing production renderer continues to use the preserved WebGL2 canvas as its fail-safe fallback. Device-loss regression coverage verifies invalidated handles and rejects same-instance reinitialization. This contract does not claim automatic WebGPU re-promotion or complete restoration of every application-level asset until the live editor is wired to the replacement-session flow.


## Direct PGEI water activation (2026-12-09)

The independent WebGPU PS command renderer now enables the previously implemented water Render Graph for one horizontal planar surface. The path draws a separate water mask, derives scene depth, renders a reflected camera view, and composites refraction / Fresnel reflection / Beer-Lambert absorption / foam. It does not yet cover multiple reflectors or tilted surfaces; those remain preflight blockers. This does not change the default editor renderer or remove the existing GENESIS environment parity gate.


## GLB worker boundary validation (2026-12-09)

The dedicated GLTF parse worker now validates the complete GLB 2.0 container before invoking Three.js: exact declared total length, a single leading JSON chunk, an optional single BIN chunk in the second position, chunk count / size / alignment / end boundaries, and the JSON / BIN declared buffer length relationship. The worker also rejects external buffer or image URLs for this bundled GLB path, validates every bufferView against the declared internal buffer, and caps source files at 1 GiB and JSON at 32 MiB. The separate metadata inspection worker enforces matching buffer indices and safe integer offsets, and rejects textures larger than 16,384 pixels on either axis before allowing import.

These are import-boundary checks, not a blanket claim that all glTF extensions, animations, compressed textures, or arbitrarily large scenes are supported. Unsupported extensions continue to be surfaced by the loader's compatibility report.


## Live Scene Editor / Inspector integration boundary (2026-12-09)

The existing `PStudioECSInspector` is a live DOM panel mounted after the legacy `#object-inspector`. Its typed Component editor, .ps Component/System definitions, and selected-Scene-object synchronization remain useful and tested, but the project serialization shell still uses `sceneObjects` with a versioned ECS payload. The 2026-12-09 UI change removes its fixed 275 px minimum width, makes its fields responsive to the actual Inspector column, and adds keyboard focus / live selection status semantics. It does not replace the Inspector with a PGEI-native UI.

The independent `createPStudioGraphicsEditorBridge()` already exposes Scene Core entity creation, selection, ray picking, transform/property updates, parenting, deletion, inspection, mode state and immutable serialization. Unit tests exercise these APIs and lease rollback. However, the bridge is not instantiated by the default `templates/index.html` editor bootstrap. The live editor has no PGEI-backed hierarchy/Inspector panel or a validated transform-gizmo + undo/redo transaction loop yet.

**Migration state:** Scene Core and editor bridge APIs exist; the legacy ECS Inspector is more responsive; the PGEI-native editor cutover is not complete. Do not report J/B as migrated until the live project open/save flow, scene hierarchy, selection, transform manipulation, Inspector property editing, undo/redo, asset assignment, autosave and failure rollback are wired to the PGEI Scene Core and validated together.

## Superseding rollout note — 2026-12-11

This note supersedes earlier historical statements in this document that describe the PS-command bridge as opt-in or the default renderer as unchanged. PGEI is now the default **preference** for compatible scenes. Explicit legacy selection remains available through `?renderer=webgl2` or `PStudioFeatureFlags.pgeiRenderer = false`. This does not override compatibility checks and does not make unsupported features render through PGEI.

The latest available paired browser artifact is recorded in `docs/PGEI_UNITY_THREE_COMPARISON_2026-12-11.md`. Its test passes as a smoke/rollback test, but it explicitly disallows an absolute visual-parity verdict. The PGEI path in that run fell back because the water Render Graph feature was disabled. The result is not evidence of PGEI superiority over Three.js.

Unity comparison has not been run: the repository CI does not contain a pinned Unity reference project/player. A Unity result requires an actual reference capture under the same scene, camera, color pipeline, simulation time, target GPU and measurement policy. Do not substitute a feature checklist for a measured comparison.

The default preference must remain fail-closed. Do not remove the legacy renderer or claim application-wide migration until the protected GENESIS sky, water, GI, volumetrics, shadows, VFX, post-processing, GLTF feature coverage, Inspector/Scene Core ownership, temporal stability and device-loss rollback gates pass with representative browser evidence.
