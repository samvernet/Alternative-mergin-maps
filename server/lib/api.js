// API REST + SSE : auth, projets, collaboration, couches, features, photos.
import crypto from 'node:crypto';
import {
  getDb, scheduleSave, findUserByName, findUserById, projectById,
  collab, collabsOf, layersOf, featuresOf, featureById, layerById, logActivity,
  savePhotoBlob, deletePhotoBlob, readReprojectHistoryDb, writeReprojectHistoryDb,
} from './db.js';
import { id, token as newToken, now, json, err, readJson, readBody, sanitizeFilename, extFromBuffer } from './util.js';
import { broadcast, subscribe, sseHeaders, setPresence, dropPresence, presenceOf } from './sse.js';
import { parseImportFile, reprojectLayerGeometries, resolveCrsCode } from './importer.js';
import { buildGeoPackageExport, buildExcelExport, slugName } from './exporter.js';

const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 };
const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'choice', 'boolean'];
const GEOMETRIES = ['point', 'line', 'polygon'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function h(fn) {
  return (req, res, params) => Promise.resolve(fn(req, res, params)).catch((e) => {
    if (e instanceof HttpError) return err(res, e.status, e.message);
    console.error('[api]', e);
    return err(res, 500, 'Erreur interne du serveur');
  });
}

function auth(req) {
  const hdr = req.headers.authorization || '';
  const t = hdr.startsWith('Bearer ') ? hdr.slice(7) : new URL(req.url, 'http://x').searchParams.get('token');
  if (!t) throw new HttpError(401, 'Authentification requise');
  const rec = getDb().tokens.find((x) => x.token === t && x.expires > now());
  if (!rec) throw new HttpError(401, 'Session expirée');
  const user = findUserById(rec.userId);
  if (!user) throw new HttpError(401, 'Utilisateur introuvable');
  return user;
}

function roleOf(user, project) {
  if (project.ownerId === user.id) return 'owner';
  const c = collab(project.id, user.id);
  return c ? c.role : null;
}

function requireProject(user, pid, minRole = 'viewer') {
  const project = projectById(pid);
  if (!project) throw new HttpError(404, 'Projet introuvable');
  const role = roleOf(user, project);
  if (!role) throw new HttpError(403, 'Vous n\'avez pas accès à ce projet');
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new HttpError(403, minRole === 'editor' ? 'Rôle lecteur : lecture seule' : 'Action réservée au propriétaire');
  }
  return { project, role };
}

function sanitizeFields(fields) {
  if (!Array.isArray(fields)) return [];
  if (fields.length > 50) throw new HttpError(400, 'Trop de champs (max 50)');
  return fields.map((f) => {
    const type = FIELD_TYPES.includes(f.type) ? f.type : 'text';
    const out = {
      id: String(f.id || id('f')).slice(0, 40),
      label: String(f.label || 'Champ').slice(0, 80),
      type,
      required: !!f.required,
    };
    if (type === 'choice') {
      out.options = Array.isArray(f.options)
        ? f.options.map((o) => String(o).slice(0, 60)).filter(Boolean).slice(0, 40)
        : [];
      if (!out.options.length) throw new HttpError(400, 'Un champ liste doit avoir des options');
    }
    return out;
  });
}

function sanitizeStyle(style, geometry) {
  const s = style && typeof style === 'object' ? style : {};
  const color = typeof s.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(s.color) ? s.color : '#0d9488';
  const out = { color };
  if (typeof s.updatedColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(s.updatedColor)) {
    out.updatedColor = s.updatedColor;
  }
  if (geometry === 'point') {
    out.radius = Number.isFinite(+s.radius) ? Math.min(30, Math.max(3, +s.radius)) : 9;
  } else {
    out.weight = Number.isFinite(+s.weight) ? Math.min(12, Math.max(1, +s.weight)) : 3;
    out.fillOpacity = Number.isFinite(+s.fillOpacity) ? Math.min(0.6, Math.max(0, +s.fillOpacity)) : 0.18;
  }
  return out;
}

function sanitizeGeometry(geo, type) {
  if (!geo || typeof geo !== 'object') throw new HttpError(400, 'Géométrie manquante');
  const num = (v) => Number.isFinite(+v) ? +v : null;
  const ring = (arr, min) => {
    if (!Array.isArray(arr) || arr.length < min) return null;
    const pts = arr.map((p) => Array.isArray(p) && p.length >= 2 ? [num(p[0]), num(p[1])] : null);
    if (pts.some((p) => !p || p[0] === null || p[1] === null || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90)) return null;
    return pts;
  };
  if (type === 'point') {
    const c = Array.isArray(geo.coordinates) ? [num(geo.coordinates[0]), num(geo.coordinates[1])] : null;
    if (!c || c[0] === null || c[1] === null || Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) throw new HttpError(400, 'Coordonnées de point invalides');
    return { type: 'Point', coordinates: c };
  }
  if (type === 'line') {
    const c = ring(geo.coordinates, 2);
    if (!c) throw new HttpError(400, 'Coordonnées de ligne invalides (min 2 points)');
    return { type: 'LineString', coordinates: c };
  }
  if (type === 'polygon') {
    const ring0 = Array.isArray(geo.coordinates) ? ring(geo.coordinates[0], 3) : null;
    if (!ring0) throw new HttpError(400, 'Coordonnées de polygone invalides (min 3 points)');
    const holes = (geo.coordinates.slice(1)).map((r) => ring(r, 3)).filter(Boolean);
    return { type: 'Polygon', coordinates: [ring0, ...holes] };
  }
  throw new HttpError(400, 'Type de géométrie inconnu');
}

function sanitizeProperties(props, fields) {
  const src = props && typeof props === 'object' ? props : {};
  const out = {};
  for (const f of fields) {
    let v = src[f.id];
    if (v === undefined || v === null || v === '') { out[f.id] = f.type === 'boolean' ? false : (f.type === 'number' ? null : ''); continue; }
    if (f.type === 'number') {
      const n = Number(v);
      out[f.id] = Number.isFinite(n) ? n : null;
    } else if (f.type === 'boolean') {
      out[f.id] = !!v && v !== 'false' && v !== '0';
    } else if (f.type === 'choice') {
      const s = String(v).slice(0, 60);
      out[f.id] = f.options.includes(s) ? s : '';
    } else {
      out[f.id] = String(v).slice(0, 5000);
    }
  }
  return out;
}

function publicUser(u) {
  return { id: u.id, username: u.username, color: u.color };
}

function featureOut(f) {
  const db = getDb();
  const photos = db.photos.filter((p) => p.featureId === f.id)
    .map((p) => ({ id: p.id, filename: p.filename, url: `/uploads/${p.filename}`, createdAt: p.createdAt }));
  const cu = findUserById(f.createdBy);
  const uu = findUserById(f.updatedBy);
  return {
    id: f.id, projectId: f.projectId, layerId: f.layerId,
    geometry: f.geometry, properties: f.properties,
    isUpdated: !!f.isUpdated,
    photos, version: f.version,
    createdBy: cu ? cu.username : '?', updatedBy: uu ? uu.username : '?',
    createdAt: f.createdAt, updatedAt: f.updatedAt,
  };
}

function layerOut(l) {
  const count = getDb().features.filter((f) => f.layerId === l.id).length;
  return { ...l, featureCount: count };
}

function snapshot(project) {
  const layers = layersOf(project.id);
  const layerIds = new Set(layers.map((l) => l.id));
  const features = featuresOf(project.id).filter((f) => layerIds.has(f.layerId)).map(featureOut);
  const collabs = collabsOf(project.id).map((c) => {
    const u = findUserById(c.userId);
    return u ? { ...publicUser(u), role: c.role } : null;
  }).filter(Boolean);
  const owner = findUserById(project.ownerId);
  if (owner && !collabs.some((c) => c.id === owner.id)) collabs.unshift({ ...publicUser(owner), role: 'owner' });
  return {
    project: { id: project.id, name: project.name, description: project.description, inviteCode: project.inviteCode, ownerId: project.ownerId, createdAt: project.createdAt, updatedAt: project.updatedAt },
    layers: layers.map(layerOut),
    features,
    collaborators: collabs,
    presence: presenceOf(project.id),
  };
}

function touchProject(project) {
  project.updatedAt = now();
  scheduleSave();
}

// --- Routeur ----------------------------------------------------------------

const routes = [];
function on(method, pattern, handler) {
  const keys = [];
  const rx = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ method, rx, keys, handler });
}

export function matchRoute(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.rx.exec(pathname);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
  }
  return null;
}

// --- Auth -------------------------------------------------------------------

on('POST', '/api/auth/register', h(async (req, res) => {
  const b = await readJson(req);
  const username = String(b.username || '').trim();
  const password = String(b.password || '');
  if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(username)) throw new HttpError(400, 'Pseudo : 3-20 caractères (lettres, chiffres, . _ -)');
  if (password.length < 6) throw new HttpError(400, 'Mot de passe : 6 caractères minimum');
  if (findUserByName(username)) throw new HttpError(409, 'Ce pseudo est déjà pris');
  const salt = crypto.randomBytes(16).toString('hex');
  const passHash = crypto.scryptSync(password, salt, 64).toString('hex');
  const palette = ['#0d9488', '#2563eb', '#db2777', '#ea580c', '#7c3aed', '#059669', '#d97706', '#dc2626'];
  const user = {
    id: id('u'), username, salt, passHash,
    color: palette[getDb().users.length % palette.length],
    createdAt: now(),
  };
  getDb().users.push(user);
  const t = newToken();
  getDb().tokens.push({ token: t, userId: user.id, expires: now() + 30 * 86400_000 });
  scheduleSave();
  console.log(`[auth] inscription "${username}" → OK`);
  json(res, 201, { token: t, user: publicUser(user) });
}));

on('POST', '/api/auth/login', h(async (req, res) => {
  const b = await readJson(req);
  const user = findUserByName(b.username);
  if (!user) {
    console.log(`[auth] connexion "${b.username}" → échec (pseudo introuvable)`);
    throw new HttpError(401, 'Pseudo ou mot de passe incorrect');
  }
  const hash = crypto.scryptSync(String(b.password || ''), user.salt, 64);
  if (!user.passHash || hash.toString('hex') !== user.passHash) {
    console.log(`[auth] connexion "${user.username}" → échec (mot de passe)`);
    throw new HttpError(401, 'Pseudo ou mot de passe incorrect');
  }
  const t = newToken();
  getDb().tokens.push({ token: t, userId: user.id, expires: now() + 30 * 86400_000 });
  scheduleSave();
  console.log(`[auth] connexion "${user.username}" → OK`);
  json(res, 200, { token: t, user: publicUser(user) });
}));

on('POST', '/api/auth/logout', h(async (req, res) => {
  const user = auth(req);
  const db = getDb();
  db.tokens = db.tokens.filter((t) => t.userId !== user.id);
  scheduleSave();
  json(res, 200, { ok: true });
}));

on('GET', '/api/auth/me', h(async (req, res) => {
  const user = auth(req);
  json(res, 200, { user: publicUser(user) });
}));

// --- Projets ----------------------------------------------------------------

on('GET', '/api/projects', h(async (req, res) => {
  const user = auth(req);
  const db = getDb();
  const mine = db.projects.filter((p) => roleOf(user, p)).map((p) => {
    const role = roleOf(user, p);
    const layers = layersOf(p.id);
    const layerIds = new Set(layers.map((l) => l.id));
    const features = db.features.filter((f) => f.projectId === p.id && layerIds.has(f.layerId));
    const collabs = collabsOf(p.id);
    const owner = findUserById(p.ownerId);
    const members = collabs.map((c) => findUserById(c.userId)).filter(Boolean);
    if (owner) members.unshift(owner);
    const seen = new Set();
    return {
      id: p.id, name: p.name, description: p.description, role,
      createdAt: p.createdAt, updatedAt: p.updatedAt,
      layerCount: layers.length, featureCount: features.length,
      members: members.filter((m) => !seen.has(m.id) && seen.add(m.id)).map(publicUser),
      inviteCode: role === 'owner' ? p.inviteCode : undefined,
    };
  });
  mine.sort((a, b) => b.updatedAt - a.updatedAt);
  json(res, 200, { projects: mine });
}));

on('POST', '/api/projects', h(async (req, res) => {
  const user = auth(req);
  const b = await readJson(req);
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'Nom du projet requis');
  const project = {
    id: id('p'), name, description: String(b.description || '').trim().slice(0, 300),
    ownerId: user.id, inviteCode: Math.random().toString(36).slice(2, 8).toUpperCase(),
    createdAt: now(), updatedAt: now(),
  };
  getDb().projects.push(project);
  getDb().collaborators.push({ projectId: project.id, userId: user.id, role: 'owner', addedAt: now() });
  logActivity({ projectId: project.id, userId: user.id, action: 'project:created', label: name });
  scheduleSave();
  json(res, 201, { project: { ...project, role: 'owner' } });
}));

const IMPORT_LIMIT = 50 * 1024 * 1024;
const MAX_IMPORT_FEATURES = 15000;

function applyImportedData(project, user, parsed, shouldBroadcast) {
  const db = getDb();
  const createdLayers = [];
  let totalFeatures = 0;

  for (const item of parsed.layers) {
    const geometry = GEOMETRIES.includes(item.geometry) ? item.geometry : 'point';
    const layer = {
      id: id('l'),
      projectId: project.id,
      name: String(item.name || 'Couche importée').trim().slice(0, 60) || 'Couche importée',
      geometry,
      crs: item.crs || 'EPSG:4326',
      style: sanitizeStyle(item.style, geometry),
      fields: sanitizeFields(item.fields),
      createdAt: now(),
      createdBy: user.id,
    };
    db.layers.push(layer);

    let layerFeatCount = 0;
    for (const rf of item.features || []) {
      if (totalFeatures >= MAX_IMPORT_FEATURES) break;
      try {
        const geometryObj = sanitizeGeometry(rf.geometry, layer.geometry);
        const properties = sanitizeProperties(rf.properties, layer.fields);
        const f = {
          id: id('f'),
          projectId: project.id,
          layerId: layer.id,
          geometry: geometryObj,
          properties,
          version: 1,
          createdBy: user.id,
          updatedBy: user.id,
          createdAt: now(),
          updatedAt: now(),
          clientId: null,
        };
        db.features.push(f);
        layerFeatCount++;
        totalFeatures++;
        if (shouldBroadcast) {
          broadcast(project.id, 'feature:created', { feature: featureOut(f) }, user.id);
        }
      } catch {
        // Ignorer une géométrie invalide isolée sans faire échouer tout l'import
      }
    }

    const act = logActivity({
      projectId: project.id,
      userId: user.id,
      action: 'layer:created',
      label: layerFeatCount ? `${layer.name} (${layerFeatCount} élém.)` : layer.name,
    });
    const outLayer = layerOut(layer);
    createdLayers.push(outLayer);
    if (shouldBroadcast) {
      broadcast(project.id, 'layer:created', { layer: outLayer, activity: act }, user.id);
    }
  }

  return { layers: createdLayers, totalFeatures };
}

on('POST', '/api/projects/import', h(async (req, res) => {
  const user = auth(req);
  const url = new URL(req.url, 'http://x');
  const filename = url.searchParams.get('filename') || 'import.geojson';
  const sourceCrs = url.searchParams.get('crs') || null;
  const buf = await readBody(req, IMPORT_LIMIT);
  if (!buf.length) throw new HttpError(400, 'Fichier vide');

  let parsed;
  try {
    parsed = await parseImportFile(filename, buf, sourceCrs);
  } catch (e) {
    if (e?.needsCrs) {
      return json(res, 400, { error: e.message, needsCrs: true, sample: e.sample });
    }
    throw new HttpError(400, e.message || 'Fichier invalide');
  }

  const customName = String(url.searchParams.get('name') || '').trim().slice(0, 80);
  const projectName = customName || parsed.projectName || 'Projet importé';
  const project = {
    id: id('p'),
    name: projectName,
    description: `Importé depuis ${String(filename).slice(0, 120)}`,
    ownerId: user.id,
    inviteCode: Math.random().toString(36).slice(2, 8).toUpperCase(),
    createdAt: now(),
    updatedAt: now(),
  };

  const db = getDb();
  db.projects.push(project);
  db.collaborators.push({ projectId: project.id, userId: user.id, role: 'owner', addedAt: now() });
  logActivity({ projectId: project.id, userId: user.id, action: 'project:created', label: project.name });

  const { layers, totalFeatures } = applyImportedData(project, user, parsed, false);
  scheduleSave();
  json(res, 201, {
    projectId: project.id,
    name: project.name,
    stats: { layers: layers.length, features: totalFeatures },
    warnings: parsed.warnings || [],
  });
}));

on('POST', '/api/projects/:id/import', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'editor');
  const url = new URL(req.url, 'http://x');
  const filename = url.searchParams.get('filename') || 'import.geojson';
  const sourceCrs = url.searchParams.get('crs') || null;
  const buf = await readBody(req, IMPORT_LIMIT);
  if (!buf.length) throw new HttpError(400, 'Fichier vide');

  let parsed;
  try {
    parsed = await parseImportFile(filename, buf, sourceCrs);
  } catch (e) {
    if (e?.needsCrs) {
      return json(res, 400, { error: e.message, needsCrs: true, sample: e.sample });
    }
    throw new HttpError(400, e.message || 'Fichier invalide');
  }

  const { layers, totalFeatures } = applyImportedData(project, user, parsed, true);
  touchProject(project);
  json(res, 201, {
    layers,
    stats: { layers: layers.length, features: totalFeatures },
    warnings: parsed.warnings || [],
  });
}));

on('GET', '/api/projects/:id/snapshot', h(async (req, res, p) => {
  const user = auth(req);
  const { project, role } = requireProject(user, p.id);
  json(res, 200, { ...snapshot(project), role });
}));

on('GET', '/api/projects/:id/export/gpkg', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id);
  const url = new URL(req.url, 'http://x');
  const layerId = url.searchParams.get('layerId') || '';
  const targetCrs = url.searchParams.get('crs') || 'EPSG:4326';

  let layers = layersOf(project.id);
  if (layerId) layers = layers.filter((l) => l.id === layerId);
  if (!layers.length) throw new HttpError(404, 'Aucune couche à exporter');

  const layerIds = new Set(layers.map((l) => l.id));
  const features = featuresOf(project.id).filter((f) => layerIds.has(f.layerId));
  const buf = await buildGeoPackageExport({
    project,
    layers,
    features,
    targetCrs,
    resolveUser: (uid) => (findUserById(uid) || {}).username || uid || '',
  });
  const baseName = layers.length === 1 ? slugName(layers[0].name, 'couche') : slugName(project.name, 'projet');
  res.writeHead(200, {
    'Content-Type': 'application/geopackage+sqlite3',
    'Content-Disposition': `attachment; filename="${baseName}.gpkg"`,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}));

on('GET', '/api/projects/:id/export/xlsx', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id);
  const url = new URL(req.url, 'http://x');
  const layerId = url.searchParams.get('layerId') || '';

  let layers = layersOf(project.id);
  if (layerId) layers = layers.filter((l) => l.id === layerId);
  if (!layers.length) throw new HttpError(404, 'Aucune couche à exporter');

  const layerIds = new Set(layers.map((l) => l.id));
  const features = featuresOf(project.id).filter((f) => layerIds.has(f.layerId));
  const buf = await buildExcelExport({
    project,
    layers,
    features,
    resolveUser: (uid) => (findUserById(uid) || {}).username || uid || '',
  });
  const baseName = layers.length === 1 ? slugName(layers[0].name, 'couche') : slugName(project.name, 'projet');
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${baseName}.xlsx"`,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}));

on('PATCH', '/api/projects/:id', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'owner');
  const b = await readJson(req);
  if (b.name !== undefined) {
    const name = String(b.name).trim().slice(0, 80);
    if (!name) throw new HttpError(400, 'Nom vide');
    project.name = name;
  }
  if (b.description !== undefined) project.description = String(b.description).trim().slice(0, 300);
  touchProject(project);
  broadcast(project.id, 'project:updated', { project: { id: project.id, name: project.name, description: project.description } }, user.id);
  json(res, 200, { ok: true });
}));

on('DELETE', '/api/projects/:id', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'owner');
  const db = getDb();
  const layerIds = new Set(db.layers.filter((l) => l.projectId === project.id).map((l) => l.id));
  const featureIds = new Set(db.features.filter((f) => f.projectId === project.id).map((f) => f.id));
  for (const ph of db.photos.filter((x) => featureIds.has(x.featureId))) {
    deletePhotoBlob(ph.filename).catch(() => {});
  }
  db.projects = db.projects.filter((x) => x.id !== project.id);
  db.collaborators = db.collaborators.filter((x) => x.projectId !== project.id);
  db.layers = db.layers.filter((x) => x.projectId !== project.id);
  db.features = db.features.filter((x) => x.projectId !== project.id);
  db.photos = db.photos.filter((x) => !featureIds.has(x.featureId));
  db.activity = db.activity.filter((x) => x.projectId !== project.id);
  scheduleSave();
  broadcast(project.id, 'project:deleted', { projectId: project.id }, user.id);
  void layerIds;
  json(res, 200, { ok: true });
}));

on('POST', '/api/projects/join', h(async (req, res) => {
  const user = auth(req);
  const b = await readJson(req);
  const code = String(b.inviteCode || '').trim().toUpperCase();
  const project = getDb().projects.find((x) => x.inviteCode === code);
  if (!project) throw new HttpError(404, 'Code d\'invitation invalide');
  if (roleOf(user, project)) throw new HttpError(409, 'Vous faites déjà partie de ce projet');
  getDb().collaborators.push({ projectId: project.id, userId: user.id, role: 'editor', addedAt: now() });
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'member:joined', label: user.username });
  scheduleSave();
  broadcast(project.id, 'collab:changed', { activity: act }, user.id);
  json(res, 200, { projectId: project.id, name: project.name });
}));

on('GET', '/api/projects/:id/collaborators', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id);
  json(res, 200, { collaborators: snapshot(project).collaborators });
}));

on('POST', '/api/projects/:id/collaborators', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'owner');
  const b = await readJson(req);
  const target = findUserByName(b.username);
  if (!target) throw new HttpError(404, 'Aucun utilisateur avec ce pseudo');
  if (target.id === user.id) throw new HttpError(400, 'Vous êtes déjà propriétaire');
  if (roleOf(target, project)) throw new HttpError(409, 'Cet utilisateur fait déjà partie du projet');
  const role = b.role === 'viewer' ? 'viewer' : 'editor';
  getDb().collaborators.push({ projectId: project.id, userId: target.id, role, addedAt: now() });
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'member:added', label: `${target.username} (${role === 'viewer' ? 'lecteur' : 'éditeur'})` });
  touchProject(project);
  broadcast(project.id, 'collab:changed', { activity: act, collaborator: { ...publicUser(target), role } }, user.id);
  json(res, 200, { ok: true });
}));

on('DELETE', '/api/projects/:id/collaborators/:userId', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'owner');
  if (p.userId === project.ownerId) throw new HttpError(400, 'Impossible de retirer le propriétaire');
  const target = findUserById(p.userId);
  if (!target || !roleOf(target, project)) throw new HttpError(404, 'Collaborateur introuvable');
  getDb().collaborators = getDb().collaborators.filter((c) => !(c.projectId === project.id && c.userId === p.userId));
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'member:removed', label: target.username });
  scheduleSave();
  broadcast(project.id, 'collab:changed', { activity: act, removedUserId: p.userId }, user.id);
  json(res, 200, { ok: true });
}));

on('POST', '/api/projects/:id/leave', h(async (req, res, p) => {
  const user = auth(req);
  const { project, role } = requireProject(user, p.id);
  if (role === 'owner') throw new HttpError(400, 'Le propriétaire ne peut pas quitter (transférez ou supprimez le projet)');
  getDb().collaborators = getDb().collaborators.filter((c) => !(c.projectId === project.id && c.userId === user.id));
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'member:left', label: user.username });
  scheduleSave();
  broadcast(project.id, 'collab:changed', { activity: act, removedUserId: user.id }, user.id);
  json(res, 200, { ok: true });
}));

// --- Couches ----------------------------------------------------------------

on('POST', '/api/projects/:id/layers', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'editor');
  const b = await readJson(req);
  const name = String(b.name || '').trim().slice(0, 60) || 'Nouvelle couche';
  const geometry = GEOMETRIES.includes(b.geometry) ? b.geometry : 'point';
  const layer = {
    id: id('l'), projectId: project.id, name, geometry,
    style: sanitizeStyle(b.style, geometry),
    fields: sanitizeFields(b.fields),
    createdAt: now(), createdBy: user.id,
  };
  getDb().layers.push(layer);
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'layer:created', label: name });
  touchProject(project);
  broadcast(project.id, 'layer:created', { layer: layerOut(layer), activity: act }, user.id);
  json(res, 201, { layer: layerOut(layer) });
}));

on('PATCH', '/api/layers/:id', h(async (req, res, p) => {
  const user = auth(req);
  const layer = layerById(p.id);
  if (!layer) throw new HttpError(404, 'Couche introuvable');
  const { project } = requireProject(user, layer.projectId, 'editor');
  const b = await readJson(req);
  if (b.name !== undefined) layer.name = String(b.name).trim().slice(0, 60) || layer.name;
  if (b.style !== undefined) layer.style = sanitizeStyle(b.style, layer.geometry);
  if (b.fields !== undefined) {
    layer.fields = sanitizeFields(b.fields);
    // Purge des propriétés orphelines sur les features.
    for (const f of featuresOf(project.id).filter((x) => x.layerId === layer.id)) {
      const valid = {};
      for (const fd of layer.fields) if (fd.id in f.properties) valid[fd.id] = f.properties[fd.id];
      f.properties = valid;
      f.version++;
      f.updatedAt = now();
      f.updatedBy = user.id;
    }
  }
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'layer:updated', label: layer.name });
  touchProject(project);
  broadcast(project.id, 'layer:updated', { layer: layerOut(layer), activity: act }, user.id);
  json(res, 200, { layer: layerOut(layer) });
}));

on('GET', '/api/layers/:id/reproject-history', h(async (req, res, p) => {
  const user = auth(req);
  const layer = layerById(p.id);
  if (!layer) throw new HttpError(404, 'Couche introuvable');
  requireProject(user, layer.projectId, 'viewer');
  const hist = await readReprojectHistoryDb(layer.id);
  json(res, 200, {
    hasOriginal: !!hist?.original?.geometries?.length,
    hasPrevious: !!hist?.previous?.geometries?.length,
    originalCrs: hist?.original?.crs || null,
    previousCrs: hist?.previous?.crs || null,
  });
}));

on('POST', '/api/layers/:id/reproject', h(async (req, res, p) => {
  const user = auth(req);
  const layer = layerById(p.id);
  if (!layer) throw new HttpError(404, 'Couche introuvable');
  const { project } = requireProject(user, layer.projectId, 'editor');
  const b = await readJson(req);

  const feats = featuresOf(project.id).filter((f) => f.layerId === layer.id);
  const currentSnapshot = {
    crs: layer.crs || 'EPSG:4326',
    geometries: feats.map((f) => ({ id: f.id, geometry: f.geometry })),
  };

  if (b.action === 'undo' || b.action === 'restore_original') {
    const hist = await readReprojectHistoryDb(layer.id);
    const snap = b.action === 'undo' ? hist?.previous : hist?.original;
    if (!snap || !Array.isArray(snap.geometries) || !snap.geometries.length) {
      throw new HttpError(404, 'Aucune position précédente enregistrée pour cette couche');
    }
    const byId = new Map(snap.geometries.map((g) => [g.id, g.geometry]));
    let restored = 0;
    for (const f of feats) {
      const g = byId.get(f.id);
      if (g) {
        f.geometry = g;
        f.version++;
        f.updatedAt = now();
        f.updatedBy = user.id;
        restored++;
      }
    }
    layer.crs = snap.crs || 'EPSG:4326';
    await writeReprojectHistoryDb(layer.id, {
      original: hist.original || currentSnapshot,
      previous: b.action === 'undo' ? null : currentSnapshot,
    });
    const act = logActivity({
      projectId: project.id,
      userId: user.id,
      action: 'layer:reprojected',
      label: `${layer.name} (restauration)`,
    });
    touchProject(project);
    broadcast(project.id, 'layer:reprojected', { layer: layerOut(layer), activity: act }, user.id);
    const nextHist = await readReprojectHistoryDb(layer.id);
    json(res, 200, {
      layer: layerOut(layer),
      updatedCount: restored,
      hasPrevious: !!nextHist?.previous?.geometries?.length,
      hasOriginal: !!nextHist?.original?.geometries?.length,
    });
    return;
  }

  const mode = b.mode === 'align' || b.targetX !== undefined || b.targetY !== undefined || (!b.fromCrs && !b.toCrs)
    ? 'align'
    : 'crs';

  let newGeoms;
  try {
    if (mode === 'align') {
      newGeoms = reprojectLayerGeometries(feats, {
        mode: 'align',
        sourcePoint: b.sourcePoint,
        targetX: b.targetX,
        targetY: b.targetY,
        targetCrs: b.targetCrs || 'EPSG:4326',
        offsetX: b.offsetX,
        offsetY: b.offsetY,
      });
    } else {
      const fromCrs = String(b.fromCrs || layer.crs || 'EPSG:4326').trim();
      const toCrs = String(b.toCrs || 'EPSG:4326').trim();
      newGeoms = reprojectLayerGeometries(feats, {
        mode: 'crs',
        fromCrs,
        toCrs,
        offsetX: b.offsetX,
        offsetY: b.offsetY,
      });
    }
  } catch (e) {
    throw new HttpError(400, e.message || 'Impossible de repositionner la couche');
  }

  const existingHist = await readReprojectHistoryDb(layer.id);
  await writeReprojectHistoryDb(layer.id, {
    original: existingHist?.original || currentSnapshot,
    previous: currentSnapshot,
  });

  feats.forEach((f, idx) => {
    f.geometry = newGeoms[idx];
    f.version++;
    f.updatedAt = now();
    f.updatedBy = user.id;
  });

  if (mode === 'crs') {
    const nextCrs = resolveCrsCode(b.toCrs) || layer.crs || 'EPSG:4326';
    layer.crs = nextCrs;
  } else if (!layer.crs) {
    layer.crs = 'EPSG:4326';
  }

  const labelDetail = mode === 'crs' ? `${layer.name} (${layer.crs})` : `${layer.name} (recalage)`;
  const act = logActivity({
    projectId: project.id,
    userId: user.id,
    action: 'layer:reprojected',
    label: labelDetail,
  });
  touchProject(project);
  broadcast(project.id, 'layer:reprojected', { layer: layerOut(layer), activity: act }, user.id);
  json(res, 200, {
    layer: layerOut(layer),
    updatedCount: feats.length,
    hasPrevious: true,
    hasOriginal: true,
  });
}));

on('DELETE', '/api/layers/:id', h(async (req, res, p) => {
  const user = auth(req);
  const layer = layerById(p.id);
  if (!layer) throw new HttpError(404, 'Couche introuvable');
  const { project } = requireProject(user, layer.projectId, 'editor');
  const feats = featuresOf(project.id).filter((f) => f.layerId === layer.id);
  const db = getDb();
  for (const f of feats) {
    for (const ph of db.photos.filter((x) => x.featureId === f.id)) deletePhotoBlob(ph.filename).catch(() => {});
  }
  const fids = new Set(feats.map((f) => f.id));
  db.features = db.features.filter((f) => f.layerId !== layer.id);
  db.photos = db.photos.filter((x) => !fids.has(x.featureId));
  db.layers = db.layers.filter((l) => l.id !== layer.id);
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'layer:deleted', label: layer.name });
  touchProject(project);
  broadcast(project.id, 'layer:deleted', { layerId: layer.id, featureIds: [...fids], activity: act }, user.id);
  json(res, 200, { ok: true });
}));

// --- Features ---------------------------------------------------------------

on('POST', '/api/projects/:id/features', h(async (req, res, p) => {
  const user = auth(req);
  const { project } = requireProject(user, p.id, 'editor');
  const b = await readJson(req);
  const layer = layerById(b.layerId);
  if (!layer || layer.projectId !== project.id) throw new HttpError(404, 'Couche introuvable');
  const geometry = sanitizeGeometry(b.geometry, layer.geometry);
  const properties = sanitizeProperties(b.properties, layer.fields);
  const f = {
    id: id('f'), projectId: project.id, layerId: layer.id,
    geometry, properties, isUpdated: !!b.isUpdated, version: 1,
    createdBy: user.id, updatedBy: user.id,
    createdAt: now(), updatedAt: now(),
    clientId: b.clientId ? String(b.clientId).slice(0, 60) : null,
  };
  getDb().features.push(f);
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'feature:created', label: layer.name, targetId: f.id });
  touchProject(project);
  broadcast(project.id, 'feature:created', { feature: featureOut(f), activity: act }, user.id);
  json(res, 201, { feature: featureOut(f) });
}));

on('PATCH', '/api/features/:id', h(async (req, res, p) => {
  const user = auth(req);
  const f = featureById(p.id);
  if (!f) throw new HttpError(404, 'Élément introuvable');
  const { project } = requireProject(user, f.projectId, 'editor');
  const b = await readJson(req);
  const layer = layerById(f.layerId);
  if (b.expectedVersion !== undefined && Number(b.expectedVersion) !== f.version) {
    return json(res, 409, {
      error: 'Cet élément a été modifié par un autre collaborateur',
      conflict: true,
      feature: featureOut(f),
    });
  }
  if (b.geometry !== undefined) f.geometry = sanitizeGeometry(b.geometry, layer.geometry);
  if (b.properties !== undefined) f.properties = sanitizeProperties(b.properties, layer.fields);
  if (b.isUpdated !== undefined) f.isUpdated = !!b.isUpdated;
  f.version++;
  f.updatedAt = now();
  f.updatedBy = user.id;
  const statusTag = b.isUpdated !== undefined && b.geometry === undefined && b.properties === undefined
    ? `${layer.name} (${f.isUpdated ? 'mis à jour' : 'non mis à jour'})`
    : layer.name;
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'feature:updated', label: statusTag, targetId: f.id });
  touchProject(project);
  broadcast(project.id, 'feature:updated', { feature: featureOut(f), activity: act }, user.id);
  json(res, 200, { feature: featureOut(f) });
}));

on('DELETE', '/api/features/:id', h(async (req, res, p) => {
  const user = auth(req);
  const f = featureById(p.id);
  if (!f) throw new HttpError(404, 'Élément introuvable');
  const { project } = requireProject(user, f.projectId, 'editor');
  const layer = layerById(f.layerId);
  const db = getDb();
  for (const ph of db.photos.filter((x) => x.featureId === f.id)) deletePhotoBlob(ph.filename).catch(() => {});
  db.photos = db.photos.filter((x) => x.featureId !== f.id);
  db.features = db.features.filter((x) => x.id !== f.id);
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'feature:deleted', label: layer ? layer.name : '?', targetId: f.id });
  touchProject(project);
  broadcast(project.id, 'feature:deleted', { featureId: f.id, layerId: f.layerId, activity: act }, user.id);
  json(res, 200, { ok: true });
}));

// --- Photos -----------------------------------------------------------------

const PHOTO_LIMIT = 12 * 1024 * 1024;

on('POST', '/api/features/:id/photos', h(async (req, res, p) => {
  const user = auth(req);
  const f = featureById(p.id);
  if (!f) throw new HttpError(404, 'Élément introuvable');
  const { project } = requireProject(user, f.projectId, 'editor');
  const url = new URL(req.url, 'http://x');
  const original = sanitizeFilename(url.searchParams.get('filename'));
  const buf = await readBody(req, PHOTO_LIMIT);
  if (buf.length < 20) throw new HttpError(400, 'Fichier vide');
  const ext = extFromBuffer(buf);
  if (!ext) throw new HttpError(400, 'Format d\'image non supporté (JPEG, PNG, WebP, GIF)');
  const filename = id('ph') + '.' + ext;
  await savePhotoBlob(filename, buf, ext);
  const photo = { id: id('ph'), featureId: f.id, filename, original, createdAt: now(), userId: user.id };
  getDb().photos.push(photo);
  f.version++;
  f.updatedAt = now();
  f.updatedBy = user.id;
  const layer = layerById(f.layerId);
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'photo:added', label: layer ? layer.name : '?', targetId: f.id });
  touchProject(project);
  broadcast(project.id, 'photo:added', { feature: featureOut(f), activity: act }, user.id);
  json(res, 201, { photo: { id: photo.id, filename: photo.filename, url: `/uploads/${photo.filename}` }, feature: featureOut(f) });
}));

on('DELETE', '/api/features/:id/photos/:photoId', h(async (req, res, p) => {
  const user = auth(req);
  const f = featureById(p.id);
  if (!f) throw new HttpError(404, 'Élément introuvable');
  const { project } = requireProject(user, f.projectId, 'editor');
  const db = getDb();
  const photo = db.photos.find((x) => x.id === p.photoId && x.featureId === f.id);
  if (!photo) throw new HttpError(404, 'Photo introuvable');
  await deletePhotoBlob(photo.filename);
  db.photos = db.photos.filter((x) => x.id !== photo.id);
  f.version++;
  f.updatedAt = now();
  f.updatedBy = user.id;
  const layer = layerById(f.layerId);
  const act = logActivity({ projectId: project.id, userId: user.id, action: 'photo:removed', label: layer ? layer.name : '?', targetId: f.id });
  touchProject(project);
  broadcast(project.id, 'photo:removed', { feature: featureOut(f), activity: act }, user.id);
  json(res, 200, { feature: featureOut(f) });
}));

// --- Activité / présence / SSE ----------------------------------------------

on('GET', '/api/projects/:id/activity', h(async (req, res, p) => {
  const user = auth(req);
  requireProject(user, p.id);
  const limit = Math.min(200, Math.max(1, Number(new URL(req.url, 'http://x').searchParams.get('limit')) || 50));
  const acts = getDb().activity.filter((a) => a.projectId === p.id).slice(0, limit)
    .map((a) => ({ ...a, username: a.username || (findUserById(a.userId) || {}).username || '?' }));
  json(res, 200, { activity: acts });
}));

on('POST', '/api/projects/:id/presence', h(async (req, res, p) => {
  const user = auth(req);
  requireProject(user, p.id);
  const b = await readJson(req);
  const lat = Number.isFinite(+b.lat) ? Math.max(-90, Math.min(90, +b.lat)) : null;
  const lng = Number.isFinite(+b.lng) ? Math.max(-180, Math.min(180, +b.lng)) : null;
  setPresence(p.id, user.id, { username: user.username, color: user.color, lat, lng });
  json(res, 200, { ok: true });
}));

on('GET', '/api/projects/:id/stream', h(async (req, res, p) => {
  const user = auth(req);
  requireProject(user, p.id);
  res.writeHead(200, sseHeaders());
  res.write(`event: hello\ndata: ${JSON.stringify({ presence: presenceOf(p.id), user: publicUser(user) })}\n\n`);
  subscribe(p.id, res);
  setPresence(p.id, user.id, { username: user.username, color: user.color, lat: null, lng: null });
  const beat = setInterval(() => {
    try { res.write(`: ping ${Date.now()}\n\n`); } catch { clearInterval(beat); }
  }, 25000);
  res.on('close', () => {
    clearInterval(beat);
    dropPresence(p.id, user.id);
  });
}));

// --- Projet d'exemple -------------------------------------------------------

on('POST', '/api/demo', h(async (req, res) => {
  const user = auth(req);
  const db = getDb();
  const project = {
    id: id('p'), name: 'Démonstration — Hyères', description: 'Projet d\'exemple : lieux d\'intérêt, sentiers et zone de travail autour d\'Hyères.',
    ownerId: user.id, inviteCode: Math.random().toString(36).slice(2, 8).toUpperCase(),
    createdAt: now(), updatedAt: now(),
  };
  db.projects.push(project);
  db.collaborators.push({ projectId: project.id, userId: user.id, role: 'owner', addedAt: now() });

  const pois = {
    id: id('l'), projectId: project.id, name: 'Lieux d\'intérêt', geometry: 'point',
    style: { color: '#0d9488', radius: 9 },
    fields: [
      { id: 'nom', label: 'Nom', type: 'text', required: true },
      { id: 'categorie', label: 'Catégorie', type: 'choice', options: ['Plage', 'Monument', 'Restaurant', 'Commerce', 'Nature'] },
      { id: 'visite', label: 'Déjà visité', type: 'boolean' },
      { id: 'notes', label: 'Notes', type: 'longtext' },
    ],
    createdAt: now(), createdBy: user.id,
  };
  const sentiers = {
    id: id('l'), projectId: project.id, name: 'Sentiers', geometry: 'line',
    style: { color: '#ea580c', weight: 4, fillOpacity: 0.15 },
    fields: [
      { id: 'nom', label: 'Nom', type: 'text' },
      { id: 'difficulte', label: 'Difficulté', type: 'choice', options: ['Facile', 'Moyen', 'Difficile'] },
      { id: 'duree', label: 'Durée (min)', type: 'number' },
    ],
    createdAt: now(), createdBy: user.id,
  };
  const zone = {
    id: id('l'), projectId: project.id, name: 'Zone de travail', geometry: 'polygon',
    style: { color: '#7c3aed', weight: 3, fillOpacity: 0.16 },
    fields: [
      { id: 'nom', label: 'Nom', type: 'text' },
      { id: 'date', label: 'Date de visite', type: 'date' },
      { id: 'responsable', label: 'Responsable', type: 'text' },
    ],
    createdAt: now(), createdBy: user.id,
  };
  db.layers.push(pois, sentiers, zone);
  logActivity({ projectId: project.id, userId: user.id, action: 'layer:created', label: pois.name });
  logActivity({ projectId: project.id, userId: user.id, action: 'layer:created', label: sentiers.name });
  logActivity({ projectId: project.id, userId: user.id, action: 'layer:created', label: zone.name });

  const C = [6.1266, 43.1242]; // centre d'Hyères
  const mk = (layer, coords, props) => {
    const f = {
      id: id('f'), projectId: project.id, layerId: layer.id,
      geometry: coords.type === 'Point' ? coords : coords,
      properties: props, version: 1,
      createdBy: user.id, updatedBy: user.id, createdAt: now(), updatedAt: now(),
    };
    db.features.push(f);
    return f;
  };
  const pt = (dx, dy) => ({ type: 'Point', coordinates: [C[0] + dx, C[1] + dy] });

  mk(pois, pt(0, 0), { nom: 'Hôtel de Ville', categorie: 'Monument', visite: true, notes: 'Rénové en 2024.' });
  mk(pois, pt(0.012, -0.004), { nom: 'Plage du Pouldu', categorie: 'Plage', visite: true, notes: 'Accès parking facile.' });
  mk(pois, pt(-0.01, 0.006), { nom: 'Marché provençal', categorie: 'Commerce', visite: false, notes: '' });
  mk(pois, pt(0.02, 0.01), { nom: 'Tambour du Pouldu', categorie: 'Nature', visite: false, notes: 'Vue panoramique.' });
  mk(pois, pt(-0.018, -0.008), { nom: 'Bistrot du Port', categorie: 'Restaurant', visite: true, notes: 'Réservation conseillée.' });

  mk(sentiers, {
    type: 'LineString',
    coordinates: [[C[0] - 0.02, C[1] - 0.01], [C[0] - 0.008, C[1] - 0.004], [C[0] + 0.004, C[1] + 0.003], [C[0] + 0.016, C[1] + 0.012]],
  }, { nom: 'Sentier du littoral', difficulte: 'Moyen', duree: 75 });
  mk(sentiers, {
    type: 'LineString',
    coordinates: [[C[0] + 0.018, C[1] - 0.012], [C[0] + 0.01, C[1] - 0.002], [C[0] + 0.002, C[1] + 0.008]],
  }, { nom: 'Montée vers le fort', difficulte: 'Difficile', duree: 45 });

  mk(zone, {
    type: 'Polygon',
    coordinates: [[
      [C[0] - 0.025, C[1] - 0.015], [C[0] + 0.025, C[1] - 0.015],
      [C[0] + 0.025, C[1] + 0.015], [C[0] - 0.025, C[1] + 0.015],
      [C[0] - 0.025, C[1] - 0.015],
    ]],
  }, { nom: 'Périmètre d\'enquête', date: new Date().toISOString().slice(0, 10), responsable: user.username });

  logActivity({ projectId: project.id, userId: user.id, action: 'project:created', label: project.name });
  scheduleSave();
  json(res, 201, { projectId: project.id });
}));

export { auth };
