import { createPStudioGraphicsView } from './pstudio_graphics_contract.mjs';

function number(value, fallback, label) {
  const result = value == null ? fallback : Number(value);
  if (!Number.isFinite(result)) throw new TypeError(label + ' must be finite.');
  return result;
}
function vector3(value, fallback, label) {
  const source = Array.isArray(value) || ArrayBuffer.isView(value)
    ? Array.from(value)
    : value && typeof value === 'object' ? [value.x, value.y, value.z] : fallback;
  if (source.length !== 3 || !source.every(item => Number.isFinite(Number(item)))) {
    throw new TypeError(label + ' must contain exactly three finite numbers.');
  }
  return source.map(Number);
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(value, label) {
  const length = Math.hypot(...value);
  if (!Number.isFinite(length) || length < 1e-8) throw new RangeError(label + ' must not be a zero vector.');
  return value.map(component => component / length);
}
function validateViewport(input) {
  const width = Number(input?.width), height = Number(input?.height);
  const pixelRatio = input?.pixelRatio == null ? 1 : Number(input.pixelRatio);
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new TypeError('Camera viewport requires positive integer width and height.');
  }
  if (!Number.isFinite(pixelRatio) || pixelRatio <= 0) throw new TypeError('Camera pixelRatio must be positive and finite.');
  return Object.freeze({ width, height, pixelRatio });
}
function lookAtViewMatrix(position, target, up) {
  const zAxis = normalize(position.map((value, index) => value - target[index]), 'Camera position minus target');
  const xAxis = normalize(cross(up, zAxis), 'Camera right axis (up × direction)');
  const yAxis = cross(zAxis, xAxis);
  return Object.freeze([
    xAxis[0], yAxis[0], zAxis[0], 0,
    xAxis[1], yAxis[1], zAxis[1], 0,
    xAxis[2], yAxis[2], zAxis[2], 0,
    -dot(xAxis, position), -dot(yAxis, position), -dot(zAxis, position), 1
  ]);
}
function perspectiveWebGPU(fovDegrees, aspect, near, far) {
  const f = 1 / Math.tan(fovDegrees * Math.PI / 360);
  const range = near - far;
  return Object.freeze([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far / range, -1,
    0, 0, (far * near) / range, 0
  ]);
}
function orthographicWebGPU(height, aspect, near, far) {
  const width = height * aspect;
  const left = -width / 2, right = width / 2, bottom = -height / 2, top = height / 2;
  return Object.freeze([
    2 / (right - left), 0, 0, 0,
    0, 2 / (top - bottom), 0, 0,
    0, 0, 1 / (near - far), 0,
    -(right + left) / (right - left), -(top + bottom) / (top - bottom), near / (near - far), 1
  ]);
}

/**
 * Independent PGEI camera with right-handed view space and WebGPU's [0, 1]
 * normalized device depth range. No Three.js or browser globals are required.
 */
export function createPStudioGraphicsCamera(options = {}) {
  const id = String(options.id || 'main').trim() || 'main';
  let type = options.type === 'orthographic' ? 'orthographic' : 'perspective';
  let position = vector3(options.position, [0, 0, 3], 'Camera position');
  let target = vector3(options.target, [0, 0, 0], 'Camera target');
  let up = normalize(vector3(options.up, [0, 1, 0], 'Camera up'), 'Camera up');
  let viewport = validateViewport(options.viewport || { width: 1, height: 1, pixelRatio: 1 });
  let near = number(options.near, 0.1, 'Camera near');
  let far = number(options.far, 1000, 'Camera far');
  let fov = number(options.fov, 60, 'Camera field of view');
  let orthographicHeight = number(options.orthographicHeight, 10, 'Camera orthographic height');
  if (near <= 0 || far <= near) throw new RangeError('Camera clipping planes require 0 < near < far.');
  if (fov <= 1 || fov >= 179) throw new RangeError('Perspective field of view must be between 1 and 179 degrees.');
  if (orthographicHeight <= 0) throw new RangeError('Orthographic height must be positive.');
  if (Math.hypot(...position.map((value, index) => value - target[index])) < 1e-8) {
    throw new RangeError('Camera position and target must be different.');
  }
  lookAtViewMatrix(position, target, up);

  function getView(viewportOverride = viewport) {
    const nextViewport = validateViewport(viewportOverride);
    const aspect = nextViewport.width / nextViewport.height;
    const viewMatrix = lookAtViewMatrix(position, target, up);
    const projectionMatrix = type === 'perspective'
      ? perspectiveWebGPU(fov, aspect, near, far)
      : orthographicWebGPU(orthographicHeight, aspect, near, far);
    const view = createPStudioGraphicsView({
      id,
      viewport: nextViewport,
      viewMatrix,
      projectionMatrix,
      near,
      far,
      camera: { position: Object.freeze([...position]), target: Object.freeze([...target]), up: Object.freeze([...up]), type }
    });
    return Object.freeze({ ...view, cameraPosition: Object.freeze([...position]) });
  }

  function setPose(patch = {}) {
    const nextPosition = patch.position != null ? vector3(patch.position, position, 'Camera position') : position;
    const nextTarget = patch.target != null ? vector3(patch.target, target, 'Camera target') : target;
    const nextUp = patch.up != null ? normalize(vector3(patch.up, up, 'Camera up'), 'Camera up') : up;
    if (Math.hypot(...nextPosition.map((value, index) => value - nextTarget[index])) < 1e-8) {
      throw new RangeError('Camera position and target must be different.');
    }
    // Validate before committing so a rejected pose cannot corrupt camera state.
    lookAtViewMatrix(nextPosition, nextTarget, nextUp);
    position = nextPosition;
    target = nextTarget;
    up = nextUp;
    return getView();
  }

  function setPerspective(patch = {}) {
    const nextFov = number(patch.fov, fov, 'Camera field of view');
    const nextNear = number(patch.near, near, 'Camera near');
    const nextFar = number(patch.far, far, 'Camera far');
    if (nextFov <= 1 || nextFov >= 179) throw new RangeError('Perspective field of view must be between 1 and 179 degrees.');
    if (nextNear <= 0 || nextFar <= nextNear) throw new RangeError('Camera clipping planes require 0 < near < far.');
    type = 'perspective'; fov = nextFov; near = nextNear; far = nextFar;
    return getView();
  }

  function setOrthographic(patch = {}) {
    const nextHeight = number(patch.height, orthographicHeight, 'Camera orthographic height');
    const nextNear = number(patch.near, near, 'Camera near');
    const nextFar = number(patch.far, far, 'Camera far');
    if (nextHeight <= 0) throw new RangeError('Orthographic height must be positive.');
    if (nextNear <= 0 || nextFar <= nextNear) throw new RangeError('Camera clipping planes require 0 < near < far.');
    type = 'orthographic'; orthographicHeight = nextHeight; near = nextNear; far = nextFar;
    return getView();
  }

  function setViewport(nextViewport) {
    viewport = validateViewport(nextViewport);
    return getView();
  }

  function getState() {
    return Object.freeze({
      id, type,
      position: Object.freeze([...position]),
      target: Object.freeze([...target]),
      up: Object.freeze([...up]),
      viewport, near, far, fov, orthographicHeight
    });
  }

  return Object.freeze({ kind: 'pstudio-graphics-camera', getView, setPose, setPerspective, setOrthographic, setViewport, getState });
}
