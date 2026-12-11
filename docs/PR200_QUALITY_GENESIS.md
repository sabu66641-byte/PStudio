# PR200 — Quality Genesis

## Purpose

PR200 is a quality-consolidation milestone, not a feature-expansion milestone. The target is to strengthen the capabilities already present in PStudio, remove avoidable complexity and failure modes, and make existing behavior easier to validate. It must not silently widen the public product scope.

The eight workstreams are:

1. Graphics and PGEI quality, rendering consistency, GI, shadows, water and atmosphere.
2. Runtime performance and memory discipline.
3. Architecture, ownership boundaries and technical-debt reduction.
4. Consistent UI/UX and accessible interaction.
5. PS language correctness, performance and developer experience.
6. Security boundaries, permissions and input validation.
7. Stability, regression coverage, failure handling and compatibility.
8. Commercial readiness, documentation and release discipline.

## Implemented in this PR

### Graphics, PGEI ownership and recovery

- GPU backend recovery is staged on a replacement runtime. Shader variants, GPU resource allocations, compute/render pipelines and lighting snapshots are prepared before the active runtime is replaced.
- If candidate initialization, shader compilation, resource creation, pipeline creation or lighting upload fails, staged allocations are released and the previous runtime remains attached.
- GPU resource recovery uses a reversible three-phase commit: validate every candidate, activate every replacement while retaining old handles, then finalize and release old handles only after all activations succeed. If any activation is refused, earlier activations are reversed and all candidate allocations are rolled back. The Resource Core lock is released in a `finally` path. A failure while releasing old handles after full activation is reported through the Resource Core disposal-error counter and does not roll back the already active replacement set.
- Pipeline handles are tracked alongside their recovery recipes. Replaced handles are removed from the previous backend registry rather than being left as stale entries.
- Lighting and clustered-lighting GPU buffer growth now stages the complete replacement pair, uploads the candidate data, and only then swaps it into the live backend. If either allocation or candidate upload fails, staged buffers are destroyed and the active pair remains intact.
- Atmosphere uniforms now pack the canonical normalized color state, preserving preset/hex sRGB conversion and typed-array colors instead of bypassing those paths with raw input defaults. Fog near/far values are normalized to a strictly increasing interval before GPU upload.
- Water optical inputs now validate three finite RGB channels, accept standard and typed arrays consistently, clamp physical channel ranges, and keep CPU wave input compatible with typed coordinate vectors. Malformed channels fail explicitly rather than leaking NaN values into CPU shading or GPU uniforms.
- TSL cascaded-shadow invalidation now refreshes camera ancestors before comparing world transforms, so moving a parent camera rig triggers cascade-frustum updates as well as direct camera movement and lens changes.
- Compute-kernel feature requirements are checked against the replacement runtime before commit.
- Recovery rejects pre-existing in-flight compute dispatches and lighting uploads, then pauses compute dispatch, locks light/cluster mutation and upload, and blocks PGEI scene submission until commit or rollback.
- Direct GPU wrapper writes/disposal and Resource Core create/remove/trim operations are blocked while resource replacement is staged.
- GPU resources can be restored from a bounded, explicit CPU recovery copy or from a provider owned by the authoritative CPU subsystem. A mutable resource with neither source fails closed rather than reporting a successful restore with lost contents.
- Recovery enumerates every registered GPU-domain resource before allocating replacements. A resource without a transactional recovery provider now rejects the entire recovery with its resource ID; it can no longer be silently omitted while the backend swap reports success.
- Geometry vertex, index and morph buffers use the Geometry Core as their source of truth during recovery, avoiding another persistent copy of geometry data.
- Retained GPU recovery shadows are included in the shared CPU budget. Per-resource shadow retention defaults to 16 MiB and has a hard configurable ceiling of 64 MiB. PGEI's small persistent rendering uniform buffers opt in with a 1 MiB per-buffer ceiling so Material/Atmosphere/Water updates survive recovery. Mutable buffer writes update a compact latest-state shadow in place; repeated writes to the same range do not append an unbounded history, and CPU-budget growth occurs only when the covered byte range expands.
- Resource Core CPU/GPU byte totals are maintained incrementally rather than rescanning all records on every budget operation.
- CPU water-wave preview now uses WGSL-compatible `fract` semantics for negative world coordinates, preventing rain-ripple drift between CPU reference output and the GPU shader.
- Atmosphere sun/moon and water wind vectors use scale-first normalization, avoiding overflow for very large but finite inputs. SH irradiance normal evaluation uses the same overflow-safe normalization approach.

### Performance and PS language

- The PS token regex and indentation regex are compiled once per worker rather than rebuilt on every request.
- PS source tokenization normalizes LF, CRLF and legacy CR line endings before scanning. All three produce identical token values, line numbers and editor columns.
- UTF-16 token columns are accumulated as the lexer iterator advances. Each code point is visited once; no per-character offset array or repeated prefix encoding is required. Editor-facing positions remain UTF-16 based, including astral Unicode.
- The game loop reuses its owner-lookup and filtered-physics scratch Maps; draw-command owner resolution no longer performs a linear Scene Object search for every command.

### UI, security and documentation

- Native select controls receive the same visible keyboard-focus treatment as buttons, links, inputs and textareas.
- Responses explicitly deny camera, microphone and geolocation permissions because the current public editor does not use those browser capabilities.
- Public process execution remains fail-closed. PR200 does not add a public code sandbox, cloud tenant service or payment activation.
- The ZIP64 exporter rejects drive-absolute paths, backslash traversal, NTFS alternate-stream names, reserved Windows device names, control characters, trailing-dot/space path components and overlong UTF-8 path fields. Entry names are NFC-normalized and duplicate detection is case-insensitive, preventing cross-platform extraction collisions without changing the existing archive format.
- The architecture and release-blocker references record revised ownership, memory, export-path and validation boundaries. Existing CDN dependencies and the absence of deterministic artifact manifests/checksums remain documented limitations.

## Required validation

CI must pass the complete Python, C++17, JavaScript, PGEI standalone, browser-comparison, and Windows/macOS native compile jobs. Targeted tests cover:

- staged GPU resource recovery, source-provider recovery and rollback;
- CPU-shadow accounting, same-range write compaction, growth limits, and rejection when a recovery source is missing;
- staged shader compilation, commit and rollback;
- pipeline handle release and full Graphics Core backend recovery;
- frame scratch-map reuse;
- cached PS lexer behavior, UTF-16 column positions, and LF/CRLF/CR source compatibility;
- security headers and least-privilege browser permissions;
- keyboard focus styling;
- ZIP64 path traversal, Windows extraction collisions, Unicode normalization and filename-length boundaries;
- canonical atmosphere color packing, ordered fog planes, typed water RGB input and malformed optical-channel rejection;
- TSL CSM invalidation after parent camera-rig movement.

## Explicit validation boundary

Mock-backend recovery tests and compile-only native jobs do not prove behavior on physical GPU hardware. Browser CI does not prove visual parity across every browser, GPU driver, Android device or large-world asset. Visual qualification for GI, shadows, water, atmosphere, temporal effects and PVCS still requires the project's documented capture/measurement process. These claims must remain marked unverified until those measurements exist.

No completed-work claim in this document is a substitute for the latest CI run or deployed-service health check.