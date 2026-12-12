/**
 * PStudio-owned atmospheric scattering layer for the direct WebGPU Graphics Core.
 * The shared GENESIS environment state remains the authoritative frame input.
 */
export const PSTUDIO_GRAPHICS_ATMOSPHERE_WGSL = String.raw`
const PSTUDIO_ATMOSPHERE_RADIANCE_SCALE: f32 = 0.45;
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
    let threshold = 0.78 - clamp(coverage, 0.0, 1.0) * 0.52;
    return smoothstep(threshold - 0.13, threshold + 0.13, base) * clamp(density, 0.0, 2.0);
}

fn pstudioAtmospherePresetPalette(
    latitudeY: f32, paletteId: f32, topColor: vec3<f32>, midColor: vec3<f32>,
    horizonColor: vec3<f32>, groundColor: vec3<f32>
) -> vec3<f32> {
    let v = clamp(0.5 - asin(clamp(latitudeY, -1.0, 1.0)) / PSTUDIO_ATMOSPHERE_PI, 0.0, 1.0);
    var stops = array<f32, 13>(0.0, 0.30, 0.505, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0);
    var colors = array<vec3<f32>, 13>(
        topColor, midColor, horizonColor, groundColor, groundColor, groundColor,
        groundColor, groundColor, groundColor, groundColor, groundColor, groundColor, groundColor
    );
    if (paletteId >= 0.0 && paletteId < 0.5) {
        stops = array<f32, 13>(0, 0.12, 0.3, 0.43, 0.465, 0.485, 0.505, 0.525, 0.55, 0.68, 1, 1, 1);
        colors = array<vec3<f32>, 13>(
        vec3<f32>(0.0080232, 0.0703601, 0.2541521),
        vec3<f32>(0.0122865, 0.1384316, 0.462077),
        vec3<f32>(0.0343398, 0.2501583, 0.5775804),
        vec3<f32>(0.1274377, 0.3915725, 0.6724432),
        vec3<f32>(0.2269659, 0.4851499, 0.7156935),
        vec3<f32>(0.3324515, 0.5840784, 0.7681511),
        vec3<f32>(0.3864294, 0.6104956, 0.7529422),
        vec3<f32>(0.3231432, 0.5088813, 0.6583748),
        vec3<f32>(0.2269659, 0.3467041, 0.456411),
        vec3<f32>(0.1169707, 0.1980693, 0.2831487),
        vec3<f32>(0.0512695, 0.0998987, 0.1529262),
        vec3<f32>(0.0512695, 0.0998987, 0.1529262),
        vec3<f32>(0.0512695, 0.0998987, 0.1529262)
        );
    } else if (paletteId >= 0.5 && paletteId < 1.5) {
        stops = array<f32, 13>(0, 0.12, 0.25, 0.35, 0.42, 0.462, 0.485, 0.498, 0.51, 0.535, 0.58, 0.67, 1);
        colors = array<vec3<f32>, 13>(
        vec3<f32>(0.0085681, 0.0109601, 0.0544803),
        vec3<f32>(0.0193824, 0.0168074, 0.0666259),
        vec3<f32>(0.0578054, 0.0295568, 0.1022417),
        vec3<f32>(0.1811642, 0.0512695, 0.1144354),
        vec3<f32>(0.4851499, 0.0953075, 0.1195384),
        vec3<f32>(0.7156935, 0.1651322, 0.1301365),
        vec3<f32>(0.8713671, 0.3231432, 0.1682694),
        vec3<f32>(0.9215819, 0.4793202, 0.23074),
        vec3<f32>(0.7991027, 0.3515326, 0.1878208),
        vec3<f32>(0.5088813, 0.1778884, 0.1589608),
        vec3<f32>(0.2158605, 0.0886556, 0.1470273),
        vec3<f32>(0.0648033, 0.0466651, 0.0998987),
        vec3<f32>(0.0185002, 0.0152085, 0.0331048)
        );
    } else if (paletteId >= 1.5 && paletteId < 2.5) {
        stops = array<f32, 13>(0, 0.16, 0.32, 0.405, 0.45, 0.485, 0.515, 0.55, 0.6, 0.68, 0.8, 1, 1);
        colors = array<vec3<f32>, 13>(
        vec3<f32>(0.0003035, 0.0012141, 0.0033465),
        vec3<f32>(0.0009106, 0.0027317, 0.0091341),
        vec3<f32>(0.0021247, 0.0065121, 0.0193824),
        vec3<f32>(0.0036765, 0.0091341, 0.0262412),
        vec3<f32>(0.0051815, 0.0122865, 0.0331048),
        vec3<f32>(0.0069954, 0.0159963, 0.0423114),
        vec3<f32>(0.007499, 0.017642, 0.0466651),
        vec3<f32>(0.0069954, 0.0168074, 0.043735),
        vec3<f32>(0.0051815, 0.0144438, 0.0409152),
        vec3<f32>(0.0033465, 0.0085681, 0.0251869),
        vec3<f32>(0.0015176, 0.0040247, 0.0109601),
        vec3<f32>(0.0003035, 0.0009106, 0.0027317),
        vec3<f32>(0.0003035, 0.0009106, 0.0027317)
        );
    } else if (paletteId >= 2.5 && paletteId < 3.5) {
        stops = array<f32, 13>(0, 0.18, 0.36, 0.47, 0.505, 0.55, 1, 1, 1, 1, 1, 1, 1);
        colors = array<vec3<f32>, 13>(
        vec3<f32>(0.0331048, 0.0578054, 0.093059),
        vec3<f32>(0.0843762, 0.1441285, 0.2158605),
        vec3<f32>(0.2158605, 0.3094689, 0.3915725),
        vec3<f32>(0.4019778, 0.4910208, 0.5520114),
        vec3<f32>(0.496933, 0.5647115, 0.5840784),
        vec3<f32>(0.1301365, 0.1682694, 0.1980693),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718),
        vec3<f32>(0.0221739, 0.0343398, 0.0481718)
        );
    }
    for (var index: u32 = 0u; index < 12u; index += 1u) {
        let lower = stops[index];
        let upper = stops[index + 1u];
        if (v >= lower && v <= upper && upper > lower) {
            return mix(colors[index], colors[index + 1u], clamp((v - lower) / (upper - lower), 0.0, 1.0));
        }
    }
    return colors[12];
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
fn pstudioAtmosphereStarField(direction: vec3<f32>, timeSeconds: f32) -> vec3<f32> {
    // A deterministic world-direction star lattice: stars remain fixed while
    // the camera rotates, with only restrained per-star scintillation.
    let ray = normalize(direction);
    let longitude = atan2(ray.z, ray.x) / (2.0 * PSTUDIO_ATMOSPHERE_PI) + 0.5;
    let latitude = 0.5 - asin(clamp(ray.y, -1.0, 1.0)) / PSTUDIO_ATMOSPHERE_PI;
    let grid = vec2<f32>(720.0, 360.0);
    let cell = floor(vec2<f32>(fract(longitude) * grid.x, clamp(latitude, 0.001, 0.999) * grid.y));
    let local = fract(vec2<f32>(fract(longitude) * grid.x, clamp(latitude, 0.001, 0.999) * grid.y)) - vec2<f32>(0.5);
    let seed = pstudioAtmosphereHash3(vec3<f32>(cell, 19.73));
    let radius = mix(0.052, 0.17, fract(seed * 91.7));
    let distanceToCore = length(local);
    let core = 1.0 - smoothstep(radius * 0.24, radius, distanceToCore);
    let halo = (1.0 - smoothstep(radius, radius * 2.8, distanceToCore)) * 0.12;
    let selected = smoothstep(0.992, 0.9995, seed);
    let brightSelected = smoothstep(0.9991, 0.99992, seed);
    let twinkleRate = mix(0.55, 1.8, fract(seed * 37.1));
    let twinkle = 0.94 + 0.06 * sin(timeSeconds * twinkleRate + seed * 31.0);
    let spectral = fract(seed * 17.3);
    let cool = vec3<f32>(0.62, 0.76, 1.0);
    let warm = vec3<f32>(1.0, 0.84, 0.68);
    let starColor = mix(cool, warm, smoothstep(0.25, 0.82, spectral));
    let whiteCore = mix(starColor, vec3<f32>(0.92, 0.96, 1.0), brightSelected);
    let density = core * selected * twinkle;
    let milkyNoise = pstudioAtmosphereNoise3(ray * 18.0 + vec3<f32>(4.7, 12.1, 2.3));
    let fineNoise = pstudioAtmosphereNoise3(ray * 47.0 + vec3<f32>(13.2, 3.1, 21.7));
    let milkyBand = pow(max(1.0 - abs(ray.y * 0.72 + ray.x * 0.22 - ray.z * 0.31), 0.0), 5.0);
    let dustLane = smoothstep(0.42, 0.76, fineNoise) * 0.42 + 0.58;
    let nebula = milkyBand * smoothstep(0.36, 0.82, milkyNoise) * dustLane * 0.014;
    return whiteCore * density * 1.25 + starColor * halo * selected * 0.34
        + vec3<f32>(0.48, 0.58, 0.82) * nebula;
}

fn pstudioAtmosphereSky(
    direction: vec3<f32>, sunDirection: vec3<f32>, moonDirection: vec3<f32>,
    sunColor: vec3<f32>, moonColor: vec3<f32>, rayleighColor: vec3<f32>,
    mieColor: vec3<f32>, groundColor: vec3<f32>, horizonColor: vec3<f32>,
    skyTopColor: vec3<f32>, skyMidColor: vec3<f32>, skyScatteringExposure: f32, skyPaletteId: f32,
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
    // Sample the same multi-stop equirectangular panorama used by the protected
    // Three.js background. Its latitude coordinate spans both sky and lower
    // hemisphere; a four-color approximation incorrectly flattened the horizon.
    let authoredSky = pstudioAtmospherePresetPalette(
        ray.y, skyPaletteId, skyTopColor, skyMidColor, horizonColor, groundColor
    );
    let scatteringContribution = scattering * max(skyScatteringExposure, 0.0);
    let nightVisibility = 1.0 - smoothstep(-0.22, 0.08, normalize(sunDirection).y);
    let starRadiance = pstudioAtmosphereStarField(ray, timeSeconds) * nightVisibility
        * (1.0 - clamp(cloud, 0.0, 0.92));
    let clearSky = authoredSky + scatteringContribution + starRadiance
        + sunColor * (sun * 0.88) + moonColor * (moon * 0.42)
        + sunColor * (pow(max(dot(ray, normalize(sunDirection)), 0.0), 42.0) * max(sunIntensity, 0.0) * 0.12);
    let cloudBase = mix(skyMidColor, horizonColor, 0.35);
    let cloudLighting = mix(cloudBase, sunColor * 0.75 + vec3<f32>(0.12), max(ray.y, 0.0));
    let cloudZone = smoothstep(0.02, 0.2, ray.y) * (1.0 - smoothstep(0.82, 0.96, ray.y));
    let cloudMask = clamp(cloud * cloudZone, 0.0, 0.84);
    return mix(clearSky, cloudLighting, cloudMask) + vec3<f32>(horizon * 0.015);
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
  // Palette IDs select the full legacy panorama stop distribution in WGSL.
  day: Object.freeze({ id: 0, top: "#164B8A", mid: "#3489C8", horizon: "#A7CDE1", ground: "#40596D" }),
  dusk: Object.freeze({ id: 1, top: "#171B42", mid: "#76405F", horizon: "#F6B884", ground: "#252133" }),
  night: Object.freeze({ id: 2, top: "#01040B", mid: "#071326", horizon: "#15243D", ground: "#010309" }),
  studio: Object.freeze({ id: 3, top: "#334456", mid: "#8097A8", horizon: "#BBC6C9", ground: "#29343E" })
});
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max, fallback = min) => Math.min(max, Math.max(min, finite(value, fallback)));
const direction2 = value => {
  const source = (Array.isArray(value) || ArrayBuffer.isView(value)) && value.length >= 2 ? value : [1, 0];
  const x = finite(source[0], 1), y = finite(source[1], 0);
  const scale = Math.max(Math.abs(x), Math.abs(y));
  if (scale <= 1e-8) return [1, 0];
  const sx = x / scale, sy = y / scale, length = Math.hypot(sx, sy);
  return [sx / length, sy / length];
};
const direction3 = (value, fallback) => {
  const scale = Math.max(...value.map(Math.abs));
  if (!(scale > 0)) return fallback.slice();
  const scaled = value.map(component => component / scale);
  const length = Math.hypot(...scaled);
  return length > 1e-8 ? scaled.map(component => component / length) : fallback.slice();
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
  const moon = [finite(input.moonDirectionX, 0), finite(input.moonDirectionY, -1), finite(input.moonDirectionZ, 0)];
  const fogNear = clamp(input.fogNear, 0, 99999.99, 82);
  const fogFar = clamp(input.fogFar, fogNear + 0.01, 100000, Math.max(1900, fogNear + 1));
  return Object.freeze({
    revision: Math.max(0, Math.floor(finite(input.revision))),
    groundColor: Object.freeze(colorToLinear(
      input.skyPaletteGround ?? input.groundColor ?? input.ground ?? input.skyGround ?? (presetPalette ? presetPalette.ground : undefined),
      [0.03, 0.04, 0.04]
    )),
    fogColor: Object.freeze(colorToLinear(
      input.fogColor ?? input.fog ?? input.horizonColor ?? input.horizon ?? input.skyHorizon,
      [0.62, 0.76, 0.82]
    )),
    horizonColor: Object.freeze(colorToLinear(
      input.skyPaletteHorizon ?? input.horizonColor ?? input.horizon ?? input.skyHorizon ?? (presetPalette ? presetPalette.horizon : undefined),
      [0.62, 0.76, 0.82]
    )),
    skyTopColor: Object.freeze(colorToLinear(
      input.skyPaletteTop ?? input.skyTopColor ?? input.skyTop ?? (presetPalette ? presetPalette.top : undefined),
      [0.012, 0.102, 0.283]
    )),
    skyMidColor: Object.freeze(colorToLinear(
      input.skyPaletteMid ?? input.skyMidColor ?? input.skyMid ?? (presetPalette ? presetPalette.mid : undefined),
      [0.056, 0.275, 0.546]
    )),
    // An explicit palette ID lets callers use their own profile colors instead
    // of the built-in 13-stop legacy panorama approximation.
    skyPaletteId: input.skyPaletteId == null
      ? (presetPalette ? presetPalette.id : -1)
      : clamp(input.skyPaletteId, -1, 3, presetPalette ? presetPalette.id : -1),
    sunColor: Object.freeze(colorToLinear(input.atmosphereSunColor ?? input.sunColor ?? input.lightColor, [1, 0.93, 0.82])),
    moonColor: Object.freeze(colorToLinear(input.moonColor, [0.62, 0.72, 1])),
    rayleighColor: Object.freeze(colorToLinear(input.rayleighColor, [0.22, 0.45, 0.92])),
    timeOfDay: ((finite(input.timeOfDay) % 24) + 24) % 24,
    animationTime: Math.max(0, finite(input.animationTime)),
    sunDirection: Object.freeze(direction3(sun, [0, 1, 0])),
    moonDirection: Object.freeze(direction3(moon, [0, -1, 0])),
    sunIntensity: clamp(input.sunIntensity, 0, 8),
    moonIntensity: clamp(input.moonIntensity, 0, 4),
    cloudCoverage: clamp(input.cloudCoverage, 0, 1),
    cloudDensity: clamp(input.cloudDensity, 0, 2),
    fogDensity: clamp(input.fogDensity, 0, 0.08),
    fogNear,
    fogFar,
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
  // Pack the canonical, color-managed state. Raw input bypassed preset colors,
  // hex sRGB conversion, and typed-array support in the GPU uniform path.
  const fog = state.fogColor;
  const sun = state.sunColor;
  const moon = state.moonColor;
  return new Float32Array([
    ...state.sunDirection, state.sunIntensity, ...state.moonDirection, state.moonIntensity,
    ...fog.slice(0, 3).map(value => clamp(value, 0, 16)), state.fogDensity,
    ...sun.slice(0, 3).map(value => clamp(value, 0, 16)), state.cloudCoverage,
    ...moon.slice(0, 3).map(value => clamp(value, 0, 16)), state.cloudDensity,
    state.turbidity, state.windSpeed, ...state.windDirection, state.animationTime,
    state.rainIntensity, state.wetness, state.fogHeightFalloff, state.timeOfDay
  ]);
}
