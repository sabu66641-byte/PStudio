/* PStudio 2D Core 1.0.0
 * Deterministic camera, chunked tile data, sprite animation and broadphase primitives.
 */
(() => {
  'use strict';

  const finite=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback;
  const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
  const key2=(x,y)=>String(x)+':'+String(y);

  class Camera2D {
    constructor(options={}) {
      this.width=Math.max(1,finite(options.width,960));
      this.height=Math.max(1,finite(options.height,540));
      this.x=finite(options.x,this.width/2);
      this.y=finite(options.y,this.height/2);
      this.zoom=clamp(finite(options.zoom,1),0.05,32);
      this.rotation=finite(options.rotation,0);
      this.minZoom=clamp(finite(options.minZoom,0.05),0.01,32);
      this.maxZoom=clamp(finite(options.maxZoom,32),this.minZoom,64);
      this.bounds=null;
      this.deadzone={x:0,y:0};
      this.smoothing=0;
      this.pixelPerfect=false;
      this.setBounds(options.bounds||null);
    }
    resize(width,height){this.width=Math.max(1,finite(width,this.width));this.height=Math.max(1,finite(height,this.height));return this;}
    setPosition(x,y){this.x=finite(x,this.x);this.y=finite(y,this.y);this._clampToBounds();return this;}
    setZoom(value){this.zoom=clamp(finite(value,this.zoom),this.minZoom,this.maxZoom);return this;}
    setView(x,y,zoom){return this.setPosition(x,y).setZoom(zoom);}
    setRotation(value){this.rotation=finite(value,this.rotation);return this;}
    setBounds(bounds){
      if(!bounds){this.bounds=null;return this;}
      const x=finite(bounds.x),y=finite(bounds.y),width=Math.max(0,finite(bounds.width)),height=Math.max(0,finite(bounds.height));
      this.bounds={x,y,width,height};this._clampToBounds();return this;
    }
    setFollowConfig({deadzoneX=0,deadzoneY=0,smoothing=0}={}){
      this.deadzone={x:Math.max(0,finite(deadzoneX)),y:Math.max(0,finite(deadzoneY))};
      this.smoothing=Math.max(0,finite(smoothing));return this;
    }
    follow(target,deltaSeconds){
      if(!target)return this;
      const tx=finite(target.x,this.x),ty=finite(target.y,this.y);
      const dx=tx-this.x,dy=ty-this.y;
      const dz=this.deadzone;
      const desiredX=Math.abs(dx)<=dz.x?this.x:tx-Math.sign(dx)*dz.x;
      const desiredY=Math.abs(dy)<=dz.y?this.y:ty-Math.sign(dy)*dz.y;
      const dt=clamp(finite(deltaSeconds),0,0.25);
      const alpha=this.smoothing<=0?1:1-Math.exp(-this.smoothing*dt);
      this.x+=(desiredX-this.x)*alpha;this.y+=(desiredY-this.y)*alpha;
      this._clampToBounds();return this;
    }
    _clampToBounds(){
      if(!this.bounds)return;
      const halfW=this.width/(2*this.zoom),halfH=this.height/(2*this.zoom),b=this.bounds;
      this.x=b.width<=halfW*2?b.x+b.width/2:clamp(this.x,b.x+halfW,b.x+b.width-halfW);
      this.y=b.height<=halfH*2?b.y+b.height/2:clamp(this.y,b.y+halfH,b.y+b.height-halfH);
    }
    worldToScreen(point){
      const dx=finite(point?.x)-this.x,dy=finite(point?.y)-this.y;
      const cos=Math.cos(-this.rotation),sin=Math.sin(-this.rotation);
      return {x:this.width/2+(dx*cos-dy*sin)*this.zoom,y:this.height/2+(dx*sin+dy*cos)*this.zoom};
    }
    screenToWorld(point){
      const sx=(finite(point?.x)-this.width/2)/this.zoom,sy=(finite(point?.y)-this.height/2)/this.zoom;
      const cos=Math.cos(this.rotation),sin=Math.sin(this.rotation);
      return {x:this.x+sx*cos-sy*sin,y:this.y+sx*sin+sy*cos};
    }
    visibleBounds(){
      const corners=[
        this.screenToWorld({x:0,y:0}),
        this.screenToWorld({x:this.width,y:0}),
        this.screenToWorld({x:0,y:this.height}),
        this.screenToWorld({x:this.width,y:this.height}),
      ];
      return {
        minX:Math.min(...corners.map(point=>point.x)),
        minY:Math.min(...corners.map(point=>point.y)),
        maxX:Math.max(...corners.map(point=>point.x)),
        maxY:Math.max(...corners.map(point=>point.y)),
      };
    }
    apply(context){
      context.translate(this.width/2,this.height/2);
      context.scale(this.zoom,this.zoom);
      context.rotate(-this.rotation);
      context.translate(-this.x,-this.y);
    }
    reset(){this.x=this.width/2;this.y=this.height/2;this.zoom=1;this.rotation=0;this.bounds=null;this.setFollowConfig();return this;}
  }

  class TileMap2D {
    constructor({tileWidth=16,tileHeight=16,chunkSize=32,maxTiles=250000,maxChunks=8192}={}){
      this.tileWidth=Math.max(1,finite(tileWidth,16));
      this.tileHeight=Math.max(1,finite(tileHeight,16));
      this.chunkSize=clamp(Math.trunc(finite(chunkSize,32)),4,128);
      this.maxTiles=clamp(Math.trunc(finite(maxTiles,250000)),1,250000);
      this.maxChunks=clamp(Math.trunc(finite(maxChunks,8192)),1,8192);
      this.tileCount=0;
      this.chunks=new Map();
    }
    _chunk(x,y){const cx=Math.floor(x/this.chunkSize),cy=Math.floor(y/this.chunkSize);return {cx,cy,lx:x-cx*this.chunkSize,ly:y-cy*this.chunkSize,key:key2(cx,cy)};}
    setTile(x,y,tileId){
      const tx=Math.trunc(finite(x)),ty=Math.trunc(finite(y)),id=Math.trunc(finite(tileId));
      if(!Number.isSafeInteger(id)||id<0||id>0xffffffff)throw new RangeError('tileId must be an unsigned 32-bit integer.');
      const c=this._chunk(tx,ty);let chunk=this.chunks.get(c.key);
      if(!chunk&&id===0)return false;
      const offset=c.ly*this.chunkSize+c.lx,previous=chunk?chunk[offset]:0;
      if(id>0&&previous===0&&this.tileCount>=this.maxTiles)throw new RangeError('TileMap exceeds its configured tile limit.');
      if(!chunk){
        if(this.chunks.size>=this.maxChunks)throw new RangeError('TileMap exceeds its configured chunk limit.');
        chunk=new Uint32Array(this.chunkSize*this.chunkSize);this.chunks.set(c.key,chunk);
      }
      if(id>0&&previous===0)this.tileCount++;
      else if(id===0&&previous>0)this.tileCount--;
      chunk[offset]=id;
      if(id===0&&chunk.every(value=>value===0))this.chunks.delete(c.key);
      return true;
    }
    getTile(x,y){
      const c=this._chunk(Math.trunc(finite(x)),Math.trunc(finite(y)));
      return this.chunks.get(c.key)?.[c.ly*this.chunkSize+c.lx]||0;
    }
    clear(){this.chunks.clear();this.tileCount=0;}
    get chunkCount(){return this.chunks.size;}
    queryVisible(bounds,maxTiles=200000){
      const minX=Math.floor(bounds.minX/this.tileWidth),maxX=Math.floor(bounds.maxX/this.tileWidth);
      const minY=Math.floor(bounds.minY/this.tileHeight),maxY=Math.floor(bounds.maxY/this.tileHeight);
      const minChunkX=Math.floor(minX/this.chunkSize),maxChunkX=Math.floor(maxX/this.chunkSize);
      const minChunkY=Math.floor(minY/this.chunkSize),maxChunkY=Math.floor(maxY/this.chunkSize);
      const result=[];
      // Iterate allocated chunks, not every empty cell in a potentially huge world view.
      for(const [chunkKey,chunk] of this.chunks){
        const [cx,cy]=chunkKey.split(':').map(Number);
        if(cx<minChunkX||cx>maxChunkX||cy<minChunkY||cy>maxChunkY)continue;
        const baseX=cx*this.chunkSize,baseY=cy*this.chunkSize;
        const fromX=Math.max(0,minX-baseX),toX=Math.min(this.chunkSize-1,maxX-baseX);
        const fromY=Math.max(0,minY-baseY),toY=Math.min(this.chunkSize-1,maxY-baseY);
        for(let y=fromY;y<=toY;y++)for(let x=fromX;x<=toX;x++){
          const id=chunk[y*this.chunkSize+x];
          if(id)result.push({x:baseX+x,y:baseY+y,id});
          if(result.length>maxTiles)throw new RangeError('Visible TileMap query exceeds its tile budget.');
        }
      }
      result.sort((a,b)=>a.y-b.y||a.x-b.x);
      return result;
    }
    serialize(){
      const tiles=[];
      for(const [chunkKey,chunk] of this.chunks){
        const [cx,cy]=chunkKey.split(':').map(Number);
        for(let index=0;index<chunk.length;index++)if(chunk[index]){
          tiles.push({x:cx*this.chunkSize+(index%this.chunkSize),y:cy*this.chunkSize+Math.floor(index/this.chunkSize),id:chunk[index]});
        }
      }
      tiles.sort((a,b)=>a.y-b.y||a.x-b.x);
      return {version:1,tileWidth:this.tileWidth,tileHeight:this.tileHeight,chunkSize:this.chunkSize,tiles};
    }
    static deserialize(data,{maxTiles=250000}={}){
      if(!data||data.version!==1||!Array.isArray(data.tiles)||data.tiles.length>maxTiles)throw new TypeError('Invalid or oversized TileMap data.');
      const map=new TileMap2D(data);
      for(const tile of data.tiles){
        if(!tile||!Number.isSafeInteger(tile.x)||!Number.isSafeInteger(tile.y)||!Number.isSafeInteger(tile.id)||tile.id<=0)throw new TypeError('Invalid TileMap cell.');
        map.setTile(tile.x,tile.y,tile.id);
      }
      return map;
    }
  }

  class SpriteAnimation2D {
    constructor(frames,{loop=true}={}){
      if(!Array.isArray(frames)||!frames.length||frames.length>256)throw new TypeError('Animation requires 1 to 256 frames.');
      this.frames=frames.map(frame=>{
        if(!frame||typeof frame.sprite!=='string'||!frame.sprite)throw new TypeError('Animation frame sprite is required.');
        return {sprite:frame.sprite,duration:clamp(finite(frame.duration,0.1),0.001,60),event:frame.event==null?null:String(frame.event)};
      });
      this.loop=!!loop;this.index=0;this.elapsed=0;this.finished=false;
    }
    get current(){return this.frames[this.index];}
    reset(){this.index=0;this.elapsed=0;this.finished=false;return this.current;}
    update(deltaSeconds){
      let remaining=clamp(finite(deltaSeconds),0,1),changed=false,events=[];
      let transitions=0;
      while(remaining>0&&!this.finished&&transitions<512){
        const frame=this.current,until=frame.duration-this.elapsed;
        if(remaining<until){this.elapsed+=remaining;remaining=0;break;}
        remaining-=until;this.elapsed=0;transitions++;changed=true;
        if(frame.event)events.push(frame.event);
        if(this.index+1<this.frames.length)this.index++;
        else if(this.loop)this.index=0;
        else{this.finished=true;break;}
      }
      return {changed,frame:this.current,events,finished:this.finished};
    }
  }

  class SpatialHash2D {
    constructor({cellSize=128,maxCellsPerBounds=256}={}){
      this.cellSize=Math.max(1,finite(cellSize,128));
      this.maxCellsPerBounds=clamp(Math.trunc(finite(maxCellsPerBounds,256)),1,4096);
    }
    pairs(items,getBounds=item=>item,isStatic=item=>item?.type==='static'){
      const buckets=new Map(),large=[],pairs=new Map();
      const add=(a,b)=>{
        if(a===b)return;
        if(isStatic(items[a])&&isStatic(items[b]))return;
        const i=Math.min(a,b),j=Math.max(a,b);pairs.set(i+':'+j,[i,j]);
      };
      items.forEach((item,index)=>{
        const b=getBounds(item),minX=Math.floor(b.x/this.cellSize),maxX=Math.floor((b.x+b.w)/this.cellSize),minY=Math.floor(b.y/this.cellSize),maxY=Math.floor((b.y+b.h)/this.cellSize);
        const count=(maxX-minX+1)*(maxY-minY+1);
        if(!Number.isFinite(count)||count>this.maxCellsPerBounds){large.push(index);return;}
        for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
          const key=key2(x,y);let bucket=buckets.get(key);if(!bucket){bucket=[];buckets.set(key,bucket);}bucket.push(index);
        }
      });
      for(const bucket of buckets.values()){
        const moving=bucket.filter(index=>!isStatic(items[index]));
        for(const i of moving)for(const j of bucket){
          if(i===j||(!isStatic(items[j])&&j<i))continue;
          add(i,j);
        }
      }
      for(const i of large){
        const staticItem=isStatic(items[i]);
        for(let j=0;j<items.length;j++){
          if(i===j)continue;
          if(staticItem&&isStatic(items[j]))continue;
          if(!staticItem&&!isStatic(items[j])&&j<i)continue;
          add(i,j);
        }
      }
      return [...pairs.values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
    }
  }


  // Deterministic fixed-step 2D rigid-body solver. Coordinates are world-space pixels.
  class PhysicsWorld2D {
    constructor({gravity={x:0,y:980},fixedTimeStep=1/60,maxSubSteps=8,maxBodies=10000,cellSize=128,velocityIterations=4,positionIterations=3}={}){
      this.gravity={x:finite(gravity.x),y:finite(gravity.y)};
      this.fixedTimeStep=clamp(finite(fixedTimeStep,1/60),1/240,1/15);
      this.maxSubSteps=clamp(Math.trunc(finite(maxSubSteps,8)),1,32);
      this.maxBodies=clamp(Math.trunc(finite(maxBodies,10000)),1,50000);
      this.velocityIterations=clamp(Math.trunc(finite(velocityIterations,4)),1,16);
      this.positionIterations=clamp(Math.trunc(finite(positionIterations,3)),1,12);
      this.broadphase=new SpatialHash2D({cellSize,maxCellsPerBounds:512});
      this.bodies=new Map();this.nextId=1;this.accumulator=0;this.droppedTime=0;
      this.contacts=new Map();this.listeners=new Set();this.stepping=false;this.dispatching=false;
      this.lastPairCount=0;this.lastContactCount=0;this.lastSubsteps=0;
    }
    _normalizePolygon(vertices){
      if(!Array.isArray(vertices)||vertices.length<3||vertices.length>32)throw new TypeError('Convex polygon requires 3 to 32 vertices.');
      const points=vertices.map((point,index)=>{
        const x=Number(Array.isArray(point)?point[0]:point?.x),y=Number(Array.isArray(point)?point[1]:point?.y);
        if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>1e6||Math.abs(y)>1e6)throw new TypeError('Polygon vertex '+index+' must contain finite local coordinates within ±1,000,000.');
        return {x,y};
      });
      let area=0,turn=0;
      for(let i=0;i<points.length;i++){
        const a=points[i],b=points[(i+1)%points.length],c=points[(i+2)%points.length];
        if(Math.hypot(b.x-a.x,b.y-a.y)<1e-8)throw new RangeError('Polygon cannot contain duplicate adjacent vertices.');
        area+=a.x*b.y-b.x*a.y;
        const cross=(b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);
        if(Math.abs(cross)<1e-8)throw new RangeError('Polygon edges cannot be collinear.');
        const sign=Math.sign(cross);
        if(turn&&turn!==sign)throw new RangeError('Polygon vertices must form a convex, consistently ordered boundary.');
        turn=sign;
      }
      if(Math.abs(area)<1e-8)throw new RangeError('Polygon area must be non-zero.');
      const orientation=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
      const onSegment=(a,b,p)=>p.x>=Math.min(a.x,b.x)-1e-8&&p.x<=Math.max(a.x,b.x)+1e-8&&p.y>=Math.min(a.y,b.y)-1e-8&&p.y<=Math.max(a.y,b.y)+1e-8;
      const intersects=(a,b,c,d)=>{
        const abC=orientation(a,b,c),abD=orientation(a,b,d),cdA=orientation(c,d,a),cdB=orientation(c,d,b);
        if(Math.abs(abC)<1e-8&&onSegment(a,b,c))return true;
        if(Math.abs(abD)<1e-8&&onSegment(a,b,d))return true;
        if(Math.abs(cdA)<1e-8&&onSegment(c,d,a))return true;
        if(Math.abs(cdB)<1e-8&&onSegment(c,d,b))return true;
        return ((abC>0&&abD<0)||(abC<0&&abD>0))&&((cdA>0&&cdB<0)||(cdA<0&&cdB>0));
      };
      for(let i=0;i<points.length;i++){
        const a=points[i],b=points[(i+1)%points.length];
        for(let j=i+1;j<points.length;j++){
          if(j===i||(i+1)%points.length===j||(j+1)%points.length===i)continue;
          if(intersects(a,b,points[j],points[(j+1)%points.length]))throw new RangeError('Polygon boundary cannot self-intersect.');
        }
      }
      if(area<0)points.reverse();
      return points;
    }
    _capsuleVertices(radius,height){
      const segment=Math.max(0,height/2-radius),points=[],steps=8;
      for(let i=0;i<=steps;i++){
        const angle=Math.PI+(Math.PI*i/steps);
        points.push({x:Math.cos(angle)*radius,y:-segment+Math.sin(angle)*radius});
      }
      for(let i=0;i<=steps;i++){
        const angle=Math.PI*i/steps;
        points.push({x:Math.cos(angle)*radius,y:segment+Math.sin(angle)*radius});
      }
      return points;
    }
    createBody(options={}){
      if(this.bodies.size>=this.maxBodies)throw new RangeError('PhysicsWorld2D body limit exceeded.');
      const type=['static','dynamic','kinematic'].includes(options.type)?options.type:'dynamic';
      const inputShape=options.shape&&typeof options.shape==='object'?options.shape:{};
      const shapeType=inputShape.type||'box';
      if(!['box','circle','capsule','polygon'].includes(shapeType))throw new TypeError('Unsupported PhysicsWorld2D collider shape: '+String(shapeType));
      let shape;
      if(shapeType==='circle'){
        shape={type:'circle',radius:clamp(finite(inputShape.radius,8),0.01,1e6)};
      }else if(shapeType==='capsule'){
        const radius=clamp(finite(inputShape.radius,8),0.01,1e6);
        const height=clamp(finite(inputShape.height,radius*2),0.01,1e6);
        if(height+1e-8<radius*2)throw new RangeError('Capsule height must be at least twice its radius.');
        shape={type:'capsule',radius,height,vertices:this._capsuleVertices(radius,height)};
      }else if(shapeType==='polygon'){
        shape={type:'polygon',vertices:this._normalizePolygon(inputShape.vertices)};
      }else{
        const width=clamp(finite(inputShape.width,16),0.01,1e6),height=clamp(finite(inputShape.height,16),0.01,1e6);
        shape={type:'box',width,height,vertices:[{x:-width/2,y:-height/2},{x:width/2,y:-height/2},{x:width/2,y:height/2},{x:-width/2,y:height/2}]};
      }
      const mass=type==='dynamic'?clamp(finite(options.mass,1),0.0001,1e9):0;
      const body={id:this.nextId++,type,shape,x:finite(options.x),y:finite(options.y),
        vx:finite(options.vx),vy:finite(options.vy),forceX:0,forceY:0,
        mass,invMass:mass?1/mass:0,
        restitution:clamp(finite(options.restitution,0),0,1),
        friction:clamp(finite(options.friction,0.4),0,2),
        categoryBits:clamp(Math.trunc(finite(options.categoryBits,1)),0,65535),
        maskBits:clamp(Math.trunc(finite(options.maskBits,65535)),0,65535),
        linearDamping:clamp(finite(options.linearDamping,0),0,100),
        gravityScale:clamp(finite(options.gravityScale,1),-10,10),
        fixedRotation:!!options.fixedRotation,sensor:!!options.sensor,
        userData:options.userData??null,enabled:options.enabled!==false,
        _worldVertices:null,_vertexCacheX:NaN,_vertexCacheY:NaN};
      this.bodies.set(body.id,body);return body;
    }
    destroyBody(bodyOrId){
      const id=typeof bodyOrId==='object'?bodyOrId?.id:bodyOrId;
      if(!this.bodies.delete(Number(id)))return false;
      return true;
    }
    getBody(id){return this.bodies.get(Number(id))||null;}
    setVelocity(bodyOrId,x,y){const b=this._body(bodyOrId);b.vx=finite(x);b.vy=finite(y);return b;}
    setCollisionFilter(bodyOrId,categoryBits,maskBits){const b=this._body(bodyOrId);b.categoryBits=clamp(Math.trunc(finite(categoryBits,1)),0,65535);b.maskBits=clamp(Math.trunc(finite(maskBits,65535)),0,65535);return b;}
    applyForce(bodyOrId,x,y){const b=this._body(bodyOrId);if(b.type==='dynamic'){b.forceX+=finite(x);b.forceY+=finite(y);}return b;}
    onCollision(callback){if(typeof callback!=='function')throw new TypeError('Collision listener must be a function.');this.listeners.add(callback);return()=>this.listeners.delete(callback);}
    _body(value){const body=typeof value==='object'?this.bodies.get(value?.id):this.bodies.get(Number(value));if(!body)throw new TypeError('Physics body does not belong to this world.');return body;}
    _worldVertices(b){
      if(!b.shape.vertices)return null;
      if(b._worldVertices&&b._vertexCacheX===b.x&&b._vertexCacheY===b.y)return b._worldVertices;
      b._worldVertices=b.shape.vertices.map(point=>({x:point.x+b.x,y:point.y+b.y}));
      b._vertexCacheX=b.x;b._vertexCacheY=b.y;
      return b._worldVertices;
    }
    _bounds(b){
      if(b.shape.type==='circle'){const r=b.shape.radius;return{x:b.x-r,y:b.y-r,w:r*2,h:r*2};}
      const points=this._worldVertices(b);
      let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
      for(const point of points){minX=Math.min(minX,point.x);minY=Math.min(minY,point.y);maxX=Math.max(maxX,point.x);maxY=Math.max(maxY,point.y);}
      return{x:minX,y:minY,w:maxX-minX,h:maxY-minY};
    }
    _manifold(a,b){
      const A=this._bounds(a),B=this._bounds(b);
      if(A.x+A.w<=B.x||B.x+B.w<=A.x||A.y+A.h<=B.y||B.y+B.h<=A.y)return null;
      if(a.shape.type==='circle'&&b.shape.type==='circle'){
        const dx=b.x-a.x,dy=b.y-a.y,dist2=dx*dx+dy*dy,r=a.shape.radius+b.shape.radius;
        if(dist2>=r*r)return null;
        const dist=Math.sqrt(dist2);
        if(dist<1e-9)return{normal:{x:a.id<b.id?1:-1,y:0},penetration:r};
        return{normal:{x:dx/dist,y:dy/dist},penetration:r-dist};
      }
      const verticesA=this._worldVertices(a),verticesB=this._worldVertices(b),axes=[];
      const addAxis=(x,y)=>{
        const length=Math.hypot(x,y);if(length<1e-9)return;
        x/=length;y/=length;
        if(!axes.some(axis=>Math.abs(axis.x*x+axis.y*y)>0.999999))axes.push({x,y});
      };
      const addPolygonAxes=vertices=>{
        for(let i=0;i<vertices.length;i++){
          const p=vertices[i],q=vertices[(i+1)%vertices.length];
          addAxis(-(q.y-p.y),q.x-p.x);
        }
      };
      if(verticesA)addPolygonAxes(verticesA);
      if(verticesB)addPolygonAxes(verticesB);
      const addCircleClosestAxis=(circle,vertices)=>{
        let bestDistance=Infinity,bestX=0,bestY=0;
        for(let i=0;i<vertices.length;i++){
          const p=vertices[i],q=vertices[(i+1)%vertices.length],dx=q.x-p.x,dy=q.y-p.y;
          const length2=dx*dx+dy*dy;
          const t=length2>1e-12?clamp(((circle.x-p.x)*dx+(circle.y-p.y)*dy)/length2,0,1):0;
          const x=p.x+dx*t,y=p.y+dy*t,deltaX=x-circle.x,deltaY=y-circle.y,distance=deltaX*deltaX+deltaY*deltaY;
          if(distance<bestDistance){bestDistance=distance;bestX=deltaX;bestY=deltaY;}
        }
        if(bestDistance>1e-16)addAxis(bestX,bestY);
      };
      if(a.shape.type==='circle'&&verticesB)addCircleClosestAxis(a,verticesB);
      if(b.shape.type==='circle'&&verticesA)addCircleClosestAxis(b,verticesA);
      if(!axes.length)return null;
      const project=(body,vertices,axis)=>{
        if(body.shape.type==='circle'){
          const center=body.x*axis.x+body.y*axis.y,radius=body.shape.radius;
          return{min:center-radius,max:center+radius};
        }
        let min=Infinity,max=-Infinity;
        for(const point of vertices){const value=point.x*axis.x+point.y*axis.y;min=Math.min(min,value);max=Math.max(max,value);}
        return{min,max};
      };
      let minimumPenetration=Infinity,minimumNormal=null;
      for(const axis of axes){
        const pa=project(a,verticesA,axis),pb=project(b,verticesB,axis);
        const movePositive=pa.max-pb.min,moveNegative=pb.max-pa.min;
        if(movePositive<=0||moveNegative<=0)return null;
        const penetration=Math.min(movePositive,moveNegative);
        const normal=movePositive<=moveNegative?axis:{x:-axis.x,y:-axis.y};
        if(penetration<minimumPenetration-1e-9){
          minimumPenetration=penetration;minimumNormal=normal;
        }
      }
      return minimumNormal?{normal:minimumNormal,penetration:minimumPenetration}:null;
    }
    _resolveVelocity(a,b,n){
      const inv=a.invMass+b.invMass;if(inv<=0)return;
      const rvx=b.vx-a.vx,rvy=b.vy-a.vy,vn=rvx*n.x+rvy*n.y;if(vn>0)return;
      const restitution=Math.min(a.restitution,b.restitution);
      const j=-(1+restitution)*vn/inv,ix=j*n.x,iy=j*n.y;
      if(a.invMass){a.vx-=ix*a.invMass;a.vy-=iy*a.invMass;}
      if(b.invMass){b.vx+=ix*b.invMass;b.vy+=iy*b.invMass;}
      const tx=rvx-vn*n.x,ty=rvy-vn*n.y,tl=Math.hypot(tx,ty);if(tl<1e-9)return;
      const tangent={x:tx/tl,y:ty/tl},jt=-(rvx*tangent.x+rvy*tangent.y)/inv;
      const mu=Math.sqrt(a.friction*b.friction),frictionImpulse=clamp(jt,-j*mu,j*mu);
      if(a.invMass){a.vx-=frictionImpulse*tangent.x*a.invMass;a.vy-=frictionImpulse*tangent.y*a.invMass;}
      if(b.invMass){b.vx+=frictionImpulse*tangent.x*b.invMass;b.vy+=frictionImpulse*tangent.y*b.invMass;}
    }
    _resolvePosition(a,b,n,penetration){
      const inv=a.invMass+b.invMass;if(inv<=0)return;
      const correction=Math.max(penetration-0.01,0)*0.2/inv;
      if(a.invMass){a.x-=n.x*correction*a.invMass;a.y-=n.y*correction*a.invMass;}
      if(b.invMass){b.x+=n.x*correction*b.invMass;b.y+=n.y*correction*b.invMass;}
    }
    _substep(dt){
      const bodies=[...this.bodies.values()].filter(b=>b.enabled).sort((a,b)=>a.id-b.id);
      for(const b of bodies)if(b.type==='dynamic'){
        b.vx+=(this.gravity.x*b.gravityScale+b.forceX*b.invMass)*dt;
        b.vy+=(this.gravity.y*b.gravityScale+b.forceY*b.invMass)*dt;
        const damping=Math.max(0,1-b.linearDamping*dt);b.vx*=damping;b.vy*=damping;
        b.x+=b.vx*dt;b.y+=b.vy*dt;b.forceX=0;b.forceY=0;
      }else{b.forceX=0;b.forceY=0;if(b.type==='kinematic'){b.x+=b.vx*dt;b.y+=b.vy*dt;}}
      const pairs=this.broadphase.pairs(bodies,b=>this._bounds(b),b=>b.type==='static'),next=new Map(),manifolds=[];
      this.lastPairCount+=pairs.length;
      for(const [i,j] of pairs){const a=bodies[i],b=bodies[j];if(a.type==='static'&&b.type==='static')continue;
        if((a.maskBits&b.categoryBits)===0||(b.maskBits&a.categoryBits)===0)continue;
        const m=this._manifold(a,b);if(!m)continue;const key=a.id+':'+b.id;next.set(key,{a,b,normal:m.normal,penetration:m.penetration,sensor:a.sensor||b.sensor});manifolds.push(next.get(key));}
      for(let iteration=0;iteration<this.velocityIterations;iteration++)for(const c of manifolds)if(!c.sensor)this._resolveVelocity(c.a,c.b,c.normal);
      for(let iteration=0;iteration<this.positionIterations;iteration++)for(const c of manifolds)if(!c.sensor)this._resolvePosition(c.a,c.b,c.normal,c.penetration);
      const events=[];
      for(const [key,c] of next)events.push({type:this.contacts.has(key)?'stay':'begin',bodyA:c.a,bodyB:c.b,normal:{...c.normal},penetration:c.penetration,sensor:c.sensor});
      for(const [key,c] of this.contacts)if(!next.has(key))events.push({type:'end',bodyA:c.a,bodyB:c.b,normal:{...c.normal},penetration:0,sensor:c.sensor});
      this.contacts=next;this.lastContactCount=next.size;
      return events;
    }
    step(deltaTime){
      if(this.stepping||this.dispatching)throw new Error('PhysicsWorld2D.step cannot be called recursively.');
      const dt=clamp(finite(deltaTime),0,0.25);this.accumulator+=dt;
      const maxAccum=this.fixedTimeStep*this.maxSubSteps;
      if(this.accumulator>maxAccum){this.droppedTime+=this.accumulator-maxAccum;this.accumulator=maxAccum;}
      const events=[];let substeps=0;this.lastPairCount=0;this.lastContactCount=this.contacts.size;this.stepping=true;
      try{while(this.accumulator+1e-12>=this.fixedTimeStep&&substeps<this.maxSubSteps){events.push(...this._substep(this.fixedTimeStep));this.accumulator-=this.fixedTimeStep;substeps++;}}
      finally{this.stepping=false;}
      // Dispatch only after solver iteration; callbacks may safely mutate the world.
      this.lastSubsteps=substeps;
      this.dispatching=true;
      try{for(const event of events)for(const listener of [...this.listeners])listener(event);}
      finally{this.dispatching=false;}
      return{substeps,alpha:this.accumulator/this.fixedTimeStep,events,droppedTime:this.droppedTime,stats:this.getStats()};
    }
    getStats(){return{bodyCount:this.bodies.size,broadphasePairs:this.lastPairCount,contacts:this.lastContactCount,substeps:this.lastSubsteps,droppedTime:this.droppedTime,accumulator:this.accumulator};}
    queryAABB(bounds,maxResults=1024){
      const limit=clamp(Math.trunc(finite(maxResults,1024)),1,50000),result=[];
      for(const b of this.bodies.values()){if(!b.enabled)continue;const r=this._bounds(b);
        if(r.x<=bounds.x+bounds.w&&r.x+r.w>=bounds.x&&r.y<=bounds.y+bounds.h&&r.y+r.h>=bounds.y){result.push(b);if(result.length>=limit)break;}}
      return result;
    }
    clear(){this.bodies.clear();this.contacts.clear();this.listeners.clear();this.accumulator=0;this.droppedTime=0;this.nextId=1;this.stepping=false;this.dispatching=false;this.lastPairCount=0;this.lastContactCount=0;this.lastSubsteps=0;}
  }

  class NavigationGrid2D {
    static findPath(tileMap,start,goal,{maxVisited=20000,allowDiagonal=false}={}){
      if(!(tileMap instanceof TileMap2D))throw new TypeError('Navigation requires a TileMap2D instance.');
      const sx=Math.trunc(finite(start?.x)),sy=Math.trunc(finite(start?.y)),gx=Math.trunc(finite(goal?.x)),gy=Math.trunc(finite(goal?.y));
      if(tileMap.getTile(sx,sy)!==0||tileMap.getTile(gx,gy)!==0)return [];
      const limit=clamp(Math.trunc(finite(maxVisited,20000)),1,200000);
      const directions=allowDiagonal
        ? [[0,-1],[1,0],[0,1],[-1,0],[-1,-1],[1,-1],[1,1],[-1,1]]
        : [[0,-1],[1,0],[0,1],[-1,0]];
      const key=(x,y)=>x+':'+y,heuristic=(x,y)=>allowDiagonal?Math.max(Math.abs(gx-x),Math.abs(gy-y)):Math.abs(gx-x)+Math.abs(gy-y);
      const heap=[],best=new Map(),previous=new Map();let sequence=0,visited=0;
      const less=(a,b)=>a.f-b.f||a.h-b.h||a.sequence-b.sequence;
      const push=item=>{
        heap.push(item);let index=heap.length-1;
        while(index>0){const parent=(index-1)>>1;if(less(heap[parent],item)<=0)break;heap[index]=heap[parent];index=parent;}
        heap[index]=item;
      };
      const pop=()=>{
        const first=heap[0],last=heap.pop();
        if(heap.length){let index=0;while(true){let child=index*2+1;if(child>=heap.length)break;if(child+1<heap.length&&less(heap[child+1],heap[child])<0)child++;if(less(last,heap[child])<=0)break;heap[index]=heap[child];index=child;}heap[index]=last;}
        return first;
      };
      const startKey=key(sx,sy);best.set(startKey,0);push({x:sx,y:sy,g:0,h:heuristic(sx,sy),f:heuristic(sx,sy),sequence:sequence++});
      while(heap.length&&visited<limit){
        const current=pop(),currentKey=key(current.x,current.y);
        if(current.g!==best.get(currentKey))continue;
        visited++;
        if(current.x===gx&&current.y===gy){
          const path=[{x:gx,y:gy}];let cursor=currentKey;
          while(previous.has(cursor)){cursor=previous.get(cursor);const [x,y]=cursor.split(':').map(Number);path.push({x,y});}
          path.reverse();return path;
        }
        for(const [dx,dy] of directions){
          const x=current.x+dx,y=current.y+dy;
          if(tileMap.getTile(x,y)!==0)continue;
          if(dx&&dy&&(tileMap.getTile(current.x+dx,current.y)!==0||tileMap.getTile(current.x,current.y+dy)!==0))continue;
          const nextKey=key(x,y),cost=current.g+(dx&&dy?Math.SQRT2:1);
          if(cost>=(best.get(nextKey)??Infinity))continue;
          best.set(nextKey,cost);previous.set(nextKey,currentKey);
          const h=heuristic(x,y);push({x,y,g:cost,h,f:cost+h,sequence:sequence++});
        }
      }
      return [];
    }
  }

  function computePixelPerfectViewport(width,height,virtualWidth,virtualHeight){
    const w=Math.max(1,finite(width,1)),h=Math.max(1,finite(height,1)),vw=Math.max(1,finite(virtualWidth,320)),vh=Math.max(1,finite(virtualHeight,180));
    const raw=Math.min(w/vw,h/vh),integerScale=Math.floor(raw);
    const scale=integerScale>=1?integerScale:raw;
    const viewportWidth=vw*scale,viewportHeight=vh*scale;
    return {scale,integerScale:integerScale>=1, x:(w-viewportWidth)/2,y:(h-viewportHeight)/2,width:viewportWidth,height:viewportHeight,virtualWidth:vw,virtualHeight:vh};
  }

  function drawLights(context,lights,viewport,{ambient='rgba(0,0,0,0.55)',maxLights=64}={}){
    context.save();
    context.globalCompositeOperation='source-over';
    context.fillStyle=ambient;context.fillRect(viewport.x,viewport.y,viewport.width,viewport.height);
    context.globalCompositeOperation='lighter';
    for(const light of (Array.isArray(lights)?lights:[]).slice(0,maxLights)){
      const x=finite(light.x),y=finite(light.y),radius=clamp(finite(light.radius,128),1,4096),intensity=clamp(finite(light.intensity,1),0,4);
      const color=typeof light.color==='string'?light.color:'#ffffff';
      const gradient=context.createRadialGradient(x,y,0,x,y,radius);
      gradient.addColorStop(0,color);
      gradient.addColorStop(1,'rgba(0,0,0,0)');
      context.globalAlpha=intensity/4;
      context.fillStyle=gradient;context.fillRect(x-radius,y-radius,radius*2,radius*2);
    }
    context.restore();
  }

  const tileMaps=new Map();
  const tileAssets=new Map();
  function createTileMap(id,options={}){
    const key=String(id||'').trim();
    if(!key||key.length>128||['__proto__','prototype','constructor'].includes(key))throw new TypeError('Invalid TileMap identifier.');
    if(tileMaps.has(key))return tileMaps.get(key);
    if(tileMaps.size>=128)throw new RangeError('Project exceeds the 128 TileMap limit.');
    const map=new TileMap2D(options);tileMaps.set(key,map);tileAssets.set(key,new Map());return map;
  }
  function getTileMap(id){return tileMaps.get(String(id||''))||null;}
  function removeTileMap(id){const key=String(id||'');tileAssets.delete(key);return tileMaps.delete(key);}
  function setTileAsset(mapId,tileId,assetName){
    const key=String(mapId||''),id=Math.trunc(finite(tileId));
    if(!tileMaps.has(key)||id<=0||id>0xffffffff)throw new TypeError('TileMap and positive tile ID are required.');
    const asset=String(assetName||'').trim();if(!asset||asset.length>160)throw new TypeError('Tile asset name is invalid.');
    const assets=tileAssets.get(key);if(!assets.has(id)&&assets.size>=4096)throw new RangeError('TileMap exceeds the 4096 tile-asset definition limit.');
    assets.set(id,asset);return true;
  }
  function getTileAsset(mapId,tileId){return tileAssets.get(String(mapId||''))?.get(Math.trunc(finite(tileId)))||'';}
  function serializeTileMaps(){
    return [...tileMaps.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([id,map])=>({
      id,data:map.serialize(),assets:[...(tileAssets.get(id)||new Map()).entries()].sort((a,b)=>a[0]-b[0]).map(([tileId,asset])=>({tileId,asset}))
    }));
  }
  function validateTileMaps(payload){
    if(!Array.isArray(payload)||payload.length>128)throw new TypeError('TileMap project payload is invalid or too large.');
    const seen=new Set(),normalized=[];
    let totalTiles=0,totalAssets=0;
    for(const item of payload){
      if(!item||typeof item.id!=='string'||!item.id||item.id.length>128||seen.has(item.id))throw new TypeError('TileMap identifier is invalid or duplicated.');
      seen.add(item.id);
      if(!item.data||!Array.isArray(item.data.tiles)||item.data.tiles.length>250000)throw new RangeError('A TileMap exceeds the 250000 tile limit.');
      totalTiles+=item.data.tiles.length;
      if(totalTiles>500000)throw new RangeError('Project exceeds the 500000 total TileMap tile limit.');
      const map=TileMap2D.deserialize(item.data,{maxTiles:250000});
      const assets=new Map();
      if(!Array.isArray(item.assets)||item.assets.length>4096)throw new TypeError('TileMap tile asset list is invalid.');
      totalAssets+=item.assets.length;
      if(totalAssets>32768)throw new RangeError('Project exceeds the TileMap tile-asset definition limit.');
      for(const entry of item.assets){
        if(!entry||!Number.isSafeInteger(entry.tileId)||entry.tileId<=0||typeof entry.asset!=='string'||!entry.asset||entry.asset.length>160)throw new TypeError('TileMap tile asset entry is invalid.');
        assets.set(entry.tileId,entry.asset);
      }
      normalized.push({id:item.id,data:map.serialize(),assets:[...assets.entries()].sort((a,b)=>a[0]-b[0]).map(([tileId,asset])=>({tileId,asset}))});
    }
    return normalized;
  }
  function restoreTileMaps(payload){
    const normalized=validateTileMaps(payload);
    const nextMaps=new Map(),nextAssets=new Map();
    for(const item of normalized){
      nextMaps.set(item.id,TileMap2D.deserialize(item.data));
      nextAssets.set(item.id,new Map(item.assets.map(entry=>[entry.tileId,entry.asset])));
    }
    tileMaps.clear();tileAssets.clear();
    for(const [id,map] of nextMaps)tileMaps.set(id,map);
    for(const [id,assets] of nextAssets)tileAssets.set(id,assets);
    return tileMaps.size;
  }

  const camera=new Camera2D();
  const physicsWorld=new PhysicsWorld2D();
  const physicsHandles=new Map();
  function physicsCreateNamedBody2D(name,x,y,mass,shape){
    const key=String(name||'').trim();if(!key||key.length>96)throw new TypeError('Physics body name must contain 1 to 96 characters.');
    const previous=physicsHandles.get(key);
    if(previous){physicsWorld.destroyBody(previous);physicsHandles.delete(key);}
    const numericMass=finite(mass,1);
    let body;
    try{
      body=physicsWorld.createBody({type:numericMass<=0?'static':'dynamic',mass:Math.max(0.0001,numericMass),x:finite(x),y:finite(y),shape});
    }catch(error){
      if(previous){physicsWorld.bodies.set(previous.id,previous);physicsHandles.set(key,previous);}
      throw error;
    }
    physicsHandles.set(key,body);return body.id;
  }
  function physicsCreateBody2D(name,x,y,width,height,mass=1){
    return physicsCreateNamedBody2D(name,x,y,mass,{type:'box',width:Math.max(0.01,finite(width,16)),height:Math.max(0.01,finite(height,16))});
  }
  function physicsCreateCircleBody2D(name,x,y,radius,mass=1){
    return physicsCreateNamedBody2D(name,x,y,mass,{type:'circle',radius});
  }
  function physicsCreateCapsuleBody2D(name,x,y,radius,height,mass=1){
    return physicsCreateNamedBody2D(name,x,y,mass,{type:'capsule',radius,height});
  }
  function physicsCreatePolygonBody2D(name,x,y,vertices,mass=1){
    return physicsCreateNamedBody2D(name,x,y,mass,{type:'polygon',vertices});
  }
  function physicsDestroyBody2D(name){const key=String(name||'');const body=physicsHandles.get(key);if(!body)return false;physicsHandles.delete(key);return physicsWorld.destroyBody(body);}
  function physicsSetVelocity2D(name,x,y){const body=physicsHandles.get(String(name||''));if(!body)throw new TypeError('Unknown 2D physics body: '+String(name));physicsWorld.setVelocity(body,x,y);return true;}
  function physicsSetFilter2D(name,categoryBits,maskBits){const body=physicsHandles.get(String(name||''));if(!body)throw new TypeError('Unknown 2D physics body: '+String(name));physicsWorld.setCollisionFilter(body,categoryBits,maskBits);return true;}
  function physicsApplyForce2D(name,x,y){const body=physicsHandles.get(String(name||''));if(!body)throw new TypeError('Unknown 2D physics body: '+String(name));physicsWorld.applyForce(body,x,y);return true;}
  function physicsGetState2D(name){const body=physicsHandles.get(String(name||''));return body?[body.x,body.y,body.vx,body.vy]:[];}
  function physicsGetStats2D(){const stats=physicsWorld.getStats();return[stats.bodyCount,stats.broadphasePairs,stats.contacts,stats.substeps,stats.droppedTime];}
  function resetPhysicsWorld2D(){physicsHandles.clear();physicsWorld.clear();return true;}
  window.PStudio2D=Object.freeze({
    Camera2D,TileMap2D,SpriteAnimation2D,SpatialHash2D,PhysicsWorld2D,NavigationGrid2D,
    computePixelPerfectViewport,drawLights,physicsWorld,resetPhysicsWorld2D,physicsCreateBody2D,physicsCreateCircleBody2D,physicsCreateCapsuleBody2D,physicsCreatePolygonBody2D,physicsDestroyBody2D,physicsSetVelocity2D,physicsSetFilter2D,physicsApplyForce2D,physicsGetState2D,physicsGetStats2D,
    getCamera:()=>camera,
    createCamera:options=>new Camera2D(options),
    createTileMap,getTileMap,removeTileMap,setTileAsset,getTileAsset,
    serializeTileMaps,validateTileMaps,restoreTileMaps,
  });
})();
