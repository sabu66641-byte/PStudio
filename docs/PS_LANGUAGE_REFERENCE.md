# PS Language Reference — Current Stable Surface

PS is PStudio's primary language. Its default project extension is .ps, and the
primary compiler path is PS source -> semantic validation -> source-mapped PStudio
Typed IR -> C++17. The same IR metadata is returned by editor analysis and is used
as the normalized statement input for browser game preparation and native ECS export.
The browser game runtime executes the same parsed PS statement model for preview.
Python support is additive build tooling and does not replace PS game scripts.

## Typed variable declarations

The optional typed declaration form is:

    let score: int = 0
    let speed: float = 4
    let enabled: bool = true
    let title: string = "New world"

Supported annotations in this stable slice are int, float, bool, and string.
A float may be initialized or assigned from an int (widening); implicit narrowing
and cross-type assignment are rejected. Existing unannotated assignment remains
backward compatible:

    score = score + 1

Typed variables are checked by the PS semantic validator and represented by typed
C++17 storage in the native backend. They are also understood by the browser game
runtime and native ECS system compiler.

## 2D runtime APIs

Camera:

    set_camera_2d(480, 270, 1.0)

The arguments are world-space camera center X/Y and zoom. Zoom is clamped by the
Camera2D core. Touch coordinates returned by get_touch_x/get_touch_y are converted
back into world coordinates.

TileMap:

    tilemap_set("overworld", 2, 3, 1)
    tilemap_define_tile("overworld", 1, "grass.png")
    tilemap_draw("overworld", 0, 0)
    tile = tilemap_get("overworld", 2, 3)
path = find_path_2d("overworld", 0, 0, 12, 8)

TileMap coordinates are integer cell coordinates. Tile IDs are unsigned 32-bit
integers; zero is empty. find_path_2d returns a deterministic four-way A* path as
an array of [x, y] cell coordinates, with a fixed node budget. Maps use sparse 32x32 chunks by default and are included
in local project persistence and .pstudio backups. A tile ID can map to an image
asset; otherwise the renderer uses a deterministic fallback color.

Sprite animation:

    play_sprite_animation(["hero_idle_0.png", "hero_idle_1.png"], 0.12)
    stop_sprite_animation()

The duration is seconds per frame. The one-shot variant is
play_sprite_animation_once(frames, duration).

2D lighting:

    set_2d_light(480, 270, 180, "#ffe2b0", 1.2)

Arguments are world-space X/Y, radius, CSS color, and bounded intensity. At most
64 lights are rendered per frame. This is an additive 2D lighting pass; it does
not claim shadow-occlusion parity with the 3D renderer.

2D physics:

    physics_create_body_2d("player", 120, 80, 24, 32, 1.0)
    physics_create_body_2d("ground", 240, 180, 480, 24, 0.0)
    physics_set_velocity_2d("player", 80, 0)
    physics_set_filter_2d("player", 1, 65535)
    physics_apply_force_2d("player", 0, -1200)
    physics_step_2d(dt)
    state = physics_get_state_2d("player")
    stats = physics_get_stats_2d()
    # state = [x, y, velocityX, velocityY]
    # stats = [bodyCount, broadphasePairs, contacts, substeps, droppedTime]
    physics_destroy_body_2d("player")

The physics world uses a fixed timestep (1/60 s by default), bounded catch-up
substeps, spatial-hash broadphase, convex SAT narrowphase, restitution and
friction impulses, and positional correction. Mass zero creates a static body;
positive mass creates a dynamic body. Call physics_step_2d exactly once from a
central game update/system per frame, not once per entity callback. Coordinates
are world-space pixels.

The PS bridge exposes these named body constructors:

    physics_create_body_2d(name, x, y, width, height, mass)            # box
    physics_create_circle_body_2d(name, x, y, radius, mass)
    physics_create_capsule_body_2d(name, x, y, radius, height, mass)
    physics_create_polygon_body_2d(name, x, y, vertices, mass)

For a polygon, `vertices` is an ordered PS array of 3–32 local [x, y] pairs.
Vertices must describe a strictly convex boundary; concave, degenerate,
self-crossing, duplicate-adjacent and collinear boundaries are rejected.
Capsules are vertical in local space and use a bounded 8-segment approximation
per semicircular end. Both shape families participate in the same deterministic
broadphase, collision filtering, sensor events and impulse solver as boxes and
circles. Collision categories and masks are 16-bit bitfields and both bodies
must accept each other for a contact to be generated. physics_get_stats_2d
returns bounded per-step profiling counters for game-side diagnostics. The
JavaScript PhysicsWorld2D API additionally supports kinematic bodies, sensors,
collision listeners and AABB queries.

## Language and runtime boundaries

- Existing .ps syntax remains valid.
- The C++17 backend and browser preview share PS validation and statement semantics.
- The public service does not execute uploaded Python source. Python files are
  syntax-checked and compiled to version-specific CPython .pyc artifacts for local
  build automation.
- Additional languages must declare exact capabilities and pass their own
  conformance tests before being advertised as game-runtime languages.

## Typed IR and symbol identity

The compiler creates a versioned PStudioTypedIR record containing a normalized PS AST, stable per-compilation symbol IDs, inferred/declared type metadata, and statement source-map entries. The editor analysis endpoint exposes the symbol table. C++17 generation, the reference interpreter, browser game preparation, and native ECS export accept the same typed-program representation. Symbol IDs are compilation-local and are not serialized as stable project identifiers.
