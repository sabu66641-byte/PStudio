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
    pairs(items,getBounds=item=>item){
      const buckets=new Map(),large=[],pairs=new Map();
      const add=(a,b)=>{if(a===b)return;const i=Math.min(a,b),j=Math.max(a,b);pairs.set(i+':'+j,[i,j]);};
      items.forEach((item,index)=>{
        const b=getBounds(item),minX=Math.floor(b.x/this.cellSize),maxX=Math.floor((b.x+b.w)/this.cellSize),minY=Math.floor(b.y/this.cellSize),maxY=Math.floor((b.y+b.h)/this.cellSize);
        const count=(maxX-minX+1)*(maxY-minY+1);
        if(!Number.isFinite(count)||count>this.maxCellsPerBounds){large.push(index);return;}
        for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
          const key=key2(x,y);let bucket=buckets.get(key);if(!bucket){bucket=[];buckets.set(key,bucket);}bucket.push(index);
        }
      });
      for(const bucket of buckets.values())for(let i=0;i<bucket.length;i++)for(let j=i+1;j<bucket.length;j++)add(bucket[i],bucket[j]);
      for(const i of large)for(let j=0;j<items.length;j++)if(i!==j)add(i,j);
      return [...pairs.values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
    }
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
  window.PStudio2D=Object.freeze({
    Camera2D,TileMap2D,SpriteAnimation2D,SpatialHash2D,NavigationGrid2D,
    computePixelPerfectViewport,drawLights,
    getCamera:()=>camera,
    createCamera:options=>new Camera2D(options),
    createTileMap,getTileMap,removeTileMap,setTileAsset,getTileAsset,
    serializeTileMaps,validateTileMaps,restoreTileMaps,
  });
})();
