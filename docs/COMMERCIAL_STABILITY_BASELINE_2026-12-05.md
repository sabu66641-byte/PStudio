# Commercial Stability Baseline — 2026-12-05

Status: audit baseline only. No production code is changed by this document.

Base revision: `6a7c9909e0ca416e32f462d5abba3876a28c1d1f` (main, 2026-11-28).

## Purpose

Establish a release-blocking stability and security checklist before changing production behavior. A source-level implementation is not considered verified until its focused tests and relevant runtime acceptance checks pass.

## Verified repository facts

- `/run` parses and validates PS, generates C++17, compiles it with `g++`, and executes the resulting process.
- The process helper enforces wall-clock timeout and stdout/stderr byte caps. It does not impose OS-level memory, filesystem, syscall, or network isolation.
- Discord REST routes and the PS Discord interpreter use process-global Bot state. The architecture audit records that the REST routes have no authentication or ownership check and are not safe for shared multi-tenant hosting.
- `/game/prepare` parses and validates browser game scripts and returns ASTs; game callbacks execute in the browser runtime, not once per server frame.
- `/native/ecs/export` emits a C++17/CMake source archive. This is not a complete native game executable export.
- The README documents browser-local project persistence and known storage quota limitations. The architecture document says browser/device and deployed-site checks are not replaced by unit tests.
- The architecture document explicitly states that the graphics engine is additive/opt-in and the current production renderer remains the active Three.js path. WebGPU production readiness remains gated by real hardware validation.

## Release blockers

### P0 — Untrusted code execution isolation

The public `/run` execution path is not an OS sandbox. Time/output limits alone do not prevent memory exhaustion, filesystem access, network access, or other host-level effects available to the child process.

**Release gate:** do not expose arbitrary public users to this endpoint on a shared production host until a per-execution OS/container sandbox is implemented and tested, or the endpoint is disabled for public multi-tenant use. A language-level allowlist is not a substitute for OS isolation.

### P0 — Multi-user ownership and Discord controls

Process-global Discord Bot state is shared between requests, and the REST control endpoints lack authentication/ownership enforcement.

**Release gate:** disable Discord control endpoints on shared public hosting until authentication, per-user ownership, credential isolation, lifecycle cleanup, and concurrency behavior are implemented and tested. Do not treat hiding UI controls as access control.

### P0 — Account, entitlement, and billing foundation

The inspected main-branch application code and architecture do not establish a complete account system, server-side entitlement enforcement, subscription lifecycle, or payment-webhook reconciliation.

**Release gate:** no paid plan should be advertised or charged until identity, server-side entitlements, payment-provider webhook verification/idempotency, cancellation/refund handling, and customer support paths are implemented and tested. This item requires a separate implementation audit; absence from the inspected files is not proof that no external integration exists.

### P1 — Browser and deployment acceptance

Automated Python/Node tests do not establish real WebGL/WebGPU behavior, IndexedDB quota recovery, GLB texture loading, mobile input, Render deployment behavior, or long-duration memory stability.

**Release gate:** maintain a browser/device acceptance matrix and record actual results. Do not mark untested device/browser combinations as supported.

### P1 — Export and persistence claims

Native ECS export must not be described as a full native game build. Standalone Web export is not confirmed on main by this audit. Browser-local project persistence has device/origin quota constraints.

**Release gate:** document exact supported export targets and verify save, reopen, backup, restore, and generated-build launch flows end to end.

### P1 — Current graphics integration CI

The previously inspected PR #140 had failing JavaScript regression and real-browser visual-comparison jobs. This baseline does not claim those failures are still current; rerun against the current head and inspect failure logs before merge.

**Release gate:** no graphics integration PR is merged while required CI checks fail. Keep the production renderer unchanged until visual, temporal, and performance gates pass.

## Required work sequence

1. Re-run CI on the current main head and record job-level results.
2. Reproduce and diagnose each failing test before changing implementation.
3. Add production feature gates for unsafe shared-host capabilities (C++ process execution and Discord control) only with explicit deployment behavior, user-visible errors, and regression tests.
4. Design and test OS-level execution isolation before re-enabling public arbitrary-code execution.
5. Add authentication, ownership checks, and server-side entitlements before paid subscriptions.
6. Run save/restore/export/browser acceptance tests on supported browsers and devices.
7. Merge only small, reviewed changes after focused tests and full CI pass.

## Verification rules

- Do not claim a bug is fixed based only on a code edit.
- Do not claim full test coverage from a passing unit suite.
- Do not merge a draft PR or bypass failing required checks.
- Preserve PS compatibility, existing project data, current production rendering quality, and rollback paths.
- Keep Three.js independence and new language adapters out of the critical stabilization path unless a reproduced blocker requires them.

## Current result

This commit records the release-blocking baseline only. It does not fix the listed blockers and does not change `main` or the production deployment.
