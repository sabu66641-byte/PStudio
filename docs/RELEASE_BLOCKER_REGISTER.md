# PStudio Release Blocker Register

Audit baseline: 2026-12-07  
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
- Status: CLOSED FOR CURRENT PUBLIC SCOPE; the public /run endpoint remains fail-closed.
- Evidence: /run returns HTTP 503 before tokenization, compilation, or subprocess creation. The regression test asserts that the tokenizer is never called. No public route currently launches generated native code.
- Boundary: this closes the active public-execution exposure by not offering server-side native execution. It does not implement a sandbox.
- Future re-enable gate: dedicated unprivileged sandbox worker; no inherited secrets; isolated temporary filesystem; deny-by-default network; CPU, memory, PID, file-size, descriptor, and wall-time limits; process-group/descendant termination; immutable runtime image; adversarial isolation suite; deployment verification.
- Release rule: /run must remain disabled until every future re-enable criterion passes. A container name or timeout flag alone is not sufficient evidence of isolation.

### P0-02 — Discord integration retired from product scope
- Status: RESOLVED BY REMOVAL IN PR #143; no Discord Bot runtime or public control API is retained.
- Evidence: the previous implementation exposed process-global Bot state without authenticated ownership. The normal PS interpreter also contained Discord-specific side effects.
- PR #143 change: remove the Discord runtime module, interpreter built-ins, public routes, dependency, dedicated tests, and product documentation. Retain the general PS interpreter and its execution limits.
- Remaining acceptance: none for the removed feature. If Discord is proposed again, treat it as a new feature requiring authentication, tenant ownership, secret management, rate limiting, and multi-worker isolation before implementation.
- Release rule: do not reintroduce Discord Bot execution or public endpoints as part of the core engine.

### P0-03 — Process-tree and resource containment
- Status: CLOSED FOR CURRENT PUBLIC SCOPE; no public request path launches a child process.
- Evidence: public /run fails closed before process creation. The legacy bounded-process helper is not reachable from a public execution route.
- Boundary: process-tree containment is not claimed to exist. It remains a mandatory gate for any future sandboxed runner.
- Future re-enable gate: terminate the entire job cgroup/process group on timeout, output breach, disconnect, or worker shutdown; enforce CPU, RAM, PID, I/O, and descriptor ceilings at the OS boundary.

### P0-04 — Public compute-endpoint abuse controls
- Status: APPLICATION-LEVEL MITIGATION IMPLEMENTED; the Render Start Command correction is **VERIFIED** (rechecked 2026-12-07).
- Evidence in source: /compile, /game/prepare, and /native/ecs/export have bounded request bodies, a process-local concurrency gate, per-client endpoint quotas, and per-client aggregate quotas. Rate-limit responses return HTTP 429 and Retry-After. The client key uses Render's CF-Connecting-IP header, not caller-controlled X-Forwarded-For.
- **Live deployment verification (2026-12-07):** Render's service-level Start Command now exactly matches the Gunicorn command in the repository Procfile: \`gunicorn app:app --workers 1 --worker-class sync --timeout 30 --graceful-timeout 10 --limit-request-line 4094 --limit-request-fields 100 --limit-request-field_size 8190\`. Render's service configuration reports this command, and the latest deployment at commit \`2573d558851c1f6f97e8068ccacc39786168c467\` is \`live\`. Build Command remains \`pip install -r requirements.txt\`. This verifies the configured command and deploy state; it is not an endpoint load-test result.
- Platform boundary: the service currently reports one Free instance and one Gunicorn worker; the limiter remains process-local and is not a distributed quota. Keep this single-worker assumption explicit. Do not increase worker/instance count until quota state is moved to shared storage or another cross-worker enforcement mechanism is proven.
- A minimal `GET /healthz` liveness endpoint now returns only `{\"status\":\"ok\"}` with `Cache-Control: no-store`. The Render service's `healthCheckPath` is still empty in the inspected configuration; set it to `/healthz` separately and verify Render reports the service healthy. This endpoint is a process liveness signal only, not a dependency/readiness, load, or end-to-end health test.
- Observability evidence: the latest queried error-log window returned no error records, but CPU, memory, HTTP-latency, and request-count metric queries returned no data. Empty metrics are unavailable evidence, not proof of healthy load behavior.
- Remaining acceptance: run representative and adversarial endpoint load tests against the deployed service; inspect logs and populated metrics under controlled traffic; validate reverse-proxy client identity behavior. If moving to multiple workers/instances or another plan, replace process-local quota state with distributed storage before scaling.
- Do not describe Render's network DDoS protection as a substitute for endpoint quotas.

### P0-05 — Authentication and tenant ownership before shared server-side resources
- Status: CLOSED BY CURRENT PRODUCT SCOPE; future release gate for any shared server-side resource.
- Current scope: project and asset data remain primarily browser-local; the public service does not expose account-backed project storage, team collaboration, or remote user jobs.
- Release rule: do not add shared server-side projects, storage, teams, or remote jobs until account identity, authorization matrix, tenant-scoped data access, object ownership checks, session lifecycle, revocation, CSRF policy, audit trail, and cross-tenant isolation tests are implemented.

### P0-06 — Payment activation is not implemented and must stay disabled
- Status: CLOSED BY CURRENT PRODUCT SCOPE; no live payment activation is exposed.
- Evidence: the repository contains donation amount validation only; it does not implement checkout, payment confirmation, subscription entitlements, or provider webhooks.
- Release rule: keep Creator Donation, Creator Support, Pro, and Ultra non-purchasable until durable pending records, provider-hosted checkout, server-created price terms, signed webhook verification, idempotency, reconciliation, refunds, cancellations, proration, and a production kill switch are implemented.
- Legal/age gate: Japanese commercial disclosures, privacy and retention terms, provider eligibility, guardian involvement, and qualified legal/accounting review must be completed before live billing.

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
9. RESOLVED FOR THE STANDALONE HELPER: `network.py` now validates every DNS answer as globally routable, pins the validated socket addresses to prevent a second-resolution/DNS-rebinding gap, revalidates redirects, disables environment proxies, and strips Authorization/Cookie/Proxy-Authorization across origins. Eight dedicated regression tests are in `tests/test_network_security.py`. The helper remains intentionally unreachable from public PS/game-script APIs.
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
33. PR #140 is merged (2026-12-05), but it delivers an opt-in PGEI Scene/Asset path, not application-wide renderer migration; Phase 12 remains incomplete.
34. RESOLVED: the current shared RGB-to-Lab comparison helper canonicalizes floating-point values around mathematical zero (including -0) before returning Lab coordinates; this removes the negative-zero representation mismatch in the comparison metric path.
35. RESOLVED: the current Playwright visual-comparison harness defines one frozen comparisonContract and passes it explicitly to both browser capture paths.
36. The historical comparison-harness failure is resolved. PR #146's real-browser comparison/rollback job passes, but its 320×180 Studio scene is a smoke/calibration workload and does not establish production-scene visual parity. Recomputed from the attached CI artifact with the repository's comparison definitions: MAE 16.7053/255, changed-pixel ratio 0.9114, global luminance SSIM 0.953524, mean Delta E76 6.82025, and normalized mean-luminance difference 0.06118. These values pass only the broad smoke envelope and show material remaining radiometric differences.
37. The current opt-in Studio comparison now fixes the same named scene/environment, camera, simulation time, canvas dimensions, resolution, output color space and authored exposure (1.12) for both renderers; representative production scenes remain unverified.
38. The Studio comparison records MAE, changed-pixel ratio, SSIM, luminance, CIE76 color difference and temporal delta. Current thresholds are broad smoke-test bounds, not strict production acceptance thresholds.
39. CPU submission time, GPU timer-query samples, browser heap and backend telemetry are kept as distinct measurement domains; GPU time or physical GPU memory remain explicitly unavailable when the platform does not expose them.
40. The current browser comparison asserts the actual WebGL2 reference backend, PGEI renderer identity, canvas ownership, visibility and drawing-buffer dimensions.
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
59. The historical PR #140 comparison/check failures are cleared for the current merged baseline: PR #146's exact head passed all five required jobs, including the repository suite, standalone PGEI tests, browser comparison/rollback and Windows/macOS adapter compile jobs.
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
81. General-purpose physics coverage remains incomplete. PR #155 (merged 2026-12-07 as `3d3ca4729bc2273469064b8090ba87ef0f353e06`) adds PS-accessible 2D Box, Circle, Capsule and strictly convex Polygon bodies, deterministic spatial-hash broadphase, convex SAT narrowphase, mutual category/mask filtering, sensors, fixed-step response and bounded counters. CI passed 934 Node/Python integration tests plus PGEI browser comparison/rollback and Windows/macOS adapter builds on the exact latest PR head. This closes the missing 2D collider shape-family slice only; the 2D solver has no angular dynamics, arbitrary concave decomposition, general CCD or joints, and the separate 3D path remains character-focused rather than a general rigid-body solver.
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

## P0 acceptance checklist

- [x] Public /run fails closed before parsing or native process creation; regression test verifies the tokenizer is not called.
- [x] Process-tree containment is not falsely claimed; no public route launches a child process in the current product scope.
- [x] Discord Bot runtime, PS side-effect built-ins, public routes, dependency, and dedicated tests are removed.
- [x] Source-processing endpoints have request-size limits and a shared per-worker concurrency gate.
- [x] Source-processing endpoints have per-client endpoint and aggregate request quotas with HTTP 429 / Retry-After behavior.
- [x] Render Free's single-instance / single-worker topology is explicit in the Procfile; the in-memory limiter is not represented as a distributed quota.
- [x] Account-backed shared storage, collaboration, and remote jobs remain outside the exposed product scope.
- [x] Live payment and paid entitlements remain disabled; donation validation is not a payment service.
- [x] CI passed on the current P0 hardening and deployment-documentation heads; the moon-rendering main head also passed all five required jobs.
- [x] Render service configuration and the live code deploy were verified on 2026-12-07. The configured Start Command exactly matches the Procfile Gunicorn command; code commit `6bb5a96d88817a8a434ff7f31ad33a43f9aec853` reached `live`.
- [ ] Live Render smoke/load tests confirm 413, 429, 503, recovery after quota reset, and acceptable latency/memory under expected usage.
- [ ] Before enabling /run, implement and adversarially verify a real OS-level sandbox and process-tree resource containment.
- [ ] Before adding shared server-side resources, implement tenant identity/authorization and cross-tenant isolation tests.
- [ ] Before enabling payments, complete the full payment lifecycle and qualified legal/guardian review.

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

## Render Free deployment contract (P0)

The current public service is deployed as a Render Web Service on the Free compute plan. The repository-side safety assumptions are:

- One Render Free instance and one Gunicorn sync worker; the live service configuration was read directly on 2026-12-07. No horizontal scaling is assumed.
- The per-client source API limiter is in-memory and is valid only while this single-worker/single-instance contract remains true. It resets when Render restarts or redeploys the service.
- Render's Cloudflare edge provides network DDoS protection and overwrites `CF-Connecting-IP`; application rate limiting uses that header. Caller-supplied `X-Forwarded-For` is deliberately not trusted.
- Request bodies are capped at 2 MiB; individual PS source is capped at 512 KiB; source-processing concurrency and per-client request quotas are bounded.
- Gunicorn has an explicit worker timeout and request-header limits to constrain slow or malformed requests. The in-memory limiter is bounded to 4,096 keys; it resets only when the service process restarts or redeploys.
- Render Free has 512 MiB RAM, an ephemeral filesystem, one-instance limit, and idle spin-down. No server-side user data or security state may rely on local disk persistence.

Deployment references: [Render DDoS protection](https://render.com/docs/ddos-protection), [Render Free instance limitations](https://render.com/docs/free), [Render Free compute plan](https://render.com/docs/compute-plans), and [Render's guidance on application-layer abuse and client IP headers](https://render.com/articles/how-render-handles-ddos-attacks).

**Live configuration verified 2026-12-07:** the Render service reports the exact Gunicorn Start Command in the repository Procfile and `pip install -r requirements.txt` as its Build Command. The latest code deployment `6bb5a96d88817a8a434ff7f31ad33a43f9aec853` reached `live`. A later documentation-only main commit was merged after that code deployment; it does not change the deployed runtime. This confirms configuration and deploy state only, not request/load acceptance.


## P1 reassessment — 2026-12-05 (PR #144 / PR #145)

The following entries have been re-evaluated against the current main baseline and the parser-hardening branch. This is a status clarification, not a declaration that all P1 work is complete.

- **P1-01 / P1-02 / P1-03 — source API abuse controls:** application-level per-client endpoint and aggregate quotas, bounded request size, and a per-worker concurrency gate are implemented by PR #144. Live Render load/latency/memory acceptance remains open.
- **P1-04 — parser worst-case resource behavior:** PR #145 adds total-token, per-line-token, indentation-depth, and expression-nesting bounds. Unary and exponentiation chains are parsed iteratively. The new regression tests and full CI must pass before this mitigation is accepted. This is not a substitute for a measured Render load test.
- **P1-06 — deployment-wide concurrency:** the limiter remains process-local. This matches the documented Render Free one-instance/one-Gunicorn-worker contract only; it is not deployment-wide protection if the topology changes.
- **P1-08 — error disclosure:** PR #145 changes native ECS export file-I/O failures to a generic HTTP 500 response and keeps the server path out of the response. Other API error paths still need a broader disclosure review.
- **P1-09 — SSRF / destination policy:** RESOLVED for the standalone helper on 2026-12-07. `network.py` validates HTTP(S) destination DNS answers as globally routable, pins the validated sockaddr into the actual connection (no second DNS lookup), revalidates redirects, disables environment proxies, and removes credentials/cookies on cross-origin redirects. Dedicated tests cover public/private/mixed answers, loopback, link-local, IPv6, pinned connection behavior and redirect handling. The helper remains unexposed through public Flask routes, PS built-ins and browser game scripts; do not expose it until a separate user capability, quotas, audit and egress policy is reviewed.
- **P1-10 — Render deployment evidence:** CONFIGURATION VERIFIED 2026-12-07. Render's effective service setting matches the repository Procfile's Gunicorn command exactly; Build Command is `pip install -r requirements.txt`; the current code deploy `6bb5a96d88817a8a434ff7f31ad33a43f9aec853` reached `live`. Endpoint load, populated metrics, and reverse-proxy identity behavior remain unverified.
- **P1-13 — backup versus GLB size:** the 64 MiB project-backup ceiling is an intentional client-side safety limit, not a promise to back up every GLB accepted by the 1 GiB import ceiling. Do not raise it to 1 GiB without a streaming/chunked archive design and browser-memory acceptance. The UI and documentation must make this distinction explicit.

### P1 acceptance still required

- [x] Confirmed deployed Render code commit and effective Start Command in the Render service configuration on 2026-12-07.
- Run bounded request/load tests against the deployed service and record response latency and memory.
- Run parser adversarial tests in CI and a representative browser workload.
- Complete the wider error-disclosure audit.
- Keep user-controlled network access unavailable until a separate capability/quotas policy is designed, even though the standalone helper now has an SSRF destination guard.
- Design large-project backup as a separate streaming/chunked feature before changing the 64 MiB ceiling.


## Completion-scope source integrity — 2026-12-07

PR #158 restored the canonical A–U source verbatim as `docs/PSTUDIO_A_U_REQUIREMENTS_VERBATIM.md` and merged it at `d986f88b1a6772d68c3155f0e4415a55b058fd49`. It contains 21 distinct areas and explicitly states that the entries are audit requirements, not a claim that every item is unimplemented. Use this source as the requirement baseline; use the 141-entry Release Blocker Register separately as the release-risk inventory.

PR #146 was merged on 2026-12-07 as `644b3d361397dc5c7708ba655009c90bbbdf76cf`. Its five required CI jobs passed on the exact PR head. It fixes the synthetic Studio comparison's exposure mismatch (both paths now use authored exposure 1.12), improves PGEI point/spot attenuation, diffuse/specular occlusion separation, clearcoat energy handling and normal-aware 3×3 PCF shadows. It does not promote PGEI to the default renderer or close the application-wide Three.js migration.

The Phase 11 PVCS / Phase 12 PGEI status remains partial: the roadmap records 70% / 55% at repository/API scope. The default editor renderer remains the Three.js/WebGL2 compatibility path. No visual-parity, device-wide performance-superiority or full feature-parity claim is authorized by the Studio smoke test.

**Render deployment update (2026-12-07):** the earlier `python app.py` discrepancy is resolved. The effective service-level Start Command is now the Gunicorn command recorded above, and the latest code deploy `6bb5a96d88817a8a434ff7f31ad33a43f9aec853` is live. Live workload/load tests and populated metrics are still open; the in-memory quota remains valid only for one worker and one instance.


## 2026-12-07 — 2D rigid-body shape acceptance

PR #155 is merged at `3d3ca4729bc2273469064b8090ba87ef0f353e06`. The exact head passed all five required checks: repository tests, PGEI standalone tests, PGEI browser comparison/rollback, Windows D3D12 adapter compile, and macOS Metal adapter compile. The repository test job reports 934 tests passed, zero failed.

Verified feature scope:
- Existing named Box API remains backward compatible.
- Added PS constructors for Circle, Capsule and convex Polygon.
- Strict 3–32 vertex polygon input validation rejects malformed, degenerate, concave, collinear, adjacent-duplicate and self-intersecting boundaries; unknown shape identifiers are rejected.
- Capsule ends use a bounded polygonal approximation (eight segments per semicircle).
- Shape-specific SAT contact handling participates in the deterministic fixed-step world, spatial hash, sensor events and mutual collision filters.
- Coincident circle centers resolve with a stable normal; a failed named-body replacement restores the previous valid body.

Do not infer full physics completion from this merge. Items 81–83 remain open at the general-purpose level: angular dynamics, broad continuous collision detection, joint/constraint solving and broader solver validation are still outside the implemented contract.


## 2026-12-07 — Adaptive rendering and device-content parity implementation

Branch `feat/verified-adaptive-rendering-parity-20261207` ports the safe, current-main implementation of the adaptive-parity work identified by the stale PR #125; the old PR branch is not merged because its base is substantially out of date.

The implementation enforces:
- Touch input no longer selects lower quality tiers, applies touch-specific pixel-ratio caps, reduces shadow maps, slows planar mirror refresh, or reduces GENESIS authored object density.
- The GENESIS source now uses stable counts for terrain tiles, trees, pine rows, city rows, blossoms, sky lanterns and vortex particles for the same scene/preset.
- The shared frame-budget controller changes reflection/GI/cloud/fog/contact-shadow budgets only from fresh GPU timer queries. CPU submission and frame pacing are not substituted for GPU time.
- If GPU timers are unavailable, frame pacing can propose a render-resolution decrease only through a reversible 30-sample A/B trial. It keeps the decrease only after at least 2.5% mean frame-interval improvement; otherwise it restores the prior scale and blocks further fallback downscales until reset.
- AO, SSR, cloud/fog pass quality, shadow tiers and temporal sampling can adapt only from fresh GPU timer queries. Physical memory-safety guards remain separate and observable.

Regression tests cover the verifier state machine, ineffective-trial rollback, shared-budget no-op without GPU timing, device-invariant GENESIS source parameters, and unchanged quality API defaults. This is a source/CI acceptance improvement, not a physical-device performance result; named Android/desktop captures, real WebGPU hardware parity and long-duration soak are still not evidenced by repository CI.


## 2026-12-07 — Q / SSRF destination guard

The standalone PS network helper now resolves and validates the complete DNS answer set and rejects non-global, private, loopback, link-local, multicast, reserved and mixed public/private results. It passes the validated sockaddr list into the HTTP(S) connection and connects directly to those pinned addresses, preventing a second DNS lookup between validation and socket creation. HTTP(S) redirects receive the same destination validation; environment-configured proxies are disabled; Authorization, Cookie and Proxy-Authorization headers are removed on cross-origin redirects. Tests cover IPv4, IPv6, IPv4-mapped IPv6, mixed records, DNS failure, pinned socket use and redirect handling.

This closes the standalone helper's destination-policy implementation gap. It does not make network access available to user PS scripts: the helper remains unreachable through public routes and normal game-script built-ins until a separate capability, per-user quota, audit and egress-control design exists.
## 2026-12-08 — verified rendering, performance and audio increments

The following merged PRs close specific implementation slices. They do not close the corresponding A–U domains wholesale.

- **PGEI instance submission and lifetime — PR #167, merged:** per-batch CPU instance staging is reused; transforms are prevalidated before GPU allocations; rejected scenes do not partially allocate instance resources; pruned/disposed batches release live staging capacity. The five required CI jobs passed on the merged head.
- **GI probe sampling — PR #168, merged:** structured SH probe grids use trilinear sampling, shared by realtime PBR material lighting and UV lightmap baking. This is still a raster-captured SH approximation, not full multi-bounce GI or path tracing.
- **Spatial audio — PR #171, merged:** camera-following HRTF spatial positioning, distance attenuation and native HTMLAudio fallback are available. This alone is not a complete audio mixer.
- **Scene-linear color grading — PR #173, merged:** bounded exposure/contrast/saturation/temperature/vignette/grain controls are composed into the PGEI WebGPU/TSL pipeline and the WebGL2 fallback; PS game scripts can invoke the control. Five required CI jobs passed. This does not establish physical-device color parity.
- **SH upload performance — PR #175, merged:** CPU staging storage is reused, unchanged immutable SH probe/grid descriptors skip redundant GPU uploads, and upload/allocation/cache-hit metrics are exposed. Five required CI jobs passed.
- **Audio master/category gain staging — PR #176 change set:** adds master gain and five software buses (music, sfx, ui, ambience, voice), per-emitter selection, Inspector enum choices, runtime cleanup and gain-preserving play-session stop. This is gain staging/routing, not yet a complete DSP mixer; reverb, EQ, effect graphs, automation, snapshots, occlusion, zones and device qualification remain outside this change set. Treat as merged only after its exact final head passes all required checks.

The renderer CI's Windows D3D12 and macOS Metal jobs are compile-only adapter checks. They are not physical GPU rendering, performance, thermal or long-duration device qualification. The PGEI migration also remains staged: Three.js r187 is still the default production renderer. The Nov 24 sky reference remains a protected quality baseline.

## 2026-12-11 — PR200 Quality Genesis reassessment (OPEN; not main or deployed)

PR #200 is a quality-consolidation change set, not a feature-expansion release. The following implementation slices have regression coverage on the PR branch; they are not marked as merged or production-verified until the final PR head is merged and deployed.

- **PGEI recovery ownership and rollback:** GPU backend replacement stages shaders, GPU resources, compute/render pipelines, lighting and clustered-lighting snapshots before selecting the candidate runtime. Compute, lighting and cluster mutations are quiesced during staging. GPU-domain records without a transactional recovery provider fail closed before replacement allocations begin. Resource CPU recovery shadows are counted against the shared CPU budget; geometry buffers read from the Geometry Core lease rather than retaining a second persistent geometry copy.
- **PGEI GPU resource lifecycle:** replacement geometry vertex/index/morph handles are resolved through live getters after recovery. Material/atmosphere/water uniform data is explicitly retained within a 1 MiB per-buffer cap. Lighting and clustered-lighting buffer growth stages a complete replacement pair and uploads the candidate contents before swapping it into the active backend; allocation or candidate upload failure destroys the candidate pair and preserves the previous pair.
- **PGEI numeric stability:** atmosphere sun/moon and wind normalization, water CPU/WGSL rain-fract parity and SH probe/normal calculations include extreme-value and negative-world-coordinate regression cases. These are correctness hardening changes, not a claim of improved visual parity.
- **Runtime and PS performance:** frame owner lookup and filtered physics command Maps are reused; the PS token regex is compiled once per worker; token columns are accumulated in one pass with UTF-16 editor semantics, avoiding a per-character offset array.
- **Security and editor interaction:** the editor denies unused camera, microphone and geolocation permissions through Permissions-Policy. Native select controls receive the shared visible keyboard-focus treatment.
- **Remaining visual validation:** current browser CI is still a smoke/rollback comparison. It does not prove the full production-scene parity, physical GPU behavior, hardware performance superiority or completion of Three.js r187 migration. GI remains an SH approximation; water remains an optical surface approximation.
- **Remaining platform and release scope:** public native process execution and payment remain fail-closed. Cross-device cloud sync, production-grade backup restore, full 2D/3D physics, animation authoring, general AI/NPC tooling, full DSP mixer, multiplayer, standalone native game packaging, and live service load/restore drills remain separate release gates.

### PR200 evidence boundary

The complete PR200 CI acceptance set must pass on the exact final PR head: repository Python/C++17/JavaScript regression tests, PGEI standalone tests, real-browser comparison/rollback, and Windows/macOS native adapter compile jobs. Compile-only native jobs and mock GPU transaction tests are not physical GPU device-loss qualification. Do not relabel any remaining UNVERIFIED, DOCUMENTED LIMITATION or FUTURE RELEASE GATE item as closed merely because PR200's targeted tests pass.
