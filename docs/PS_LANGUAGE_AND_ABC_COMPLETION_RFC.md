# PStudio A-C Completion Architecture RFC
Date: 2026-12-05
Status: Proposed architecture. This document is not a completion claim.

## 0. Product invariants

1. PS remains the primary authored language and a first-class identity of PStudio. Existing PS projects and syntax must not be silently discarded.
2. C++ is not a cosmetic export format. It is the native execution backend that lets PS use ahead-of-time compilation, C++17 optimization, RAII, templates, the standard library, platform SDKs through reviewed bindings, and mature native build tooling.
3. The compiler owns language semantics. The editor, browser preview, native backend, and 2D APIs consume shared syntax and semantic contracts rather than independently reimplementing PS behavior.
4. Browser preview and native production execution may use different backends, but the same PS program must have explicitly specified observable semantics. Unsupported backend features must produce diagnostics, never silently diverge.
5. Existing project formats and the current browser game runtime remain compatible during migration. New syntax is opt-in until compatibility and migration tests pass.
6. User-authored PS source is never executed as arbitrary native code on the public service. Native compilation/export is a build-artifact workflow; execution requires an explicit trusted local/runtime boundary.

## 1. Target architecture

    .ps files
      -> Lexer and Parser (exact source spans)
      -> Name resolution, type checking, definite assignment, effect checks
      -> Typed, backend-neutral PS IR
          -> Editor Language Service
          -> Browser preview compatibility backend
          -> C++17 native backend
               -> C++ translation units + source map + build manifest
               -> CMake build driver
               -> native executable/library + symbols + packaged assets

The typed IR is the semantic boundary. Do not add language features by directly generating C++ from parser nodes. Do not let the editor infer semantics from regular expressions.

## 2. PS language design

### 2.1 Compatibility and versioning
- Existing unannotated syntax remains valid under the current language version.
- Add an explicit language version to project/build metadata. Old projects default to the legacy-compatible version.
- New syntax is introduced behind a versioned grammar and migration notes.
- Parser, semantic checker, preview, and C++ backend must accept or reject the same source programs.

### 2.2 Type system
Initial stable types: bool, int (signed 64-bit semantic integer), float (IEEE-754 binary64), string, Array<T>, user-defined struct and enum, and explicit Option<T>.
- Local inference remains the default: count = 0.
- Optional annotations are allowed: count: int = 0.
- No implicit narrowing conversion. Widening conversions are specified explicitly.
- Empty arrays require a contextual element type or annotation; never guess int silently.
- Absence is not interchangeable with zero, false, or empty string.
- Type errors are PS diagnostics, not raw C++ template errors.

### 2.3 Functions and generics
- Parameters and return types can be inferred where unambiguous or explicitly annotated.
- Definite-return analysis ensures non-void functions return on all paths.
- Generic functions use constrained type parameters. The initial constraint system is deliberately small (numeric, comparable, iterable) and checked by PS before C++ template instantiation.
- C++ templates are an implementation mechanism, not the user-facing language specification.

### 2.4 Ownership and resource lifetime
- Ordinary PS values use value semantics.
- Strings and arrays have documented copy/move behavior. The compiler may elide copies only when observable semantics are unchanged.
- Engine handles (Entity, Asset, Audio, GPU resource) are opaque typed handles with explicit lifetime rules; raw C++ pointers are not exposed to normal PS code.
- Native resources use RAII behind typed PS wrappers. Normal PS code does not manually free/delete resources.
- Borrowing and mutable references are deferred until aliasing and lifetime rules can be diagnosed reliably.

### 2.5 Modules and standard library
- Module identity is project-relative and deterministic.
- Imports are explicit; cycles are diagnosed before code generation.
- Public symbols are exported intentionally; private symbols remain module-local.
- Standard library namespaces are stable and versioned: core, collections, math, text, time, io (trusted local build only), and engine.
- File/network/process access is capability-gated; the language does not imply unrestricted host access.

### 2.6 Errors and diagnostics
Every diagnostic has code, severity, message, file path, start line/column, end line/column, related locations, and optional fix-it.
Phases: lexical, syntax, name resolution, type, flow, backend, native build.
C++ diagnostics are mapped through generated source locations and a generated-to-PS source map. The existing #line support is a baseline only; expression-level mapping needs explicit source spans.

## 3. C++17 backend: use translation as a strength

C++17 is the compatibility floor. It provides optimizing native compilers (Clang, GCC, MSVC), templates for monomorphized generic code, RAII, standard containers/algorithms/optional/variant, platform SDK access through explicit bindings, CMake builds, debug symbols, sanitizers, and profilers.

### 3.1 Required compiler passes
1. Resolve symbols and assign stable symbol IDs.
2. Type-check and lower expressions to typed IR.
3. Run definite-assignment and control-flow analysis.
4. Constant-fold and safely simplify expressions.
5. Lower high-level loops and collections without avoidable temporary allocations.
6. Specialize generic functions where concrete types are known.
7. Generate C++ with fully qualified standard-library names; do not emit global using-directives.
8. Emit source map, dependency manifest, compiler flags, target triple, and reproducible build metadata.

### 3.2 Native module boundary
- Bindings are declared in a manifest; no arbitrary source injection.
- Each exposed function has PS-visible argument/return types, ownership rules, thread affinity, error mapping, and platform availability.
- C++ exceptions are caught at the boundary and converted to PS results/diagnostics.
- ABI and compiler/toolchain versions are recorded in the build manifest.
- Native bindings are opt-in and cannot be invoked by the public hosted preview.

### 3.3 Build modes
- Debug: symbols, source mapping, runtime checks, conservative optimization.
- Development: incremental compilation, dependency cache, useful diagnostics.
- Release: optimization, safe dead-code elimination, asset packaging, deterministic manifest.
- Cross compilation is enabled only for configured and tested target toolchains.
- Generated C++ is inspectable and reproducible; build artifacts record the exact PS compiler version.

### 3.4 Semantic parity
A shared conformance suite runs each supported program through the PS reference/preview execution and generated C++17 executable. Where applicable, it also runs through the game runtime. Compare outputs, state transitions, exceptions, numeric edge cases, array behavior, evaluation order, and loop semantics. Known backend differences must be documented and rejected at compile time when they alter program behavior.

## 4. Editor and Language Service contract

The editor consumes one versioned Language Service API:
- analyze(projectSnapshot, openBuffers)
- complete(file, position)
- definition(file, position)
- references(file, position)
- rename(file, position, newName)
- format(file)

The implementation may begin in-process in the current Flask/JS architecture; basic editing must not require a remote service or CDN.
- Diagnostics update incrementally and are cancellable.
- Position encoding (UTF-16 or UTF-8) is explicit and tested, especially with Japanese text.
- Completion sources: PS keywords/types/stdlib, engine APIs, ECS schema, project symbols, and imports.
- Rename and multi-file edits are transactional: all edits apply or none do.
- Unsaved buffers are first-class inputs to analysis.
- Large-file parsing and completion are measured; stale asynchronous responses cannot overwrite newer editor state.
- Mobile fallback remains usable if advanced desktop editing features are unavailable.

## 5. 2D engine contract

### 5.1 Unified render-command stream
There must be one ordered 2D render-command stream. Scene SpriteRenderer objects and PS draw commands must not be rendered in unrelated passes with accidental fixed ordering.
Each command carries render layer/order, stable insertion sequence, camera-space transform, blend mode/opacity, material/texture reference, clipping state, and optional depth/sort key.
Sort deterministically by layer, order, then insertion sequence. Editor preview and runtime use the same command builder and ordering implementation.

### 5.2 Camera and coordinates
- Explicit world, camera, and screen coordinate spaces.
- Orthographic 2D camera with position, zoom, rotation, viewport, bounds, and pixel-perfect mode.
- Input coordinates convert through the active camera; UI/world coordinates are never ambiguous.
- Multiple cameras/render targets require deterministic priority and stacking semantics.

### 5.3 Sprite and asset pipeline
- Sprite import settings: filtering, wrap, pivot, pixels-per-unit, compression, mipmaps, alpha handling.
- Sprite atlas packing with stable asset IDs and padding/extrusion to prevent texture bleeding.
- SpriteRenderer supports transform, tint, flip, pivot, layer/order, material, and optional animation.
- Missing assets produce editor diagnostics and runtime fallback placeholders, not silent disappearance.

### 5.4 2D physics
- Separate 2D world and 2D collider types; do not mix 2D and 3D collision semantics.
- Initial colliders: AABB, circle, capsule, polygon with validated convex decomposition.
- Fixed timestep, deterministic broadphase (spatial hash or sweep-and-prune), narrowphase, contact cache, trigger events, collision filters, restitution, and friction.
- Continuous collision detection for fast-moving bodies where configured.
- Debug draw and profiler expose broadphase pairs, contacts, step time, and active bodies.
- Collision callbacks are queued and dispatched after the physics step to avoid mutating iteration state.

### 5.5 Animation, lighting, and Tilemap
- Sprite animation clips define frame duration, loop mode, events, and deterministic playback.
- 2D lights and shadows use separate render passes with documented blend/occlusion rules.
- Pixel-perfect rendering is a camera/viewport contract, not a per-sprite workaround.
- Tilemap and navigation use chunked data structures and incremental rebuilds.

### 5.6 Performance and reliability
- Avoid O(n²) all-pairs collision as the default for large scenes.
- Batch sprites by compatible texture/material; use atlases/instancing where appropriate.
- Culling occurs in camera space.
- Asset loading is asynchronous, cancellable, and does not block the editor main thread.
- Scene edits and serialization validate references and recover from malformed assets.

## 6. A-C completion gates

### A — PS language/compiler
- Versioned grammar and reference documentation.
- Lexer/parser spans include start/end columns and malformed-input recovery.
- Typed IR and deterministic semantic diagnostics.
- Optional annotations, structs/enums, constrained generics, modules, and stable standard library are implemented to the declared v1 scope.
- C++17 backend emits reproducible projects and useful source maps.
- Native module manifest is validated and cannot inject arbitrary code.
- Conformance suite proves semantic parity for the supported language subset.
- Existing PS projects pass compatibility fixtures.
- Debug/development/release builds and supported target CI matrix pass.

### B — editor
- Language Service is the source of truth for diagnostics, symbols, and completion.
- Syntax highlighting, diagnostics panel, go-to-line, completion, definition, references, rename, formatting, and project search work for supported PS syntax.
- Multi-file edits are atomic; unsaved buffers are analyzed.
- Offline start and mobile fallback pass.
- Large-file and stale-response tests pass.

### C — 2D
- One command stream governs editor preview and runtime.
- Camera, coordinate conversion, sprite import/atlas, deterministic sorting, 2D physics, animation, lighting, Tilemap, and debug/profiling tools meet documented v1 scope.
- Collision broadphase and stress tests pass at documented entity counts.
- Serialization round trips and malformed-asset recovery pass.
- Browser rendering regression tests cover scale, viewport, alpha, blend, ordering, and camera transforms.

## 7. Implementation order and stop conditions

1. Freeze compatibility fixtures and establish baseline test results.
2. Introduce source-span diagnostics and typed IR without changing existing syntax.
3. Build semantic conformance tests before adding syntax.
4. Add type annotations and flow analysis in a versioned opt-in language mode.
5. Build C++ backend passes and native project packaging.
6. Connect editor diagnostics/completion to the Language Service.
7. Unify 2D command ordering before adding more 2D features.
8. Implement camera, sprite import/atlas, physics, animation, lighting, and Tilemap in that order, with tests after each subsystem.
9. Run full Python, Node, browser, generated C++17, and supported native CI suites.
10. Mark each area complete only after its gate passes. A failed test, missing toolchain, unavailable browser/device validation, or unresolved compatibility regression blocks the corresponding gate. Record it as blocked, not complete.

## 8. Multi-language extension without weakening PS

- PS is the sole primary language and remains the default for new scripts and legacy `/compile` requests.
- Language adapters are registered by trusted PStudio startup code through `pstudio_language_registry.py`; project files and browser requests cannot import or execute arbitrary plugins.
- `/languages` exposes the registered language descriptors, extensions, and capabilities.
- `/compile` dispatches by explicit language ID or registered source extension. An unknown extension or language/extension mismatch is rejected before adapter execution.
- A language adapter may expose editing/analysis before it supports compilation, but capability flags and build status must remain explicit.
- Python is now a real secondary build-tool language: .py project files, bounded parser/AST analysis, structured editor diagnostics, CPython .pyc artifact generation and download, and API conformance tests. It is intentionally not a game-script runtime and never executes user code on the public service. Rust and other languages remain adapter candidates, not supported claims.
- PS keeps its own first-class compiler pipeline: PS source is validated by the PS frontend and lowered to C++17. Other languages may target a shared PStudio IR or a documented native-module boundary; they must not redefine PS semantics.
- The C++ backend now lowers `for ... in range(...)` directly to a counted loop, evaluates range arguments once, and avoids materializing a temporary `std::vector` for this common loop form. The legacy `range()` value API remains available outside loop lowering.
- Python is an additive build-tool adapter that emits CPython .pyc files; it does not change the PS game scripting model or claim PS/Python runtime parity.
- Generated C++17 uses explicit `std::` qualification rather than a global `using namespace std;`, reducing namespace collisions and making emitted native code suitable for embedding in larger C++ projects.

## 9. Completed implementation slices after the initial RFC

### A — PS language and native backend

- Added contextual typed declarations `let name: int|float|bool|string = expression` without reserving `let` as a lexer keyword, preserving existing use of `let` as an identifier.
- Enforced initializer compatibility and typed reassignment rules; int-to-float widening is allowed, narrowing and unrelated type changes are rejected.
- Added typed storage lowering to C++17, reference interpreter execution, browser game runtime execution, and native ECS system-local analysis/code generation.
- Added UTF-16 token source spans and structured diagnostics, plus live editor analysis and source navigation.
- Optimized common PS range loops to allocation-free counted C++17 loops and removed global standard namespace imports.

### B — Editor language service and additional language

- PS and Python are exposed through one trusted language registry; PS remains the only primary language.
- Python is a practical secondary build-tool language: .py project files, syntax diagnostics, bounded AST validation, CPython hash-based .pyc build output, and artifact download.
- Python code is never executed by the public service. Python runtime/game-script parity is not claimed.
- Project backup and local save retain Python files while requiring at least one .ps file.

### C — 2D runtime foundation

- Unified scene SpriteRenderer objects and PS 2D draw commands into a stable owner-ordered render stream.
- Added Camera2D world/screen transforms, zoom/bounds/follow, shared editor/runtime camera transform, and `set_camera_2d` PS API.
- Added sparse chunked TileMap2D data, serialization validation, project save/backup/rollback, project explorer creation/inspection, and PS tilemap operations.
- Added deterministic SpriteAnimation2D and PS play/stop animation APIs.
- Added bounded 2D point lighting and PS `set_2d_light` API.
- Added spatial-hash broadphase for 2D collisions with a bounded large-collider fallback.

These implementation slices are not a blanket completion claim for every possible A/B/C capability. Merge readiness still requires the full latest CI matrix, including browser rendering and supported native hosts, plus regression tests for the exact current head.

- The editor now exposes Ctrl-Space completions for PS built-ins, game/2D APIs, project symbols, Python keywords, built-ins, and project functions, with source-rate-limit-aware live analysis.

- The compiler now builds versioned PStudioTypedIR with symbol IDs, declared/inferred type metadata and statement source maps. PS `/analyze`, C++17 generation, reference interpreter input, `/game/prepare`, and native ECS export use this normalized program representation; IDs are compilation-local.

- The 2D editor now includes a visual TileMap cell painter with tile-ID painting, erase/clear, image asset assignment, project save and backup persistence. TileMap also supports deterministic bounded four-way A* pathfinding exposed to PS as find_path_2d.
