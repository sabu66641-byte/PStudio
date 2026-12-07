/* PStudio Environment FX: water, foliage, underwater caustics and volumetric depth fog. */
(() => {
  'use strict';
  const T = () => window.THREE;
  const water = new Set(), waterDetailMaterials = new Set(), foliage = new Set(), toonMaterials = new Set(), outlineMaterialCache = new Map(), foliageTranslucencyMaterials = new Set(), caustics = new Set(), parallaxMaterials = new Set(), triplanarMaterials = new Set(), terrainMaterials = new Set(), cloudPasses = new Set(), fogPasses = new Set(), contactShadowPasses = new Set();
  const has = (text, re) => re.test(String(text || ''));
  const addAfter = (source, token, code) => source.includes(token) ? source.replace(token, token + '\n' + code) : source;
  function markTSLPortable(material,feature){
    if(!material)return;
    const data=material.userData||(material.userData={});
    const alreadyTagged=data.pstudioTSLPortVersion===1&&Array.isArray(data.pstudioTSLFeatures);
    if(alreadyTagged){
      const approvedHookMatches=material.pstudioTSLPortApprovedCompileHook===material.onBeforeCompile
        &&material.pstudioTSLPortApprovedCacheKey===material.customProgramCacheKey;
      const knownCSM=data.pstudioCSMOnlyHook===true
        &&data.pstudioProbeShaderSetup!==true
        &&data.pstudioCSMHook===material.onBeforeCompile
        &&material.pstudioTSLPortApprovedCacheKey===material.customProgramCacheKey;
      if(!approvedHookMatches&&!knownCSM)data.pstudioTSLPortHasForeignHook=true;
    }else{
      const ownCompile=Object.prototype.hasOwnProperty.call(material,'onBeforeCompile')&&typeof material.onBeforeCompile==='function';
      const ownCacheKey=Object.prototype.hasOwnProperty.call(material,'customProgramCacheKey')&&typeof material.customProgramCacheKey==='function';
      const knownCSM=data.pstudioCSMOnlyHook===true
        &&data.pstudioProbeShaderSetup!==true
        &&data.pstudioCSMHook===material.onBeforeCompile
        &&!ownCacheKey;
      data.pstudioTSLPortHasForeignHook=(ownCompile&&!knownCSM)||(ownCacheKey&&!knownCSM);
      data.pstudioTSLPortVersion=1;
    }
    const features=Array.isArray(data.pstudioTSLFeatures)?data.pstudioTSLFeatures:[];
    if(!features.includes(feature))features.push(feature);
    data.pstudioTSLFeatures=features;
  };
  const sealTSLPortable=(material)=>{
    if(!material)return;
    material.pstudioTSLPortApprovedCompileHook=material.onBeforeCompile;
    material.pstudioTSLPortApprovedCacheKey=material.customProgramCacheKey;
  };
  const WATER = /water|river|lake|ocean|sea|lagoon|cascade|waterfall|foam|spray/i;
  const LEAF = /tree|foliage|leaf|leaves|canopy|grass|meadow|wildflower|pine|bush|shrub/i;
  const UNDER = /submerged|underwater|reef|riverbed|seabed|waterbed/i;

  function configureWaterDetail(material,object) {
    if(!material || material.userData.pstudioWaterDetailHQ)return material;
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial)return material;
    const role=String(object?.userData?.pstudioWaterDetail||'micro-ripple');
    const type=role==='spray-particles'?2:role==='shoreline-foam'?1:0;
    const u={time:{value:0},type:{value:type},strength:{value:type === 0 ? 0.72 : type === 1 ? 0.54 : 0.38}};
    markTSLPortable(material,'water-detail');
    const old=material.onBeforeCompile,oldKey=material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile=function(shader,renderer){
      if(old)old.call(this,shader,renderer);
      Object.assign(shader.uniforms,{uPStudioWaterDetailTime:u.time,uPStudioWaterDetailType:u.type,uPStudioWaterDetailStrength:u.strength});
      shader.vertexShader=addAfter(shader.vertexShader,'#include <common>',[
        'uniform float uPStudioWaterDetailTime;',
        'uniform float uPStudioWaterDetailType;',
        'varying vec3 vPStudioWaterDetailWorld;'
      ].join('\n'));
      shader.vertexShader=addAfter(shader.vertexShader,'#include <begin_vertex>',[
        'float detailWave=sin(position.x*1.7+position.z*1.13+uPStudioWaterDetailTime*1.7);',
        'float detailWave2=sin(position.x*.71-position.z*1.91-uPStudioWaterDetailTime*1.13);',
        'float detailMove=mix(.009,.002,uPStudioWaterDetailType);',
        'transformed.y+=detailMove*(detailWave*.65+detailWave2*.35);'
      ].join('\n'));
      shader.vertexShader=addAfter(shader.vertexShader,'#include <project_vertex>',[
        'vec4 pStudioDetailWorld=modelMatrix*vec4(transformed,1.0);',
        '#ifdef USE_INSTANCING',
        'pStudioDetailWorld=modelMatrix*instanceMatrix*vec4(transformed,1.0);',
        '#endif',
        'vPStudioWaterDetailWorld=pStudioDetailWorld.xyz;'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>',[
        'uniform float uPStudioWaterDetailTime;',
        'uniform float uPStudioWaterDetailType;',
        'uniform float uPStudioWaterDetailStrength;',
        'varying vec3 vPStudioWaterDetailWorld;'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <color_fragment>',[
        'float detailPhase=vPStudioWaterDetailWorld.x*.47+vPStudioWaterDetailWorld.z*.39+uPStudioWaterDetailTime*(1.1+uPStudioWaterDetailType*.35);',
        'float glint=pow(max(0.0,sin(detailPhase)*.5+.5),uPStudioWaterDetailType<.5?8.0:4.0);',
        'float detailPulse=.82+.18*(.5+.5*sin(detailPhase*1.37));',
        'diffuseColor.rgb+=vec3(.035,.105,.12)*glint*uPStudioWaterDetailStrength;',
        'diffuseColor.a*=mix(detailPulse,.72+.28*glint,uPStudioWaterDetailType>.5?1.0:.0);'
      ].join('\n'));
    };
    material.customProgramCacheKey=()=>'pstudio-water-detail-hq-v1-'+role+(oldKey?oldKey():'');
    sealTSLPortable(material);
    material.userData.pstudioWaterDetailHQ=u;
    material.userData.pstudioWaterDetailTSLSettings={
      role,type,strength:type===0?0.72:type===1?0.54:0.38
    };
    material.transparent=true;
    material.depthWrite=false;
    material.side=T()?.DoubleSide??material.side;
    material.roughness=Math.max(.12,Number(material.roughness)||.24);
    waterDetailMaterials.add(material);
    if(object){object.renderOrder=type===2?5:3;object.userData.pstudioTransparentDetail=true;}
    return material;
  }

  function configureWater(material, object, waterfall) {
    if (!material || material.userData.pstudioWaterHQ) return material;
    const Three = T();
    if (!Three || (!material.isMeshPhysicalMaterial && !material.isMeshStandardMaterial)) return material;
    object?.geometry?.computeBoundingBox?.();
    const b = object?.geometry?.boundingBox;
    const minX = b ? b.min.x : -50, minZ = b ? b.min.z : -50;
    const width = b ? Math.max(0.001, b.max.x-b.min.x) : 100;
    const depth = b ? Math.max(0.001, b.max.z-b.min.z) : 100;
    const u = {
      time:{value:0}, amplitude:{value:waterfall?0.018:0.105},
      bounds:{value:new Three.Vector4(minX,minZ,width,depth)},
      sceneDepth:{value:null},viewport:{value:new Three.Vector2(1,1)},near:{value:.1},far:{value:1600},sceneDepthValid:{value:0},
      shallow:{value:new Three.Color('#65d9bf')},
      deep:{value:new Three.Color('#08727d')},
      foam:{value:new Three.Color('#e3fff6')},
      mode:{value:waterfall?1:0},reflection:{value:new Three.Color('#b8d9e8')},absorption:{value:0.19},
      windDirection:{value:new Three.Vector2(1,0)},windSpeed:{value:0.35},rainIntensity:{value:0},wetness:{value:0}
    };
    markTSLPortable(material,'water');
    const old = material.onBeforeCompile, oldKey = material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile = function(shader, renderer) {
      if (old) old.call(this,shader,renderer);
      Object.assign(shader.uniforms,{
        uPStudioWaterTime:u.time,uPStudioWaterAmplitude:u.amplitude,uPStudioWaterBounds:u.bounds,
        uPStudioWaterShallow:u.shallow,uPStudioWaterDeep:u.deep,uPStudioWaterFoam:u.foam,uPStudioWaterMode:u.mode,
        uPStudioSceneDepth:u.sceneDepth,uPStudioWaterViewport:u.viewport,uPStudioCameraNear:u.near,uPStudioCameraFar:u.far,uPStudioSceneDepthValid:u.sceneDepthValid,
        uPStudioWaterReflectionTint:u.reflection,uPStudioWaterAbsorption:u.absorption,
        uPStudioWaterWindDirection:u.windDirection,uPStudioWaterWindSpeed:u.windSpeed,
        uPStudioWaterRainIntensity:u.rainIntensity,uPStudioWaterWetness:u.wetness
      });
      shader.vertexShader = addAfter(shader.vertexShader,'#include <common>',[
        'uniform float uPStudioWaterTime;','uniform float uPStudioWaterAmplitude;',
        'uniform vec2 uPStudioWaterWindDirection;','uniform float uPStudioWaterWindSpeed;',
        'varying vec3 vPStudioWaterWorld;','varying vec3 vPStudioWaterLocal;','varying vec2 vPStudioWaterUV;','varying vec4 vPStudioWaterClip;'
      ].join('\n'));
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>',[
        'float windPhase=dot(position.xz,normalize(uPStudioWaterWindDirection+vec2(.0001)))*uPStudioWaterWindSpeed*.075;',
        'float wp1=position.x*.071+position.z*.043+uPStudioWaterTime*.92+windPhase;',
        'float wp2=position.x*.137-position.z*.091-uPStudioWaterTime*.67+windPhase*.82;',
        'float wp3=position.x*.31+position.z*.22+uPStudioWaterTime*1.43+windPhase*1.24;',
        'float wp4=position.x*.49-position.z*.37+uPStudioWaterTime*2.07+windPhase*1.53;',
         'float wp5=position.x*.018+position.z*.026+uPStudioWaterTime*.23;',
        'float wx=uPStudioWaterAmplitude*(.071*.52*cos(wp1)+.137*.27*cos(wp2)+.31*.14*cos(wp3)+.49*.07*cos(wp4)+.018*.18*cos(wp5));',
        'float wz=uPStudioWaterAmplitude*(.043*.52*cos(wp1)-.091*.27*cos(wp2)+.22*.14*cos(wp3)-.37*.07*cos(wp4)+.026*.18*cos(wp5));',
        'objectNormal=normalize(vec3(-wx,1.0,-wz));'
      ].join('\n'));
      shader.vertexShader = addAfter(shader.vertexShader,'#include <begin_vertex>',[
        'float windPhase=dot(position.xz,normalize(uPStudioWaterWindDirection+vec2(.0001)))*uPStudioWaterWindSpeed*.075;',
        'float wp1=position.x*.071+position.z*.043+uPStudioWaterTime*.92+windPhase;',
        'float wp2=position.x*.137-position.z*.091-uPStudioWaterTime*.67+windPhase*.82;',
        'float wp3=position.x*.31+position.z*.22+uPStudioWaterTime*1.43+windPhase*1.24;',
        'float wp4=position.x*.49-position.z*.37+uPStudioWaterTime*2.07+windPhase*1.53;',
        'transformed.y+=uPStudioWaterAmplitude*(.52*sin(wp1)+.27*sin(wp2)+.14*sin(wp3)+.07*sin(wp4));'
      ].join('\n'));
      shader.vertexShader = addAfter(shader.vertexShader,'#include <worldpos_vertex>',[
        'vPStudioWaterWorld=(modelMatrix*vec4(transformed,1.0)).xyz;','vPStudioWaterLocal=position;','vPStudioWaterUV=uv;'
      ].join('\n'));
      shader.vertexShader = addAfter(shader.vertexShader,'#include <project_vertex>','vPStudioWaterClip=gl_Position;');
      shader.fragmentShader = addAfter(shader.fragmentShader,'#include <common>',[
        'uniform float uPStudioWaterTime;','uniform vec4 uPStudioWaterBounds;',
        'uniform float uPStudioWaterRainIntensity;','uniform float uPStudioWaterWetness;',
        'uniform vec3 uPStudioWaterShallow;','uniform vec3 uPStudioWaterDeep;','uniform vec3 uPStudioWaterFoam;',
        'uniform float uPStudioWaterMode;','uniform vec3 uPStudioWaterReflectionTint;','uniform float uPStudioWaterAbsorption;','uniform sampler2D uPStudioSceneDepth;','uniform vec2 uPStudioWaterViewport;','uniform float uPStudioCameraNear;','uniform float uPStudioCameraFar;','uniform float uPStudioSceneDepthValid;','varying vec3 vPStudioWaterWorld;','varying vec3 vPStudioWaterLocal;','varying vec2 vPStudioWaterUV;','varying vec4 vPStudioWaterClip;'
      ].join('\n'));
      shader.fragmentShader = addAfter(shader.fragmentShader,'#include <color_fragment>',[
        'vec2 wuv=(vPStudioWaterLocal.xz-uPStudioWaterBounds.xy)/max(uPStudioWaterBounds.zw,vec2(.001));',
        'vec2 wed=min(wuv,vec2(1.0)-wuv);float edge=clamp(min(wed.x,wed.y),0.0,.5);',
        'float depth=smoothstep(.012,.34,edge);',
        'float foamBand=(1.0-smoothstep(.018,.092,edge))*(.55+.45*sin(vPStudioWaterWorld.x*.46+vPStudioWaterWorld.z*.39+uPStudioWaterTime*1.6));',
        'if(uPStudioSceneDepthValid>.5){',
        'float sceneRaw=texture2D(uPStudioSceneDepth,gl_FragCoord.xy/max(uPStudioWaterViewport,vec2(1.0))).x;',
        'float waterRaw=gl_FragCoord.z;',
        'float sceneZ=sceneRaw*2.0-1.0;float waterZ=waterRaw*2.0-1.0;',
        'float sceneLinear=(2.0*uPStudioCameraNear*uPStudioCameraFar)/max(1e-5,uPStudioCameraFar+uPStudioCameraNear-sceneZ*(uPStudioCameraFar-uPStudioCameraNear));',
        'float waterLinear=(2.0*uPStudioCameraNear*uPStudioCameraFar)/max(1e-5,uPStudioCameraFar+uPStudioCameraNear-waterZ*(uPStudioCameraFar-uPStudioCameraNear));',
        'float waterThickness=max(0.0,sceneLinear-waterLinear);',
        'depth=1.0-exp(-waterThickness*uPStudioWaterAbsorption);',
        'float shorelineFoam=1.0-smoothstep(.035,.95,waterThickness);',
        'float foamNoise=.5+.5*sin(vPStudioWaterWorld.x*.61+vPStudioWaterWorld.z*.47+uPStudioWaterTime*1.8)*sin(vPStudioWaterWorld.z*.83-vPStudioWaterWorld.x*.39-uPStudioWaterTime*1.13);',
         'foamBand=max(foamBand*.22,shorelineFoam*(.52+.48*foamNoise));',
        '}',
        'float variation=.5+.5*sin(vPStudioWaterWorld.x*.043+sin(vPStudioWaterWorld.z*.037)*1.8);',
        'vec3 depthColor=mix(uPStudioWaterShallow,uPStudioWaterDeep,clamp(depth*.88+variation*.12,0.0,1.0));',
        'float ripple=sin(vPStudioWaterWorld.x*1.85+vPStudioWaterWorld.z*1.31+uPStudioWaterTime*2.0)*sin(vPStudioWaterWorld.z*1.63-vPStudioWaterWorld.x*.74-uPStudioWaterTime*1.43);',
        'vec2 rainGrid=vPStudioWaterWorld.xz*.45+uPStudioWaterTime*vec2(.013,.017);',
        'vec2 rainCell=floor(rainGrid);vec2 rainLocal=fract(rainGrid)-.5;',
        'float rainSeed=fract(sin(dot(rainCell,vec2(127.1,311.7)))*43758.5453);',
        'float rainRadius=fract(uPStudioWaterTime*1.25+rainSeed)*.42;',
        'float rainRing=(1.0-smoothstep(.018,.075,abs(length(rainLocal)-rainRadius)))*smoothstep(.02,.14,rainRadius)*(1.0-smoothstep(.34,.42,rainRadius));',
        'rainRing*=uPStudioWaterRainIntensity;',
        'ripple+=rainRing*.34;',
         'float crestFoam=smoothstep(.91,.995,.5+.5*sin(vPStudioWaterWorld.x*.31+vPStudioWaterWorld.z*.27+uPStudioWaterTime*1.22))*.11;',
         'foamBand=max(foamBand,crestFoam);',
        'if(uPStudioWaterMode<.5){diffuseColor.rgb=mix(diffuseColor.rgb,depthColor,.68);diffuseColor.rgb*=.96+.045*ripple;diffuseColor.rgb=mix(diffuseColor.rgb,uPStudioWaterFoam,clamp(foamBand*.62,0.0,.62));}',
        'else{float flow=.5+.5*sin(vPStudioWaterUV.y*110.0-uPStudioWaterTime*3.5+sin(vPStudioWaterUV.x*24.0)*2.2);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.58,.88,.91),smoothstep(.74,.98,flow)*.45);}'
      ].join('\n'));
      shader.fragmentShader = addAfter(shader.fragmentShader,'#include <normal_fragment_maps>',[
        'float microA=sin(vPStudioWaterWorld.x*1.72+vPStudioWaterWorld.z*1.31+uPStudioWaterTime*2.4);',
        'float microB=sin(vPStudioWaterWorld.z*1.94-vPStudioWaterWorld.x*.83-uPStudioWaterTime*1.8);',
        'float rainGridPhase=sin(vPStudioWaterWorld.x*2.6+vPStudioWaterWorld.z*1.9+uPStudioWaterTime*3.2)*uPStudioWaterRainIntensity;',
        'float crossRipple=sin((vPStudioWaterWorld.x+vPStudioWaterWorld.z)*3.1+uPStudioWaterTime*2.9);',
        'vec3 rippleN=normalize(vec3(.095*microA+.028*crossRipple+rainGridPhase*.055,1.0,.09*microB-.024*crossRipple+rainGridPhase*.045));',
        'normal=normalize(normal+(rippleN-vec3(0.0,1.0,0.0))*(.18+uPStudioWaterRainIntensity*.12));',
         'float viewFacing=clamp(dot(normalize(normal),normalize(vViewPosition)),0.0,1.0);',
         'float fresnel=pow(1.0-viewFacing,5.0);',
         'float crest=.5+.5*sin(vPStudioWaterWorld.x*.31+vPStudioWaterWorld.z*.27+uPStudioWaterTime*1.22);',
         'diffuseColor.rgb=mix(diffuseColor.rgb,uPStudioWaterReflectionTint,clamp(fresnel*(.28+uPStudioWaterWetness*.08),0.0,.36));',
        'diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.72,.85,.92),clamp(rainRing*.2,0.0,.2));',
         'diffuseColor.rgb+=uPStudioWaterReflectionTint*pow(max(crest,0.0),18.0)*.012;'
      ].join('\n'));
      shader.fragmentShader = addAfter(shader.fragmentShader,'#include <roughnessmap_fragment>',
        'roughnessFactor=clamp(roughnessFactor+.035*(.5+.5*sin(vPStudioWaterWorld.x*2.0+vPStudioWaterWorld.z*1.7+uPStudioWaterTime)),.035,.34);');
    };
    material.customProgramCacheKey = () => 'pstudio-water-hq-v3-'+(waterfall?'fall':'surface')+(oldKey?oldKey():'');
    sealTSLPortable(material);
    material.userData.pstudioWaterHQ = u;
    material.userData.pstudioWaterTSLSettings = {
      waterfall:!!waterfall,
      amplitude:waterfall?0.018:0.105,
      bounds:{minX,minZ,width,depth},
      shallow:'#65d9bf',deep:'#08727d',foam:'#e3fff6',
      reflectivity:0.92,reflectionResolutionScale:0.5,absorption:0.19
    };
    if(object?.userData)object.userData.pstudioWaterSurface=true;
    material.roughness = waterfall ? 0.12 : 0.075;
    material.metalness = 0.015;
    material.transparent = false; material.depthWrite = true;
    if ('clearcoat' in material) material.clearcoat = 0.9;
    water.add(material);
    return material;
  }

  function configureFoliage(material,object,settings={}) {
    if(!material)return material;
    const clamp=(value,min,max)=>Math.max(min,Math.min(max,Number.isFinite(Number(value))?Number(value):0));
    const existing=material.userData?.pstudioFoliageHQ;
    if(!existing&&Object.prototype.hasOwnProperty.call(settings,'windStrength')&&Number(settings.windStrength)<=0)return material;
    if(existing){
      if(Number.isFinite(Number(settings.windStrength))&&existing.strength?.value!==undefined)existing.strength.value=clamp(settings.windStrength,0,2.5);
      if(Number.isFinite(Number(settings.windSpeed))&&existing.speed?.value!==undefined)existing.speed.value=clamp(settings.windSpeed,0,4);
      return material;
    }
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial&&!material.isMeshToonMaterial)return material;
    object?.geometry?.computeBoundingBox?.();
    const b=object?.geometry?.boundingBox,height=Math.max(.1,b?b.max.y-b.min.y:10),base=b?b.min.y:0;
    const role=String(object?.userData?.pstudioWindPart||'foliage');
    const authored=Number(object?.userData?.pstudioWindWeight);
    const fallback=role === 'trunk' ? 0.12 : role === 'branch' ? 0.42 : role === 'leaf' ? 0.88 : 0.34;
    const strength=Number.isFinite(Number(settings.windStrength))?clamp(settings.windStrength,0,2.5):(Number.isFinite(authored)?Math.max(0,Math.min(1,authored)):fallback);
    const speed=Number.isFinite(Number(settings.windSpeed))?clamp(settings.windSpeed,0,4):1;
    const standardSurface=!!(material.isMeshStandardMaterial||material.isMeshPhysicalMaterial);
    const authoredTranslucency=Number(object?.userData?.pstudioFoliageTranslucency??material.userData?.pstudioFoliageTranslucency);
    const defaultTranslucency=role==='leaf'?.48:role==='branch'?.075:role==='trunk'?.015:.24;
    const translucency=standardSurface?(Number.isFinite(authoredTranslucency)?Math.max(0,Math.min(1,authoredTranslucency)):defaultTranslucency):0;
    const authoredThickness=Number(object?.userData?.pstudioFoliageThickness??material.userData?.pstudioFoliageThickness);
    const thickness=Number.isFinite(authoredThickness)?Math.max(.05,Math.min(1.5,authoredThickness)):(role==='leaf'?.52:role==='branch'?.22:.14);
    const authoredPower=Number(object?.userData?.pstudioFoliageScatteringPower??material.userData?.pstudioFoliageScatteringPower);
    const scatteringPower=Number.isFinite(authoredPower)?Math.max(1,Math.min(12,authoredPower)):3.2;
    const tint=object?.userData?.pstudioFoliageTranslucencyColor??material.userData?.pstudioFoliageTranslucencyColor??'#d9edaa';
    const u={
      time:{value:0},strength:{value:strength},speed:{value:speed},height:{value:height},base:{value:base},
      direction:{value:new (T().Vector2)(.83,.56).normalize()},
      translucency:{value:translucency},thickness:{value:thickness},scatteringPower:{value:scatteringPower},
      translucencyColor:{value:new (T().Color)(tint)}
    };
    markTSLPortable(material,'foliage');
    const old=material.onBeforeCompile,oldKey=material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile=function(shader,renderer){
      if(old)old.call(this,shader,renderer);
      Object.assign(shader.uniforms,{
        uPStudioWindTime:u.time,uPStudioWindStrength:u.strength,uPStudioWindSpeed:u.speed,
        uPStudioFoliageHeight:u.height,uPStudioFoliageBaseY:u.base,
        uPStudioWindDirection:u.direction
      });
      shader.vertexShader=addAfter(shader.vertexShader,'#include <common>',[
        'uniform float uPStudioWindTime;',
        'uniform float uPStudioWindStrength;',
        'uniform float uPStudioWindSpeed;',
        'uniform float uPStudioFoliageHeight;',
        'uniform float uPStudioFoliageBaseY;',
        'uniform vec2 uPStudioWindDirection;',
        ...(translucency>0?['varying vec3 vPStudioFoliageViewNormal;']:[ ])
      ].join('\n'));
      shader.vertexShader=addAfter(shader.vertexShader,'#include <defaultnormal_vertex>',
        translucency>0?'vPStudioFoliageViewNormal=normalize(transformedNormal);':'');
      shader.vertexShader=addAfter(shader.vertexShader,'#include <begin_vertex>',[
        'vec4 pstudioWindWorld=modelMatrix*vec4(transformed,1.0);',
        '#ifdef USE_INSTANCING',
        'pstudioWindWorld=modelMatrix*instanceMatrix*vec4(transformed,1.0);',
        '#endif',
        'float foliageHeight01=clamp((position.y-uPStudioFoliageBaseY)/max(.1,uPStudioFoliageHeight),0.0,1.0);',
        'float foliageBend=pow(foliageHeight01,1.42);',
        'float worldPhase=dot(pstudioWindWorld.xz,normalize(uPStudioWindDirection));',
        'float broadGust=sin(uPStudioWindTime*uPStudioWindSpeed*.78+worldPhase*.047);',
        'float secondaryGust=sin(uPStudioWindTime*uPStudioWindSpeed*1.31+worldPhase*.113+position.y*.39);',
        'float leafFlutter=sin(uPStudioWindTime*uPStudioWindSpeed*3.25+worldPhase*.31+position.y*1.7+position.x*1.1);',
        'float sway=(broadGust*.23+secondaryGust*.052+leafFlutter*.014)*foliageBend*uPStudioWindStrength;',
        'transformed.x+=sway*uPStudioWindDirection.x;',
        'transformed.z+=sway*uPStudioWindDirection.y;',
        'transformed.y+=leafFlutter*.006*foliageBend*uPStudioWindStrength;'
      ].join('\n'));
      if(translucency>0){
        Object.assign(shader.uniforms,{
          uPStudioFoliageTranslucency:u.translucency,
          uPStudioFoliageThickness:u.thickness,
          uPStudioFoliageScatteringPower:u.scatteringPower,
          uPStudioFoliageTranslucencyColor:u.translucencyColor
        });
        shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>',[
          'uniform float uPStudioFoliageTranslucency;',
          'uniform float uPStudioFoliageThickness;',
          'uniform float uPStudioFoliageScatteringPower;',
          'uniform vec3 uPStudioFoliageTranslucencyColor;',
          'varying vec3 vPStudioFoliageViewNormal;'
        ].join('\n'));
        shader.fragmentShader=addAfter(shader.fragmentShader,'#include <opaque_fragment>',[
          '#if NUM_DIR_LIGHTS > 0',
          'vec3 pStudioFoliageN=normalize(vPStudioFoliageViewNormal);',
          'vec3 pStudioFoliageV=normalize(vViewPosition);',
          'vec3 pStudioFoliageScatter=vec3(0.0);',
          'for(int pStudioLightIndex=0;pStudioLightIndex<NUM_DIR_LIGHTS;pStudioLightIndex++){',
          'vec3 pStudioFoliageL=normalize(directionalLights[pStudioLightIndex].direction);',
          'float pStudioNL=dot(pStudioFoliageN,pStudioFoliageL);',
          'float pStudioNV=dot(pStudioFoliageN,pStudioFoliageV);',
          'float pStudioOppositeSides=max(0.0,-pStudioNL)*max(0.0,pStudioNV)+max(0.0,pStudioNL)*max(0.0,-pStudioNV);',
          'float pStudioForwardLobe=pow(max(0.0,dot(-pStudioFoliageL,pStudioFoliageV)),uPStudioFoliageScatteringPower);',
          'float pStudioTransmission=pStudioOppositeSides*(.34+.66*pStudioForwardLobe);',
          'pStudioFoliageScatter+=directionalLights[pStudioLightIndex].color*diffuseColor.rgb*uPStudioFoliageTranslucencyColor*pStudioTransmission;',
          '}',
          'gl_FragColor.rgb+=pStudioFoliageScatter*uPStudioFoliageTranslucency*uPStudioFoliageThickness;',
          '#endif'
        ].join('\n'));
      }
    };
    material.customProgramCacheKey=()=>'pstudio-foliage-wind-hq-v4-'+role+'-translucency-'+(translucency>0?'on':'off')+(oldKey?oldKey():'');
    sealTSLPortable(material);
    material.userData.pstudioFoliageHQ={time:u.time,role,strength:u.strength,speed:u.speed,height,base,wind:'world-phased-multi-frequency',translucency,thickness,scatteringPower,translucencyColor:tint};
    material.side=T()?.DoubleSide??material.side;
    if(material.alphaMap)material.alphaTest=Math.max(material.alphaTest||0,.28);
    foliage.add(material);
    if(translucency>0)foliageTranslucencyMaterials.add(material);
    return material;
  }

  function configureUnderwater(material) {
    if(!material || material.userData.pstudioCausticsHQ)return material;
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial)return material;
    markTSLPortable(material,'caustics');
    const u={time:{value:0},strength:{value:.30}},old=material.onBeforeCompile,oldKey=material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile=function(shader,renderer){
      if(old)old.call(this,shader,renderer);
      shader.uniforms.uPStudioCausticTime=u.time;shader.uniforms.uPStudioCausticStrength=u.strength;
      shader.vertexShader=addAfter(shader.vertexShader,'#include <common>','varying vec3 vPStudioCausticWorld;');
      shader.vertexShader=addAfter(shader.vertexShader,'#include <worldpos_vertex>','vPStudioCausticWorld=(modelMatrix*vec4(transformed,1.0)).xyz;');
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>','varying vec3 vPStudioCausticWorld;uniform float uPStudioCausticTime;uniform float uPStudioCausticStrength;');
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <color_fragment>',[
        'vec2 cuv=vPStudioCausticWorld.xz*.29;',
        'float ca=sin(cuv.x+sin(cuv.y+uPStudioCausticTime*.34)*2.1);',
        'float cb=sin(cuv.y*1.31-sin(cuv.x*.83-uPStudioCausticTime*.28)*1.8);',
        'float lines=pow(max(0.0,1.0-abs(ca*cb)),11.0);',
        'diffuseColor.rgb+=vec3(.16,.43,.39)*lines*.30*uPStudioCausticStrength;'
      ].join('\n'));
    };
    material.customProgramCacheKey=()=>'pstudio-underwater-caustics-v1-'+(oldKey?oldKey():'');
    sealTSLPortable(material);
    material.userData.pstudioCausticsHQ=u;caustics.add(material);return material;
  }

  function configureParallax(material) {
    if(!material || material.userData.pstudioParallaxHQ || !material.normalMap || !material.map)return material;
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial)return material;
    markTSLPortable(material,'parallax');
    const previousCompile=material.onBeforeCompile,previousKey=material.customProgramCacheKey?.bind(material);
    const scale={value:Math.max(0,Math.min(.035,Number(material.userData.pstudioParallaxScale)||.012))};
    material.onBeforeCompile=function(shader,renderer){
      if(previousCompile)previousCompile.call(this,shader,renderer);
      shader.uniforms.uPStudioParallaxScale=scale;
      shader.vertexShader=addAfter(shader.vertexShader,'#include <common>','varying vec3 vPStudioParallaxViewPosition;');
      shader.vertexShader=addAfter(shader.vertexShader,'#include <project_vertex>','vPStudioParallaxViewPosition=-mvPosition.xyz;');
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>',[
        'uniform float uPStudioParallaxScale;',
        'varying vec3 vPStudioParallaxViewPosition;'
      ].join('\n'));
      const mapChunk=[
        '#ifdef USE_MAP',
        'vec2 pStudioParallaxUv=vMapUv;',
        '#ifdef USE_NORMALMAP',
        'vec3 pStudioN=normalize(vNormal);',
        'vec3 pStudioDp1=dFdx(vPStudioParallaxViewPosition);',
        'vec3 pStudioDp2=dFdy(vPStudioParallaxViewPosition);',
        'vec2 pStudioDu1=dFdx(vMapUv);',
        'vec2 pStudioDu2=dFdy(vMapUv);',
        'vec3 pStudioDp2perp=cross(pStudioDp2,pStudioN);',
        'vec3 pStudioDp1perp=cross(pStudioN,pStudioDp1);',
        'vec3 pStudioT=pStudioDp2perp*pStudioDu1.x+pStudioDp1perp*pStudioDu2.x;',
        'vec3 pStudioB=pStudioDp2perp*pStudioDu1.y+pStudioDp1perp*pStudioDu2.y;',
        'float pStudioInvMax=inversesqrt(max(dot(pStudioT,pStudioT),dot(pStudioB,pStudioB))+1e-8);',
        'mat3 pStudioTBN=mat3(pStudioT*pStudioInvMax,pStudioB*pStudioInvMax,pStudioN);',
        'vec3 pStudioViewTS=normalize(transpose(pStudioTBN)*normalize(-vPStudioParallaxViewPosition));',
        'vec2 pStudioOffset=(pStudioViewTS.xy/max(abs(pStudioViewTS.z),.18))*uPStudioParallaxScale;',
        'float pStudioLayer=0.0;',
        'const float pStudioLayers=8.0;',
        'vec2 pStudioStep=pStudioOffset/pStudioLayers;',
        'for(int pStudioI=0;pStudioI<8;pStudioI++){',
        'float pStudioHeight=texture2D(normalMap,vNormalMapUv+(pStudioParallaxUv-vMapUv)).a;',
        'if(pStudioLayer>=(1.0-pStudioHeight))break;',
        'pStudioParallaxUv-=pStudioStep;',
        'pStudioLayer+=1.0/pStudioLayers;',
        '}',
        '#endif',
        'vec4 sampledDiffuseColor=texture2D(map,pStudioParallaxUv);',
        '#ifdef DECODE_VIDEO_TEXTURE',
        'sampledDiffuseColor=sRGBTransferEOTF(sampledDiffuseColor);',
        '#endif',
        'diffuseColor*=sampledDiffuseColor;',
        '#endif'
      ].join('\n');
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',mapChunk);
    };
    material.customProgramCacheKey=()=>'pstudio-parallax-alpha-height-v2-'+(previousKey?previousKey():'');
    sealTSLPortable(material);
    material.userData.pstudioParallaxHQ={scale:scale.value,heightSource:'normalTexture alpha',steps:8};
    parallaxMaterials.add(material);
    return material;
  }

  function configureTriplanar(material,object) {
    if(!material || material.userData.pstudioTriplanarHQ || !material.map)return material;
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial)return material;
    const name=String(object?.name||'');
    const authoredScale=Number(material.userData?.pstudioTriplanarScale);
    const scaleValue=Number.isFinite(authoredScale)&&authoredScale>0?Math.max(.005,Math.min(.5,authoredScale)):(/meadow|grass|groundcover|terrace/i.test(name)?0.115:0.082);
    const authoredSharpness=Number(material.userData?.pstudioTriplanarSharpness);
    const authoredNormalWeight=Number(material.userData?.pstudioTriplanarNormalWeight);
    const u={scale:{value:scaleValue},sharpness:{value:Number.isFinite(authoredSharpness)?Math.max(1,Math.min(12,authoredSharpness)):4.0},normalWeight:{value:Number.isFinite(authoredNormalWeight)?Math.max(0,Math.min(1,authoredNormalWeight)):.72}};
    markTSLPortable(material,'triplanar');
    const old=material.onBeforeCompile,oldKey=material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile=function(shader,renderer){
      if(old)old.call(this,shader,renderer);
      shader.uniforms.uPStudioTriplanarScale=u.scale;
      shader.uniforms.uPStudioTriplanarSharpness=u.sharpness;
      shader.uniforms.uPStudioTriplanarNormalWeight=u.normalWeight;
      shader.vertexShader=addAfter(shader.vertexShader,'#include <common>',[
        'varying vec3 vPStudioTriWorldPosition;',
        'varying vec3 vPStudioTriWorldNormal;'
      ].join('\n'));
      shader.vertexShader=addAfter(shader.vertexShader,'#include <begin_vertex>',[
        'vec4 pStudioTriWorld=modelMatrix*vec4(transformed,1.0);',
        '#ifdef USE_INSTANCING',
        'pStudioTriWorld=modelMatrix*instanceMatrix*vec4(transformed,1.0);',
        'vPStudioTriWorldNormal=normalize(mat3(modelMatrix*instanceMatrix)*objectNormal);',
        '#else',
        'vPStudioTriWorldNormal=normalize(mat3(modelMatrix)*objectNormal);',
        '#endif',
        'vPStudioTriWorldPosition=pStudioTriWorld.xyz;'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>',[
        'uniform float uPStudioTriplanarScale;',
        'uniform float uPStudioTriplanarSharpness;',
        'uniform float uPStudioTriplanarNormalWeight;',
        'varying vec3 vPStudioTriWorldPosition;',
        'varying vec3 vPStudioTriWorldNormal;',
        'vec3 pStudioTriWeights(vec3 n){vec3 w=pow(abs(normalize(n)),vec3(uPStudioTriplanarSharpness));return w/max(w.x+w.y+w.z,1e-5);}'
      ].join('\n'));
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',[
        '#ifdef USE_MAP',
        'vec3 pStudioTriW=pStudioTriWeights(vPStudioTriWorldNormal);',
        'vec2 pStudioTriX=vPStudioTriWorldPosition.zy*uPStudioTriplanarScale;',
        'vec2 pStudioTriY=vPStudioTriWorldPosition.xz*uPStudioTriplanarScale;',
        'vec2 pStudioTriZ=vPStudioTriWorldPosition.xy*uPStudioTriplanarScale;',
        'vec4 pStudioTriColor=texture2D(map,pStudioTriX)*pStudioTriW.x+texture2D(map,pStudioTriY)*pStudioTriW.y+texture2D(map,pStudioTriZ)*pStudioTriW.z;',
        'diffuseColor*=pStudioTriColor;',
        '#endif'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <normal_fragment_maps>',[
        '#ifdef USE_NORMALMAP',
        'vec3 pStudioTriWn=pStudioTriWeights(vPStudioTriWorldNormal);',
        'vec3 pStudioN_X=texture2D(normalMap,vPStudioTriWorldPosition.zy*uPStudioTriplanarScale).xyz*2.0-1.0;',
        'vec3 pStudioN_Y=texture2D(normalMap,vPStudioTriWorldPosition.xz*uPStudioTriplanarScale).xyz*2.0-1.0;',
        'vec3 pStudioN_Z=texture2D(normalMap,vPStudioTriWorldPosition.xy*uPStudioTriplanarScale).xyz*2.0-1.0;',
        'pStudioN_X.xy*=normalScale;pStudioN_Y.xy*=normalScale;pStudioN_Z.xy*=normalScale;',
        'vec3 pStudioWorldN_X=normalize(vec3(sign(vPStudioTriWorldNormal.x)*pStudioN_X.z,pStudioN_X.y,pStudioN_X.x));',
        'vec3 pStudioWorldN_Y=normalize(vec3(pStudioN_Y.x,sign(vPStudioTriWorldNormal.y)*pStudioN_Y.z,pStudioN_Y.y));',
        'vec3 pStudioWorldN_Z=normalize(vec3(pStudioN_Z.x,pStudioN_Z.y,sign(vPStudioTriWorldNormal.z)*pStudioN_Z.z));',
        'vec3 pStudioTriNormal=normalize(pStudioWorldN_X*pStudioTriWn.x+pStudioWorldN_Y*pStudioTriWn.y+pStudioWorldN_Z*pStudioTriWn.z);',
        'normal=normalize(mix(normal,normalize(mat3(viewMatrix)*pStudioTriNormal),uPStudioTriplanarNormalWeight));',
        '#endif'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <roughnessmap_fragment>',[
        '#ifdef USE_ROUGHNESSMAP',
        'vec3 pStudioTriWr=pStudioTriWeights(vPStudioTriWorldNormal);',
        'float pStudioR=texture2D(roughnessMap,vPStudioTriWorldPosition.zy*uPStudioTriplanarScale).g*pStudioTriWr.x+texture2D(roughnessMap,vPStudioTriWorldPosition.xz*uPStudioTriplanarScale).g*pStudioTriWr.y+texture2D(roughnessMap,vPStudioTriWorldPosition.xy*uPStudioTriplanarScale).g*pStudioTriWr.z;',
        'roughnessFactor=pStudioR;',
        '#endif'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <metalnessmap_fragment>',[
        '#ifdef USE_METALNESSMAP',
        'vec3 pStudioTriWm=pStudioTriWeights(vPStudioTriWorldNormal);',
        'float pStudioM=texture2D(metalnessMap,vPStudioTriWorldPosition.zy*uPStudioTriplanarScale).b*pStudioTriWm.x+texture2D(metalnessMap,vPStudioTriWorldPosition.xz*uPStudioTriplanarScale).b*pStudioTriWm.y+texture2D(metalnessMap,vPStudioTriWorldPosition.xy*uPStudioTriplanarScale).b*pStudioTriWm.z;',
        'metalnessFactor=pStudioM;',
        '#endif'
      ].join('\n'));
    };
    material.customProgramCacheKey=()=>'pstudio-world-triplanar-pbr-v1-'+(oldKey?oldKey():'');
    sealTSLPortable(material);
    material.userData.pstudioTriplanarHQ={scale:scaleValue,sharpness:4.0,normalWeight:.72,projection:'world-space'};
    triplanarMaterials.add(material);
    return material;
  }


  function configureTerrain(material,object,options={}) {
    if(!material||material.userData?.pstudioTerrainHQ)return material;
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial)return material;
    object?.geometry?.computeBoundingBox?.();
    const bounds=object?.geometry?.boundingBox;
    const localMin=Number.isFinite(bounds?.min?.y)?bounds.min.y:0;
    const localMax=Number.isFinite(bounds?.max?.y)?bounds.max.y:1;
    let worldBase=(Number(object?.position?.y)||0)+localMin;
    let heightRange=Math.max(.001,localMax-localMin);
    const Three=T();
    if(object&&Three?.Box3){
      try{
        object.updateWorldMatrix?.(true,false);
        const worldBounds=new Three.Box3().setFromObject(object,true);
        if(!worldBounds.isEmpty()){
          worldBase=worldBounds.min.y;
          heightRange=Math.max(.001,worldBounds.max.y-worldBounds.min.y);
        }
      }catch(_){}
    }
    const read=(name,fallback,min,max)=>{
      const value=Number(options[name]??material.userData?.['pstudioTerrain'+name[0].toUpperCase()+name.slice(1)]);
      return Number.isFinite(value)?Math.max(min,Math.min(max,value)):fallback;
    };
    const u={
      heightMin:{value:worldBase},heightRange:{value:heightRange},
      detailScale:{value:read('detailScale',.16,.005,2)},
      snowLine:{value:read('snowLine',1.08,0,1.5)},
      wetness:{value:read('wetness',.035,0,.8)},
      rockThreshold:{value:read('rockThreshold',.38,.08,.92)}
    };
    markTSLPortable(material,'terrain');
    const old=material.onBeforeCompile,oldKey=material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile=function(shader,renderer){
      if(old)old.call(this,shader,renderer);
      Object.assign(shader.uniforms,{
        uPStudioTerrainHeightMin:u.heightMin,uPStudioTerrainHeightRange:u.heightRange,
        uPStudioTerrainDetailScale:u.detailScale,uPStudioTerrainSnowLine:u.snowLine,
        uPStudioTerrainWetness:u.wetness,uPStudioTerrainRockThreshold:u.rockThreshold
      });
      shader.vertexShader=addAfter(shader.vertexShader,'#include <common>',[
        'varying vec3 vPStudioTerrainWorldPosition;','varying vec3 vPStudioTerrainWorldNormal;'
      ].join('\n'));
      shader.vertexShader=addAfter(shader.vertexShader,'#include <begin_vertex>',[
        'vec4 pStudioTerrainWorld=modelMatrix*vec4(transformed,1.0);',
        '#ifdef USE_INSTANCING',
        'pStudioTerrainWorld=modelMatrix*instanceMatrix*vec4(transformed,1.0);',
        '#endif','vPStudioTerrainWorldPosition=pStudioTerrainWorld.xyz;'
      ].join('\n'));
      shader.vertexShader=addAfter(shader.vertexShader,'#include <defaultnormal_vertex>',
        'vPStudioTerrainWorldNormal=normalize(transpose(mat3(viewMatrix))*transformedNormal);');
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>',[
        'uniform float uPStudioTerrainHeightMin;','uniform float uPStudioTerrainHeightRange;',
        'uniform float uPStudioTerrainDetailScale;','uniform float uPStudioTerrainSnowLine;',
        'uniform float uPStudioTerrainWetness;','uniform float uPStudioTerrainRockThreshold;',
        'varying vec3 vPStudioTerrainWorldPosition;','varying vec3 vPStudioTerrainWorldNormal;',
        'float pStudioTerrainHash(vec3 p){p=fract(p*.3183099+vec3(.1,.13,.17));p*=17.0;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}',
        'float pStudioTerrainNoise(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);float a=pStudioTerrainHash(i);float b=pStudioTerrainHash(i+vec3(1,0,0));float c=pStudioTerrainHash(i+vec3(0,1,0));float d=pStudioTerrainHash(i+vec3(1,1,0));float e=pStudioTerrainHash(i+vec3(0,0,1));float f1=pStudioTerrainHash(i+vec3(1,0,1));float g=pStudioTerrainHash(i+vec3(0,1,1));float h=pStudioTerrainHash(i+vec3(1,1,1));return mix(mix(mix(a,b,f.x),mix(c,d,f.x),f.y),mix(mix(e,f1,f.x),mix(g,h,f.x),f.y),f.z);}',
        'float pStudioTerrainFbm(vec3 p){float n=0.0,a=.55;for(int i=0;i<3;i++){n+=pStudioTerrainNoise(p)*a;p=p*2.03+vec3(7.1,3.7,5.3);a*=.5;}return n/.9625;}'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <color_fragment>',[
        'float pStudioElevation=clamp((vPStudioTerrainWorldPosition.y-uPStudioTerrainHeightMin)/uPStudioTerrainHeightRange,0.0,1.0);',
        'float pStudioSlope=1.0-clamp(abs(normalize(vPStudioTerrainWorldNormal).y),0.0,1.0);',
        'float pStudioNoiseValue=pStudioTerrainFbm(vPStudioTerrainWorldPosition*uPStudioTerrainDetailScale);',
        'float pStudioRock=smoothstep(uPStudioTerrainRockThreshold,uPStudioTerrainRockThreshold+.28,pStudioSlope+(pStudioNoiseValue-.5)*.16);',
        'float pStudioGrass=(1.0-pStudioRock)*(1.0-smoothstep(.46,.9,pStudioElevation))*(.72+.28*pStudioNoiseValue);',
        'float pStudioSoil=(1.0-pStudioRock)*(1.0-smoothstep(.12,.78,pStudioElevation))*(.16+.28*pStudioNoiseValue);',
        'float pStudioSnow=smoothstep(uPStudioTerrainSnowLine,uPStudioTerrainSnowLine+.12,pStudioElevation)*(1.0-smoothstep(.12,.62,pStudioSlope));',
        'vec3 pStudioTerrainBase=diffuseColor.rgb;',
        'vec3 pStudioTerrainLayer=mix(pStudioTerrainBase,pStudioTerrainBase*vec3(.78,1.055,.76),pStudioGrass*.42);',
        'pStudioTerrainLayer=mix(pStudioTerrainLayer,pStudioTerrainBase*vec3(1.08,.88,.70),pStudioSoil*.34);',
        'pStudioTerrainLayer=mix(pStudioTerrainLayer,pStudioTerrainBase*vec3(.72,.76,.81),pStudioRock*.48);',
        'pStudioTerrainLayer=mix(pStudioTerrainLayer,mix(vec3(.78,.84,.91),vec3(.98,.99,1.0),pStudioNoiseValue),pStudioSnow);',
        'pStudioTerrainLayer*=1.0-uPStudioTerrainWetness*(.06+.08*pStudioNoiseValue);',
        'diffuseColor.rgb=mix(pStudioTerrainBase,pStudioTerrainLayer,.82);'
      ].join('\n'));
      shader.fragmentShader=addAfter(shader.fragmentShader,'#include <roughnessmap_fragment>',
        'roughnessFactor=clamp(roughnessFactor+pStudioRock*.12-uPStudioTerrainWetness*(.05+.12*pStudioNoiseValue),.12,1.0);');
    };
    material.customProgramCacheKey=()=>'pstudio-terrain-layered-pbr-v1-'+(oldKey?oldKey():'');
    sealTSLPortable(material);
    material.userData.pstudioTerrainHQ=u;
    if(T()?.DoubleSide!==undefined)material.side=T().DoubleSide;
    terrainMaterials.add(material);
    return material;
  }



  function releaseOutline(object) {
    const record=object?.userData?.pstudioOutlineShell;
    if(!record)return;
    if(record.mesh?.parent)record.mesh.parent.remove(record.mesh);
    const cached=outlineMaterialCache.get(record.key);
    if(cached){
      cached.refs=Math.max(0,cached.refs-1);
      if(cached.refs===0){if(Array.isArray(cached.material))cached.material.forEach(item=>item?.dispose?.());else cached.material.dispose?.();outlineMaterialCache.delete(record.key);}
    }
    delete object.userData.pstudioOutlineShell;
  }

  function configureOutline(object,settings={}) {
    const Three=T();
    if(!Three||!object?.isMesh||!object.geometry)return;
    const enabled=settings.enabled!==false;
    const width=Math.max(0.005,Math.min(0.45,Number(settings.width)||0));
    if(!enabled||width<=0){releaseOutline(object);return;}
    const color=String(settings.color||'#182235');
    const sourceMaterials=Array.isArray(object.material)?object.material:[settings.sourceMaterial||object.material];
    const materialStates=sourceMaterials.map(sourceMaterial=>{
      const useAlphaTextures=!!(sourceMaterial&&(sourceMaterial.alphaTest>0||sourceMaterial.transparent||sourceMaterial.alphaHash));
      return {sourceMaterial,useAlphaTextures,map:useAlphaTextures?(sourceMaterial?.map||null):null,alphaMap:useAlphaTextures?(sourceMaterial?.alphaMap||null):null};
    });
    const cacheKey=JSON.stringify([color,width.toFixed(4),materialStates.map(state=>({map:state.map?.uuid||'',alphaMap:state.alphaMap?.uuid||'',alphaTest:state.sourceMaterial?.alphaTest||0,opacity:state.sourceMaterial?.opacity??1,transparent:!!state.sourceMaterial?.transparent,alphaHash:!!state.sourceMaterial?.alphaHash,alphaToCoverage:!!state.sourceMaterial?.alphaToCoverage,vertexColors:!!state.sourceMaterial?.vertexColors}))]);
    const currentOutline=object.userData?.pstudioOutlineShell;
    if(currentOutline?.key===cacheKey){
      currentOutline.mesh.geometry=object.geometry;
      if(object.isInstancedMesh){currentOutline.mesh.count=object.count;currentOutline.mesh.instanceMatrix=object.instanceMatrix;if(object.instanceColor)currentOutline.mesh.instanceColor=object.instanceColor;}
      if(object.isSkinnedMesh&&object.skeleton)currentOutline.mesh.bind(object.skeleton,object.bindMatrix);
      return;
    }
    releaseOutline(object);
    let cached=outlineMaterialCache.get(cacheKey);
    if(!cached){
      const materials=materialStates.map(({sourceMaterial,useAlphaTextures,map,alphaMap})=>{
        const material=new Three.MeshBasicMaterial({
          color,map,alphaMap,alphaTest:sourceMaterial?.alphaTest||0,
          transparent:!!(useAlphaTextures&&sourceMaterial?.transparent),opacity:sourceMaterial?.opacity??1,
          alphaToCoverage:!!sourceMaterial?.alphaToCoverage,alphaHash:!!sourceMaterial?.alphaHash,
          vertexColors:!!sourceMaterial?.vertexColors,
          side:Three.BackSide,depthWrite:false,depthTest:true,
          toneMapped:false,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1
        });
        material.onBeforeCompile=function(shader){
          shader.uniforms.uPStudioOutlineExpansion={value:width};
          shader.vertexShader=addAfter(shader.vertexShader,'#include <common>',[
            'uniform float uPStudioOutlineExpansion;',
            '#if !defined(USE_ENVMAP) && !defined(USE_SKINNING)',
            'attribute vec3 normal;',
            '#endif'
          ].join('\n'));
          shader.vertexShader=addAfter(shader.vertexShader,'#include <skinning_vertex>',[
            '#if !defined(USE_ENVMAP) && !defined(USE_SKINNING)',
            'vec3 objectNormal = normal;',
            '#endif',
            'transformed+=normalize(objectNormal)*uPStudioOutlineExpansion;'
          ].join('\n'));
          if(useAlphaTextures)shader.fragmentShader=addAfter(shader.fragmentShader,'#include <color_fragment>','diffuseColor.rgb=vec3(1.0);');
        };
        material.customProgramCacheKey=()=>'pstudio-backface-outline-shell-v1';
        material.userData={
          ...material.userData,
          pstudioTSLOutline:{
            version:1,
            expansion:width,
            useMapAlpha:!!map,
            useAlphaMapAlpha:!!alphaMap,
            useVertexAlpha:!!sourceMaterial?.vertexColors
          }
        };
        // Approval is bound to these exact callbacks; unrelated custom shader hooks
        // cannot bypass the WebGPU material preflight by copying only userData.
        material.pstudioTSLOutlineCompileHook=material.onBeforeCompile;
        material.pstudioTSLOutlineCacheKey=material.customProgramCacheKey;
        return material;
      });
      const material=Array.isArray(object.material)?materials:materials[0];
      cached={material,refs:0};
      outlineMaterialCache.set(cacheKey,cached);
    }
    cached.refs++;
    const shell=object.isInstancedMesh
      ?new Three.InstancedMesh(object.geometry,cached.material,object.count)
      :object.isSkinnedMesh&&object.skeleton
        ?new Three.SkinnedMesh(object.geometry,cached.material)
        :new Three.Mesh(object.geometry,cached.material);
    if(shell.isInstancedMesh){shell.instanceMatrix=object.instanceMatrix;if(object.instanceColor)shell.instanceColor=object.instanceColor;shell.count=object.count;}
    if(shell.isSkinnedMesh&&object.skeleton){
      shell.bind(object.skeleton,object.bindMatrix);
      shell.bindMode=object.bindMode;
    }
    shell.position.set(0,0,0);shell.quaternion.set(0,0,0,1);shell.scale.set(1,1,1);
    shell.frustumCulled=object.frustumCulled;
    shell.castShadow=false;shell.receiveShadow=false;
    shell.raycast=()=>{};
    shell.renderOrder=(Number(object.renderOrder)||0)-0.1;
    shell.userData.pstudioOutlineShell=true;
    object.add(shell);
    object.userData.pstudioOutlineShell={key:cacheKey,mesh:shell};
  }

  function configureToon(material,settings={},object=null) {
    const Three=T();
    if(!Three||!material)return material;
    if(material.isNodeMaterial===true&&typeof material.pstudioTSLToonUpdate==='function'){
      const defaults={
        shadowColor:'#46516f',midColor:'#9eafd0',highlightColor:'#ffffff',
        shadowThreshold:.32,highlightThreshold:.68,rimColor:'#b8dcff',
        rimIntensity:.42,rimPower:2.6,outlineColor:'#182235',outlineWidth:.12,
        sssColor:'#f0a5a0',sssIntensity:.12,enabled:true
      };
      const value=Object.assign({},defaults,settings||{});
      material.pstudioTSLToonUpdate(value);
      material.userData.pstudioTSLToon=material.userData.pstudioTSLToon||{version:1,settings:{}};
      material.userData.pstudioTSLToon.settings={...value};
      if(object)configureOutline(object,{enabled:value.enabled!==false,color:value.outlineColor,width:value.outlineWidth,sourceMaterial:material});
      return material;
    }
    if(!material.isMeshStandardMaterial&&!material.isMeshPhysicalMaterial)return material;
    const clamp=(value,min,max)=>Math.max(min,Math.min(max,Number.isFinite(Number(value))?Number(value):0));
    const defaults={
      shadowColor:'#46516f',midColor:'#9eafd0',highlightColor:'#ffffff',
      shadowThreshold:.32,highlightThreshold:.68,
      rimColor:'#b8dcff',rimIntensity:.42,rimPower:2.6,
      outlineColor:'#182235',outlineWidth:.12,
      sssColor:'#f0a5a0',sssIntensity:.12,
      enabled:true,windStrength:0,windSpeed:1
    };
    const value=Object.assign({},defaults,settings||{});
    let record=material.userData?.pstudioToonHQ;
    if(!record){
      if(!material.userData)material.userData={};
      const u={
        enabled:{value:0},
        shadowColor:{value:new Three.Color(defaults.shadowColor)},
        midColor:{value:new Three.Color(defaults.midColor)},
        highlightColor:{value:new Three.Color(defaults.highlightColor)},
        shadowThreshold:{value:defaults.shadowThreshold},
        highlightThreshold:{value:defaults.highlightThreshold},
        rimColor:{value:new Three.Color(defaults.rimColor)},
        rimIntensity:{value:defaults.rimIntensity},
        rimPower:{value:defaults.rimPower},
        outlineColor:{value:new Three.Color(defaults.outlineColor)},
        outlineWidth:{value:defaults.outlineWidth},
        sssColor:{value:new Three.Color(defaults.sssColor)},
        sssIntensity:{value:defaults.sssIntensity}
      };
      const previousCompile=material.onBeforeCompile,previousKey=material.customProgramCacheKey?.bind(material);
      const hadOwnCompile=Object.prototype.hasOwnProperty.call(material,'onBeforeCompile');
      const hadOwnCacheKey=Object.prototype.hasOwnProperty.call(material,'customProgramCacheKey');
      const previousUserData=material.userData||{};
      const previousHooksApproved=(!hadOwnCompile&&!hadOwnCacheKey)
        ||(material.pstudioTSLPortApprovedCompileHook===previousCompile
          &&material.pstudioTSLPortApprovedCacheKey===material.customProgramCacheKey)
        ||(previousUserData.pstudioCSMOnlyHook===true
          &&previousUserData.pstudioProbeShaderSetup!==true
          &&previousUserData.pstudioCSMHook===previousCompile
          &&!hadOwnCacheKey)
        ||(previousUserData.pstudioTSLOutline?.version===1
          &&material.pstudioTSLOutlineCompileHook===previousCompile
          &&material.pstudioTSLOutlineCacheKey===material.customProgramCacheKey);
      material.onBeforeCompile=function(shader,renderer){
        if(previousCompile)previousCompile.call(this,shader,renderer);
        Object.assign(shader.uniforms,{
          uPStudioToonEnabled:u.enabled,
          uPStudioToonShadowColor:u.shadowColor,uPStudioToonMidColor:u.midColor,
          uPStudioToonHighlightColor:u.highlightColor,
          uPStudioToonShadowThreshold:u.shadowThreshold,uPStudioToonHighlightThreshold:u.highlightThreshold,
          uPStudioToonRimColor:u.rimColor,uPStudioToonRimIntensity:u.rimIntensity,uPStudioToonRimPower:u.rimPower,
          uPStudioToonOutlineColor:u.outlineColor,uPStudioToonOutlineWidth:u.outlineWidth,
          uPStudioToonSSSColor:u.sssColor,uPStudioToonSSSIntensity:u.sssIntensity
        });
        shader.fragmentShader=addAfter(shader.fragmentShader,'#include <common>',[
          'uniform float uPStudioToonEnabled;',
          'uniform vec3 uPStudioToonShadowColor;',
          'uniform vec3 uPStudioToonMidColor;',
          'uniform vec3 uPStudioToonHighlightColor;',
          'uniform float uPStudioToonShadowThreshold;',
          'uniform float uPStudioToonHighlightThreshold;',
          'uniform vec3 uPStudioToonRimColor;',
          'uniform float uPStudioToonRimIntensity;',
          'uniform float uPStudioToonRimPower;',
          'uniform vec3 uPStudioToonOutlineColor;',
          'uniform float uPStudioToonOutlineWidth;',
          'uniform vec3 uPStudioToonSSSColor;',
          'uniform float uPStudioToonSSSIntensity;'
        ].join('\n'));
        shader.fragmentShader=addAfter(shader.fragmentShader,'#include <lights_fragment_end>',[
          'float pStudioToonRim=0.0;',
          'if(uPStudioToonEnabled>0.5){',
          'float pStudioToonDirect=max(0.0,dot(reflectedLight.directDiffuse,vec3(0.2126,0.7152,0.0722)));',
          'float pStudioToonIndirect=max(0.0,dot(reflectedLight.indirectDiffuse,vec3(0.2126,0.7152,0.0722)));',
          'float pStudioToonBase=max(0.025,dot(max(diffuseColor.rgb,vec3(0.0)),vec3(0.2126,0.7152,0.0722)));',
          'float pStudioToonLight=clamp((pStudioToonDirect+pStudioToonIndirect)/pStudioToonBase,0.0,1.0);',
          'vec3 pStudioToonRamp=mix(uPStudioToonShadowColor,uPStudioToonMidColor,smoothstep(uPStudioToonShadowThreshold-0.015,uPStudioToonShadowThreshold+0.015,pStudioToonLight));',
          'pStudioToonRamp=mix(pStudioToonRamp,uPStudioToonHighlightColor,smoothstep(uPStudioToonHighlightThreshold-0.015,uPStudioToonHighlightThreshold+0.015,pStudioToonLight));',
          'reflectedLight.directDiffuse*=pStudioToonRamp;',
          'reflectedLight.indirectDiffuse*=pStudioToonRamp;',
          'float pStudioToonNdotV=clamp(dot(normalize(normal),normalize(-vViewPosition)),0.0,1.0);',
          'pStudioToonRim=pow(1.0-pStudioToonNdotV,max(0.5,uPStudioToonRimPower))*uPStudioToonRimIntensity;',
          'float pStudioToonSubsurface=pow(1.0-pStudioToonLight,2.0)*uPStudioToonSSSIntensity;',
          'reflectedLight.indirectDiffuse+=uPStudioToonSSSColor*pStudioToonSubsurface;',
          '}',
        ].join('\n'));
        shader.fragmentShader=addAfter(shader.fragmentShader,'#include <opaque_fragment>',[
          'if(uPStudioToonEnabled>0.5){',
          'gl_FragColor.rgb+=uPStudioToonRimColor*pStudioToonRim*0.82;',
          '}'
        ].join('\n'));
      };
      material.customProgramCacheKey=()=>'pstudio-npr-toon-v1'+(previousKey?previousKey():'');
      record=material.userData.pstudioToonHQ={uniforms:u,enabled:false,outlineMode:'expanded-backface-shell',version:1,tslPreflightApproved:previousHooksApproved};
      toonMaterials.add(material);
      material.needsUpdate=true;
    }
    const u=record.uniforms;
    u.enabled.value=value.enabled===false?0:1;
    u.shadowColor.value.set(value.shadowColor);
    u.midColor.value.set(value.midColor);
    u.highlightColor.value.set(value.highlightColor);
    u.shadowThreshold.value=clamp(value.shadowThreshold,0.02,0.95);
    u.highlightThreshold.value=Math.max(u.shadowThreshold.value+0.02,clamp(value.highlightThreshold,0.05,0.99));
    u.rimColor.value.set(value.rimColor);
    u.rimIntensity.value=clamp(value.rimIntensity,0,4);
    u.rimPower.value=clamp(value.rimPower,0.5,8);
    u.outlineColor.value.set(value.outlineColor);
    u.outlineWidth.value=clamp(value.outlineWidth,0.005,0.45);
    u.sssColor.value.set(value.sssColor);
    u.sssIntensity.value=clamp(value.sssIntensity,0,1.5);
    record.enabled=u.enabled.value>0.5;
    const normalizedToonSettings={
      enabled:record.enabled,
      shadowColor:String(value.shadowColor||defaults.shadowColor),
      midColor:String(value.midColor||defaults.midColor),
      highlightColor:String(value.highlightColor||defaults.highlightColor),
      shadowThreshold:u.shadowThreshold.value,
      highlightThreshold:u.highlightThreshold.value,
      rimColor:String(value.rimColor||defaults.rimColor),
      rimIntensity:u.rimIntensity.value,
      rimPower:u.rimPower.value,
      outlineColor:String(value.outlineColor||defaults.outlineColor),
      outlineWidth:u.outlineWidth.value,
      sssColor:String(value.sssColor||defaults.sssColor),
      sssIntensity:u.sssIntensity.value
    };
    material.userData.pstudioTSLToon={version:1,settings:normalizedToonSettings};
    material.pstudioTSLToonPreflightApproved=record.tslPreflightApproved===true
      &&material.userData.pstudioTSLPortHasForeignHook!==true;
    material.pstudioTSLToonCompileHook=material.onBeforeCompile;
    material.pstudioTSLToonCacheKey=material.customProgramCacheKey;
    if(object)configureOutline(object,{enabled:record.enabled,color:value.outlineColor,width:value.outlineWidth,sourceMaterial:material});
    if(object&&settings&&Object.prototype.hasOwnProperty.call(settings,'windStrength'))configureFoliage(material,object,{windStrength:value.windStrength,windSpeed:value.windSpeed});
    return material;
  }


  function configureObject(object) {
    if(!object?.isMesh||!object.material)return;
    const name=String(object.name||'');
    const mats=Array.isArray(object.material)?object.material:[object.material],out=[];
    for(const m of mats){
      if(!m){out.push(m);continue;}
      const tag=name+' '+String(m.name||'');
      if(object.userData?.pstudioWaterDetail){const c=m.userData.pstudioWaterDetailHQ?m:m.clone();configureWaterDetail(c,object);out.push(c);}
      else if(WATER.test(tag)){const c=m.clone();configureWater(c,object,/waterfall|cascade|spray|foam/i.test(name));out.push(c);}
      else if(UNDER.test(name)){configureUnderwater(m);out.push(m);}
      else if(object.userData?.pstudioWindPart==='leaf'||object.userData?.pstudioWindPart==='branch'||object.userData?.pstudioWindPart==='trunk'){configureFoliage(m,object);out.push(m);}
      else if(m.userData?.pstudioSurfaceMode==='triplanar-pbr'||m.userData?.pstudioRole==='grass'||m.userData?.pstudioRole==='rock'||/limestone|cliff|escarpment|terrain|groundcover|meadow|terraced_emerald|rockface|stonewall/i.test(tag)){const c=m.clone();configureTriplanar(c,object);if(m.userData?.pstudioRole==='terrain'||/terrain|groundcover|meadow|terraced_emerald/i.test(tag))configureTerrain(c,object);out.push(c);}
      else if(/leaf|foliage|canopy|wildflower|bush|shrub|needle/i.test(tag)){const c=m.clone();configureFoliage(c,object);out.push(c);}
      else if(/wood|timber|bark|plank|carpentry|joinery|dock|pier|ship|junk|pagoda|bridge|rock|limestone|cliff|stone|roof|tile/i.test(tag)){
        const c=m.clone();
        if(/wood|timber|bark|plank|carpentry|joinery|dock|pier|ship|junk|pagoda|bridge/i.test(tag)){if('roughness'in c)c.roughness=Math.max(.56,Number(c.roughness)||.68);if('metalness'in c)c.metalness=Math.min(.08,Number(c.metalness)||0);if(c.normalScale)c.normalScale.set(.78,.78);}
        configureParallax(c);out.push(c);
      } else out.push(m);
    }
    object.material=Array.isArray(object.material)?out:out[0];
  }

  function update(time) {
    const t=Number(time)||0;
    const setTime=(collection,recordKey)=>{
      for(const material of collection){
        const record=material?.userData?.[recordKey],uniform=record?.time;
        if(!uniform||!Object.prototype.hasOwnProperty.call(uniform,'value')){collection.delete(material);continue;}
        uniform.value=t;
      }
    };
    setTime(water,'pstudioWaterHQ');
    setTime(waterDetailMaterials,'pstudioWaterDetailHQ');
    setTime(foliage,'pstudioFoliageHQ');
    setTime(caustics,'pstudioCausticsHQ');
    for(const pass of cloudPasses){const uniform=pass?.uniforms?.uTime;if(uniform&&Object.prototype.hasOwnProperty.call(uniform,'value'))uniform.value=t;}
    for(const pass of fogPasses){const uniform=pass?.uniforms?.uTime;if(uniform&&Object.prototype.hasOwnProperty.call(uniform,'value'))uniform.value=t;}
  }

  function createVolumetricCloudPass(FX,Three) {
    if(!FX?.ShaderPass||!Three?.DepthTexture)return null;
    const shader={
      uniforms:{
        tDiffuse:{value:null},tDepth:{value:null},uInverseProjection:{value:new Three.Matrix4()},
        uCameraWorld:{value:new Three.Matrix4()},uFogColor:{value:new Three.Color('#bfe2eb')},
        uSunDirection:{value:new Three.Vector3(-.42,.78,-.46).normalize()},
        uSunColor:{value:new Three.Color('#fff0d4')},uTime:{value:0},
        uCloudBase:{value:54},uCloudTop:{value:108},uCloudDensity:{value:.78},
        uCloudScale:{value:.0095},uCloudCoverage:{value:.48},uCloudDetail:{value:.58},
        uCloudWind:{value:new Three.Vector2(-.8,.32)},uCloudSteps:{value:24},
        uCloudLightSteps:{value:1},uAtmosphereStrength:{value:.96}
      },
      vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:[
        'uniform sampler2D tDiffuse;uniform sampler2D tDepth;',
        'uniform mat4 uInverseProjection;uniform mat4 uCameraWorld;',
        'uniform vec3 uFogColor;uniform vec3 uSunDirection;uniform vec3 uSunColor;',
        'uniform float uTime;uniform float uCloudBase;uniform float uCloudTop;uniform float uCloudDensity;',
        'uniform float uCloudScale;uniform float uCloudCoverage;uniform float uCloudDetail;',
        'uniform vec2 uCloudWind;uniform float uCloudSteps;uniform float uCloudLightSteps;uniform float uAtmosphereStrength;',
        'varying vec2 vUv;',
        'float pHash(vec3 p){p=fract(p*.3183099+vec3(.1,.17,.13));p*=17.0;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}',
        'float pNoise(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);',
        'float n000=pHash(i);float n100=pHash(i+vec3(1,0,0));float n010=pHash(i+vec3(0,1,0));float n110=pHash(i+vec3(1,1,0));',
        'float n001=pHash(i+vec3(0,0,1));float n101=pHash(i+vec3(1,0,1));float n011=pHash(i+vec3(0,1,1));float n111=pHash(i+vec3(1,1,1));',
        'return mix(mix(mix(n000,n100,f.x),mix(n010,n110,f.x),f.y),mix(mix(n001,n101,f.x),mix(n011,n111,f.x),f.y),f.z);}',
        'float pFbm(vec3 p){float n=0.0;float a=.55;for(int i=0;i<3;i++){n+=pNoise(p)*a;p=p*2.03+vec3(7.1,3.7,5.3);a*=.5;}return n/.9625;}',
        'float pCloudDensity(vec3 worldPosition){',
        'float height=clamp((worldPosition.y-uCloudBase)/max(1.0,uCloudTop-uCloudBase),0.0,1.0);',
        'float vertical=smoothstep(.012,.16,height)*(1.0-smoothstep(.62,.985,height));',
        'vec3 q=worldPosition*uCloudScale+vec3(uCloudWind.x*uTime*.0008,0.0,uCloudWind.y*uTime*.0008);',
        'vec3 warp=vec3(pNoise(q*.52+vec3(17.0,3.0,9.0)),pNoise(q*.52+vec3(4.0,19.0,2.0)),pNoise(q*.52+vec3(9.0,7.0,21.0)))-.5;',
        'float body=pFbm(q+warp*.52);float detail=pNoise(q*4.15+vec3(12.0,5.0,7.0));',
        'float fineDetail=pNoise(q*8.25+vec3(27.0,11.0,19.0));',
        'float erosion=(1.0-detail)*uCloudDetail*.12+(1.0-fineDetail)*uCloudDetail*.035;',
        'float threshold=mix(.68,.34,clamp(uCloudCoverage,0.0,1.0));',
        'float billow=smoothstep(threshold-.18,threshold+.13,body-erosion+(.5-height)*.045);',
        'return billow*vertical*uCloudDensity*1.25;',
        '}',
        'float pHenyeyGreenstein(float cosineAngle,float g){float g2=g*g;return (1.0-g2)/(12.5663706*pow(max(.001,1.0+g2-2.0*g*cosineAngle),1.5));}',
        'void main(){',
        'vec4 source=texture2D(tDiffuse,vUv);float depth=texture2D(tDepth,vUv).x;',
        'if(depth<.99999||uCloudDensity<=.001||uAtmosphereStrength<=.001){gl_FragColor=source;return;}',
        'vec4 clip=vec4(vUv*2.0-1.0,1.0,1.0);vec4 viewH=uInverseProjection*clip;',
        'vec3 viewRay=normalize(viewH.xyz/max(abs(viewH.w),1e-5));',
        'vec3 ray=normalize(mat3(uCameraWorld)*viewRay);vec3 origin=uCameraWorld[3].xyz;',
        'if(ray.y<=.012){gl_FragColor=source;return;}',
        'float t0=(uCloudBase-origin.y)/ray.y;float t1=(uCloudTop-origin.y)/ray.y;',
        'float begin=max(0.0,min(t0,t1));float finish=min(max(t0,t1),5200.0);',
        'if(finish<=begin){gl_FragColor=source;return;}',
        'float steps=clamp(uCloudSteps,8.0,64.0);float stepLength=(finish-begin)/steps;',
        'float jitter=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);',
        'float transmittance=1.0;vec3 scattering=vec3(0.0);vec3 sun=normalize(uSunDirection);',
        'float phase=pHenyeyGreenstein(dot(-ray,sun),.68);',
        'for(int i=0;i<64;i++){if(float(i)>=steps||transmittance<.018)break;',
        'float travel=begin+(float(i)+jitter)*stepLength;vec3 p=origin+ray*travel;',
        'float density=pCloudDensity(p);if(density<=.002)continue;',
        'float lightOptical=0.0;',
        'for(int j=0;j<3;j++){if(float(j)>=uCloudLightSteps)break;',
        'vec3 lightPoint=p+sun*(10.0+float(j)*18.0);',
        'lightOptical+=pCloudDensity(lightPoint)*(10.0+float(j)*18.0)*.012;',
        '}',
        'float lightTransmittance=exp(-lightOptical*1.35);',
        'float extinction=density*stepLength*.018;',
        'float alpha=1.0-exp(-extinction);',
        'float powder=1.0-exp(-density*1.7);',
        'float forwardScatter=clamp(phase*2.2,0.0,1.65);',
        'vec3 ambient=mix(uFogColor*vec3(.48,.58,.72),vec3(.74,.81,.9),clamp(ray.y*.5+.45,0.0,1.0));',
        'vec3 direct=uSunColor*(.38+forwardScatter*1.25)*lightTransmittance;',
        'float silverLining=pow(clamp(1.0-lightTransmittance,0.0,1.0),.38)*.22;',
        'float cloudMultipleScatter=(1.0-lightTransmittance)*(.12+.10*pow(powder,.6));',
        'vec3 cloudLight=ambient*(.58+.22*pow(1.0-pow(1.0-pow(1.0-density,2.0),2.0),2.0)+cloudMultipleScatter)+direct*pow(powder,.72)+uSunColor*silverLining;',
        'scattering+=cloudLight*(alpha*transmittance);transmittance*=1.0-alpha;',
        '}',
        'vec3 result=source.rgb*transmittance+scattering*uAtmosphereStrength;',
        'gl_FragColor=vec4(result,source.a);',
        '}'
      ].join('\n')
    };
    const pass=new FX.ShaderPass(shader);
    const originalRender=pass.render.bind(pass);
    pass.enabled=false;
    pass.setQuality=(preset='high',adaptiveLevel=2)=>{
      const base={mobile:8,balanced:14,high:34,maximum:52,ultra:64,cinematic:40}[String(preset)]||34;
      const level=Math.max(0,Math.min(2,Math.floor(Number(adaptiveLevel)||0)));
      const factor=preset==='ultra'?[.70,.85,1][level]:preset==='maximum'?[.62,.76,1][level]:[.58,.78,1][level];
      const steps=Math.max(8,Math.min(64,Math.round(base*factor)));
      const lightSteps=(preset==='ultra'||preset==='maximum')?3:(preset==='high'||preset==='cinematic'?2:1);
      pass.uniforms.uCloudSteps.value=steps;
      pass.uniforms.uCloudLightSteps.value=lightSteps;
      pass.userData=pass.userData||{};
      pass.userData.pstudioCloudQuality={preset,adaptiveLevel:level,steps,baseSteps:steps,frameBudgetScale:1,lightSteps};
      return {...pass.userData.pstudioCloudQuality};
    };
    pass.setFrameBudgetScale=scale=>{
      const quality=pass.userData?.pstudioCloudQuality;if(!quality)return false;
      const factor=Math.max(.45,Math.min(1,Number(scale)||1));
      const next=Math.max(8,Math.min(64,Math.round((Number(quality.baseSteps)||Number(quality.steps)||8)*factor)));
      pass.uniforms.uCloudSteps.value=next;quality.steps=next;quality.frameBudgetScale=factor;return true;
    };
    pass.configureAtmosphere=(settings={})=>{
      const uniforms=pass.uniforms;
      const direction=settings.lightDirection||settings.sunDirection;
      if(Array.isArray(direction)&&direction.length>=3&&direction.slice(0,3).every(Number.isFinite)){
        uniforms.uSunDirection.value.set(direction[0],direction[1],direction[2]).normalize();
      }
      if(settings.sunColor&&uniforms.uSunColor.value?.set)uniforms.uSunColor.value.set(settings.sunColor);
      if(settings.fogColor&&uniforms.uFogColor.value?.set)uniforms.uFogColor.value.set(settings.fogColor);
      if(Number.isFinite(Number(settings.cloudDensity)))uniforms.uCloudDensity.value=Math.max(0,Math.min(2,Number(settings.cloudDensity)));
      if(Number.isFinite(Number(settings.cloudCoverage)))uniforms.uCloudCoverage.value=Math.max(0,Math.min(1,Number(settings.cloudCoverage)));
      if(Number.isFinite(Number(settings.cloudDetail)))uniforms.uCloudDetail.value=Math.max(0,Math.min(1,Number(settings.cloudDetail)));
      if(Number.isFinite(Number(settings.cloudBase)))uniforms.uCloudBase.value=Math.max(0,Number(settings.cloudBase));
      if(Number.isFinite(Number(settings.cloudTop)))uniforms.uCloudTop.value=Math.max((Number(uniforms.uCloudBase.value)||0)+1,Number(settings.cloudTop));
      // GENESIS supplies a world-space wind vector in metres per second. Feed it
      // to the cloud density field so it follows the same direction as water/foliage
      // instead of the shader's unrelated hard-coded default.
      const cloudWindX=Number(settings.cloudWindX),cloudWindZ=Number(settings.cloudWindZ);
      if(Number.isFinite(cloudWindX)&&Number.isFinite(cloudWindZ)){
        uniforms.uCloudWind.value.set(Math.max(-12,Math.min(12,cloudWindX)),Math.max(-12,Math.min(12,cloudWindZ)));
      }else if(Array.isArray(settings.windDirection)&&settings.windDirection.length>=2){
        const windX=Number(settings.windDirection[0]),windZ=Number(settings.windDirection[1]),windSpeed=Number(settings.windSpeed);
        if(Number.isFinite(windX)&&Number.isFinite(windZ)&&Number.isFinite(windSpeed)){
          uniforms.uCloudWind.value.set(Math.max(-12,Math.min(12,windX*windSpeed)),Math.max(-12,Math.min(12,windZ*windSpeed)));
        }
      }
      return true;
    };
    pass.setQuality('high',2);
    pass.render=function(renderer,writeBuffer,readBuffer,delta,mask){
      const depth=this.uniforms?.tDepth;
      if(depth&&Object.prototype.hasOwnProperty.call(depth,'value'))depth.value=depth.value||readBuffer?.depthTexture||null;
      originalRender(renderer,writeBuffer,readBuffer,delta,mask);
    };
    cloudPasses.add(pass);
    return pass;
  }


  function createContactShadowPass(FX,Three) {
    if(!FX?.ShaderPass||!Three?.DepthTexture)return null;
    const shader={
      uniforms:{
        tDiffuse:{value:null},tDepth:{value:null},
        uInverseProjection:{value:new Three.Matrix4()},
        uProjection:{value:new Three.Matrix4()},
        uViewMatrix:{value:new Three.Matrix4()},
        uLightDirectionWorld:{value:new Three.Vector3(.35,.82,.44).normalize()},
        uIntensity:{value:.42},uMaxDistance:{value:.82},uThickness:{value:.075},
        uDepthBias:{value:.018},uSteps:{value:12},uFadeStart:{value:28},uFadeEnd:{value:105}
      },
      vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:[
        'uniform sampler2D tDiffuse;uniform sampler2D tDepth;',
        'uniform mat4 uInverseProjection;uniform mat4 uProjection;uniform mat4 uViewMatrix;',
        'uniform vec3 uLightDirectionWorld;',
        'uniform float uIntensity;uniform float uMaxDistance;uniform float uThickness;uniform float uDepthBias;uniform float uSteps;uniform float uFadeStart;uniform float uFadeEnd;',
        'varying vec2 vUv;',
        'vec3 pStudioContactViewPosition(vec2 uv,float depth){vec4 h=uInverseProjection*vec4(uv*2.0-1.0,depth*2.0-1.0,1.0);return h.xyz/max(abs(h.w),1e-6);}',
        'void main(){',
        'vec4 source=texture2D(tDiffuse,vUv);',
        'float depth=texture2D(tDepth,vUv).x;',
        'if(depth>=.99999||uIntensity<=.001||uMaxDistance<=.001){gl_FragColor=source;return;}',
        'vec3 origin=pStudioContactViewPosition(vUv,depth);',
        'float viewDistance=max(0.0,-origin.z);',
        'float distanceFade=1.0-smoothstep(uFadeStart,uFadeEnd,viewDistance);',
        'if(distanceFade<=.001){gl_FragColor=source;return;}',
        'vec3 lightDirection=normalize(mat3(uViewMatrix)*normalize(uLightDirectionWorld));',
        'float steps=clamp(uSteps,4.0,32.0);',
        'float stepLength=uMaxDistance/steps;',
        'float jitter=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);',
        'float occlusion=0.0;',
        'for(int i=0;i<32;i++){',
        'if(float(i)>=steps)break;',
        'float travel=.045+(float(i)+jitter)*stepLength;',
        'vec3 rayPoint=origin+lightDirection*travel;',
        'if(rayPoint.z>=-.02)break;',
        'vec4 projected=uProjection*vec4(rayPoint,1.0);',
        'if(projected.w<=.0001)break;',
        'vec2 sampleUv=projected.xy/projected.w*.5+.5;',
        'if(any(lessThan(sampleUv,vec2(.002)))||any(greaterThan(sampleUv,vec2(.998))))break;',
        'float hitDepth=texture2D(tDepth,sampleUv).x;',
        'if(hitDepth>=.99999)continue;',
        'vec3 hitPoint=pStudioContactViewPosition(sampleUv,hitDepth);',
        'float separation=hitPoint.z-rayPoint.z;',
        'float nearIntersection=1.0-smoothstep(uThickness*.35,uThickness,abs(separation));',
        'float foreground=step(uDepthBias,separation)*(1.0-smoothstep(uDepthBias,uDepthBias+uThickness*2.0,separation));',
        'float candidate=max(nearIntersection,foreground*.72);',
        'occlusion=max(occlusion,candidate);',
        'if(occlusion>.94)break;',
        '}',
        'float shadow=clamp(occlusion*uIntensity*distanceFade,0.0,.78);',
        'gl_FragColor=vec4(source.rgb*(1.0-shadow),source.a);',
        '}'
      ].join('\n')
    };
    const pass=new FX.ShaderPass(shader);
    pass.enabled=false;
    pass.setQuality=(preset='high',adaptiveLevel=2)=>{
      const base={mobile:5,balanced:7,high:12,maximum:18,ultra:30}[String(preset)]||12;
      const level=Math.max(0,Math.min(2,Math.floor(Number(adaptiveLevel)||0)));
      const factor=preset==='ultra'?[.75,.88,1][level]:preset==='maximum'?[.66,.83,1][level]:[.6,.82,1][level];
      const steps=Math.max(4,Math.min(32,Math.round(base*factor)));
      pass.uniforms.uSteps.value=steps;
      pass.userData=pass.userData||{};
      pass.userData.pstudioContactShadowQuality={preset,adaptiveLevel:level,steps,baseSteps:steps,frameBudgetScale:1};
      return {...pass.userData.pstudioContactShadowQuality};
    };
    pass.setFrameBudgetScale=scale=>{
      const quality=pass.userData?.pstudioContactShadowQuality;if(!quality)return false;
      const factor=Math.max(.45,Math.min(1,Number(scale)||1));
      const next=Math.max(4,Math.min(32,Math.round((Number(quality.baseSteps)||Number(quality.steps)||4)*factor)));
      pass.uniforms.uSteps.value=next;quality.steps=next;quality.frameBudgetScale=factor;return true;
    };
    const render=pass.render.bind(pass);
    pass.render=function(renderer,writeBuffer,readBuffer,delta,mask){
      const depth=this.uniforms?.tDepth;
      if(depth&& !depth.value)depth.value=readBuffer?.depthTexture||null;
      render(renderer,writeBuffer,readBuffer,delta,mask);
    };
    pass.setQuality('high',2);
    contactShadowPasses.add(pass);
    return pass;
  }

  function createGodRaysPass(FX,Three) {
    if(!FX?.ShaderPass||!Three?.Vector2)return null;
    const shader={
      uniforms:{
        tDiffuse:{value:null},
        uLightPosition:{value:new Three.Vector2(0.5,0.78)},
        uIntensity:{value:0},
        uDensity:{value:0.92},
        uDecay:{value:0.965},
        uWeight:{value:0.82},
        uThreshold:{value:0.58}
      },
      vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:[
        'uniform sampler2D tDiffuse;uniform vec2 uLightPosition;',
        'uniform float uIntensity;uniform float uDensity;uniform float uDecay;uniform float uWeight;uniform float uThreshold;',
        'varying vec2 vUv;',
        'void main(){',
        'vec4 source=texture2D(tDiffuse,vUv);',
        'vec2 delta=(vUv-uLightPosition)*(uDensity/20.0);',
        'vec2 coord=vUv;float illuminationDecay=1.0;vec3 shafts=vec3(0.0);',
        'for(int i=0;i<20;i++){coord-=delta;vec3 sampleColor=texture2D(tDiffuse,clamp(coord,vec2(0.001),vec2(0.999))).rgb;',
        'float luminance=dot(sampleColor,vec3(0.2126,0.7152,0.0722));',
        'float bright=smoothstep(uThreshold,uThreshold+0.38,luminance);',
        'shafts+=sampleColor*bright*illuminationDecay;illuminationDecay*=uDecay;}',
        'vec3 result=source.rgb+shafts*(uWeight/20.0)*uIntensity;',
        'gl_FragColor=vec4(result,source.a);',
        '}'
      ].join('\n')
    };
    const pass=new FX.ShaderPass(shader);
    pass.enabled=false;
    return pass;
  }


  function createVolumetricFogPass(FX,Three) {
    if(!FX?.ShaderPass||!Three?.DepthTexture)return null;
    const shader={
      uniforms:{
        tDiffuse:{value:null},tDepth:{value:null},uInverseProjection:{value:new Three.Matrix4()},
        uCameraWorld:{value:new Three.Matrix4()},uFogColor:{value:new Three.Color('#b9d8d9')},
        uFogAmbientColor:{value:new Three.Color('#d9eeff')},uSunColor:{value:new Three.Color('#fff1d6')},
        uSunDirection:{value:new Three.Vector3(-.35,.82,-.44).normalize()},
        uFogDensity:{value:.0018},uHeightFalloff:{value:.018},uBaseHeight:{value:0},
        uFogAnisotropy:{value:.42},uFogSteps:{value:16},uTime:{value:0}
      },
      vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:[
        'uniform sampler2D tDiffuse;uniform sampler2D tDepth;',
        'uniform mat4 uInverseProjection;uniform mat4 uCameraWorld;',
        'uniform vec3 uFogColor;uniform vec3 uFogAmbientColor;uniform vec3 uSunColor;uniform vec3 uSunDirection;',
        'uniform float uFogDensity;uniform float uHeightFalloff;uniform float uBaseHeight;uniform float uFogAnisotropy;uniform float uFogSteps;uniform float uTime;',
        'varying vec2 vUv;',
        'float noise3(vec3 p){return .5+.5*sin(p.x*.73+sin(p.y*.51+p.z*.91)*1.7+uTime*.025);}',
        'float henyeyGreenstein(float mu,float g){float g2=g*g;return (1.0-g2)/(12.5663706*pow(max(.001,1.0+g2-2.0*g*mu),1.5));}',
        'void main(){',
        'vec4 col=texture2D(tDiffuse,vUv);float z=texture2D(tDepth,vUv).x;',
        'if(z>=.99999||uFogDensity<=.000001){gl_FragColor=col;return;}',
        'vec4 q=uInverseProjection*vec4(vUv*2.0-1.0,z*2.0-1.0,1.0);vec3 vp=q.xyz/max(1e-6,q.w);',
        'vec3 origin=uCameraWorld[3].xyz;vec3 endp=(uCameraWorld*vec4(vp,1.0)).xyz;',
        'vec3 ray=endp-origin;float len=length(ray);vec3 dir=ray/max(len,1e-5);',
        'vec3 sun=normalize(uSunDirection);float cosine=dot(-dir,sun);',
        'float phase=henyeyGreenstein(cosine,clamp(uFogAnisotropy,0.0,.88));',
        'float steps=clamp(uFogSteps,6.0,32.0);float ds=len/steps;',
        'float optical=0.0;vec3 scatter=vec3(0.0);',
        'for(int i=0;i<32;i++){if(float(i)>=steps)break;',
        'float f=(float(i)+.5)/steps;vec3 p=origin+dir*(len*f);',
        'float h=p.y-uBaseHeight;',
        'float vertical=exp(-max(h,0.0)*uHeightFalloff);',
        'float groundHaze=1.0+.24*exp(-abs(h)*.022);',
        'float detail=mix(noise3(p*.035),noise3(p*.11),.32);',
        'float density=uFogDensity*vertical*groundHaze*mix(.82,1.14,detail);',
        'float segment=density*ds;float trans=exp(-optical);',
        'float segmentAlpha=1.0-exp(-segment);',
        'float sunForward=pow(max(cosine,0.0),5.0);',
        'vec3 ambient=uFogAmbientColor*.52+uFogColor*.48;',
        'vec3 direct=uSunColor*(phase*4.0+sunForward*.38);',
        'vec3 lighting=ambient+direct;',
        'scatter+=lighting*trans*segmentAlpha;',
        'optical+=segment;',
        'if(optical>8.0)break;',
        '}',
        'float trans=exp(-optical);',
        'vec3 fogged=col.rgb*trans+scatter;',
        'gl_FragColor=vec4(fogged,col.a);',
        '}'
      ].join('\n')
    };
    const pass=new FX.ShaderPass(shader);
    pass.enabled=false;
    pass.setQuality=(preset='high',adaptiveLevel=2)=>{
      const base={mobile:8,balanced:10,high:16,maximum:26,ultra:32}[String(preset)]||16;
      const level=Math.max(0,Math.min(2,Math.floor(Number(adaptiveLevel)||0)));
      const factor=preset==='ultra'?[.75,.88,1][level]:preset==='maximum'?[.68,.84,1][level]:[.62,.82,1][level];
      const steps=Math.max(6,Math.min(32,Math.round(base*factor)));
      pass.uniforms.uFogSteps.value=steps;
      pass.userData=pass.userData||{};
      pass.userData.pstudioFogQuality={preset,adaptiveLevel:level,steps,baseSteps:steps,frameBudgetScale:1};
      return {...pass.userData.pstudioFogQuality};
    };
    pass.setFrameBudgetScale=scale=>{
      const quality=pass.userData?.pstudioFogQuality;if(!quality)return false;
      const factor=Math.max(.45,Math.min(1,Number(scale)||1));
      const next=Math.max(6,Math.min(32,Math.round((Number(quality.baseSteps)||Number(quality.steps)||6)*factor)));
      pass.uniforms.uFogSteps.value=next;quality.steps=next;quality.frameBudgetScale=factor;return true;
    };
    const render=pass.render.bind(pass);
    pass.render=function(renderer,writeBuffer,readBuffer,delta,mask){
      const depth=this.uniforms?.tDepth;
      if(depth&&Object.prototype.hasOwnProperty.call(depth,'value'))depth.value=depth.value||readBuffer?.depthTexture||null;
      render(renderer,writeBuffer,readBuffer,delta,mask);
    };
    pass.setQuality('high',2);
    fogPasses.add(pass);
    return pass;
  }

    return pass;
  }

  function createColorGradingPass(FX,Three) {
    if(!FX?.ShaderPass||!Three?.ShaderMaterial||!Three?.PlaneGeometry||!Three?.Scene||!Three?.OrthographicCamera||!Three?.Mesh)return null;
    const shader={
      uniforms:{
        tDiffuse:{value:null},uExposure:{value:0},uContrast:{value:1},uSaturation:{value:1},
        uTemperature:{value:0},uVignette:{value:0},uFilmGrain:{value:0},uTime:{value:0},uAspect:{value:16/9}
      },
      vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
      fragmentShader:[
        'uniform sampler2D tDiffuse;',
        'uniform float uExposure;uniform float uContrast;uniform float uSaturation;',
        'uniform float uTemperature;uniform float uVignette;uniform float uFilmGrain;',
        'uniform float uTime;uniform float uAspect;varying vec2 vUv;',
        'float pStudioGrainHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7))+uTime*19.19)*43758.5453);}',
        'void main(){',
        'vec4 source=texture2D(tDiffuse,vUv);',
        'vec3 color=max(source.rgb*exp2(uExposure),vec3(0.0));',
        'color=(color-vec3(.18))*uContrast+vec3(.18);',
        'float luminance=dot(color,vec3(.2126,.7152,.0722));',
        'color=mix(vec3(luminance),color,uSaturation);',
        'float warmth=clamp(uTemperature,-1.0,1.0);',
        'color.r*=1.0+.12*warmth;color.g*=1.0+.025*warmth;color.b*=1.0-.12*warmth;',
        'vec2 vignetteUv=(vUv-.5)*vec2(uAspect,1.0);',
        'float vignette=smoothstep(.18,.82,dot(vignetteUv,vignetteUv)*2.0);',
        'color*=1.0-uVignette*vignette*.72;',
        'float grain=pStudioGrainHash(gl_FragCoord.xy)-.5;',
        'color+=vec3(grain*uFilmGrain*.035);',
        'gl_FragColor=vec4(max(color,vec3(0.0)),source.a);',
        '}'
      ].join('\n')
    };
    const pass=new FX.ShaderPass(shader);
    const originalRender=pass.render.bind(pass);
    const geometry=new Three.PlaneGeometry(2,2);
    const fallbackCamera=new Three.OrthographicCamera(-1,1,1,-1,0,1);
    const fallbackScene=new Three.Scene();
    const fallbackMaterial=new Three.ShaderMaterial({
      uniforms:{tDiffuse:{value:null}},vertexShader:shader.vertexShader,
      fragmentShader:'uniform sampler2D tDiffuse;varying vec2 vUv;void main(){gl_FragColor=texture2D(tDiffuse,vUv);}',
      depthTest:false,depthWrite:false,transparent:false,toneMapped:false
    });
    fallbackScene.add(new Three.Mesh(geometry,fallbackMaterial));
    pass.enabled=false;pass.failed=false;pass.lastError=null;
    pass.resetFailure=function(){this.failed=false;this.lastError=null;};
    pass.setSettings=function(settings={}){
      const bounded=(value,min,max,fallback)=>{
        const number=Number(value);
        return Math.max(min,Math.min(max,Number.isFinite(number)?number:fallback));
      };
      shader.uniforms.uExposure.value=bounded(settings.exposure,-3,3,0);
      shader.uniforms.uContrast.value=bounded(settings.contrast,0,2,1);
      shader.uniforms.uSaturation.value=bounded(settings.saturation,0,2,1);
      shader.uniforms.uTemperature.value=bounded(settings.temperature,-1,1,0);
      shader.uniforms.uVignette.value=bounded(settings.vignette,0,1,0);
      shader.uniforms.uFilmGrain.value=bounded(settings.filmGrain,0,1,0);
      return this.getStats();
    };
    pass.setTime=value=>{shader.uniforms.uTime.value=Math.max(0,Number(value)||0);};
    pass.setSize=(width,height)=>{
      const w=Math.max(1,Number(width)||1),h=Math.max(1,Number(height)||1);
      shader.uniforms.uAspect.value=w/h;
    };
    pass.getStats=()=>({
      exposure:shader.uniforms.uExposure.value,contrast:shader.uniforms.uContrast.value,
      saturation:shader.uniforms.uSaturation.value,temperature:shader.uniforms.uTemperature.value,
      vignette:shader.uniforms.uVignette.value,filmGrain:shader.uniforms.uFilmGrain.value,
      aspect:shader.uniforms.uAspect.value,time:shader.uniforms.uTime.value,
      failed:!!pass.failed,lastError:pass.lastError
    });
    pass.isIdentity=()=>shader.uniforms.uExposure.value===0&&shader.uniforms.uContrast.value===1&&
      shader.uniforms.uSaturation.value===1&&shader.uniforms.uTemperature.value===0&&
      shader.uniforms.uVignette.value===0&&shader.uniforms.uFilmGrain.value===0;
    pass.render=function(renderer,writeBuffer,readBuffer,delta,maskActive){
      if(!readBuffer?.texture)return;
      const previousAutoClear=renderer.autoClear;
      try{originalRender(renderer,writeBuffer,readBuffer,delta,maskActive);}
      catch(error){
        this.failed=true;this.lastError=String(error?.message||error);this.enabled=false;
        try{
          renderer.autoClear=true;fallbackMaterial.uniforms.tDiffuse.value=readBuffer.texture;
          renderer.setRenderTarget(this.renderToScreen?null:writeBuffer);
          renderer.render(fallbackScene,fallbackCamera);
          console.warn('[PStudio] Color grading failed; the source frame was preserved and grading disabled.',error);
        }catch(fallbackError){
          console.error('[PStudio] Color grading fallback could not composite the source frame.',fallbackError);
          throw fallbackError;
        }
      }finally{renderer.autoClear=previousAutoClear;}
    };
    pass.dispose=()=>{
      pass.material?.dispose?.();fallbackMaterial.dispose?.();geometry.dispose?.();
    };
    pass.setSettings({});pass.setSize(16,9);
    return pass;
  }

  function createGodRaysPass(FX,Three) {
    if(!FX?.ShaderPass||!Three?.Vector2)return null;
    const shader={
      uniforms:{
  window.PStudioEnvironmentFX={
    configureObject,configureTerrain,configureWater,configureFoliage,configureToon,configureUnderwater,configureParallax,configureTriplanar,update,createGodRaysPass,createColorGradingPass,createContactShadowPass,createVolumetricFogPass,createVolumetricCloudPass,
    setFrameBudget(settings={}){
      for(const pass of cloudPasses)pass.setFrameBudgetScale?.(settings.cloudStepScale);
      for(const pass of fogPasses)pass.setFrameBudgetScale?.(settings.fogStepScale);
      for(const pass of contactShadowPasses)pass.setFrameBudgetScale?.(settings.contactShadowStepScale);
      return true;
    },
    configureAtmosphere(settings={}){
      const direction=settings.lightDirection||settings.sunDirection;
      const applyDirection=uniform=>{
        if(!uniform?.value?.set||!Array.isArray(direction)||direction.length<3||!direction.slice(0,3).every(Number.isFinite))return;
        uniform.value.set(direction[0],direction[1],direction[2]).normalize();
      };
      const applyColor=(uniform,value)=>{if(value!==undefined&&value!==null&&uniform?.value?.set)uniform.value.set(value);};
      const applyScalar=(uniform,value,min,max)=>{
        if(uniform&&Object.prototype.hasOwnProperty.call(uniform,'value')&&Number.isFinite(Number(value))){
          uniform.value=Math.max(min,Math.min(max,Number(value)));
        }
      };
      for(const material of water){
        const u=material?.userData?.pstudioWaterHQ;if(!u)continue;
        applyColor(u.reflection,settings.waterReflectionTint);
        applyColor(u.shallow,settings.waterShallow);
        applyColor(u.deep,settings.waterDeep);
        applyColor(u.foam,settings.waterFoam);
        applyScalar(u.absorption,settings.waterAbsorption,0,2);
        applyScalar(u.amplitude,settings.waterWaveAmplitude,0,.34);
        if(u.windDirection?.value?.set&&Array.isArray(settings.windDirection))u.windDirection.value.set(settings.windDirection[0],settings.windDirection[1]).normalize();
        applyScalar(u.windSpeed,settings.windSpeed,0,12);
        applyScalar(u.rainIntensity,settings.rainIntensity,0,1);
        applyScalar(u.wetness,settings.wetness,0,1);
      }
      for(const material of foliage){
        const u=material?.userData?.pstudioFoliageHQ;if(!u)continue;
        applyScalar(u.strength,settings.windStrength,0,2.5);
        applyScalar(u.speed,settings.windSpeed,0,4);
        if(u.direction?.value?.set&&Array.isArray(settings.windDirection))u.direction.value.set(settings.windDirection[0],settings.windDirection[1]).normalize();
      }
      for(const pass of cloudPasses){
        const u=pass?.uniforms;if(!u)continue;
        applyDirection(u.uSunDirection);
        if(u.uCloudWind?.value?.set){
          const x=Number(settings.cloudWindX),z=Number(settings.cloudWindZ);
          if(Number.isFinite(x)&&Number.isFinite(z))u.uCloudWind.value.set(Math.max(-4,Math.min(4,x)),Math.max(-4,Math.min(4,z)));
        }
        applyColor(u.uSunColor,settings.sunColor);
        applyColor(u.uFogColor,settings.fogColor);
        applyScalar(u.uCloudDensity,settings.cloudDensity,0,2);
        applyScalar(u.uCloudCoverage,settings.cloudCoverage,0,1);
        applyScalar(u.uCloudDetail,settings.cloudDetail,0,1);
        applyScalar(u.uCloudBase,settings.cloudBase,-500,10000);
        if(u.uCloudTop&&Number.isFinite(Number(settings.cloudTop))){
          u.uCloudTop.value=Math.max((Number(u.uCloudBase?.value)||0)+1,Math.min(12000,Number(settings.cloudTop)));
        }
        applyScalar(u.uCloudSteps,settings.cloudSteps,8,64);
        applyScalar(u.uAtmosphereStrength,settings.atmosphereStrength,0,1);
      }
      for(const pass of contactShadowPasses){
        const u=pass?.uniforms;if(u)applyDirection(u.uLightDirectionWorld);
      }
      for(const pass of fogPasses){
        const u=pass?.uniforms;if(!u)continue;
        applyDirection(u.uSunDirection);
        applyColor(u.uSunColor,settings.sunColor);
        applyColor(u.uFogColor,settings.fogColor);
        applyColor(u.uFogAmbientColor,settings.fogAmbientColor);
        applyScalar(u.uFogDensity,settings.fogDensity,0,.08);
        applyScalar(u.uHeightFalloff,settings.fogHeightFalloff,0,.2);
        applyScalar(u.uBaseHeight,settings.fogBaseHeight,-10000,10000);
        applyScalar(u.uFogAnisotropy,settings.fogAnisotropy,0,.88);
      }
      return true;
    },
    setSceneDepthTexture(texture,width,height,near,far){for(const material of water){const u=material?.userData?.pstudioWaterHQ;if(!u?.sceneDepth||!u?.viewport?.set||!u?.near||!u?.far||!u?.sceneDepthValid)continue;if(!['sceneDepth','near','far','sceneDepthValid'].every(key=>Object.prototype.hasOwnProperty.call(u[key],'value')))continue;u.sceneDepth.value=texture||null;u.viewport.value.set(Math.max(1,width||1),Math.max(1,height||1));u.near.value=Math.max(.001,near||.1);u.far.value=Math.max(u.near.value+1,far||1600);u.sceneDepthValid.value=texture?1:0;}},
    releaseObject(object){releaseOutline(object);},
    releaseMaterial(material){water.delete(material);waterDetailMaterials.delete(material);foliage.delete(material);toonMaterials.delete(material);foliageTranslucencyMaterials.delete(material);caustics.delete(material);parallaxMaterials.delete(material);triplanarMaterials.delete(material);terrainMaterials.delete(material);},
    getStats:()=>({waterMaterials:water.size,waterDetailMaterials:waterDetailMaterials.size,foliageMaterials:foliage.size,toonMaterials:toonMaterials.size,outlineMaterials:outlineMaterialCache.size,foliageTranslucencyMaterials:foliageTranslucencyMaterials.size,causticMaterials:caustics.size,parallaxMaterials:parallaxMaterials.size,triplanarMaterials:triplanarMaterials.size,terrainMaterials:terrainMaterials.size,cloudPasses:cloudPasses.size,fogPasses:fogPasses.size,contactShadowPasses:contactShadowPasses.size})
  };
})();