# PGEI Phase 12 — Scene / Asset / Geometry / Material Integration

**Date:** 2026-12-01  
**Integration base:** PR #138 branch `feat/phase11-12-six-slices-20261129`  
**Status:** opt-in independent data and WebGPU production-session path; default editor renderer unchanged.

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

**Current decision:** PGEI Scene/Asset/Geometry/Material ownership and its opt-in direct WebGPU session are integrated. The application-wide renderer migration and safe default cutover are not complete.

## Application renderer activation gate (2026-12-01)

The live PS-command bridge is explicitly opt-in. To test it, start PStudio with
`?renderer=pgei`, or set `window.PStudioFeatureFlags.pgeiRenderer = true`
before `static/pstudio_engine.js` executes.

Without either opt-in, the application does not create the PGEI canvas or
initialize a second WebGPU runtime. The existing PStudio3D renderer remains
the default for editor previews and game execution. This prevents an
experimental backend from consuming GPU resources or being selected merely
because the browser exposes WebGPU.

Opt-in does not bypass compatibility checks. Commands or environment states
without validated PGEI parity return to the preserved renderer. In particular,
the current GENESIS/time-of-day parity guard intentionally blocks PGEI
promotion; do not disable it to force a visual comparison. Default-renderer
promotion still requires the full scene, image, temporal, resource and
device-loss rollback gates listed above.


## Explicit PGEI Studio preview slice (2026-12-01)

The PS-command bridge now exposes a structured, fail-closed production compatibility report before each frame. It identifies unsupported draw commands, the current eight-additional-light limit, unsupported GLB extensions, morph-target deformation and environment-parity blockers. The application reports PGEI as active only after a frame is accepted; a ready WebGPU device alone is not an active renderer.

With the explicit `?renderer=pgei` opt-in, the isolated `studio` environment preset may render through PGEI only when the protected GENESIS environment is not active. The preview uses PGEI's independent atmosphere and is **not** a parity claim for the protected 2026-11-24 sky. Day/dusk/night GENESIS environments continue to route to the preserved production renderer, as do water, mirror water, particle/trail effects, camera FX, post-processing, unsupported model features and other commands without a validated PGEI implementation.

This is a reversible application preview vertical slice, not the default-renderer cutover. It makes the live PGEI output inspectable for supported Studio scenes without disguising legacy fallback as PGEI success. Before promotion, the actual IDE/Inspector Scene Core integration, production GLB/codec coverage, environment/water/lighting/effects pass parity, real-browser reference captures, temporal stability, device-loss recovery and preserved-scene rollback must still pass.
