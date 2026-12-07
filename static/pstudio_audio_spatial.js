/* PStudio Spatial Audio — optional Web Audio spatialization with HTMLAudio fallback. */
(() => {
  const positions = new Map();
  const ownerGraphs = new Map();
  const pendingOwnerAudio = new Map();
  const graphByAudio = new WeakMap();
  const ownerByAudio = new WeakMap();
  let context = null;
  let masterGain = null;
  let resumePromise = null;
  let listenerState = { position: [0, 0, 0], forward: [0, 0, -1], up: [0, 1, 0] };

  function vector3(value, fallback = [0, 0, 0]) {
    const source = Array.isArray(value) || ArrayBuffer.isView(value)
      ? value : value && typeof value === 'object'
        ? [value.x ?? value[0], value.y ?? value[1], value.z ?? value[2]] : fallback;
    if (source.length !== 3) return fallback.slice();
    return Array.from(source, (component, index) => {
      const number = Number(component);
      return Number.isFinite(number) ? number : fallback[index];
    });
  }

  function setParam(param, value) {
    if (!param) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    if (typeof param.setTargetAtTime === 'function' && context) {
      try { param.setTargetAtTime(number, context.currentTime || 0, 0.025); return; } catch (_) {}
    }
    try { param.value = number; } catch (_) {}
  }

  function setNodePosition(node, position) {
    if (node.positionX && node.positionY && node.positionZ) {
      setParam(node.positionX, position[0]);
      setParam(node.positionY, position[1]);
      setParam(node.positionZ, position[2]);
    } else if (typeof node.setPosition === 'function') {
      node.setPosition(position[0], position[1], position[2]);
    }
  }

  function setListenerOrientation(forward, up = [0, 1, 0]) {
    if (!context?.listener) return;
    const f = vector3(forward, [0, 0, -1]);
    const u = vector3(up, [0, 1, 0]);
    const listener = context.listener;
    if (listener.forwardX && listener.forwardY && listener.forwardZ) {
      setParam(listener.forwardX, f[0]);
      setParam(listener.forwardY, f[1]);
      setParam(listener.forwardZ, f[2]);
      setParam(listener.upX, u[0]);
      setParam(listener.upY, u[1]);
      setParam(listener.upZ, u[2]);
    } else if (typeof listener.setOrientation === 'function') {
      listener.setOrientation(f[0], f[1], f[2], u[0], u[1], u[2]);
    }
  }

  function ensureContext() {
    const Constructor = window.AudioContext || window.webkitAudioContext;
    if (typeof Constructor !== 'function') return Promise.resolve(null);
    if (!context) {
      try {
        try { context = new Constructor({ latencyHint: 'interactive' }); }
        catch (_) { context = new Constructor(); }
        masterGain = context.createGain();
        masterGain.gain.value = 1;
        masterGain.connect(context.destination);
        setNodePosition(context.listener, listenerState.position);
        setListenerOrientation(listenerState.forward, listenerState.up);
      } catch (error) {
        try { context?.close?.(); } catch (_) {}
        context = null;
        masterGain = null;
        return Promise.resolve(null);
      }
    }
    if (context.state === 'running') return Promise.resolve(context);
    if (context.state === 'closed') return Promise.resolve(null);
    if (!resumePromise) {
      try {
        resumePromise = Promise.resolve(context.resume()).then(() =>
          context?.state === 'running' ? context : null
        ).catch(() => null).finally(() => { resumePromise = null; });
      } catch (_) {
        resumePromise = Promise.resolve(null).finally(() => { resumePromise = null; });
      }
    }
    return resumePromise;
  }

  function normalizedSettings(settings = {}) {
    const minDistance = Math.max(0.1, Math.min(10000, Number(settings.minDistance) || 1));
    const maxDistance = Math.max(minDistance + 0.1, Math.min(100000, Number(settings.maxDistance) || 100));
    return {
      minDistance,
      maxDistance,
      rolloff: Math.max(0, Math.min(10, Number(settings.rolloff) || 0)),
      panningModel: settings.panningModel === 'equalpower' ? 'equalpower' : 'HRTF',
      distanceModel: ['linear', 'inverse', 'exponential'].includes(settings.distanceModel)
        ? settings.distanceModel : 'inverse'
    };
  }

  function applyGraphPosition(graph) {
    const state = positions.get(graph.ownerId);
    if (!state) return false;
    if (graph.spatial !== true) {
      try { graph.source.disconnect(); } catch (_) {}
      graph.source.connect(graph.panner);
      graph.panner.connect(masterGain);
      graph.spatial = true;
    }
    setNodePosition(graph.panner, state.position);
    const settings = normalizedSettings(state.settings);
    graph.panner.refDistance = settings.minDistance;
    graph.panner.maxDistance = settings.maxDistance;
    graph.panner.rolloffFactor = settings.rolloff;
    graph.panner.panningModel = settings.panningModel;
    graph.panner.distanceModel = settings.distanceModel;
    return true;
  }

  function removePendingAudio(audio) {
    const ownerId = ownerByAudio.get(audio);
    if (ownerId == null) return;
    const pending = pendingOwnerAudio.get(ownerId);
    pending?.delete(audio);
    if (pending && !pending.size) pendingOwnerAudio.delete(ownerId);
  }

  function detachGraph(audio) {
    removePendingAudio(audio);
    const graph = graphByAudio.get(audio);
    if (!graph) return false;
    try { graph.source.disconnect(); } catch (_) {}
    try { graph.panner.disconnect(); } catch (_) {}
    graphByAudio.delete(audio);
    const owned = ownerGraphs.get(graph.ownerId);
    owned?.delete(audio);
    if (owned && !owned.size) ownerGraphs.delete(graph.ownerId);
    return true;
  }

  function connect(ownerId, audio, settings = {}) {
    if (!audio || typeof audio !== 'object' || settings.spatial === false) return Promise.resolve(false);
    const key = String(ownerId);
    ownerByAudio.set(audio, key);
    if (settings.position != null) setEmitterPosition(key, settings.position, settings);
    const existing = graphByAudio.get(audio);
    if (existing) {
      applyGraphPosition(existing);
      return Promise.resolve(true);
    }
    if (!positions.has(key)) {
      if (!(window.AudioContext || window.webkitAudioContext)) return Promise.resolve(false);
      if (!pendingOwnerAudio.has(key)) pendingOwnerAudio.set(key, new Set());
      pendingOwnerAudio.get(key).add(audio);
      // Start/resume the context while the play request still originates from
      // the user's interaction. The graph itself is attached when the owner
      // transform becomes available later in the frame.
      return ensureContext().then(activeContext => {
        if (!activeContext) removePendingAudio(audio);
        return false;
      });
    }
    return ensureContext().then(activeContext => {
      if (!activeContext || !masterGain) return false;
      if (graphByAudio.has(audio)) return true;
      let panner = null, source = null;
      try {
        panner = activeContext.createPanner();
        const config = normalizedSettings(settings);
        panner.panningModel = config.panningModel;
        panner.distanceModel = config.distanceModel;
        panner.refDistance = config.minDistance;
        panner.maxDistance = config.maxDistance;
        panner.rolloffFactor = config.rolloff;
        source = activeContext.createMediaElementSource(audio);
        source.connect(panner);
        panner.connect(masterGain);
        const graph = { ownerId: key, source, panner, spatial: true };
        graphByAudio.set(audio, graph);
        if (!ownerGraphs.has(key)) ownerGraphs.set(key, new Set());
        ownerGraphs.get(key).add(audio);
        removePendingAudio(audio);
        applyGraphPosition(graph);
        return true;
      } catch (error) {
        try { source?.disconnect?.(); } catch (_) {}
        try { panner?.disconnect?.(); } catch (_) {}
        // The HTMLAudioElement remains the playback fallback when Web Audio
        // cannot create a valid graph for this browser or media source.
        return false;
      }
    });
  }

  function setListenerPosition(position, forward = [0, 0, -1], up = [0, 1, 0]) {
    const rawForward = vector3(forward, [0, 0, -1]);
    const rawUp = vector3(up, [0, 1, 0]);
    const forwardLength = Math.hypot(...rawForward);
    const upLength = Math.hypot(...rawUp);
    listenerState = {
      position: vector3(position),
      forward: forwardLength > 1e-8 ? rawForward.map(value => value / forwardLength) : [0, 0, -1],
      up: upLength > 1e-8 ? rawUp.map(value => value / upLength) : [0, 1, 0]
    };
    if (context?.listener) setNodePosition(context.listener, listenerState.position);
    setListenerOrientation(listenerState.forward, listenerState.up);
    return true;
  }

  function setEmitterPosition(ownerId, position, settings = {}) {
    const key = String(ownerId);
    const state = {
      position: vector3(position),
      settings: normalizedSettings(settings)
    };
    positions.set(key, state);
    for (const audio of ownerGraphs.get(key) || []) {
      const graph = graphByAudio.get(audio);
      if (graph) applyGraphPosition(graph);
    }
    if (context?.state === 'running') {
      for (const audio of pendingOwnerAudio.get(key) || []) {
        void connect(key, audio, state.settings);
      }
    }
    return true;
  }

  function clearEmitterPosition(ownerId) {
    const key = String(ownerId);
    positions.delete(key);
    for (const audio of [...(pendingOwnerAudio.get(key) || [])]) removePendingAudio(audio);
    for (const audio of ownerGraphs.get(key) || []) {
      const graph = graphByAudio.get(audio);
      if (!graph || graph.spatial !== true) continue;
      // Keep media playback alive when an emitter is switched back to 2D.
      // MediaElementAudioSourceNode cannot be returned to native element output
      // after creation, so bypass the panner rather than disconnecting the source.
      try { graph.source.disconnect(); } catch (_) {}
      graph.source.connect(masterGain);
      try { graph.panner.disconnect(); } catch (_) {}
      graph.spatial = false;
    }
    return true;
  }

  function clear() {
    for (const audioSet of [...ownerGraphs.values()]) {
      for (const audio of [...audioSet]) detachGraph(audio);
    }
    positions.clear();
    pendingOwnerAudio.clear();
    return true;
  }

  function getStats() {
    let sources = 0, graphs = 0, spatialOwners = 0;
    for (const audioSet of ownerGraphs.values()) {
      let hasSpatialSource = false;
      for (const audio of audioSet) {
        graphs += 1;
        if (graphByAudio.get(audio)?.spatial === true) {
          sources += 1;
          hasSpatialSource = true;
        }
      }
      if (hasSpatialSource) spatialOwners += 1;
    }
    return Object.freeze({
      available: !!(window.AudioContext || window.webkitAudioContext),
      contextState: context?.state || 'uninitialized',
      spatialOwners,
      spatialSources: sources,
      audioGraphSources: graphs,
      emitters: positions.size
    });
  }

  window.PStudioSpatialAudio = Object.freeze({
    connect,
    disconnect: detachGraph,
    setListenerPosition,
    setEmitterPosition,
    clearEmitterPosition,
    clear,
    getStats
  });
})();
