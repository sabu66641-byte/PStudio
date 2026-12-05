'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createPStudioGraphicsRenderingSuite,getPStudioGraphicsRenderingPassOrder}=require('../static/pstudio_graphics_rendering_suite.mjs');

test('PStudio rendering suite defines canonical atmosphere-to-present graph order',()=>{
 const suite=createPStudioGraphicsRenderingSuite({width:1920,height:1080});
 assert.equal(suite.plan.passes.length,17);
 assert.equal(suite.passes[0],'pstudio.rendering.shadow-map');
 assert.equal(suite.passes.at(-1),'pstudio.rendering.tone-map-present');
 assert.ok(suite.shaderLibraries.atmosphere.includes('pstudioRayleighPhase'));
 assert.ok(suite.shaderLibraries.water.includes('pstudioWaterBeerLambert'));
 assert.deepEqual(getPStudioGraphicsRenderingPassOrder().map(x=>x.id).slice(0,5),['shadow-map','sky-atmosphere','sky-background','ibl-diffuse','ibl-prefilter']);
 const skyEnvironment=suite.plan.resources.find(resource=>resource.id===suite.resources.skyRadiance);
 const skyBackground=suite.plan.resources.find(resource=>resource.id===suite.resources.skyBackground);
 assert.equal(skyEnvironment.width,skyEnvironment.height*2,'IBL radiance must be an equirectangular 2:1 environment map');
 assert.equal(skyBackground.width,1920);
 assert.equal(skyBackground.height,1080,'screen background must match viewport dimensions');
 suite.dispose();
});

test('PStudio native GPU executor uses GGX mip prefilter, material roughness LOD and depth-aware refractive water optics',()=>{
 const root=path.join(__dirname,'..','static');
 const executor=fs.readFileSync(path.join(root,'pstudio_graphics_webgpu_render_graph_executor.mjs'),'utf8');
 const renderer=fs.readFileSync(path.join(root,'pstudio_graphics_webgpu_scene_renderer.mjs'),'utf8');
 const suiteSource=fs.readFileSync(path.join(root,'pstudio_graphics_rendering_suite.mjs'),'utf8');
 assert.ok(suiteSource.includes('{mipLevelCount:5}'),'IBL resource must allocate a complete roughness mip chain');
 assert.ok(executor.includes('sampleIndex < 128u'),'GGX prefilter must importance-sample the environment');
 assert.ok(executor.includes('case "sky-background":'),'a camera-projected sky background stage must exist');
 assert.ok(executor.includes('case "fog-composite":'),'depth-aware fog must execute as a real WebGPU composite stage');
 assert.ok(executor.includes('"fog-composite": new Set([1])'),'fog composite must bind scene depth as a depth texture');
 assert.ok(executor.includes('"gi-probes": new Set([1])'),'GI probes must bind scene depth as a depth texture');
 assert.ok(executor.includes('let centerDepth = textureLoad(input1, centerPixel, 0);'),'GI must load depth without binding a filtering sampler to a depth texture');
 assert.ok(executor.includes('let neighborDepth = textureLoad(input1, samplePixel, 0);'),'GI depth-edge rejection must use exact per-pixel depth loads while color samples remain filtered');
 assert.ok(executor.includes('"fog-composite": "pgei-fog-composite"'),'fog composite must be included in PVCS stage attribution');
 assert.ok(executor.includes('let longitude = atan2(worldDirection.z, worldDirection.x);'),'screen background must reproject view rays into the equirectangular environment');
 assert.ok(executor.includes('let latitude = (0.5 - input.uv.y) * 3.14159265359;'),'atmosphere must render environment radiance in equirectangular coordinates');
 assert.ok(executor.includes('irradiance * (3.14159265359 / 128.0)'),'diffuse IBL must use cosine-weighted hemisphere integration');
 assert.ok(suiteSource.includes('iblDiffuse'),'diffuse irradiance must be a distinct render-graph resource');
 assert.ok(executor.includes('baseMipLevel: mipLevel, mipLevelCount: 1'),'each roughness level must render into its own mip');
 assert.ok(executor.includes('mipParameterBuffers'),'each mip must have independent parameter storage');
 assert.ok(executor.includes('minBindingSize: 224'),'fullscreen uniform layout must declare the full fourteen-vec4 ABI');
 assert.ok(executor.includes('size: 224 }'),'fullscreen bind groups must expose the complete uniform range');
 assert.equal(executor.includes('size: 192'),false,'no fullscreen uniform allocation or binding may retain the obsolete twelve-vec4 range');
 assert.ok(renderer.includes('textureSampleLevel(iblTexture, iblSampler'),'PBR specular IBL must select a roughness-dependent mip');
 assert.ok(executor.includes('textureLoad(input1'),'water surface must use depth-neighbour samples');
 assert.ok(executor.includes('refractedUv'),'water surface must use a depth-derived refractive UV');
 assert.ok(executor.includes('exp(-max(params.data[6].rgb'),'water absorption must use Beer-Lambert transmittance');
 assert.ok(executor.includes('pstudio'),'source file is PStudio-owned');
});

test('planar reflection declares the reflected sky, shadow and complete IBL inputs', () => {
 const suite=createPStudioGraphicsRenderingSuite();
 const pass=suite.plan.passes.find(item=>item.id==='pstudio.rendering.mirror-reflection');
 assert.ok(pass, 'planar reflection pass must exist');
 const reads=new Set(pass.reads.map(item=>item.resource));
 for (const resource of ['shadowDepth','skyRadiance','iblSpecular','iblDiffuse','iblBrdfLut']) {
   assert.ok(reads.has(suite.resources[resource]), 'mirror reflection must read ' + resource);
 }
 suite.dispose();
});

test('PStudio rendering suite refuses to execute unbound passes instead of silently dropping effects',async()=>{
 const suite=createPStudioGraphicsRenderingSuite();
 await assert.rejects(suite.execute({outputSurface:{id:'surface'}}),error=>error.code==='PSTUDIO_RENDER_PASS_EXECUTOR_MISSING');
 suite.dispose();
});
test('PStudio rendering suite requires an explicit output and honors explicit feature switches',async()=>{
 const suite=createPStudioGraphicsRenderingSuite({features:{water:false,gi:false,volumetrics:false,shadows:false,post:false,fog:false,atmosphere:false,ibl:false,opaque:false,depth:false,present:true},handlers:{'tone-map-present':async()=>true}});
 assert.equal(suite.passes.length,1);
 await assert.rejects(suite.execute(),/explicit outputSurface/);
 assert.equal((await suite.execute({outputSurface:{id:'canvas'}})).success,true);
 suite.dispose();
});
test('water Render Graph declares every resource edge required by mask, depth, reflection and composite stages', () => {
 const suite=createPStudioGraphicsRenderingSuite({features:{water:true,depth:false,shadows:true,atmosphere:true,ibl:true,opaque:true,fog:true,gi:false,volumetrics:false,post:false,present:true}});
 const pass=id=>suite.plan.passes.find(item=>item.id==='pstudio.rendering.'+id);
 const mask=pass('water-mask');
 const waterDepth=pass('water-depth');
 const reflection=pass('mirror-reflection');
 const surface=pass('water-surface');
 for(const [name,item] of [['water-mask',mask],['water-depth',waterDepth],['mirror-reflection',reflection],['water-surface',surface]]) assert.ok(item,name+' must be in the active water graph');
 assert.ok(mask.writes.some(item=>item.resource===suite.resources.waterMask&&item.access==='color-attachment'));
 assert.ok(mask.writes.some(item=>item.resource===suite.resources.waterMaskDepth&&item.access==='depth-attachment'));
 assert.ok(waterDepth.reads.some(item=>item.resource===suite.resources.sceneDepth));
 assert.ok(reflection.reads.some(item=>item.resource===suite.resources.skyRadiance));
 assert.ok(reflection.reads.some(item=>item.resource===suite.resources.iblSpecular));
 assert.ok(reflection.reads.some(item=>item.resource===suite.resources.iblDiffuse));
 assert.ok(reflection.reads.some(item=>item.resource===suite.resources.iblBrdfLut));
 for(const name of ['waterLinearDepth','mirrorReflection','skyBackground','waterMask']) {
   assert.ok(surface.reads.some(item=>item.resource===suite.resources[name]),'water composite must read '+name);
 }
 assert.ok(surface.reads.some(item=>item.resource===suite.resources.fogHdr),'water composite must consume the fogged HDR scene when fog is enabled');
 const positions=['water-mask','water-depth','mirror-reflection','water-surface'].map(id=>suite.passes.indexOf('pstudio.rendering.'+id));
 assert.ok(positions.every(i=>i>=0));
 assert.ok(positions.every((i,index)=>index===0||i>positions[index-1]),'water passes must execute in mask/depth/reflection/composite order');
 const formats=Object.fromEntries(suite.plan.resources.map(item=>[item.id,item.format]));
 assert.equal(formats[suite.resources.waterMask],'rgba16float');
 assert.equal(formats[suite.resources.waterMaskDepth],'depth32float');
 assert.equal(formats[suite.resources.waterLinearDepth],'r32float');
 assert.equal(formats[suite.resources.mirrorDepth],'depth32float');
 suite.dispose();
});

test('water automatically retains the opaque scene-depth dependency when depth effects are otherwise disabled', () => {
 const suite=createPStudioGraphicsRenderingSuite({features:{water:true,depth:false,shadows:false,gi:false,volumetrics:false,post:false}});
 assert.ok(suite.passes.includes('pstudio.rendering.depth-prepass'));
 assert.ok(suite.passes.includes('pstudio.rendering.water-depth'));
 const waterDepth=suite.plan.passes.find(pass=>pass.id==='pstudio.rendering.water-depth');
 assert.ok(waterDepth.reads.some(item=>item.resource===suite.resources.sceneDepth));
 suite.dispose();
});


test('GI and volumetric passes retain scene depth when water or fog requires the depth prepass', () => {
 const suite=createPStudioGraphicsRenderingSuite({features:{
  shadows:true,depth:false,water:true,fog:true,gi:true,volumetrics:true,post:true,
  atmosphere:true,ibl:true,opaque:true,present:true
 }});
 const pass=id=>suite.plan.passes.find(item=>item.id==='pstudio.rendering.'+id);
 assert.ok(pass('depth-prepass'),'water/fog must retain the shared scene-depth producer');
 for(const id of ['water-depth','fog-composite','gi-probes','volumetric-lighting']) {
  assert.ok(pass(id)?.reads.some(item=>item.resource===suite.resources.sceneDepth),
   id+' must declare its scene-depth read even when the standalone depth feature is disabled');
 }
 assert.ok(pass('volumetric-lighting').reads.some(item=>item.resource===suite.resources.shadowDepth));
 assert.ok(pass('gi-probes').reads.some(item=>item.resource===suite.resources.waterHdr));
 assert.ok(pass('volumetric-lighting').reads.some(item=>item.resource===suite.resources.waterHdr));
 assert.ok(pass('post-processing').reads.some(item=>item.resource===suite.resources.giIrradiance));
 assert.ok(pass('post-processing').reads.some(item=>item.resource===suite.resources.volumeHdr));
 assert.ok(pass('tone-map-present').reads.some(item=>item.resource===suite.resources.postHdr));
 suite.dispose();
});

test('PStudio rendering suite uses explicit executor for each active stage',async()=>{
 const calls=[];
 const handlers=Object.fromEntries(getPStudioGraphicsRenderingPassOrder().map(x=>[x.id,async()=>{calls.push(x.id);return true;}]));
 const suite=createPStudioGraphicsRenderingSuite({handlers});
 const result=await suite.execute({outputSurface:{id:'canvas'}});
 assert.equal(result.success,true);
 assert.equal(calls.length,17);
 suite.dispose();
});
