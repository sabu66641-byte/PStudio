import { createPStudioWebGPUCoreAdapter } from './pstudio_graphics_webgpu_backend.mjs';
import { evaluatePStudioSceneAnimation, evaluatePStudioSceneBindPose } from './pstudio_graphics_animation_core.mjs';
import { sanitizePStudioSHCoefficients, solvePStudioSHMultiBounce } from './pstudio_graphics_gi.mjs';
import { buildPStudioRgba8MipChain } from './pstudio_graphics_texture_mips.mjs';

const BUFFER_USAGE = Object.freeze({ MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 });
const TEXTURE_USAGE = Object.freeze({ COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 });
const SH_PROBE_COUNT = 32;
const SH_PROBE_BYTES = 64 + SH_PROBE_COUNT * 160 + SH_PROBE_COUNT * SH_PROBE_COUNT * 4;
const EMPTY_SH_PROBES = Object.freeze([]);
const GPU_TIMESTAMP_BYTES = 16;
const WGSL = [
'struct LightData {',
'  positionType: vec4<f32>,',
'  directionRange: vec4<f32>,',
'  colorIntensity: vec4<f32>,',
'  cone: vec4<f32>,',
'};',
'struct FrameData {',
'  viewProjection: mat4x4<f32>,',
'  cameraPosition: vec4<f32>,',
'  sunDirection: vec4<f32>,',
'  sunColor: vec4<f32>,',
'  ambientColor: vec4<f32>,',
'  ambientGroundColor: vec4<f32>,',
'  lightCount: vec4<f32>,',
'  lights: array<LightData, 8>,',
'  shadowViewProjection: mat4x4<f32>,',
'  toneMapping: vec4<f32>,',
'};',
'struct SHProbe { position: vec4<f32>, coefficients: array<vec4<f32>, 9> };',
'struct SHProbeField { gridMin: vec4<f32>, gridMax: vec4<f32>, gridDims: vec4<u32>, probeCount: vec4<u32>, probes: array<SHProbe, 32>, visibility: array<vec4<f32>, 256> };',
'struct SkinData {',
'  matrices: array<mat4x4<f32>>,',
'};',
'struct MaterialData {',
'  baseColor: vec4<f32>,',
'  surface: vec4<f32>,',
'  emissiveColor: vec4<f32>,',
'  textureFlags: vec4<f32>,',
'  textureFlags2: vec4<f32>,',
'  materialFlags: vec4<f32>,',
'  physical: vec4<f32>,',
'  sheen: vec4<f32>,',
'  specular: vec4<f32>,',
'  textureFlags3: vec4<f32>,',
'  volume: vec4<f32>,',
'  volumeColor: vec4<f32>,',
'  textureFlags4: vec4<f32>,',
'  textureFlags5: vec4<f32>,',
'  textureTransforms: array<vec4<f32>, 34>,',
'};',
'@group(0) @binding(0) var<uniform> frame: FrameData;',
'@group(0) @binding(1) var iblTexture: texture_2d<f32>;',
'@group(0) @binding(2) var iblSampler: sampler;',
'@group(0) @binding(3) var shadowTexture: texture_depth_2d;',
'@group(0) @binding(4) var shadowSampler: sampler_comparison;',
'@group(0) @binding(5) var<storage, read> shField: SHProbeField;',
'@group(0) @binding(6) var brdfLutTexture: texture_2d<f32>;',
'@group(0) @binding(7) var brdfLutSampler: sampler;',
'@group(0) @binding(8) var iblDiffuseTexture: texture_2d<f32>;',
'@group(0) @binding(9) var iblDiffuseSampler: sampler;',
'fn shProbeTransmission(targetIndex: u32, sourceIndex: u32) -> f32 {',
'  if (targetIndex == sourceIndex) { return 1.0; }',
'  let rowVector = targetIndex * 8u + sourceIndex / 4u;',
'  let component = sourceIndex % 4u;',
'  return clamp(shField.visibility[rowVector][component], 0.0, 1.0);',
'}',
'@group(1) @binding(0) var<uniform> material: MaterialData;',
'@group(1) @binding(1) var baseColorTexture: texture_2d<f32>;',
'@group(1) @binding(2) var baseColorSampler: sampler;',
'@group(1) @binding(3) var normalTexture: texture_2d<f32>;',
'@group(1) @binding(4) var normalSampler: sampler;',
'@group(1) @binding(5) var metallicRoughnessTexture: texture_2d<f32>;',
'@group(1) @binding(6) var metallicRoughnessSampler: sampler;',
'@group(1) @binding(7) var metalnessTexture: texture_2d<f32>;',
'@group(1) @binding(8) var metalnessSampler: sampler;',
'@group(1) @binding(9) var roughnessTexture: texture_2d<f32>;',
'@group(1) @binding(10) var roughnessSampler: sampler;',
'@group(1) @binding(11) var occlusionTexture: texture_2d<f32>;',
'@group(1) @binding(12) var occlusionSampler: sampler;',
'@group(1) @binding(13) var emissiveTexture: texture_2d<f32>;',
'@group(1) @binding(14) var emissiveSampler: sampler;',
'@group(1) @binding(15) var alphaTexture: texture_2d<f32>;',
'@group(1) @binding(16) var alphaSampler: sampler;',
'@group(1) @binding(17) var transmissionTexture: texture_2d<f32>;',
'@group(1) @binding(18) var transmissionSampler: sampler;',
'@group(1) @binding(19) var thicknessTexture: texture_2d<f32>;',
'@group(1) @binding(20) var thicknessSampler: sampler;',
'@group(1) @binding(21) var extensionMapTexture: texture_2d_array<f32>;',
'@group(1) @binding(22) var extensionMapSampler: sampler;',
'@group(2) @binding(0) var<storage, read> skin: SkinData;',
'fn srgbToLinearChannel(value: f32) -> f32 { return select(pow((value + 0.055) / 1.055, 2.4), value / 12.92, value <= 0.04045); }',
'fn srgbToLinear(value: vec3<f32>) -> vec3<f32> { return vec3<f32>(srgbToLinearChannel(value.r), srgbToLinearChannel(value.g), srgbToLinearChannel(value.b)); }',
'fn pstudioRRTAndODTFit(value: vec3<f32>) -> vec3<f32> {',
'  let a = value * (value + vec3<f32>(0.0245786)) - vec3<f32>(0.000090537);',
'  let b = value * (0.983729 * value + vec3<f32>(0.4329510)) + vec3<f32>(0.238081);',
'  return a / b;',
'}',
'fn pstudioThreeACESFilmicToneMapping(color: vec3<f32>, exposure: f32) -> vec3<f32> {',
'  let inputMatrix = mat3x3<f32>(',
'    vec3<f32>(0.59719, 0.35458, 0.04823),',
'    vec3<f32>(0.07600, 0.90834, 0.01566),',
'    vec3<f32>(0.02840, 0.13383, 0.83777)',
'  );',
'  let outputMatrix = mat3x3<f32>(',
'    vec3<f32>(1.60475, -0.53108, -0.07367),',
'    vec3<f32>(-0.10208, 1.10813, -0.00605),',
'    vec3<f32>(-0.00327, -0.07276, 1.07602)',
'  );',
'  var mapped = max(color, vec3<f32>(0.0)) * max(exposure, 0.0) / 0.6;',
'  mapped = inputMatrix * mapped;',
'  mapped = pstudioRRTAndODTFit(mapped);',
'  mapped = outputMatrix * mapped;',
'  return clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0));',
'}',
'fn inverseTranspose3x3(matrix: mat3x3<f32>) -> mat3x3<f32> {',
'  let c0 = cross(matrix[1], matrix[2]);',
'  let c1 = cross(matrix[2], matrix[0]);',
'  let c2 = cross(matrix[0], matrix[1]);',
'  let determinant = dot(matrix[0], c0);',
'  if (abs(determinant) < 0.000001) { return matrix; }',
'  return mat3x3<f32>(c0 / determinant, c1 / determinant, c2 / determinant);',
'}',
'fn directionToLatLong(direction: vec3<f32>) -> vec2<f32> {',
'  let d = normalize(direction);',
'  return vec2<f32>(atan2(d.z, d.x) / 6.28318530718 + 0.5, 0.5 - asin(clamp(d.y, -1.0, 1.0)) / 3.14159265359);',
'}',
'fn shadowVisibility(worldPosition: vec3<f32>, worldNormal: vec3<f32>) -> f32 {',
'  let enabled = frame.lightCount.y >= 0.5;',
'  let clip = frame.shadowViewProjection * vec4<f32>(worldPosition, 1.0);',
'  let projected = clip.xyz / max(clip.w, 0.0001);',
'  let uv = vec2<f32>(projected.x * 0.5 + 0.5, 0.5 - projected.y * 0.5);',
'  let inBounds = all(uv >= vec2<f32>(0.0)) && all(uv <= vec2<f32>(1.0)) && projected.z >= 0.0 && projected.z <= 1.0;',
'  let ndotl = max(dot(normalize(worldNormal), normalize(-frame.sunDirection.xyz)), 0.0);',
'  let bias = max(0.0005, 0.0025 * (1.0 - ndotl));',
'  let safeDepth = clamp(projected.z - bias, 0.0, 1.0);',
'  let texel = 1.0 / vec2<f32>(textureDimensions(shadowTexture));',
'  var visibility = 0.0;',
'  for (var y: i32 = -1; y <= 1; y += 1) {',
'    for (var x: i32 = -1; x <= 1; x += 1) {',
'      let offset = vec2<f32>(f32(x), f32(y)) * texel;',
'      let sampleUv = clamp(uv + offset, vec2<f32>(0.0), vec2<f32>(1.0));',
'      visibility += textureSampleCompare(shadowTexture, shadowSampler, sampleUv, safeDepth);',
'    }',
'  }',
'  return select(1.0, visibility / 9.0, enabled && inBounds);',
'}',
'fn evaluateSHProbeIrradiance(worldPosition: vec3<f32>, normal: vec3<f32>) -> vec3<f32> {',
'  var coefficients: array<vec3<f32>, 9>;',
'  for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) { coefficients[coefficient] = vec3<f32>(0.0); }',
'  let probeCount = min(shField.probeCount.x, 32u);',
'  if (probeCount == 0u) { return vec3<f32>(0.0); }',
'  var weightSum = 0.0;',
'  if (shField.gridDims.w > 0u && all(shField.gridDims.xyz > vec3<u32>(0u))) {',
'    let dims = vec3<i32>(shField.gridDims.xyz);',
'    let extent = max(shField.gridMax.xyz - shField.gridMin.xyz, vec3<f32>(0.0001));',
'    let coordinate = clamp((worldPosition - shField.gridMin.xyz) / extent * vec3<f32>(dims - vec3<i32>(1)), vec3<f32>(0.0), vec3<f32>(dims - vec3<i32>(1)));',
'    let base = vec3<i32>(floor(coordinate));',
'    let fraction = fract(coordinate);',
'    var anchorIndex = 0u;',
'    var anchorWeight = -1.0;',
'    for (var z = 0; z < 2; z += 1) {',
'      for (var y = 0; y < 2; y += 1) {',
'        for (var x = 0; x < 2; x += 1) {',
'          let ix = min(base.x + x, dims.x - 1);',
'          let iy = min(base.y + y, dims.y - 1);',
'          let iz = min(base.z + z, dims.z - 1);',
'          let wx = select(1.0 - fraction.x, fraction.x, x == 1);',
'          let wy = select(1.0 - fraction.y, fraction.y, y == 1);',
'          let wz = select(1.0 - fraction.z, fraction.z, z == 1);',
'          let weight = wx * wy * wz;',
'          let index = u32(ix + dims.x * (iy + dims.y * iz));',
'          if (index < probeCount && weight > anchorWeight) { anchorIndex = index; anchorWeight = weight; }',
'        }',
'      }',
'    }',
'    for (var z = 0; z < 2; z += 1) {',
'      for (var y = 0; y < 2; y += 1) {',
'        for (var x = 0; x < 2; x += 1) {',
'          let ix = min(base.x + x, dims.x - 1);',
'          let iy = min(base.y + y, dims.y - 1);',
'          let iz = min(base.z + z, dims.z - 1);',
'          let wx = select(1.0 - fraction.x, fraction.x, x == 1);',
'          let wy = select(1.0 - fraction.y, fraction.y, y == 1);',
'          let wz = select(1.0 - fraction.z, fraction.z, z == 1);',
'          let geometricWeight = wx * wy * wz;',
'          let index = u32(ix + dims.x * (iy + dims.y * iz));',
'          if (geometricWeight > 0.0 && index < probeCount) {',
'            let weight = geometricWeight * shProbeTransmission(anchorIndex, index);',
'            for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) { coefficients[coefficient] += shField.probes[index].coefficients[coefficient].rgb * weight; }',
'            weightSum += weight;',
'          }',
'        }',
'      }',
'    }',
'  } else {',
'    var anchorIndex = 0u;',
'    var nearestDistance = 3.402823e+38;',
'    for (var index = 0u; index < probeCount; index += 1u) {',
'      let delta = worldPosition - shField.probes[index].position.xyz;',
'      let distanceSquared = dot(delta, delta);',
'      if (distanceSquared < nearestDistance) { nearestDistance = distanceSquared; anchorIndex = index; }',
'    }',
'    for (var index = 0u; index < probeCount; index += 1u) {',
'      let delta = worldPosition - shField.probes[index].position.xyz;',
'      let geometricWeight = 1.0 / max(dot(delta, delta), 0.04);',
'      let weight = geometricWeight * shProbeTransmission(anchorIndex, index);',
'      for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) { coefficients[coefficient] += shField.probes[index].coefficients[coefficient].rgb * weight; }',
'      weightSum += weight;',
'    }',
'  }',
'  if (weightSum <= 0.000001) { return vec3<f32>(0.0); }',
'  for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) { coefficients[coefficient] /= weightSum; }',
'  let n = normalize(normal);',
'  let basis = array<f32, 9>(0.886227, n.y * 1.023327, n.z * 1.023327, n.x * 1.023327, n.x * n.y * 0.858086, n.y * n.z * 0.858086, (3.0 * n.z * n.z - 1.0) * 0.247708, n.x * n.z * 0.858086, (n.x * n.x - n.y * n.y) * 0.429043);',
'  var irradiance = vec3<f32>(0.0);',
'  for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) { irradiance += coefficients[coefficient] * basis[coefficient]; }',
'  return max(irradiance, vec3<f32>(0.0));',
'}',
'fn materialUv(uv: vec2<f32>, transformIndex: u32) -> vec2<f32> {',
'  let transform = material.textureTransforms[transformIndex];',
'  let rotation = material.textureTransforms[transformIndex + 1u];',
'  let scaled = uv * transform.zw;',
'  let cosine = rotation.x;',
'  let sine = rotation.y;',
'  return vec2<f32>(cosine * scaled.x - sine * scaled.y, sine * scaled.x + cosine * scaled.y) + transform.xy;',
'}',
'struct VertexInput {',
'  @location(0) position: vec3<f32>,',
'  @location(1) normal: vec3<f32>,',
'  @location(2) uv: vec2<f32>,',
'  @location(3) uv2: vec2<f32>,',
'  @location(4) model0: vec4<f32>,',
'  @location(5) model1: vec4<f32>,',
'  @location(6) model2: vec4<f32>,',
'  @location(7) model3: vec4<f32>,',
'  @location(8) normal0: vec4<f32>,',
'  @location(9) normal1: vec4<f32>,',
'  @location(10) normal2: vec4<f32>,',
'  @location(11) skinEnabled: f32,',
'  @location(12) jointIndices: vec4<f32>,',
'  @location(13) jointWeights: vec4<f32>,',
'};',
'struct VertexOutput {',
'  @builtin(position) clipPosition: vec4<f32>,',
'  @location(0) worldPosition: vec3<f32>,',
'  @location(1) worldNormal: vec3<f32>,',
'  @location(2) uv: vec2<f32>,',
'  @location(3) uv2: vec2<f32>,',
'};',
'@vertex fn vs_main(input: VertexInput) -> VertexOutput {',
'  var output: VertexOutput;',
'  let model = mat4x4<f32>(input.model0, input.model1, input.model2, input.model3);',
'  let normalMatrix = mat3x3<f32>(input.normal0.xyz, input.normal1.xyz, input.normal2.xyz);',
'  var localPosition = input.position;',
'  var localNormal = input.normal;',
'  if (input.skinEnabled > 0.5) {',
'    let rawWeights = max(input.jointWeights, vec4<f32>(0.0));',
'    let weightSum = dot(rawWeights, vec4<f32>(1.0));',
'    if (weightSum > 0.000001) {',
'      let weights = rawWeights / weightSum;',
'      let indices = vec4<u32>(input.jointIndices);',
'      let skinMatrix = skin.matrices[indices.x] * weights.x + skin.matrices[indices.y] * weights.y + skin.matrices[indices.z] * weights.z + skin.matrices[indices.w] * weights.w;',
'      localPosition = (skinMatrix * vec4<f32>(input.position, 1.0)).xyz;',
'      let skinNormalMatrix = inverseTranspose3x3(mat3x3<f32>(skinMatrix[0].xyz, skinMatrix[1].xyz, skinMatrix[2].xyz));',
'      localNormal = normalize(skinNormalMatrix * input.normal);',
'    }',
'  }',
'  let world = model * vec4<f32>(localPosition, 1.0);',
'  output.clipPosition = frame.viewProjection * world;',
'  output.worldPosition = world.xyz;',
'  output.worldNormal = normalize(normalMatrix * localNormal);',
'  output.uv = input.uv;',
'  output.uv2 = input.uv2;',
'  return output;',
'}',
'fn distributionGGX(nDotH: f32, roughness: f32) -> f32 {',
'  let alpha = max(roughness * roughness, 0.0025);',
'  let alpha2 = alpha * alpha;',
'  let denominator = nDotH * nDotH * (alpha2 - 1.0) + 1.0;',
'  return alpha2 / max(3.14159265 * denominator * denominator, 0.000001);',
'}',
'fn geometrySchlick(nDotV: f32, roughness: f32) -> f32 {',
'  let r = roughness + 1.0;',
'  let k = r * r * 0.125;',
'  return nDotV / max(nDotV * (1.0 - k) + k, 0.000001);',
'}',
'fn fresnelSchlick(cosine: f32, f0: vec3<f32>) -> vec3<f32> {',
'  return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cosine, 0.0, 1.0), 5.0);',
'}',
'fn evaluateDirectBRDF(baseColor: vec3<f32>, metallic: f32, roughness: f32, normal: vec3<f32>, viewDirection: vec3<f32>, lightDirection: vec3<f32>, radiance: vec3<f32>) -> vec3<f32> {',
'  let n = normalize(normal);',
'  let v = normalize(viewDirection);',
'  let l = normalize(lightDirection);',
'  let h = normalize(v + l);',
'  let nDotV = max(dot(n, v), 0.0001);',
'  let nDotL = max(dot(n, l), 0.0);',
'  if (nDotL <= 0.0) { return vec3<f32>(0.0); }',
'  let nDotH = max(dot(n, h), 0.0);',
'  let vDotH = max(dot(v, h), 0.0);',
'  let f0 = mix(vec3<f32>(0.04), baseColor, metallic);',
'  let fresnel = fresnelSchlick(vDotH, f0);',
'  let distribution = distributionGGX(nDotH, roughness);',
'  let geometry = geometrySchlick(nDotV, roughness) * geometrySchlick(nDotL, roughness);',
'  let specular = distribution * geometry * fresnel / max(4.0 * nDotV * nDotL, 0.001);',
'  let diffuse = (vec3<f32>(1.0) - fresnel) * (1.0 - metallic) * baseColor / 3.14159265;',
'  return (diffuse + specular) * radiance * nDotL;',
'}',
'@fragment fn fs_main(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {',
'  var texel = vec4<f32>(1.0);',
'  if (material.textureFlags.x > 0.5) { texel = textureSample(baseColorTexture, baseColorSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[1].z > 0.5), 0u)); }',
'  let albedo = max(material.baseColor.rgb * texel.rgb, vec3<f32>(0.0));',
'  var metallic = clamp(material.surface.x, 0.0, 1.0);',
'  var roughness = clamp(material.surface.y, 0.045, 1.0);',
'  if (material.textureFlags.z > 0.5) {',
'    let packed = textureSample(metallicRoughnessTexture, metallicRoughnessSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[5].z > 0.5), 4u));',
'    roughness *= packed.g;',
'    metallic *= packed.b;',
'  }',
'  if (material.textureFlags2.y > 0.5) { metallic *= textureSample(metalnessTexture, metalnessSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[7].z > 0.5), 6u)).g; }',
'  if (material.textureFlags2.z > 0.5) { roughness *= textureSample(roughnessTexture, roughnessSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[9].z > 0.5), 8u)).g; }',
'  var n = normalize(input.worldNormal);',
'  if (material.textureFlags.y > 0.5) {',
'    let normalUv = materialUv(select(input.uv, input.uv2, material.textureTransforms[3].z > 0.5), 2u);',
'    let mapped = textureSample(normalTexture, normalSampler, normalUv).xyz * 2.0 - vec3<f32>(1.0);',
'    let dp1 = dpdx(input.worldPosition);',
'    let dp2 = dpdy(input.worldPosition);',
'    let duv1 = dpdx(normalUv);',
'    let duv2 = dpdy(normalUv);',
'    let tangent = normalize(dp1 * duv2.y - dp2 * duv1.y);',
'    let bitangent = normalize(-dp1 * duv2.x + dp2 * duv1.x);',
'    n = normalize(mat3x3<f32>(tangent, bitangent, n) * vec3<f32>(mapped.xy * material.surface.z, mapped.z));',
'  }',
'  if (!frontFacing) {',
'    if (material.materialFlags.y > 0.5) { n = -n; } else { discard; }',
'  }',
'  let v = normalize(frame.cameraPosition.xyz - input.worldPosition);',
'  var direct = evaluateDirectBRDF(albedo, metallic, roughness, n, v, -frame.sunDirection.xyz, frame.sunColor.rgb * frame.sunColor.w) * shadowVisibility(input.worldPosition, n);',
'  for (var index: u32 = 0u; index < 8u; index += 1u) {',
'    if (f32(index) < frame.lightCount.x) {',
'      let light = frame.lights[index];',
'      var lightDirection = -light.directionRange.xyz;',
'      var attenuation = 1.0;',
'      if (light.positionType.w > 0.5) {',
'        let toLight = light.positionType.xyz - input.worldPosition;',
'        let distance = length(toLight);',
'        lightDirection = toLight / max(distance, 0.0001);',
'        attenuation = 1.0 / max(distance * distance, 0.01);',
'        if (light.directionRange.w > 0.0) {',
'          let rangeRatio = distance / light.directionRange.w;',
'          let rangeRatioSquared = rangeRatio * rangeRatio;',
'          let rangeFade = max(1.0 - rangeRatioSquared * rangeRatioSquared, 0.0);',
'          attenuation *= rangeFade * rangeFade;',
'        }',
'        if (light.positionType.w > 1.5) {',
'          let fromLight = normalize(input.worldPosition - light.positionType.xyz);',
'          attenuation *= smoothstep(light.cone.y, light.cone.x, dot(fromLight, normalize(light.directionRange.xyz)));',
'        }',
'      }',
'      direct += evaluateDirectBRDF(albedo, metallic, roughness, n, v, lightDirection, light.colorIntensity.rgb * light.colorIntensity.w * attenuation);',
'    }',
'  }',
'  var ambientOcclusion = 1.0;',
'  if (material.textureFlags.w > 0.5) {',
'    let ao = textureSample(occlusionTexture, occlusionSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[11].z > 0.5), 10u)).r;',
'    ambientOcclusion = mix(1.0, ao, material.materialFlags.z);',
'  }',
'  let diffuseIbl = textureSample(iblDiffuseTexture, iblDiffuseSampler, directionToLatLong(n)).rgb;',
'  let reflectionDirection = reflect(-v, n);',
'  let specularIbl = textureSampleLevel(iblTexture, iblSampler, directionToLatLong(reflectionDirection), roughness * frame.lightCount.z).rgb;',
'  let ndotv = max(dot(n, v), 0.0);',
'  let iblFresnel = fresnelSchlick(ndotv, mix(vec3<f32>(0.04), albedo, metallic));',
'  let brdfLookup = textureSample(brdfLutTexture, brdfLutSampler, vec2<f32>(ndotv, roughness)).rg;',
'  let spatialIrradiance = evaluateSHProbeIrradiance(input.worldPosition, n);',
'  let hemisphereBlend = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);',
'  let hemisphereAmbient = mix(frame.ambientGroundColor.rgb, frame.ambientColor.rgb, hemisphereBlend);',
'  let diffuseFresnel = fresnelSchlick(ndotv, mix(vec3<f32>(0.04), albedo, metallic));',
'  let diffuseAmbient = albedo * (hemisphereAmbient * frame.ambientColor.w + diffuseIbl * frame.sunDirection.w + spatialIrradiance) * (vec3<f32>(1.0) - diffuseFresnel) * (1.0 - metallic) / 3.14159265;',
'  let specularOcclusion = clamp(pow(max(ndotv + ambientOcclusion, 0.0), exp2(-16.0 * roughness - 1.0)) - 1.0 + ambientOcclusion, 0.0, 1.0);',
'  var ambient = diffuseAmbient * ambientOcclusion + specularIbl * frame.sunDirection.w * (iblFresnel * brdfLookup.x + brdfLookup.y) * specularOcclusion;',
'  var emissive = material.emissiveColor.rgb;',
'  if (material.textureFlags2.x > 0.5) { emissive *= textureSample(emissiveTexture, emissiveSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[13].z > 0.5), 12u)).rgb; }',
'  var clearcoat = clamp(material.physical.x, 0.0, 1.0);',
'  if (material.textureFlags4.x > 0.5) { clearcoat *= textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[21].z > 0.5), 20u), 0).r; }',
'  var clearcoatRoughness = clamp(material.physical.y, 0.045, 1.0);',
'  if (material.textureFlags4.y > 0.5) { clearcoatRoughness = clamp(clearcoatRoughness * textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[23].z > 0.5), 22u), 1).g, 0.045, 1.0); }',
'  var clearcoatNormal = n;',
'  if (material.textureFlags4.z > 0.5) {',
'    let clearcoatUv = materialUv(select(input.uv, input.uv2, material.textureTransforms[25].z > 0.5), 24u);',
'    let mappedCoat = textureSample(extensionMapTexture, extensionMapSampler, clearcoatUv, 2).xyz * 2.0 - vec3<f32>(1.0);',
'    let dp1 = dpdx(input.worldPosition); let dp2 = dpdy(input.worldPosition);',
'    let duv1 = dpdx(clearcoatUv); let duv2 = dpdy(clearcoatUv);',
'    let tangent = normalize(dp1 * duv2.y - dp2 * duv1.y);',
'    let bitangent = normalize(-dp1 * duv2.x + dp2 * duv1.x);',
'    clearcoatNormal = normalize(mat3x3<f32>(tangent, bitangent, n) * vec3<f32>(mappedCoat.xy * material.volume.w, mappedCoat.z));',
'  }',
'  if (clearcoat > 0.0) {',
'    let clearcoatFresnel = fresnelSchlick(max(dot(clearcoatNormal, v), 0.0), vec3<f32>(0.04));',
'    let clearcoatAttenuation = vec3<f32>(1.0) - clearcoat * clearcoatFresnel;',
'    direct = direct * clearcoatAttenuation + clearcoat * evaluateDirectBRDF(vec3<f32>(0.04), 0.0, clearcoatRoughness, clearcoatNormal, v, -frame.sunDirection.xyz, frame.sunColor.rgb * frame.sunColor.w);',
'    ambient = ambient * clearcoatAttenuation + clearcoat * specularIbl * frame.sunDirection.w * clearcoatFresnel * specularOcclusion;',
'  }',
'  var sheenColor = material.sheen.rgb * material.sheen.a;',
'  if (material.textureFlags4.w > 0.5) { sheenColor *= srgbToLinear(textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[27].z > 0.5), 26u), 3).rgb); }',
'  if (material.textureFlags5.x > 0.5) { sheenColor *= textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[29].z > 0.5), 28u), 4).a; }',
'  let sheenResponse = pow(1.0 - max(dot(n, v), 0.0), 5.0);',
'  direct += sheenColor * sheenResponse * (1.0 - roughness) * 0.25;',
'  var specularIntensity = clamp(material.specular.a, 0.0, 1.0);',
'  if (material.textureFlags5.y > 0.5) { specularIntensity *= textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[31].z > 0.5), 30u), 5).a; }',
'  var specularColor = material.specular.rgb;',
'  if (material.textureFlags5.z > 0.5) { specularColor *= srgbToLinear(textureSample(extensionMapTexture, extensionMapSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[33].z > 0.5), 32u), 6).rgb); }',
'  let specularTint = mix(vec3<f32>(1.0), specularColor, specularIntensity);',
'  direct *= specularTint;',
'  var transmission = clamp(material.physical.z, 0.0, 1.0);',
'  if (material.textureFlags3.x > 0.5) {',
'    transmission *= textureSample(transmissionTexture, transmissionSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[17].z > 0.5), 16u)).r;',
'  }',
'  var thickness = max(material.volume.x, 0.0);',
'  if (material.textureFlags3.y > 0.5) {',
'    thickness *= textureSample(thicknessTexture, thicknessSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[19].z > 0.5), 18u)).g;',
'  }',
'  let refractedDirection = refract(-v, n, 1.0 / max(material.volume.y, 1.0001));',
'  let refractedIbl = textureSample(iblTexture, iblSampler, directionToLatLong(refractedDirection)).rgb;',
'  var volumeAttenuation = vec3<f32>(1.0);',
'  if (material.volume.z > 0.0) {',
'    volumeAttenuation = pow(max(material.volumeColor.rgb, vec3<f32>(0.0001)), vec3<f32>(thickness / material.volume.z));',
'  }',
'  let transmittedRadiance = albedo * refractedIbl * frame.sunDirection.w * volumeAttenuation;',
'  if (material.materialFlags.x > 0.5 && material.materialFlags.x < 1.5) { direct = vec3<f32>(0.0); ambient = vec3<f32>(0.0); }',
'  if (material.materialFlags.x > 1.5) {',
'    let toonLuminance = dot(direct, vec3<f32>(0.2126, 0.7152, 0.0722));',
'    let toonBand = select(0.28, select(0.62, 1.0, toonLuminance > 0.68), toonLuminance > 0.24);',
'    direct = albedo * toonBand;',
'  }',
'  let isUnlit = material.materialFlags.x > 0.5 && material.materialFlags.x < 1.5;',
'  let litColor = select(direct + ambient, albedo, isUnlit);',
'  let linearColor = max(mix(litColor, transmittedRadiance, transmission) + emissive * material.emissiveColor.a, vec3<f32>(0.0));',
'  let mapped = pstudioThreeACESFilmicToneMapping(linearColor, frame.toneMapping.x);',
'  let srgb = select(1.055 * pow(mapped, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055), mapped * 12.92, mapped <= vec3<f32>(0.0031308));',
'  let outputColor = select(srgb, linearColor, frame.lightCount.w > 0.5);',
'  var alpha = material.baseColor.a * material.surface.w * texel.a;',
'  if (material.textureFlags2.w > 0.5) { alpha *= textureSample(alphaTexture, alphaSampler, materialUv(select(input.uv, input.uv2, material.textureTransforms[15].z > 0.5), 14u)).g; }',
'  if (material.physical.w > 0.5 && material.physical.w < 1.5 && alpha < material.materialFlags.w) { discard; }',
'  return vec4<f32>(outputColor, alpha);',
'}'
].join('\n');

function bufferUsage(name) {
  const values = globalThis.GPUBufferUsage || BUFFER_USAGE;
  return values[name] ?? BUFFER_USAGE[name];
}
function matrix4(value, label) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 16) throw new TypeError(label + ' must be a 16-component matrix.');
  const result = Float32Array.from(value, Number);
  if (!result.every(Number.isFinite)) throw new TypeError(label + ' must contain finite values.');
  return result;
}
function multiplyMatrix4(a, b) {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let value = 0;
      for (let index = 0; index < 4; index += 1) value += a[index * 4 + row] * b[column * 4 + index];
      out[column * 4 + row] = value;
    }
  }
  return out;
}
function viewProjection(view) {
  const supplied = view?.viewProjectionMatrix || view?.viewProjection;
  if (supplied) return matrix4(supplied, 'viewProjectionMatrix');
  if (view?.projectionMatrix && view?.viewMatrix) {
    return multiplyMatrix4(matrix4(view.projectionMatrix, 'projectionMatrix'), matrix4(view.viewMatrix, 'viewMatrix'));
  }
  throw new TypeError('Independent PStudio WebGPU rendering requires viewProjectionMatrix or viewMatrix + projectionMatrix.');
}
function vector3(value, fallback) {
  const source = value && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
    ? [value.x, value.y, value.z] : value;
  const result = Array.isArray(source) || ArrayBuffer.isView(source) ? Array.from(source).slice(0, 3).map(Number) : fallback.slice();
  if (result.length !== 3 || !result.every(Number.isFinite)) return fallback.slice();
  return result;
}
function normalized3(value, fallback) {
  const v = vector3(value, fallback), length = Math.hypot(v[0], v[1], v[2]);
  return length > 1e-8 ? v.map(component => component / length) : fallback.slice();
}
function normalizeColorAttachmentClearValue(value, fallback = [0.015, 0.025, 0.04, 1]) {
  const source = Array.isArray(value) || ArrayBuffer.isView(value)
    ? Array.from(value)
    : value && typeof value === 'object' ? [value.r, value.g, value.b, value.a]
      : fallback;
  const component = (index, defaultValue) => {
    const number = Number(source[index]);
    return Number.isFinite(number) ? number : defaultValue;
  };
  return {
    r: component(0, fallback[0]),
    g: component(1, fallback[1]),
    b: component(2, fallback[2]),
    a: component(3, fallback[3])
  };
}
function writeFiniteFloat32(data, index, value, label) {
  data[index] = value;
  if (!Number.isFinite(data[index])) {
    throw new TypeError(label + ' must contain values representable as finite Float32 numbers.');
  }
}
function writeInstanceTransform(data, offset, matrix, label) {
  if ((!Array.isArray(matrix) && !ArrayBuffer.isView(matrix)) || matrix.length !== 16) {
    throw new TypeError(label + ' must be a 16-component matrix.');
  }
  for (let index = 0; index < 16; index += 1) {
    const value = Number(matrix[index]);
    if (!Number.isFinite(value)) throw new TypeError(label + ' must contain finite values.');
    writeFiniteFloat32(data, offset + index, value, label);
  }

  // Write the inverse-transpose 3x3 normal matrix directly into the reusable
  // instance staging buffer. This avoids two temporary typed arrays per entity.
  const a = data[offset], b = data[offset + 4], c = data[offset + 8];
  const d = data[offset + 1], e = data[offset + 5], f = data[offset + 9];
  const g = data[offset + 2], h = data[offset + 6], i = data[offset + 10];
  const c11 = e * i - f * h, c12 = f * g - d * i, c13 = d * h - e * g;
  const c21 = c * h - b * i, c22 = a * i - c * g, c23 = b * g - a * h;
  const c31 = b * f - c * e, c32 = c * d - a * f, c33 = a * e - b * d;
  const determinant = a * c11 + b * c12 + c * c13;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) {
    throw new RangeError('Entity transform is singular; a normal matrix cannot be computed.');
  }
  const inverse = 1 / determinant;
  writeFiniteFloat32(data, offset + 16, c11 * inverse, label + ' normal matrix');
  writeFiniteFloat32(data, offset + 17, c21 * inverse, label + ' normal matrix');
  writeFiniteFloat32(data, offset + 18, c31 * inverse, label + ' normal matrix');
  data[offset + 19] = 0;
  writeFiniteFloat32(data, offset + 20, c12 * inverse, label + ' normal matrix');
  writeFiniteFloat32(data, offset + 21, c22 * inverse, label + ' normal matrix');
  writeFiniteFloat32(data, offset + 22, c32 * inverse, label + ' normal matrix');
  data[offset + 23] = 0;
  writeFiniteFloat32(data, offset + 24, c13 * inverse, label + ' normal matrix');
  writeFiniteFloat32(data, offset + 25, c23 * inverse, label + ' normal matrix');
  writeFiniteFloat32(data, offset + 26, c33 * inverse, label + ' normal matrix');
  data[offset + 27] = 0;
}
const INSTANCE_VALIDATION_SCRATCH = new Float32Array(32);
function validateSceneInstanceTransforms(scene) {
  // Validate every visible transform before touching the GPU or renderer caches.
  // In particular, finite JavaScript Numbers may overflow when represented as Float32.
  for (const entity of scene.entities || []) {
    if (!entity.visible) continue;
    writeInstanceTransform(INSTANCE_VALIDATION_SCRATCH, 0, entity.matrixWorld, 'entity ' + String(entity.id || '') + ' matrixWorld');
  }
}
function writeInstanceBatchData(data, entities) {
  const floatsPerInstance = 32;
  for (let index = 0; index < entities.length; index += 1) {
    const entity = entities[index];
    const offset = index * floatsPerInstance;
    writeInstanceTransform(data, offset, entity.matrixWorld, 'entity matrixWorld');
    data[offset + 28] = entity.skinId ? 1 : 0;
  }
}
export function validatePStudioFloat32Payload(data, label = 'PGEI GPU payload') {
  if (!(data instanceof Float32Array)) {
    throw new TypeError(label + ' must be a Float32Array.');
  }
  for (let index = 0; index < data.length; index += 1) {
    if (!Number.isFinite(data[index])) {
      throw new RangeError(label + ' component ' + index + ' is not representable as a finite Float32 value.');
    }
  }
  return true;
}

function createBuffer(device, data, usage, label) {
  if (data instanceof Float32Array) validatePStudioFloat32Payload(data, label);
  const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
  const padded = new Uint8Array(size);
  padded.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  const buffer = device.createBuffer({ label, size, usage: usage | bufferUsage('COPY_DST'), mappedAtCreation: false });
  device.queue.writeBuffer(buffer, 0, padded.buffer, 0, padded.byteLength);
  return buffer;
}
function geometryVertexData(geometry) {
  const positions = geometry.positions, normals = geometry.normals, uvs = geometry.uvs;
  if (!positions || !normals || !uvs || positions.length % 3 || normals.length !== positions.length || uvs.length !== positions.length / 3 * 2) {
    throw new TypeError('PStudio WebGPU renderer received an invalid geometry attribute set.');
  }
  const uv2s = geometry.uv2s || new Float32Array((positions.length / 3) * 2);
  if (uv2s.length !== positions.length / 3 * 2) throw new TypeError('PStudio WebGPU renderer received an invalid secondary UV set.');
  const jointIndices = geometry.jointIndices || new Float32Array((positions.length / 3) * 4);
  const jointWeights = geometry.jointWeights || new Float32Array((positions.length / 3) * 4);
  if (jointIndices.length !== positions.length / 3 * 4 || jointWeights.length !== positions.length / 3 * 4) throw new TypeError('PStudio WebGPU renderer received invalid skin attributes.');
  const vertices = new Float32Array((positions.length / 3) * 18);
  for (let index = 0, vertex = 0; index < positions.length / 3; index += 1, vertex += 18) {
    vertices[vertex] = positions[index * 3];
    vertices[vertex + 1] = positions[index * 3 + 1];
    vertices[vertex + 2] = positions[index * 3 + 2];
    vertices[vertex + 3] = normals[index * 3];
    vertices[vertex + 4] = normals[index * 3 + 1];
    vertices[vertex + 5] = normals[index * 3 + 2];
    vertices[vertex + 6] = uvs[index * 2];
    vertices[vertex + 7] = uvs[index * 2 + 1];
    vertices[vertex + 8] = uv2s[index * 2];
    vertices[vertex + 9] = uv2s[index * 2 + 1];
    for (let influence = 0; influence < 4; influence += 1) {
      vertices[vertex + 10 + influence] = Number(jointIndices[index * 4 + influence] || 0);
      vertices[vertex + 14 + influence] = Number(jointWeights[index * 4 + influence] || 0);
    }
  }
  return vertices;
}
export function validatePStudioWebGPUSceneAsset(scene, renderTarget = null) {
  if (!scene || scene.kind !== 'pstudio-graphics-scene-asset' || !Array.isArray(scene.geometries) ||
      !Array.isArray(scene.materials) || !Array.isArray(scene.entities)) {
    throw new TypeError('A PStudio-owned scene asset is required; Three.js objects are not accepted by this renderer.');
  }
  const geometries = new Map(scene.geometries.map(item => [item.id, item]));
  const skins = new Map((scene.skins || []).map(item => [item.id, item]));
  const materials = new Map(scene.materials.map(item => [item.id, item]));
  const textures = new Map((scene.textures || []).map(item => [item.id, item]));
  for (const texture of textures.values()) {
    if (!Number.isSafeInteger(Number(texture.width)) || Number(texture.width) < 1 ||
        !Number.isSafeInteger(Number(texture.height)) || Number(texture.height) < 1 ||
        !(texture.data instanceof Uint8Array) || texture.data.length !== texture.width * texture.height * 4) {
      throw new TypeError('PStudio scene contains an invalid RGBA8 texture: ' + texture.id);
    }
  }
  for (const entity of scene.entities) {
    if (!entity.visible) continue;
    if (!geometries.has(entity.geometryId)) throw new Error('Missing PStudio geometry: ' + entity.geometryId);
    if (!Array.isArray(entity.materialIds) || !entity.materialIds.length) throw new Error('Independent WebGPU scene renderer requires at least one material slot per entity: ' + entity.id);
    const geometry = geometries.get(entity.geometryId);
    const groups = geometry.groups?.length ? geometry.groups : [{ start: 0, count: geometry.indices?.length || geometry.vertexCount, materialIndex: 0 }];
    if (!geometry.groups?.length && entity.materialIds.length !== 1) throw new Error('Multiple entity materials require explicit geometry material groups: ' + entity.id);
    for (const group of groups) {
      if (group.materialIndex >= entity.materialIds.length) throw new Error('Geometry material group references a missing entity material slot: ' + entity.id);
      const materialId = entity.materialIds[group.materialIndex];
      if (!materials.has(materialId)) throw new Error('Missing PStudio material: ' + materialId);
      const material = materials.get(materialId);
      if (!['pbr', 'unlit', 'toon'].includes(material.model) || material.textures?.length) {
        throw new Error('Independent WebGPU renderer requires PStudio PBR or unlit material records without legacy texture feature flags: ' + material.id);
      }
      const supportedTextureSlots = new Set(['baseColor','normal','metallicRoughness','metalness','roughness','occlusion','emissive','alpha','transmission','thickness','clearcoat','clearcoatRoughness','clearcoatNormal','sheenColor','sheenRoughness','specular','specularColor']);
      for (const [slot, textureId] of Object.entries(material.textureIds || { baseColor: material.baseColorTextureId })) {
        if (textureId && !supportedTextureSlots.has(slot)) throw new Error('Independent WebGPU renderer does not yet sample the PBR texture slot ' + slot + ': ' + material.id);
        if (textureId && !textures.has(textureId)) throw new Error('PStudio material references a missing ' + slot + ' texture: ' + textureId);
      }
    }
    if (entity.skinId || geometry.jointIndices || geometry.jointWeights) {
      const skin = entity.skinId ? skins.get(entity.skinId) : null;
      if (!skin || !geometry.jointIndices || !geometry.jointWeights || !Array.isArray(entity.skinPalette) || entity.skinPalette.length !== skin.joints.length) {
        throw new Error('Independent WebGPU renderer requires a valid GPU skin palette and four joint influences per vertex: ' + entity.id);
      }
      if (geometry.jointIndices.length !== geometry.positions.length / 3 * 4 || geometry.jointWeights.length !== geometry.jointIndices.length) {
        throw new Error('GPU skin attributes do not match the geometry vertex count: ' + entity.id);
      }
      for (let influence = 0; influence < geometry.jointIndices.length; influence += 1) {
        const jointIndex = Number(geometry.jointIndices[influence]), weight = Number(geometry.jointWeights[influence]);
        if (!Number.isSafeInteger(jointIndex) || jointIndex < 0 || jointIndex >= skin.joints.length || !Number.isFinite(weight) || weight < 0) {
          throw new RangeError('GPU skin influence is outside its palette or has an invalid weight: ' + entity.id);
        }
      }
    }
    if (geometry.morphTargets?.length || entity.morphWeights?.length) {
      throw new Error('Independent WebGPU scene renderer does not yet execute morph-target deformation: ' + entity.id);
    }
    if ((entity.castShadow || entity.receiveShadow) && renderTarget != null && !renderTarget.shadowView) {
      throw new Error('PStudio WebGPU renderer requires a Render Graph shadow map for shadow-casting/receiving entities: ' + entity.id);
    }
    if (geometry.indices && !(geometry.indices instanceof Uint16Array) && !(geometry.indices instanceof Uint32Array)) throw new TypeError('Geometry indices must be Uint16Array or Uint32Array.');
  }
  if ((scene.lighting?.lights || []).length > 8) throw new RangeError('Independent WebGPU renderer supports up to eight additional scene lights.');
  return { geometries, materials, textures };
}
function ensurePipeline(state, api, target = {}) {
  const format = target.colorFormat || api.getCapabilities?.()?.format || 'bgra8unorm';
  const depthFormat = target.depthFormat || 'depth24plus';
  const pipelineKey = format + '|' + depthFormat;
  if (state.pipeline && state.pipelineTransparent && state.pipelineKey === pipelineKey) return;
  if (state.pipelineKey && state.pipelineKey !== pipelineKey) {
    for (const material of state.materials.values()) {
      try { material.buffer.destroy(); material.extensionTexture?.destroy?.(); } catch (_) {}
    }
    for (const skin of state.skinPalettes?.values?.() || []) try { skin.buffer.destroy(); } catch (_) {}
    state.skinPalettes?.clear?.();
    try { state.defaultSkinBuffer?.destroy?.(); } catch (_) {}
    state.defaultSkinBuffer = null;
    state.defaultSkinBindGroup = null;
    state.materials.clear();
    state.pipeline = null;
    state.pipelineTransparent = null;
  }
  const device = api.device;
  if (!device?.createShaderModule || !device?.createRenderPipeline ||
      !device?.createBindGroupLayout || !device?.createPipelineLayout) {
    throw new Error('WebGPU device cannot create PStudio material layouts and graphics pipelines.');
  }
  const module = device.createShaderModule({ label: 'PStudio Independent PBR Scene', code: WGSL });
  const shaderStage = globalThis.GPUShaderStage || { VERTEX: 1, FRAGMENT: 2 };
  const visibility = shaderStage.VERTEX | shaderStage.FRAGMENT;
  state.frameLayout = device.createBindGroupLayout({
    label: 'PStudio Frame Bind Group Layout',
    entries: [
      { binding: 0, visibility, buffer: { type: 'uniform', minBindingSize: 752 } },
      { binding: 1, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
      { binding: 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 3, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d', multisampled: false } },
      { binding: 4, visibility: shaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      { binding: 5, visibility: shaderStage.FRAGMENT, buffer: { type: 'read-only-storage', minBindingSize: SH_PROBE_BYTES } },
      { binding: 6, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
      { binding: 7, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 8, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } },
      { binding: 9, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } }
    ]
  });
  const materialEntries = [
    { binding: 0, visibility: shaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: 768 } }
  ];
  for (let slot = 0; slot < 10; slot += 1) {
    materialEntries.push({ binding: 1 + slot * 2, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d', multisampled: false } });
    materialEntries.push({ binding: 2 + slot * 2, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } });
  }
  materialEntries.push({ binding: 21, visibility: shaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array', multisampled: false } });
  materialEntries.push({ binding: 22, visibility: shaderStage.FRAGMENT, sampler: { type: 'filtering' } });
  state.materialLayout = device.createBindGroupLayout({ label: 'PStudio Material Bind Group Layout', entries: materialEntries });
  state.skinLayout = device.createBindGroupLayout({
    label: 'PStudio Skin Palette Layout',
    entries: [{ binding: 0, visibility: shaderStage.VERTEX, buffer: { type: 'read-only-storage', minBindingSize: 64 } }]
  });
  state.pipelineLayout = device.createPipelineLayout({ label: 'PStudio Scene Pipeline Layout', bindGroupLayouts: [state.frameLayout, state.materialLayout, state.skinLayout] });
  const vertex = {
    module, entryPoint: 'vs_main',
    buffers: [{
      arrayStride: 72, stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32x2' },
        { shaderLocation: 12, offset: 40, format: 'float32x4' },
        { shaderLocation: 13, offset: 56, format: 'float32x4' }
      ]
    }, {
      arrayStride: 128, stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x4' },
        { shaderLocation: 5, offset: 16, format: 'float32x4' },
        { shaderLocation: 6, offset: 32, format: 'float32x4' },
        { shaderLocation: 7, offset: 48, format: 'float32x4' },
        { shaderLocation: 8, offset: 64, format: 'float32x4' },
        { shaderLocation: 9, offset: 80, format: 'float32x4' },
        { shaderLocation: 10, offset: 96, format: 'float32x4' },
        { shaderLocation: 11, offset: 112, format: 'float32' }
      ]
    }]
  };
  const primitive = { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' };
  const depthStencil = { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less-equal' };
  state.pipeline = device.createRenderPipeline({
    label: 'PStudio Independent Scene PBR Opaque',
    layout: state.pipelineLayout, vertex,
    fragment: { module, entryPoint: 'fs_main', targets: [{ format }] },
    primitive, depthStencil
  });
  state.pipelineTransparent = device.createRenderPipeline({
    label: 'PStudio Independent Scene PBR Transparent',
    layout: state.pipelineLayout, vertex,
    fragment: {
      module, entryPoint: 'fs_main',
      targets: [{
        format,
        blend: {
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
        }
      }]
    },
    primitive,
    depthStencil: { ...depthStencil, depthWriteEnabled: false }
  });
  state.frameBuffer = device.createBuffer({
    label: 'PStudio Frame Uniforms', size: 752,
    usage: bufferUsage('UNIFORM') | bufferUsage('COPY_DST')
  });
  state.frameBindGroup = null;
  state.frameIblView = null;
  state.frameShadowView = null;
  state.pipelineKey = pipelineKey;
}
function ensureGeometry(state, device, geometry) {
  const cached = state.geometries.get(geometry.id);
  if (cached && cached.revision === geometry.revision) return cached;
  if (cached) {
    try { cached.vertexBuffer.destroy(); cached.indexBuffer?.destroy(); } catch (_) {}
    state.geometries.delete(geometry.id);
  }
  const vertexData = geometryVertexData(geometry);
  const vertexBuffer = createBuffer(device, vertexData, bufferUsage('VERTEX'), 'PStudio Geometry ' + geometry.id);
  const indices = geometry.indices || null;
  const indexBuffer = indices ? createBuffer(device, indices, bufferUsage('INDEX'), 'PStudio Indices ' + geometry.id) : null;
  const record = Object.freeze({
    revision: geometry.revision, vertexBuffer, indexBuffer,
    indexCount: indices?.length || 0,
    indexFormat: indices instanceof Uint32Array ? 'uint32' : 'uint16',
    vertexCount: geometry.positions.length / 3
  });
  state.geometries.set(geometry.id, record);
  return record;
}
function ensureTexture(state, device, texture) {
  const mipSemantic = texture.mipSemantic || (texture.format === 'rgba8unorm-srgb' ? 'color-srgb' : 'data');
  const useMipmaps = texture.useMipmaps !== false;
  const mipLevels = Array.isArray(texture.mipLevels) && texture.mipLevels.length
    ? texture.mipLevels
    : buildPStudioRgba8MipChain({
      width: texture.width, height: texture.height, data: texture.data,
      semantic: mipSemantic, generateMipmaps: useMipmaps
    });
  const cached = state.textures.get(texture.id);
  if (cached && cached.revision === texture.revision && cached.fingerprint === texture.fingerprint &&
      cached.mipSemantic === mipSemantic && cached.useMipmaps === useMipmaps &&
      cached.mipLevelCount === mipLevels.length) return cached;
  if (cached) {
    try { cached.texture.destroy(); } catch (_) {}
    state.textures.delete(texture.id);
  }
  const gpuTexture = device.createTexture({
    label: 'PStudio Texture ' + texture.id,
    size: [texture.width, texture.height, 1],
    mipLevelCount: mipLevels.length,
    format: texture.format || 'rgba8unorm-srgb',
    usage: TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_DST
  });
  for (let mipLevel = 0; mipLevel < mipLevels.length; mipLevel += 1) {
    const level = mipLevels[mipLevel];
    device.queue.writeTexture(
      { texture: gpuTexture, mipLevel },
      level.data,
      { bytesPerRow: level.width * 4, rowsPerImage: level.height },
      { width: level.width, height: level.height, depthOrArrayLayers: 1 }
    );
  }
  const record = Object.freeze({
    revision: texture.revision, fingerprint: texture.fingerprint,
    mipSemantic, useMipmaps, mipLevelCount: mipLevels.length,
    texture: gpuTexture, view: gpuTexture.createView()
  });
  state.textures.set(texture.id, record);
  return record;
}

function defaultTextureId(slot) {
  return slot === 'baseColor' ? '__pstudio-white-base-color' : '__pstudio-default-' + slot;
}
function ensureDefaultMaterialTexture(state, device, slot) {
  const id = defaultTextureId(slot);
  const cached = state.textures.get(id);
  if (cached) return cached;
  const normal = slot === 'normal' || slot === 'clearcoatNormal';
  const srgb = slot === 'baseColor' || slot === 'emissive';
  const texture = device.createTexture({
    label: 'PStudio Default ' + slot + ' Texture',
    size: [1, 1, 1],
    format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
    usage: TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_DST
  });
  const pixel = normal ? [128, 128, 255, 255] : [255, 255, 255, 255];
  device.queue.writeTexture({ texture }, new Uint8Array(pixel),
    { bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1, depthOrArrayLayers: 1 });
  const record = Object.freeze({ revision: 1, fingerprint: 0, texture, view: texture.createView() });
  state.textures.set(id, record);
  return record;
}

const MATERIAL_TEXTURE_SLOTS = Object.freeze([
  'baseColor', 'normal', 'metallicRoughness', 'metalness',
  'roughness', 'occlusion', 'emissive', 'alpha', 'transmission', 'thickness'
]);
const EXTENSION_TEXTURE_SLOTS = Object.freeze([
  'clearcoat', 'clearcoatRoughness', 'clearcoatNormal', 'sheenColor',
  'sheenRoughness', 'specular', 'specularColor'
]);
const ALL_MATERIAL_TEXTURE_SLOTS = Object.freeze([...MATERIAL_TEXTURE_SLOTS, ...EXTENSION_TEXTURE_SLOTS]);
function samplerForTexture(device, textureAsset, mipLevelCountOverride = null) {
  const magFilter = textureAsset?.magFilter || 'linear';
  const minFilter = textureAsset?.minFilter || 'linear';
  const mipLevelCount = Number.isSafeInteger(mipLevelCountOverride) && mipLevelCountOverride > 0
    ? mipLevelCountOverride
    : Math.max(1, Number(textureAsset?.mipLevels?.length) || 1);
  const useMipmaps = textureAsset?.useMipmaps !== false && mipLevelCount > 1;
  const mipmapFilter = useMipmaps ? (textureAsset?.mipmapFilter || 'linear') : 'nearest';
  const useAnisotropy = useMipmaps && magFilter === 'linear' && minFilter === 'linear' && mipmapFilter === 'linear';
  return device.createSampler({
    addressModeU: textureAsset?.addressModeU || 'repeat',
    addressModeV: textureAsset?.addressModeV || 'repeat',
    magFilter, minFilter, mipmapFilter,
    lodMinClamp: 0,
    lodMaxClamp: useMipmaps ? mipLevelCount - 1 : 0,
    maxAnisotropy: useAnisotropy ? 8 : 1
  });
}

function ensureExtensionTextureArray(device, textureAssets) {
  const width = Math.max(1, ...EXTENSION_TEXTURE_SLOTS.map(slot => Number(textureAssets[slot]?.width) || 1));
  const height = Math.max(1, ...EXTENSION_TEXTURE_SLOTS.map(slot => Number(textureAssets[slot]?.height) || 1));
  const maxDimension = Number(device.limits?.maxTextureDimension2D || 8192);
  const maxLayers = Number(device.limits?.maxTextureArrayLayers || 256);
  if (width > maxDimension || height > maxDimension || EXTENSION_TEXTURE_SLOTS.length > maxLayers) {
    throw new RangeError('PStudio material extension texture array exceeds this WebGPU device limits.');
  }
  const samplerSource = EXTENSION_TEXTURE_SLOTS.map(slot => textureAssets[slot]).find(Boolean) || null;
  if (samplerSource) {
    const samplerKey = source => [
      source.addressModeU || 'repeat', source.addressModeV || 'repeat',
      source.magFilter || 'linear', source.minFilter || 'linear',
      source.mipmapFilter || 'linear', source.useMipmaps !== false
    ].join('|');
    const expectedSampler = samplerKey(samplerSource);
    for (const slot of EXTENSION_TEXTURE_SLOTS) {
      const source = textureAssets[slot];
      if (source && samplerKey(source) !== expectedSampler) {
        throw new Error('PStudio extension texture array requires matching sampler state across extension maps.');
      }
    }
  }
  const useMipmaps = samplerSource?.useMipmaps !== false;
  const mipLevelCount = useMipmaps ? 1 + Math.floor(Math.log2(Math.max(width, height))) : 1;
  const texture = device.createTexture({
    label: 'PStudio Packed Material Extension Maps',
    size: { width, height, depthOrArrayLayers: EXTENSION_TEXTURE_SLOTS.length },
    dimension: '2d',
    mipLevelCount,
    format: 'rgba8unorm',
    usage: TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_DST
  });
  const ratios = {};
  const semanticBySlot = Object.freeze({
    clearcoat: 'data',
    clearcoatRoughness: 'data',
    clearcoatNormal: 'normal',
    sheenColor: 'color-srgb',
    sheenRoughness: 'data',
    specular: 'data',
    specularColor: 'color-srgb'
  });
  try {
    for (let layer = 0; layer < EXTENSION_TEXTURE_SLOTS.length; layer += 1) {
      const slot = EXTENSION_TEXTURE_SLOTS[layer];
      const source = textureAssets[slot];
      if (!source) { ratios[slot] = [1, 1]; continue; }
      let sourceWidth = 1, sourceHeight = 1;
      const padded = new Uint8Array(width * height * 4);
      padded.fill(255);
      if (source) {
        sourceWidth = Number(source.width);
        sourceHeight = Number(source.height);
        if (!Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) ||
            sourceWidth < 1 || sourceHeight < 1 ||
            !(source.data instanceof Uint8Array) || source.data.length !== sourceWidth * sourceHeight * 4) {
          throw new TypeError('PStudio extension map is not a valid RGBA8 image: ' + slot);
        }
        const sourceRowBytes = sourceWidth * 4, targetRowBytes = width * 4;
        for (let row = 0; row < height; row += 1) {
          const targetStart = row * targetRowBytes;
          if (row < sourceHeight) {
            padded.set(source.data.subarray(row * sourceRowBytes, (row + 1) * sourceRowBytes), targetStart);
            const edge = targetStart + (sourceWidth - 1) * 4;
            for (let column = sourceWidth; column < width; column += 1) {
              padded.set(padded.subarray(edge, edge + 4), targetStart + column * 4);
            }
          } else {
            padded.set(padded.subarray(targetStart - targetRowBytes, targetStart), targetStart);
          }
        }
      }
      const semantic = source?.mipSemantic || semanticBySlot[slot];
      const mipLevels = useMipmaps
        ? buildPStudioRgba8MipChain({ width, height, data: padded, semantic, copyBaseLevel: false })
        : [{ width, height, data: padded }];
      if (mipLevels.length !== mipLevelCount) {
        throw new Error('PStudio extension texture mip chain does not match the packed array dimensions: ' + slot);
      }
      for (let mipLevel = 0; mipLevel < mipLevels.length; mipLevel += 1) {
        const level = mipLevels[mipLevel];
        device.queue.writeTexture(
          { texture, mipLevel, origin: { x: 0, y: 0, z: layer } },
          level.data,
          { bytesPerRow: level.width * 4, rowsPerImage: level.height },
          { width: level.width, height: level.height, depthOrArrayLayers: 1 }
        );
      }
      ratios[slot] = [sourceWidth / width, sourceHeight / height];
    }
  } catch (error) {
    texture.destroy();
    throw error;
  }
  return Object.freeze({
    texture,
    view: texture.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: EXTENSION_TEXTURE_SLOTS.length }),
    sampler: samplerForTexture(device, samplerSource, mipLevelCount),
    ratios: Object.freeze(ratios)
  });
}
function ensureMaterial(state, device, material, textures) {
  const ids = material.textureIds || { baseColor: material.baseColorTextureId };
  const textureAssets = Object.fromEntries(MATERIAL_TEXTURE_SLOTS.map(slot => [
    slot, ids[slot] ? textures.get(ids[slot]) : null
  ]));
  const extensionTextureAssets = Object.fromEntries(EXTENSION_TEXTURE_SLOTS.map(slot => [
    slot, ids[slot] ? textures.get(ids[slot]) : null
  ]));
  const allTextureAssets = { ...textureAssets, ...extensionTextureAssets };
  const signature = JSON.stringify({
    baseColor: material.baseColor, emissive: material.emissive, metallic: material.metallic,
    roughness: material.roughness, opacity: material.opacity, alphaMode: material.alphaMode,
    doubleSided: material.doubleSided, normalScale: material.normalScale,
    occlusionStrength: material.occlusionStrength, alphaCutoff: material.alphaCutoff,
    clearcoat: material.clearcoat, clearcoatRoughness: material.clearcoatRoughness,
    sheen: material.sheen, sheenRoughness: material.sheenRoughness,
    sheenColor: material.sheenColor, specularColor: material.specularColor,
    specularIntensity: material.specularIntensity, emissiveStrength: material.emissiveStrength,
    transmission: material.transmission, thickness: material.thickness, ior: material.ior, clearcoatNormalScale: material.clearcoatNormalScale,
    attenuationDistance: material.attenuationDistance, attenuationColor: material.attenuationColor,
    unlit: material.unlit, textureIds: ids, textureTransforms: material.textureTransforms,
    textureRevisions: Object.fromEntries(ALL_MATERIAL_TEXTURE_SLOTS.map(slot => [
      slot, [allTextureAssets[slot]?.revision || 0, allTextureAssets[slot]?.fingerprint || 0]
    ]))
  });
  let record = state.materials.get(material.id);
  if (record && record.signature !== signature) {
    try { record.buffer.destroy(); record.extensionTexture?.destroy?.(); } catch (_) {}
    state.materials.delete(material.id);
    record = null;
  }
  if (!record) {
    const buffer = device.createBuffer({
      label: 'PStudio Material Uniform ' + material.id,
      size: 768,
      usage: bufferUsage('UNIFORM') | bufferUsage('COPY_DST')
    });
    const entries = [{ binding: 0, resource: { buffer, offset: 0, size: 768 } }];
    const records = {};
    for (let index = 0; index < MATERIAL_TEXTURE_SLOTS.length; index += 1) {
      const slot = MATERIAL_TEXTURE_SLOTS[index];
      const textureAsset = textureAssets[slot];
      const gpuTexture = textureAsset
        ? ensureTexture(state, device, textureAsset)
        : ensureDefaultMaterialTexture(state, device, slot);
      const sampler = samplerForTexture(device, textureAsset);
      records[slot] = { gpuTexture, sampler };
      entries.push({ binding: 1 + index * 2, resource: gpuTexture.view });
      entries.push({ binding: 2 + index * 2, resource: sampler });
    }
    const extensionArray = ensureExtensionTextureArray(device, extensionTextureAssets);
    entries.push({ binding: 21, resource: extensionArray.view });
    entries.push({ binding: 22, resource: extensionArray.sampler });
    const bindGroup = device.createBindGroup({ layout: state.materialLayout, entries });
    record = {
      buffer, bindGroup, signature, textures: records,
      extensionTexture: extensionArray.texture, extensionTextureRatios: extensionArray.ratios
    };
    state.materials.set(material.id, record);
  }
  const data = new Float32Array(192);
  data.set(material.baseColor || [1, 1, 1, 1], 0);
  data.set([
    material.metallic ?? 0, material.roughness ?? 0.7,
    material.normalScale ?? 1, material.opacity ?? 1
  ], 4);
  data.set([
    ...(material.emissive || [0, 0, 0]).slice(0, 3).map(Number),
    material.emissiveStrength ?? 1
  ], 8);
  data.set([
    ids.baseColor ? 1 : 0,
    ids.normal ? 1 : 0,
    ids.metallicRoughness ? 1 : 0,
    ids.occlusion ? 1 : 0
  ], 12);
  data.set([
    ids.emissive ? 1 : 0,
    ids.metalness ? 1 : 0,
    ids.roughness ? 1 : 0,
    ids.alpha ? 1 : 0
  ], 16);
  const alphaMode = material.alphaMode === 'mask' ? 1 : material.alphaMode === 'blend' ? 2 : 0;
  data.set([
    material.unlit === true || material.model === 'unlit' ? 1 : material.model === 'toon' ? 2 : 0,
    material.doubleSided === true ? 1 : 0,
    material.occlusionStrength ?? 1,
    material.alphaCutoff ?? 0.5
  ], 20);
  data.set([
    material.clearcoat ?? 0, material.clearcoatRoughness ?? 0,
    material.transmission ?? 0, alphaMode
  ], 24);
  data.set([
    ...(material.sheenColor || [0, 0, 0]).slice(0, 3).map(Number),
    material.sheen ?? 0
  ], 28);
  data.set([
    ...(material.specularColor || [1, 1, 1]).slice(0, 3).map(Number),
    material.specularIntensity ?? 1
  ], 32);
  data.set([ids.transmission ? 1 : 0, ids.thickness ? 1 : 0, 0, 0], 36);
  data.set([
    material.thickness ?? 0, material.ior ?? 1.5,
    Number.isFinite(Number(material.attenuationDistance)) ? Number(material.attenuationDistance) : 0, material.clearcoatNormalScale ?? 1
  ], 40);
  data.set([...(material.attenuationColor || [1, 1, 1]).slice(0, 3).map(Number), 1], 44);
  data.set([ids.clearcoat ? 1 : 0, ids.clearcoatRoughness ? 1 : 0, ids.clearcoatNormal ? 1 : 0, ids.sheenColor ? 1 : 0], 48);
  data.set([ids.sheenRoughness ? 1 : 0, ids.specular ? 1 : 0, ids.specularColor ? 1 : 0, 0], 52);
  const transforms = material.textureTransforms || {};
  ALL_MATERIAL_TEXTURE_SLOTS.forEach((slot, index) => {
    const transform = transforms[slot] || {};
    const offset = transform.offset || [0, 0];
    const scale = transform.scale || [1, 1];
    const rotation = Number(transform.rotation || 0);
    const ratio = EXTENSION_TEXTURE_SLOTS.includes(slot) ? record.extensionTextureRatios[slot] || [1, 1] : [1, 1];
    const base = 56 + index * 8;
    data.set([
      Number(offset[0] || 0) * ratio[0], Number(offset[1] || 0) * ratio[1],
      Number(scale[0] ?? 1) * ratio[0], Number(scale[1] ?? 1) * ratio[1]
    ], base);
    data.set([Math.cos(rotation), Math.sin(rotation), Number(transform.texCoord || 0), 0], base + 4);
  });
  device.queue.writeBuffer(record.buffer, 0, data);
  return record;
}

function ensureInstanceBatch(state, device, key, entities) {
  const instanceCount = entities.length;
  const floatsPerInstance = 32;
  const bytesPerInstance = floatsPerInstance * Float32Array.BYTES_PER_ELEMENT;
  let record = state.instances.get(key);
  if (!record || record.capacity < instanceCount) {
    const previous = record;
    let capacity = 1;
    while (capacity < instanceCount) capacity *= 2;
    const data = new Float32Array(capacity * floatsPerInstance);

    // Validate and pack the complete CPU batch before allocating or replacing
    // any GPU resource. Invalid transforms therefore cannot leak a new buffer
    // or destroy the last known-good batch.
    writeInstanceBatchData(data, entities);
    const buffer = device.createBuffer({
      label: 'PStudio Instance Batch ' + key,
      size: capacity * bytesPerInstance,
      usage: bufferUsage('VERTEX') | bufferUsage('COPY_DST')
    });
    record = { buffer, capacity, data, uploadView: null };
    state.instances.set(key, record);
    state.instanceCpuBufferAllocations = (state.instanceCpuBufferAllocations || 0) + 1;
    state.instanceCpuCapacityBytes = Math.max(0, (state.instanceCpuCapacityBytes || 0) - (previous?.data?.byteLength || 0)) + data.byteLength;
    try { previous?.buffer?.destroy?.(); } catch (_) {}
  } else {
    // Reuse one CPU staging allocation per batch. In steady state this path
    // writes into existing memory and does not create a typed-array view.
    writeInstanceBatchData(record.data, entities);
  }

  const data = record.data;
  const requiredFloats = instanceCount * floatsPerInstance;
  if (!record.uploadView || record.uploadView.length !== requiredFloats) {
    record.uploadView = data.subarray(0, requiredFloats);
  }
  device.queue.writeBuffer(record.buffer, 0, record.uploadView);
  state.instanceCpuUploadBytes = (state.instanceCpuUploadBytes || 0) + instanceCount * bytesPerInstance;
  return Object.freeze({ buffer: record.buffer, instanceCount });
}

function ensureDefaultSkinBindGroup(state, device) {
  if (!state.defaultSkinBuffer) {
    const identity = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
    state.defaultSkinBuffer = device.createBuffer({
      label: 'PStudio Identity Skin Palette',
      size: identity.byteLength,
      usage: bufferUsage('STORAGE') | bufferUsage('COPY_DST')
    });
    device.queue.writeBuffer(state.defaultSkinBuffer, 0, identity);
  }
  if (!state.defaultSkinBindGroup) {
    state.defaultSkinBindGroup = device.createBindGroup({
      layout: state.skinLayout,
      entries: [{ binding: 0, resource: { buffer: state.defaultSkinBuffer, offset: 0, size: 64 } }]
    });
  }
  return state.defaultSkinBindGroup;
}

function ensureGpuTimestampResources(state, device) {
  if (!device?.features?.has?.('timestamp-query') ||
      typeof device.createQuerySet !== 'function') return false;
  if (state.gpuTimestampQuerySet && state.gpuTimestampReadBuffer) return true;
  try {
    state.gpuTimestampQuerySet = device.createQuerySet({ label: 'PStudio Frame GPU Timestamps', type: 'timestamp', count: 2 });
    state.gpuTimestampResolveBuffer = device.createBuffer({
      label: 'PStudio Frame GPU Timestamp Resolve',
      size: GPU_TIMESTAMP_BYTES,
      usage: bufferUsage('QUERY_RESOLVE') | bufferUsage('COPY_SRC')
    });
    state.gpuTimestampReadBuffer = device.createBuffer({
      label: 'PStudio Frame GPU Timestamp Readback',
      size: GPU_TIMESTAMP_BYTES,
      usage: bufferUsage('COPY_DST') | bufferUsage('MAP_READ')
    });
    state.gpuTimestampAvailable = true;
    return true;
  } catch (error) {
    try { state.gpuTimestampQuerySet?.destroy?.(); } catch (_) {}
    try { state.gpuTimestampResolveBuffer?.destroy?.(); } catch (_) {}
    try { state.gpuTimestampReadBuffer?.destroy?.(); } catch (_) {}
    state.gpuTimestampQuerySet = null;
    state.gpuTimestampResolveBuffer = null;
    state.gpuTimestampReadBuffer = null;
    state.gpuTimestampAvailable = false;
    state.gpuTiming = {
      gpuRenderMs: null, gpuTimingFresh: false,
      gpuTimingAvailable: false, gpuTimingSource: 'timestamp-query',
      gpuTimingError: String(error?.message || error)
    };
    return false;
  }
}
function recordGpuTimestampFrame(state, device, encoder, sequence) {
  if (!state.gpuTimestampAvailable) return false;
  if (state.gpuTimestampReadPending) {
    state.gpuTiming = { ...(state.gpuTiming || {}), gpuTimingFresh: false };
    return false;
  }
  try {
    encoder.writeTimestamp(state.gpuTimestampQuerySet, 0);
    state.gpuTimestampEndPending = true;
    state.gpuTiming = {
      ...(state.gpuTiming || {}),
      gpuTimingFresh: false, gpuTimingAvailable: true,
      gpuTimingSource: 'timestamp-query',
      gpuRenderSourceFrameSequence: sequence
    };
    return true;
  } catch (error) {
    state.gpuTiming = {
      gpuRenderMs: null, gpuTimingFresh: false,
      gpuTimingAvailable: false, gpuTimingSource: 'timestamp-query',
      gpuTimingError: String(error?.message || error)
    };
    return false;
  }
}
function finishGpuTimestampFrame(state, encoder) {
  if (!state.gpuTimestampEndPending || state.gpuTimestampReadPending) return false;
  try {
    encoder.writeTimestamp(state.gpuTimestampQuerySet, 1);
    encoder.resolveQuerySet(state.gpuTimestampQuerySet, 0, 2, state.gpuTimestampResolveBuffer, 0);
    encoder.copyBufferToBuffer(state.gpuTimestampResolveBuffer, 0, state.gpuTimestampReadBuffer, 0, GPU_TIMESTAMP_BYTES);
    state.gpuTimestampEndPending = false;
    state.gpuTimestampReadPending = true;
    state.gpuTimestampSampleSequence = (state.gpuTimestampSampleSequence || 0) + 1;
    return true;
  } catch (error) {
    state.gpuTimestampEndPending = false;
    state.gpuTimestampReadPending = false;
    state.gpuTiming = {
      gpuRenderMs: null, gpuTimingFresh: false,
      gpuTimingAvailable: true, gpuTimingSource: 'timestamp-query',
      gpuTimingError: String(error?.message || error)
    };
    return false;
  }
}
function readGpuTimestampFrame(state, sequence) {
  if (!state.gpuTimestampReadPending) return false;
  const sampleSequence = state.gpuTimestampSampleSequence;
  const mapMode = globalThis.GPUMapMode?.READ ?? 1;
  state.gpuTimestampReadBuffer.mapAsync(mapMode, 0, GPU_TIMESTAMP_BYTES).then(() => {
    try {
      const range = state.gpuTimestampReadBuffer.getMappedRange(0, GPU_TIMESTAMP_BYTES);
      const ticks = new BigUint64Array(range);
      const start = ticks[0], end = ticks[1];
      if (end >= start) {
        state.gpuTiming = {
          gpuRenderMs: Number(end - start) / 1e6,
          gpuTimingFresh: true,
          gpuTimingAvailable: true,
          gpuTimingSource: 'timestamp-query',
          gpuRenderSourceFrameSequence: sequence,
          gpuRenderSampleSequence: sampleSequence,
          gpuRenderSampleAt: globalThis.performance?.now?.() ?? Date.now(),
          gpuRenderUnit: 'ms'
        };
      } else {
        state.gpuTiming = {
          gpuRenderMs: null, gpuTimingFresh: false,
          gpuTimingAvailable: true, gpuTimingSource: 'timestamp-query',
          gpuTimingError: 'GPU timestamp values were not monotonic.',
          gpuRenderSourceFrameSequence: sequence,
          gpuRenderSampleSequence: sampleSequence
        };
      }
    } finally {
      try { state.gpuTimestampReadBuffer.unmap(); } catch (_) {}
      state.gpuTimestampReadPending = false;
    }
  }).catch(error => {
    state.gpuTiming = {
      gpuRenderMs: null, gpuTimingFresh: false,
      gpuTimingAvailable: true, gpuTimingSource: 'timestamp-query',
      gpuTimingError: String(error?.message || error),
      gpuRenderSourceFrameSequence: sequence,
      gpuRenderSampleSequence: sampleSequence
    };
    state.gpuTimestampReadPending = false;
  });
  return true;
}

function ensureSkinPalette(state, device, entity) {
  if (!entity.skinId) return ensureDefaultSkinBindGroup(state, device);
  const matrices = entity.skinPalette;
  if (!Array.isArray(matrices) || !matrices.length || matrices.length > 256) {
    throw new TypeError('GPU skinning requires a 1–256 matrix palette: ' + entity.id);
  }
  const values = new Float32Array(matrices.length * 16);
  matrices.forEach((matrix, index) => values.set(matrix4(matrix, 'skin palette matrix ' + index), index * 16));
  let record = state.skinPalettes.get(entity.id);
  if (record && record.values.length !== values.length) {
    try { record.buffer.destroy(); } catch (_) {}
    state.skinPalettes.delete(entity.id);
    record = null;
  }
  if (!record) {
    const buffer = device.createBuffer({
      label: 'PStudio Skin Palette ' + entity.id,
      size: values.byteLength,
      usage: bufferUsage('STORAGE') | bufferUsage('COPY_DST')
    });
    device.queue.writeBuffer(buffer, 0, values);
    const bindGroup = device.createBindGroup({
      layout: state.skinLayout,
      entries: [{ binding: 0, resource: { buffer, offset: 0, size: values.byteLength } }]
    });
    record = { values: new Float32Array(values), buffer, bindGroup };
    state.skinPalettes.set(entity.id, record);
  } else {
    let changed = false;
    for (let index = 0; index < values.length; index += 1) {
      if (record.values[index] !== values[index]) { changed = true; break; }
    }
    if (changed) {
      // Keep the storage allocation and bind group stable across animated frames.
      // Recreating a GPU buffer for every changed joint palette causes avoidable
      // driver allocation churn and can stall the render queue.
      device.queue.writeBuffer(record.buffer, 0, values);
      record.values.set(values);
    }
  }
  return record.bindGroup;
}

function pruneSceneCaches(state, activeGeometryIds, activeMaterialIds, activeBatchKeys, activeTextureIds, activeSkinEntityIds) {
  for (const [id, record] of state.geometries) {
    if (activeGeometryIds.has(id)) continue;
    try { record.vertexBuffer.destroy(); record.indexBuffer?.destroy(); } catch (_) {}
    state.geometries.delete(id);
  }
  for (const [id, record] of state.materials) {
    if (activeMaterialIds.has(id)) continue;
    try { record.buffer.destroy(); record.extensionTexture?.destroy?.(); } catch (_) {}
    state.materials.delete(id);
  }
  for (const [key, record] of state.instances) {
    if (activeBatchKeys.has(key)) continue;
    try { record.buffer.destroy(); } catch (_) {}
    state.instanceCpuCapacityBytes = Math.max(0, (state.instanceCpuCapacityBytes || 0) - (record.data?.byteLength || 0));
    state.instances.delete(key);
  }
  for (const [id, record] of state.textures) {
    if (activeTextureIds.has(id)) continue;
    try { record.texture.destroy(); } catch (_) {}
    state.textures.delete(id);
  }
  for (const [id, record] of state.skinPalettes) {
    if (activeSkinEntityIds.has(id)) continue;
    try { record.buffer.destroy(); } catch (_) {}
    state.skinPalettes.delete(id);
  }
}

export function validatePStudioFrameUniforms(data) {
  return validatePStudioFloat32Payload(data, 'PGEI frame uniforms');
}

function updateFrameUniforms(state, device, frame, scene) {
  const vp = viewProjection(frame.view);
  const camera = vector3(frame.view?.cameraPosition || frame.view?.camera?.position, [0, 0, 3]);
  const lighting = scene.lighting || {};
  const sun = normalized3(lighting.sunDirection || scene.sunDirection, [0.35, -0.85, -0.38]);
  const sunColor = vector3(lighting.sunColor, [1, 0.96, 0.9]);
  const ambientSky = vector3(lighting.ambientSkyColor || lighting.ambientColor, [0.12, 0.15, 0.2]);
  const ambientGround = vector3(lighting.ambientGroundColor || lighting.ambientColor, [0.12, 0.15, 0.2]);
  const lights = lighting.lights || [];
  if (lights.length > 8) throw new RangeError('PStudio direct renderer supports up to eight additional scene lights.');
  const data = new Float32Array(188);
  data.set(vp, 0);
  data.set([camera[0], camera[1], camera[2], 1], 16);
  // IBL energy is independent of the direct key-light intensity.
  data.set([sun[0], sun[1], sun[2], Number(lighting.environmentIntensity ?? 1)], 20);
  data.set([sunColor[0], sunColor[1], sunColor[2], Number(lighting.sunIntensity ?? 3)], 24);
  data.set([ambientSky[0], ambientSky[1], ambientSky[2], Number(lighting.ambientIntensity ?? 1)], 28);
  data.set([ambientGround[0], ambientGround[1], ambientGround[2], 0], 32);
  data.set([lights.length, frame.renderTarget?.shadowView ? 1 : 0, Math.max(0, Number(frame.renderTarget?.iblMaxMipLevel) || 0), frame.renderTarget?.linearOutput === true ? 1 : 0], 36);
  const shadowViewProjection = frame.renderTarget?.shadowViewProjection || frame.shadowViewProjection ||
    [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  data.set(matrix4(shadowViewProjection, 'shadowViewProjection'), 168);
  const requestedExposure = Number(frame.toneMapping?.exposure ?? frame.quality?.toneMappingExposure ?? lighting.toneMappingExposure ?? 1.12);
  data.set([Number.isFinite(requestedExposure) ? Math.max(0, requestedExposure) : 1.12, 0, 0, 0], 184);
  lights.forEach((light, index) => {
    const offset = 40 + index * 16;
    const type = light.type === 'point' ? 1 : light.type === 'spot' ? 2 : 0;
    data.set([...(light.position || [0, 0, 0]), type], offset);
    data.set([...(light.direction || [0, -1, 0]), Number(light.range || 0)], offset + 4);
    data.set([...(light.color || [1, 1, 1]), Number(light.intensity ?? 1)], offset + 8);
    data.set([Number(light.innerConeCos ?? 0.9), Number(light.outerConeCos ?? 0.8), 0, 0], offset + 12);
  });
  validatePStudioFrameUniforms(data);
  device.queue.writeBuffer(state.frameBuffer, 0, data);
  updateSHProbeBuffer(state, device, lighting);
}
function updateSHProbeBuffer(state, device, lighting = {}) {
  if (!state.shProbeBuffer) {
    state.shProbeBuffer = device.createBuffer({
      label: 'PStudio Spatial SH Probe Field',
      size: SH_PROBE_BYTES,
      usage: bufferUsage('STORAGE') | bufferUsage('COPY_DST')
    });
  }
  const probes = lighting.shProbes || EMPTY_SH_PROBES;
  const grid = lighting.shGrid || null;
  const visibility = lighting.shVisibility || lighting.shVisibilityMatrix || null;

  // Scene lighting descriptors are immutable. If their identities have not
  // changed, the packed GPU field is identical and no upload is necessary.
  if (state.shProbeUploadValid === true &&
      state.shProbeSource === probes && state.shProbeGridSource === grid &&
      state.shProbeVisibilitySource === visibility) {
    state.shProbeUploadCacheHits = (state.shProbeUploadCacheHits || 0) + 1;
    return false;
  }

  // Reuse a single CPU staging allocation for the lifetime of this renderer.
  if (!state.shProbeStagingBuffer) {
    state.shProbeStagingBuffer = new ArrayBuffer(SH_PROBE_BYTES);
    state.shProbeStagingFloats = new Float32Array(state.shProbeStagingBuffer);
    state.shProbeStagingUints = new Uint32Array(state.shProbeStagingBuffer);
    state.shProbeCpuBufferAllocations = (state.shProbeCpuBufferAllocations || 0) + 1;
  }
  const floats = state.shProbeStagingFloats;
  const uints = state.shProbeStagingUints;
  floats.fill(0);
  const visibilityFloatOffset = (64 + SH_PROBE_COUNT * 160) / 4;
  const visibilityFloatCount = SH_PROBE_COUNT * SH_PROBE_COUNT;
  floats.fill(1, visibilityFloatOffset, visibilityFloatOffset + visibilityFloatCount);
  if (visibility != null) {
    if (!Array.isArray(visibility) || visibility.length !== probes.length) {
      throw new TypeError('PGEI SH visibility must match the spatial probe count.');
    }
    for (let targetIndex = 0; targetIndex < probes.length; targetIndex += 1) {
      const row = visibility[targetIndex];
      if ((!Array.isArray(row) && !ArrayBuffer.isView(row)) || row.length !== probes.length) {
        throw new TypeError('PGEI SH visibility rows must match the spatial probe count.');
      }
      for (let sourceIndex = 0; sourceIndex < probes.length; sourceIndex += 1) {
        const value = Number(row[sourceIndex]);
        if (!Number.isFinite(value) || value < 0 || value > 1) {
          throw new RangeError('PGEI SH visibility transmission must be within [0, 1].');
        }
        floats[visibilityFloatOffset + targetIndex * SH_PROBE_COUNT + sourceIndex] = value;
      }
    }
  }
  if (grid) {
    floats[0] = grid.min[0]; floats[1] = grid.min[1]; floats[2] = grid.min[2]; floats[3] = 1;
    floats[4] = grid.max[0]; floats[5] = grid.max[1]; floats[6] = grid.max[2]; floats[7] = 0;
    uints[8] = grid.dimensions[0]; uints[9] = grid.dimensions[1];
    uints[10] = grid.dimensions[2]; uints[11] = 1;
  }
  uints[12] = Math.min(probes.length, SH_PROBE_COUNT);
  const base = 16;
  for (let index = 0; index < Math.min(probes.length, SH_PROBE_COUNT); index += 1) {
    const probe = probes[index];
    const offset = base + index * 40;
    floats[offset] = probe.position[0];
    floats[offset + 1] = probe.position[1];
    floats[offset + 2] = probe.position[2];
    floats[offset + 3] = 1;
    const safeCoefficients = sanitizePStudioSHCoefficients(
      probe.coefficients,
      'PGEI GPU SH probe ' + index + ' coefficients'
    );
    for (let coefficient = 0; coefficient < 9; coefficient += 1) {
      const source = coefficient * 3;
      const target = offset + 4 + coefficient * 4;
      floats[target] = safeCoefficients[source];
      floats[target + 1] = safeCoefficients[source + 1];
      floats[target + 2] = safeCoefficients[source + 2];
    }
  }
  validatePStudioFloat32Payload(floats, 'PGEI spatial SH probe field');
  device.queue.writeBuffer(state.shProbeBuffer, 0, state.shProbeStagingBuffer);
  state.shProbeSource = probes;
  state.shProbeGridSource = grid;
  state.shProbeVisibilitySource = visibility;
  state.shProbeUploadValid = true;
  state.shProbeGpuUploadCount = (state.shProbeGpuUploadCount || 0) + 1;
  state.shProbeUploadedBytes = (state.shProbeUploadedBytes || 0) + SH_PROBE_BYTES;
  return true;
}
function ensureFrameBindGroup(state, device, target = {}) {
  if (!state.shProbeBuffer) {
    state.shProbeBuffer = device.createBuffer({ label: 'PStudio Spatial SH Probe Field', size: SH_PROBE_BYTES, usage: bufferUsage('STORAGE') | bufferUsage('COPY_DST') });
    device.queue.writeBuffer(state.shProbeBuffer, 0, new ArrayBuffer(SH_PROBE_BYTES));
  }
  if (!state.defaultIblTexture) {
    state.defaultIblTexture = device.createTexture({
      label: 'PStudio Neutral IBL Fallback',
      size: [1, 1, 1], format: 'rgba8unorm',
      usage: TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_DST
    });
    device.queue.writeTexture({ texture: state.defaultIblTexture }, new Uint8Array([128,128,128,255]),
      { bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1, depthOrArrayLayers: 1 });
    state.defaultIblView = state.defaultIblTexture.createView();
  }
  if (!state.defaultShadowTexture) {
    state.defaultShadowTexture = device.createTexture({
      label: 'PStudio Neutral Shadow Fallback',
      size: [1, 1, 1], format: 'depth32float',
      usage: TEXTURE_USAGE.RENDER_ATTACHMENT | TEXTURE_USAGE.TEXTURE_BINDING
    });
    state.defaultShadowView = state.defaultShadowTexture.createView();
  }
  const iblView = target.iblView || state.defaultIblView;
  const shadowView = target.shadowView || state.defaultShadowView;
  if (!state.defaultBrdfLutTexture) {
    state.defaultBrdfLutTexture = device.createTexture({ label: 'PStudio Neutral BRDF LUT', size: [1, 1, 1], format: 'rgba8unorm', usage: TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_DST });
    device.queue.writeTexture({ texture: state.defaultBrdfLutTexture }, new Uint8Array([255, 0, 0, 255]), { bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1, depthOrArrayLayers: 1 });
    state.defaultBrdfLutView = state.defaultBrdfLutTexture.createView();
  }
  const brdfLutView = target.brdfLutView || state.defaultBrdfLutView;
  if (!state.defaultDiffuseIblTexture) {
    state.defaultDiffuseIblTexture = device.createTexture({ label: 'PStudio Neutral Diffuse IBL', size: [1,1,1], format: 'rgba8unorm', usage: TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_DST });
    device.queue.writeTexture({ texture: state.defaultDiffuseIblTexture }, new Uint8Array([128,128,128,255]), { bytesPerRow:4, rowsPerImage:1 }, { width:1,height:1,depthOrArrayLayers:1 });
    state.defaultDiffuseIblView = state.defaultDiffuseIblTexture.createView();
  }
  const diffuseIblView = target.iblDiffuseView || state.defaultDiffuseIblView;
  if (state.frameBindGroup && state.frameIblView === iblView && state.frameShadowView === shadowView && state.frameBrdfLutView === brdfLutView && state.frameDiffuseIblView === diffuseIblView) return;
  state.iblSampler ||= device.createSampler({ addressModeU: 'repeat', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' });
  state.shadowSampler ||= device.createSampler({ compare: 'less-equal', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  state.brdfLutSampler ||= device.createSampler({ addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' });
  state.diffuseIblSampler ||= device.createSampler({ addressModeU: 'repeat', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' });
  state.frameBindGroup = device.createBindGroup({
    layout: state.frameLayout,
    entries: [
      { binding: 0, resource: { buffer: state.frameBuffer, offset: 0, size: 752 } },
      { binding: 1, resource: iblView },
      { binding: 2, resource: state.iblSampler },
      { binding: 3, resource: shadowView },
      { binding: 4, resource: state.shadowSampler },
      { binding: 5, resource: { buffer: state.shProbeBuffer, offset: 0, size: SH_PROBE_BYTES } },
      { binding: 6, resource: brdfLutView },
      { binding: 7, resource: state.brdfLutSampler },
      { binding: 8, resource: diffuseIblView },
      { binding: 9, resource: state.diffuseIblSampler }
    ]
  });
  state.frameIblView = iblView;
  state.frameShadowView = shadowView;
  state.frameBrdfLutView = brdfLutView;
  state.frameDiffuseIblView = diffuseIblView;
}

function ensureDepthTarget(state, api, target = {}) {
  const device = api.device, canvas = api.canvas;
  const width = Math.max(1, Number(target.width || canvas?.width) || 1);
  const height = Math.max(1, Number(target.height || canvas?.height) || 1);
  const format = target.depthFormat || 'depth24plus';
  if (state.depthTexture && state.depthWidth === width && state.depthHeight === height && state.depthFormat === format) return;
  try { state.depthTexture?.destroy?.(); } catch (_) {}
  const usage = (globalThis.GPUTextureUsage || TEXTURE_USAGE).RENDER_ATTACHMENT;
  state.depthTexture = device.createTexture({ label: 'PStudio Independent Scene Depth', size: [width, height, 1], format, usage });
  state.depthWidth = width;
  state.depthHeight = height;
  state.depthFormat = format;
}
function disposeSceneRuntime(state) {
  for (const record of state.geometries.values()) {
    try { record.vertexBuffer.destroy(); record.indexBuffer?.destroy(); } catch (_) {}
  }
  for (const record of state.materials.values()) { try { record.buffer.destroy(); record.extensionTexture?.destroy?.(); } catch (_) {} }
  for (const record of state.instances.values()) try { record.buffer.destroy(); } catch (_) {}
  for (const record of state.textures.values()) try { record.texture.destroy(); } catch (_) {}
  for (const record of state.skinPalettes?.values?.() || []) try { record.buffer.destroy(); } catch (_) {}
  try { state.defaultSkinBuffer?.destroy?.(); } catch (_) {}
  try {
    state.frameBuffer?.destroy?.(); state.depthTexture?.destroy?.(); state.shProbeBuffer?.destroy?.();
    state.gpuTimestampQuerySet?.destroy?.(); state.gpuTimestampResolveBuffer?.destroy?.(); state.gpuTimestampReadBuffer?.destroy?.();
    state.defaultIblTexture?.destroy?.(); state.defaultShadowTexture?.destroy?.(); state.defaultBrdfLutTexture?.destroy?.(); state.defaultDiffuseIblTexture?.destroy?.();
  } catch (_) {}
  state.geometries.clear();
  state.materials.clear();
  state.instances.clear();
  // Per-batch CPU staging arrays are released with their GPU buffers.
  // Keep cumulative allocation/upload counters, but report zero live capacity.
  state.instanceCpuCapacityBytes = 0;
  state.textures.clear();
  state.skinPalettes?.clear?.();
  state.defaultSkinBuffer = null;
  state.defaultSkinBindGroup = null;
  state.skinLayout = null;
  state.pipeline = null;
  state.pipelineTransparent = null;
  state.pipelineKey = null;
  state.frameLayout = null;
  state.materialLayout = null;
  state.pipelineLayout = null;
  state.frameBuffer = null;
  state.shProbeBuffer = null;
  state.shProbeStagingBuffer = null;
  state.shProbeStagingFloats = null;
  state.shProbeStagingUints = null;
  state.shProbeSource = null;
  state.shProbeGridSource = null;
  state.shProbeUploadValid = false;
  state.frameBindGroup = null;
  state.frameIblView = null;
  state.frameShadowView = null;
  state.frameBrdfLutView = null;
  state.frameDiffuseIblView = null;
  state.defaultIblTexture = null;
  state.defaultShadowTexture = null;
  state.defaultBrdfLutTexture = null;
  state.defaultDiffuseIblTexture = null;
  state.gpuTimestampQuerySet = null;
  state.gpuTimestampResolveBuffer = null;
  state.gpuTimestampReadBuffer = null;
  state.gpuTimestampAvailable = false;
  state.gpuTimestampEndPending = false;
  state.gpuTimestampReadPending = false;
  state.gpuTiming = null;
  state.defaultIblView = null;
  state.defaultShadowView = null;
  state.iblSampler = null;
  state.shadowSampler = null;
  state.depthTexture = null;
  state.depthWidth = 0;
  state.depthHeight = 0;
}

/** Draw a PStudio scene asset through the direct WebGPU API, without a Three.js renderer. */
export function renderPStudioGraphicsSceneFrame(frame, api, state = {}) {
  let scene = frame?.scene;
  if (!scene || scene.kind !== 'pstudio-graphics-scene-asset') return false;
  const animation = frame.animation || (frame.animationClipId ? {
    clipId: frame.animationClipId,
    timeSeconds: frame.timeSeconds ?? 0,
    loop: frame.animationLoop === true
  } : null);
  if (animation?.clipId) {
    scene = evaluatePStudioSceneAnimation(
      scene, animation.clipId, animation.timeSeconds ?? frame.timeSeconds ?? 0,
      { loop: animation.loop === true, gpuSkinning: true }
    );
  }
  state = state && typeof state === 'object' ? state : {};
  const sourceProbes = scene.lighting?.shProbes || [];
  if (sourceProbes.length) {
    const bounceSettings = {
      bounces: frame.gi?.bounces ?? frame.giBounces ?? 2,
      bounceEnergy: frame.gi?.bounceEnergy ?? frame.giBounceEnergy ?? 0.22,
      radius: frame.gi?.radius ?? frame.giRadius ?? 8
    };
    const visibility = scene.lighting?.shVisibility ?? scene.lighting?.shVisibilityMatrix ?? null;
    const cacheKey = String(scene.id) + '@' + String(scene.revision) + ':' +
      JSON.stringify([bounceSettings, sourceProbes, visibility]);
    state.giProbeCache ||= { key: '', probes: null, diagnostics: null };
    if (state.giProbeCache.key !== cacheKey) {
      const solution = solvePStudioSHMultiBounce({
        probes: sourceProbes,
        visibility,
        ...bounceSettings
      });
      state.giProbeCache = { key: cacheKey, probes: solution.probes, diagnostics: solution.diagnostics };
    }
    scene = { ...scene, lighting: { ...scene.lighting, shProbes: state.giProbeCache.probes } };
  }
  const geometryById = new Map((scene.geometries || []).map(geometry => [geometry.id, geometry]));
  const requiresBindPose = scene.entities?.some(entity => {
    if (!entity.visible) return false;
    const geometry = geometryById.get(entity.geometryId);
    return !!entity.skinId || !!geometry?.morphTargets?.length;
  });
  if (requiresBindPose && !animation?.clipId) {
    const cacheKey = String(scene.id) + "@" + String(scene.revision);
    state.bindPoseCache ||= new Map();
    if (!state.bindPoseCache.has(cacheKey)) {
      state.bindPoseCache.clear();
      state.bindPoseCache.set(cacheKey, evaluatePStudioSceneBindPose(scene, { gpuSkinning: true }));
    }
    scene = state.bindPoseCache.get(cacheKey);
  }
  state.geometries ||= new Map();
  state.materials ||= new Map();
  state.instances ||= new Map();
  state.textures ||= new Map();
  state.skinPalettes ||= new Map();
  state.pipelineTransparent ||= null;
  const { geometries, materials, textures } = validatePStudioWebGPUSceneAsset(scene, frame.renderTarget);
  validateSceneInstanceTransforms(scene);
  const device = api?.device;
  const target = frame.renderTarget || {};
  // Keep the exact canvas surface texture used by this render pass. Reading a
  // later getCurrentTexture() after presentation may return a different frame.
  const surfaceTexture = target.colorView ? null : api?.getCurrentSurfaceTexture?.() || null;
  const surfaceView = target.colorView || (surfaceTexture
    ? surfaceTexture.createView()
    : api?.getCurrentSurfaceView?.());
  if (!device?.createCommandEncoder || !surfaceView) throw new Error('PStudio WebGPU scene rendering requires a configured WebGPU surface or explicit Render Graph colorView.');
  ensurePipeline(state, api, target);
  if (!target.depthView) ensureDepthTarget(state, api, target);
  const gpuTimestampEnabled = ensureGpuTimestampResources(state, device);
  state.renderFrameSequence = (state.renderFrameSequence || 0) + 1;
  const frameSequence = state.renderFrameSequence;
  updateFrameUniforms(state, device, frame, scene);
  ensureFrameBindGroup(state, device, target);
  const encoder = device.createCommandEncoder({ label: 'PStudio Independent Scene Frame' });
  const gpuTimestampStarted = gpuTimestampEnabled && recordGpuTimestampFrame(state, device, encoder, frameSequence);
  const pass = encoder.beginRenderPass({
    label: 'PStudio Independent Scene PBR Pass',
    colorAttachments: [{
      view: surfaceView,
      clearValue: normalizeColorAttachmentClearValue(
        target.clearColor || scene.clearColor,
        [0.015, 0.025, 0.04, 1]
      ),
      loadOp: target.loadOp || 'clear', storeOp: target.storeOp || 'store'
    }],
    depthStencilAttachment: {
      view: target.depthView || state.depthTexture.createView(),
      depthClearValue: target.depthClearValue ?? 1,
      depthLoadOp: target.depthLoadOp || 'clear',
      depthStoreOp: target.depthStoreOp || 'store'
    }
  });
  pass.setBindGroup(0, state.frameBindGroup);

  // One draw per unique geometry/material pair, with transforms supplied as
  // instance-rate vertex data. This reduces CPU submission and bind-group churn
  // for repeated assets such as foliage, props and modular scene pieces.
  const batches = new Map();
  const activeGeometryIds = new Set();
  const activeMaterialIds = new Set();
  const activeBatchKeys = new Set();
  const activeTextureIds = new Set();
  const activeSkinEntityIds = new Set();
  const textureSlots = MATERIAL_TEXTURE_SLOTS;
  for (const entity of scene.entities) {
    if (!entity.visible) continue;
    const geometry = geometries.get(entity.geometryId);
    const drawGroups = geometry.groups?.length ? geometry.groups : [{ start: 0, count: geometry.indices?.length || geometry.vertexCount, materialIndex: 0 }];
    for (const group of drawGroups) {
      const materialId = entity.materialIds[group.materialIndex];
      const material = materials.get(materialId);
      const transparent = material.alphaMode === 'blend' || Number(material.opacity ?? 1) < 1 || Number(material.baseColor?.[3] ?? 1) < 1;
      const key = JSON.stringify([entity.geometryId, materialId, group.start, group.count, transparent || entity.skinId ? entity.id : null]);
      let batch = batches.get(key);
      if (!batch) {
        batch = { key, geometryId: entity.geometryId, materialId, start: group.start, count: group.count, entities: [], transparent };
        batches.set(key, batch);
      }
      batch.entities.push(entity);
      if (entity.skinId) activeSkinEntityIds.add(entity.id);
      activeGeometryIds.add(entity.geometryId);
      activeMaterialIds.add(materialId);
      const ids = material.textureIds || { baseColor: material.baseColorTextureId };
      for (const slot of textureSlots) {
        if (ids[slot]) activeTextureIds.add(ids[slot]);
        else activeTextureIds.add(defaultTextureId(slot));
      }
      activeBatchKeys.add(key);
    }
  }
  pruneSceneCaches(state, activeGeometryIds, activeMaterialIds, activeBatchKeys, activeTextureIds, activeSkinEntityIds);
  const camera = vector3(frame.view?.cameraPosition || frame.view?.camera?.position, [0, 0, 3]);
  const batchDistance = batch => {
    const entity = batch.entities[0], matrix = entity.matrixWorld;
    const dx = Number(matrix[12]) - camera[0], dy = Number(matrix[13]) - camera[1], dz = Number(matrix[14]) - camera[2];
    return dx * dx + dy * dy + dz * dz;
  };
  const orderedBatches = [...batches.values()].sort((a, b) =>
    Number(a.transparent) - Number(b.transparent) ||
    (a.transparent ? batchDistance(b) - batchDistance(a) : 0)
  );
  for (const batch of orderedBatches) {
    const geometry = geometries.get(batch.geometryId);
    const material = materials.get(batch.materialId);
    const gpuGeometry = ensureGeometry(state, device, geometry);
    const gpuMaterial = ensureMaterial(state, device, material, textures);
    const gpuInstances = ensureInstanceBatch(state, device, batch.key, batch.entities);
    pass.setPipeline(batch.transparent ? state.pipelineTransparent : state.pipeline);
    pass.setBindGroup(1, gpuMaterial.bindGroup);
    pass.setBindGroup(2, ensureSkinPalette(state, device, batch.entities[0]));
    pass.setVertexBuffer(0, gpuGeometry.vertexBuffer);
    pass.setVertexBuffer(1, gpuInstances.buffer);
    if (gpuGeometry.indexBuffer) {
      pass.setIndexBuffer(gpuGeometry.indexBuffer, gpuGeometry.indexFormat);
      pass.drawIndexed(batch.count, gpuInstances.instanceCount, batch.start, 0, 0);
    } else pass.draw(batch.count, gpuInstances.instanceCount, batch.start, 0);
  }
  pass.end();
  const readback = frame.readbackRequest || null;
  if (readback) {
    if (!surfaceTexture || typeof encoder.copyTextureToBuffer !== 'function') {
      throw new Error('PGEI GPU readback requires the active canvas surface texture and copyTextureToBuffer support.');
    }
    const width = Math.floor(Number(readback.width));
    const height = Math.floor(Number(readback.height));
    const bytesPerRow = Math.floor(Number(readback.bytesPerRow));
    if (!readback.buffer || width !== Number(api.canvas?.width) || height !== Number(api.canvas?.height) ||
        bytesPerRow < width * 4 || bytesPerRow % 256 !== 0) {
      throw new TypeError('PGEI GPU readback request has an invalid buffer, extent, or 256-byte row pitch.');
    }
    encoder.copyTextureToBuffer(
      { texture: surfaceTexture },
      { buffer: readback.buffer, offset: 0, bytesPerRow, rowsPerImage: height },
      { width, height, depthOrArrayLayers: 1 }
    );
  }
  if (gpuTimestampStarted) finishGpuTimestampFrame(state, encoder);
  device.queue.submit([encoder.finish()]);
  if (gpuTimestampStarted) readGpuTimestampFrame(state, frameSequence);
  return true;
}

/**
 * Backend adapter for PStudio-owned scene assets. Three.js may feed the importer,
 * but no Three.js object or runtime is retained by this renderer.
 */
export function createPStudioWebGPUSceneAdapter(options = {}) {
  const state = { pipeline: null, frameBuffer: null, frameBindGroup: null, depthTexture: null, depthWidth: 0, depthHeight: 0, geometries: new Map(), materials: new Map(), textures: new Map(), instances: new Map(), skinPalettes: new Map() };
  const core = createPStudioWebGPUCoreAdapter({
    ...options,
    renderFrame: (frame, backend) => renderPStudioGraphicsSceneFrame(frame, backend, state)
  });
  return Object.freeze({
    descriptor: Object.freeze({
      ...core.descriptor,
      id: String(options.id || 'pstudio.webgpu.independent-scene'),
      priority: Number.isFinite(Number(options.priority)) ? Number(options.priority) : 250,
      features: Object.freeze(['gpu-resources', 'wgsl', 'pbr-scene', 'depth-buffer', 'direct-webgpu', 'three-independent']),
      metadata: Object.freeze({ implementation: 'PStudio-owned WebGPU PBR scene renderer', vendorNeutral: true, rendererOwnership: 'PStudio' })
    }),
    supports: core.supports,
    async initialize(context = {}) {
      const handle = await core.initialize(context);
      let disposed = false;
      return Object.freeze({
        backend: 'webgpu',
        deviceLost: handle.deviceLost,
        render: frame => !disposed && handle.render(frame),
        resize: (width, height, pixelRatio) => !disposed && handle.resize(width, height, pixelRatio),
        waitIdle: optionsArg => !disposed ? handle.waitIdle(optionsArg) : Promise.resolve(false),
        getCapabilities: () => handle.getCapabilities(),
        getDevice: () => handle.getDevice?.() || null,
        getCurrentSurfaceView: () => handle.getCurrentSurfaceView?.() || null,
        getCurrentSurfaceTexture: () => handle.getCurrentSurfaceTexture?.() || null,
        getMetrics: () => Object.freeze({
          ...(state.gpuTiming || { gpuRenderMs: null, gpuTimingFresh: false, gpuTimingAvailable: false, gpuTimingSource: 'timestamp-query' }),
          gpuRenderFrameSequence: Number(state.renderFrameSequence) || 0,
          instanceCpuBufferAllocations: Number(state.instanceCpuBufferAllocations) || 0,
          instanceCpuCapacityBytes: Number(state.instanceCpuCapacityBytes) || 0,
          instanceCpuUploadBytes: Number(state.instanceCpuUploadBytes) || 0,
          shProbeCpuBufferAllocations: Number(state.shProbeCpuBufferAllocations) || 0,
          shProbeGpuUploadCount: Number(state.shProbeGpuUploadCount) || 0,
          shProbeUploadCacheHits: Number(state.shProbeUploadCacheHits) || 0,
          shProbeUploadedBytes: Number(state.shProbeUploadedBytes) || 0
        }),
        dispose() {
          if (disposed) return false;
          disposed = true;
          disposeSceneRuntime(state);
          return handle.dispose() !== false;
        }
      });
    }
  });
}

export const PSTUDIO_WEBGPU_SCENE_WGSL = WGSL;
