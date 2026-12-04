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
 assert.ok(executor.includes('let centerDepth = textureSample(input1, linearSampler, input.uv);'),'GI depth-aware sampling must use the scalar depth result, not a color channel');
 assert.ok(executor.includes('"fog-composite": "pgei-fog-composite"'),'fog composite must be included in PVCS stage attribution');
 assert.ok(executor.includes('let longitude = atan2(worldDirection.z, worldDirection.x);'),'screen background must reproject view rays into the equirectangular environment');
 assert.ok(executor.includes('let latitude = (0.5 - input.uv.y) * 3.14159265359;'),'atmosphere must render environment radiance in equirectangular coordinates');
 assert.ok(executor.includes('irradiance * (3.14159265359 / 128.0)'),'diffuse IBL must use cosine-weighted hemisphere integration');
 assert.ok(suiteSource.includes('iblDiffuse'),'diffuse irradiance must be a distinct render-graph resource');
 assert.ok(executor.includes('baseMipLevel: mipLevel, mipLevelCount: 1'),'each roughness level must render into its own mip');
 assert.ok(executor.includes('mipParameterBuffers'),'each mip must have independent parameter storage');
 assert.ok(executor.includes('minBindingSize: 224'),'fullscreen uniform layout must declare the full fourteen-vec4 ABI');
 assert.ok(executor.includes('size: 224 }'),'fullscreen bind groups must expose the complete uniform range');
 assert.doesNotMatch(executor, /(?:minBindingSize|size):\\s*192\\b/, 'no fullscreen uniform allocation or binding may retain the obsolete twelve-vec4 range');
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
test('water automatically retains the opaque scene-depth dependency when depth effects are otherwise disabled', () => {
 const suite=createPStudioGraphicsRenderingSuite({features:{water:true,depth:false,shadows:false,gi:false,volumetrics:false,post:false}});
 assert.ok(suite.passes.includes('pstudio.rendering.depth-prepass'));
 assert.ok(suite.passes.includes('pstudio.rendering.water-depth'));
 const waterDepth=suite.plan.passes.find(pass=>pass.id==='pstudio.rendering.water-depth');
 assert.ok(waterDepth.reads.some(item=>item.resource===suite.resources.sceneDepth));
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
