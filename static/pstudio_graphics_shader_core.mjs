import {PStudioGraphicsError} from './pstudio_graphics_contract.mjs';
function stable(value){if(value===null||typeof value!=='object')return JSON.stringify(value);if(Array.isArray(value))return '['+value.map(stable).join(',')+']';return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}';}
export function createPStudioGraphicsShaderCore(options={}){
  const shaders=new Map(),compiled=new Map(),pending=new Map(),versions=new Map(),compileRequests=new Map();let disposed=false,recoveryInProgress=false;
  function assertLive(){if(disposed)throw new PStudioGraphicsError('Graphics Shader Core is disposed.',{code:'PSTUDIO_GRAPHICS_SHADER_CORE_DISPOSED'});}
  function assertMutable(){assertLive();if(recoveryInProgress)throw new PStudioGraphicsError('Shader mutations are paused during staged GPU recovery.',{code:'PSTUDIO_GRAPHICS_SHADER_RECOVERY_BUSY'});}
  function register(input){
    assertMutable();const id=String(input?.id||'').trim(),stage=String(input?.stage||'').toLowerCase(),language=String(input?.language||'wgsl').toLowerCase();
    if(!id)throw new TypeError('Shader id is required.');
    if(!['vertex','fragment','compute','combined'].includes(stage))throw new TypeError('Unsupported shader stage: '+stage);
    if(!['wgsl','glsl','tsl','source'].includes(language))throw new TypeError('Unsupported shader language: '+language);
    if(typeof input.source!=='string'||!input.source.trim())throw new TypeError('Shader source must be a non-empty string.');
    if(shaders.has(id))throw new PStudioGraphicsError('Shader already registered: '+id,{code:'PSTUDIO_GRAPHICS_SHADER_DUPLICATE'});
    const descriptor=Object.freeze({id,stage,language,entryPoint:String(input.entryPoint||(stage==='compute'?'main':'main')),source:input.source,defines:Object.freeze({...input.defines}),metadata:Object.freeze({...input.metadata})});
    shaders.set(id,descriptor);versions.set(id,(versions.get(id)||0)+1);return descriptor;
  }
  function get(id){assertLive();return shaders.get(String(id))||null;}
  function isCompiled(id){assertLive();return [...compiled.values()].some(record=>record.shaderId===String(id));}
  async function compile(id,variant={},context={}){
    assertMutable();const descriptor=get(id);if(!descriptor)throw new Error('Unknown graphics shader: '+id);
    if(typeof options.compile!=='function')throw new PStudioGraphicsError('No backend shader compiler was supplied.',{code:'PSTUDIO_GRAPHICS_SHADER_COMPILER_UNAVAILABLE'});
    const key=descriptor.id+'|'+stable(variant)+'|'+String(context.backend||'unknown')+'|'+String(context.deviceKey||'default');
    compileRequests.set(key,{id,variant:{...variant},context:{...context}});
    if(compiled.has(key))return compiled.get(key).handle;if(pending.has(key))return pending.get(key);
    const version=versions.get(id)||0;
    const promise=(async()=>{
      const handle=await options.compile(Object.freeze({descriptor,variant:Object.freeze({...variant}),context:Object.freeze({...context})}));
      if(!handle)throw new PStudioGraphicsError('Shader compiler returned no handle for '+id,{code:'PSTUDIO_GRAPHICS_SHADER_COMPILE_EMPTY'});
      if(disposed){try{handle.dispose?.();}catch(_){}throw new PStudioGraphicsError('Shader compile completed after core disposal.',{code:'PSTUDIO_GRAPHICS_SHADER_CORE_DISPOSED'});}
      if(shaders.get(id)!==descriptor||(versions.get(id)||0)!==version){try{handle.dispose?.();}catch(_){}throw new PStudioGraphicsError('Shader compile completed after its source or variant was invalidated.',{code:'PSTUDIO_GRAPHICS_SHADER_INVALIDATED'});}
      const existing=compiled.get(key);if(existing){try{handle.dispose?.();}catch(_){}return existing.handle;}
      compiled.set(key,{handle,shaderId:id});return handle;
    })().finally(()=>{if(pending.get(key)===promise)pending.delete(key);});
    pending.set(key,promise);return promise;
  }
  function invalidate(id,variant=null,context={}){
    assertMutable();const shaderId=String(id),prefix=shaderId+'|';let removed=0;versions.set(shaderId,(versions.get(shaderId)||0)+1);
    for(const [key,record] of [...compiled]){if(!key.startsWith(prefix))continue;if(variant!==null&&!key.startsWith(prefix+stable(variant)+'|'))continue;if(context.backend&&!key.includes('|'+String(context.backend)+'|'))continue;compiled.delete(key);try{record.handle.dispose?.();}catch(_){}removed++;}return removed;
  }
  function invalidateAll(){assertMutable();let removed=0;for(const id of shaders.keys())removed+=invalidate(id);return removed;}
  async function recompileAll(context={}){
    assertMutable();
    const requests=compileRequests.size?[...compileRequests.values()]:[...shaders.values()].map(descriptor=>({id:descriptor.id,variant:{},context:{}}));
    const results=[];
    for(const request of requests){
      const nextContext={...request.context,...context};
      results.push(await compile(request.id,request.variant,nextContext));
    }
    return Object.freeze({requested:requests.length,compiled:results.length});
  }
  async function prepareRecompileAll(context={}, compiler=options.compile){
    assertLive();
    if(recoveryInProgress)throw new PStudioGraphicsError('Shader recovery is already in progress.',{code:'PSTUDIO_GRAPHICS_SHADER_RECOVERY_BUSY'});
    if(pending.size)throw new PStudioGraphicsError('Cannot stage shader recovery while normal shader compilations are in flight.',{code:'PSTUDIO_GRAPHICS_SHADER_COMPILE_IN_FLIGHT'});
    const requests=compileRequests.size
      ? [...compileRequests.values()]
      : [...shaders.values()].map(descriptor=>({id:descriptor.id,variant:{},context:{}}));
    if(requests.length&&typeof compiler!=='function')throw new PStudioGraphicsError('No replacement backend shader compiler was supplied.',{code:'PSTUDIO_GRAPHICS_SHADER_COMPILER_UNAVAILABLE'});
    recoveryInProgress=true;
    const staged=new Map();
    try{
      for(const request of requests){
        const id=String(request.id);
        const descriptor=shaders.get(id);
        if(!descriptor)throw new PStudioGraphicsError('A shader was removed during GPU recovery: '+id,{code:'PSTUDIO_GRAPHICS_SHADER_INVALIDATED'});
        const version=versions.get(id)||0;
        const variant={...(request.variant||{})};
        const nextContext={...(request.context||{}),...context};
        const key=descriptor.id+'|'+stable(variant)+'|'+String(nextContext.backend||'unknown')+'|'+String(nextContext.deviceKey||'default');
        if(staged.has(key))continue;
        const handle=await compiler(Object.freeze({
          descriptor,
          variant:Object.freeze(variant),
          context:Object.freeze(nextContext)
        }));
        if(!handle)throw new PStudioGraphicsError('Replacement backend returned no shader handle for '+id,{code:'PSTUDIO_GRAPHICS_SHADER_COMPILE_EMPTY'});
        if(disposed||shaders.get(id)!==descriptor||(versions.get(id)||0)!==version){
          try{handle.dispose?.();}catch(_){}
          throw new PStudioGraphicsError('Shader sources changed during staged GPU recovery.',{code:'PSTUDIO_GRAPHICS_SHADER_INVALIDATED'});
        }
        staged.set(key,{handle,shaderId:id,descriptor,version,variant,context:nextContext});
      }
    }catch(error){
      for(const record of [...staged.values()].reverse())try{record.handle.dispose?.();}catch(_){}
      recoveryInProgress=false;
      throw error;
    }
    let settled=false;
    let activated=false;
    let previousCompiled=null;
    let previousCompileRequests=null;
    function validate(){
      if(settled||disposed||!recoveryInProgress)return false;
      for(const record of staged.values()){
        if(shaders.get(record.shaderId)!==record.descriptor||(versions.get(record.shaderId)||0)!==record.version)return false;
      }
      return true;
    }
    function activate(){
      if(settled||activated||!validate())return false;
      previousCompiled=[...compiled.entries()];
      previousCompileRequests=[...compileRequests.entries()];
      const nextCompiled=new Map();
      const nextRequests=new Map();
      for(const [key,record] of staged){
        nextCompiled.set(key,{handle:record.handle,shaderId:record.shaderId});
        nextRequests.set(key,{
          id:record.shaderId,
          variant:{...record.variant},
          context:{...record.context}
        });
      }
      compiled.clear();
      for(const [key,record] of nextCompiled)compiled.set(key,record);
      compileRequests.clear();
      for(const [key,record] of nextRequests)compileRequests.set(key,record);
      activated=true;
      return true;
    }
    function finalize(){
      if(settled||!activated)return false;
      for(const [key,record] of previousCompiled||[]){
        if(compiled.get(key)?.handle!==record.handle){
          try{record.handle.dispose?.();}catch(_){}
        }
      }
      previousCompiled=null;
      previousCompileRequests=null;
      settled=true;
      recoveryInProgress=false;
      return true;
    }
    function rollback(){
      if(settled)return false;
      try{
        if(activated){
          compiled.clear();
          for(const [key,record] of previousCompiled||[])compiled.set(key,record);
          compileRequests.clear();
          for(const [key,record] of previousCompileRequests||[])compileRequests.set(key,record);
        }
        for(const record of [...staged.values()].reverse()){
          try{record.handle.dispose?.();}catch(_){}
        }
        return true;
      }finally{
        previousCompiled=null;
        previousCompileRequests=null;
        settled=true;
        recoveryInProgress=false;
      }
    }
    function commit(){
      if(!validate()){
        const error=new PStudioGraphicsError('Shader sources changed before GPU recovery commit.',{code:'PSTUDIO_GRAPHICS_SHADER_INVALIDATED'});
        rollback();
        throw error;
      }
      if(!activate()){
        const error=new PStudioGraphicsError('Staged shader variants could not be activated.',{code:'PSTUDIO_GRAPHICS_SHADER_ACTIVATION_FAILED'});
        rollback();
        throw error;
      }
      return finalize();
    }
    return Object.freeze({
      requested:requests.length,
      compiled:staged.size,
      validate,
      activate,
      finalize,
      commit,
      rollback
    });
  }
  function unregister(id){assertMutable();const key=String(id);if(!shaders.has(key))return false;invalidate(key);for(const requestKey of [...compileRequests.keys()])if(requestKey.startsWith(key+'|'))compileRequests.delete(requestKey);shaders.delete(key);versions.set(key,(versions.get(key)||0)+1);return true;}
  function stats(){return Object.freeze({shaderCount:shaders.size,compiledVariantCount:compiled.size,pendingCompileCount:pending.size,recoveryInProgress,shaders:Object.freeze([...shaders.values()].map(s=>Object.freeze({id:s.id,stage:s.stage,language:s.language}))) });}
  function dispose(){if(disposed)return false;if(recoveryInProgress)throw new PStudioGraphicsError('Cannot dispose Shader Core during staged recovery.',{code:'PSTUDIO_GRAPHICS_SHADER_RECOVERY_BUSY'});for(const record of compiled.values())try{record.handle.dispose?.();}catch(_){}compiled.clear();compileRequests.clear();shaders.clear();disposed=true;return true;}
  return Object.freeze({kind:'pstudio-graphics-shader-core',register,get,isCompiled,compile,invalidate,invalidateAll,recompileAll,prepareRecompileAll,unregister,stats,dispose});
}
