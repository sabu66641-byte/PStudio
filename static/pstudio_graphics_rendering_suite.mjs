import { createPStudioRenderGraph } from "./pstudio_render_graph.mjs";
import { getPStudioRenderingShaderLibraries } from "./pstudio_graphics_rendering_systems.mjs";

const PASS_DEFINITIONS = Object.freeze([
  { id:"shadow-map", reads:[], writes:[["shadowDepth","depth-attachment"]], feature:"shadows", stageId:"shadow-map" },
  { id:"sky-atmosphere", reads:[], writes:[["skyRadiance","color-attachment"]], feature:"atmosphere", stageId:"sky-atmosphere" },
  { id:"sky-background", reads:[["skyRadiance","sampled"]], writes:[["skyBackground","color-attachment"]], feature:"atmosphere", stageId:"sky-background" },
  { id:"ibl-diffuse", reads:[["skyRadiance","sampled"]], writes:[["iblDiffuse","color-attachment"]], feature:"ibl", stageId:"ibl-diffuse" },
  { id:"ibl-prefilter", reads:[["skyRadiance","sampled"]], writes:[["iblSpecular","color-attachment"]], feature:"atmosphere", stageId:"ibl-prefilter" },
  { id:"ibl-brdf", reads:[], writes:[["iblBrdfLut","color-attachment"]], feature:"ibl", stageId:"ibl-brdf" },
  { id:"depth-prepass", reads:[], writes:[["sceneDepth","depth-attachment"]], feature:"depth", stageId:"depth-prepass" },
  { id:"opaque-forward", reads:[["sceneDepth","sampled"],["shadowDepth","sampled"],["skyRadiance","sampled"],["iblSpecular","sampled"]], writes:[["opaqueHdr","color-attachment"]], feature:"opaque", stageId:"opaque-forward" },
  { id:"fog-composite", reads:[["opaqueHdr","sampled"],["sceneDepth","sampled"]], writes:[["fogHdr","color-attachment"]], feature:"fog", stageId:"fog-composite" },
  { id:"water-mask", reads:[], writes:[["waterMask","color-attachment"],["waterMaskDepth","depth-attachment"]], feature:"water", stageId:"water-mask" },
  { id:"water-depth", reads:[["sceneDepth","sampled"]], writes:[["waterLinearDepth","color-attachment"]], feature:"water", stageId:"water-depth" },
  { id:"mirror-reflection", reads:[["sceneDepth","sampled"],["skyRadiance","sampled"],["iblSpecular","sampled"]], writes:[["mirrorReflection","color-attachment"],["mirrorDepth","depth-attachment"]], feature:"water", stageId:"mirror-reflection" },
  { id:"water-surface", reads:[["opaqueHdr","sampled"],["waterLinearDepth","sampled"],["mirrorReflection","sampled"],["skyRadiance","sampled"]], writes:[["waterHdr","color-attachment"]], feature:"water", stageId:"water-surface" },
  { id:"gi-probes", reads:[["waterHdr","sampled"],["sceneDepth","sampled"],["skyRadiance","sampled"]], writes:[["giIrradiance","color-attachment"]], feature:"gi", stageId:"gi-probes" },
  { id:"volumetric-lighting", reads:[["waterHdr","sampled"],["sceneDepth","sampled"],["shadowDepth","sampled"],["skyRadiance","sampled"]], writes:[["volumeHdr","color-attachment"]], feature:"volumetrics", stageId:"volumetric-lighting" },
  { id:"post-processing", reads:[["waterHdr","sampled"],["giIrradiance","sampled"],["volumeHdr","sampled"]], writes:[["postHdr","color-attachment"]], feature:"post", stageId:"post-processing" },
  { id:"tone-map-present", reads:[["postHdr","sampled"]], writes:[["outputSurface","color-attachment"]], feature:"present", stageId:"tone-map-present" }
]);
const FEATURES = Object.freeze(["atmosphere","ibl","shadows","depth","opaque","fog","water","gi","volumetrics","post","present"]);
function enabledFeatures(input) {
  const result = {};
  for (const feature of FEATURES) {
    const value = input[feature];
    if (value != null && typeof value !== "boolean") throw new TypeError("Render feature " + feature + " must be explicitly true or false.");
    result[feature] = value !== false;
  }
  return Object.freeze(result);
}
function readsForPass(definition, features) {
  const base = features.water ? "waterHdr" : features.fog ? "fogHdr" : features.opaque ? "opaqueHdr" : features.atmosphere ? "skyBackground" : null;
  const sourceList = (...names) => [...new Set(names.filter(Boolean))].map(name => [name, "sampled"]);
  switch (definition.id) {
    case "opaque-forward":
      return sourceList(
        features.depth || features.fog || features.water ? "sceneDepth" : null,
        features.shadows ? "shadowDepth" : null,
        features.atmosphere ? "skyBackground" : null,
        features.atmosphere ? "iblSpecular" : null,
        features.ibl ? "iblDiffuse" : null,
        features.ibl ? "iblBrdfLut" : null
      );
    case "fog-composite":
      return sourceList(
        features.opaque ? "opaqueHdr" : features.atmosphere ? "skyBackground" : null,
        features.depth || features.fog ? "sceneDepth" : null
      );
    case "water-depth":
      return sourceList(features.depth || features.water || features.fog ? "sceneDepth" : null);
    case "ibl-diffuse":
      return sourceList("skyRadiance");
    case "ibl-prefilter":
      return sourceList("skyRadiance");
    case "ibl-brdf":
      return [];
    case "mirror-reflection":
      return sourceList(
        features.shadows ? "shadowDepth" : null,
        features.atmosphere ? "skyRadiance" : null,
        features.ibl ? "iblSpecular" : null,
        features.ibl ? "iblBrdfLut" : null,
        features.ibl ? "iblDiffuse" : null
      );
    case "water-surface":
      return sourceList(
        features.fog ? "fogHdr" : features.opaque ? "opaqueHdr" : features.atmosphere ? "skyBackground" : null,
        "waterLinearDepth",
        "mirrorReflection",
        features.atmosphere ? "skyBackground" : null,
        "waterMask"
      );
    case "gi-probes":
      return sourceList(
        base,
        features.depth || features.water || features.fog ? "sceneDepth" : null,
        features.atmosphere ? "skyBackground" : null
      );
    case "volumetric-lighting":
      return sourceList(
        base,
        features.depth || features.water || features.fog ? "sceneDepth" : null,
        features.shadows ? "shadowDepth" : null,
        features.atmosphere ? "skyBackground" : null
      );
    case "post-processing":
      return sourceList(
        base,
        features.gi ? "giIrradiance" : null,
        features.volumetrics ? "volumeHdr" : null
      );
    case "tone-map-present":
      return sourceList(
        features.post ? "postHdr"
          : features.volumetrics ? "volumeHdr"
          : features.water ? "waterHdr"
          : features.fog ? "fogHdr"
          : features.opaque ? "opaqueHdr"
          : features.atmosphere ? "skyBackground"
          : null
      );
    default:
      return definition.reads.map(([name, access]) => [name, access]);
  }
}

function resourceDescriptor(id, width, height, format, extra = {}) {
  return { id, type: id === "outputSurface" ? "surface" : "texture", width, height, format, usage: ["sampled","color-attachment","depth-attachment","storage-write"], lifetime: id === "outputSurface" ? "external" : "transient", imported: id === "outputSurface", aliasable: id !== "outputSurface", ...extra };
}

/**
 * Creates the canonical PStudio visual pipeline order on a backend-neutral Render Graph.
 * Passes are real executable slots, but each backend must inject the actual shader/pipeline
 * implementation. An unbound pass throws at execution; it never silently disappears.
 */
export function createPStudioGraphicsRenderingSuite(options = {}) {
  const width = Math.max(1, Math.floor(Number(options.width) || 1280));
  const height = Math.max(1, Math.floor(Number(options.height) || 720));
  const prefix = String(options.prefix || "pstudio.rendering");
  if (!prefix) throw new TypeError("Rendering suite prefix is required.");
  const features = enabledFeatures(options.features || {});
  if (features.fog && !features.opaque && !features.atmosphere) {
    throw new TypeError("Fog rendering requires an opaque scene or an atmosphere background.");
  }
  if (features.water && !features.atmosphere) {
    throw new TypeError("Water rendering requires an atmosphere background for reflection and scattering.");
  }
  const handlers = options.handlers || {};
  const graph = options.graph || createPStudioRenderGraph();
  const ownsGraph = !options.graph;
  const ids = Object.freeze({
    shadowDepth: prefix + ".shadow-depth",
    skyRadiance: prefix + ".sky-radiance",
    skyBackground: prefix + ".sky-background",
    iblSpecular: prefix + ".ibl-specular",
    iblDiffuse: prefix + ".ibl-diffuse",
    iblBrdfLut: prefix + ".ibl-brdf-lut",
    sceneDepth: prefix + ".scene-depth",
    opaqueHdr: prefix + ".opaque-hdr",
    fogHdr: prefix + ".fog-hdr",
    waterLinearDepth: prefix + ".water-linear-depth",
    waterMask: prefix + ".water-mask",
    waterMaskDepth: prefix + ".water-mask-depth",
    mirrorReflection: prefix + ".mirror-reflection",
    mirrorDepth: prefix + ".mirror-depth",
    waterHdr: prefix + ".water-hdr",
    giIrradiance: prefix + ".gi-irradiance",
    volumeHdr: prefix + ".volume-hdr",
    postHdr: prefix + ".post-hdr",
    outputSurface: prefix + ".output"
  });
  const skyEnvironmentHeight = Math.max(64, Math.floor(height / 2));
  const skyEnvironmentWidth = skyEnvironmentHeight * 2;
  const resources = [
    resourceDescriptor(ids.shadowDepth,width,height,"depth32float"),
    resourceDescriptor(ids.skyRadiance,skyEnvironmentWidth,skyEnvironmentHeight,"rgba16float"),
    resourceDescriptor(ids.skyBackground,width,height,"rgba16float"),
    resourceDescriptor(ids.iblSpecular,Math.max(16,Math.floor(width/4)),Math.max(16,Math.floor(height/4)),"rgba16float",{mipLevelCount:5}),
    resourceDescriptor(ids.iblBrdfLut,128,128,"rgba16float"),
    resourceDescriptor(ids.iblDiffuse,128,64,"rgba16float"),
    resourceDescriptor(ids.sceneDepth,width,height,"depth32float"),
    resourceDescriptor(ids.opaqueHdr,width,height,"rgba16float"),
    resourceDescriptor(ids.fogHdr,width,height,"rgba16float"),
    resourceDescriptor(ids.waterLinearDepth,width,height,"r32float"),
    resourceDescriptor(ids.waterMask,width,height,"rgba16float"),
    resourceDescriptor(ids.waterMaskDepth,width,height,"depth32float"),
    resourceDescriptor(ids.mirrorReflection,Math.max(16,Math.floor(width/2)),Math.max(16,Math.floor(height/2)),"rgba16float"),
    resourceDescriptor(ids.mirrorDepth,Math.max(16,Math.floor(width/2)),Math.max(16,Math.floor(height/2)),"depth32float"),
    resourceDescriptor(ids.waterHdr,width,height,"rgba16float"),
    resourceDescriptor(ids.giIrradiance,64,64,"rgba16float"),
    resourceDescriptor(ids.volumeHdr,Math.max(16,Math.floor(width/2)),Math.max(16,Math.floor(height/2)),"rgba16float"),
    resourceDescriptor(ids.postHdr,width,height,"rgba16float"),
    resourceDescriptor(ids.outputSurface,width,height,options.outputFormat || "bgra8unorm")
  ];
  const resourceNameMap = Object.fromEntries(Object.entries(ids).map(([name,id])=>[name,id]));
  const registeredResources=[];
  const registeredPasses=[];
  try {
    for (const descriptor of resources) {
      graph.addResource(descriptor);
      registeredResources.push(descriptor.id);
    }
    for (const definition of PASS_DEFINITIONS) {
      const dependencyEnabled = definition.id === "depth-prepass" && (features.water || features.fog);
      if (!features[definition.feature] && !dependencyEnabled) continue;
      const reads=readsForPass(definition,features).map(([resource,access])=>({resource:resourceNameMap[resource],access}));
      const writes=definition.writes.map(([resource,access])=>({resource:resourceNameMap[resource],access}));
      const passId=prefix+"."+definition.id;
      graph.addPass({
        id:passId,
        type:"render",
        reads,writes,
        metadata:{owner:"PStudio",stageId:definition.stageId,feature:definition.feature,requiresBackendExecutor:true},
        execute:async context=>{
          const handler=handlers[definition.id] || handlers[definition.stageId];
          if(typeof handler!=="function") {
            const error=new Error("PStudio rendering pass has no backend executor: "+definition.id);
            error.code="PSTUDIO_RENDER_PASS_EXECUTOR_MISSING";
            error.passId=passId;
            throw error;
          }
          return handler(Object.freeze({...context,stageId:definition.stageId,feature:definition.feature,resourceIds:ids,features}));
        }
      });
      registeredPasses.push(passId);
    }
    const plan=graph.compile();
    return Object.freeze({
      kind:"pstudio-graphics-rendering-suite",
      graph,plan,resources:Object.freeze(ids),passes:Object.freeze(registeredPasses),
      features,
      shaderLibraries:getPStudioRenderingShaderLibraries(),
      async execute(executionOptions={}) {
        const external={...(executionOptions.resources||{}),[ids.outputSurface]:executionOptions.outputSurface??executionOptions.resources?.[ids.outputSurface]};
        if(external[ids.outputSurface]==null)throw new Error("A PStudio rendering suite requires an explicit outputSurface resource.");
        let materialized=executionOptions.materialized||null;
        let ownedMaterialization=false;
        try {
          if(!materialized&&executionOptions.backend) {
            materialized=await graph.materialize({plan,backend:executionOptions.backend,resources:external});
            ownedMaterialization=true;
          }
          return await graph.execute({...executionOptions,plan,resources:external,materialized});
        } finally {
          if(ownedMaterialization)await materialized.release();
        }
      },
      dispose() {
        if(!ownsGraph)throw new Error("This rendering suite does not own its injected Render Graph; remove its passes/resources through the owning graph controller.");
        return graph.dispose();
      }
    });
  } catch(error) {
    for(const passId of registeredPasses.reverse())try{graph.removePass(passId);}catch(_){}
    for(const id of registeredResources.reverse())try{graph.removeResource(id);}catch(_){}
    if(ownsGraph)try{graph.dispose();}catch(_){}
    throw error;
  }
}

export function getPStudioGraphicsRenderingPassOrder() {
  return Object.freeze(PASS_DEFINITIONS.map((item,index)=>Object.freeze({index,id:item.id,feature:item.feature,stageId:item.stageId})));
}
