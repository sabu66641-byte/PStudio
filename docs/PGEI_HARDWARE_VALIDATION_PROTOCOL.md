# PGEI Hardware, Image Quality and Stability Validation Protocol

**Status:** Protocol defined; physical-device soak and comparative acceptance are not yet complete.
**Last reviewed:** 2026-12-09

This protocol separates three claims: a renderer path passes deterministic tests; two renderers produce comparable images and performance under equivalent measured conditions; and PGEI is reliable enough to become the default production renderer. Passing one level does not imply the next.

## 1. Required capture identity

Every reference run records, where exposed: GPU adapter vendor / architecture / device name, backend, driver and feature set; OS build and browser version; graphics API and adapter identity; physical, virtual or software adapter classification; viewport, canvas CSS size, drawing-buffer dimensions and device-pixel ratio; scene fixture ID and revision, asset hashes, camera transform, simulation time, delta time, quality, exposure and color-space settings; and renderer revision (Three.js r187 WebGL2 reference or exact PGEI commit / WebGPU backend). Unknown hardware identity is recorded as unknown, never inferred.

Do not compare captures when scene, camera, time, render target, resolution, color pipeline, exposure or quality settings differ. Do not silently rescale images after capture.

## 2. Image-quality comparison

Use the frozen synthetic capture contract in docs/PGEI_P0_COMPARISON_CALIBRATION.md. Production acceptance also needs versioned reference fixtures for:

- Protected GENESIS / Nov 24 day-to-dusk-to-night sky and cloud profile.
- PBR objects with direct light, IBL, contact and cascaded shadows.
- Water reflection, refraction, absorption, wave motion and depth intersection.
- GI with static and moving objects, direct-light changes and temporal accumulation.
- Fog / volumetrics, particles, trails, camera effects and post-processing.
- Large GLB scenes with skinning, morph targets and animation.

Keep MAE, changed-pixel ratio, global SSIM, CIE76 Delta E and luminance differences visible. The current SSIM metric is global luminance SSIM, not local/windowed SSIM. No strict universal production threshold is calibrated; the broad smoke-test envelope is not a parity pass.

Report unsupported or non-comparable features separately. A compatibility fallback is not a PGEI image-quality success.

## 3. GPU and CPU performance

For each physical device, warm the renderer until shader compilation, asset upload and first-frame work settle, recording warm-up separately. Run paired captures against the same scene and resolution, alternating renderer order to reduce thermal / clock-order bias. Capture at least three independent measured intervals after warm-up. Record CPU submission duration separately from GPU execution duration. Accept GPU duration only from valid timestamp queries or a clearly named equivalent. Mark unavailable / disjoint samples as unavailable; never substitute CPU time. Report median, p95, p99, missed-frame count and error count, together with render scale and quality settings.

A single hosted-CI timestamp sample is not a device benchmark. Do not pool numbers from different GPUs or browsers into a single speedup claim.

## 4. Memory accounting

Record three distinct quantities:

- **Tracked GPU allocation estimate:** bytes calculated from PGEI resource descriptors / texture formats. This is an estimate of application-owned allocations, not the driver's physical VRAM use.
- **Browser JavaScript heap:** report only when the browser exposes a suitable memory API. This does not include all native, decoded-image or GPU allocations.
- **Driver / physical GPU memory:** report only when collected from a documented platform-specific profiler or vendor tool. Standard WebGPU / WebGL APIs do not expose a portable total VRAM counter.

For every asset load / unload cycle, capture resource counts, retained leases, estimated bytes and JavaScript heap before loading, at peak, after release and after a settling interval. Verify that disposed resources are no longer referenced by the application.

## 5. Long-duration and recovery soak

The release soak uses a recorded physical GPU and a representative project. Keep the editor preview active for at least 60 minutes at the intended target resolution. During the run, repeat scene open / close, GLB import / release, material edit, selection change, shader changes and scene save / reload. Exercise steady-state and bursty workloads. Record memory and resource counters at fixed intervals.

In a separate recovery run, deliberately inject a WebGPU device-loss event. Confirm that old GPU handles are invalidated, the existing safe renderer remains available, a replacement session initializes, and CPU-side resources are rehydrated without losing project data. At the end, close the scene and verify that owned resources and leases return to the expected baseline.

Acceptance requires no uncaptured GPU errors, unexplained device losses, stuck editor state, lost scene edits, or monotonic resource / memory growth after repeated cleanup cycles. Record every failure; do not discard anomalous runs.

## 6. Current evidence and open acceptance gates

As of 2026-12-09:

- Repository CI contains synthetic / browser-based PGEI comparison and rollback coverage. This is not a physical-GPU test matrix.
- The current PGEI comparison fixture is a primitive Studio calibration workload and does not represent GENESIS, production water, full GI, volumetrics, VFX or complete editor workflows.
- A hosted-CI timestamp-query sample around 138.97 ms is recorded in prior calibration notes. It is one hosted-environment sample, not a representative-device benchmark or a proven performance win.
- performance.memory and tracked allocation counters are not physical VRAM totals.
- A 60-minute physical-GPU soak, target-device matrix and measured production-scene comparison have not been completed by this repository CI run.

The default-renderer promotion gate remains closed until feature-specific image comparisons, physical-GPU performance measurements, memory accounting and long-duration stability runs are attached as reproducible artifacts. The existing renderer remains the production fallback.