# PGEI Rendering Maturity Matrix

Updated: 2026-12-11

This matrix separates implementation presence from production maturity. A feature is not marked mature merely because a shader, CPU helper, render-graph stage or fallback exists.

| Domain | Current evidence | Maturity status | Required promotion evidence |
|---|---|---|---|
| Independent renderer | PStudio-owned WebGPU backend, scene renderer and production session; Three.js isolated behind legacy loader | Integrated foundation | All production scenes/features routed to PGEI or explicit, measured compatibility fallback |
| PBR | PBR material inputs and shader path exist | Foundation / partial | Representative metallic, dielectric, layered, emissive and textured asset image suites; energy and color-space validation |
| GI | Spatial SH probes, interpolation and bounded multi-bounce diffusion; PR202 adds directional visibility transport | Advanced approximation / not RTGI | Baked/runtime visibility quality, probe placement and leak tests, temporal stability, large-scene scaling, paired captures |
| Water | Fresnel, Beer-Lambert absorption, wave model and reflection/depth/refraction/composite graph stages | Integrated experimental path | PS command bridge enables path without fallback; depth/reflection correctness, shoreline/foam/underwater tests, animated browser captures |
| Atmosphere / clouds | Rayleigh/Mie integration, authored sky palettes, procedural cloud density and aerial perspective WGSL | Advanced foundation | Protected GENESIS and Nov 24 sky parity, sun/moon transitions, cloud temporal stability, volumetric shadowing, paired browser captures |
| Ray tracing | No production hardware ray-tracing pipeline | Not implemented | First define target: WebGPU screen-space ray marching is not hardware RT; hardware RT requires supported API/device path and robust fallback |
| VFX / post | Some independent render-graph stages and legacy-compatible commands | Partial | Independent particle/trail, camera FX, bloom, DOF, motion blur, tone/color pipeline, compositing and editor controls with visual tests |
| Shadows | Directional shadow path and CSM support modules exist | Partial | Stable cascades, bias/normal offset, PCF/PCSS quality, contact shadows, animated casters, temporal/camera-motion tests |
| Editor integration | PGEI editor preview and command conversion exist | Partial | Scene Core/Inspector ownership, selection, gizmos, material editing, undo/redo, save/load, asset lifecycle parity |
| Performance | Timestamp queries, resource registry and PVCS metrics exist | Instrumented foundation | Warm/cold frame P50/P95/P99, CPU/GPU split, memory trend, draw/triangle counts and same-device paired workloads |

## Acceptance rules

1. A fallback frame is never counted as PGEI output.
2. A smoke test is not a visual-parity test.
3. A two-frame static capture is not temporal stability evidence.
4. Estimated resource-registry bytes are not total VRAM.
5. Browser WebGPU results and Unity native-player results are different targets unless the same runtime target is used.
6. Unity URP and HDRP are separate reference configurations.
7. Hardware ray tracing, screen-space ray marching, probe diffusion and screen-space reflections must be named distinctly.
8. Maturity is earned per capability and per supported target, not by a single overall badge.

## PR202 scope

PR202 implements directional visibility/transmission for the existing SH probe-diffusion approximation and strengthens water optics/render-graph contract tests. It does not close all the promotion gates above. The next implementation increments should prioritize production water activation, protected-sky parity, stable shadows, integrated VFX/post, then a separately scoped ray-tracing strategy.
