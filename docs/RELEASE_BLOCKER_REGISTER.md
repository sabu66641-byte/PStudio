# PStudio Release Blocker Register

Audit baseline: 2026-12-05  
Tracking PR: #143  
Scope: source-backed release risks, documented incomplete capabilities, and operational/legal gates

## Reading this register

The preceding audit used 114 numbered observations. That number is an inventory count, **not** a claim that 114 independent exploitable bugs were reproduced. This expanded register contains 141 entries: six P0 gates plus 135 numbered P1–P3 work items. The inventory combines confirmed code facts, documented product limitations, unverified operational controls, and capabilities that have not yet been implemented. This register preserves that distinction.

Status labels:

- **CONFIRMED** — directly observed in the current main-branch source or repository metadata.
- **DOCUMENTED LIMITATION** — the repository's own documentation or PR description states the limitation.
- **UNVERIFIED** — the audit did not find adequate evidence either way; deployment access or a dedicated test is required.
- **MITIGATED IN PR #143** — a fail-closed mitigation has been committed to this PR branch; it is not yet in main or deployed.
- **FUTURE RELEASE GATE** — not an active vulnerability in the currently exposed feature set, but must be closed before the related feature is offered.

Do not convert an UNVERIFIED item into a confirmed vulnerability without evidence. Do not describe a FUTURE RELEASE GATE as an existing production defect. A task is complete only when its acceptance criteria and regression evidence are attached.

## P0 — public execution and cross-user control

### P0-01 — Native process execution without an OS sandbox
- Status: CONFIRMED in main; MITIGATED IN PR #143 by fail-closed route gating.
- Evidence: app.py compiles generated C++17 and launches the resulting executable directly from the Flask worker. The timeout and stdout/stderr caps do not provide filesystem, network, memory, syscall, process-tree, or user isolation.
- Impact: untrusted source is executed with the web worker's operating-system permissions; CPU/memory exhaustion and access to resources available to that process are not bounded by the current wrapper.
- PR #143 change: public /run returns 503 before parsing or process creation. Existing request-body, source, stdin, and concurrency checks remain.
- Remaining acceptance: a dedicated unprivileged sandbox worker; no inherited secrets; isolated temporary filesystem; deny-by-default network; CPU, memory, PID, file-size, descriptor, and wall-time limits; process-group/descendant termination; immutable runtime image; adversarial regression suite; deployment verification.
- Release rule: do not re-enable /run until every acceptance item passes. A container name or timeout flag alone is not sufficient evidence of isolation.

### P0-02 — Unauthenticated Discord control API with process-global Bot state
- Status: CONFIRMED in main; MITIGATED IN PR #143 by disabling all four public endpoints.
- Evidence: /discord/start, /discord/stop, /discord/send, and /discord/status were publicly reachable without authentication or ownership checks. Bot state was held in one process-global variable.
- Impact: an arbitrary caller could attempt to start, stop, inspect, or send through a Bot shared by other visitors; the API did not establish which user owned the Bot or supplied token.
- PR #143 change: each endpoint now fails closed with 503. The start stub does not read or retain a submitted token.
- Remaining acceptance: per-user authorization, Bot ownership records, encrypted server-side secret storage, tenant-scoped lifecycle, token rotation/revocation, audit events, abuse limits, and multi-worker behavior tests.
- Release rule: never restore process-global shared Bot controls. The API stays disabled until tenant isolation is implemented and tested.

### P0-03 — Process-tree and resource containment
- Status: CONFIRMED as a gap in the current runner design; covered by P0-01 mitigation.
- Evidence: the bounded process helper tracks one direct child process and output streams. It is not a documented OS sandbox or a proven descendant-process containment layer.
- Acceptance: terminate the entire job cgroup/process group on timeout, output breach, disconnect, or worker shutdown; enforce CPU, RAM, PID, I/O, and descriptor ceilings at the OS boundary.

### P0-04 — Public compute-endpoint abuse controls
- Status: CONFIRMED / partially mitigated in PR #143; deployment-wide controls remain unverified.
- Evidence: public request-processing endpoints can consume parsing, compilation, CPU, memory, and worker capacity. A process-local semaphore alone is not a per-user or edge-wide rate limit.
- PR #143 change: /compile, /game/prepare, and /native/ecs/export now share a two-slot non-blocking per-worker source-processing budget and return 503 with Retry-After when full. /run remains disabled.
- Limitation: this is per process and does not aggregate across multiple web workers or auto-scaled instances.
- Acceptance: reverse-proxy/WAF rate limits, endpoint-specific quotas, bounded queueing, request cancellation, deployment-wide concurrency budgets, telemetry, and load tests. Do not rely on a process-local semaphore as a multi-instance quota.

### P0-05 — Authentication and tenant ownership before shared server-side resources
- Status: CONFIRMED absence of an account/tenant ownership model in the audited main implementation; FUTURE RELEASE GATE for cloud or collaboration features.
- Current scope: projects/assets are largely browser-local; do not imply that an existing cloud account service is available.
- Acceptance before server-side projects, storage, teams, or remote jobs: account identity, authorization matrix, tenant-scoped data access, object ownership checks, session lifecycle, revocation, CSRF policy, audit trail, and cross-tenant isolation tests.

### P0-06 — Payment activation is not implemented and must stay disabled
- Status: CONFIRMED that PR #143 contains only donation amount-validation foundations; no live checkout or payment confirmation flow is included.
- Required before any paid checkout: durable pending contribution/subscription records, provider-hosted checkout, server-created price terms, signed webhook verification, event idempotency, reconciliation, refunds, cancellations, proration rules, and a production kill switch.
- Legal/age gate: Japanese commercial disclosures, privacy and retention terms, provider eligibility, guardian involvement, and qualified legal/accounting review must be completed before live billing.
- Release rule: do not present Creator Donation, Creator Support, Pro, or Ultra as purchasable until their actual lifecycle is shipped and reviewed.

## P1 — reliability, persistence, export, and production integration

### Runtime and API surface
1. Public /compile has bounded input size but needs edge rate limits and aggregate compute budgets.
2. Public /game/prepare validates scripts but needs abuse/load testing and request cancellation.
3. Public /native/ecs/export validates and packages source but needs abuse limits and archive-size/resource acceptance tests.
4. Parser worst-case time and memory behavior have not been comprehensively benchmarked against adversarial input.
5. The compiler process has timeout/output bounds but no proven compiler memory/CPU budget.
6. The current semaphore is process-local rather than deployment-wide.
7. The normal ps path and browser game-script path have different semantics; their boundaries need explicit compatibility tests.
8. Error responses should be checked for accidental path, environment, token, and stack-trace disclosure.
9. Network helper behavior in network.py needs a dedicated SSRF and destination-policy audit before any user-controlled URL reaches it.
10. The deployed Gunicorn worker count, timeout, request limits, and reverse-proxy behavior need production configuration evidence.

### Persistence and data recovery
11. Main projects/assets rely heavily on browser-local storage; server-side cloud sync is not a shipped capability.
12. There is no demonstrated account-level project ownership or cross-device restore workflow.
13. Project backup archive limit is documented as 64 MiB while GLB import supports up to 1 GiB; this is a portability mismatch.
14. Backup/restore needs compatibility tests across schema versions.
15. Large asset backup needs streaming or chunked processing rather than assuming the import ceiling is a safe backup ceiling.
16. OPFS/IndexedDB quota, permission denial, eviction, and browser-private-mode behavior require real browser acceptance.
17. Storage-full behavior must preserve existing data and provide clear export/recovery paths.
18. Multi-tab write conflicts and interrupted writes require explicit tests.
19. Sync conflict policy and deletion propagation are not implemented as a complete service.
20. User-visible retention, deletion, and data-export procedures need to match the actual storage design.

### Build and deployment artifacts
21. Standalone Web build support must be evaluated against the current main branch, not inferred from the open Draft PR #2.
22. PR #2 is Draft/stacked and must not be treated as merged or generally available.
23. The Web player currently has documented CDN/network dependencies; offline and air-gapped output are not established.
24. ZIP64 package correctness does not alone prove a package boots on a clean static host.
25. Build output needs deterministic manifests, checksums, dependency provenance, and reproducibility checks.
26. Full Windows game package output is not established.
27. Full macOS game package output is not established.
28. Full Android game package output is not established.
29. A native ECS sample export is not equivalent to a complete native game executable.
30. Exported runtime, asset-relative paths, fonts, audio, and optional modules need clean-machine smoke tests.

### Graphics backend and PGEI
31. Production rendering still depends on Three.js r187; the independent renderer transition is not complete.
32. WebGPU and WebGL2 must remain staged; WebGPU must not become the default production path without full acceptance.
33. PR #140's PGEI Phase 12 integration is Draft and must not be treated as production-complete.
34. PR #140 had a JavaScript regression mismatch for negative zero (-0 vs 0).
35. PR #140's visual comparison path had an undefined comparisonContract reference.
36. Because the visual comparison failed, that PR did not establish image parity.
37. PGEI comparison must use the same scene, camera, time, canvas, renderer, resolution, color space, and exposure.
38. Visual acceptance needs MAE, changed-pixel ratio, SSIM, luminance, color difference, and temporal stability.
39. Rendering comparisons also need CPU/GPU timing and memory measurements with the measurement method recorded.
40. The exact renderer/Canvas used by the app must be asserted rather than inferred from global state.
41. WebGPU device-loss and backend initialization failure need deterministic fallback tests.
42. External GLSL ShaderMaterial adapters remain a migration risk.
43. TAA/SMAA and post-processing parity need isolated tests before migration.
44. Three.js addon/version coupling needs a version-upgrade regression matrix.
45. The old documentation's Three.js r160 references conflict with the current package dependency r187.
46. PVCS visual compensation is a candidate-control system, not proof of identical quality/performance on all devices.
47. Quality compensation must be reviewed for visible scene drift, temporal flicker, and shadow/light inconsistency.
48. Real hardware/browser coverage must be documented separately from source-level tests; a local phone is not the sole acceptance environment.

### Asset loading and frame stability
49. GLTF/GLB parsing can use a Worker in documented paths, but final Three.js object reconstruction and GPU upload still require main-thread work.
50. Large texture uploads can cause frame stalls.
51. The 1 GiB import ceiling is not evidence that a 1 GiB model is stable on low-memory devices.
52. Asset loading needs cancellation, progress, bounded concurrent imports, and cleanup after failure.
53. Partial scene construction failures need transactional rollback.
54. Texture decode/upload scheduling needs frame-budget tests.
55. LOD and frustum culling need large-scene correctness tests, not only unit tests.
56. GPU resource disposal must be checked across repeated import/delete/reload cycles.
57. Resource registry estimates are not total browser or physical GPU memory measurements.
58. GPU timer-query support varies by browser/GPU; fallback telemetry must not be presented as exact GPU utilization.

### CI, branch integrity, and release verification
59. PR #140's known failing checks must be fixed before that PR can establish its acceptance claim.
60. PR #143's CI must be checked at its newest head SHA after every final push.
61. Main's green CI at an older commit does not certify current open Draft PRs.
62. Old/stale Draft PRs need a dependency graph and merge-order decision.
63. Stacked PRs must not be merged out of order or assumed to contain only their visible final delta.
64. CI must test the supported Python and Node versions used by deployment.
65. C++ compiler availability and version must be asserted in CI and production.
66. Native platform jobs must report their supported backend coverage accurately.
67. Test fixtures must not silently substitute for browser/GPU behavior.
68. Build and test failures must be retained as release evidence, not only transient logs.

## P2 — incomplete engine capabilities and technical debt

### ECS and runtime
69. ECS migration is not fully complete; legacy scene, renderer, and physics bridges remain.
70. Runtime Component/System ownership needs continued migration and consistency tests.
71. Dynamic core-module loading is incomplete; many scripts remain loaded as core scripts.
72. Cross-module lifecycle failure and dependency cleanup need broader tests.
73. Runtime save/load semantics are not complete for every system.
74. Save format versioning and migration need explicit compatibility contracts.
75. 2D World Partition and streaming are incomplete.
76. Large-world streaming needs memory-pressure, cancellation, and boundary-transition tests.
77. Multiplayer networking is not implemented as a complete engine subsystem.
78. Replication authority, prediction, reconciliation, and transport security are future work.
79. The full Audio Mixer is not implemented.
80. Spatial audio, buses, effects, automation, and platform parity remain incomplete.
81. General-purpose physics coverage is incomplete.
82. Continuous collision detection needs additional coverage.
83. Joint/constraint support is incomplete.
84. Deformable-mesh physics is incomplete.
85. Dynamic NavMesh generation/update is incomplete.
86. Navigation path validation and agent crowd behavior need broader tests.
87. Advanced IK and retargeting are incomplete.
88. Animation event/Hitbox timing and deterministic playback need further acceptance.
89. General AI authoring/runtime facilities are incomplete.

### Rendering and native engine
90. Clustered lighting does not yet cover the complete target for specular/PBR, point-light shadows, and spot-light coverage.
91. Dynamic GI is a raster-captured one-bounce SH approximation, not full multi-bounce or path-traced GI.
92. Water is a rendering approximation, not a fluid simulation.
93. Refraction, reflection, and temporal stability need scene-level regression tests.
94. Virtual texture mip-chain coverage is incomplete.
95. Virtual texture anisotropic border handling is incomplete.
96. GPU feedback and KTX2 virtualization remain incomplete.
97. Occlusion uses CPU BVH ray tests rather than a complete GPU occlusion path.
98. GPU memory tracking does not account for every Three.js allocation.
99. Resource Manager registration is not yet a universal ownership mechanism for every runtime resource.
100. Native GPU compute is not supported by the SDL3 backend.
101. Native C++17 export is currently a source/sample package, not a full production game compiler/runtime.
102. Windows/macOS/Android backend parity needs a feature-by-feature matrix.
103. Device-loss recovery and GPU resource recreation need deeper cross-backend tests.

## P3 — commercial operations, governance, and polish

104. Pro subscription is not a live, end-to-end product.
105. Ultra subscription is not a live, end-to-end product.
106. Cloud storage and account sync are not implemented as a complete hosted service.
107. Cache quotas and plan enforcement are not backed by an authoritative server-side entitlement service.
108. Compile priority by plan is not implemented as an authenticated fair scheduler.
109. Logo-removal entitlement is not implemented end-to-end.
110. Backup/history entitlements and restore lifecycle are not implemented end-to-end.
111. Student Pass verification needs minimal-data design, privacy review, and abuse controls.
112. Monthly Creator Support is not a complete recurring billing lifecycle.
113. Creator Donation is only a validated one-time amount contract in this PR; no payment is live.
114. Cancellation, period-end access, downgrade, proration, refund, receipt, and dispute flows need provider-backed lifecycle tests.
115. Team collaboration, invitations, roles, and shared billing are future work.
116. Asset library/marketplace requires publishing moderation, provenance, takedown, and license workflows.
117. Usage dashboards and support workflows need verified backend telemetry.
118. Operational monitoring, alerting, uptime reporting, and incident response are UNVERIFIED and require deployment review.
119. Backup retention and disaster recovery are UNVERIFIED and require restore drills.
120. Security contact, vulnerability disclosure, and incident communication procedures need definition.
121. Terms of Service, Privacy Policy, retention/deletion disclosures, and support policy need qualified review and must match shipped behavior.
122. Japanese commercial disclosures and tax/payment treatment need qualified review before selling.
123. Repository license metadata is unset in the inspected GitHub repository response; choose and publish a license before commercial redistribution.
124. Third-party package, font, model, texture, sound, shader, and sample-asset licenses need a machine-readable inventory.
125. Dependency versions use broad ranges in requirements.txt; confirm lockfile strategy and reproducible deployment.
126. npm dependency lock/reproducibility needs confirmation; do not claim deterministic installs until verified.
127. Automated dependency vulnerability and license scanning needs CI integration.
128. README and architecture docs need version synchronization and a clear supported-feature matrix.
129. Marketing copy must distinguish implemented, experimental, and planned features.
130. Public status page, release notes, compatibility policy, and deprecation policy are not established.
131. Customer support and abuse-reporting operations need an owner and response process.
132. Accessibility, keyboard-only operation, and localization completeness need structured acceptance.
133. Browser support matrix and minimum hardware guidance need evidence.
134. Long-duration stability tests (including memory/resource leak checks) need a repeatable CI or scheduled environment.
135. Load/capacity testing needs a documented target workload and scaling policy.

## P0 acceptance checklist for this PR

- [x] Public /run no longer parses or launches native code in the default public application path.
- [x] Public Discord status/start/stop/send endpoints fail closed with 503.
- [ ] Regression tests for all above endpoint behavior pass in CI.
- [ ] PR #143 CI is green on the final head SHA.
- [ ] Deployment configuration is inspected to confirm the public service is running the reviewed commit and not an older or manually overridden build.
- [ ] A real OS-level sandbox is implemented and passes adversarial isolation tests before /run can be re-enabled.
- [ ] Discord authentication and tenant ownership are implemented before any Discord endpoint can be re-enabled.
- [ ] Edge-wide abuse/rate limiting is configured and load-tested.
- [ ] Payment endpoints remain absent/disabled until the full provider-backed lifecycle and legal/guardian gates are passed.

## Execution order

1. Preserve the fail-closed gates from this PR; do not restore unsafe endpoints to improve a superficial feature checklist.
2. Pass the focused P0 regression tests and full repository CI.
3. Verify deployment settings and edge controls.
4. Design the OS sandbox as a separate, testable execution service.
5. Implement identity and tenant ownership before introducing shared cloud resources.
6. Fix the known PGEI CI failures in its own isolated scope; do not mix renderer migration into public security hardening.
7. Resolve persistence, backup, export, and browser acceptance gaps.
8. Keep paid checkout disabled until all lifecycle, operational, and legal gates are closed.

## Governance

PR #143 is the requested consolidation point. This umbrella register does not mean every P1–P3 item is implemented by this PR. Each code change must remain reviewable, preserve existing PS and renderer behavior outside the explicit safety gates, include targeted regression tests, and be reported with exact verification evidence. No main-branch merge is implied by this register.
