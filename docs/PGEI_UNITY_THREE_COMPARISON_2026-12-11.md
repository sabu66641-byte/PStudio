# PGEI Renderer Comparison — 2026-12-11

## Scope and verdict

This report records the latest reproducible repository-side browser comparison. It does **not** certify PGEI as visually equivalent or superior to Three.js, and it contains no measured Unity result.

The CI browser job compares Three.js r187/WebGL2 and PGEI/WebGPU using the same 320×180 RGBA8 readback dimensions, 1280×900 browser viewport, 960×540 render canvas, camera, fixed simulation time, Studio environment preset, ACES filmic tone mapping and 1.12 exposure. It also exercises rollback. The comparison harness explicitly sets `absoluteVisualParityVerdictAllowed: false`: its broad difference limits are smoke-test bounds, not acceptance thresholds.

## Observed Three.js r187 vs PGEI smoke capture

Source: GitHub Actions run [48759843334](https://github.com/sabu66641-byte/PStudio/actions/runs/48759843334), artifact `pgei-visual-parity-captures`, browser log event `PGEI_BROWSER_VISUAL_PARITY`.

| Metric | Three.js r187 / WebGL2 | PGEI / WebGPU |
|---|---:|---:|
| Mean luminance | 0.47765 | 0.53883 |
| GPU timer sample | 1,362.66 ms | 137.24 ms |
| CPU submit sample | 35,034.5 ms (runner capture window) | 3.70 ms |
| JS heap used | 11.95 MB | 34.38 MB |
| Estimated GPU bytes | 926,208 | 21,076 |
| Readback | 320×180 RGBA8 | 320×180 RGBA8 |

Paired image metrics:
- Mean absolute pixel difference: 16.7053 / 255
- Changed pixel ratio: 0.91142
- SSIM: 0.95352
- Mean CIE76 color difference: 6.82025
- Mean luminance difference: 0.06118
- Two-frame static temporal difference: 0

### Critical validity limitations

1. PGEI's final renderer state was inactive and disposed after a fail-closed compatibility rejection: `water-graph-disabled`. The test verified that the legacy canvas was restored.
2. The reported PGEI GPU timer sample belongs to the PGEI render before rollback. It is not evidence that the entire compared scene completed on PGEI.
3. The browser run's `comparisonValidity.absoluteVisualParityVerdictAllowed` is false. The image metrics are diagnostic only.
4. The scene is an opt-in Studio preview scene, not the protected GENESIS / November 24 sky, nor a representative production game scene.
5. GPU memory is not portably exposed by WebGL/WebGPU. The displayed byte counts are backend resource-registry estimates, not total VRAM.
6. The CPU submit sample for Three.js is affected by a long capture window and must not be compared directly to PGEI's short submit sample.
7. A two-frame static sample does not establish temporal stability under animation, camera motion, weather, water or changing illumination.

**Result:** the current run proves that both paths can produce a non-empty frame in this smoke scene and that PGEI can roll back when water compatibility is rejected. It does not prove renderer parity or performance superiority. The water Render Graph gate remains open.

## Unity comparison status

**NOT RUN — no reproducible Unity reference project/build or Unity player capture is present in this repository's CI workflow.** A valid Unity comparison cannot be inferred from documentation, feature checklists, or a Three.js comparison.

For an apples-to-apples Unity comparison, provide a pinned Unity Editor/Player version and a reference project using the same:
- scene geometry, topology, material textures and lighting values;
- camera transform, projection, near/far planes and render resolution;
- color space, exposure, tone mapper, post-processing and anti-aliasing;
- simulation time, animation pose, weather and seed;
- target GPU, driver, OS, browser/native runtime and warm-up/sample policy.

Record separately:
- RGBA captures and image metrics (MAE, changed-pixel ratio, SSIM, CIE76/DeltaE);
- temporal sequence metrics over camera motion and animated frames;
- CPU frame, CPU submission, fresh GPU timestamp, P50/P95/P99;
- draw calls, triangles, shader/pipeline compilation and asset-load latency;
- estimated resource bytes, clearly distinguished from total VRAM;
- device-loss, resize, context-loss, rollback and long-run memory tests.

Unity URP and HDRP are different renderer configurations and must not be conflated. The comparison must name the pipeline and quality settings. Until these captures exist, Unity superiority is an unverified goal, not a measured result.

## Promotion gates

- [ ] PGEI water mask/depth/reflection/composite path passes the production water suite without fallback.
- [ ] Protected GENESIS day/dusk/night, November 24 sky, moon/sun, clouds, PMREM/IBL paired image and temporal gates pass.
- [ ] GI, volumetrics, CSM/contact shadows, VFX and post-processing have explicit supported-feature coverage and paired captures.
- [ ] Production GLB/GLTF codecs, skinning, morphs, animation and material extensions pass representative asset tests.
- [ ] Editor/Inspector selection, property editing, save/load and undo/redo remain coherent through PGEI scene ownership.
- [ ] Browser comparison uses representative scenes and strict, predeclared acceptance thresholds.
- [ ] Device-loss, resize, GPU validation errors and render exceptions restore the exact prior scene and renderer state.
- [ ] Unity reference captures exist before any Unity performance or visual-superiority claim.
- [ ] Three.js removal is considered only after every required legacy feature has a verified PGEI replacement.

## Policy

PGEI is the default renderer **preference** for compatible scenes. Unsupported features and protected environments continue to use the preserved renderer through compatibility checks and rollback. Do not suppress blockers, weaken visual thresholds, or count fallback frames as PGEI output.

## Source-level feature comparison with Unity 7 / HDRP

This is a **capability/documentation comparison**, not a same-hardware image benchmark. Unity's official 7.0 render-pipeline matrix lists HDRP support for ray-traced AO, contact shadows, GI, reflections, shadows and recursive rendering; its HDRP feature documentation also describes volumetric clouds/fog and a water system with deformation, foam, underwater rendering and caustics. Unity 7.0 distinguishes URP from HDRP; do not attribute HDRP-only ray tracing to URP.

| Capability | PGEI current integrated PS path | Unity 7 HDRP documented capability |
|---|---|---|
| Independent renderer ownership | PStudio-owned Scene/Asset/Geometry/Material cores and direct WebGPU session | Unity-owned SRP/HDRP renderer |
| Real-time GI | SH probe subsystem exists; PS bridge currently marks GI disabled | Screen-space and ray-traced GI documented |
| Ray-traced GI / path tracing | Not implemented in PGEI production path | HDRP documents ray-traced GI and path tracing |
| Shadows | Directional shadow path exists; CSM/contact parity not complete | HDRP documents cascaded and ray-traced shadow capabilities |
| Water | PGEI Render Graph has experimental mask/reflection/composite stages; current PS water frame fails closed when water graph is disabled | HDRP documents a more complete water system including deformation, foam, underwater rendering and caustics |
| Atmosphere | Independent Rayleigh/Mie, cloud and fog modules; protected GENESIS parity is not accepted | HDRP documents physically based sky, volumetric clouds and fog |
| VFX / post | PGEI production bridge still blocks several effects | HDRP documents VFX Graph and broad post/volume effects |
| Browser delivery | Direct WebGPU browser path | Unity Web platform and native targets have different runtime/feature constraints; compare only a named target |
| Evidence | Current browser test is a smoke/rollback check, not visual parity | Official feature documentation is not benchmark evidence |

**Assessment:** PGEI is ahead of Three.js in renderer ownership and has a clear independent WebGPU architecture, but the integrated production feature path is not yet at Unity HDRP capability parity. The largest concrete gaps are production GI, water, temporal/CSM shadows, volumetrics, VFX/post integration, and editor workflow ownership. Do not claim PGEI currently beats Unity HDRP on graphics or performance.

The appropriate near-term target is a complete PGEI production path that competes with Three.js on the same browser/WebGPU target, while using Unity HDRP as a feature and quality reference. A direct performance comparison with Unity requires a named Unity version, HDRP package version, player build, target hardware and identical captures.
