import { renderPStudioGraphicsSceneFrame } from "./pstudio_graphics_webgpu_scene_renderer.mjs";
import { evaluatePStudioSceneAnimation, evaluatePStudioSceneBindPose } from "./pstudio_graphics_animation_core.mjs";
import { createPStudioGraphicsRenderingSuite } from "./pstudio_graphics_rendering_suite.mjs";
import { PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL, normalizePStudioAtmosphereState } from "./pstudio_graphics_atmosphere.mjs?v=20261202-pgei-sky-palette-v2";

const TEXTURE_USAGE = Object.freeze({ COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 });
const BUFFER_USAGE = Object.freeze({ COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 });
const SHADER_STAGE = Object.freeze({ VERTEX: 1, FRAGMENT: 2 });
const DEPTH_INPUTS = Object.freeze({ "water-depth": new Set([0]), "fog-composite": new Set([1]), "gi-probes": new Set([1]), "volumetric-lighting": new Set([1, 2]) });
const UNFILTERABLE_FLOAT_INPUTS = Object.freeze({ "water-surface": new Set([0, 1, 2, 3, 4]) });
const FINITE = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => {
  const lower = Number(min);
  const upper = Number(max);
  const numeric = Number(value);
  const safe = Number.isFinite(numeric) ? numeric : lower;
  return Math.min(upper, Math.max(lower, safe));
};

function usageFlag(name) {
  const values = globalThis.GPUTextureUsage || TEXTURE_USAGE;
  return values[name] ?? TEXTURE_USAGE[name];
}
function bufferFlag(name) {
  const values = globalThis.GPUBufferUsage || BUFFER_USAGE;
  return values[name] ?? BUFFER_USAGE[name];
}
function textureOf(resource) {
  return resource?.texture || resource?.gpuTexture || (typeof resource?.createView === "function" ? resource : null);
}
function viewOf(resource) {
  if (resource?.view) return resource.view;
  if (resource?.texture?.createView) return resource.texture.createView();
  if (resource?.gpuTexture?.createView) return resource.gpuTexture.createView();
  if (typeof resource?.createView === "function") return resource.createView();
  return resource;
}
function positiveDimensions(resource) {
  const width = Number(resource?.width || resource?.descriptor?.width || 1);
  const height = Number(resource?.height || resource?.descriptor?.height || 1);
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new TypeError("Render Graph GPU resource requires positive integer dimensions.");
  }
  return { width, height };
}
function makeSkyBackgroundParams(frame = {}) {
  const view = frame.view || {};
  const projection = view.projectionMatrix;
  const viewMatrix = view.viewMatrix;
  if ((!Array.isArray(projection) && !ArrayBuffer.isView(projection)) || projection.length !== 16 ||
      (!Array.isArray(viewMatrix) && !ArrayBuffer.isView(viewMatrix)) || viewMatrix.length !== 16 ||
      !Array.from(projection).every(Number.isFinite) || !Array.from(viewMatrix).every(Number.isFinite)) {
    throw new TypeError("PGEI sky-background requires finite viewMatrix and projectionMatrix camera data.");
  }
  const result = new Float32Array(40);
  result.set([projection[0], projection[5], 0, 0], 0);
  // The view matrix is column-major; these transposed basis vectors map camera rays to world space.
  result.set([viewMatrix[0], viewMatrix[4], viewMatrix[8], 0], 4);
  result.set([viewMatrix[1], viewMatrix[5], viewMatrix[9], 0], 8);
  result.set([viewMatrix[2], viewMatrix[6], viewMatrix[10], 0], 12);
  return result;
}

function makeParams(frame = {}) {
  const rawAtmosphere = frame.atmosphere || {};
  const atmosphere = normalizePStudioAtmosphereState(rawAtmosphere);
  const lighting = frame.scene?.lighting || {};
  const hasExplicitSkySun = ['skySunX', 'skySunY', 'skySunZ'].some(key => rawAtmosphere[key] != null);
  // Atmospheric scattering uses the celestial direction, not the downward PBR light direction.
  const fallbackSkySun = Array.isArray(lighting.skySunDirection)
    ? lighting.skySunDirection
    : Array.isArray(lighting.sunDirection)
      ? lighting.sunDirection.map(value => -FINITE(value))
      : atmosphere.sunDirection;
  const sun = hasExplicitSkySun ? atmosphere.sunDirection : fallbackSkySun;
  const skySunIntensity = rawAtmosphere.sunIntensity == null
    ? FINITE(lighting.atmosphereSunIntensity, FINITE(lighting.sunIntensity, atmosphere.sunIntensity))
    : atmosphere.sunIntensity;
  const near = Math.max(0.001, FINITE(frame.view?.near, 0.1));
  const far = Math.max(near + 0.01, FINITE(frame.view?.far, 10000));
  const fogDensity = atmosphere.fogDensity;
  const result = new Float32Array(56);
  // Paired day-scene captures show the independent PBR/IBL path carries more
  // integrated radiance than the legacy Three.js scene. Keep r187's ACES curve
  // identical and compensate that measured energy before the RRT/ODT transform.
  const outputExposure = clamp(FINITE(rawAtmosphere.toneMappingExposure, 1.12) * (0.8 / 1.12), 0.25, 4.0);
  result.set([FINITE(sun[0]), FINITE(sun[1]), FINITE(sun[2]), skySunIntensity], 0);
  result.set([...atmosphere.moonDirection, atmosphere.moonIntensity], 4);
  result.set([...atmosphere.sunColor, atmosphere.turbidity], 8);
  result.set([...atmosphere.moonColor, atmosphere.cloudCoverage], 12);
  result.set([FINITE(frame.cameraHeight, 0), atmosphere.animationTime, atmosphere.cloudDensity, atmosphere.windSpeed], 16);
  result.set([atmosphere.windDirection[0], atmosphere.windDirection[1], near, far], 20);
  result.set([...atmosphere.rayleighColor, fogDensity], 24);
  result.set([...atmosphere.groundColor, atmosphere.skyMieDirectionalG], 28);
  result.set([...atmosphere.horizonColor, atmosphere.skyExposure], 32);
  result.set([atmosphere.skyRayleigh, atmosphere.skyMieCoefficient, atmosphere.sunAngularRadius, outputExposure], 36);
  result.set([...atmosphere.skyTopColor, 1], 40);
  result.set([...atmosphere.skyMidColor, atmosphere.skyPaletteId], 44);
  result.set([...atmosphere.fogColor, atmosphere.fogNear], 48);
  const projection = frame.view?.projectionMatrix;
  const inverseProjectionX = 1 / Math.max(Math.abs(FINITE(projection?.[0], 1)), 0.00001);
  const inverseProjectionY = 1 / Math.max(Math.abs(FINITE(projection?.[5], 1)), 0.00001);
  result.set([atmosphere.fogFar, atmosphere.fogHeightFalloff, inverseProjectionX, inverseProjectionY], 52);
  return result;
}
const FULLSCREEN_VERTEX = `
struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
}
@vertex fn vs_main(@builtin(vertex_index) index: u32) -> VertexOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  var output: VertexOut;
  let position = positions[index];
  output.position = vec4<f32>(position, 0.0, 1.0);
  output.uv = position * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return output;
}`;

function fullscreenFragment(stage, inputCount) {
  const declarations = [];
  for (let index = 0; index < inputCount; index += 1) {
    const depth = DEPTH_INPUTS[stage]?.has(index) === true;
    declarations.push(`@group(0) @binding(${index + 2}) var input${index}: ${depth ? "texture_depth_2d" : "texture_2d<f32>"};`);
  }
  const inputs = declarations.join("\n");
  const sample = index => {
    if (DEPTH_INPUTS[stage]?.has(index)) return `textureLoad(input${index}, vec2<i32>(input.position.xy), 0)`;
    if (UNFILTERABLE_FLOAT_INPUTS[stage]?.has(index)) return `sampleInput${index}(input.uv)`;
    return `textureSample(input${index}, linearSampler, input.uv)`;
  };
  const sampleHelpers = stage === "water-surface"
    ? Array.from({ length: inputCount }, (_, index) => `
      fn sampleInput${index}(uv: vec2<f32>) -> vec4<f32> {
        let dimensions = vec2<i32>(textureDimensions(input${index}));
        let position = uv * vec2<f32>(dimensions) - vec2<f32>(0.5);
        let base = vec2<i32>(floor(position));
        let blend = fract(position);
        let maximum = dimensions - vec2<i32>(1);
        let c00 = textureLoad(input${index}, clamp(base, vec2<i32>(0), maximum), 0);
        let c10 = textureLoad(input${index}, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maximum), 0);
        let c01 = textureLoad(input${index}, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maximum), 0);
        let c11 = textureLoad(input${index}, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maximum), 0);
        return mix(mix(c00, c10, blend.x), mix(c01, c11, blend.x), blend.y);
      }`).join("\n")
    : "";
  let body = "";
  switch (stage) {
    case "sky-atmosphere":
      body = `
        let longitude = (input.uv.x - 0.5) * 6.28318530718;
        let latitude = (0.5 - input.uv.y) * 3.14159265359;
        let direction = normalize(vec3<f32>(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude)));
        let color = pstudioAtmosphereSky(
          direction, params.data[0].xyz, params.data[1].xyz,
          params.data[2].xyz, params.data[3].xyz, params.data[6].xyz,
          params.data[2].xyz, params.data[7].xyz, params.data[8].xyz,
          params.data[10].xyz, params.data[11].xyz, params.data[8].w, params.data[11].w,
          params.data[4].x, params.data[2].w,
          params.data[0].w, params.data[1].w, params.data[4].y,
          params.data[3].w, params.data[4].z, params.data[5].xy,
          params.data[9].x, params.data[9].y, params.data[7].w, params.data[9].z
        );
        return vec4<f32>(color, 1.0);`;
      break;
    case "sky-background":
      body = `
        let ndc = vec2<f32>(input.uv.x * 2.0 - 1.0, 1.0 - input.uv.y * 2.0);
        let viewDirection = normalize(vec3<f32>(
          ndc.x / max(params.data[0].x, 0.00001),
          ndc.y / max(params.data[0].y, 0.00001),
          -1.0
        ));
        let worldDirection = normalize(
          params.data[1].xyz * viewDirection.x +
          params.data[2].xyz * viewDirection.y +
          params.data[3].xyz * viewDirection.z
        );
        let longitude = atan2(worldDirection.z, worldDirection.x);
        let latitude = asin(clamp(worldDirection.y, -1.0, 1.0));
        let environmentUv = vec2<f32>(
          fract(longitude / 6.28318530718 + 0.5),
          clamp(0.5 - latitude / 3.14159265359, 0.001, 0.999)
        );
        return vec4<f32>(textureSample(input0, linearSampler, environmentUv).rgb, 1.0);`;
      break;
    case "ibl-brdf":
      body = `
        let nDotV = clamp(input.uv.x, 0.0001, 1.0);
        let roughness = clamp(input.uv.y, 0.045, 1.0);
        let alpha = roughness * roughness;
        let viewDirection = vec3<f32>(sqrt(max(1.0 - nDotV * nDotV, 0.0)), 0.0, nDotV);
        var integratedA = 0.0;
        var integratedB = 0.0;
        for (var sampleIndex: u32 = 0u; sampleIndex < 64u; sampleIndex += 1u) {
          var bits = sampleIndex;
          bits = (bits << 16u) | (bits >> 16u);
          bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
          bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
          bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
          bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
          let radicalInverse = f32(bits) * 2.3283064365386963e-10;
          let xi = vec2<f32>((f32(sampleIndex) + 0.5) / 64.0, radicalInverse);
          let phi = 6.28318530718 * xi.x;
          let alphaSquared = alpha * alpha;
          let cosTheta = sqrt((1.0 - xi.y) / max(1.0 + (alphaSquared - 1.0) * xi.y, 0.000001));
          let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
          let halfVector = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
          let lightDirection = normalize(2.0 * dot(viewDirection, halfVector) * halfVector - viewDirection);
          let nDotL = max(lightDirection.z, 0.0);
          let nDotH = max(halfVector.z, 0.0);
          let vDotH = max(dot(viewDirection, halfVector), 0.0);
          if (nDotL > 0.0) {
            let k = alpha * 0.5;
            let geometryView = nDotV / max(nDotV * (1.0 - k) + k, 0.000001);
            let geometryLight = nDotL / max(nDotL * (1.0 - k) + k, 0.000001);
            let visibility = (geometryView * geometryLight * vDotH) / max(nDotH * nDotV, 0.000001);
            let fresnel = pow(1.0 - vDotH, 5.0);
            integratedA += (1.0 - fresnel) * visibility;
            integratedB += fresnel * visibility;
          }
        }
        return vec4<f32>(integratedA / 64.0, integratedB / 64.0, 0.0, 1.0);`;
      break;
    case "ibl-diffuse":
      body = `
        let longitude = (input.uv.x - 0.5) * 6.28318530718;
        let latitude = (0.5 - input.uv.y) * 3.14159265359;
        let normal = normalize(vec3<f32>(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude)));
        let up = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(normal.y) > 0.98);
        let tangent = normalize(cross(up, normal));
        let bitangent = normalize(cross(normal, tangent));
        var irradiance = vec3<f32>(0.0);
        for (var sampleIndex: u32 = 0u; sampleIndex < 128u; sampleIndex += 1u) {
          var bits = sampleIndex;
          bits = (bits << 16u) | (bits >> 16u);
          bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
          bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
          bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
          bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
          let xi = vec2<f32>((f32(sampleIndex) + 0.5) / 128.0, f32(bits) * 2.3283064365386963e-10);
          let radius = sqrt(xi.x);
          let phi = 6.28318530718 * xi.y;
          let local = vec3<f32>(radius * cos(phi), radius * sin(phi), sqrt(max(1.0 - xi.x, 0.0)));
          let direction = normalize(tangent * local.x + bitangent * local.y + normal * local.z);
          let sampleLongitude = atan2(direction.z, direction.x) / 6.28318530718 + 0.5;
          let sampleLatitude = 0.5 - asin(clamp(direction.y, -1.0, 1.0)) / 3.14159265359;
          let environmentUv = vec2<f32>(fract(sampleLongitude), clamp(sampleLatitude, 0.001, 0.999));
          irradiance += textureSample(input0, linearSampler, environmentUv).rgb;
        }
        return vec4<f32>(irradiance * (3.14159265359 / 128.0), 1.0);`;
      break;
    case "ibl-prefilter":
      body = `
        let longitude = (input.uv.x - 0.5) * 6.28318530718;
        let latitude = (0.5 - input.uv.y) * 3.14159265359;
        let normal = normalize(vec3<f32>(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude)));
        let viewDirection = normal;
        let up = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(normal.y) > 0.98);
        let tangent = normalize(cross(up, normal));
        let bitangent = normalize(cross(normal, tangent));
        let roughness = clamp(params.data[5].z, 0.045, 1.0);
        let alpha = roughness * roughness;
        let alphaSquared = alpha * alpha;
        var radianceSum = vec3<f32>(0.0);
        var weightSum = 0.0;
        for (var sampleIndex: u32 = 0u; sampleIndex < 128u; sampleIndex += 1u) {
          var bits = sampleIndex;
          bits = (bits << 16u) | (bits >> 16u);
          bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
          bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
          bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
          bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
          let xi = vec2<f32>((f32(sampleIndex) + 0.5) / 128.0, f32(bits) * 2.3283064365386963e-10);
          let phi = 6.28318530718 * xi.x;
          let cosTheta = sqrt((1.0 - xi.y) / max(1.0 + (alphaSquared - 1.0) * xi.y, 0.000001));
          let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
          let halfTangent = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
          let halfVector = normalize(tangent * halfTangent.x + bitangent * halfTangent.y + normal * halfTangent.z);
          let lightDirection = normalize(2.0 * dot(viewDirection, halfVector) * halfVector - viewDirection);
          let nDotL = max(dot(normal, lightDirection), 0.0);
          if (nDotL > 0.0) {
            let sampleLongitude = atan2(lightDirection.z, lightDirection.x) / 6.28318530718 + 0.5;
            let sampleLatitude = 0.5 - asin(clamp(lightDirection.y, -1.0, 1.0)) / 3.14159265359;
            let environmentUv = vec2<f32>(fract(sampleLongitude), clamp(sampleLatitude, 0.001, 0.999));
            radianceSum += textureSampleLevel(input0, linearSampler, environmentUv, 0.0).rgb * nDotL;
            weightSum += nDotL;
          }
        }
        return vec4<f32>(radianceSum / max(weightSum, 0.000001), 1.0);`;
      break;
    case "fog-composite":
      body = `
        let baseColor = ${sample(0)}.rgb;
        let deviceDepth = ${sample(1)};
        // Clear depth belongs to the sky/background and must remain untouched.
        if (deviceDepth >= 0.999999) { return vec4<f32>(baseColor, 1.0); }
        let nearPlane = max(params.data[5].z, 0.001);
        let farPlane = max(params.data[5].w, nearPlane + 0.01);
        let depth = clamp(deviceDepth, 0.0, 1.0);
        let viewDepth = (nearPlane * farPlane) / max(farPlane - depth * (farPlane - nearPlane), 0.0001);
        let ndc = vec2<f32>(input.uv.x * 2.0 - 1.0, 1.0 - input.uv.y * 2.0);
        let rayScale = length(vec3<f32>(ndc.x * params.data[13].z, ndc.y * params.data[13].w, 1.0));
        let distanceToSurface = viewDepth * rayScale;
        let fogNear = max(params.data[12].w, 0.0);
        let fogFar = max(params.data[13].x, fogNear + 0.01);
        let heightDensity = max(params.data[6].w, 0.0) * exp(-max(params.data[4].x, 0.0) * max(params.data[13].y, 0.0));
        let fogDistance = max(distanceToSurface - fogNear, 0.0);
        let distanceGate = smoothstep(fogNear, fogFar, distanceToSurface);
        let transmittance = exp(-heightDensity * fogDistance);
        let fogAmount = clamp((1.0 - transmittance) * distanceGate, 0.0, 1.0);
        return vec4<f32>(mix(baseColor, params.data[12].xyz, fogAmount), 1.0);`;
      break;
    case "water-depth":
      body = `
        let depth = ${sample(0)};
        let nearPlane = max(params.data[5].z, 0.001);
        let farPlane = max(params.data[5].w, nearPlane + 0.01);
        let linearDepth = (nearPlane * farPlane) / max(farPlane - depth * (farPlane - nearPlane), 0.0001);
        return vec4<f32>(linearDepth, 0.0, 0.0, 1.0);`;
      break;
    case "water-surface":
      body = `
        // Sample every implicit-derivative texture before the potentially
        // non-uniform coverage branch. WebGPU forbids textureSample after
        // control flow that depends on a sampled value.
        let waterCoverage = ${sample(4)}.r;
        let opaqueColor = ${sample(0)}.rgb;
        let reflection = ${sample(2)}.rgb;
        let sky = ${sample(3)}.rgb;
        let sceneDepth = ${sample(1)}.r;
        if (waterCoverage <= 0.001) { return vec4<f32>(opaqueColor, 1.0); }
        let dimensions = vec2<i32>(textureDimensions(input1));
        let pixel = vec2<i32>(input.position.xy);
        let left = textureLoad(input1, clamp(pixel + vec2<i32>(-1, 0), vec2<i32>(0), dimensions - vec2<i32>(1)), 0).r;
        let right = textureLoad(input1, clamp(pixel + vec2<i32>(1, 0), vec2<i32>(0), dimensions - vec2<i32>(1)), 0).r;
        let up = textureLoad(input1, clamp(pixel + vec2<i32>(0, -1), vec2<i32>(0), dimensions - vec2<i32>(1)), 0).r;
        let down = textureLoad(input1, clamp(pixel + vec2<i32>(0, 1), vec2<i32>(0), dimensions - vec2<i32>(1)), 0).r;
        let texel = 1.0 / max(vec2<f32>(dimensions), vec2<f32>(1.0));
        let depthGradient = vec2<f32>(right - left, down - up);
        let depthNormal = normalize(vec3<f32>(-depthGradient * 0.015, 1.0));
        let time = params.data[4].y;
        let wind = normalize(select(vec2<f32>(1.0, 0.0), params.data[5].xy, dot(params.data[5].xy, params.data[5].xy) > 0.0001));
        let waveSpeed = max(params.data[4].w, 0.05);
        let waveAmplitude = clamp(params.data[4].x, 0.0, 0.5);
        let broad = sin(dot(input.uv / max(texel, vec2<f32>(0.0001)), wind * 0.035) + time * waveSpeed * 0.72);
        let crossWave = sin(dot(input.uv / max(texel, vec2<f32>(0.0001)), vec2<f32>(-wind.y, wind.x) * 0.071) - time * waveSpeed * 1.13);
        let micro = sin(dot(input.uv / max(texel, vec2<f32>(0.0001)), wind * 0.19 + vec2<f32>(0.037, -0.061)) + time * waveSpeed * 2.7);
        let rippleNormal = vec2<f32>(cos(broad + time) * wind.x + cos(micro) * (wind.x + 0.2), cos(crossWave) * wind.y + sin(micro) * (wind.y - 0.2));
        let normal = normalize(vec3<f32>(depthNormal.xy + rippleNormal * waveAmplitude * 0.018, max(depthNormal.z, 0.1)));
        let viewCosine = clamp(normal.z, 0.0, 1.0);
        let ior = clamp(params.data[4].z, 1.01, 2.5);
        let f0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
        let reflectivity = clamp(params.data[7].x, 0.0, 1.0);
        let fresnel = (f0 + (1.0 - f0) * pow(1.0 - viewCosine, 5.0)) * reflectivity;
        let refractionScale = max(params.data[5].z, 0.0);
        let refractedUv = clamp(input.uv + normal.xy * texel * refractionScale * (1.0 - viewCosine), vec2<f32>(0.001), vec2<f32>(0.999));
        let refracted = sampleInput0(refractedUv).rgb;
        let absorption = exp(-max(params.data[6].rgb, vec3<f32>(0.0)) * max(sceneDepth, 0.0) * max(params.data[5].w, 0.0));
        let scattering = mix(vec3<f32>(0.015, 0.12, 0.16), sky, 0.18);
        let transmitted = refracted * absorption + scattering * (vec3<f32>(1.0) - absorption);
        let shoreline = smoothstep(max(0.0001, params.data[6].w * 0.2), max(0.0002, params.data[6].w), length(depthGradient));
        let crest = clamp((broad * 0.5 + crossWave * 0.35 + 0.5) * waveAmplitude, 0.0, 1.0);
        let foam = clamp((shoreline * 0.65 + crest * 0.35) * max(params.data[4].x, 0.0), 0.0, 1.0);
        let color = mix(transmitted, reflection + sky * (0.015 * fresnel), fresnel);
        return vec4<f32>(mix(max(color, vec3<f32>(0.0)), vec3<f32>(0.86, 0.9, 0.92), foam * 0.72), 1.0);`;
      break;
    case "gi-probes":
      body = `
        let dimensions = vec2<f32>(textureDimensions(input0));
        let texel = 1.0 / max(dimensions, vec2<f32>(1.0));
        let depthDimensions = vec2<i32>(textureDimensions(input1));
        let depthMaximum = max(depthDimensions - vec2<i32>(1), vec2<i32>(0));
        let centerPixel = clamp(vec2<i32>(input.position.xy), vec2<i32>(0), depthMaximum);
        let centerDepth = textureLoad(input1, centerPixel, 0);
        let radius = i32(clamp(params.data[5].z, 1.0, 4.0));
        let depthFalloff = max(params.data[5].x, 0.0001);
        var irradiance = vec3<f32>(0.0);
        var totalWeight = 0.0;
        for (var y: i32 = -4; y <= 4; y += 1) {
          for (var x: i32 = -4; x <= 4; x += 1) {
            if (abs(x) > radius || abs(y) > radius) { continue; }
            let offset = vec2<f32>(f32(x), f32(y));
            let samplePixel = clamp(centerPixel + vec2<i32>(x, y), vec2<i32>(0), depthMaximum);
            let sampleUv = clamp((vec2<f32>(samplePixel) + vec2<f32>(0.5)) * texel, vec2<f32>(0.001), vec2<f32>(0.999));
            let neighborDepth = textureLoad(input1, samplePixel, 0);
            let spatialWeight = exp(-dot(offset, offset) / max(f32(radius * radius), 1.0));
            let depthWeight = exp(-abs(neighborDepth - centerDepth) * depthFalloff);
            let weight = spatialWeight * depthWeight;
            irradiance += textureSample(input0, linearSampler, sampleUv).rgb * weight;
            totalWeight += weight;
          }
        }
        let localBounce = irradiance / max(totalWeight, 0.000001);
        let sky = textureSample(input2, linearSampler, input.uv).rgb;
        let distanceGate = 1.0 - exp(-max(centerDepth, 0.0) * max(params.data[5].w, 0.0));
        let energy = clamp(params.data[5].y, 0.0, 0.35);
        let indirect = (localBounce * 0.72 + sky * 0.28) * energy * distanceGate;
        return vec4<f32>(max(indirect, vec3<f32>(0.0)), 1.0);`;
      break;
    case "volumetric-lighting":
      body = `
        let base = ${sample(0)}.rgb;
        let depth = ${sample(1)};
        let shadow = ${sample(2)};
        let sky = ${sample(3)}.rgb;
        var transmittance = 1.0;
        var scatter = vec3<f32>(0.0);
        for (var step: u32 = 0u; step < 8u; step += 1u) {
          let t = (f32(step) + 0.5) / 8.0;
          let extinction = exp(-max(params.data[6].w, 0.00001) * max(depth, 0.0) * t * 0.001);
          let visibility = smoothstep(0.0, 1.0, shadow + 0.02);
          scatter += sky * (1.0 - extinction) * transmittance * visibility * 0.018;
          transmittance *= extinction;
        }
        return vec4<f32>(base + scatter, 1.0);`;
      break;
    case "post-processing":
      body = `
        let water = ${sample(0)}.rgb;
        let gi = ${sample(1)}.rgb;
        let volume = ${sample(2)}.rgb;
        return vec4<f32>(max(water + gi * 0.12 + volume * 0.75, vec3<f32>(0.0)), 1.0);`;
      break;
    case "tone-map-present":
      body = `
        // Match Three.js r187 ACESFilmicToneMapping, including its RRT/ODT
        // color-space matrices and the renderer's exposure / 0.6 scale.
        let exposed = max(${sample(0)}.rgb * (max(params.data[9].w, 0.0) / 0.6), vec3<f32>(0.0));
        let acesInput = mat3x3<f32>(
          vec3<f32>(0.59719, 0.07600, 0.02840),
          vec3<f32>(0.35458, 0.90834, 0.13383),
          vec3<f32>(0.04823, 0.01566, 0.83777)
        );
        let acesOutput = mat3x3<f32>(
          vec3<f32>(1.60475, -0.10208, -0.00327),
          vec3<f32>(-0.53108, 1.10813, -0.07276),
          vec3<f32>(-0.07367, -0.00605, 1.07602)
        );
        let acesColor = acesInput * exposed;
        let numerator = acesColor * (acesColor + vec3<f32>(0.0245786)) - vec3<f32>(0.000090537);
        let denominator = acesColor * (acesColor * 0.983729 + vec3<f32>(0.4329510)) + vec3<f32>(0.238081);
        let mapped = clamp(acesOutput * (numerator / max(denominator, vec3<f32>(0.000001))), vec3<f32>(0.0), vec3<f32>(1.0));
        let srgb = select(1.055 * pow(mapped, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055), mapped * 12.92, mapped <= vec3<f32>(0.0031308));
        return vec4<f32>(srgb, 1.0);`;
      break;
    default:
      throw new TypeError("Unknown PStudio WebGPU full-screen render stage: " + stage);
  }
  const atmosphere = stage === "sky-atmosphere" ? PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL : "";
  return `
    ${atmosphere}
    struct PassParams { data: array<vec4<f32>, 14> };
    @group(0) @binding(0) var<uniform> params: PassParams;
    @group(0) @binding(1) var linearSampler: sampler;
    ${inputs}
    ${sampleHelpers}
    ${FULLSCREEN_VERTEX}
    @fragment fn fs_main(input: VertexOut) -> @location(0) vec4<f32> {
      ${body}
    }
  `;
}

function createBuffer(device, data, usage, label) {
  const buffer = device.createBuffer({ label, size: Math.max(4, (data.byteLength + 3) & ~3), usage: usage | bufferFlag("COPY_DST") });
  device.queue.writeBuffer(buffer, 0, data);
  return buffer;
}
function resourceIds(context) {
  const ids = context.resourceIds;
  if (!ids) throw new Error("PStudio Render Graph stage requires suite resource ids.");
  return ids;
}

/**
 * Creates real WebGPU resource allocation and stage executors for the PStudio visual
 * Render Graph. Shadow/depth/opaque/reflection passes rasterize the supplied PStudio
 * scene. Full-screen atmosphere, IBL prefilter, water composition, GI, volumetrics
 * and post-processing passes create pipelines, bind actual graph textures, draw and
 * submit GPU command buffers. No Three.js renderer is used.
 *
 * Required frame inputs:
 *   scene: PStudio-owned scene asset
 *   view.viewProjectionMatrix (depth/opaque)
 *   shadowViewProjection (shadow map)
 *   reflectionViewProjection (planar reflection)
 *   outputSurface: GPUTextureView (supplied to suite.execute)
 */
export function createPStudioWebGPURenderGraphExecutor(options = {}) {
  const device = options.device || options.api?.device;
  if (!device?.createTexture || !device?.createShaderModule || !device?.createRenderPipeline ||
      !device?.createBindGroupLayout || !device?.createPipelineLayout || !device?.createCommandEncoder) {
    throw new TypeError("PStudio WebGPU Render Graph executor requires a live WebGPU device.");
  }
  const api = options.api || {};
  const inputFrame = options.frame || {};
  let frame = { ...inputFrame };
  let scene = null;
  let disposed = false;
  function setFrame(nextFrame = {}) {
    if (disposed) throw new Error("PStudio WebGPU Render Graph executor is disposed.");
    Object.assign(frame, nextFrame);
    const sourceScene = frame.scene || options.sceneAsset;
    if (sourceScene?.kind !== "pstudio-graphics-scene-asset") throw new TypeError("A PStudio-owned scene asset is required for the geometry passes.");
    const animation = frame.animation || (frame.animationClipId ? {
      clipId: frame.animationClipId, timeSeconds: frame.timeSeconds ?? 0,
      loop: frame.animationLoop === true
    } : null);
    scene = sourceScene;
    if (animation?.clipId) {
      scene = evaluatePStudioSceneAnimation(sourceScene, animation.clipId, animation.timeSeconds ?? frame.timeSeconds ?? 0, { loop: animation.loop === true });
    } else {
      const geometryById = new Map(sourceScene.geometries.map(geometry => [geometry.id, geometry]));
      const needsDeformation = sourceScene.entities.some(entity => {
        const geometry = geometryById.get(entity.geometryId);
        return entity.visible && (!!entity.skinId || !!geometry?.morphTargets?.length);
      });
      if (needsDeformation) scene = evaluatePStudioSceneBindPose(sourceScene);
    }
    frame.scene = scene;
    frame.animation = null;
    frame.animationClipId = null;
    return frame;
  }
  setFrame(frame);
  const sceneRendererState = options.sceneRendererState || {};
  const fullscreenCache = new Map();
  const depthCache = { geometry: new Map(), transforms: new Map(), pipelines: new Map() };
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const nearestSampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
  const environmentSampler = device.createSampler({
    magFilter: "linear", minFilter: "linear",
    addressModeU: "repeat", addressModeV: "clamp-to-edge"
  });

  const backend = Object.freeze({
    async createResource(descriptor) {
      if (descriptor.imported || descriptor.lifetime === "external" || descriptor.type === "surface") {
        throw new Error("External surface resources must be supplied by the caller: " + descriptor.id);
      }
      const width = positiveDimension(descriptor.width || 1);
      const height = positiveDimension(descriptor.height || 1);
      const maxMipLevels = Math.floor(Math.log2(Math.max(width, height))) + 1;
      const mipLevelCount = Math.max(1, Math.min(maxMipLevels, Math.floor(Number(descriptor.mipLevelCount) || 1)));
      const isDepth = String(descriptor.format || "").startsWith("depth");
      let usage = usageFlag("RENDER_ATTACHMENT") | usageFlag("TEXTURE_BINDING") | usageFlag("COPY_SRC") | usageFlag("COPY_DST");
      if (!isDepth && (descriptor.usage || []).includes("storage-write")) usage |= usageFlag("STORAGE_BINDING");
      const texture = device.createTexture({
        label: "PStudio Render Graph " + descriptor.id,
        size: [width, height, 1], mipLevelCount,
        format: descriptor.format || (isDepth ? "depth32float" : "rgba16float"), usage
      });
      return Object.freeze({ texture, view: texture.createView(), width, height, format: descriptor.format, mipLevelCount, descriptor });
    },
    async destroyResource(resource) { try { textureOf(resource)?.destroy?.(); } catch (_) {} },
    async barrier() { /* WebGPU tracks resource transitions at the API level. */ },
    async beginGraph() {},
    async endGraph() {},
    async beginPass() {},
    async endPass() {},
    async abortPass() {},
    async abortGraph() {}
  });

  function positiveDimension(value) {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) throw new RangeError("Render Graph texture dimensions must be positive integers.");
    return n;
  }
  function getResource(context, name) {
    const id = resourceIds(context)[name];
    const value = context.resources[id];
    if (value == null) throw new Error("PStudio Render Graph resource is not materialized: " + name);
    return value;
  }
  function makeFullscreenPipeline(stage, targetFormat, inputNames) {
    const depthSlots = DEPTH_INPUTS[stage] || new Set();
    const layoutEntries = [
      { binding: 0, visibility: SHADER_STAGE.FRAGMENT, buffer: { type: "uniform", minBindingSize: 224 } },
      { binding: 1, visibility: SHADER_STAGE.FRAGMENT, sampler: { type: stage === "water-surface" ? "non-filtering" : "filtering" } },
      ...inputNames.map((_, index) => ({
        binding: index + 2, visibility: SHADER_STAGE.FRAGMENT,
        texture: { sampleType: depthSlots.has(index) ? "depth" : UNFILTERABLE_FLOAT_INPUTS[stage]?.has(index) ? "unfilterable-float" : "float", viewDimension: "2d", multisampled: false }
      }))
    ];
    const key = stage + "|" + targetFormat + "|" + inputNames.length;
    if (fullscreenCache.has(key)) return fullscreenCache.get(key);
    const layout = device.createBindGroupLayout({ label: "PStudio " + stage + " Bind Group", entries: layoutEntries });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const module = device.createShaderModule({ label: "PStudio " + stage + " WGSL", code: fullscreenFragment(stage, inputNames.length) });
    const pipeline = device.createRenderPipeline({
      label: "PStudio " + stage + " Pipeline",
      layout: pipelineLayout,
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: "fs_main", targets: [{ format: targetFormat }] },
      primitive: { topology: "triangle-list" }
    });
    const parameterBuffer = device.createBuffer({
      label: "PStudio " + stage + " Parameters", size: 224,
      usage: bufferFlag("UNIFORM") | bufferFlag("COPY_DST")
    });
    const cached = { layout, pipeline, parameterBuffer, inputNames, depthSlots };
    fullscreenCache.set(key, cached);
    return cached;
  }
  function parametersFor(stage) {
    if (stage === "sky-background") return makeSkyBackgroundParams(frame);
    const data = makeParams(frame);
    if (stage === "ibl-prefilter") data[22] = clamp(FINITE(frame.iblRoughness, 0.35), 0.045, 1.0);
    if (stage === "gi-probes") {
      data[20] = Math.max(0.0001, FINITE(frame.gi?.depthFalloff, 4.0));
      data[21] = clamp(FINITE(frame.gi?.screenEnergy, 0.12), 0, 0.35);
      data[22] = clamp(FINITE(frame.gi?.screenRadius, 2), 1, 4);
      data[23] = Math.max(0, FINITE(frame.gi?.depthScale, 0.001));
    }
    if (stage === "water-surface") {
      const water = frame.water || frame.scene?.water || {};
      const absorption = Array.isArray(water.absorption) ? water.absorption : [0.08, 0.035, 0.018];
      const wind = Array.isArray(water.windDirection) ? water.windDirection : frame.atmosphere?.windDirection || [1, 0];
      data[16] = clamp(Number(water.waveAmplitude ?? 0.08), 0, 0.5);
      data[18] = clamp(Number(water.ior ?? 1.333), 1.01, 2.5);
      data[19] = Math.max(0.05, FINITE(water.waveSpeed, 1));
      data[20] = FINITE(wind[0], 1);
      data[21] = FINITE(wind[1], 0);
      data[22] = Math.max(0, FINITE(water.refractionScale, 1.5));
      data[23] = Math.max(0, FINITE(water.thicknessScale, 0.002));
      data[24] = Math.max(0, FINITE(absorption[0], 0.08));
      data[25] = Math.max(0, FINITE(absorption[1], 0.035));
      data[26] = Math.max(0, FINITE(absorption[2], 0.018));
      data[27] = Math.max(0.0001, FINITE(water.foamDepth, 0.05));
      data[28] = clamp(Number(water.reflectivity ?? 0.96), 0, 1);
    }
    if (stage === "volumetric-lighting") data[27] = Math.max(0.00001, FINITE(frame.atmosphere?.fogDensity, 0.001));
    return data;
  }
  function executeFullscreen(stage, inputNames, outputName) {
    return async context => {
      if (disposed) throw new Error("PStudio WebGPU Render Graph executor is disposed.");
      const outputResource = getResource(context, outputName);
      const outputTexture = textureOf(outputResource);
      const mipCount = stage === "ibl-prefilter"
        ? Math.max(1, Math.min(5, Number(outputResource.mipLevelCount || outputResource.descriptor?.mipLevelCount || 1)))
        : 1;
      if (mipCount > 1 && typeof outputTexture?.createView !== "function") {
        throw new TypeError("GGX IBL prefilter requires a mipmapped GPU texture resource.");
      }
      const outputFormat = outputResource.format || outputResource.descriptor?.format || (outputName === "outputSurface" ? options.outputFormat || "bgra8unorm" : "rgba16float");
      const pipeline = makeFullscreenPipeline(stage, outputFormat, inputNames);
      const inputViews = inputNames.map(name => viewOf(getResource(context, name)));
      const encoder = device.createCommandEncoder({ label: "PStudio Render Graph " + stage });
      for (let mipLevel = 0; mipLevel < mipCount; mipLevel += 1) {
        let parameterBuffer = pipeline.parameterBuffer;
        if (mipLevel > 0) {
          pipeline.mipParameterBuffers ||= [];
          parameterBuffer = pipeline.mipParameterBuffers[mipLevel - 1];
          if (!parameterBuffer) {
            parameterBuffer = device.createBuffer({
              label: "PStudio Render Graph " + stage + " Mip " + mipLevel + " Parameters",
              size: 224,
              usage: bufferFlag("UNIFORM") | bufferFlag("COPY_DST")
            });
            pipeline.mipParameterBuffers[mipLevel - 1] = parameterBuffer;
          }
        }
        const params = parametersFor(stage);
        if (stage === "ibl-prefilter") {
          params[22] = mipCount > 1
            ? Math.max(0.045, mipLevel / Math.max(1, mipCount - 1))
            : clamp(FINITE(frame.iblRoughness, 0.35), 0.045, 1.0);
        }
        device.queue.writeBuffer(parameterBuffer, 0, params);
        const entries = [
          { binding: 0, resource: { buffer: parameterBuffer, offset: 0, size: 224 } },
          { binding: 1, resource: stage === "water-surface" ? nearestSampler : stage === "ibl-diffuse" || stage === "ibl-prefilter" || stage === "sky-background" ? environmentSampler : sampler }
        ];
        inputViews.forEach((view, index) => entries.push({ binding: index + 2, resource: view }));
        const bindGroup = device.createBindGroup({ layout: pipeline.layout, entries });
        const outputView = mipCount > 1
          ? outputTexture.createView({ baseMipLevel: mipLevel, mipLevelCount: 1 })
          : viewOf(outputResource);
        const pass = encoder.beginRenderPass({
          label: "PStudio Render Graph " + stage + (mipCount > 1 ? " Mip " + mipLevel : ""),
          colorAttachments: [{
            view: outputView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear", storeOp: "store"
          }]
        });
        pass.setPipeline(pipeline.pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3, 1, 0, 0);
        pass.end();
      }
      if (stage === "tone-map-present" && frame.readbackRequest) {
        const readback = frame.readbackRequest;
        // Prefer the exact GPUTexture whose createView() was supplied as this
        // frame's outputSurface. Re-acquiring the canvas texture here can read a
        // different presentation image from the one rendered by this graph.
        const surfaceTexture = frame.outputSurfaceTexture || api.getCurrentSurfaceTexture?.();
        if (!surfaceTexture || typeof encoder.copyTextureToBuffer !== "function") {
          throw new Error("PGEI Render Graph readback requires the active WebGPU surface texture.");
        }
        if (!readback.buffer || readback.bytesPerRow % 256 !== 0 ||
            readback.bytesPerRow < readback.width * 4 ||
            readback.width !== Number(api.canvas?.width) ||
            readback.height !== Number(api.canvas?.height)) {
          throw new TypeError("PGEI Render Graph readback request has an invalid extent or row pitch.");
        }
        encoder.copyTextureToBuffer(
          { texture: surfaceTexture },
          { buffer: readback.buffer, offset: 0, bytesPerRow: readback.bytesPerRow, rowsPerImage: readback.height },
          { width: readback.width, height: readback.height, depthOrArrayLayers: 1 }
        );
      }
      device.queue.submit([encoder.finish()]);
      return Object.freeze({ executed: true, stage, drawCount: mipCount, inputCount: inputNames.length });
    };
  }

  function ensureDepthPipeline(depthFormat) {
    if (depthCache.pipelines.has(depthFormat)) return depthCache.pipelines.get(depthFormat);
    const code = `
      struct Frame { viewProjection: mat4x4<f32> };
      @group(0) @binding(0) var<uniform> frame: Frame;
      struct VertexIn {
        @location(0) position: vec3<f32>,
        @location(1) model0: vec4<f32>,
        @location(2) model1: vec4<f32>,
        @location(3) model2: vec4<f32>,
        @location(4) model3: vec4<f32>
      };
      @vertex fn vs_main(input: VertexIn) -> @builtin(position) vec4<f32> {
        let model = mat4x4<f32>(input.model0, input.model1, input.model2, input.model3);
        return frame.viewProjection * model * vec4<f32>(input.position, 1.0);
      }`;
    const module = device.createShaderModule({ label: "PStudio Scene Depth WGSL", code });
    const layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: SHADER_STAGE.VERTEX, buffer: { type: "uniform", minBindingSize: 64 } }]
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const pipeline = device.createRenderPipeline({
      label: "PStudio Scene Depth Pipeline " + depthFormat,
      layout: pipelineLayout,
      vertex: {
        module, entryPoint: "vs_main",
        buffers: [
          { arrayStride: 12, stepMode: "vertex", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
          { arrayStride: 64, stepMode: "instance", attributes: [
            { shaderLocation: 1, offset: 0, format: "float32x4" },
            { shaderLocation: 2, offset: 16, format: "float32x4" },
            { shaderLocation: 3, offset: 32, format: "float32x4" },
            { shaderLocation: 4, offset: 48, format: "float32x4" }
          ] }
        ]
      },
      primitive: { topology: "triangle-list", frontFace: "ccw", cullMode: "back" },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" }
    });
    const frameBuffer = device.createBuffer({ size: 64, usage: bufferFlag("UNIFORM") | bufferFlag("COPY_DST") });
    const bindGroup = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: frameBuffer, offset: 0, size: 64 } }] });
    const record = { pipeline, frameBuffer, bindGroup };
    depthCache.pipelines.set(depthFormat, record);
    return record;
  }
  function ensureDepthGeometry(geometry) {
    const cached = depthCache.geometry.get(geometry.id);
    if (cached && cached.revision === geometry.revision) return cached;
    if (cached) {
      try { cached.vertexBuffer.destroy(); cached.indexBuffer?.destroy(); } catch (_) {}
    }
    const positions = Float32Array.from(geometry.positions || [], Number);
    if (!positions.length || positions.length % 3 || !positions.every(Number.isFinite)) throw new TypeError("Depth pass geometry positions are invalid: " + geometry.id);
    const vertexBuffer = createBuffer(device, positions, bufferFlag("VERTEX"), "PStudio Depth Vertices " + geometry.id);
    const indices = geometry.indices ? (geometry.indices instanceof Uint32Array ? geometry.indices : Uint16Array.from(geometry.indices)) : null;
    const indexBuffer = indices ? createBuffer(device, indices, bufferFlag("INDEX"), "PStudio Depth Indices " + geometry.id) : null;
    const value = { revision: geometry.revision, vertexBuffer, indexBuffer, indexCount: indices?.length || 0, vertexCount: positions.length / 3, indexFormat: indices instanceof Uint32Array ? "uint32" : "uint16" };
    depthCache.geometry.set(geometry.id, value);
    return value;
  }
  function ensureDepthTransform(entity) {
    let buffer = depthCache.transforms.get(entity.id);
    if (!buffer) {
      buffer = device.createBuffer({ label: "PStudio Depth Transform " + entity.id, size: 64, usage: bufferFlag("VERTEX") | bufferFlag("COPY_DST") });
      depthCache.transforms.set(entity.id, buffer);
    }
    const matrix = Float32Array.from(entity.matrixWorld);
    if (matrix.length !== 16 || !matrix.every(Number.isFinite)) throw new TypeError("Depth pass entity matrix is invalid: " + entity.id);
    device.queue.writeBuffer(buffer, 0, matrix);
    return buffer;
  }
  async function renderDepthScene(context, resourceName, viewProjection, castShadowOnly = false) {
    if (!viewProjection || viewProjection.length !== 16) {
      throw new TypeError((castShadowOnly ? "Shadow" : "Depth") + " pass requires an explicit 16-value viewProjection matrix.");
    }
    const target = getResource(context, resourceName), depthView = viewOf(target);
    const depthFormat = target.format || target.descriptor?.format || "depth32float";
    const pipeline = ensureDepthPipeline(depthFormat);
    device.queue.writeBuffer(pipeline.frameBuffer, 0, Float32Array.from(viewProjection));
    const encoder = device.createCommandEncoder({ label: "PStudio " + resourceName + " Geometry Pass" });
    const pass = encoder.beginRenderPass({
      label: "PStudio " + resourceName + " Geometry Pass",
      colorAttachments: [],
      depthStencilAttachment: { view: depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" }
    });
    pass.setPipeline(pipeline.pipeline);
    pass.setBindGroup(0, pipeline.bindGroup);
    let depthScene = scene;
    const animation = frame.animation || (frame.animationClipId ? {
      clipId: frame.animationClipId,
      timeSeconds: frame.timeSeconds ?? 0,
      loop: frame.animationLoop === true
    } : null);
    if (animation?.clipId) {
      depthScene = evaluatePStudioSceneAnimation(
        scene, animation.clipId, animation.timeSeconds ?? frame.timeSeconds ?? 0,
        { loop: animation.loop === true, gpuSkinning: false }
      );
    } else {
      const sourceGeometryMap = new Map((scene.geometries || []).map(item => [item.id, item]));
      const requiresBindPose = scene.entities?.some(entity => {
        if (!entity.visible) return false;
        const geometry = sourceGeometryMap.get(entity.geometryId);
        return !!entity.skinId || !!entity.morphWeights?.length || !!geometry?.morphTargets?.length;
      });
      if (requiresBindPose) depthScene = evaluatePStudioSceneBindPose(scene, { gpuSkinning: false });
    }
    const geometryMap = new Map(depthScene.geometries.map(item => [item.id, item]));
    const activeGeometryIds = new Set();
    const activeEntityIds = new Set();
    for (const entity of depthScene.entities) {
      if (!entity.visible || (castShadowOnly && entity.castShadow !== true)) continue;
      if (entity.skinId || entity.morphWeights?.length) throw new Error("Depth pass CPU deformation did not resolve skin or morph streams: " + entity.id);
      const geometry = geometryMap.get(entity.geometryId);
      if (!geometry) throw new Error("Depth pass geometry is missing: " + entity.geometryId);
      activeGeometryIds.add(geometry.id);
      activeEntityIds.add(entity.id);
      const gpu = ensureDepthGeometry(geometry);
      pass.setVertexBuffer(0, gpu.vertexBuffer);
      pass.setVertexBuffer(1, ensureDepthTransform(entity));
      if (gpu.indexBuffer) {
        pass.setIndexBuffer(gpu.indexBuffer, gpu.indexFormat);
        pass.drawIndexed(gpu.indexCount, 1, 0, 0, 0);
      } else pass.draw(gpu.vertexCount, 1, 0, 0);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    // The shadow-only pass runs before the full depth prepass. Prune only after
    // the full pass so non-shadow-casting entities can still reuse their buffers.
    if (!castShadowOnly) {
      for (const [id, cached] of depthCache.geometry) {
        if (activeGeometryIds.has(id)) continue;
        try { cached.vertexBuffer.destroy(); cached.indexBuffer?.destroy(); } catch (_) {}
        depthCache.geometry.delete(id);
      }
      for (const [id, buffer] of depthCache.transforms) {
        if (activeEntityIds.has(id)) continue;
        try { buffer.destroy(); } catch (_) {}
        depthCache.transforms.delete(id);
      }
    }
    return Object.freeze({ executed: true, stage: resourceName, depthDraws: depthScene.entities.filter(item => item.visible && (!castShadowOnly || item.castShadow)).length });
  }

  function measurePGEIPass(stageId, callback) {
    const sample = frame.pvcsFrame;
    const profiler = sample?.profiler;
    if (sample?.enabled !== true || profiler?.isMonitoringEnabled?.() !== true) return callback();
    const startedAt = globalThis.performance?.now?.() ?? Date.now();
    const record = () => {
      if (profiler.isMonitoringEnabled?.() !== true ||
          sample.generation !== profiler.getMonitoringGeneration?.()) return;
      const elapsed = Math.max(0, (globalThis.performance?.now?.() ?? Date.now()) - startedAt);
      profiler.recordStage?.(stageId, elapsed, { context: sample.context });
    };
    try {
      const result = callback();
      if (result && typeof result.then === "function") return result.finally(record);
      record();
      return result;
    } catch (error) {
      record();
      throw error;
    }
  }

  const rawHandlers = Object.freeze({
    "shadow-map": context => renderDepthScene(context, "shadowDepth", frame.shadowViewProjection, true),
    "sky-atmosphere": executeFullscreen("sky-atmosphere", [], "skyRadiance"),
    "sky-background": executeFullscreen("sky-background", ["skyRadiance"], "skyBackground"),
    "ibl-diffuse": executeFullscreen("ibl-diffuse", ["skyRadiance"], "iblDiffuse"),
    "ibl-prefilter": executeFullscreen("ibl-prefilter", ["skyRadiance"], "iblSpecular"),
    "ibl-brdf": executeFullscreen("ibl-brdf", [], "iblBrdfLut"),
    "depth-prepass": context => renderDepthScene(context, "sceneDepth", frame.view?.viewProjectionMatrix || frame.view?.viewProjection, false),
    "opaque-forward": async context => {
      const ids = resourceIds(context);
      const color = context.resources[ids.opaqueHdr], depth = context.resources[ids.sceneDepth];
      const sky = context.resources[ids.skyBackground];
      const shadowDepth = context.resources[ids.shadowDepth];
      const ibl = context.resources[ids.iblSpecular];
      const brdfLut = context.resources[ids.iblBrdfLut];
      let skyBackgroundReady = false;
      if (sky && color && typeof device.createCommandEncoder === "function") {
        const backgroundEncoder = device.createCommandEncoder({ label: "PStudio Sky Background Composite" });
        if (typeof backgroundEncoder.copyTextureToTexture === "function") {
          backgroundEncoder.copyTextureToTexture(
            { texture: textureOf(sky) },
            { texture: textureOf(color) },
            { width: color.width, height: color.height, depthOrArrayLayers: 1 }
          );
          device.queue.submit([backgroundEncoder.finish()]);
          skyBackgroundReady = true;
        }
      }
      return renderPStudioGraphicsSceneFrame({
        ...frame, scene,
        // PVCS captures the final tone-mapped presentation surface. The opaque HDR
        // target is an intermediate texture and must never consume the surface readback.
        readbackRequest: null,
        renderTarget: {
          colorView: viewOf(color), colorFormat: color.format || color.descriptor?.format || "rgba16float",
          depthView: frame.features?.depth === false ? undefined : viewOf(depth), depthFormat: depth?.format || depth?.descriptor?.format || "depth32float",
          shadowView: frame.features?.shadows === false ? undefined : shadowDepth ? viewOf(shadowDepth) : undefined,
          shadowViewProjection: frame.shadowViewProjection,
          iblView: viewOf(ibl), iblMaxMipLevel: Math.max(0, Number(ibl?.mipLevelCount || ibl?.descriptor?.mipLevelCount || 1) - 1),
          iblDiffuseView: context.resources[ids.iblDiffuse] ? viewOf(context.resources[ids.iblDiffuse]) : undefined,
          brdfLutView: brdfLut ? viewOf(brdfLut) : undefined,
          width: color.width, height: color.height,
          loadOp: skyBackgroundReady ? "load" : "clear", depthLoadOp: frame.features?.depth === false ? "clear" : "load", linearOutput: true
        }
      }, {
        ...api, device, canvas: { width: color.width, height: color.height },
        getCapabilities: () => ({ format: color.format || color.descriptor?.format || "rgba16float" }),
        getCurrentSurfaceView: () => viewOf(color)
      }, sceneRendererState);
    },
    "water-mask": async context => {
      const ids = resourceIds(context);
      const color = context.resources[ids.waterMask], depth = context.resources[ids.waterMaskDepth];
      if (frame.waterScene?.kind === "pstudio-graphics-scene-asset" && frame.waterScene.entities?.length) {
        return renderPStudioGraphicsSceneFrame({
          ...frame, scene: frame.waterScene, animation: null, readbackRequest: null,
          renderTarget: {
            colorView: viewOf(color), colorFormat: color.format || color.descriptor?.format || "rgba16float",
            depthView: viewOf(depth), depthFormat: depth.format || depth.descriptor?.format || "depth32float",
            width: color.width, height: color.height, loadOp: "clear", depthLoadOp: "clear", linearOutput: true
          }
        }, {
          ...api, device, canvas: { width: color.width, height: color.height },
          getCapabilities: () => ({ format: color.format || color.descriptor?.format || "rgba16float" }),
          getCurrentSurfaceView: () => viewOf(color)
        }, sceneRendererState);
      }
      const encoder = device.createCommandEncoder({ label: "PStudio Water Mask Clear" });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: viewOf(color), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
        depthStencilAttachment: { view: viewOf(depth), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" }
      });
      pass.end();
      device.queue.submit([encoder.finish()]);
      return Object.freeze({ executed: true, stage: "water-mask", drawCount: 0 });
    },
    "fog-composite": context => {
      const source = context.features.opaque ? "opaqueHdr" : "skyBackground";
      return executeFullscreen("fog-composite", [source, "sceneDepth"], "fogHdr")(context);
    },
    "water-depth": executeFullscreen("water-depth", ["sceneDepth"], "waterLinearDepth"),
    "mirror-reflection": async context => {
      const ids = resourceIds(context);
      const color = context.resources[ids.mirrorReflection], depth = context.resources[ids.mirrorDepth];
      if (!frame.waterScene || !frame.reflectionViewProjection) {
        const encoder = device.createCommandEncoder({ label: "PStudio Water Reflection Clear" });
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: viewOf(color), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
          depthStencilAttachment: { view: viewOf(depth), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" }
        });
        pass.end();
        device.queue.submit([encoder.finish()]);
        return Object.freeze({ executed: true, stage: "mirror-reflection", drawCount: 0 });
      }
      const shadowDepth = context.resources[ids.shadowDepth];
      const ibl = context.resources[ids.iblSpecular];
      const brdfLut = context.resources[ids.iblBrdfLut];
      if (!frame.reflectionView?.viewMatrix || !frame.reflectionView?.projectionMatrix) {
        throw new TypeError("Planar water reflection requires the full reflected camera view.");
      }
      const previousView = frame.view;
      try {
        frame.view = frame.reflectionView;
        await executeFullscreen("sky-background", ["skyRadiance"], "mirrorReflection")(context);
      } finally {
        frame.view = previousView;
      }
      return renderPStudioGraphicsSceneFrame({
        ...frame,
        // Render the reflected sky first, then load it as the background for the mirrored geometry pass.
        readbackRequest: null,
        view: { ...frame.reflectionView, viewProjectionMatrix: frame.reflectionViewProjection, cameraPosition: frame.reflectionCameraPosition || frame.reflectionView.cameraPosition },
        renderTarget: {
          colorView: viewOf(color), colorFormat: color.format || color.descriptor?.format || "rgba16float",
          depthView: frame.features?.depth === false ? undefined : viewOf(depth), depthFormat: depth?.format || depth?.descriptor?.format || "depth32float",
          shadowView: frame.features?.shadows === false ? undefined : shadowDepth ? viewOf(shadowDepth) : undefined,
          shadowViewProjection: frame.shadowViewProjection,
          iblView: viewOf(ibl), iblDiffuseView: context.resources[ids.iblDiffuse] ? viewOf(context.resources[ids.iblDiffuse]) : undefined,
          brdfLutView: brdfLut ? viewOf(brdfLut) : undefined,
          width: color.width, height: color.height,
          loadOp: "load", depthLoadOp: "clear", linearOutput: true
        }
      }, {
        ...api, device, canvas: { width: color.width, height: color.height },
        getCapabilities: () => ({ format: color.format || color.descriptor?.format || "rgba16float" }),
        getCurrentSurfaceView: () => viewOf(color)
      }, sceneRendererState);
    },
    "water-surface": context => {
      const source = context.features.fog ? "fogHdr" : context.features.opaque ? "opaqueHdr" : "skyBackground";
      return executeFullscreen("water-surface", [source, "waterLinearDepth", "mirrorReflection", "skyBackground", "waterMask"], "waterHdr")(context);
    },
    "gi-probes": context => {
      const source = context.features.water ? "waterHdr" : context.features.fog ? "fogHdr" : context.features.opaque ? "opaqueHdr" : "skyBackground";
      return executeFullscreen("gi-probes", [source, "sceneDepth", "skyBackground"], "giIrradiance")(context);
    },
    "volumetric-lighting": context => {
      const source = context.features.water ? "waterHdr" : context.features.fog ? "fogHdr" : context.features.opaque ? "opaqueHdr" : "skyBackground";
      return executeFullscreen("volumetric-lighting", [source, "sceneDepth", "shadowDepth", "skyBackground"], "volumeHdr")(context);
    },
    "post-processing": context => {
      const source = context.features.water ? "waterHdr" : context.features.fog ? "fogHdr" : context.features.opaque ? "opaqueHdr" : "skyBackground";
      return executeFullscreen("post-processing", [source, "giIrradiance", "volumeHdr"], "postHdr")(context);
    },
    "tone-map-present": context => {
      const features = context.features;
      const source = features.post ? "postHdr" : features.volumetrics ? "volumeHdr" : features.water ? "waterHdr" : features.fog ? "fogHdr" : features.opaque ? "opaqueHdr" : "skyBackground";
      return executeFullscreen("tone-map-present", [source], "outputSurface")(context);
    }
  });

  const pvcsStageByHandler = Object.freeze({
    "shadow-map": "pgei-shadow-map",
    "sky-atmosphere": "pgei-sky-atmosphere",
    "sky-background": "pgei-sky-background",
    "ibl-diffuse": "pgei-ibl-diffuse",
    "ibl-prefilter": "pgei-ibl-prefilter",
    "ibl-brdf": "pgei-ibl-brdf",
    "depth-prepass": "pgei-depth-prepass",
    "opaque-forward": "pgei-opaque-forward",
    "fog-composite": "pgei-fog-composite",
    "water-mask": "pgei-water-mask",
    "water-depth": "pgei-water-depth",
    "mirror-reflection": "pgei-mirror-reflection",
    "water-surface": "pgei-water-surface",
    "gi-probes": "pgei-gi-probes",
    "volumetric-lighting": "pgei-volumetric-lighting",
    "post-processing": "pgei-post-processing",
    "tone-map-present": "pgei-tone-map-present"
  });
  const handlers = Object.freeze(Object.fromEntries(Object.entries(rawHandlers).map(([name, handler]) => [
    name, context => measurePGEIPass(pvcsStageByHandler[name], () => handler(context))
  ])));

  async function execute(suite, executionOptions = {}) {
    if (disposed) throw new Error("PStudio WebGPU Render Graph executor is disposed.");
    if (!suite || suite.kind !== "pstudio-graphics-rendering-suite") throw new TypeError("A PStudio rendering suite is required.");
    return suite.execute({
      ...executionOptions,
      backend,
      outputSurface: executionOptions.outputSurface,
      resources: executionOptions.resources || {},
      frame
    });
  }
  function dispose() {
    if (disposed) return false;
    disposed = true;
    for (const pipeline of fullscreenCache.values()) {
      try { pipeline.parameterBuffer.destroy(); } catch (_) {}
      for (const buffer of pipeline.mipParameterBuffers || []) try { buffer?.destroy?.(); } catch (_) {}
    }
    for (const pipeline of depthCache.pipelines.values()) {
      try { pipeline.frameBuffer.destroy(); } catch (_) {}
    }
    for (const geometry of depthCache.geometry.values()) {
      try { geometry.vertexBuffer.destroy(); geometry.indexBuffer?.destroy(); } catch (_) {}
    }
    for (const buffer of depthCache.transforms.values()) { try { buffer.destroy(); } catch (_) {} }
    fullscreenCache.clear(); depthCache.geometry.clear(); depthCache.transforms.clear(); depthCache.pipelines.clear();
    try { sceneRendererState?.dispose?.(); } catch (_) {}
    return true;
  }
  const createSuite = suiteOptions => createPStudioGraphicsRenderingSuite({
    ...(suiteOptions || {}),
    handlers: { ...(suiteOptions?.handlers || {}), ...handlers }
  });
  function getMetrics() {
    return Object.freeze({
      ...(sceneRendererState?.gpuTiming || { gpuRenderMs: null, gpuTimingFresh: false, gpuTimingAvailable: false, gpuTimingSource: 'timestamp-query' }),
      gpuRenderFrameSequence: Number(sceneRendererState?.renderFrameSequence) || 0
    });
  }
  function getDiagnostics() {
    return Object.freeze({
      disposed,
      sceneId: scene?.id || null,
      depthGeometryCount: depthCache.geometry.size,
      depthTransformCount: depthCache.transforms.size,
      depthPipelineCount: depthCache.pipelines.size,
      fullscreenPipelineCount: fullscreenCache.size,
      gpuRenderFrameSequence: Number(sceneRendererState?.renderFrameSequence) || 0
    });
  }
  return Object.freeze({ kind: "pstudio-webgpu-render-graph-executor", backend, handlers, createSuite, setFrame, execute, getMetrics, getDiagnostics, dispose });
}
