const test=require('node:test');
const assert=require('node:assert/strict');
const {buildPStudioRgba8MipChain,getPStudioRgba8MipLevelCount}=require('../static/pstudio_graphics_texture_mips.mjs');
const {createPStudioGraphicsSceneAsset}=require('../static/pstudio_graphics_scene_asset.mjs');

test('mip count covers rectangular levels',()=>{
 assert.equal(getPStudioRgba8MipLevelCount(1,1),1);
 assert.equal(getPStudioRgba8MipLevelCount(4,4),3);
 assert.equal(getPStudioRgba8MipLevelCount(8,2),4);
 assert.equal(getPStudioRgba8MipLevelCount(7,3),3);
});
test('sRGB color mips average in linear light',()=>{
 const data=Uint8Array.from([0,0,0,255, 255,255,255,255, 0,0,0,255, 255,255,255,255]);
 const levels=buildPStudioRgba8MipChain({width:2,height:2,data,semantic:'color-srgb'});
 assert.equal(levels.length,2);
 assert.ok(Math.abs(levels[1].data[0]-188)<=1);
});
test('normal-map mips renormalize tangent-space vectors',()=>{
 const data=new Uint8Array(16);
 for(let i=0;i<4;i++)data.set([128,128,255,255],i*4);
 const p=buildPStudioRgba8MipChain({width:2,height:2,data,semantic:'normal'})[1].data;
 const n=[p[0]/127.5-1,p[1]/127.5-1,p[2]/127.5-1];
 assert.ok(Math.abs(Math.hypot(...n)-1)<0.02);
 assert.ok(n[2]>0.98);
});
test('odd dimensions keep all texels',()=>{
 const data=Uint8Array.from([0,0,0,255,100,100,100,255,200,200,200,255]);
 const levels=buildPStudioRgba8MipChain({width:3,height:1,data,semantic:'data'});
 assert.equal(levels.length,2);
 assert.equal(levels[1].data[0],100);
});
test('mip generation can be disabled and has a memory budget',()=>{
 const data=new Uint8Array(64);
 assert.equal(buildPStudioRgba8MipChain({width:4,height:4,data,generateMipmaps:false}).length,1);
 assert.throws(()=>buildPStudioRgba8MipChain({width:4,height:4,data,maxMipBytes:20}),/memory budget/);
});
test('scene asset descriptors retain mip semantics',()=>{
 const scene=createPStudioGraphicsSceneAsset({
  id:'scene.asset-mips',
  geometries:[{id:'geo',positions:[0,0,0,1,0,0,0,1,0]}],
  textures:[{id:'normal',width:2,height:2,data:new Uint8Array([128,128,255,255,128,128,255,255,128,128,255,255,128,128,255,255]),format:'rgba8unorm',mipSemantic:'normal',mipmapFilter:'linear'}],
  materials:[{id:'mat',model:'pbr'}],
  entities:[{id:'entity',geometryId:'geo',materialId:'mat'}]
 });
 assert.equal(scene.textures[0].mipSemantic,'normal');
 assert.equal(scene.textures[0].useMipmaps,true);
 assert.equal(scene.textures[0].mipLevels.length,2);
 assert.equal(scene.textures[0].mipLevels[0].data,scene.textures[0].data,'base mip should share the asset-owned RGBA8 bytes');
});
