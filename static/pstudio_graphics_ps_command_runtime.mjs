import { createPStudioGraphicsProductionRuntime } from './pstudio_graphics_production_runtime.mjs';
import { createPStudioGraphicsCamera } from './pstudio_graphics_camera.mjs';
import { createPStudioGraphicsSceneAsset } from './pstudio_graphics_scene_asset.mjs';
import { loadPStudioGLTF } from './pstudio_graphics_gltf_loader.mjs';
import { createPStudioWebGPURenderGraphExecutor } from './pstudio_graphics_webgpu_render_graph_executor.mjs?v=20261202-pgei-sky-palette-v2';

const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const SUPPORTED_PRIMITIVES = new Set(['cube', 'box', 'sphere', 'plane', 'cylinder', 'cone', 'capsule', 'terrain', 'grid', 'water', 'mirror_water']);
const PGEI_GRAPH_FEATURES = Object.freeze({
  // Enable the complete independent frame graph by default. Each pass remains
  // fail-closed: a missing GPU executor or invalid resource dependency rolls
  // the frame back instead of silently presenting a partial image.
  atmosphere: true, ibl: true, shadows: true, depth: true, opaque: true,
  fog: true, water: true, gi: true, volumetrics: true, post: true, present: true
});

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function hashAssetBytes(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input)
    : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
  if (!bytes?.length) throw new TypeError('PGEI model asset bytes are unavailable for content hashing.');
  let hash = 2166136261;
  for (const value of bytes) hash = Math.imul(hash ^ value, 16777619) >>> 0;
  return hash || 1;
}
function vec3(value, fallback) {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return [finite(value[0], fallback[0]), finite(value[1], fallback[1]), finite(value[2], fallback[2])];
  if (value && typeof value === 'object') return [finite(value.x, fallback[0]), finite(value.y, fallback[1]), finite(value.z, fallback[2])];
  return fallback.slice();
}
function colorLinear(input, fallback = [0.82, 0.82, 0.82, 1]) {
  let values = null;
  if (Array.isArray(input) || ArrayBuffer.isView(input)) values = Array.from(input);
  else if (typeof input === 'string') {
    const match = input.trim().match(/^#?([0-9a-f]{6})([0-9a-f]{2})?$/i);
    if (match) {
      const hex = match[1];
      values = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
      values.push(match[2] ? parseInt(match[2], 16) / 255 : 1);
    } else {
      const rgb = input.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
      if (rgb) values = [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, 1];
    }
  }
  if (!values || values.length < 3) return fallback.slice();
  const alpha = finite(values[3], 1);
  const linear = values.slice(0, 3).map(channel => {
    const v = clamp(finite(channel, 0), 0, 1);
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return [...linear, clamp(alpha, 0, 1)];
}
function multiply4(a, b) {
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
    out[col * 4 + row] = sum;
  }
  return out;
}
export function computePStudioPGEIShadowViewProjection(scene) {
  if (!scene || scene.kind !== 'pstudio-graphics-scene-asset') return null;
  const geometries = new Map((scene.geometries || []).map(item => [item.id, item]));
  const spheres = [];
  for (const entity of scene.entities || []) {
    if (entity.visible === false) continue;
    const geometry = geometries.get(entity.geometryId);
    const bounds = geometry?.bounds;
    const matrix = entity.matrixWorld;
    if (!bounds?.min || !bounds?.max || !matrix || matrix.length !== 16) continue;
    const localCenter = bounds.min.map((value, axis) => (Number(value) + Number(bounds.max[axis])) * 0.5);
    const halfExtents = bounds.min.map((value, axis) => Math.max(0, (Number(bounds.max[axis]) - Number(value)) * 0.5));
    const center = [
      matrix[0] * localCenter[0] + matrix[4] * localCenter[1] + matrix[8] * localCenter[2] + matrix[12],
      matrix[1] * localCenter[0] + matrix[5] * localCenter[1] + matrix[9] * localCenter[2] + matrix[13],
      matrix[2] * localCenter[0] + matrix[6] * localCenter[1] + matrix[10] * localCenter[2] + matrix[14]
    ];
    const scale = Math.max(
      Math.hypot(matrix[0], matrix[1], matrix[2]),
      Math.hypot(matrix[4], matrix[5], matrix[6]),
      Math.hypot(matrix[8], matrix[9], matrix[10])
    );
    const radius = Math.max(0.001, Math.hypot(...halfExtents) * scale);
    if (center.every(Number.isFinite) && Number.isFinite(radius)) spheres.push({ center, radius });
  }
  if (!spheres.length) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const sphere of spheres) for (let axis = 0; axis < 3; axis += 1) {
    min[axis] = Math.min(min[axis], sphere.center[axis] - sphere.radius);
    max[axis] = Math.max(max[axis], sphere.center[axis] + sphere.radius);
  }
  const center = min.map((value, axis) => (value + max[axis]) * 0.5);
  const radius = Math.max(1, ...spheres.map(item => Math.hypot(
    item.center[0] - center[0], item.center[1] - center[1], item.center[2] - center[2]
  ) + item.radius));
  const sun = vec3(scene.lighting?.sunDirection, [0.4, -0.8, 0.3]);
  let lightDirection = sun.map(value => -value);
  let lightLength = Math.hypot(...lightDirection);
  if (!Number.isFinite(lightLength) || lightLength < 1e-6) { lightDirection = [0.3, 0.8, 0.4]; lightLength = Math.hypot(...lightDirection); }
  lightDirection = lightDirection.map(value => value / lightLength);
  const eye = center.map((value, axis) => value + lightDirection[axis] * (radius * 2.5 + 1));
  const zAxis = eye.map((value, axis) => value - center[axis]);
  const zLength = Math.hypot(...zAxis);
  const z = zAxis.map(value => value / zLength);
  let up = Math.abs(z[1]) > 0.96 ? [0, 0, 1] : [0, 1, 0];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const xRaw = cross(up, z), xLength = Math.hypot(...xRaw);
  const x = xRaw.map(value => value / Math.max(1e-8, xLength));
  const y = cross(z, x);
  const view = [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ];
  const half = radius * 1.1;
  const near = 0.1, far = radius * 6 + 2;
  const projection = [
    1 / half, 0, 0, 0,
    0, 1 / half, 0, 0,
    0, 0, 1 / (near - far), 0,
    0, 0, near / (near - far), 1
  ];
  return multiply4(projection, view);
}

function composeMatrix(position, rotation, scale) {
  const [x, y, z] = rotation.map(value => finite(value, 0));
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  const qx = s1 * c2 * c3 + c1 * s2 * s3;
  const qy = c1 * s2 * c3 - s1 * c2 * s3;
  const qz = c1 * c2 * s3 + s1 * s2 * c3;
  const qw = c1 * c2 * c3 - s1 * s2 * s3;
  const [sx, sy, sz] = scale.map(value => Math.max(0.0001, Math.abs(finite(value, 1))));
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz;
  const wx = qw * qx, wy = qw * qy, wz = qw * qz;
  return [
    (1 - 2 * (yy + zz)) * sx, (2 * (xy + wz)) * sx, (2 * (xz - wy)) * sx, 0,
    (2 * (xy - wz)) * sy, (1 - 2 * (xx + zz)) * sy, (2 * (yz + wx)) * sy, 0,
    (2 * (xz + wy)) * sz, (2 * (yz - wx)) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    finite(position[0], 0), finite(position[1], 0), finite(position[2], 0), 1
  ];
}
function appendQuad(positions, a, b, c, d) {
  const start = positions.length / 3;
  positions.push(...a, ...b, ...c, ...d);
  return [start, start + 1, start + 2, start, start + 2, start + 3];
}
function meshData(type, command) {
  const positions = [], indices = [];
  const width = Math.max(0.001, finite(command.width, 1));
  const height = Math.max(0.001, finite(command.height, 1));
  const depth = Math.max(0.001, finite(command.depth, 1));
  const radius = Math.max(0.001, finite(command.radius, type === 'sphere' ? 0.5 : 0.5));
  if (type === 'cube' || type === 'box') {
    const sx = (type === 'cube' ? finite(command.size, 1) : width) / 2;
    const sy = (type === 'cube' ? finite(command.size, 1) : height) / 2;
    const sz = (type === 'cube' ? finite(command.size, 1) : depth) / 2;
    const faces = [
      [[-sx,-sy,sz],[sx,-sy,sz],[sx,sy,sz],[-sx,sy,sz]],
      [[sx,-sy,-sz],[-sx,-sy,-sz],[-sx,sy,-sz],[sx,sy,-sz]],
      [[-sx,-sy,-sz],[-sx,-sy,sz],[-sx,sy,sz],[-sx,sy,-sz]],
      [[sx,-sy,sz],[sx,-sy,-sz],[sx,sy,-sz],[sx,sy,sz]],
      [[-sx,sy,sz],[sx,sy,sz],[sx,sy,-sz],[-sx,sy,-sz]],
      [[-sx,-sy,-sz],[sx,-sy,-sz],[sx,-sy,sz],[-sx,-sy,sz]]
    ];
    for (const face of faces) indices.push(...appendQuad(positions, ...face));
  } else if (type === 'plane' || type === 'water') {
    const w = width / 2, d = depth / 2;
    indices.push(...appendQuad(positions, [-w,0,-d], [-w,0,d], [w,0,d], [w,0,-d]));
  } else if (type === 'sphere') {
    const segments = 24, rings = 16;
    for (let y = 0; y <= rings; y++) {
      const v = y / rings, theta = v * Math.PI;
      for (let x = 0; x <= segments; x++) {
        const u = x / segments, phi = u * Math.PI * 2;
        positions.push(-radius * Math.cos(phi) * Math.sin(theta), radius * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta));
      }
    }
    for (let y = 0; y < rings; y++) for (let x = 0; x < segments; x++) {
      const a = y * (segments + 1) + x, b = a + segments + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  } else if (type === 'cylinder' || type === 'cone' || type === 'capsule') {
    const radial = 24;
    let profile;
    if (type === 'cone') profile = [[radius, -height/2], [0, height/2]];
    else if (type === 'cylinder') profile = [[radius, -height/2], [radius, height/2]];
    else {
      const r = Math.min(radius, height / 2), half = Math.max(0.001, height / 2 - r);
      profile = [];
      for (let i = 0; i <= 6; i++) { const t = i / 6 * Math.PI / 2; profile.push([r * Math.cos(t), -half - r * Math.sin(t)]); }
      profile.push([r, half]);
      for (let i = 0; i <= 6; i++) { const t = i / 6 * Math.PI / 2; profile.push([r * Math.sin(t), half + r * Math.cos(t)]); }
    }
    for (const [r, y] of profile) for (let i = 0; i <= radial; i++) {
      const angle = i / radial * Math.PI * 2;
      positions.push(Math.cos(angle) * r, y, Math.sin(angle) * r);
    }
    for (let row = 0; row < profile.length - 1; row++) for (let i = 0; i < radial; i++) {
      const a = row * (radial + 1) + i, b = a + radial + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  } else if (type === 'terrain') {
    const segments = Math.max(2, Math.min(48, Math.floor(finite(command.segments, 16))));
    for (let z = 0; z <= segments; z++) for (let x = 0; x <= segments; x++) {
      const px = (x / segments - 0.5) * width, pz = (z / segments - 0.5) * depth;
      const py = finite(command.height, 1) * (Math.sin(px * 0.18) * Math.cos(pz * 0.16) * 0.5 + Math.sin((px + pz) * 0.07) * 0.15);
      positions.push(px, py, pz);
    }
    for (let z = 0; z < segments; z++) for (let x = 0; x < segments; x++) {
      const a = z * (segments + 1) + x, b = a + 1, c = a + segments + 1, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  } else if (type === 'grid') {
    const size = Math.max(1, finite(command.size, 500)), divisions = Math.max(2, Math.min(200, Math.floor(finite(command.divisions, 100))));
    const y = finite(command.y, 0), step = size / divisions, half = size / 2;
    const thickness = Math.max(0.002, size * 0.0005);
    for (let i = 0; i <= divisions; i++) {
      const p = -half + i * step;
      indices.push(...appendQuad(positions, [-half,y-thickness/2,p-thickness/2], [-half,y-thickness/2,p+thickness/2], [half,y-thickness/2,p+thickness/2], [half,y-thickness/2,p-thickness/2]));
      indices.push(...appendQuad(positions, [p-thickness/2,y-thickness/2,-half], [p+thickness/2,y-thickness/2,-half], [p+thickness/2,y-thickness/2,half], [p-thickness/2,y-thickness/2,half]));
    }
  }
  if (!positions.length || !indices.length) throw new Error('Unsupported or empty PGEI primitive geometry: ' + type);
  const vertexCount = positions.length / 3;
  const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
  const signature = JSON.stringify([
    type, finite(command.size, 1), width, height, depth, radius,
    finite(command.segments, 16), finite(command.divisions, 100),
    finite(command.y, 0)
  ]);
  let revision = 2166136261;
  for (let index = 0; index < signature.length; index++) {
    revision = Math.imul(revision ^ signature.charCodeAt(index), 16777619) >>> 0;
  }
  return { positions: new Float32Array(positions), indices: new IndexArray(indices), revision: revision || 1 };
}
export async function decodePStudioImageRgba8(bytes, mimeType, environment = {}) {
  const source = bytes instanceof Uint8Array
    ? bytes
    : bytes instanceof ArrayBuffer
      ? new Uint8Array(bytes)
      : ArrayBuffer.isView(bytes)
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : null;
  if (!source?.byteLength) throw new TypeError('PGEI image decoding requires non-empty image bytes.');
  const BlobCtor = environment.Blob || globalThis.Blob;
  if (typeof BlobCtor !== 'function') throw new Error('This browser cannot create an image Blob for PGEI decoding.');
  const blob = new BlobCtor([source], { type: String(mimeType || 'application/octet-stream') });
  const createBitmap = environment.createImageBitmap || globalThis.createImageBitmap;
  const OffscreenCanvasCtor = environment.OffscreenCanvas || globalThis.OffscreenCanvas;
  const documentRef = environment.document || globalThis.document;
  let bitmap = null, image = null, objectUrl = null;
  try {
    if (typeof createBitmap === 'function') {
      bitmap = await createBitmap(blob);
    } else {
      const ImageCtor = environment.Image || globalThis.Image;
      const urlApi = environment.URL || globalThis.URL;
      if (typeof ImageCtor !== 'function' || typeof urlApi?.createObjectURL !== 'function') {
        throw new Error('This browser has neither createImageBitmap nor a Blob-backed Image decoder.');
      }
      objectUrl = urlApi.createObjectURL(blob);
      image = await new Promise((resolve, reject) => {
        const candidate = new ImageCtor();
        candidate.onload = () => resolve(candidate);
        candidate.onerror = () => reject(new Error('PGEI could not decode the GLTF image resource.'));
        candidate.src = objectUrl;
      });
    }
    const drawable = bitmap || image;
    const width = Math.floor(Number(drawable?.width || drawable?.naturalWidth));
    const height = Math.floor(Number(drawable?.height || drawable?.naturalHeight));
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
        width * height > 67108864) {
      throw new RangeError('PGEI decoded image dimensions are invalid or exceed the 64-megapixel safety limit.');
    }
    const canvas = typeof OffscreenCanvasCtor === 'function'
      ? new OffscreenCanvasCtor(width, height)
      : documentRef?.createElement?.('canvas');
    if (!canvas) throw new Error('PGEI image decoding requires OffscreenCanvas or a document canvas.');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext?.('2d', { willReadFrequently: true });
    if (!context?.drawImage || !context?.getImageData) throw new Error('PGEI could not acquire a 2D image decode context.');
    context.drawImage(drawable, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    const data = new Uint8Array(pixels.data);
    if (data.length !== width * height * 4) throw new Error('PGEI image decoder returned an invalid RGBA8 buffer.');
    return Object.freeze({ width, height, data });
  } finally {
    try { bitmap?.close?.(); } catch (_) {}
    if (objectUrl) {
      try { (environment.URL || globalThis.URL)?.revokeObjectURL?.(objectUrl); } catch (_) {}
    }
  }
}

function commandListMap(commands) {
  if (commands instanceof Map) return commands;
  if (Array.isArray(commands)) return new Map(commands);
  if (commands && typeof commands === 'object') return new Map(Object.entries(commands));
  throw new TypeError('PGEI PS command adapter requires a Map or object of owner command lists.');
}

function canonicalCommandValue(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? String(value) : value;
  }
  if (ArrayBuffer.isView(value)) return Array.from(value, item => canonicalCommandValue(item, seen));
  if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    result = value.map(item => canonicalCommandValue(item, seen));
  } else {
    result = {};
    for (const key of Object.keys(value).sort()) {
      result[key] = canonicalCommandValue(value[key], seen);
    }
  }
  seen.delete(value);
  return result;
}

function commandMapSignature(commandMap) {
  return JSON.stringify([...commandMap.entries()].map(([owner, listValue]) => [
    String(owner),
    canonicalCommandValue(Array.isArray(listValue) ? listValue : listValue?.draw || [])
  ]));
}
function getCameraCommand(commandMap) {
  for (const list of commandMap.values()) for (const command of list || []) if (command?.type === 'camera') return command;
  return null;
}
function getEnvironmentCommand(commandMap) {
  for (const list of commandMap.values()) for (const command of list || []) if (command?.type === 'environment') return command;
  return null;
}
function unsupportedCommand(command) {
  const type = String(command?.type || '');
  const unsupported = new Set(['particles','particle_emitter','particle_emitter_stop','trail','camera_shake','camera_fx','postfx','animation_blend','animation_layer','ik','locomotion','material_custom','model_mesh_collider']);
  if (unsupported.has(type)) return type;
  if (type === 'material' && (command.shader === 'custom' || command.shader === 'normal' || command.shader === 'wireframe')) return 'material:' + String(command.shader);
  return null;
}

/**
 * Fail-closed preflight for the live PS command stream. The legacy renderer is
 * retained whenever a feature lacks PGEI execution or visual-parity evidence.
 * This is intentionally stricter than the data converter: successful parsing
 * is not equivalent to production compatibility.
 */
export function inspectPStudioPGEICompatibility(commands, options = {}) {
  const commandMap = commandListMap(commands);
  const models = options.models || new Map();
  const blockers = [];
  const warnings = [];
  const pendingAssets = new Set();
  const counts = Object.create(null);
  const add = (code, message, details = {}) => {
    if (blockers.some(item => item.code === code && item.message === message)) return;
    blockers.push(Object.freeze({ code, message, ...details }));
  };
  let lightCount = 0;
  let animationCount = 0;
  let waterCount = 0;
  for (const [ownerId, value] of commandMap.entries()) {
    const list = Array.isArray(value) ? value : value?.draw || [];
    for (let index = 0; index < list.length; index += 1) {
      const command = list[index];
      if (!command || typeof command !== 'object') {
        add('invalid-command', 'A draw command is not a plain object.', { ownerId: String(ownerId), index });
        continue;
      }
      const type = String(command.type || '');
      counts[type] = (counts[type] || 0) + 1;
      if (type === 'water' || type === 'mirror_water') {
        waterCount += 1;
        if (Math.abs(finite(command.rotationX, 0)) > 0.001 || Math.abs(finite(command.rotationZ, 0)) > 0.001) {
          add('water-plane-orientation', 'PGEI planar water currently requires a horizontal surface; tilted water remains on the preserved renderer.', { ownerId: String(ownerId), index });
        }
      }
      if (type === 'environment') {
        const preset = String(command.preset || 'day').toLowerCase();
        const protectedEnvironment = typeof options.isProtectedEnvironmentActive === 'function'
          ? options.isProtectedEnvironmentActive() === true
          : options.isProtectedEnvironmentActive === true;
        const explicitStudioPreview = preset === 'studio' &&
          options.allowStudioEnvironment === true && !protectedEnvironment;
        if (explicitStudioPreview) {
          warnings.push(Object.freeze({
            code: 'studio-environment-preview',
            message: 'The opt-in PGEI Studio preview uses its independent atmosphere and is not a parity claim for the protected GENESIS sky.',
            ownerId: String(ownerId), index, preset
          }));
        } else {
          add(
            'environment-parity',
            'GENESIS, the protected 2026-11-24 sky, and environment/IBL output have not passed PGEI image and temporal parity validation.',
            { ownerId: String(ownerId), index, preset }
          );
        }
        continue;
      }
      if (type === 'model_material' && (
        command.diffuseRoughness != null ||
        command.recomputeNormals === true ||
        command.toon?.enabled === true
      )) {
        add('unsupported-material-override', 'This PGEI model-material override requests diffuse roughness, normal regeneration or the legacy Toon stack, which has not passed material parity validation.', {
          ownerId: String(ownerId), index, commandType: 'model_material'
        });
      }
      const unsupported = unsupportedCommand(command);
      if (unsupported) {
        add('unsupported-command', 'PGEI does not yet execute this PS command: ' + unsupported + '.', {
          ownerId: String(ownerId), index, commandType: unsupported
        });
        continue;
      }
      if (type === 'animation') {
        if (command.stop !== true && String(command.clipName || '').trim()) {
          animationCount += 1;
          const modelCommand = list.find(item => item?.type === 'model' && item.name);
          const modelName = String(modelCommand?.name || '');
          if (!modelName) {
            add('animation-model-missing', 'A PS animation command must belong to an owner with a GLB model command.', { ownerId: String(ownerId), index });
          } else {
            const loaded = models.get(modelName);
            if (!loaded) pendingAssets.add(modelName);
            else {
              const clipName = String(command.clipName || '');
              const clip = (loaded.asset?.animations || []).find(item => item.id === clipName || item.metadata?.name === clipName);
              if (!clip) add('animation-clip-missing', 'The requested GLB animation clip is not present in the loaded model: ' + clipName + '.', { ownerId: String(ownerId), model: modelName, clipName });
            }
          }
        }
        continue;
      }
      if (type === 'light') {
        lightCount += 1;
        if (lightCount > 8) add('light-budget', 'PGEI supports at most eight additional PS lights in this path.', { maximum: 8, actual: lightCount });
      }
      if (type === 'model') {
        const name = String(command.name || '');
        const loaded = models.get(name);
        if (!loaded) {
          if (name) pendingAssets.add(name);
          continue;
        }
        for (const unsupportedFeature of loaded.report?.unsupported || []) {
          add('unsupported-model-feature', 'GLB feature is not supported by the active PGEI model path: ' + String(unsupportedFeature.feature || 'unknown') + '.', {
            model: name, feature: String(unsupportedFeature.feature || 'unknown')
          });
        }
      } else if (type && !['camera','environment','light','material','model_material','toon_material','animation'].includes(type) && !SUPPORTED_PRIMITIVES.has(type)) {
        add('unsupported-command', 'PGEI does not recognize this PS draw command: ' + type + '.', {
          ownerId: String(ownerId), index, commandType: type
        });
      }
    }
  }
  if (waterCount > 1) add('water-reflector-limit', 'The current PGEI production water slice supports one horizontal planar reflector per frame.', { maximum: 1, actual: waterCount });
  if (waterCount > 0 && (options.graphFeatures?.water ?? PGEI_GRAPH_FEATURES.water) !== true) add('water-graph-disabled', 'PGEI water requires the dedicated mask, depth, planar-reflection and composite Render Graph passes.', { waterCount });
  if (waterCount > 0 && options.renderGraphAvailable === false) add('water-render-graph-unavailable', 'PGEI water cannot use the direct-scene fallback because its water Render Graph is unavailable.', { waterCount });
  if (animationCount > 1) add('animation-multiplex-limit', 'The current PGEI PS frame supports one active GLB animation clip at a time.', { maximum: 1, actual: animationCount });
  const orderedBlockers = Object.freeze(blockers);
  const pending = Object.freeze([...pendingAssets].sort());
  return Object.freeze({
    compatible: orderedBlockers.length === 0,
    blockers: orderedBlockers,
    warnings: Object.freeze(warnings),
    pendingAssets: pending,
    lightCount,
    animationCount,
    waterCount,
    commandCount: Object.values(counts).reduce((sum, count) => sum + count, 0),
    commandTypes: Object.freeze({ ...counts }),
    route: orderedBlockers.length === 0 ? 'pgei' : 'preserved-legacy'
  });
}
function collectCommandData(commandMap, options = {}) {
  const geometries = [], materials = [], textures = [], entities = [], waterEntities = [], lights = [], nodes = [], skins = [], animations = [];
  const waterGeometryIds = new Set();
  let waterSettings = null;
  const animationSelections = [];
  const geometryIds = new Set(), materialIds = new Set(), textureIds = new Set(), loadedModels = options.models || new Map();
  const modelRequests = [];
  const sceneCommands = commandMap.get('__scene__') || [];
  let environment = getEnvironmentCommand(commandMap) || {};
  const profile = options.environmentProfile || {};
  const timeSeconds = Math.max(0, finite(options.timeSeconds, 0));
  const profileName = String(environment.preset || profile.visualPreset || profile.name || 'day').toLowerCase();
  const timeOfDay = Number(environment.timeOfDay ?? profile.timeOfDay);
  const night = Number.isFinite(timeOfDay) ? timeOfDay >= 19 || timeOfDay < 5 : profileName === 'night';
  const dusk = profileName === 'dusk' || (Number.isFinite(timeOfDay) && timeOfDay >= 16 && timeOfDay < 19);
  const ambientSkyColor = colorLinear(profile.hemisphereSky,
    night ? [0.32,0.41,0.56,1] : dusk ? [0.57,0.35,0.49,1] : [0.745,0.88,1,1]).slice(0,3);
  const ambientGroundColor = colorLinear(profile.hemisphereGround,
    night ? [0.08,0.11,0.16,1] : dusk ? [0.26,0.22,0.30,1] : [0.47,0.52,0.43,1]).slice(0,3);
  const defaultLight = colorLinear(profile.lightColor,
    night ? [0.48,0.62,0.92,1] : dusk ? [1,0.53,0.28,1] : [1,0.93,0.82,1]).slice(0,3);
  const atmosphereSunColor = colorLinear(profile.atmosphereSunColor || profile.sunColor || profile.lightColor,
    night ? [0.70,0.81,1,1] : dusk ? [1,0.70,0.48,1] : [1,0.97,0.88,1]).slice(0,3);
  const atmosphereMoonColor = colorLinear(profile.moonColor, [0.62,0.72,1,1]).slice(0,3);
  const lightDirection = [
    finite(profile.lightX, night ? -0.38 : dusk ? 0.60 : -0.35),
    finite(profile.lightY, night ? -0.88 : dusk ? -0.008 : -0.89),
    finite(profile.lightZ, night ? -0.27 : dusk ? 0.80 : -0.28)
  ];
  const clearColor = environment.background ? colorLinear(environment.background, [0.03,0.04,0.06,1]) :
    night ? [0.006,0.012,0.035,1] : dusk ? [0.16,0.075,0.055,1] : [0.20,0.30,0.42,1];

  function addMaterial(id, source = {}) {
    const key = String(id);
    if (materialIds.has(key)) return key;
    materialIds.add(key);
    const rawColor = source.color ?? source.baseColor;
    const baseColor = Array.isArray(rawColor) && rawColor.length === 4
      ? Array.from(rawColor, value => clamp(finite(value, 1), 0, 1))
      : colorLinear(rawColor, [0.82,0.82,0.82,1]);
    const model = source.shader === 'toon' ? 'toon' : source.shader === 'unlit' ? 'unlit' : 'pbr';
    materials.push({
      id: key, model, baseColor,
      metallic: clamp(finite(source.metalness ?? source.metallic, 0.04), 0, 1),
      roughness: clamp(finite(source.roughness, 0.72), 0, 1),
      opacity: clamp(finite(source.opacity, baseColor[3]), 0, 1),
      alphaMode: baseColor[3] < 1 ? 'blend' : 'opaque',
      doubleSided: source.doubleSided === true || source.doubleSide === true,
      emissive: colorLinear(source.emissive, [0,0,0,1]).slice(0,3),
      emissiveStrength: Math.max(0, finite(source.emissiveIntensity, 0)),
      textures: []
    });
    return key;
  }
  function addGeometry(id, command) {
    if (geometryIds.has(id)) return;
    const data = meshData(command.type, command);
    geometryIds.add(id);
    geometries.push({ id, ...data });
  }
  for (const [ownerId, listValue] of commandMap.entries()) {
    const list = Array.isArray(listValue) ? listValue : listValue?.draw || [];
    const ownerMaterial = { color: '#d1d5db', roughness: 0.72, metalness: 0.04, shader: 'standard' };
    let ownerModelName = null;
    let ownerModelPrefix = null;
    for (const command of list) {
      if (!command || typeof command !== 'object') continue;
      const unsupported = unsupportedCommand(command);
      if (unsupported) {
        const error = new Error('This PGEI PS command currently requires the preserved legacy renderer: ' + unsupported);
        error.code = 'PSTUDIO_PGEI_COMMAND_UNSUPPORTED';
        error.commandType = unsupported;
        throw error;
      }
      if (command.type === 'camera' || command.type === 'environment' || command.type === 'light' ||
          command.type === 'material' || command.type === 'model_material' || command.type === 'toon_material') {
        if (command.type === 'material') {
          // Preserve the legacy PS command contract: material changes roughness,
          // metalness and shader state; primitive color is authored on the draw
          // command itself. The legacy renderer does not consume material.color.
          const { color: _legacyIgnoredColor, ...materialState } = command;
          Object.assign(ownerMaterial, materialState);
        }
        if (command.type === 'toon_material') Object.assign(ownerMaterial, { shader: 'toon' });
        if (command.type === 'light') {
          if (lights.length >= 8) throw new RangeError('PGEI direct scene path supports up to eight additional PS lights.');
          const color = colorLinear(command.color, [1,1,1,1]).slice(0,3);
          const kind = String(command.kind || 'point');
          const position = [finite(command.x,0),finite(command.y,0),finite(command.z,0)];
          const target = [finite(command.targetX,0),finite(command.targetY,0),finite(command.targetZ,0)];
          const direction = target.map((value,index)=>value-position[index]);
          lights.push({ type: kind === 'spot' ? 'spot' : kind === 'directional' ? 'directional' : 'point',
            position, direction: Math.hypot(...direction) > 1e-6 ? direction : [0,-1,0],
            color, intensity: Math.max(0,finite(command.intensity,1)), range: Math.max(0,finite(command.distance,0)),
            innerConeCos: Math.cos(Math.max(0,finite(command.angle,Math.PI/5))*0.8),
            outerConeCos: Math.cos(Math.max(0,finite(command.angle,Math.PI/5))) });
        }
        continue;
      }
      if (command.type === 'animation') {
        if (command.stop === true || !String(command.clipName || '').trim()) continue;
        const modelCommand = list.find(item => item?.type === 'model' && item.name);
        const modelName = ownerModelName || String(modelCommand?.name || '');
        if (!modelName) throw new Error('PGEI animation command is not attached to a GLB model: ' + String(ownerId));
        const loaded = loadedModels.get(modelName);
        if (!loaded) { modelRequests.push(modelName); continue; }
        const prefix = ownerModelPrefix || ('psmodel.' + encodeURIComponent(modelName) + '.' + String(loaded.revision || 1) + '.');
        const requestedClip = String(command.clipName || '');
        const sourceClip = (loaded.asset.animations || []).find(item => item.id === requestedClip || item.metadata?.name === requestedClip);
        if (!sourceClip) throw new Error('PGEI GLB animation clip was not found: ' + requestedClip + ' (' + modelName + ').');
        animationSelections.push(Object.freeze({
          ownerId: String(ownerId), modelName,
          clipId: prefix + sourceClip.id,
          loop: command.loop !== false,
          speed: clamp(finite(command.speed, 1), 0, 8)
        }));
        continue;
      }
      if (command.type === 'model') {
        const modelName = String(command.name || '');
        ownerModelName = modelName;
        const loaded = loadedModels.get(modelName);
        if (!loaded) { modelRequests.push(modelName); continue; }
        const prefix = 'psmodel.' + encodeURIComponent(modelName) + '.' + String(loaded.revision || 1) + '.';
        ownerModelPrefix = prefix;
        const transform = composeMatrix(
          [finite(command.x,0),finite(command.y,0),finite(command.z,0)],
          [finite(command.rotationX,0),finite(command.rotationY,0),finite(command.rotationZ,0)],
          [finite(command.scale,1),finite(command.scale,1),finite(command.scale,1)]);
        const geometryMap = new Map(loaded.asset.geometries.map(item => [item.id, prefix + item.id]));
        const materialMap = new Map(loaded.asset.materials.map(item => [item.id, prefix + item.id]));
        const textureMap = new Map(loaded.asset.textures.map(item => [item.id, prefix + item.id]));
        const nodeMap = new Map(loaded.asset.nodes.map(item => [item.id, prefix + item.id]));
        const skinMap = new Map(loaded.asset.skins.map(item => [item.id, prefix + item.id]));
        for (const geometry of loaded.asset.geometries) {
          const id = geometryMap.get(geometry.id);
          if (!geometryIds.has(id)) { geometryIds.add(id); geometries.push({ ...geometry, id }); }
        }
        for (const texture of loaded.asset.textures) {
          const id = textureMap.get(texture.id);
          if (!textureIds.has(id)) { textureIds.add(id); textures.push({ ...texture, id }); }
        }
        const materialOverrides = list.filter(item => item?.type === 'model_material');
        for (const material of loaded.asset.materials) {
          const id = materialMap.get(material.id);
          const textureIdsMapped = Object.fromEntries(Object.entries(material.textureIds || {}).map(([slot, textureId]) => [slot, textureId ? textureMap.get(textureId) : null]));
          let resolvedMaterial = { ...material };
          const materialNames = new Set([
            String(material.name || ''),
            String(material.metadata?.sourceName || ''),
            String(material.metadata?.name || ''),
            String(material.id || '')
          ]);
          for (const override of materialOverrides) {
            const selector = String(override.name ?? '*');
            if (selector !== '*' && !materialNames.has(selector)) continue;
            if (override.roughness != null) resolvedMaterial.roughness = clamp(finite(override.roughness, resolvedMaterial.roughness), 0, 1);
            if (override.metalness != null) resolvedMaterial.metallic = clamp(finite(override.metalness, resolvedMaterial.metallic), 0, 1);
            if (override.color != null) {
              const color = colorLinear(override.color, [...(resolvedMaterial.baseColor || [1,1,1,1]).slice(0,3), 1]);
              resolvedMaterial.baseColor = [...color.slice(0,3), finite(resolvedMaterial.baseColor?.[3], 1)];
            }
            if (override.doubleSide != null) resolvedMaterial.doubleSided = override.doubleSide === true;
            if (override.emissive != null) resolvedMaterial.emissive = colorLinear(override.emissive, resolvedMaterial.emissive || [0,0,0,1]).slice(0,3);
            if (override.emissiveIntensity != null) resolvedMaterial.emissiveStrength = Math.max(0, finite(override.emissiveIntensity, resolvedMaterial.emissiveStrength ?? 1));
          }
          if (!materialIds.has(id)) {
            materialIds.add(id);
            materials.push({
              ...resolvedMaterial, id, textureIds: textureIdsMapped,
              baseColorTextureId: textureIdsMapped.baseColor || null,
              metadata: { ...(resolvedMaterial.metadata || {}), sourceName: String(material.metadata?.sourceName || material.name || material.id) }
            });
          }
        }
        for (const node of loaded.asset.nodes) nodes.push({ ...node, id: nodeMap.get(node.id), parentId: node.parentId ? nodeMap.get(node.parentId) : null,
          matrix: node.matrix, worldMatrix: multiply4(transform, node.worldMatrix) });
        for (const skin of loaded.asset.skins) skins.push({ ...skin, id: skinMap.get(skin.id),
          joints: skin.joints.map(value => nodeMap.get(value)), skeletonRoot: skin.skeletonRoot ? nodeMap.get(skin.skeletonRoot) : null });
        for (const clip of loaded.asset.animations || []) {
          const mappedId = prefix + clip.id;
          if (!animations.some(item => item.id === mappedId)) animations.push({
            ...clip, id: mappedId,
            tracks: (clip.tracks || []).map(track => {
              const targetId = nodeMap.get(track.targetId);
              if (!targetId) throw new Error('PGEI GLB animation references an unknown model node: ' + track.targetId);
              return { ...track, targetId };
            })
          });
        }
        for (const entity of loaded.asset.entities) {
          const id = prefix + entity.id;
          entities.push({ ...entity, id, geometryId: geometryMap.get(entity.geometryId),
            materialIds: entity.materialIds.map(value => materialMap.get(value)),
            skinId: entity.skinId ? skinMap.get(entity.skinId) : null,
            nodeId: entity.nodeId ? nodeMap.get(entity.nodeId) : null,
            matrixWorld: multiply4(transform, entity.matrixWorld),
            castShadow: options.shadows !== false, receiveShadow: options.shadows !== false });
        }
        continue;
      }
      if (!SUPPORTED_PRIMITIVES.has(command.type)) {
        const error = new Error('Unsupported PGEI PS draw command: ' + String(command.type));
        error.code = 'PSTUDIO_PGEI_COMMAND_UNSUPPORTED';
        error.commandType = String(command.type);
        throw error;
      }
      const geometryId = 'ps.geometry.' + ownerId + '.' + list.indexOf(command);
      const materialId = 'ps.material.' + ownerId + '.' + list.indexOf(command);
      const geometryCommand = command.type === 'mirror_water' ? { ...command, type: 'water' } : command;
      addGeometry(geometryId, geometryCommand);
      addMaterial(materialId, { ...ownerMaterial, color: command.color ?? ownerMaterial.color });
      const position = [finite(command.x,0),finite(command.y,0),finite(command.z,0)];
      const rotation = [finite(command.rotationX,0),finite(command.rotationY,0),finite(command.rotationZ,0)];
      const scaleValue = Math.max(0.0001,finite(command.scale,1));
      const matrixWorld = composeMatrix(position, rotation, [scaleValue,scaleValue,scaleValue]);
      if (command.type === 'water' || command.type === 'mirror_water') {
        const maskMaterialId = addMaterial('ps.material.water-mask', { shader: 'unlit', color: [1,1,1,1], roughness: 1, doubleSided: true });
        waterGeometryIds.add(geometryId);
        waterEntities.push({ id: 'ps.water.entity.' + ownerId + '.' + list.indexOf(command), geometryId,
          materialIds: [maskMaterialId], matrixWorld, visible: true, castShadow: false, receiveShadow: false, layers: 0 });
        waterSettings = Object.freeze({
          planeY: position[1],
          waveAmplitude: clamp(finite(command.waveStrength ?? command.waveAmplitude, finite(profile.waterWaveAmplitude, 0.08)), 0, 0.5),
          waveSpeed: Math.max(0.05, finite(command.waveSpeed, finite(profile.waterWaveSpeed, 1))),
          windDirection: Array.isArray(profile.windDirection) ? profile.windDirection.slice(0,2) : [finite(profile.windX, 1), finite(profile.windZ, 0)],
          reflectivity: clamp(finite(command.reflectivity, finite(profile.waterReflectivity, 0.96)), 0, 1),
          absorption: Array.isArray(profile.waterAbsorption) ? profile.waterAbsorption.slice(0,3) : [0.08,0.035,0.018],
          scatteringColor: Array.isArray(profile.waterScatteringColor) ? profile.waterScatteringColor.slice(0,3) : [0.02,0.16,0.2],
          refractionScale: Math.max(0, finite(command.refractionScale, 1.5)),
          thicknessScale: Math.max(0, finite(command.thicknessScale, 0.002)),
          foamDepth: Math.max(0.0001, finite(command.foamDepth, 0.05))
        });
      } else {
        entities.push({ id: 'ps.entity.' + ownerId + '.' + list.indexOf(command), geometryId,
          materialIds: [materialId], matrixWorld,
          visible: true,
          // Match Three.js primitives: ground planes receive shadows but do not
          // cast their own coplanar depth back onto themselves.
          castShadow: options.shadows !== false && command.type !== 'grid' && command.type !== 'plane',
          receiveShadow: options.shadows !== false && command.type !== 'grid',
          layers: 0 });
      }
    }
  }
  const scene = createPStudioGraphicsSceneAsset({
    id: 'pstudio.ps-command-scene', revision: Math.max(1,Math.floor(finite(options.revision,1))),
    geometries, materials, textures, entities, nodes, skins, animations, clearColor,
    lighting: {
      lights,
      ambientColor: ambientSkyColor,
      ambientSkyColor,
      ambientGroundColor,
      ambientIntensity: Math.max(0, finite(profile.hemisphereIntensity, 1)),
      environmentIntensity: Math.max(0, finite(profile.environmentIntensity, 1)),
      sunDirection: lightDirection,
      sunColor: defaultLight,
      sunIntensity: Math.max(0, finite(profile.lightIntensity, night ? 1.08 : dusk ? 1.52 : 2.55)),
      atmosphereSunColor,
      atmosphereMoonColor
    },
    metadata: { source: 'PStudio PS command adapter', timeSeconds, environmentPreset: environment.preset || 'day' }
  });
  const waterMaskMaterial = materials.find(item => item.id === 'ps.material.water-mask');
  const waterScene = waterEntities.length ? createPStudioGraphicsSceneAsset({
    id: 'pstudio.ps-water-mask-scene', revision: Math.max(1,Math.floor(finite(options.revision,1))),
    geometries: geometries.filter(item => waterGeometryIds.has(item.id)),
    materials: waterMaskMaterial ? [waterMaskMaterial] : [], textures: [], entities: waterEntities,
    nodes: [], skins: [], animations: [], clearColor: [0,0,0,0], lighting: scene.lighting,
    metadata: { source: 'PStudio PS water mask adapter', timeSeconds }
  }) : null;
  if (animationSelections.length > 1) throw new Error('PGEI PS command rendering currently supports one active GLB animation clip per frame.');
  return { scene, waterScene, water: waterSettings, modelRequests: [...new Set(modelRequests)], cameraCommand: getCameraCommand(commandMap), environment, animation: animationSelections[0] || null };
}

export function buildPStudioGraphicsSceneFromCommands(commands, options = {}) {
  return collectCommandData(commandListMap(commands), options);
}

export function createPStudioPSCommandRenderer(options = {}) {
  const legacyCanvas = options.legacyCanvas || null;
  if (!legacyCanvas || typeof legacyCanvas.cloneNode !== 'function') throw new TypeError('PGEI PS command renderer requires the existing PStudio 3D canvas for safe rollback.');
  const canvas = legacyCanvas.cloneNode(false);
  canvas.id = 'game-3d-canvas-pgei';
  canvas.setAttribute?.('aria-label', 'PGEI WebGPU game canvas');
  canvas.style.display = 'none';
  legacyCanvas.insertAdjacentElement?.('afterend', canvas);
  let runtime = null;
  let camera = null;
  let graphExecutor = null;
  let graphSuite = null;
  let graphMaterialization = null;
  let graphTargetWidth = 0;
  let graphTargetHeight = 0;
  let graphRequestedWidth = 0;
  let graphRequestedHeight = 0;
  let graphResizeGeneration = 0;
  let graphResizePromise = Promise.resolve(true);
  let graphOutputFormat = 'bgra8unorm';
  let graphRenderInFlight = false;
  let pendingGraphFrame = null;
  let graphUnavailable = false;
  let initialized = false;
  let active = false;
  let disposed = false;
  let fallbackLocked = false;
  let fallbackSignature = '';
  let revision = 0;
  let frameSequence = 0;
  let submittedFrameSequence = 0;
  let completedFrameSequence = 0;
  let lastCommands = null;
  let lastSceneId = 'pstudio.ps-command-scene';
  let lastFrameTimeSeconds = 0;
  let renderScale = 1;
  let lastCpuFrameMs = null;
  let lastCpuRenderSubmitMs = null;
  let lastFrameIntervalMs = null;
  let previousFrameStartAt = null;
  let lastEstimatedGpuBytes = null;
  let pvcsOverrideSequence = 0;
  let lastPvcsGpuSampleSequence = 0;
  let lastPvcsGpuSampleContext = null;
  const pvcsOverrides = new Map();
  const pvcsGpuFrameContexts = new Map();
  const lastCpuStageMetrics = new Map();
  let lastError = null;
  let lastCompatibility = null;
  let activeAnimationKey = '';
  let animationEpochSeconds = 0;
  const modelAssets = new Map();
  const modelPromises = new Map();
  const modelEpochs = new Map();
  const assetStore = options.assetStore || (() => globalThis.PStudioAssetStore);

  function showPGEI() {
    if (disposed) return;
    canvas.style.display = 'block';
    legacyCanvas.style.display = 'none';
    const wasActive = active;
    active = true;
    // The preview may have been initialized while its parent workspace was hidden.
    // Re-measure after the PGEI canvas becomes the visible surface.
    resize();
    if (!wasActive) {
      try { options.onActivation?.(Object.freeze({ frameId: frameSequence, backend: 'webgpu' })); } catch (_) {}
    }
  }
  function showLegacy(reason, signature = '', compatibility = reason?.compatibility || null) {
    active = false;
    fallbackLocked = true;
    pendingGraphFrame = null;
    pvcsGpuFrameContexts.clear();
    if (signature) fallbackSignature = signature;
    canvas.style.display = 'none';
    legacyCanvas.style.display = 'block';
    lastError = reason instanceof Error ? reason : new Error(String(reason || 'PGEI returned to the legacy renderer.'));
    lastCompatibility = compatibility || lastCompatibility;
    try {
      options.onFallback?.(Object.freeze({
        reason: lastError.message,
        error: lastError,
        compatibility: lastCompatibility
      }));
    } catch (_) {}
  }
  function pvcsNow() { return globalThis.performance?.now?.() ?? Date.now(); }
  function resolvePVCS() {
    try { return options.getPVCS?.() || options.pvcs || globalThis.PStudioPVCS || null; } catch (_) { return null; }
  }
  function activeGpuMetrics() {
    return graphExecutor?.getMetrics?.() || runtime?.getMetrics?.() || {};
  }
  function rememberPVCSGpuFrame(frameState) {
    if (frameState?.enabled !== true || frameState.profiler?.isMonitoringEnabled?.() !== true) return null;
    const nextFrameSequence = Number(activeGpuMetrics().gpuRenderFrameSequence);
    if (!Number.isSafeInteger(nextFrameSequence) || nextFrameSequence < 0) return null;
    const sourceFrameSequence = nextFrameSequence + 1;
    pvcsGpuFrameContexts.set(sourceFrameSequence, {
      profiler: frameState.profiler,
      context: frameState.context,
      generation: frameState.generation
    });
    while (pvcsGpuFrameContexts.size > 64) {
      const oldest = pvcsGpuFrameContexts.keys().next().value;
      pvcsGpuFrameContexts.delete(oldest);
    }
    return sourceFrameSequence;
  }
  function forgetPVCSGpuFrame(sourceFrameSequence) {
    if (sourceFrameSequence == null) return false;
    return pvcsGpuFrameContexts.delete(sourceFrameSequence);
  }
  function collectPVCSGpuFrameMetrics() {
    const gpu = activeGpuMetrics();
    const sampleSequence = Number(gpu.gpuRenderSampleSequence) || 0;
    if (gpu.gpuTimingFresh !== true || !Number.isSafeInteger(sampleSequence) || sampleSequence <= lastPvcsGpuSampleSequence) return false;
    lastPvcsGpuSampleSequence = sampleSequence;
    const sourceFrameSequence = Number(gpu.gpuRenderSourceFrameSequence) || 0;
    const captured = pvcsGpuFrameContexts.get(sourceFrameSequence) || null;
    for (const sequence of pvcsGpuFrameContexts.keys()) {
      if (sequence <= sourceFrameSequence) pvcsGpuFrameContexts.delete(sequence);
    }
    if (!captured || captured.profiler?.isMonitoringEnabled?.() !== true ||
        captured.generation !== captured.profiler.getMonitoringGeneration?.()) return false;
    const recorded = captured.profiler.recordGpuFrameMetrics?.(
      gpu.gpuRenderMs, captured.context, captured.generation
    ) === true;
    if (recorded) lastPvcsGpuSampleContext = captured.context || null;
    return recorded;
  }
  function beginPVCSFrame() {
    if (!active || disposed) return { profiler: null, enabled: false, context: null, generation: null };
    collectPVCSGpuFrameMetrics();
    const profiler = resolvePVCS();
    if (profiler?.isMonitoringEnabled?.() !== true) return { profiler, enabled: false, context: null, generation: null };
    const context = profiler.beginFrame?.() || profiler.captureContext?.() || null;
    return { profiler, enabled: true, context, generation: profiler.getMonitoringGeneration?.() ?? null };
  }
  function measurePVCSStage(frameState, stageId, callback) {
    if (frameState?.enabled !== true) return callback();
    const startedAt = pvcsNow();
    try {
      if (typeof frameState.profiler.measure === 'function') {
        return frameState.profiler.measure(stageId, callback, frameState.context);
      }
      return callback();
    } finally {
      const elapsed = Math.max(0, pvcsNow() - startedAt);
      lastCpuStageMetrics.set(stageId, Object.freeze({ cpuStageMs: elapsed, sourceFrameSequence: frameSequence + 1, context: frameState.context }));
    }
  }
  function finishPVCSFrame(frameState, startedAt) {
    if (frameState?.enabled !== true) return;
    collectPVCSGpuFrameMetrics();
    lastCpuFrameMs = Math.max(0, pvcsNow() - startedAt);
    frameState.profiler.recordFrameMetrics?.(lastCpuFrameMs);
  }
  function estimateSceneUploadBytes(scene) {
    let total = 0;
    const count = value => { if (ArrayBuffer.isView(value)) total += value.byteLength; };
    for (const geometry of scene?.geometries || []) {
      for (const key of ['positions','normals','uvs','uv2s','indices','jointIndices','jointWeights','tangents','colors']) count(geometry[key]);
    }
    for (const texture of scene?.textures || []) count(texture.data);
    for (const skin of scene?.skins || []) count(skin.inverseBindMatrices);
    return total;
  }
  function getPerformanceStats() {
    const viewport = dimensions();
    const gpu = activeGpuMetrics();
    const gpuRenderMs = gpu.gpuRenderMs == null || !Number.isFinite(Number(gpu.gpuRenderMs)) ? null : Number(gpu.gpuRenderMs);
    return Object.freeze({
      backend: 'webgpu', scene: lastSceneId,
      quality: String(options.getQuality?.() || options.qualityPreset || 'pgei-default'),
      renderWidth: Math.max(1, Number(canvas.width) || Math.round(viewport.width * viewport.pixelRatio)),
      renderHeight: Math.max(1, Number(canvas.height) || Math.round(viewport.height * viewport.pixelRatio)),
      renderPixelRatio: viewport.pixelRatio,
      renderGraphWidth: graphTargetWidth || null,
      renderGraphHeight: graphTargetHeight || null,
      renderEffects: Object.freeze({ ao: false, ssr: false, volumetricClouds: false, volumetricFog: false, contactShadows: false }),
      cpuFrameMs: lastCpuFrameMs, cpuRenderSubmitMs: lastCpuRenderSubmitMs, frameIntervalMs: lastFrameIntervalMs,
      gpuTimingFresh: gpu.gpuTimingFresh === true, gpuRenderMs, gpuTimingAvailable: gpu.gpuTimingAvailable === true,
      gpuTimingSource: gpu.gpuTimingAvailable === true ? String(gpu.gpuTimingSource || 'unavailable') : 'unavailable', estimatedGpuBytes: lastEstimatedGpuBytes,
      cpuStageMetrics: Object.freeze(Object.fromEntries(lastCpuStageMetrics)),
      gpuStageMetrics: Object.freeze({}), renderFrameSequence: frameSequence,
      gpuRenderSampleSequence: Number(gpu.gpuRenderSampleSequence) || 0,
      gpuRenderSourceFrameSequence: Number(gpu.gpuRenderSourceFrameSequence) || 0,
      gpuRenderFrameSequence: Number(gpu.gpuRenderFrameSequence) || 0,
      gpuRenderSampleContext: lastPvcsGpuSampleContext
    });
  }
  function getRendererState() {
    return Object.freeze({
      initialized, active, disposed, revision, frameSequence, submittedFrameSequence, completedFrameSequence,
      modelCount: modelAssets.size, modelsLoading: modelPromises.size, lastError: lastError?.message || null,
      fallbackLocked, graphAvailable: !!graphExecutor && !graphUnavailable,
      compatibility: lastCompatibility, graphRenderInFlight, runtime: runtime?.getState?.() || null
    });
  }
  async function waitForFrame(sequence = frameSequence) {
    const expected = Math.floor(Number(sequence));
    if (!Number.isSafeInteger(expected) || expected < 1 || expected > frameSequence) return false;
    while (submittedFrameSequence < expected) {
      if (disposed || fallbackLocked || runtime?.getState?.().state !== 'ready') return false;
      if (typeof globalThis.requestAnimationFrame !== 'function') return false;
      await new Promise(resolve => globalThis.requestAnimationFrame(resolve));
    }
    if (await graphResizePromise !== true) return false;
    // A submitted WebGPU command buffer is not necessarily complete. The adapter
    // owns the queue fence, so completion is acknowledged only after waitIdle().
    if (await runtime.waitIdle?.() !== true) return false;
    completedFrameSequence = Math.max(completedFrameSequence, expected);
    return completedFrameSequence >= expected;
  }
  async function capturePVCSFrame(captureOptions = {}) {
    if (!active || disposed || !lastCommands) throw new Error('PGEI must be active with a valid scene before capturing a PVCS frame. active=' + active + ' disposed=' + disposed + ' fallbackLocked=' + fallbackLocked + ' lastError=' + String(lastError?.message || ''));
    const device = runtime?.getDevice?.();
    if (!device?.createBuffer || typeof device.queue?.onSubmittedWorkDone !== 'function') {
      throw new Error('PGEI GPU readback requires the active WebGPU device and queue completion support.');
    }
    const sourceWidth = Math.max(1, Math.floor(Number(canvas.width) || 1));
    const sourceHeight = Math.max(1, Math.floor(Number(canvas.height) || 1));
    const bytesPerRow = Math.ceil((sourceWidth * 4) / 256) * 256;
    const readbackSize = bytesPerRow * sourceHeight;
    const bufferUsage = globalThis.GPUBufferUsage || { MAP_READ: 1, COPY_DST: 8 };
    const mapMode = globalThis.GPUMapMode?.READ ?? 1;
    const readbackBuffer = device.createBuffer({
      label: 'PStudio PVCS Surface Readback',
      size: readbackSize,
      usage: bufferUsage.MAP_READ | bufferUsage.COPY_DST
    });
    try {
      const accepted = render(lastCommands, {
        timeSeconds: lastFrameTimeSeconds,
        deltaSeconds: 0,
        readbackRequest: {
          buffer: readbackBuffer,
          width: sourceWidth,
          height: sourceHeight,
          bytesPerRow
        }
      });
      if (!accepted) throw new Error('PGEI rejected the GPU readback frame.');
      const captureSequence = frameSequence;
      if (await waitForFrame(captureSequence) !== true) {
        throw new Error('PGEI GPU readback frame did not complete. stats=' + JSON.stringify(getPerformanceStats()) + ' renderer=' + JSON.stringify(getRendererState()));
      }
      await readbackBuffer.mapAsync(mapMode, 0, readbackSize);
      const mapped = new Uint8Array(readbackBuffer.getMappedRange(0, readbackSize).slice(0));
      const sourcePixels = new Uint8ClampedArray(sourceWidth * sourceHeight * 4);
      const format = String(runtime.getCapabilities?.()?.format || 'bgra8unorm').toLowerCase();
      const isBgra = format.startsWith('bgra');
      for (let y = 0; y < sourceHeight; y += 1) {
        const rowStart = y * bytesPerRow;
        for (let x = 0; x < sourceWidth; x += 1) {
          const src = rowStart + x * 4;
          const dst = (y * sourceWidth + x) * 4;
          if (isBgra) {
            sourcePixels[dst] = mapped[src + 2];
            sourcePixels[dst + 1] = mapped[src + 1];
            sourcePixels[dst + 2] = mapped[src];
          } else {
            sourcePixels[dst] = mapped[src];
            sourcePixels[dst + 1] = mapped[src + 1];
            sourcePixels[dst + 2] = mapped[src + 2];
          }
          sourcePixels[dst + 3] = mapped[src + 3];
        }
      }
      readbackBuffer.unmap();
      const sourceSurface = globalThis.document.createElement('canvas');
      sourceSurface.width = sourceWidth;
      sourceSurface.height = sourceHeight;
      const sourceContext = sourceSurface.getContext('2d', { willReadFrequently: true });
      if (!sourceContext) throw new Error('PGEI GPU readback surface could not create a 2D context.');
      sourceContext.putImageData(new ImageData(sourcePixels, sourceWidth, sourceHeight), 0, 0);
      const maxWidth = clamp(Math.floor(finite(captureOptions.maxWidth, 640)), 32, 1024);
      const maxHeight = clamp(Math.floor(finite(captureOptions.maxHeight, 360)), 18, 1024);
      const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight);
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const surface = globalThis.document.createElement('canvas');
      surface.width = width;
      surface.height = height;
      const context2d = surface.getContext('2d', { willReadFrequently: true });
      if (!context2d) throw new Error('PGEI PVCS scaled readback surface could not create a 2D context.');
      context2d.drawImage(sourceSurface, 0, 0, width, height);
      const pixels = context2d.getImageData(0, 0, width, height);
      const stats = getPerformanceStats();
      return Object.freeze({
        frame: Object.freeze({
          width, height, channels: 4,
          data: new Uint8Array(pixels.data.buffer.slice(pixels.data.byteOffset, pixels.data.byteOffset + pixels.data.byteLength))
        }),
        context: Object.freeze({
          backend: stats.backend, scene: stats.scene, quality: stats.quality,
          renderWidth: stats.renderWidth, renderHeight: stats.renderHeight,
          renderPixelRatio: stats.renderPixelRatio, effects: stats.renderEffects
        }),
        metrics: Object.freeze({
          cpuFrameMs: stats.cpuFrameMs, cpuStageMetrics: stats.cpuStageMetrics,
          cpuRenderSubmitMs: stats.cpuRenderSubmitMs,
          gpuRenderMs: stats.gpuRenderMs, gpuTimingFresh: stats.gpuTimingFresh,
          gpuRenderSampleSequence: stats.gpuRenderSampleSequence,
          gpuRenderSourceFrameSequence: stats.gpuRenderSourceFrameSequence,
          gpuRenderSampleContext: stats.gpuRenderSampleContext,
          gpuStageMetrics: stats.gpuStageMetrics,
          gpuEstimatedBytes: stats.estimatedGpuBytes,
          memorySource: 'pgei-scene-upload-estimate',
          renderFrameSequence: stats.renderFrameSequence,
          readbackSource: 'webgpu-copy-texture-to-buffer',
          readbackFormat: format
        })
      });
    } finally {
      try { if (readbackBuffer.mapState === 'mapped') readbackBuffer.unmap(); } catch (_) {}
      try { readbackBuffer.destroy(); } catch (_) {}
    }
  }
  function applyPVCSFrameBudgetOverride(profile = {}) {
    if (!runtime || disposed || !profile || typeof profile !== 'object' || Array.isArray(profile)) return Object.freeze({ applied: false, reason: 'PGEI runtime is unavailable or profile is invalid.' });
    const keys = Object.keys(profile);
    if (keys.length !== 1 || keys[0] !== 'scale') return Object.freeze({ applied: false, reason: 'PGEI currently supports only the measured render-scale compensation control.' });
    if (pvcsOverrides.size) return Object.freeze({ applied: false, reason: 'A PGEI PVCS override is already active.' });
    const nextScale = Number(profile.scale);
    if (!Number.isFinite(nextScale) || nextScale < 0.65 || nextScale > 1) return Object.freeze({ applied: false, reason: 'PGEI render scale must be between 0.65 and 1.' });
    const token = Object.freeze({ kind: 'pgei-pvcs-rollback', id: ++pvcsOverrideSequence });
    const previousScale = renderScale;
    renderScale = nextScale;
    if (!resize()) { renderScale = previousScale; return Object.freeze({ applied: false, reason: 'PGEI could not apply the render-scale change.' }); }
    pvcsOverrides.set(token, previousScale);
    return Object.freeze({ applied: true, rollbackToken: token, state: Object.freeze({ renderScale }) });
  }
  function rollbackPVCSFrameBudgetOverride(token) {
    if (!pvcsOverrides.has(token)) return false;
    const previousScale = pvcsOverrides.get(token);
    renderScale = previousScale;
    pvcsOverrides.delete(token);
    return resize();
  }
  function dimensions() {
    const canvasRect = canvas.getBoundingClientRect?.();
    const legacyRect = legacyCanvas.getBoundingClientRect?.();
    const visibleRect = rect => rect && Number.isFinite(Number(rect.width)) && Number.isFinite(Number(rect.height)) &&
      Number(rect.width) > 0 && Number(rect.height) > 0;
    // The PGEI canvas is display:none during initialization. Measure its visible
    // legacy counterpart instead of silently falling back to an arbitrary 960px.
    const rect = visibleRect(canvasRect) ? canvasRect : visibleRect(legacyRect) ? legacyRect : {
      width: legacyCanvas.clientWidth || canvas.clientWidth || 960,
      height: legacyCanvas.clientHeight || canvas.clientHeight || 540
    };
    return { width: Math.max(1,Math.round(rect.width || 960)), height: Math.max(1,Math.round(rect.height || 540)),
      pixelRatio: clamp(finite(globalThis.devicePixelRatio,1) * renderScale,0.65,2) };
  }
  function getGraphFeatures() {
    const override = typeof options.getGraphFeatures === 'function'
      ? options.getGraphFeatures(PGEI_GRAPH_FEATURES)
      : null;
    return override && typeof override === 'object'
      ? Object.freeze({ ...PGEI_GRAPH_FEATURES, ...override })
      : PGEI_GRAPH_FEATURES;
  }
  function createSizedGraphSuite(width, height) {
    return graphExecutor.createSuite({
      prefix: 'pstudio.pgei.ps',
      width,
      height,
      outputFormat: graphOutputFormat,
      features: getGraphFeatures()
    });
  }
  async function materializeSizedGraphSuite(suite) {
    return suite.graph.materialize({
      plan: suite.plan,
      backend: graphExecutor.backend,
      resources: { [suite.resources.outputSurface]: runtime.getCurrentSurfaceView() }
    });
  }
  function requestGraphResize(width, height) {
    const nextWidth = Math.max(1, Math.floor(Number(width) || 1));
    const nextHeight = Math.max(1, Math.floor(Number(height) || 1));
    if (!graphExecutor || !graphSuite || !graphMaterialization) return graphResizePromise;
    if (nextWidth === graphRequestedWidth && nextHeight === graphRequestedHeight) return graphResizePromise;

    graphRequestedWidth = nextWidth;
    graphRequestedHeight = nextHeight;
    const generation = ++graphResizeGeneration;

    if (nextWidth === graphTargetWidth && nextHeight === graphTargetHeight) {
      graphResizePromise = graphResizePromise.catch(() => false).then(() => !disposed && !fallbackLocked);
      return graphResizePromise;
    }

    graphResizePromise = graphResizePromise.catch(() => false).then(async () => {
      if (disposed || fallbackLocked || generation !== graphResizeGeneration) return false;
      const nextSuite = createSizedGraphSuite(nextWidth, nextHeight);
      let nextMaterialization = null;
      try {
        nextMaterialization = await materializeSizedGraphSuite(nextSuite);
        if (disposed || fallbackLocked || generation !== graphResizeGeneration) {
          await nextMaterialization?.release?.();
          nextSuite.dispose();
          return false;
        }
        if (runtime?.waitIdle && await runtime.waitIdle() !== true) {
          throw new Error('PGEI could not complete the GPU queue before replacing resized Render Graph resources.');
        }
        if (disposed || fallbackLocked || generation !== graphResizeGeneration) {
          await nextMaterialization?.release?.();
          nextSuite.dispose();
          return false;
        }
        const previousSuite = graphSuite;
        const previousMaterialization = graphMaterialization;
        graphSuite = nextSuite;
        graphMaterialization = nextMaterialization;
        graphTargetWidth = nextWidth;
        graphTargetHeight = nextHeight;
        try { await previousMaterialization?.release?.(); } catch (error) {
          console.warn('[PStudio] PGEI old Render Graph resources could not be released cleanly.', error);
        }
        try { previousSuite?.dispose?.(); } catch (_) {}
        return true;
      } catch (error) {
        try { await nextMaterialization?.release?.(); } catch (_) {}
        try { nextSuite.dispose(); } catch (_) {}
        throw error;
      }
    }).catch(error => {
      if (!disposed && generation === graphResizeGeneration) showLegacy(error, lastRenderSignature);
      return false;
    });
    return graphResizePromise;
  }
  async function initialize() {
    if (disposed) throw new Error('PGEI PS command renderer is disposed.');
    if (initialized) return active || runtime?.getState?.().state === 'ready';
    initialized = true;
    const viewport = dimensions();
    camera = createPStudioGraphicsCamera({ id:'pstudio-main-camera',position:[6,5,8],target:[0,0,0],
      viewport,near:0.1,far:2400,fov:55 });
    runtime = createPStudioGraphicsProductionRuntime({
      canvas, view: camera.getView(), camera,
      createAdapter: options.createAdapter,
      gpu: options.gpu,
      enableTimestampQuery: options.enableTimestampQuery !== false,
      navigatorRef: options.navigatorRef,
      now: () => globalThis.performance?.now?.() ?? Date.now(),
      onStateChange: state => { try { options.onStateChange?.(state); } catch (_) {} },
      onRollbackRequested: detail => { showLegacy(new Error(detail.reason)); return true; },
      onDeviceLost: detail => showLegacy(new Error(detail?.message || 'PGEI WebGPU device was lost.'))
    });
    try {
      await runtime.initialize();
      runtime.resize(viewport.width,viewport.height,viewport.pixelRatio);
      const device = runtime.getDevice?.();
      if (device && runtime.getCurrentSurfaceView?.() && options.enableRenderGraph !== false) {
        try {
          const capabilities = runtime.getCapabilities?.() || {};
          const initialView = camera.setViewport(viewport);
          const viewProjection = multiply4(initialView.projectionMatrix, initialView.viewMatrix);
          const emptyScene = createPStudioGraphicsSceneAsset({
            id: 'pstudio.pgei.empty-bootstrap', revision: 1,
            geometries: [], materials: [], textures: [], entities: [],
            clearColor: [0.015, 0.025, 0.04, 1]
          });
          const api = {
            device,
            getCapabilities: () => runtime.getCapabilities?.() || capabilities,
            getCurrentSurfaceView: () => runtime.getCurrentSurfaceView?.(),
            getCurrentSurfaceTexture: () => runtime.getCurrentSurfaceTexture?.(),
            canvas
          };
          graphExecutor = createPStudioWebGPURenderGraphExecutor({
            device, api, outputFormat: capabilities.format || 'bgra8unorm',
            sceneAsset: emptyScene,
            frame: {
              scene: emptyScene,
              view: { ...initialView, viewProjectionMatrix: viewProjection },
              shadowViewProjection: viewProjection,
              timeSeconds: 0, deltaSeconds: 0,
              features: PGEI_GRAPH_FEATURES
            }
          });
          graphOutputFormat = capabilities.format || 'bgra8unorm';
          graphTargetWidth = Math.max(1, Math.round(viewport.width * viewport.pixelRatio));
          graphTargetHeight = Math.max(1, Math.round(viewport.height * viewport.pixelRatio));
          graphRequestedWidth = graphTargetWidth;
          graphRequestedHeight = graphTargetHeight;
          graphSuite = createSizedGraphSuite(graphTargetWidth, graphTargetHeight);
          graphMaterialization = await materializeSizedGraphSuite(graphSuite);
        } catch (graphError) {
          graphUnavailable = true;
          try { graphMaterialization?.release?.(); } catch (_) {}
          graphMaterialization = null;
          try { graphSuite?.dispose?.(); } catch (_) {}
          graphSuite = null;
          try { graphExecutor?.dispose?.(); } catch (_) {}
          graphExecutor = null;
          console.warn('[PStudio] PGEI Render Graph setup failed; retaining the direct PGEI scene path.', graphError);
        }
      } else {
        graphUnavailable = true;
      }
      return true;
    } catch (error) {
      showLegacy(error);
      return false;
    }
  }
  async function loadModel(name) {
    const key = String(name || '');
    if (!key || modelAssets.has(key)) return modelAssets.get(key) || null;
    if (modelPromises.has(key)) return modelPromises.get(key);
    const epoch = modelEpochs.get(key) || 0;
    let trackedPromise = null;
    const loadPromise = (async () => {
      const store = typeof assetStore === 'function' ? assetStore() : assetStore;
      if (!store || typeof store.get !== 'function') throw new Error('PStudio binary asset store is unavailable for GLB: ' + key);
      const blob = await store.get(key,{cache:false});
      if (!blob) throw new Error('PStudio stored GLB asset was not found: ' + key);
      const modelInput = typeof Blob !== 'undefined' && blob instanceof Blob ? await blob.arrayBuffer() : blob;
      const revision = hashAssetBytes(modelInput);
      const result = await loadPStudioGLTF(modelInput,{id:'pstudio.model.'+key,strict:false,
        decodeImage: (bytes, mimeType) => decodePStudioImageRgba8(bytes, mimeType),
        resolveUri: async uri => {
          if (/^data:/i.test(uri)) return uri;
          const uriPath = decodeURIComponent(String(uri).split(/[?#]/,1)[0]).replace(/\\/g, '/').replace(/^\.\//, '');
          const candidates = [...new Set([uriPath, uriPath.split('/').pop()].filter(Boolean))];
          let external = null;
          for (const candidate of candidates) {
            external = await store.get(candidate,{cache:false});
            if (external) break;
          }
          if (!external) throw new Error('PGEI external glTF resource not found in PStudio Asset Store: ' + candidates.join(' or '));
          return typeof Blob !== 'undefined' && external instanceof Blob ? await external.arrayBuffer() : external;
        }});
      if ((modelEpochs.get(key) || 0) !== epoch) return null;
      if (result.report.unsupported.length) {
        const error = new Error('GLB uses features not yet supported by the independent PGEI runtime: ' + result.report.unsupported.map(item=>item.feature).join(', '));
        error.code='PSTUDIO_PGEI_GLB_UNSUPPORTED';
        error.report=result.report;
        throw error;
      }
      const loaded = Object.freeze({ ...result, revision });
      modelAssets.set(key,loaded);
      return loaded;
    })();
    trackedPromise = loadPromise.finally(() => {
      if (modelPromises.get(key) === trackedPromise) modelPromises.delete(key);
    });
    modelPromises.set(key,trackedPromise);
    return trackedPromise;
  }
  function scheduleGraphFrame(frame, signature, pvcsFrameState = null) {
    if (!graphExecutor || !graphSuite || !graphMaterialization) return false;
    if (pendingGraphFrame) {
      frame.deltaSeconds = Math.max(0, finite(frame.deltaSeconds, 0) + finite(pendingGraphFrame.frame?.deltaSeconds, 0));
    }
    pendingGraphFrame = { frame, signature, pvcs: pvcsFrameState?.profiler || null, pvcsEnabled: pvcsFrameState?.enabled === true, pvcsContext: pvcsFrameState?.context || null, pvcsGeneration: pvcsFrameState?.generation ?? null };
    if (!graphRenderInFlight) void pumpGraphFrames();
    return true;
  }
  async function pumpGraphFrames() {
    if (graphRenderInFlight || disposed) return;
    graphRenderInFlight = true;
    try {
      while (pendingGraphFrame && !disposed && !fallbackLocked) {
        if (await graphResizePromise !== true) {
          if (!fallbackLocked && !disposed) throw new Error('PGEI Render Graph viewport resources are not ready.');
          break;
        }
        const pending = pendingGraphFrame;
        pendingGraphFrame = null;
        // Acquire one canvas surface texture for this frame and use it for both
        // the render-graph output view and PVCS readback. Calling
        // GPUCanvasContext.getCurrentTexture() again during tone-map-present may
        // return a different surface image on implementations with per-acquire
        // presentation textures, producing a blank/stale PVCS capture.
        const outputSurfaceTexture = runtime.getCurrentSurfaceTexture?.();
        if (!outputSurfaceTexture || typeof outputSurfaceTexture.createView !== 'function') {
          throw new Error('PGEI Render Graph could not acquire a coherent canvas surface texture for rendering and PVCS readback.');
        }
        const pendingPVCSState = {
          profiler: pending.pvcs,
          enabled: pending.pvcsEnabled,
          context: pending.pvcsContext,
          generation: pending.pvcsGeneration
        };
        graphExecutor.setFrame({ ...pending.frame, outputSurfaceTexture, pvcsFrame: pendingPVCSState });
        const gpuSourceFrameSequence = rememberPVCSGpuFrame(pendingPVCSState);
        const submitStartedAt = pvcsNow();
        try {
          await graphExecutor.execute(graphSuite, {
            materialized: graphMaterialization,
            outputSurface: outputSurfaceTexture.createView()
          });
          submittedFrameSequence = Math.max(submittedFrameSequence, Number(pending.frame?.frameSequence) || 0);
        } catch (error) {
          forgetPVCSGpuFrame(gpuSourceFrameSequence);
          throw error;
        }
        lastCpuRenderSubmitMs = Math.max(0, pvcsNow() - submitStartedAt);
        if (pending.pvcsEnabled && pending.pvcs?.isMonitoringEnabled?.() === true &&
            pending.pvcsGeneration === pending.pvcs.getMonitoringGeneration?.()) {
          pending.pvcs.recordStage?.('webgpu-render-submit', lastCpuRenderSubmitMs, { context: pending.pvcsContext });
        }
        collectPVCSGpuFrameMetrics();
        if (!active) showPGEI();
      }
    } catch (error) {
      const signature = pendingGraphFrame?.signature || lastRenderSignature;
      showLegacy(error, signature);
      pendingGraphFrame = null;
    } finally {
      graphRenderInFlight = false;
      if (pendingGraphFrame && !disposed && !fallbackLocked) void pumpGraphFrames();
    }
  }
  let lastRenderSignature = '';
  function render(commands, frame = {}) {
    if (disposed) throw new Error('PGEI PS command renderer is disposed.');
    if (!initialized || runtime?.getState?.().state !== 'ready') return false;
    const frameStartedAt = pvcsNow();
    const currentFrameStart = frameStartedAt;
    if (previousFrameStartAt !== null) lastFrameIntervalMs = Math.max(0, currentFrameStart - previousFrameStartAt);
    previousFrameStartAt = currentFrameStart;
    const pvcsFrameState = beginPVCSFrame();
    const commandMap = measurePVCSStage(pvcsFrameState, 'pgei-scene-conversion', () => commandListMap(commands));
    const signature = commandMapSignature(commandMap);
    if (fallbackLocked && signature === fallbackSignature) return false;
    if (fallbackLocked && signature !== fallbackSignature) fallbackLocked = false;
    try {
      lastCommands = commandMap;
      lastCompatibility = inspectPStudioPGEICompatibility(commandMap, {
        models: modelAssets,
        allowStudioEnvironment: options.allowStudioEnvironment === true,
        isProtectedEnvironmentActive: options.isProtectedEnvironmentActive,
        graphFeatures: getGraphFeatures(),
        renderGraphAvailable: options.enableRenderGraph !== false && !graphUnavailable
      });
      if (!lastCompatibility.compatible) {
        const messages = [...new Set(lastCompatibility.blockers.map(item => item.message))];
        const error = new Error(messages.join(' '));
        error.code = lastCompatibility.blockers.some(item => item.code === 'environment-parity')
          ? 'PSTUDIO_PGEI_ENVIRONMENT_PARITY_REQUIRED'
          : 'PSTUDIO_PGEI_PRODUCTION_COMPATIBILITY_REQUIRED';
        error.compatibility = lastCompatibility;
        showLegacy(error, signature, lastCompatibility);
        return false;
      }
      const atmosphere = options.getAtmosphereState?.() || {};
      const { scene, waterScene, water, modelRequests, cameraCommand, environment, animation } = measurePVCSStage(pvcsFrameState, 'pgei-scene-conversion', () => collectCommandData(commandMap,{
        revision:++revision,timeSeconds:frame.timeSeconds,models:modelAssets,
        shadows:getGraphFeatures().shadows,environmentProfile:atmosphere
      }));
      lastSceneId = String(scene.id || 'pstudio.ps-command-scene');
      lastEstimatedGpuBytes = estimateSceneUploadBytes(scene);
      for (const name of modelRequests) loadModel(name).then(()=>{
        if (active && lastCommands) render(lastCommands,{timeSeconds:frame.timeSeconds,deltaSeconds:frame.deltaSeconds});
      }).catch(error=>showLegacy(error));
      if (cameraCommand) {
        camera.setPose({ position:[finite(cameraCommand.x,6),finite(cameraCommand.y,5),finite(cameraCommand.z,8)],
          target:[finite(cameraCommand.targetX,0),finite(cameraCommand.targetY,0),finite(cameraCommand.targetZ,0)] });
      } else camera.setPose({position:[6,5,8],target:[0,0,0]});
      const viewport = dimensions();
      const view = camera.setViewport(viewport);
      const viewProjectionMatrix = multiply4(view.projectionMatrix, view.viewMatrix);
      const shadowViewProjection = computePStudioPGEIShadowViewProjection(scene) || viewProjectionMatrix;
      const nowSeconds = finite(frame.timeSeconds, 0);
      let animationFrame = null;
      if (animation) {
        const animationKey = animation.clipId + '|' + animation.loop + '|' + animation.speed;
        if (animationKey !== activeAnimationKey) {
          activeAnimationKey = animationKey;
          animationEpochSeconds = nowSeconds;
        }
        animationFrame = Object.freeze({
          clipId: animation.clipId,
          timeSeconds: Math.max(0, nowSeconds - animationEpochSeconds) * animation.speed,
          loop: animation.loop
        });
      } else {
        activeAnimationKey = '';
        animationEpochSeconds = nowSeconds;
      }
      let reflectionViewProjection = null;
      let reflectionCameraPosition = null;
      let reflectionView = null;
      if (water && view.camera) {
        const reflectPoint = point => [finite(point[0],0), water.planeY * 2 - finite(point[1],0), finite(point[2],0)];
        const sourcePosition = view.camera.position || view.cameraPosition || [6,5,8];
        const sourceTarget = view.camera.target || [0,0,0];
        const sourceUp = view.camera.up || [0,1,0];
        const reflectionCamera = createPStudioGraphicsCamera({
          id: 'pstudio-water-reflection-camera', position: reflectPoint(sourcePosition),
          target: reflectPoint(sourceTarget), up: [finite(sourceUp[0],0), -finite(sourceUp[1],1), finite(sourceUp[2],0)],
          viewport, near: Math.max(0.001, finite(view.near,0.1)), far: Math.max(10, finite(view.far,2400)), fov: 55
        });
        reflectionView = reflectionCamera.getView(viewport);
        reflectionViewProjection = multiply4(reflectionView.projectionMatrix, reflectionView.viewMatrix);
        reflectionCameraPosition = reflectionView.cameraPosition;
      }
      const graphFrame = {
        scene, waterScene, water,
        reflectionViewProjection, reflectionCameraPosition, reflectionView,
        animation: animationFrame,
        view: { ...view, viewProjectionMatrix },
        shadowViewProjection,
        timeSeconds: finite(frame.timeSeconds,0),
        deltaSeconds: Math.max(0,finite(frame.deltaSeconds,1/60)),
        cameraHeight: finite(view.cameraPosition?.[1], 0),
        features: getGraphFeatures(),
        atmosphere,
        frameSequence: frameSequence + 1,
        readbackRequest: frame.readbackRequest || null
      };
      lastFrameTimeSeconds = graphFrame.timeSeconds;
      lastRenderSignature = signature;
      if (!graphUnavailable && scheduleGraphFrame(graphFrame, signature, pvcsFrameState)) {
        frameSequence += 1;
        finishPVCSFrame(pvcsFrameState, frameStartedAt);
        return true;
      }
      const submitStartedAt = pvcsNow();
      const gpuSourceFrameSequence = rememberPVCSGpuFrame(pvcsFrameState);
      const nextFrameSequence = ++frameSequence;
      const result = runtime.render({scene,view,frameId:nextFrameSequence,
        timeSeconds:graphFrame.timeSeconds,deltaSeconds:graphFrame.deltaSeconds,
        animation: animationFrame, readbackRequest: frame.readbackRequest || null,
        environment:{preset:environment.preset||'day',timeOfDay:environment.timeOfDay}});
      if (!result) forgetPVCSGpuFrame(gpuSourceFrameSequence);
      lastCpuRenderSubmitMs = Math.max(0, pvcsNow() - submitStartedAt);
      if (pvcsFrameState.enabled) pvcsFrameState.profiler.recordStage?.('webgpu-render-submit', lastCpuRenderSubmitMs, { context: pvcsFrameState.context });
      if (result) {
        submittedFrameSequence = Math.max(submittedFrameSequence, nextFrameSequence);
        showPGEI();
      }
      finishPVCSFrame(pvcsFrameState, frameStartedAt);
      return result;
    } catch (error) {
      finishPVCSFrame(pvcsFrameState, frameStartedAt);
      showLegacy(error, signature, lastCompatibility);
      return false;
    }
  }
  function invalidateAsset(name) {
    if (disposed) return false;
    const key = String(name || '');
    if (!key) return false;
    modelEpochs.set(key,(modelEpochs.get(key) || 0) + 1);
    const removed = modelAssets.delete(key);
    modelPromises.delete(key);
    if (active && lastCommands) {
      try { render(lastCommands,{timeSeconds:0,deltaSeconds:0}); }
      catch (error) { showLegacy(error,lastRenderSignature); }
    }
    return true;
  }
  function getModelStatus(name) {
    const key = String(name || '');
    return Object.freeze({
      name: key,
      state: modelAssets.has(key) ? 'ready' : modelPromises.has(key) ? 'loading' : 'not-loaded',
      revision: modelAssets.get(key)?.revision || null,
      error: lastError && String(lastError.message || lastError).includes(key) ? String(lastError.message || lastError) : null
    });
  }
  function retryModelAsset(name) {
    return invalidateAsset(name);
  }
  function resize() {
    if (disposed || !runtime) return false;
    const viewport = dimensions();
    runtime.resize(viewport.width,viewport.height,viewport.pixelRatio);
    camera.setViewport(viewport);
    const width = Math.max(1, Math.round(viewport.width * viewport.pixelRatio));
    const height = Math.max(1, Math.round(viewport.height * viewport.pixelRatio));
    void requestGraphResize(width, height);
    return true;
  }
  async function waitForResize() {
    return await graphResizePromise === true;
  }
  function dispose() {
    if (disposed) return false;
    disposed = true;
    pendingGraphFrame = null;
    try { graphMaterialization?.release?.(); } catch (_) {}
    graphMaterialization = null;
    try { graphSuite?.dispose?.(); } catch (_) {}
    graphSuite = null;
    try { graphExecutor?.dispose?.(); } catch (_) {}
    graphExecutor = null;
    resizeObserver?.disconnect?.();
    graphResizeGeneration += 1;
    runtime?.dispose?.();
    canvas.remove?.();
    active = false;
    return true;
  }
  globalThis.addEventListener?.('resize',resize);
  let resizeObserver = null;
  const ResizeObserverCtor = globalThis.ResizeObserver;
  if (typeof ResizeObserverCtor === 'function') {
    resizeObserver = new ResizeObserverCtor(() => {
      if (active && !disposed) resize();
    });
    const resizeTarget = canvas.parentElement || legacyCanvas.parentElement;
    if (resizeTarget) resizeObserver.observe(resizeTarget);
  }
  return Object.freeze({kind:'pstudio-pgei-ps-command-renderer',canvas,initialize,render,resize,waitForResize,
    inspect: commands => inspectPStudioPGEICompatibility(commands, {
      models: modelAssets,
      allowStudioEnvironment: options.allowStudioEnvironment === true,
      isProtectedEnvironmentActive: options.isProtectedEnvironmentActive,
      graphFeatures: getGraphFeatures(),
      renderGraphAvailable: options.enableRenderGraph !== false && !graphUnavailable
    }),
    invalidateAsset,retryModelAsset,getModelStatus,
    getMetrics:()=>Object.freeze({ ...(runtime?.getMetrics?.() || {}), ...getPerformanceStats() }),
    getPerformanceStats, waitForFrame, capturePVCSFrame, applyPVCSFrameBudgetOverride, rollbackPVCSFrameBudgetOverride,
    isActive:()=>active, getState:getRendererState,dispose});
}
