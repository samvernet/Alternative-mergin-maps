// Persistance fichier : db.json avec écriture atomique différée.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const TILE_CACHE_DIR = path.join(DATA_DIR, 'tilecache');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const EMPTY = {
  users: [],
  tokens: [],
  projects: [],
  collaborators: [],
  layers: [],
  features: [],
  activity: [],
  photos: [],
};

let db = null;
let saveTimer = null;

export function init() {
  for (const dir of [DATA_DIR, UPLOADS_DIR, TILE_CACHE_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      db = { ...structuredClone(EMPTY), ...raw };
    } catch (e) {
      console.error('[db] fichier illisible, réinitialisation :', e.message);
      db = structuredClone(EMPTY);
    }
  } else {
    db = structuredClone(EMPTY);
  }
  return db;
}

export function getDb() {
  if (!db) init();
  return db;
}

export function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushSync();
  }, 150);
}

export function flushSync() {
  if (!db) return;
  const tmp = DB_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('[db] échec d\'écriture :', e.message);
  }
}

// Enregistré pour quitter proprement (Ctrl+C / SIGTERM).
process.on('exit', flushSync);
process.on('SIGINT', () => { flushSync(); process.exit(0); });
process.on('SIGTERM', () => { flushSync(); process.exit(0); });

// --- Requêtes simples -------------------------------------------------------

export function findUserByName(username) {
  const u = String(username || '').trim().toLowerCase();
  return getDb().users.find((x) => x.username.toLowerCase() === u) || null;
}

export function findUserById(uid) {
  return getDb().users.find((x) => x.id === uid) || null;
}

export function projectById(pid) {
  return getDb().projects.find((x) => x.id === pid) || null;
}

export function collab(projectId, userId) {
  return getDb().collaborators.find((c) => c.projectId === projectId && c.userId === userId) || null;
}

export function collabsOf(projectId) {
  return getDb().collaborators.filter((c) => c.projectId === projectId);
}

export function layersOf(projectId) {
  return getDb().layers.filter((l) => l.projectId === projectId);
}

export function featuresOf(projectId) {
  return getDb().features.filter((f) => f.projectId === projectId);
}

export function featureById(fid) {
  return getDb().features.find((f) => f.id === fid) || null;
}

export function layerById(lid) {
  return getDb().layers.find((l) => l.id === lid) || null;
}

export function logActivity(entry) {
  const u = entry.userId ? getDb().users.find((x) => x.id === entry.userId) : null;
  const act = {
    id: 'act_' + Math.random().toString(36).slice(2, 10),
    at: Date.now(),
    ...entry,
    username: entry.username || (u ? u.username : '?'),
  };
  getDb().activity.unshift(act);
  // On garde un historique raisonnable par projet côté lecture (taille globale bornée).
  const acts = getDb().activity;
  if (acts.length > 2000) acts.length = 2000;
  scheduleSave();
  return act;
}
