/**
 * PStudio-owned spatial spherical-harmonic GI helpers.
 *
 * Multi-bounce propagation is a bounded probe-diffusion approximation. It is
 * deliberately not described as ray tracing: the caller supplies first-bounce
 * radiance probes and material reflectance, then the solver performs stable
 * Jacobi iterations over the local probe neighbourhood.
 */
const PROBE_LIMIT = 32;
const SH_COEFFICIENTS = 9;
const SH_CHANNELS = 3;
const SH_LENGTH = SH_COEFFICIENTS * SH_CHANNELS;

// Lambertian cosine convolution factors relative to the l=0 band.
// For real SH, the l=1 band is 2/3 and l=2 is 1/4 of the DC response.
function lambertianBandFactor(coefficient) {
  if (coefficient === 0) return 1;
  if (coefficient <= 3) return 2 / 3;
  return 1 / 4;
}

function finite(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError(label + ' must be finite.');
  return number;
}
function clamp(value, min, max, fallback) {
  return Math.max(min, Math.min(max, Number.isFinite(Number(value)) ? Number(value) : fallback));
}
function vector3(value, fallback, label) {
  const source = value ?? fallback;
  if ((!Array.isArray(source) && !ArrayBuffer.isView(source)) || source.length < 3) throw new TypeError(label + ' must be a vec3.');
  const result = Array.from(source).slice(0, 3).map((item, index) => finite(item, label + '[' + index + ']'));
  return result;
}
/**
 * Keeps imported/baked SH radiance safe for CPU math and GPU uniforms.
 * Non-finite components become zero; finite values are bounded symmetrically.
 */
export function sanitizePStudioSHCoefficients(value, label = 'SH coefficients') {
  let result;
  if (Array.isArray(value) && value.length === 9 &&
      value.every(item => (Array.isArray(item) || ArrayBuffer.isView(item)) && item.length >= 3)) {
    result = value.flatMap(item => Array.from(item).slice(0, 3));
  } else if ((Array.isArray(value) || ArrayBuffer.isView(value)) && value.length === SH_LENGTH) {
    result = Array.from(value);
  } else {
    throw new TypeError(label + ' must contain nine RGB SH coefficients.');
  }
  return Object.freeze(result.map(component => {
    let numeric;
    try { numeric = Number(component); } catch (_) { numeric = NaN; }
    return Number.isFinite(numeric)
      ? Math.max(-10000, Math.min(10000, numeric))
      : 0;
  }));
}

function coefficientsOf(value, label) {
  return Float64Array.from(sanitizePStudioSHCoefficients(value, label));
}
function normalizeVisibilityMatrix(value, probeCount) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== probeCount) {
    throw new TypeError('SH visibility must be a square probeCount × probeCount matrix.');
  }
  return value.map((row, rowIndex) => {
    if (!Array.isArray(row) && !ArrayBuffer.isView(row)) {
      throw new TypeError('SH visibility row ' + rowIndex + ' must be an array.');
    }
    if (row.length !== probeCount) {
      throw new TypeError('SH visibility row ' + rowIndex + ' must contain ' + probeCount + ' entries.');
    }
    return Array.from(row, (entry, columnIndex) => {
      const transmission = finite(entry, 'SH visibility[' + rowIndex + '][' + columnIndex + ']');
      if (transmission < 0 || transmission > 1) {
        throw new RangeError('SH visibility transmission must be within [0, 1].');
      }
      return transmission;
    });
  });
}

function normalizeProbe(probe, index) {
  if (!probe || typeof probe !== 'object') throw new TypeError('SH probe ' + index + ' must be an object.');
  return {
    position: vector3(probe.position, [0, 0, 0], 'SH probe position'),
    coefficients: coefficientsOf(probe.coefficients, 'SH probe coefficients'),
    albedo: vector3(probe.albedo, [0.65, 0.65, 0.65], 'SH probe albedo').map(value => clamp(value, 0, 1, 0.65))
  };
}

/**
 * Propagate diffuse SH radiance between nearby probes for 0–4 stable bounces.
 * The l=0 term carries the dominant diffuse energy; higher bands are damped to
 * avoid manufacturing high-frequency directional energy during diffusion.
 */
export function solvePStudioSHMultiBounce(input = {}) {
  const source = input.probes;
  if (!Array.isArray(source) || source.length < 1 || source.length > PROBE_LIMIT) {
    throw new RangeError('Multi-bounce SH requires 1–32 probes.');
  }
  const probes = source.map(normalizeProbe);
  // Optional baked visibility/transmission from the probe baker. Values are
  // directional: visibility[target][source] attenuates source-to-target transport.
  const visibility = normalizeVisibilityMatrix(input.visibility, probes.length);
  const bounceCount = Math.floor(clamp(input.bounces, 0, 4, 2));
  const bounceEnergy = clamp(input.bounceEnergy, 0, 0.5, 0.22);
  const radius = Math.max(0.01, finite(input.radius ?? 8, 'SH bounce radius'));
  let current = probes.map(probe => probe.coefficients.slice());
  for (let bounce = 0; bounce < bounceCount; bounce += 1) {
    const next = probes.map(probe => probe.coefficients.slice());
    for (let targetIndex = 0; targetIndex < probes.length; targetIndex += 1) {
      const target = probes[targetIndex];
      const sum = new Float64Array(SH_LENGTH);
      let totalWeight = 0;
      for (let sourceIndex = 0; sourceIndex < probes.length; sourceIndex += 1) {
        if (sourceIndex === targetIndex) continue;
        const other = probes[sourceIndex];
        const dx = target.position[0] - other.position[0];
        const dy = target.position[1] - other.position[1];
        const dz = target.position[2] - other.position[2];
        if (![dx, dy, dz].every(Number.isFinite)) continue;
        const distance = Math.hypot(dx, dy, dz);
        if (!Number.isFinite(distance) || distance > radius) continue;
        const normalizedDistance = distance / radius;
        const transmission = visibility ? visibility[targetIndex][sourceIndex] : 1;
        // Normalize against the unoccluded neighbourhood so blocked paths remove
        // energy instead of being renormalized back to full brightness.
        const geometricWeight = 1 / (1 + normalizedDistance * normalizedDistance);
        totalWeight += geometricWeight;
        if (transmission <= 0) continue;
        // Baked visibility attenuates the actual transported radiance.
        const weight = geometricWeight * transmission;
        for (let coefficient = 0; coefficient < SH_COEFFICIENTS; coefficient += 1) {
          const orderDamping = lambertianBandFactor(coefficient);
          for (let channel = 0; channel < SH_CHANNELS; channel += 1) {
            const offset = coefficient * SH_CHANNELS + channel;
            sum[offset] += current[sourceIndex][offset] * weight * orderDamping;
          }
        }
      }
      if (totalWeight <= 0) continue;
      for (let coefficient = 0; coefficient < SH_COEFFICIENTS; coefficient += 1) {
        for (let channel = 0; channel < SH_CHANNELS; channel += 1) {
          const offset = coefficient * SH_CHANNELS + channel;
          const gain = bounceEnergy * target.albedo[channel];
          next[targetIndex][offset] = clamp(
            next[targetIndex][offset] + (sum[offset] / totalWeight) * gain,
            -10000, 10000, 0
          );
        }
      }
    }
    current = next;
  }
  const result = probes.map((probe, index) => Object.freeze({
    position: Object.freeze(probe.position),
    albedo: Object.freeze(probe.albedo),
    coefficients: Object.freeze(Array.from(current[index]))
  }));
  const totalEnergy = result.reduce((sum, probe) => sum + probe.coefficients.slice(0, 3).reduce((value, channel) => value + Math.max(0, channel), 0), 0);
  const visibilitySamples = visibility ? visibility.flat() : [];
  const meanVisibility = visibilitySamples.length
    ? visibilitySamples.reduce((sum, value) => sum + value, 0) / visibilitySamples.length
    : 1;
  return Object.freeze({
    probes: Object.freeze(result),
    diagnostics: Object.freeze({
      bounceCount, bounceEnergy, radius, totalEnergy, meanVisibility,
      visibilityAware: Boolean(visibility),
      method: visibility ? 'visibility-weighted-spatial-sh-diffusion' : 'bounded-spatial-sh-diffusion'
    })
  });
}

/** Evaluate the nine real SH basis functions against one RGB coefficient set. */
export function evaluatePStudioSHIrradiance(coefficients, normal) {
  const values = coefficientsOf(coefficients, 'SH coefficients');
  const n = vector3(normal, [0, 1, 0], 'SH normal');
  const scale = Math.max(...n.map(Math.abs));
  if (!(scale > 0)) {
    throw new RangeError('SH normal must be finite and non-zero.');
  }
  const scaled = n.map(value => value / scale);
  const length = Math.hypot(...scaled);
  if (!Number.isFinite(length) || length < 1e-8) {
    throw new RangeError('SH normal must be finite and non-zero.');
  }
  const [x, y, z] = scaled.map(value => value / length);
  const basis = [
    0.886227, y * 1.023327, z * 1.023327, x * 1.023327,
    x * y * 0.858086, y * z * 0.858086, (3 * z * z - 1) * 0.247708,
    x * z * 0.858086, (x * x - y * y) * 0.429043
  ];
  const output = [0, 0, 0];
  for (let coefficient = 0; coefficient < SH_COEFFICIENTS; coefficient += 1) {
    for (let channel = 0; channel < SH_CHANNELS; channel += 1) {
      output[channel] += values[coefficient * SH_CHANNELS + channel] * basis[coefficient];
    }
  }
  return Object.freeze(output.map(value => Math.max(0, value)));
}
