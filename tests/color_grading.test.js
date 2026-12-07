const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const fxSource = fs.readFileSync(path.join(root, 'static', 'pstudio_environment_fx.js'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'static', 'pstudio_3d_engine.js'), 'utf8');
const runtime = fs.readFileSync(path.join(root, 'static', 'pstudio_engine.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.py'), 'utf8');
const html = fs.readFileSync(path.join(root, 'templates', 'index.html'), 'utf8');

function loadFX() {
  class ShaderPass {
    constructor(shader) {
      this.uniforms = shader.uniforms;
      this.shader = shader;
      this.enabled = true;
      this.material = { dispose() {} };
      this.render = (renderer, writeBuffer, readBuffer) => {
        if (renderer.failGrading) throw new Error('shader compile failed');
        this.uniforms.tDiffuse.value = readBuffer.texture;
        renderer.setRenderTarget?.(writeBuffer);
      };
    }
  }
  class PlaneGeometry { constructor(width,height){this.width=width;this.height=height;} dispose(){} }
  class Scene { constructor(){this.children=[];} add(value){this.children.push(value);} }
  class OrthographicCamera { constructor(){} }
  class ShaderMaterial { constructor(options){this.uniforms=options.uniforms;this.fragmentShader=options.fragmentShader;this.options=options;} dispose(){} }
  class Mesh { constructor(geometry,material){this.geometry=geometry;this.material=material;} }
  const window = { THREE: { ShaderMaterial, PlaneGeometry, Scene, OrthographicCamera, Mesh } };
  vm.runInNewContext(fxSource, { window, console, Math, Set, Map, Number, Object, String });
  return window.PStudioEnvironmentFX.createColorGradingPass({ ShaderPass }, window.THREE);
}

test('color grading is neutral by default and exposes bounded linear-light controls', () => {
  const pass = loadFX();
  assert.ok(pass);
  assert.equal(pass.enabled, false);
  assert.equal(pass.failed, false);
  assert.equal(pass.isIdentity(), true);
  assert.deepEqual(
    ['exposure','contrast','saturation','temperature','vignette','filmGrain'].map(key=>pass.getStats()[key]),
    [0,1,1,0,0,0]
  );
  const state = pass.setSettings({exposure:8,contrast:-1,saturation:3,temperature:-4,vignette:2,filmGrain:5});
  assert.deepEqual(
    [state.exposure,state.contrast,state.saturation,state.temperature,state.vignette,state.filmGrain],
    [3,0,2,-1,1,1]
  );
  assert.equal(pass.isIdentity(), false);
  pass.setSize(1920,1080);
  pass.setTime(12.5);
  assert.ok(Math.abs(pass.getStats().aspect - 16/9) < 1e-9);
  assert.equal(pass.getStats().time, 12.5);
  assert.match(pass.shader.fragmentShader, /exp2\(uExposure\)/);
  assert.match(pass.shader.fragmentShader, /uContrast/);
  assert.match(pass.shader.fragmentShader, /uSaturation/);
  assert.match(pass.shader.fragmentShader, /uTemperature/);
  assert.match(pass.shader.fragmentShader, /uVignette/);
  assert.match(pass.shader.fragmentShader, /uFilmGrain/);
});

test('a color-grading shader failure restores the original source frame and disables the pass', () => {
  const pass = loadFX();
  pass.setSettings({saturation:1.2,vignette:0.4});
  pass.enabled = true;
  const target = {};
  const source = {texture:{id:'source-frame'}};
  const rendered = [];
  const renderer = {
    autoClear:false,
    failGrading:true,
    setRenderTarget(value){this.target=value;},
    render(scene,camera){rendered.push({scene,camera});}
  };
  pass.render(renderer,target,source,0,false);
  assert.equal(pass.failed,true);
  assert.equal(pass.enabled,false);
  assert.match(pass.lastError,/shader compile failed/);
  assert.equal(renderer.autoClear,false);
  assert.equal(rendered.length,1,'the fallback copy path must draw the original source');
  assert.equal(pass.getStats().failed,true);
  pass.resetFailure();
  assert.equal(pass.failed,false);
  assert.equal(pass.lastError,null);
});

test('PS color-grading API is game-only, arity checked, cache versioned and connected to WebGL2', () => {
  assert.match(app, /"set_color_grading": 6/);
  assert.match(app, /game_functions = GAME_FUNCTIONS if allow_game else \{\}/);
  assert.match(runtime, /case 'set_color_grading': if\(a\.length===6\)/);
  assert.match(runtime, /setColorGrading\?\.\(\.\.\.values\)/);
  assert.match(renderer, /setColorGrading:\(exposure=0,contrast=1,saturation=1,temperature=0,vignette=0,filmGrain=0\)/);
  assert.match(renderer, /createColorGradingPass\?\.\(FX,T\)/);
  assert.ok(renderer.includes('colorGradingEnabled'));
  assert.ok(renderer.includes('colorGradingPass.setTime?.(particleClock)'));
  assert.match(html, /pstudio_environment_fx\.js\?v=20261207-color-grading-v1/);
  assert.match(html, /pstudio_3d_engine\.js\?v=20261207-color-grading-v1/);
});

test('PGEI refuses to claim color grading support while its TSL production stack lacks the pass', () => {
  assert.match(renderer, /backend==='webgpu'\)\{\s*colorGradingEnabled=false/);
  assert.match(renderer, /not yet in the PGEI TSL production post stack/);
});
