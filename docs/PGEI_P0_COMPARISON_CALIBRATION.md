# PGEI Phase 0 — Renderer Comparison Calibration

Status: **CI verified and merged in PR #140 (2026-12-05)**. The real-browser WebGL2/WebGPU comparison, explicit water pass, PVCS rollback and device-loss checks pass. This document deliberately separates measurement availability from renderer parity.

## Shared capture contract

The Playwright comparison harness uses one frozen contract for both renderers:

- Browser viewport: 1280 × 900 CSS pixels, device scale factor 1.
- Renderer canvas CSS size: 960 × 540.
- Readback size: 320 × 180 RGBA8.
- Camera: position (6.2, 4.4, 8.6), target (0, -0.1, 0).
- Simulation time: 0 seconds; delta time: 0 seconds for the paired base-scene frame.
- The harness checks actual canvas drawing-buffer dimensions, CSS dimensions, visibility, DOM connection and backend identity. It fails rather than silently resizing frames when drawing-buffer dimensions differ.

The paired scene contains the same primitive geometry, material parameters, lights and authored transforms in both render paths. This is a synthetic calibration scene, not a production-scene parity claim.

## Image metrics

The shared `tests/pgei_comparison_metrics.js` module computes:

- **MAE**: mean absolute RGB channel error, in 8-bit channel-value units (0–255).
- **Changed-pixel ratio**: fraction of pixels for which the maximum RGB-channel difference is at least 4.
- **SSIM**: global luminance SSIM over the complete image. This is not a windowed/local SSIM implementation.
- **Mean Delta E 76**: mean CIE76 distance after sRGB decoding and conversion to D65 CIE Lab.
- **Mean luminance** for each image and absolute mean-luminance difference.

Dimension mismatches and malformed RGBA buffers are rejected. Unit tests cover identical frames, different frames, malformed input and dimension mismatches.

## Renderer and performance provenance

- The reference path must identify Three.js revision 187 and the explicit WebGL2 backend. The harness records the actual canvas, WebGL context attributes/version and renderer performance snapshot.
- The alternative path records the PGEI canvas, active renderer state, WebGPU queue activity, GPU errors and device-loss events.
- CPU time is the synchronous CPU submission duration around each renderer's `render()` call. It is not end-to-end frame latency.
- Three.js GPU time is collected with `EXT_disjoint_timer_query_webgl2` when available; disjoint or unavailable samples are explicitly marked unavailable.
- PGEI GPU time is accepted only from the PVCS timestamp-query sample. CPU submission time is never substituted for GPU time.
- `performance.memory` reports browser JavaScript heap use when Chromium exposes it. It is not GPU memory. Portable GPU-memory totals are unavailable through standard WebGL/WebGPU APIs and are recorded as such.

## Current color-pipeline calibration

The active production Render Graph uses the same ACES RRT/ODT transform and sRGB output transfer as Three.js r187:

- Three.js r187 production setup: ACES Filmic tone mapping, exposure 1.12.
- PGEI Render Graph: matching ACES RRT/ODT matrices and curve, with an effective exposure of 0.8.
- PGEI applies the lower exposure as a measured scene-radiance compensation because its independent PBR/IBL path currently carries more integrated radiance in the calibration scene.

The tone-mapping curve is equivalent, but exposure is not. Therefore `toneMappingEquivalent: true`, `exposureEquivalent: false`, and `absoluteVisualParityVerdictAllowed: false` are intentional. MAE, changed-pixel ratio, SSIM and Delta E remain diagnostic until exposure calibration is validated against matched production scenes or both renderers can be compared through a common linear-light capture path.

## Explicitly outside this calibration scene

GENESIS / Nov 24 sky, clouds, water and reflections, GI, volumetrics, shadows, post-processing, particles/trails, GLB animation, large-world streaming and production editor ownership are not represented by the primitive calibration scene. They must be tested in separate feature-specific reference scenes. A feature that cannot be represented equivalently must be reported as unsupported/incomparable, not silently omitted from a parity score.

## Promotion rule

This work remains part of the Draft PGEI PR. Do not use the current synthetic-scene metrics to claim visual parity, performance superiority, or default-renderer readiness. Close Phase 0 only after the new unit tests and real-browser CI run pass, the capture metadata is verified in the uploaded artifacts, and the tone-mapping/exposure mismatch is either resolved or formally isolated from parity scoring.
