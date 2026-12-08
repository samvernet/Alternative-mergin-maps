// Magasin d'état central : projet, synchronisation SSE, file hors ligne.
import { api, ApiError, getToken } from './api.js';
import { toast } from './ui.js';

// --- État -------------------------------------------------------------------

export const state = {
  user: null,
  project: null,        // {id, name, ...}
  role: null,           // owner | editor | viewer
  layers: [],
  features: [],
  collaborators: [],
  presence: [],
  activity: [],
  activeLayerId: null,
  hidden: new Set(),    // couches masquées
  tool: 'select',
  selectedId: null,
  online: false,
  sseConnected: false,
};

// --- Émetteur d'événements --------------------------------------------------

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function emit(evt, payload) {
  for (const fn of listeners.get(evt) || []) {
    try { fn(payload); } catch (e) { console.error('[store listener]', evt, e); }
  }
  for (const fn of listeners.get('*') || []) {
    try { fn(evt, payload); } catch { /* ignore */ }
  }
}

// --- Utilitaires -------------------------------------------------------------

export function layerById(id) { return state.layers.find((l) => l.id === id) || null; }
export function featureById(id) { return state.features.find((f) => f.id === id) || null; }
export function activeLayer() { return layerById(state.activeLayerId); }
export function canEdit() { return state.role === 'owner' || state.role === 'editor'; }

export function featuresOfLayer(lid) { return state.features.filter((f) => f.layerId === lid); }

// --- Synchronisation temps réel (SSE via fetch) ------------------------------

let streamAbort = null;
let reconnectDelay = 800;
let heartbeatTimer = null;

export async function connectStream() {
  if (!state.project) return;
  if (streamAbort) streamAbort.abort();
  streamAbort = new AbortController();
  const ac = streamAbort;
  try {
    const res = await fetch(`/api/projects/${state.project.id}/stream`, {
      headers: { Authorization: 'Bearer ' + getToken() },
      signal: ac.signal,
    });
    if (!res.ok || !res.body) throw new Error('stream http ' + res.status);
    state.sseConnected = true;
    reconnectDelay = 800;
    setOnline(true);
    emit('sse', true);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        handleFrame(chunk);
      }
    }
    throw new Error('flux interrompu');
  } catch (e) {
    if (ac.signal.aborted) return;
    state.sseConnected = false;
    setOnline(false);
    emit('sse', false);
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (!state.project) return;
  setTimeout(() => { if (state.project) connectStream(); }, reconnectDelay);
  reconnectDelay = Math.min(15000, reconnectDelay * 1.7);
}

function handleFrame(chunk) {
  let ev = 'message';
  let data = '';
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event: ')) ev = line.slice(7).trim();
    else if (line.startsWith('data: ')) data += line.slice(6);
    else if (line.startsWith(':')) return; // ping
  }
  if (!data) return;
  let payload;
  try { payload = JSON.parse(data); } catch { return; }
  applyRemote(ev, payload);
}

function applyRemote(type, { payload, actorId }) {
  const isMe = actorId && state.user && actorId === state.user.id;
  if (type === 'hello') {
    if (Array.isArray(payload?.presence)) { state.presence = payload.presence; emit('presence'); }
    return;
  }
  if (type === 'presence') {
    const u = payload.user;
    if (payload.leave) state.presence = state.presence.filter((p) => p.userId !== u.userId);
    else {
      const i = state.presence.findIndex((p) => p.userId === u.userId);
      if (i >= 0) state.presence[i] = u; else state.presence.push(u);
    }
    emit('presence');
    return;
  }
  if (payload?.activity) {
    const act = { ...payload.activity, username: payload.activity.username || resolveUsername(actorId) };
    pushActivity(act, isMe);
  }

  switch (type) {
    case 'project:updated':
      if (state.project && payload.project?.id === state.project.id) {
        Object.assign(state.project, payload.project);
        emit('project');
      }
      break;
    case 'project:deleted':
      toast('Le projet a été supprimé par un propriétaire', 'warn');
      emit('project:deleted');
      break;
    case 'layer:created':
      if (!layerById(payload.layer.id)) state.layers.push(payload.layer);
      ensureActiveLayer();
      emit('layers');
      break;
    case 'layer:updated': {
      const i = state.layers.findIndex((l) => l.id === payload.layer.id);
      if (i >= 0) state.layers[i] = payload.layer;
      // Purge des propriétés orphelines côté local aussi
      const fields = new Set(payload.layer.fields.map((f) => f.id));
      for (const f of state.features) {
        if (f.layerId !== payload.layer.id) continue;
        for (const k of Object.keys(f.properties)) if (!fields.has(k)) delete f.properties[k];
      }
      emit('layers');
      emit('features');
      break;
    }
    case 'layer:deleted':
      state.layers = state.layers.filter((l) => l.id !== payload.layerId);
      state.features = state.features.filter((f) => !payload.featureIds?.includes(f.id));
      state.hidden.delete(payload.layerId);
      if (state.activeLayerId === payload.layerId) ensureActiveLayer();
      if (payload.featureIds?.includes(state.selectedId)) emit('feature:closed', { reason: 'deleted' });
      emit('layers'); emit('features');
      break;
    case 'layer:reprojected':
      loadSnapshot().catch(() => {});
      break;
    case 'feature:created':
      if (!featureById(payload.feature.id)) state.features.push(payload.feature);
      emit('features', { changed: payload.feature });
      break;
    case 'feature:updated':
    case 'photo:added':
    case 'photo:removed': {
      const i = state.features.findIndex((f) => f.id === payload.feature.id);
      if (i >= 0) {
        // Ne pas écraser les saisies en cours non enregistrées
        if (!(state.formOpenFor === payload.feature.id && state.formDirty)) state.features[i] = payload.feature;
        else state.remoteConflict = payload.feature;
      } else state.features.push(payload.feature);
      emit('features', { changed: payload.feature });
      break;
    }
    case 'feature:deleted':
      state.features = state.features.filter((f) => f.id !== payload.featureId);
      if (state.selectedId === payload.featureId) emit('feature:closed', { reason: 'deleted' });
      emit('features', { deletedId: payload.featureId });
      break;
    case 'collab:changed':
      refreshCollaborators().catch(() => {});
      break;
    default:
      break;
  }
}

function resolveUsername(actorId) {
  if (!actorId) return '?';
  if (state.user && actorId === state.user.id) return state.user.username;
  const c = state.collaborators.find((x) => x.id === actorId);
  if (c) return c.username;
  const p = state.presence.find((x) => x.userId === actorId);
  if (p) return p.username;
  return '?';
}

function pushActivity(act, mine = false) {
  const entry = { ...act, username: mine && state.user ? state.user.username : act.username || '?' };
  state.activity = [entry, ...state.activity].slice(0, 200);
  emit('activity');
}

export function setOnline(v) {
  if (state.online === v) return;
  state.online = v;
  emit('online', v);
  if (v) flushQueue();
}

// --- File d'attente hors ligne ----------------------------------------------

const outbox = [];
let flushing = false;
const idMap = new Map(); // tmpId -> serverId

export function mapId(id) { return idMap.get(id) || id; }
export function pendingCount() { return outbox.length; }

export function queue(op) {
  outbox.push(op);
  emit('sync');
  flushQueue();
}

async function flushQueue() {
  if (flushing || !outbox.length || !state.online) return;
  flushing = true;
  emit('sync');
  try {
    while (outbox.length && state.online) {
      const op = outbox[0];
      try {
        await runOp(op);
        outbox.shift();
        emit('sync');
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) {
          setOnline(false);
          break;
        }
        if (e instanceof ApiError && e.status === 409) {
          outbox.shift();
          handleConflictFromQueue(op, e);
          emit('sync');
          continue;
        }
        // Erreur métier : on abandonne l'opération pour ne pas bloquer la file.
        outbox.shift();
        toast(e.message || 'Échec de synchronisation', 'err');
        emit('sync');
      }
    }
  } finally {
    flushing = false;
    emit('sync');
  }
}

async function runOp(op) {
  switch (op.type) {
    case 'feature:create': {
      const r = await api.post(`/api/projects/${state.project.id}/features`, {
        clientId: op.tmpId,
        layerId: mapId(op.layerId),
        geometry: op.geometry,
        properties: op.properties,
        isUpdated: !!op.isUpdated,
      });
      if (op.tmpId) {
        idMap.set(op.tmpId, r.feature.id);
        const i = state.features.findIndex((f) => f.id === op.tmpId);
        if (i >= 0) state.features[i] = r.feature;
        emit('features', { changed: r.feature, remapped: { from: op.tmpId, to: r.feature.id } });
      }
      break;
    }
    case 'feature:update': {
      const patch = { expectedVersion: op.expectedVersion };
      if (op.geometry !== undefined) patch.geometry = op.geometry;
      if (op.properties !== undefined) patch.properties = op.properties;
      if (op.isUpdated !== undefined) patch.isUpdated = !!op.isUpdated;
      const r = await api.patch(`/api/features/${mapId(op.id)}`, patch);
      const i = state.features.findIndex((f) => f.id === mapId(op.id));
      if (i >= 0) state.features[i] = r.feature;
      emit('features', { changed: r.feature });
      break;
    }
    case 'feature:delete': {
      await api.del(`/api/features/${mapId(op.id)}`);
      state.features = state.features.filter((f) => f.id !== mapId(op.id));
      emit('features', { deletedId: mapId(op.id) });
      break;
    }
    case 'photo:add': {
      const fid = mapId(op.featureId);
      const res = await api.postRaw(`/api/features/${fid}/photos?filename=${encodeURIComponent(op.filename)}`, op.blob);
      const i = state.features.findIndex((f) => f.id === fid);
      if (i >= 0) state.features[i] = res.feature;
      emit('features', { changed: res.feature });
      break;
    }
    case 'photo:del': {
      const res = await api.del(`/api/features/${mapId(op.featureId)}/photos/${op.photoId}`);
      const i = state.features.findIndex((f) => f.id === mapId(op.featureId));
      if (i >= 0) state.features[i] = res.feature;
      emit('features', { changed: res.feature });
      break;
    }
    case 'layer:create': {
      const r = await api.post(`/api/projects/${state.project.id}/layers`, op.payload);
      if (op.tmpId) {
        idMap.set(op.tmpId, r.layer.id);
        const i = state.layers.findIndex((l) => l.id === op.tmpId);
        if (i >= 0) state.layers[i] = r.layer;
        else state.layers.push(r.layer);
        if (state.activeLayerId === op.tmpId) state.activeLayerId = r.layer.id;
        // Rattache les éventuels éléments créés en attente à la couche réelle
        for (const f of state.features) if (f.layerId === op.tmpId) f.layerId = r.layer.id;
        state.hidden.delete(op.tmpId);
      } else {
        state.layers.push(r.layer);
      }
      emit('layers');
      break;
    }
    case 'layer:update': {
      const r = await api.patch(`/api/layers/${mapId(op.id)}`, op.payload);
      const i = state.layers.findIndex((l) => l.id === mapId(op.id));
      if (i >= 0) state.layers[i] = r.layer;
      emit('layers');
      break;
    }
    case 'layer:delete': {
      await api.del(`/api/layers/${mapId(op.id)}`);
      state.layers = state.layers.filter((l) => l.id !== mapId(op.id));
      state.features = state.features.filter((f) => f.layerId !== mapId(op.id));
      if (state.activeLayerId === mapId(op.id)) ensureActiveLayer();
      emit('layers'); emit('features');
      break;
    }
    default:
      break;
  }
}

function handleConflictFromQueue(op, e) {
  const serverFeat = e.data?.feature;
  if (!serverFeat) return;
  const i = state.features.findIndex((f) => f.id === mapId(op.id));
  if (i >= 0) state.features[i] = serverFeat;
  emit('features', { changed: serverFeat, conflict: true });
  toast('Conflit : élément modifié par un autre collaborateur', 'warn');
}

// --- Actions publiques -------------------------------------------------------

export function ensureActiveLayer() {
  if (state.activeLayerId && layerById(state.activeLayerId)) return;
  const visible = state.layers.find((l) => !state.hidden.has(l.id)) || state.layers[0];
  state.activeLayerId = visible ? visible.id : null;
}

export async function loadSnapshot() {
  const r = await api.get(`/api/projects/${state.project.id}/snapshot`);
  state.project = r.project;
  state.role = r.role;
  state.layers = r.layers;
  state.features = r.features;
  state.collaborators = r.collaborators;
  state.presence = r.presence || [];
  ensureActiveLayer();
  emit('snapshot');
  emit('layers');
  emit('features');
  emit('presence');
  emit('collaborators');
  loadActivity().catch(() => {});
}

export async function loadActivity() {
  const r = await api.get(`/api/projects/${state.project.id}/activity?limit=80`);
  state.activity = r.activity;
  emit('activity');
}

export async function refreshCollaborators() {
  const r = await api.get(`/api/projects/${state.project.id}/collaborators`);
  state.collaborators = r.collaborators;
  emit('collaborators');
}

export function openProject(project, role) {
  state.project = project;
  state.role = role || 'owner';
  state.layers = [];
  state.features = [];
  state.collaborators = [];
  state.presence = [];
  state.activity = [];
  state.activeLayerId = null;
  state.hidden = new Set();
  state.tool = 'select';
  state.selectedId = null;
  outbox.length = 0;
  idMap.clear();
  connectStream();
}

export function closeProject() {
  state.project = null;
  if (streamAbort) { streamAbort.abort(); streamAbort = null; }
  clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  state.sseConnected = false;
  setOnline(false);
}

export function startHeartbeat() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (!state.project) return;
    const c = window.__mmMapView && window.__mmMapView.getCenter ? window.__mmMapView.getCenter() : null;
    api.post(`/api/projects/${state.project.id}/presence`, c ? { lat: c.lat, lng: c.lng } : {}).catch(() => {});
  }, 15000);
}

// --- Mutations (optimistes) ---------------------------------------------------

export async function createFeature(layerId, geometry, properties, isUpdated = false) {
  const tmpId = 'tmp_' + Math.random().toString(36).slice(2, 10);
  const feat = {
    id: tmpId, projectId: state.project.id, layerId,
    geometry, properties, isUpdated: !!isUpdated, version: 0, photos: [],
    createdBy: state.user.username, updatedBy: state.user.username,
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  state.features.push(feat);
  emit('features', { changed: feat });
  queue({ type: 'feature:create', tmpId, layerId, geometry, properties, isUpdated: !!isUpdated });
  return feat;
}

export async function updateFeature(id, { geometry, properties, isUpdated } = {}) {
  const f = featureById(mapId(id));
  if (!f) return null;
  const expectedVersion = f.version;
  if (geometry !== undefined) f.geometry = geometry;
  if (properties !== undefined) f.properties = { ...f.properties, ...properties };
  if (isUpdated !== undefined) f.isUpdated = !!isUpdated;
  f.version = (f.version || 0) + 1;
  f.updatedAt = Date.now();
  f.updatedBy = state.user.username;
  emit('features', { changed: f });
  queue({ type: 'feature:update', id, expectedVersion, geometry, properties, isUpdated });
  return f;
}

export async function deleteFeature(id) {
  const fid = mapId(id);
  const i = state.features.findIndex((f) => f.id === fid);
  if (i >= 0) {
    const [rm] = state.features.splice(i, 1);
    emit('features', { deletedId: fid, removed: rm });
  }
  if (state.selectedId === fid || state.selectedId === id) emit('feature:closed', { reason: 'deleted' });
  queue({ type: 'feature:delete', id });
}

export function addPhoto(featureId, blob, filename) {
  queue({ type: 'photo:add', featureId, blob, filename });
  emit('sync');
}

export function removePhoto(featureId, photoId) {
  queue({ type: 'photo:del', featureId, photoId });
  emit('sync');
}

export async function createLayer(payload) {
  const tmpId = 'tmp_' + Math.random().toString(36).slice(2, 8);
  const local = { id: tmpId, projectId: state.project.id, featureCount: 0, ...payload, fields: payload.fields || [], style: payload.style || {} };
  state.layers.push(local);
  state.activeLayerId = tmpId;
  emit('layers');
  queue({ type: 'layer:create', tmpId, payload });
  return local;
}

export async function updateLayer(id, payload) {
  const l = layerById(mapId(id));
  if (l) Object.assign(l, payload);
  emit('layers');
  queue({ type: 'layer:update', id, payload });
}

export async function deleteLayer(id) {
  state.layers = state.layers.filter((l) => l.id !== mapId(id));
  state.features = state.features.filter((f) => f.layerId !== mapId(id));
  state.hidden.delete(mapId(id));
  ensureActiveLayer();
  emit('layers'); emit('features');
  queue({ type: 'layer:delete', id });
}

export async function getReprojectHistory(id) {
  return api.get(`/api/layers/${mapId(id)}/reproject-history`);
}

export async function reprojectLayer(id, payload) {
  const r = await api.post(`/api/layers/${mapId(id)}/reproject`, payload);
  await loadSnapshot();
  return r;
}

export function setTool(tool) {
  state.tool = tool;
  emit('tool', tool);
}

export function selectFeature(id) {
  state.selectedId = id;
  emit('select', id);
}
