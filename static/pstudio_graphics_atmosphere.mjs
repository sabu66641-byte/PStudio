/**
 * PStudio-owned atmospheric scattering layer for the direct WebGPU Graphics Core.
 * The shared GENESIS environment state remains the authoritative frame input.
 */
export const PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL = String.raw`
const PSTUDIO_ATMOSPHERE_RADIANCE_SCALE: f32 = 45.0;
const PSTUDIO_ATMOSPHERE_PI: f32 = 3.141592653589793;

fn pstudioRayleighPhase(cosTheta: f32) -> f32 {
    return 3.0 * (1.0 + cosTheta * cosTheta) / (16.0 * PSTUDIO_ATMOSPHERE_PI);
}
fn pstudioMiePhase(cosTheta: f32, anisotropy: f32) -> f32 {
    let g = clamp(anisotropy, -0.92, 0.92);
    let g2 = g * g;
    let denominator = max(1.0 + g2 - 2.0 * g * clamp(cosTheta, -1.0, 1.0), 0.0001);
    return (1.0 - g2) / (4.0 * PSTUDIO_ATMOSPHERE_PI * denominator * sqrt(denominator));
}
fn pstudioAtmosphereDensity(height: f32, scaleHeight: f32) -> f32 {
    return exp(-max(height, 0.0) / max(scaleHeight, 0.001));
}
fn pstudioAtmosphereHash3(p: vec3<f32>) -> f32 {
    return fract(sin(dot(p, vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
}
fn pstudioAtmosphereNoise3(p: vec3<f32>) -> f32 {
    let cell = floor(p);
    let local = fract(p);
    let smoothLocal = local * local * (vec3<f32>(3.0) - 2.0 * local);
    let c000 = pstudioAtmosphereHash3(cell + vec3<f32>(0.0, 0.0, 0.0));
    let c100 = pstudioAtmosphereHash3(cell + vec3<f32>(1.0, 0.0, 0.0));
    let c010 = pstudioAtmosphereHash3(cell + vec3<f32>(0.0, 1.0, 0.0));
    let c110 = pstudioAtmosphereHash3(cell + vec3<f32>(1.0, 1.0, 0.0));
    let c001 = pstudioAtmosphereHash3(cell + vec3<f32>(0.0, 0.0, 1.0));
    let c101 = pstudioAtmosphereHash3(cell + vec3<f32>(1.0, 0.0, 1.0));
    let c011 = pstudioAtmosphereHash3(cell + vec3<f32>(0.0, 1.0, 1.0));
    let c111 = pstudioAtmosphereHash3(cell + vec3<f32>(1.0, 1.0, 1.0));
    let x00 = mix(c000, c100, smoothLocal.x);
    let x10 = mix(c010, c110, smoothLocal.x);
    let x01 = mix(c001, c101, smoothLocal.x);
    let x11 = mix(c011, c111, smoothLocal.x);
    return mix(mix(x00, x10, smoothLocal.y), mix(x01, x11, smoothLocal.y), smoothLocal.z);
}
fn pstudioAtmosphereCloudDensity(worldPosition: vec3<f32>, wind: vec2<f32>, timeSeconds: f32, coverage: f32, density: f32) -> f32 {
    let drift = vec3<f32>(wind.x * timeSeconds, 0.0, wind.y * timeSeconds);
    let p = (worldPosition + drift) * 0.0018;
    let base = pstudioAtmosphereNoise3(p) * 0.58
        + pstudioAtmosphereNoise3(p * 2.03 + vec3<f32>(17.0, 3.0, 11.0)) * 0.28
        + pstudioAtmosphereNoise3(p * 4.07 + vec3<f32>(5.0, 29.0, 7.0)) * 0.14;
    let threshold = mix(0.88, 0.35, clamp(coverage, 0.0, 1.0));
    return smoothstep(threshold, min(0.995, threshold + 0.22), base) * clamp(density, 0.0, 2.0);
}
fn pstudioAtmosphereIntegrate(
    origin: vec3<f32>, direction: vec3<f32>, sunDirection: vec3<f32>, maxDistance: f32,
    rayleighColor: vec3<f32>, mieColor: vec3<f32>, rayleighScale: f32,
    mieScale: f32, anisotropy: f32, ozoneAmount: f32
) -> vec3<f32> {
    let ray = normalize(direction);
    let sun = normalize(sunDirection);
    let stepLength = max(maxDistance, 0.0) / 16.0;
    let rayleighPhase = pstudioRayleighPhase(dot(ray, sun));
    let miePhase = pstudioMiePhase(dot(ray, sun), anisotropy);
    var transmittance = vec3<f32>(1.0);
    var accumulated = vec3<f32>(0.0);
    for (var i: u32 = 0u; i < 16u; i += 1u) {
        let distance = (f32(i) + 0.5) * stepLength;
        let samplePosition = origin + ray * distance;
        let altitude = max(samplePosition.y, 0.0);
        let rayleighDensity = pstudioAtmosphereDensity(altitude, rayleighScale);
        let mieDensity = pstudioAtmosphereDensity(altitude, mieScale);
        let ozoneAbsorption = exp(-clamp(ozoneAmount, 0.0, 4.0) * rayleighDensity * stepLength * 0.00003);
        let extinction = exp(-(rayleighDensity * 0.000012 + mieDensity * 0.000035) * stepLength);
        let localScatter = rayleighColor * rayleighDensity * rayleighPhase + mieColor * mieDensity * miePhase;
        // The extinction coefficients and 16-step path integral already carry
        // world-space attenuation. The previous 18000 multiplier drove sky
        // radiance into the hundreds, saturating the HDR scene and IBL to white.
        accumulated += transmittance * localScatter * (1.0 - extinction) * PSTUDIO_ATMOSPHERE_RADIANCE_SCALE;
        transmittance *= vec3<f32>(extinction * ozoneAbsorption);
    }
    return max(accumulated, vec3<f32>(0.0));
}
fn pstudioAtmosphereSunDisk(direction: vec3<f32>, sunDirection: vec3<f32>, angularRadius: f32, intensity: f32) -> f32 {
    let cosine = dot(normalize(direction), normalize(sunDirection));
    let radius = clamp(angularRadius, 0.01, 3.0) * (PSTUDIO_ATMOSPHERE_PI / 180.0);
    return smoothstep(cos(radius * 1.15), cos(radius * 0.82), cosine) * max(intensity, 0.0);
}
fn pstudioAtmosphereMoonDisk(direction: vec3<f32>, moonDirection: vec3<f32>, intensity: f32) -> f32 {
    let cosine = dot(normalize(direction), normalize(moonDirection));
    return smoothstep(cos(0.72 * PSTUDIO_ATMOSPHERE_PI / 180.0), cos(0.42 * PSTUDIO_ATMOSPHERE_PI / 180.0), cosine) * max(intensity, 0.0);
}
fn pstudioAtmosphereSky(
    direction: vec3<f32>, sunDirection: vec3<f32>, moonDirection: vec3<f32>,
    sunColor: vec3<f32>, moonColor: vec3<f32>, rayleighColor: vec3<f32>,
    mieColor: vec3<f32>, groundColor: vec3<f32>, horizonColor: vec3<f32>,
    skyTopColor: vec3<f32>, skyMidColor: vec3<f32>, skyScatteringExposure: f32,
    cameraHeight: f32, turbidity: f32, sunIntensity: f32,
    moonIntensity: f32, timeSeconds: f32, cloudCoverage: f32,
    cloudDensity: f32, wind: vec2<f32>, rayleighStrength: f32,
    mieCoefficient: f32, mieAnisotropy: f32, sunAngularRadius: f32
) -> vec3<f32> {
    let ray = normalize(direction);
    let horizon = pow(1.0 - abs(ray.y), 3.0);
    let scattering = pstudioAtmosphereIntegrate(
        vec3<f32>(0.0, max(cameraHeight, 0.0), 0.0), ray, sunDirection,
        12000.0, rayleighColor * max(rayleighStrength / 2.6, 0.0),
        mieColor * max(mieCoefficient / 0.0042, 0.0), 8000.0, 1200.0,
        clamp(mieAnisotropy + (turbidity - 2.0) * 0.004, 0.5, 0.98), 0.8
    );
    let sun = pstudioAtmosphereSunDisk(ray, sunDirection, sunAngularRadius, sunIntensity);
    let moon = pstudioAtmosphereMoonDisk(ray, moonDirection, moonIntensity);
    let cloudPosition = ray * 2400.0 + vec3<f32>(0.0, 1800.0, 0.0);
    let cloud = pstudioAtmosphereCloudDensity(cloudPosition, wind, timeSeconds, cloudCoverage, cloudDensity);
    // Rebuild the authored production panorama gradient. The legacy visible
    // background is not the separately exposed physical-Sky PMREM.
    let upperBand = mix(skyMidColor, skyTopColor, smoothstep(0.34, 0.95, ray.y));
    let authoredSky = mix(horizonColor, upperBand, smoothstep(-0.015, 0.34, ray.y));
    let clearSky = authoredSky
        + scattering * max(skyScatteringExposure, 0.0)
        + sunColor * (sun * 18.0)
        + moonColor * (moon * 1.4);
    let cloudBase = mix(skyMidColor, horizonColor, 0.35);
    let cloudLighting = mix(cloudBase, sunColor * 0.75 + vec3<f32>(0.12), max(ray.y, 0.0));
    let upperSky = mix(clearSky, cloudLighting, clamp(cloud * smoothstep(0.02, 0.2, ray.y), 0.0, 0.92))
        + vec3<f32>(horizon * 0.015);
    // Below the horizon is the environment's ground hemisphere, not an
    // unoccluded atmospheric ray. Reuse the shared preset's ground/horizon
    // colors so this lower hemisphere cannot become a bright false IBL source.
    // The sky pass has no world-space ground plane. Preserve a broad, view-angle
    // horizon haze below the skyline so the background does not collapse to a
    // near-black ground swatch outside finite editor geometry.
    let groundHorizon = mix(groundColor, horizonColor, smoothstep(-1.0, -0.005, ray.y));
    let skyBlend = smoothstep(-0.012, 0.028, ray.y);
    return mix(groundHorizon, upperSky, skyBlend);
}
fn pstudioAtmosphereAerialPerspective(
    sceneColor: vec3<f32>, worldPosition: vec3<f32>, cameraPosition: vec3<f32>,
    fogColor: vec3<f32>, fogDensity: f32, heightFalloff: f32, baseHeight: f32
) -> vec3<f32> {
    let distance = length(worldPosition - cameraPosition);
    let averageHeight = max((worldPosition.y + cameraPosition.y) * 0.5 - baseHeight, 0.0);
    let density = max(fogDensity, 0.0) * exp(-averageHeight * max(heightFalloff, 0.0));
    let transmittance = exp(-density * distance);
    return mix(fogColor, sceneColor, clamp(transmittance, 0.0, 1.0));
}
`;

const SKY_PRESET_PALETTES = Object.freeze({
  // Production panorama color stops from createProceduralSkyTexture().
  day: Object.freeze({ top: "#164B8A", mid: "#3489C8", horizon: "#A7CDE1", ground: "#40596D" }),
  dusk: Object.freeze({ top: "#171B42", mid: "#76405F", horizon: "#F6B884", ground: "#252133" }),
  night: Object.freeze({ top: "#01040B", mid: "#071326", horizon: "#15243D", ground: "#010309" }),
  studio: Object.freeze({ top: "#334456", mid: "#8097A8", horizon: "#BBC6C9", ground: "#29343E" })
});
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max, fallback = min) => Math.min(max, Math.max(min, finite(value, fallback)));
const direction2 = value => {
  const source = Array.isArray(value) ? value : [1, 0];
  const x = finite(source[0], 1), y = finite(source[1], 0), length = Math.hypot(x, y);
  return length > 1e-8 ? [x / length, y / length] : [1, 0];
};
function colorToLinear(value, fallback) {
  let components = null;
  let encodedSrgb = false;
  if (typeof value === 'string') {
    const match = value.trim().match(/^#?([0-9a-f]{6})$/i);
    if (match) {
      encodedSrgb = true;
      components = [0, 2, 4].map(offset => parseInt(match[1].slice(offset, offset + 2), 16) / 255);
    }
  } else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    // Numeric vectors in PStudio environment state are already linear-light values.
    components = Array.from(value).slice(0, 3).map(Number);
  } else if (value && typeof value === 'object') {
    components = [Number(value.r), Number(value.g), Number(value.b)];
  }
  if (!components || components.length !== 3 || !components.every(Number.isFinite)) return fallback.slice();
  return components.map(channel => {
    const value01 = Math.max(0, Math.min(1, channel));
    if (!encodedSrgb) return value01;
    return value01 <= 0.04045 ? value01 / 12.92 : Math.pow((value01 + 0.055) / 1.055, 2.4);
  });
}

export function normalizePStudioAtmosphereState(input = {}) {
  const presetName = String(input.visualPreset ?? input.name ?? "").trim().toLowerCase();
  const presetPalette = SKY_PRESET_PALETTES[presetName] || null;
  const sun = [finite(input.skySunX, 0), finite(input.skySunY, 1), finite(input.skySunZ, 0)];
  const sunLength = Math.hypot(...sun) || 1;
  const moon = [finite(input.moonDirectionX, 0), finite(input.moonDirectionY, -1), finite(input.moonDirectionZ, 0)];
  const moonLength = Math.hypot(...moon) || 1;
  return Object.freeze({
    revision: Math.max(0, Math.floor(finite(input.revision))),
    groundColor: Object.freeze(colorToLinear(
      input.skyPaletteGround ?? input.groundColor ?? (presetPalette ? presetPalette.ground : input.ground ?? input.skyGround),
      [0.03, 0.04, 0.04]
    )),
    horizonColor: Object.freeze(colorToLinear(
      input.skyPaletteHorizon ?? input.horizonColor ?? (presetPalette ? presetPalette.horizon : input.horizon ?? input.skyHorizon),
      [0.62, 0.76, 0.82]
    )),
    skyTopColor: Object.freeze(colorToLinear(
      input.skyPaletteTop ?? input.skyTopColor ?? (presetPalette ? presetPalette.top : input.skyTop),
      [0.012, 0.102, 0.283]
    )),
    skyMidColor: Object.freeze(colorToLinear(
      input.skyPaletteMid ?? input.skyMidColor ?? (presetPalette ? presetPalette.mid : input.skyMid),
      [0.056, 0.275, 0.546]
    )),
    sunColor: Object.freeze(colorToLinear(input.atmosphereSunColor ?? input.sunColor ?? input.lightColor, [1, 0.93, 0.82])),
    moonColor: Object.freeze(colorToLinear(input.moonColor, [0.62, 0.72, 1])),
    rayleighColor: Object.freeze(colorToLinear(input.rayleighColor, [0.22, 0.45, 0.92])),
    timeOfDay: ((finite(input.timeOfDay) % 24) + 24) % 24,
    animationTime: Math.max(0, finite(input.animationTime)),
    sunDirection: Object.freeze(sun.map(value => value / sunLength)),
    moonDirection: Object.freeze(moon.map(value => value / moonLength)),
    sunIntensity: clamp(input.sunIntensity, 0, 8),
    moonIntensity: clamp(input.moonIntensity, 0, 4),
    cloudCoverage: clamp(input.cloudCoverage, 0, 1),
    cloudDensity: clamp(input.cloudDensity, 0, 2),
    fogDensity: clamp(input.fogDensity, 0, 0.08),
    fogHeightFalloff: clamp(input.fogHeightFalloff, 0, 0.1),
    turbidity: clamp(input.skyTurbidity ?? input.turbidity, 1, 12, 2),
    skyExposure: clamp(input.skyExposure, 0.1, 1, 0.56),
    skyRayleigh: clamp(input.skyRayleigh, 0, 8, 2.6),
    skyMieCoefficient: clamp(input.skyMieCoefficient, 0, 0.02, 0.0042),
    skyMieDirectionalG: clamp(input.skyMieDirectionalG, 0.5, 0.98, 0.82),
    sunAngularRadius: clamp(input.sunAngularRadius, 0.01, 3, 0.28),
    windSpeed: clamp(input.windSpeed, 0, 12),
    windDirection: Object.freeze(direction2(input.windDirection)),
    rainIntensity: clamp(input.rainIntensity, 0, 1),
    wetness: clamp(input.wetness, 0, 1)
  });
}

export function packPStudioAtmosphereUniforms(input = {}) {
  const state = normalizePStudioAtmosphereState(input);
  const fog = Array.isArray(input.fogColor) ? input.fogColor : [0.55, 0.65, 0.72];
  const sun = Array.isArray(input.sunColor) ? input.sunColor : [1, 0.93, 0.82];
  const moon = Array.isArray(input.moonColor) ? input.moonColor : [0.62, 0.72, 1];
  return new Float32Array([
    ...state.sunDirection, state.sunIntensity, ...state.moonDirection, state.moonIntensity,
    ...fog.slice(0, 3).map(value => clamp(value, 0, 16)), state.fogDensity,
    ...sun.slice(0, 3).map(value => clamp(value, 0, 16)), state.cloudCoverage,
    ...moon.slice(0, 3).map(value => clamp(value, 0, 16)), state.cloudDensity,
    state.turbidity, state.windSpeed, ...state.windDirection, state.animationTime,
    state.rainIntensity, state.wetness, state.fogHeightFalloff, state.timeOfDay
  ]);
}
