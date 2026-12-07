const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'static', 'pstudio_2d.js'), 'utf8');
function load2D() {
  const window = {};
  vm.runInNewContext(source, { window, Math, Number, String, Map, Uint32Array, RangeError, TypeError, Number: Number });
  return window.PStudio2D;
}

test('Camera2D world/screen transforms are inverse across zoom and rotation', () => {
  const api = load2D();
  const camera = api.createCamera({ width: 960, height: 540, x: 100, y: 80, zoom: 2.5, rotation: 0.35 });
  const world = { x: -42.5, y: 317.25 };
  const screen = camera.worldToScreen(world);
  const roundTrip = camera.screenToWorld(screen);
  assert.ok(Math.abs(roundTrip.x - world.x) < 1e-9);
  assert.ok(Math.abs(roundTrip.y - world.y) < 1e-9);
});

test('Camera2D follow uses a deadzone and respects world bounds', () => {
  const camera = load2D().createCamera({ width: 100, height: 100, x: 50, y: 50 });
  camera.setBounds({ x: 0, y: 0, width: 300, height: 300 });
  camera.setFollowConfig({ deadzoneX: 10, deadzoneY: 10, smoothing: 0 });
  camera.follow({ x: 55, y: 55 }, 1);
  assert.equal(camera.x, 50);
  camera.follow({ x: 290, y: 290 }, 1);
  assert.equal(camera.x, 250);
  assert.equal(camera.y, 250);
});

test('TileMap2D stores sparse negative-coordinate chunks and round-trips', () => {
  const { TileMap2D } = load2D();
  const map = new TileMap2D({ tileWidth: 16, tileHeight: 16, chunkSize: 8 });
  map.setTile(-1, -1, 7);
  map.setTile(9, 3, 12);
  assert.equal(map.getTile(-1, -1), 7);
  assert.equal(map.getTile(9, 3), 12);
  const restored = TileMap2D.deserialize(map.serialize());
  assert.equal(restored.getTile(-1, -1), 7);
  assert.equal(restored.getTile(9, 3), 12);
  assert.equal(restored.chunkCount, 2);
});

test('TileMap2D enforces tile budgets without leaking empty chunks', () => {
  const map = new (load2D().TileMap2D)({ chunkSize: 8, maxTiles: 1 });
  map.setTile(0, 0, 1);
  assert.equal(map.tileCount, 1);
  assert.throws(() => map.setTile(9, 9, 2), /tile limit/);
  assert.equal(map.chunkCount, 1);
  map.setTile(0, 0, 0);
  assert.equal(map.tileCount, 0);
  assert.equal(map.chunkCount, 0);
});

test('TileMap2D bounds visible queries and rejects malformed serialization', () => {
  const { TileMap2D } = load2D();
  const map = new TileMap2D();
  map.setTile(0, 0, 1);
  map.setTile(1, 0, 2);
  assert.throws(() => map.queryVisible({ minX: 0, minY: 0, maxX: 31, maxY: 16 }, 1), /budget/);
  assert.throws(() => TileMap2D.deserialize({ version: 1, tiles: [{ x: 0, y: 0, id: -1 }] }), /Invalid TileMap cell/);
});

test('TileMap registry validates, serializes and restores named maps and sprite references', () => {
  const api = load2D();
  const map = api.createTileMap('overworld', { tileWidth: 24, tileHeight: 24, chunkSize: 8 });
  map.setTile(-2, 3, 4);
  api.setTileAsset('overworld', 4, 'grass.png');
  const payload = api.serializeTileMaps();
  assert.equal(payload.length, 1);
  assert.equal(payload[0].id, 'overworld');
  assert.equal(api.validateTileMaps(payload).length, 1);
  api.restoreTileMaps([]);
  assert.equal(api.getTileMap('overworld'), null);
  api.restoreTileMaps(payload);
  assert.equal(api.getTileMap('overworld').getTile(-2, 3), 4);
  assert.equal(api.getTileAsset('overworld', 4), 'grass.png');
});

test('TileMap registry rejects invalid payloads without replacing current maps', () => {
  const api = load2D();
  api.createTileMap('keep').setTile(0, 0, 1);
  assert.throws(() => api.restoreTileMaps([{ id: 'bad', data: { version: 1, tiles: [{ x: 0, y: 0, id: -1 }] }, assets: [] }]), /Invalid TileMap cell/);
  assert.equal(api.getTileMap('keep').getTile(0, 0), 1);
});

test('SpriteAnimation2D advances deterministically and emits frame events', () => {
  const { SpriteAnimation2D } = load2D();
  const animation = new SpriteAnimation2D([
    { sprite: 'idle-0', duration: 0.1, event: 'step' },
    { sprite: 'idle-1', duration: 0.2 },
  ], { loop: true });
  const first = animation.update(0.1);
  assert.equal(first.frame.sprite, 'idle-1');
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0], 'step');
  const second = animation.update(0.2);
  assert.equal(second.frame.sprite, 'idle-0');
  assert.equal(animation.finished, false);
});

test('SpatialHash2D returns unique deterministic candidate pairs including large colliders', () => {
  const { SpatialHash2D } = load2D();
  const broadphase = new SpatialHash2D({ cellSize: 10, maxCellsPerBounds: 4 });
  const items = [
    { x: 0, y: 0, w: 12, h: 12 },
    { x: 5, y: 5, w: 4, h: 4 },
    { x: 100, y: 100, w: 500, h: 500 },
    { x: 900, y: 900, w: 2, h: 2 },
  ];
  const pairs = broadphase.pairs(items);
  assert.equal(pairs.map(pair => pair.join(':')).join(','), '0:1,0:2,1:2,2:3');
});
test('SpatialHash2D skips static-static pairs while preserving movable and oversized contacts', () => {
  const { SpatialHash2D } = load2D();
  const hash = new SpatialHash2D({ cellSize: 16, maxCellsPerBounds: 1 });
  const items = [
    { type: 'static', bounds: { x: 0, y: 0, w: 64, h: 64 } },
    { type: 'static', bounds: { x: 8, y: 8, w: 64, h: 64 } },
    { type: 'dynamic', bounds: { x: 12, y: 12, w: 4, h: 4 } },
    { type: 'kinematic', bounds: { x: 14, y: 14, w: 4, h: 4 } }
  ];
  const pairs = hash.pairs(items, item => item.bounds, item => item.type === 'static');
  assert.equal(pairs.map(pair => pair.join(':')).join(','), '0:2,0:3,1:2,1:3,2:3');
  assert.ok(!pairs.some(([a, b]) => items[a].type === 'static' && items[b].type === 'static'));
});


test('2D lighting respects the configured light budget and restores canvas state', () => {
  const api = load2D();
  let gradients = 0, saves = 0, restores = 0;
  const context = {
    globalCompositeOperation: 'source-over', globalAlpha: 1, fillStyle: '',
    state: [],
    save() { saves++; this.state.push({ globalCompositeOperation: this.globalCompositeOperation, globalAlpha: this.globalAlpha, fillStyle: this.fillStyle }); },
    restore() { restores++; Object.assign(this, this.state.pop()); },
    fillRect() {},
    createRadialGradient() { gradients++; return { addColorStop() {} }; },
  };
  api.drawLights(context, [
    { x: 0, y: 0, radius: 10, intensity: 1, color: '#fff' },
    { x: 20, y: 20, radius: 20, intensity: 2, color: '#f80' },
  ], { x: 0, y: 0, width: 100, height: 100 }, { maxLights: 1 });
  assert.equal(gradients, 1);
  assert.equal(saves, 1);
  assert.equal(restores, 1);
  assert.equal(context.globalAlpha, 1);
});

test('NavigationGrid2D finds deterministic paths around blocked TileMap cells', () => {
  const api = load2D();
  const map = api.createTileMap('nav');
  for (let x = 1; x < 4; x++) map.setTile(x, 0, 1);
  const path = api.NavigationGrid2D.findPath(map, { x: 0, y: 0 }, { x: 4, y: 0 });
  assert.equal(path[0].x, 0);
  assert.equal(path[0].y, 0);
  assert.equal(path[path.length - 1].x, 4);
  assert.equal(path[path.length - 1].y, 0);
  assert.ok(path.every(point => map.getTile(point.x, point.y) === 0));
  assert.deepEqual(Array.from(api.NavigationGrid2D.findPath(map, { x: 0, y: 0 }, { x: 4, y: 0 }), point => point.x + ',' + point.y),
    Array.from(path, point => point.x + ',' + point.y));
});

test('NavigationGrid2D rejects blocked endpoints and respects node budgets', () => {
  const api = load2D();
  const map = api.createTileMap('nav-limits');
  map.setTile(2, 2, 1);
  assert.equal(api.NavigationGrid2D.findPath(map, { x: 2, y: 2 }, { x: 3, y: 3 }).length, 0);
  assert.equal(api.NavigationGrid2D.findPath(map, { x: 0, y: 0 }, { x: 100, y: 100 }, { maxVisited: 1 }).length, 0);
});

test('Pixel-perfect viewport uses integer scaling whenever it fits', () => {
  const viewport = load2D().computePixelPerfectViewport(1280, 720, 320, 180);
  assert.equal(viewport.scale, 4);
  assert.equal(viewport.integerScale, true);
  assert.equal(viewport.x, 0);
  assert.equal(viewport.y, 0);
});

test('2D runtime integrates the camera transform and exposes PS camera control', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', 'static', 'pstudio_engine.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.py'), 'utf8');
  assert.ok(engine.includes('camera2D?.apply?.(ctx)'));
  assert.ok(engine.includes("case 'set_camera_2d': if(a.length===3)"));
  assert.ok(app.includes('"set_camera_2d": 3'));
});

test('PhysicsWorld2D resolves dynamic box collisions against static ground deterministically', () => {
  const world = new (load2D().PhysicsWorld2D)({gravity:{x:0,y:600},fixedTimeStep:1/120});
  const ground = world.createBody({type:'static',x:0,y:100,shape:{type:'box',width:300,height:20}});
  const box = world.createBody({type:'dynamic',x:0,y:0,shape:{type:'box',width:20,height:20},restitution:0});
  let began = 0;
  world.onCollision(event => { if(event.type==='begin'&&event.bodyA===ground||event.type==='begin'&&event.bodyB===ground) began++; });
  for(let i=0;i<120;i++)world.step(1/60);
  assert.ok(box.y < 91, 'body should not fall through the ground');
  assert.ok(Math.abs(box.vy) < 2, 'resting body should lose downward velocity');
  assert.ok(began >= 1);
});

test('PhysicsWorld2D supports circle-circle contacts, sensors and post-step callbacks', () => {
  const world = new (load2D().PhysicsWorld2D)({gravity:{x:0,y:0}});
  const a = world.createBody({x:0,y:0,shape:{type:'circle',radius:10},sensor:true});
  const b = world.createBody({x:15,y:0,shape:{type:'circle',radius:10}});
  const events=[];
  world.onCollision(event => events.push(event.type));
  world.step(1/60);
  assert.deepEqual(events,['begin']);
  assert.equal(a.x,0);
  assert.equal(b.x,15);
  world.destroyBody(b);
  world.step(1/60);
  assert.ok(events.includes('end'));
});


test('PhysicsWorld2D resolves capsule and convex-polygon bodies against static geometry', () => {
  const world = new (load2D().PhysicsWorld2D)({gravity:{x:0,y:600},fixedTimeStep:1/120});
  world.createBody({type:'static',x:0,y:100,shape:{type:'box',width:300,height:20}});
  const capsule = world.createBody({x:-40,y:0,shape:{type:'capsule',radius:8,height:36}});
  const triangle = world.createBody({x:40,y:0,shape:{type:'polygon',vertices:[[-10,-10],[10,-10],[0,10]]}});
  let begins = 0;
  world.onCollision(event => { if(event.type==='begin') begins++; });
  for(let i=0;i<120;i++)world.step(1/60);
  assert.ok(capsule.y < 86, 'capsule must remain above the ground');
  assert.ok(triangle.y < 86, 'convex polygon must remain above the ground');
  assert.ok(begins >= 2, 'both collider shapes must produce contact events');
});


test('PhysicsWorld2D separates coincident circle centers with a deterministic normal', () => {
  const world = new (load2D().PhysicsWorld2D)({gravity:{x:0,y:0}});
  const first = world.createBody({x:0,y:0,shape:{type:'circle',radius:10}});
  const second = world.createBody({x:0,y:0,shape:{type:'circle',radius:10}});
  world.step(1/60);
  assert.ok(first.x < second.x, 'coincident circles must be separated along a stable axis');
  assert.ok(Math.abs(first.y-second.y)<1e-9);
});

test('PhysicsWorld2D detects circle-to-convex-polygon contact and rejects concave polygons', () => {
  const world = new (load2D().PhysicsWorld2D)({gravity:{x:0,y:0}});
  const polygon = world.createBody({type:'static',sensor:true,x:0,y:0,shape:{type:'polygon',vertices:[[-10,-10],[10,-10],[10,10],[-10,10]]}});
  const circle = world.createBody({x:9,y:0,shape:{type:'circle',radius:3}});
  let begin = null;
  world.onCollision(event => { if(event.type==='begin')begin=event; });
  world.step(1/60);
  assert.ok(begin);
  assert.equal(begin.bodyA,polygon);
  assert.equal(begin.bodyB,circle);
  assert.equal(begin.sensor,true);
  assert.throws(
    () => world.createBody({x:40,y:0,shape:{type:'polygon',vertices:[[-10,-10],[10,-10],[0,0],[10,10],[-10,10]]}}),
    /convex/
  );
  assert.throws(
    () => world.createBody({x:40,y:0,shape:{type:'capsule',radius:10,height:10}}),
    /twice its radius/
  );
  assert.throws(
    () => world.createBody({x:80,y:0,shape:{type:'polygon',vertices:[[-10,0],[10,0],[-8,10],[0,-10],[8,10]]}}),
    /self-intersect/
  );
  assert.throws(
    () => world.createBody({x:80,y:0,shape:{type:'polgyon',vertices:[[-8,-8],[8,-8],[0,8]]}}),
    /Unsupported/
  );
});

test('Named 2D physics API creates circle capsule and convex-polygon bodies', () => {
  const api=load2D();
  const circleId=api.physicsCreateCircleBody2D('circle',0,0,6,1);
  const capsuleId=api.physicsCreateCapsuleBody2D('capsule',20,0,5,24,1);
  const polygonId=api.physicsCreatePolygonBody2D('polygon',40,0,[[-8,-8],[8,-8],[0,8]],1);
  assert.ok(circleId>0&&capsuleId>circleId&&polygonId>capsuleId);
  assert.equal(api.physicsWorld.getBody(circleId).shape.type,'circle');
  assert.equal(api.physicsWorld.getBody(capsuleId).shape.type,'capsule');
  assert.equal(api.physicsWorld.getBody(polygonId).shape.type,'polygon');
  assert.throws(()=>api.physicsCreatePolygonBody2D('circle',60,0,[[0,0],[10,0],[5,0]],1),/collinear/);
  assert.ok(api.physicsWorld.getBody(circleId), 'a failed replacement must preserve the previous named body');
});

test('PhysicsWorld2D enforces fixed-step and body budgets and rejects recursive listener stepping', () => {
  const world = new (load2D().PhysicsWorld2D)({gravity:{x:0,y:0},maxBodies:2,maxSubSteps:2});
  world.createBody({x:0,y:0,sensor:true,shape:{type:'circle',radius:10}});
  world.createBody({x:5,y:0,shape:{type:'circle',radius:10}});
  assert.throws(()=>world.createBody(),/body limit/);
  let recursive=false;
  world.onCollision(()=>{try{world.step(1/60)}catch(error){recursive=/recursively/.test(error.message)}});
  const result=world.step(1);
  assert.ok(result.substeps<=2);
  assert.ok(result.droppedTime>=0);
  assert.equal(recursive,true);
});

test('Named 2D physics API creates, steps, reads and destroys bodies', () => {
  const api = load2D();
  const id = api.physicsCreateBody2D('player',0,0,16,16,1);
  assert.ok(id > 0);
  api.physicsSetVelocity2D('player',10,0);
  api.physicsWorld.step(1/60);
  const state=api.physicsGetState2D('player');
  assert.equal(state.length,4);
  assert.ok(state[0]>0);
  assert.equal(state[2],10);
  assert.equal(api.physicsDestroyBody2D('player'),true);
  assert.deepEqual(Array.from(api.physicsGetState2D('player')),[]);
});

test('PS runtime and semantic validator expose the same 2D physics API', () => {
  const engine=fs.readFileSync(path.join(__dirname,'..','static','pstudio_engine.js'),'utf8');
  const app=fs.readFileSync(path.join(__dirname,'..','app.py'),'utf8');
  for(const name of ['physics_create_body_2d','physics_create_circle_body_2d','physics_create_capsule_body_2d','physics_create_polygon_body_2d','physics_destroy_body_2d','physics_set_velocity_2d','physics_apply_force_2d','physics_step_2d','physics_get_state_2d']){
    assert.ok(engine.includes("case '"+name+"'"));
    assert.ok(app.includes('"'+name+'"'));
  }
});

test('Physics reset clears bodies, listeners and deterministic IDs between Play sessions', () => {
  const api=load2D();
  const first=api.physicsCreateBody2D('player',0,0,16,16,1);
  let calls=0;
  api.physicsWorld.onCollision(()=>calls++);
  api.resetPhysicsWorld2D();
  const second=api.physicsCreateBody2D('player',0,0,16,16,1);
  assert.equal(first,second);
  assert.deepEqual(Array.from(api.physicsGetState2D('player')).slice(0,2),[0,0]);
  api.physicsWorld.step(1/60);
  assert.equal(calls,0);
});

test('PhysicsWorld2D applies mutual category/mask filtering before narrowphase', () => {
  const world=new (load2D().PhysicsWorld2D)({gravity:{x:0,y:0}});
  const a=world.createBody({x:0,y:0,categoryBits:1,maskBits:2});
  const b=world.createBody({x:5,y:0,categoryBits:4,maskBits:1});
  let begins=0;world.onCollision(event=>{if(event.type==='begin')begins++});
  world.step(1/60);
  assert.equal(begins,0);
  world.setCollisionFilter(a,1,4);
  world.step(1/60);
  assert.equal(begins,1);
  assert.equal(a.categoryBits,1);
  assert.equal(a.maskBits,4);
});

test('PS collision filter bridge is exposed by runtime and semantic validation', () => {
  const engine=fs.readFileSync(path.join(__dirname,'..','static','pstudio_engine.js'),'utf8');
  const app=fs.readFileSync(path.join(__dirname,'..','app.py'),'utf8');
  assert.ok(engine.includes("case 'physics_set_filter_2d'"));
  assert.ok(engine.includes("case 'physics_get_stats_2d'"));
  assert.ok(app.includes('"physics_set_filter_2d": 3'));
  assert.ok(app.includes('"physics_get_stats_2d": 0'));
});

test('PhysicsWorld2D reports bounded profiling counters and resets them', () => {
  const world=new (load2D().PhysicsWorld2D)({gravity:{x:0,y:0}});
  world.createBody({x:0,y:0});world.createBody({x:5,y:0});
  world.step(1/60);
  const stats=world.getStats();
  assert.equal(stats.bodyCount,2);
  assert.ok(stats.broadphasePairs>=1);
  assert.ok(stats.contacts>=1);
  assert.equal(stats.substeps,1);
  world.step(1/120);
  const idleStats=world.getStats();
  assert.equal(idleStats.broadphasePairs,0);
  assert.equal(idleStats.contacts,1);
  assert.equal(idleStats.substeps,0);
  world.clear();
  assert.equal(world.getStats().bodyCount,0);
  assert.equal(world.getStats().contacts,0);
});

test('PS physics stats API returns stable counters', () => {
  const api=load2D();
  api.physicsCreateBody2D('a',0,0,10,10,1);
  api.physicsWorld.step(1/60);
  const stats=Array.from(api.physicsGetStats2D());
  assert.equal(stats.length,5);
  assert.equal(stats[0],1);
  assert.equal(stats[3],1);
});
