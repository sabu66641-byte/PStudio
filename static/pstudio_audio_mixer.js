/* PStudio Audio Mixer — software bus gains for native HTMLAudio and Web Audio routed sources. */
(() => {
  'use strict';

  const BUS_NAMES = Object.freeze(['music', 'sfx', 'ui', 'ambience', 'voice']);
  const busVolumes = new Map(BUS_NAMES.map(name => [name, 1]));
  const ownerBuses = new Map();
  const ownerSounds = new Map();
  let masterVolume = 1;

  function clampGain(value, fallback = 1) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
  }

  function normalizeBus(value, fallback = 'sfx') {
    const bus = String(value ?? '').trim().toLowerCase();
    return BUS_NAMES.includes(bus) ? bus : fallback;
  }

  function effectiveVolume(record) {
    return clampGain(record.baseVolume * masterVolume * (busVolumes.get(record.bus) ?? 1), 0);
  }

  function applyRecord(record) {
    try { record.audio.volume = effectiveVolume(record); } catch (_) {}
  }

  function ownerMap(ownerId, create = false) {
    const key = String(ownerId);
    if (!ownerSounds.has(key) && create) ownerSounds.set(key, new Map());
    return ownerSounds.get(key) || null;
  }

  function track(ownerId, audio, baseVolume = 1, requestedBus = 'sfx') {
    if (!audio || typeof audio !== 'object') return false;
    const key = String(ownerId);
    const defaultBus = normalizeBus(requestedBus);
    const bus = ownerBuses.get(key) || defaultBus;
    const record = { audio, baseVolume: clampGain(baseVolume, 1), defaultBus, bus };
    ownerMap(key, true).set(audio, record);
    applyRecord(record);
    return true;
  }

  function setSoundVolume(ownerId, audio, baseVolume) {
    const record = ownerMap(ownerId)?.get(audio);
    if (!record) return false;
    record.baseVolume = clampGain(baseVolume, 1);
    applyRecord(record);
    return true;
  }

  function forget(ownerId, audio) {
    const key = String(ownerId);
    const sounds = ownerMap(key);
    if (!sounds || !sounds.delete(audio)) return false;
    if (!sounds.size) ownerSounds.delete(key);
    return true;
  }

  function refresh(predicate = () => true) {
    let updated = 0;
    for (const sounds of ownerSounds.values()) {
      for (const record of sounds.values()) {
        if (!predicate(record)) continue;
        applyRecord(record);
        updated++;
      }
    }
    return updated;
  }

  function setMasterVolume(value) {
    masterVolume = clampGain(value, masterVolume);
    refresh();
    return masterVolume;
  }

  function setBusVolume(name, value) {
    const bus = normalizeBus(name, '');
    if (!bus) return false;
    busVolumes.set(bus, clampGain(value, busVolumes.get(bus) ?? 1));
    refresh(record => record.bus === bus);
    return true;
  }

  function setOwnerBus(ownerId, name) {
    const key = String(ownerId);
    const bus = normalizeBus(name, '');
    if (!bus) return false;
    if (ownerBuses.get(key) === bus) return true;
    ownerBuses.set(key, bus);
    for (const record of ownerMap(key)?.values() || []) {
      record.bus = bus;
      applyRecord(record);
    }
    return true;
  }

  function clearOwnerBus(ownerId) {
    const key = String(ownerId);
    if (!ownerBuses.delete(key)) return false;
    const sounds = ownerMap(key);
    if (sounds) {
      for (const record of sounds.values()) {
        record.bus = record.defaultBus;
        applyRecord(record);
      }
    }
    return true;
  }

  function clearOwner(ownerId) {
    const key = String(ownerId);
    const sounds = ownerSounds.get(key);
    const count = sounds?.size || 0;
    ownerSounds.delete(key);
    ownerBuses.delete(key);
    return count;
  }

  function clearPlayback() {
    ownerSounds.clear();
    ownerBuses.clear();
    return true;
  }

  function clear() {
    clearPlayback();
    masterVolume = 1;
    for (const bus of BUS_NAMES) busVolumes.set(bus, 1);
    return true;
  }

  function getState() {
    const busState = {};
    for (const [name, volume] of busVolumes) busState[name] = volume;
    let soundCount = 0;
    const counts = Object.fromEntries(BUS_NAMES.map(name => [name, 0]));
    for (const sounds of ownerSounds.values()) {
      for (const record of sounds.values()) {
        soundCount++;
        counts[record.bus] = (counts[record.bus] || 0) + 1;
      }
    }
    return Object.freeze({
      masterVolume,
      busVolumes: Object.freeze(busState),
      ownerCount: ownerSounds.size,
      ownerBusCount: ownerBuses.size,
      soundCount,
      busSoundCounts: Object.freeze(counts)
    });
  }

  window.PStudioAudioMixer = Object.freeze({
    version: '1.0.0',
    busNames: BUS_NAMES,
    track,
    setSoundVolume,
    forget,
    setMasterVolume,
    setBusVolume,
    setOwnerBus,
    clearOwnerBus,
    clearOwner,
    clearPlayback,
    clear,
    getState
  });
})();
