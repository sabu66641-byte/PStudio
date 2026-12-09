# PGEI Phase 0 — Renderer Comparison Calibration

Status: **PR #140 merged (2026-12-05); comparison/exposure corrections merged in PR #146 (2026-12-07)**. The required CI includes the real-browser WebGL2/WebGPU comparison, explicit water feature preview, PVCS rollback and device-loss checks. This remains a synthetic Studio calibration workload, not full production-scene parity.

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
- PGEI Render Graph: matching ACES RRT/ODT matrices and curve, with the same authored exposure of 1.12.
- PR #146 removed the renderer-specific 0.8 exposure compensation. Both capture paths now preserve the shared scene's authored exposure rather than hiding radiance differences with a renderer-specific scale.

For the current Studio capture, `toneMappingEquivalent: true` and `exposureEquivalent: true`; however, `absoluteVisualParityVerdictAllowed: false` remains intentional. Matching exposure removes one known comparison confounder, but the synthetic scene and broad smoke-test envelope do not establish parity for GENESIS, water, GI, volumetrics, animation, post-processing or representative production projects. MAE, changed-pixel ratio, SSIM and Delta E remain diagnostic until strict acceptance thresholds are calibrated on those workloads.

### Observed PR #146 artifact values

The attached 320×180 `legacy.png` / `pgei.png` CI artifact pair was independently recomputed using the same metric definitions in `tests/pgei_comparison_metrics.js`:

- MAE: **16.7053 / 255**
- Changed-pixel ratio (maximum RGB-channel difference ≥ 4): **91.14%**
- Global luminance SSIM: **0.953524**
- Mean CIE76 ΔE: **6.82025**
- Normalized mean-luminance difference: **0.06118**

The broad CI envelope accepts this as a valid capture/smoke result, not as a visual-parity result. In particular, the 91.14% changed-pixel ratio and the luminance/ΔE differences must remain visible in future acceptance reviews.

## Explicitly outside this calibration scene

GENESIS / Nov 24 sky, clouds, water and reflections, GI, volumetrics, shadows, post-processing, particles/trails, GLB animation, large-world streaming and production editor ownership are not represented by the primitive calibration scene. They must be tested in separate feature-specific reference scenes. A feature that cannot be represented equivalently must be reported as unsupported/incomparable, not silently omitted from a parity score.

## Promotion rule

The implementation is merged; this does not make PGEI production-ready. Do not use the current synthetic-scene metrics to claim visual parity, performance superiority, or default-renderer readiness. The exposure mismatch is resolved for the Studio smoke capture, but Phase 11/12 acceptance still requires representative production workloads, strict image/temporal thresholds, production editor/asset integration and rollback evidence. The protected GENESIS/Nov 24 sky, water, GI, volumetrics, animation and post-processing are outside this primitive calibration scene.


## Hardware validation protocol

Physical-GPU identity, CPU/GPU timing separation, allocation-vs-VRAM accounting, production reference scenes and the 60-minute stability / recovery soak are specified in [PGEI_HARDWARE_VALIDATION_PROTOCOL.md](PGEI_HARDWARE_VALIDATION_PROTOCOL.md). The current CI smoke capture does not satisfy those physical-device acceptance gates.
