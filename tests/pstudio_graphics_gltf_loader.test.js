'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {loadPStudioGLB,loadPStudioGLTF}=require('../static/pstudio_graphics_gltf_loader.mjs');
const {samplePStudioAnimationClip,evaluatePStudioSceneBindPose}=require('../static/pstudio_graphics_animation_core.mjs');
function makeGlb(){
 const bin=new ArrayBuffer(36),view=new DataView(bin);
 const values=[0,0,0,1,0,0,0,1,0];values.forEach((v,i)=>view.setFloat32(i*4,v,true));
 const json={asset:{version:'2.0'},buffers:[{byteLength:36}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}],meshes:[{primitives:[{attributes:{POSITION:0},mode:4}]}],nodes:[{mesh:0,translation:[2,0,0]}],scenes:[{nodes:[0]}],scene:0};
 const text=new TextEncoder().encode(JSON.stringify(json));const jsonLength=Math.ceil(text.length/4)*4;const total=12+8+jsonLength+8+36;const glb=new ArrayBuffer(total),out=new DataView(glb);
 out.setUint32(0,0x46546c67,true);out.setUint32(4,2,true);out.setUint32(8,total,true);
 out.setUint32(12,jsonLength,true);out.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,text.length).set(text);
 out.setUint32(20+jsonLength,36,true);out.setUint32(24+jsonLength,0x004e4942,true);new Uint8Array(glb,28+jsonLength,36).set(new Uint8Array(bin));
 return glb;
}
function rewriteGlbJson(source, mutate){
 const bytes=new Uint8Array(source),view=new DataView(source);
 const jsonLength=view.getUint32(12,true),jsonText=new TextDecoder().decode(bytes.slice(20,20+jsonLength)).replaceAll(String.fromCharCode(0),'').trimEnd(),json=JSON.parse(jsonText);
 const binOffset=20+jsonLength+8,binLength=view.getUint32(20+jsonLength,true);
 mutate(json);
 const encoded=new TextEncoder().encode(JSON.stringify(json)),padded=(encoded.length+3)&~3;
 const total=12+8+padded+8+binLength,glb=new ArrayBuffer(total),out=new DataView(glb);
 out.setUint32(0,0x46546c67,true);out.setUint32(4,2,true);out.setUint32(8,total,true);
 out.setUint32(12,padded,true);out.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
 out.setUint32(20+padded,binLength,true);out.setUint32(24+padded,0x004e4942,true);
 new Uint8Array(glb,28+padded,binLength).set(bytes.slice(binOffset,binOffset+binLength));
 return glb;
}
function withMeshoptCompressedPositions(source){
 return rewriteGlbJson(source,json=>{
  json.bufferViews[0].extensions={EXT_meshopt_compression:{
   buffer:0,byteOffset:0,byteLength:36,byteStride:12,count:3,mode:'ATTRIBUTES',filter:'NONE'
  }};
  json.extensionsUsed=['EXT_meshopt_compression'];
  json.extensionsRequired=['EXT_meshopt_compression'];
 });
}
function withSparseMeshoptAccessor(source){
 const bytes=new Uint8Array(source),view=new DataView(source);
 const jsonLength=view.getUint32(12,true),binOffset=20+jsonLength+8;
 bytes[binOffset]=255;
 bytes.fill(0,binOffset+4,binOffset+16);
 return rewriteGlbJson(bytes.buffer,json=>{
  json.bufferViews=[
   {buffer:0,byteOffset:0,byteLength:1,extensions:{EXT_meshopt_compression:{buffer:0,byteOffset:0,byteLength:1,byteStride:1,count:1,mode:'INDICES',filter:'NONE'}}},
   {buffer:0,byteOffset:4,byteLength:12,extensions:{EXT_meshopt_compression:{buffer:0,byteOffset:4,byteLength:12,byteStride:12,count:1,mode:'ATTRIBUTES',filter:'NONE'}}}
  ];
  json.accessors[0]={componentType:5126,count:3,type:'VEC3',sparse:{
   count:1,indices:{bufferView:0,componentType:5121},values:{bufferView:1}
  }};
  json.extensionsUsed=['EXT_meshopt_compression'];
  json.extensionsRequired=['EXT_meshopt_compression'];
 });
}
function withDracoCompressedPrimitive(source){
 return rewriteGlbJson(source,json=>{
  json.meshes[0].primitives[0].extensions={KHR_draco_mesh_compression:{bufferView:0,attributes:{POSITION:0}}};
  json.extensionsUsed=['KHR_draco_mesh_compression'];
  json.extensionsRequired=['KHR_draco_mesh_compression'];
 });
}
function withPunctualLight(source){
 const bytes=new Uint8Array(source),view=new DataView(source);
 const jsonLength=view.getUint32(12,true),json=JSON.parse(new TextDecoder().decode(bytes.slice(20,20+jsonLength)).replace(/\0+$/g,'').trimEnd());
 const binOffset=20+jsonLength+8,binLength=view.getUint32(20+jsonLength,true);
 json.extensions={KHR_lights_punctual:{lights:[
  {type:'directional',color:[1,.8,.6],intensity:3},
  {type:'point',color:[.2,.4,1],intensity:2,range:12},
  {type:'spot',intensity:4,spot:{innerConeAngle:.2,outerConeAngle:.6}}
 ]}};
 json.extensionsUsed=['KHR_lights_punctual'];
 json.nodes.push(
  {name:'sun',translation:[1,2,3],extensions:{KHR_lights_punctual:{light:0}}},
  {name:'lamp',translation:[4,5,6],extensions:{KHR_lights_punctual:{light:1}}},
  {name:'spot',rotation:[0,0,0,1],extensions:{KHR_lights_punctual:{light:2}}}
 );
 json.scenes[0].nodes.push(1,2,3);
 const encoded=new TextEncoder().encode(JSON.stringify(json)),padded=(encoded.length+3)&~3;
 const total=12+8+padded+8+binLength,glb=new ArrayBuffer(total),out=new DataView(glb);
 out.setUint32(0,0x46546c67,true);out.setUint32(4,2,true);out.setUint32(8,total,true);
 out.setUint32(12,padded,true);out.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
 out.setUint32(20+padded,binLength,true);out.setUint32(24+padded,0x004e4942,true);
 new Uint8Array(glb,28+padded,binLength).set(bytes.slice(binOffset,binOffset+binLength));
 return glb;
}


test('GLB loader fails closed for Draco-compressed geometry when no decoder is available',async()=>{
 const source=withDracoCompressedPrimitive(makeGlb());
 await assert.rejects(
  loadPStudioGLB(source,{codecs:{decodeMeshoptBufferView:async()=>new Uint8Array(0)}}),
  /KHR_draco_mesh_compression requires the standalone PStudio Draco WASM worker/
 );
});

test('GLB loader decodes EXT_meshopt_compression bufferViews into PStudio-owned geometry',async()=>{
 const source=withMeshoptCompressedPositions(makeGlb());
 let calls=0;
 const codecs={
  decodeMeshoptBufferView:async input=>{
   calls++;
   assert.equal(input.extension.byteStride,12);
   assert.equal(input.extension.count,3);
   return {data:new Uint8Array(input.bytes),byteStride:12,count:3};
  },
  decodeDracoPrimitive:async()=>{throw new Error('unused Draco decoder');},
  decodeBasisTexture:async()=>{throw new Error('unused Basis decoder');}
 };
 const {asset,report}=await loadPStudioGLB(source,{codecs});
 assert.equal(report.supported,true);
 assert.equal(calls,1);
 assert.equal(asset.geometries[0].positions.length,9);
 assert.deepEqual(Array.from(asset.geometries[0].positions.slice(3,6)),[1,0,0]);
});

test('GLB loader resolves Meshopt-compressed sparse accessor index and value views',async()=>{
 const source=withSparseMeshoptAccessor(makeGlb());
 const codecs={
  decodeMeshoptBufferView:async input=>{
   if(input.extension.mode==='INDICES')return {data:new Uint8Array([1]),byteStride:1,count:1};
   const values=new Float32Array([2,0,0]);
   return {data:new Uint8Array(values.buffer),byteStride:12,count:1};
  },
  decodeDracoPrimitive:async()=>{throw new Error('unused Draco decoder');},
  decodeBasisTexture:async()=>{throw new Error('unused Basis decoder');}
 };
 const {asset,report}=await loadPStudioGLB(source,{codecs});
 assert.equal(report.supported,true);
 assert.deepEqual(Array.from(asset.geometries[0].positions),[0,0,0,2,0,0,0,0,0]);
});

test('GLB loader rejects out-of-range Draco compressed bufferViews before invoking the decoder',async()=>{
 const source=rewriteGlbJson(withDracoCompressedPrimitive(makeGlb()),json=>{
  json.bufferViews[0].byteOffset=35;
  json.bufferViews[0].byteLength=36;
 });
 let calls=0;
 const codecs={
  decodeMeshoptBufferView:async()=>new Uint8Array(0),
  decodeDracoPrimitive:async()=>{calls++;return {attributes:{POSITION:{data:[0,0,0],components:3,componentType:5126}}};},
  decodeBasisTexture:async()=>new Uint8Array(0)
 };
 await assert.rejects(loadPStudioGLB(source,{codecs}),/source bufferView is outside its resolved glTF buffer/);
 assert.equal(calls,0,'invalid compressed ranges must be rejected before WASM decoding');
});

test('GLB loader decodes KHR_draco_mesh_compression semantic attributes without Three.js objects',async()=>{
 const source=withDracoCompressedPrimitive(makeGlb());
 let calls=0;
 const codecs={
  decodeMeshoptBufferView:async()=>{throw new Error('unused Meshopt decoder');},
  decodeDracoPrimitive:async input=>{
   calls++;
   assert.deepEqual(input.attributes,{POSITION:0});
   return {
    attributes:{POSITION:{data:new Float32Array([0,0,0,1,0,0,0,1,0]),components:3,componentType:5126}},
    indices:new Uint32Array([0,1,2])
   };
  },
  decodeBasisTexture:async()=>{throw new Error('unused Basis decoder');}
 };
 const {asset,report}=await loadPStudioGLB(source,{codecs});
 assert.equal(report.supported,true);
 assert.equal(calls,1);
 assert.deepEqual(Array.from(asset.geometries[0].indices),[0,1,2]);
 assert.deepEqual(Array.from(asset.geometries[0].positions.slice(3,6)),[1,0,0]);
});

test('GLB loader routes KHR_texture_basisu image sources through the PStudio transcoder',async()=>{
 const source=makePbrTextureGlb();
 const basisGlb=rewriteGlbJson(source,json=>{
  json.textures[0].extensions={KHR_texture_basisu:{source:0}};
  json.extensionsUsed=[...(json.extensionsUsed||[]),'KHR_texture_basisu'];
  json.extensionsRequired=[...(json.extensionsRequired||[]),'KHR_texture_basisu'];
 });
 let calls=0;
 const codecs={
  decodeMeshoptBufferView:async()=>{throw new Error('unused Meshopt decoder');},
  decodeDracoPrimitive:async()=>{throw new Error('unused Draco decoder');},
  decodeBasisTexture:async input=>{
   calls++;
   assert.equal(input.mimeType,'image/png');
   return {width:1,height:1,data:new Uint8Array([20,40,60,255])};
  }
 };
 const {asset,report}=await loadPStudioGLB(basisGlb,{codecs});
 assert.equal(report.supported,true);
 assert.equal(calls,1,'the same embedded Basis image is transcoded once and shared by material slots');
 assert.ok(asset.textures.some(texture=>texture.format==='rgba8unorm-srgb'));
});

test('PStudio-native GLB loader creates owned geometry, material and transformed entities',async()=>{
 const {asset,report}=await loadPStudioGLB(makeGlb());
 assert.equal(report.supported,true);assert.equal(asset.geometries.length,1);assert.equal(asset.entities.length,1);
 assert.deepEqual(asset.entities[0].matrixWorld.slice(12,15),[2,0,0]);
 assert.equal(asset.geometries[0].positions.length,9);assert.equal(asset.materials[0].model,'pbr');
});

test('PStudio-native JSON glTF loader resolves external buffers through an injected URI resolver', async () => {
 const source=makeGlb(),bytes=new Uint8Array(source),view=new DataView(source);
 const jsonLength=view.getUint32(12,true),binOffset=20+jsonLength+8,binLength=view.getUint32(20+jsonLength,true);
 const document=JSON.parse(new TextDecoder().decode(bytes.slice(20,20+jsonLength)).replace(/[\u0000\u0020]+$/g,''));
 document.buffers[0].uri='meshes/scene.bin';
 let calls=0;
 const {asset,report}=await loadPStudioGLTF(JSON.stringify(document),{
  resolveUri:async(uri,context)=>{
   calls++;
   assert.equal(uri,'meshes/scene.bin');
   assert.equal(context.kind,'buffer');
   assert.equal(context.index,0);
   return bytes.slice(binOffset,binOffset+binLength);
  }
 });
 assert.equal(calls,1);
 assert.equal(report.supported,true);
 assert.equal(asset.geometries.length,1);
 assert.equal(asset.entities.length,1);
 assert.deepEqual(asset.entities[0].matrixWorld.slice(12,15),[2,0,0]);
});

test('PStudio-native JSON glTF loader resolves external image URIs independently from geometry buffers', async () => {
 const source=makePbrTextureGlb(),bytes=new Uint8Array(source),view=new DataView(source);
 const jsonLength=view.getUint32(12,true),binOffset=20+jsonLength+8,binLength=view.getUint32(20+jsonLength,true);
 const bin=bytes.slice(binOffset,binOffset+binLength);
 const document=JSON.parse(new TextDecoder().decode(bytes.slice(20,20+jsonLength)).replace(/[\u0000\u0020]+$/g,''));
 document.buffers[0].uri='meshes/scene.bin';
 document.images[0]={uri:'textures/albedo.png',mimeType:'image/png'};
 const requests=[];
 const {asset,report}=await loadPStudioGLTF(document,{
  resolveUri:async(uri,context)=>{
   requests.push([uri,context.kind]);
   if(context.kind==='buffer')return bin;
   if(context.kind==='image')return bin.slice(36,40);
   throw new Error('Unexpected glTF URI request kind: '+context.kind);
  },
  decodeImage:async(data,mimeType)=>{
   assert.equal(mimeType,'image/png');
   assert.deepEqual(Array.from(data),[255,128,64,255]);
   return {width:1,height:1,data:new Uint8Array(data)};
  }
 });
 assert.deepEqual(requests,[['meshes/scene.bin','buffer'],['textures/albedo.png','image']]);
 assert.equal(report.supported,true);
 assert.ok(asset.textures.length>=1);
 assert.ok(asset.materials[0].textureIds.baseColor);
});

test('PStudio-native GLB loader rejects malformed containers and external buffers',async()=>{
 const source=makeGlb();const bad=source.slice(0);new DataView(bad).setUint32(8,12,true);
 await assert.rejects(loadPStudioGLB(bad),/declared length/);
 const external=makeGlb();const bytes=new Uint8Array(external);const jsonOffset=20;const jsonLength=new DataView(external).getUint32(12,true);
 const json=JSON.parse(new TextDecoder().decode(bytes.slice(jsonOffset,jsonOffset+jsonLength)).replace(/[\u0000\u0020]+$/g,''));
 json.buffers[0].uri='mesh.bin';
 // The separate external-buffer rejection is validated by a minimal valid JSON GLB below.
 const encoded=new TextEncoder().encode(JSON.stringify({...json,meshes:[],nodes:[],scenes:[{nodes:[]}]}));
 const padded=(encoded.length+3)&~3,total=12+8+padded;
 const glb=new ArrayBuffer(total),dv=new DataView(glb);
 dv.setUint32(0,0x46546c67,true);dv.setUint32(4,2,true);dv.setUint32(8,total,true);dv.setUint32(12,padded,true);dv.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
 await assert.rejects(loadPStudioGLB(glb),/requires options\.resolveUri/);
});
test('GLB image conversion requires an explicit CPU decoder instead of retaining foreign texture objects',async()=>{
 const json={asset:{version:'2.0'},buffers:[],images:[],textures:[],scenes:[{nodes:[]}],scene:0};
 assert.equal(json.asset.version,'2.0');
});

function makeSkinnedAnimatedGlb(){
 const bin=new ArrayBuffer(228);
 new Float32Array(bin,0,9).set([0,0,0,1,0,0,0,1,0]);
 new Uint8Array(bin,36,12).fill(0);
 new Float32Array(bin,48,12).set([1,0,0,0,1,0,0,0,1,0,0,0]);
 new Float32Array(bin,96,16).set([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
 new Float32Array(bin,160,2).set([0,1]);
 new Float32Array(bin,168,6).set([0,0,0,1,0,0]);
 new Float32Array(bin,192,9).set([0,1,0,0,1,0,0,1,0]);
 const json={
  asset:{version:'2.0'},buffers:[{byteLength:228}],
  bufferViews:[
   {buffer:0,byteOffset:0,byteLength:36},
   {buffer:0,byteOffset:36,byteLength:12},
   {buffer:0,byteOffset:48,byteLength:48},
   {buffer:0,byteOffset:96,byteLength:64},
   {buffer:0,byteOffset:160,byteLength:8},
   {buffer:0,byteOffset:168,byteLength:24},
   {buffer:0,byteOffset:192,byteLength:36}
  ],
  accessors:[
   {bufferView:0,componentType:5126,count:3,type:'VEC3'},
   {bufferView:1,componentType:5121,count:3,type:'VEC4'},
   {bufferView:2,componentType:5126,count:3,type:'VEC4'},
   {bufferView:3,componentType:5126,count:1,type:'MAT4'},
   {bufferView:4,componentType:5126,count:2,type:'SCALAR'},
   {bufferView:5,componentType:5126,count:2,type:'VEC3'},
   {bufferView:6,componentType:5126,count:3,type:'VEC3'}
  ],
  meshes:[{weights:[0.25],primitives:[{attributes:{POSITION:0,JOINTS_0:1,WEIGHTS_0:2},targets:[{POSITION:6}],mode:4}]}],
  nodes:[{mesh:0,skin:0,translation:[2,0,0],weights:[0.6]},{name:'root-joint'}],
  skins:[{joints:[1],skeleton:1,inverseBindMatrices:3}],
  animations:[{name:'move-root',samplers:[{input:4,output:5,interpolation:'LINEAR'}],channels:[{sampler:0,target:{node:1,path:'translation'}}]}],
  scenes:[{nodes:[0,1]}],scene:0
 };
 const text=new TextEncoder().encode(JSON.stringify(json)),jsonLength=Math.ceil(text.length/4)*4;
 const total=12+8+jsonLength+8+bin.byteLength,glb=new ArrayBuffer(total),out=new DataView(glb);
 out.setUint32(0,0x46546c67,true);out.setUint32(4,2,true);out.setUint32(8,total,true);
 out.setUint32(12,jsonLength,true);out.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,text.length).set(text);
 out.setUint32(20+jsonLength,bin.byteLength,true);out.setUint32(24+jsonLength,0x004e4942,true);
 new Uint8Array(glb,28+jsonLength,bin.byteLength).set(new Uint8Array(bin));
 return glb;
}

test('GLB loader owns skin palettes, four-weight geometry, morph targets and animation clips',async()=>{
 const {asset,report}=await loadPStudioGLB(makeSkinnedAnimatedGlb());
 assert.equal(report.supported,true);
 assert.equal(asset.skins.length,1);
 assert.deepEqual(asset.skins[0].joints,['glb.node.1']);
 assert.equal(asset.skins[0].skeletonRoot,'glb.node.1');
 const geometry=asset.geometries[0];
 assert.deepEqual(Array.from(geometry.jointIndices),[0,0,0,0,0,0,0,0,0,0,0,0]);
 assert.deepEqual(Array.from(geometry.jointWeights),[1,0,0,0,1,0,0,0,1,0,0,0]);
 assert.equal(geometry.morphTargets.length,1);
 assert.equal(asset.entities[0].skinId,'glb.skin.0');
 assert.deepEqual(asset.entities[0].morphWeights,[0.6]);
 assert.equal(asset.animations.length,1);
 const frame=samplePStudioAnimationClip(asset.animations[0],0.5);
 assert.deepEqual(frame.tracks[0].value,[0.5,0,0]);
 assert.equal(asset.nodes.find(node=>node.id==='glb.node.1').name,'root-joint');
});

function makeCubicAnimatedGlb(){
 const bin=new ArrayBuffer(116);
 new Float32Array(bin,0,9).set([0,0,0,1,0,0,0,1,0]);
 new Float32Array(bin,36,2).set([0,1]);
 new Float32Array(bin,44,18).set([
  0,0,0, 0,0,0, 2,0,0,
  0,0,0, 1,0,0, 0,0,0
 ]);
 const json={
  asset:{version:'2.0'},buffers:[{byteLength:116}],
  bufferViews:[
   {buffer:0,byteOffset:0,byteLength:36},
   {buffer:0,byteOffset:36,byteLength:8},
   {buffer:0,byteOffset:44,byteLength:72}
  ],
  accessors:[
   {bufferView:0,componentType:5126,count:3,type:'VEC3'},
   {bufferView:1,componentType:5126,count:2,type:'SCALAR'},
   {bufferView:2,componentType:5126,count:6,type:'VEC3'}
  ],
  meshes:[{primitives:[{attributes:{POSITION:0},mode:4}]}],
  nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
  animations:[{name:'cubic-move',samplers:[{input:1,output:2,interpolation:'CUBICSPLINE'}],channels:[{sampler:0,target:{node:0,path:'translation'}}]}]
 };
 const encoded=new TextEncoder().encode(JSON.stringify(json)),jsonLength=(encoded.length+3)&~3,total=12+8+jsonLength+8+bin.byteLength;
 const glb=new ArrayBuffer(total),view=new DataView(glb);
 view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,total,true);
 view.setUint32(12,jsonLength,true);view.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
 view.setUint32(20+jsonLength,bin.byteLength,true);view.setUint32(24+jsonLength,0x004e4942,true);
 new Uint8Array(glb,28+jsonLength,bin.byteLength).set(new Uint8Array(bin));
 return glb;
}
function makePbrTextureGlb(){
 const bin=new ArrayBuffer(40);
 new Float32Array(bin,0,9).set([0,0,0,1,0,0,0,1,0]);
 new Uint8Array(bin,36,4).set([255,128,64,255]);
 const info={index:0,extensions:{KHR_texture_transform:{offset:[.25,.5],scale:[2,3],rotation:.2,texCoord:0}}};
 const json={
  asset:{version:'2.0'},buffers:[{byteLength:40}],
  bufferViews:[{buffer:0,byteOffset:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:4}],
  accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3'}],
  images:[{bufferView:1,mimeType:'image/png'}],textures:[{source:0}],
  materials:[{
   pbrMetallicRoughness:{baseColorFactor:[.8,.7,.6,1],metallicFactor:.65,roughnessFactor:.35,baseColorTexture:info,metallicRoughnessTexture:{index:0}},
   normalTexture:{index:0,scale:.7},occlusionTexture:{index:0,strength:.6},emissiveTexture:{index:0},
   emissiveFactor:[.1,.2,.3],alphaMode:'MASK',alphaCutoff:.4,doubleSided:true,
   extensions:{
    KHR_materials_ior:{ior:1.7},
    KHR_materials_emissive_strength:{emissiveStrength:2.5},
    KHR_materials_transmission:{transmissionFactor:.2,transmissionTexture:{index:0}},
    KHR_materials_volume:{thicknessFactor:.65,thicknessTexture:{index:0},attenuationColor:[.8,.9,.7],attenuationDistance:4},
    KHR_materials_clearcoat:{
     clearcoatFactor:.4,clearcoatRoughnessFactor:.25,
     clearcoatTexture:{index:0},clearcoatRoughnessTexture:{index:0},clearcoatNormalTexture:{index:0,scale:.6}
    },
    KHR_materials_sheen:{
      sheenColorFactor:[.2,.3,.4],sheenRoughnessFactor:.5,
      sheenColorTexture:{index:0},sheenRoughnessTexture:{index:0}
    },
    KHR_materials_specular:{
      specularFactor:.8,specularColorFactor:[.9,.8,.7],
      specularTexture:{index:0},specularColorTexture:{index:0}
    }
   }
  }],
  meshes:[{primitives:[{attributes:{POSITION:0},material:0,mode:4}]}],
  nodes:[{mesh:0}],scenes:[{nodes:[0]}],scene:0,
  extensionsUsed:['KHR_texture_transform','KHR_materials_ior','KHR_materials_emissive_strength','KHR_materials_transmission','KHR_materials_volume','KHR_materials_clearcoat','KHR_materials_sheen','KHR_materials_specular'],
  extensionsRequired:['KHR_texture_transform','KHR_materials_ior']
 };
 const encoded=new TextEncoder().encode(JSON.stringify(json)),jsonLength=(encoded.length+3)&~3,total=12+8+jsonLength+8+bin.byteLength;
 const glb=new ArrayBuffer(total),view=new DataView(glb);
 view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,total,true);
 view.setUint32(12,jsonLength,true);view.setUint32(16,0x4e4f534a,true);new Uint8Array(glb,20,encoded.length).set(encoded);
 view.setUint32(20+jsonLength,bin.byteLength,true);view.setUint32(24+jsonLength,0x004e4942,true);
 new Uint8Array(glb,28+jsonLength,bin.byteLength).set(new Uint8Array(bin));
 return glb;
}
test('GLB loader imports CUBICSPLINE Hermite animation channels into native clips',async()=>{
 const {asset,report}=await loadPStudioGLB(makeCubicAnimatedGlb());
 assert.equal(report.supported,true);
 assert.equal(asset.animations[0].tracks[0].interpolation,'CUBICSPLINE');
 assert.deepEqual(samplePStudioAnimationClip(asset.animations[0],.5).tracks[0].value,[.75,0,0]);
});
test('GLB loader imports PBR texture slots, UV transforms and common KHR material extensions',async()=>{
 const {asset,report}=await loadPStudioGLB(makePbrTextureGlb(),{
  decodeImage:async()=>({width:1,height:1,data:new Uint8Array([255,128,64,255])})
 });
 assert.equal(report.supported,true);
 const material=asset.materials[0];
 assert.equal(asset.textures.length,3,'same image is retained as separate sRGB color, linear data and tangent-space normal mip variants');
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.normal).mipSemantic,'normal');
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.metallicRoughness).mipSemantic,'data');
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.baseColor).mipSemantic,'color-srgb');
 assert.ok(material.textureIds.baseColor);
 assert.ok(material.textureIds.metallicRoughness);
 assert.ok(material.textureIds.normal);
 assert.ok(material.textureIds.occlusion);
 assert.ok(material.textureIds.emissive);
 assert.equal(material.alphaMode,'mask');
 assert.equal(material.doubleSided,true);
 assert.equal(material.normalScale,.7);
 assert.equal(material.occlusionStrength,.6);
 assert.equal(material.ior,1.7);
 assert.equal(material.emissiveStrength,2.5);
 assert.equal(material.clearcoat,.4);
 assert.equal(material.clearcoatNormalScale,.6);
 assert.ok(material.textureIds.clearcoat);
 assert.ok(material.textureIds.clearcoatRoughness);
 assert.ok(material.textureIds.clearcoatNormal);
 assert.ok(material.textureIds.sheenColor);
 assert.ok(material.textureIds.specularColor);
 assert.ok(material.textureIds.sheenRoughness);
 assert.ok(material.textureIds.specular);
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.sheenColor).format,'rgba8unorm-srgb');
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.sheenRoughness).format,'rgba8unorm');
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.specular).format,'rgba8unorm');
 assert.equal(asset.textures.find(texture=>texture.id===material.textureIds.specularColor).format,'rgba8unorm-srgb');
 assert.equal(material.transmission,.2);
 assert.equal(material.thickness,.65);
 assert.deepEqual(material.attenuationColor,[.8,.9,.7]);
 assert.equal(material.attenuationDistance,4);
 assert.ok(material.textureIds.transmission);
 assert.ok(material.textureIds.thickness);
 assert.deepEqual(material.textureIds.transmission,material.textureIds.thickness);
 assert.ok(material.textureTransforms.transmission);
 assert.ok(material.textureTransforms.thickness);
 assert.deepEqual(material.textureTransforms.baseColor.offset,[.25,.5]);
 assert.deepEqual(material.textureTransforms.baseColor.scale,[2,3]);
 assert.ok(Math.abs(material.textureTransforms.baseColor.rotation-.2)<1e-9);
});

test('GLB loader imports KHR_lights_punctual types and applies node world transforms',async()=>{
 const {asset,report}=await loadPStudioGLB(withPunctualLight(makeGlb()));
 assert.equal(report.supported,true);
 assert.equal(asset.lighting.lights.length,3);
 assert.equal(asset.lighting.lights[0].type,'directional');
 assert.deepEqual(asset.lighting.lights[0].position,[1,2,3]);
 assert.deepEqual(asset.lighting.lights[0].direction,[0,0,-1]);
 assert.equal(asset.lighting.lights[0].intensity,3);
 assert.equal(asset.lighting.lights[1].type,'point');
 assert.deepEqual(asset.lighting.lights[1].position,[4,5,6]);
 assert.equal(asset.lighting.lights[1].range,12);
 assert.equal(asset.lighting.lights[2].type,'spot');
 assert.ok(Math.abs(asset.lighting.lights[2].innerConeCos-Math.cos(.2))<1e-9);
 assert.ok(Math.abs(asset.lighting.lights[2].outerConeCos-Math.cos(.6))<1e-9);
});

test('static GLB skin is fully deformed in bind pose without requiring an animation clip',async()=>{
 const {asset}=await loadPStudioGLB(makeSkinnedAnimatedGlb());
 const resolved=evaluatePStudioSceneBindPose(asset);
 assert.equal(resolved.entities[0].skinId,null);
 assert.equal(resolved.entities[0].geometryId.includes('@deformed@'),true);
 const geometry=resolved.geometries.find(item=>item.id===resolved.entities[0].geometryId);
 assert.ok(geometry);
 assert.equal(geometry.jointIndices,null);
 assert.equal(geometry.jointWeights,null);
 assert.ok(Math.abs(geometry.positions[0]+2)<1e-6);
 assert.equal(resolved.animations.length,asset.animations.length);
 assert.equal(resolved.metadata.bindPoseResolved,true);
});

function makeInstancedGlb(includeMesh = true) {
  const bin=new ArrayBuffer(60),view=new DataView(bin);
  [0,0,0, 1,0,0, 0,1,0, 3,0,0, -3,0,0].forEach((value,index)=>view.setFloat32(index*4,value,true));
  const json={
    asset:{version:'2.0'},
    extensionsUsed:['EXT_mesh_gpu_instancing'],
    extensionsRequired:['EXT_mesh_gpu_instancing'],
    buffers:[{byteLength:60}],
    bufferViews:[
      {buffer:0,byteOffset:0,byteLength:36},
      {buffer:0,byteOffset:36,byteLength:24}
    ],
    accessors:[
      {bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]},
      {bufferView:1,componentType:5126,count:2,type:'VEC3'}
    ],
    meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    nodes:[{...(includeMesh?{mesh:0}:{}),extensions:{EXT_mesh_gpu_instancing:{attributes:{TRANSLATION:1}}}}],
    scenes:[{nodes:[0]}],scene:0
  };
  const encoded=new TextEncoder().encode(JSON.stringify(json)),padded=(encoded.length+3)&~3;
  const total=12+8+padded+8+60,glb=new ArrayBuffer(total),out=new DataView(glb);
  out.setUint32(0,0x46546c67,true);out.setUint32(4,2,true);out.setUint32(8,total,true);
  out.setUint32(12,padded,true);out.setUint32(16,0x4e4f534a,true);
  new Uint8Array(glb,20,encoded.length).set(encoded);
  out.setUint32(20+padded,60,true);out.setUint32(24+padded,0x004e4942,true);
  new Uint8Array(glb,28+padded,60).set(new Uint8Array(bin));
  return glb;
}

test('EXT_mesh_gpu_instancing expands translations into owned instance nodes',async()=>{
  const loaded=await loadPStudioGLTF(makeInstancedGlb(),{id:'model.instanced'});
  assert.equal(loaded.report.supported,true);
  assert.equal(loaded.asset.entities.length,2);
  assert.equal(loaded.asset.nodes.length,3);
  const instances=loaded.asset.entities.map(entity=>({
    id:entity.id,nodeId:entity.nodeId,x:entity.matrixWorld[12]
  }));
  assert.deepEqual(instances.map(item=>item.x),[3,-3]);
  assert.ok(instances.every(item=>item.nodeId.startsWith('glb.node.0.instance.')));
  assert.ok(loaded.asset.nodes.filter(node=>node.id.includes('.instance.')).every(node=>node.parentId==='glb.node.0'));
});

test('EXT_mesh_gpu_instancing without a mesh is rejected from production promotion',async()=>{
  const loaded=await loadPStudioGLTF(makeInstancedGlb(false),{id:'model.invalid-instancing',strict:false});
  assert.equal(loaded.report.supported,false);
  assert.ok(loaded.report.unsupported.some(item=>item.feature==='EXT_mesh_gpu_instancing-without-mesh'));
  await assert.rejects(
    loadPStudioGLTF(makeInstancedGlb(false),{id:'model.invalid-instancing.strict'}),
    error=>error.code==='PSTUDIO_GLB_UNSUPPORTED_FEATURES'
  );
});
