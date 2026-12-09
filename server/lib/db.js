// Persistance hybride : PostgreSQL (Neon via DATABASE_URL) avec repli automatique sur data/db.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const TILE_CACHE_DIR = path.join(DATA_DIR, 'tilecache');
const REPROJECT_HISTORY_DIR = path.join(DATA_DIR, 'reproject-history');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const SMALL_COLLECTIONS = ['users', 'tokens', 'projects', 'collaborators', 'layers', 'photos', 'activity'];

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

const PHOTO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

let db = null;
let pool = null;
let saveTimer = null;
let retryTimer = null;
let pgSyncInFlight = null;
let pgDirty = false;

const syncedCollections = new Map(); // name -> json string
const syncedFeatures = new Map();    // id -> signature string

function featureSig(f) {
  return `${f.version || 0}:${f.updatedAt || 0}:${!!f.isUpdated}`;
}

function cleanDatabaseUrl(raw) {
  let s = String(raw || '').trim();
  if (/^DATABASE_URL\s*=/i.test(s)) s = s.slice(s.indexOf('=') + 1).trim();
  if (/^psql\s+/i.test(s)) s = s.replace(/^psql\s+/i, '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function buildPgConfig(rawUrl) {
  const cleaned = cleanDatabaseUrl(rawUrl);
  const u = new URL(cleaned);
  if (!u.password || /^[*•]+$/.test(u.password)) {
    throw new Error('DATABASE_URL contient un mot de passe masqué (****) ou vide. Cliquez sur "Show password" ou "Copy" dans Neon puis recollez l\'URL complète dans Render.');
  }
  const sslmode = (u.searchParams.get('sslmode') || '').toLowerCase();
  const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  u.searchParams.delete('sslmode');
  u.searchParams.delete('channel_binding');
  const ssl = sslmode === 'disable' || isLocal ? false : { rejectUnauthorized: false };
  return {
    connectionString: u.toString(),
    ssl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  };
}

export function isPostgres() {
  return !!pool;
}

async function ensurePgSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mm_collections (
      name TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mm_features (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      layer_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      data JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mm_features_project_idx ON mm_features(project_id);
    CREATE TABLE IF NOT EXISTS mm_photo_blobs (
      filename TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mm_reproject_history (
      layer_id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    );
  `);
}

function loadLocalDbFile() {
  if (!fs.existsSync(DB_FILE)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return { ...structuredClone(EMPTY), ...raw };
  } catch (e) {
    console.error('[db] fichier local illisible :', e.message);
    return null;
  }
}

async function seedPgFromLocalIfNeeded() {
  const local = loadLocalDbFile();
  if (!local) return false;
  db = local;
  await syncPostgresNow();

  // Migrer aussi les photos et historiques locaux éventuels
  if (fs.existsSync(UPLOADS_DIR)) {
    for (const name of fs.readdirSync(UPLOADS_DIR)) {
      const m = /\.(png|jpg|jpeg|webp|gif)$/i.exec(name);
      if (!m) continue;
      const full = path.join(UPLOADS_DIR, name);
      if (!fs.statSync(full).isFile()) continue;
      const buf = fs.readFileSync(full);
      await savePhotoBlob(name, buf, m[1].toLowerCase());
    }
  }
  if (fs.existsSync(REPROJECT_HISTORY_DIR)) {
    for (const name of fs.readdirSync(REPROJECT_HISTORY_DIR)) {
      if (!name.endsWith('.json')) continue;
      try {
        const layerId = name.slice(0, -5);
        const hist = JSON.parse(fs.readFileSync(path.join(REPROJECT_HISTORY_DIR, name), 'utf8'));
        await writeReprojectHistoryDb(layerId, hist);
      } catch { /* ignore */ }
    }
  }
  console.log('[db] migration initiale data/db.json -> PostgreSQL terminée');
  return true;
}

function loadDotEnvIfPresent() {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return;
  try {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) process.env[key] = val;
    }
  } catch { /* ignore */ }
}

export async function init() {
  loadDotEnvIfPresent();
  for (const dir of [DATA_DIR, UPLOADS_DIR, TILE_CACHE_DIR, REPROJECT_HISTORY_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (dbUrl) {
    pool = new Pool(buildPgConfig(dbUrl));
    pool.on('error', (e) => console.error('[pg pool]', e.message));
    try {
      await ensurePgSchema();
    } catch (e) {
      if (e && e.code === '28P01') {
        console.error('[db|pg] Authentification refusée par Neon (28P01) : vérifiez que le mot de passe dans DATABASE_URL sur Render correspond exactement à celui du rôle neondb_owner dans Neon (Connect -> Show password ou Roles -> Reset password).');
      }
      throw e;
    }

    const colRes = await pool.query('SELECT name, data FROM mm_collections');
    const featRes = await pool.query('SELECT id, data FROM mm_features');

    if (colRes.rows.length === 0 && featRes.rows.length === 0) {
      db = structuredClone(EMPTY);
      await seedPgFromLocalIfNeeded();
    } else {
      db = structuredClone(EMPTY);
      syncedCollections.clear();
      syncedFeatures.clear();
      for (const row of colRes.rows) {
        if (SMALL_COLLECTIONS.includes(row.name) && Array.isArray(row.data)) {
          db[row.name] = row.data;
          syncedCollections.set(row.name, JSON.stringify(row.data));
        }
      }
      db.features = featRes.rows.map((r) => {
        const f = r.data;
        syncedFeatures.set(f.id, featureSig(f));
        return f;
      });
    }
    console.log(`[db] connecté à PostgreSQL (Neon) — ${db.projects.length} projet(s), ${db.features.length} élément(s)`);
    return db;
  }

  db = loadLocalDbFile() || structuredClone(EMPTY);
  return db;
}

export function getDb() {
  if (!db) {
    // Secours synchrone uniquement si appelé avant init() en mode fichier
    if (!process.env.DATABASE_URL) {
      for (const dir of [DATA_DIR, UPLOADS_DIR, TILE_CACHE_DIR, REPROJECT_HISTORY_DIR]) {
        fs.mkdirSync(dir, { recursive: true });
      }
      db = loadLocalDbFile() || structuredClone(EMPTY);
    } else {
      throw new Error('Base de données non initialisée');
    }
  }
  return db;
}

async function syncPostgresNow() {
  if (!pool || !db) return;
  const nowMs = Date.now();

  for (const name of SMALL_COLLECTIONS) {
    const raw = JSON.stringify(db[name] || []);
    if (syncedCollections.get(name) === raw) continue;
    await pool.query(
      `INSERT INTO mm_collections (name, data, updated_at)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [name, raw, nowMs],
    );
    syncedCollections.set(name, raw);
  }

  const currentIds = new Set();
  const toUpsert = [];
  for (const f of db.features) {
    currentIds.add(f.id);
    const sig = featureSig(f);
    if (syncedFeatures.get(f.id) !== sig) {
      toUpsert.push({ f, sig });
    }
  }

  const toDelete = [];
  for (const oldId of syncedFeatures.keys()) {
    if (!currentIds.has(oldId)) toDelete.push(oldId);
  }

  if (toDelete.length) {
    await pool.query('DELETE FROM mm_features WHERE id = ANY($1::text[])', [toDelete]);
    for (const oldId of toDelete) syncedFeatures.delete(oldId);
  }

  const CHUNK = 400;
  for (let i = 0; i < toUpsert.length; i += CHUNK) {
    const slice = toUpsert.slice(i, i + CHUNK);
    const ids = slice.map((x) => x.f.id);
    const pids = slice.map((x) => x.f.projectId);
    const lids = slice.map((x) => x.f.layerId);
    const vers = slice.map((x) => Number(x.f.version) || 1);
    const payloads = slice.map((x) => JSON.stringify(x.f));
    const ts = slice.map(() => nowMs);
    await pool.query(
      `INSERT INTO mm_features (id, project_id, layer_id, version, data, updated_at)
       SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::int[], $5::jsonb[], $6::bigint[])
       ON CONFLICT (id) DO UPDATE SET
         project_id = EXCLUDED.project_id,
         layer_id = EXCLUDED.layer_id,
         version = EXCLUDED.version,
         data = EXCLUDED.data,
         updated_at = EXCLUDED.updated_at`,
      [ids, pids, lids, vers, payloads, ts],
    );
    for (const item of slice) syncedFeatures.set(item.f.id, item.sig);
  }
}

function triggerPgSync() {
  if (!pool) return Promise.resolve();
  if (pgSyncInFlight) {
    pgDirty = true;
    return pgSyncInFlight;
  }
  pgSyncInFlight = (async () => {
    try {
      do {
        pgDirty = false;
        await syncPostgresNow();
      } while (pgDirty);
    } catch (e) {
      console.error('[db|pg] échec de synchronisation :', e.message);
      if (!retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          triggerPgSync();
        }, 1500);
      }
    } finally {
      pgSyncInFlight = null;
    }
  })();
  return pgSyncInFlight;
}

export function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (pool) triggerPgSync();
    else flushSync();
  }, 150);
}

export function flushSync() {
  if (!db) return;
  if (pool) {
    triggerPgSync();
    return;
  }
  const tmp = DB_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('[db] échec d\'écriture :', e.message);
  }
}

export async function flushAll() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (!db) return;
  if (pool) {
    await triggerPgSync();
    await pool.end().catch(() => {});
  } else {
    flushSync();
  }
}

// --- Photos (disque local + BYTEA PostgreSQL) ------------------------------

export async function savePhotoBlob(filename, buf, ext) {
  const safeName = path.basename(filename);
  await fs.promises.writeFile(path.join(UPLOADS_DIR, safeName), buf).catch(() => {});
  if (pool) {
    const mime = PHOTO_MIME[String(ext || '').toLowerCase()] || 'application/octet-stream';
    await pool.query(
      `INSERT INTO mm_photo_blobs (filename, mime, data, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (filename) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data`,
      [safeName, mime, buf, Date.now()],
    );
  }
}

export async function loadPhotoBlob(filename) {
  const safeName = path.basename(filename);
  const localPath = path.join(UPLOADS_DIR, safeName);
  try {
    const st = await fs.promises.stat(localPath);
    if (st.isFile()) {
      const ext = path.extname(safeName).slice(1).toLowerCase();
      return { localPath, size: st.size, mime: PHOTO_MIME[ext] || 'application/octet-stream' };
    }
  } catch { /* absent du disque local */ }

  if (!pool) return null;
  const res = await pool.query('SELECT mime, data FROM mm_photo_blobs WHERE filename = $1', [safeName]);
  if (!res.rows.length) return null;
  const row = res.rows[0];
  // Cache sur le disque local pour les requêtes suivantes
  fs.promises.writeFile(localPath, row.data).catch(() => {});
  return { buffer: row.data, mime: row.mime };
}

export async function deletePhotoBlob(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  fs.promises.unlink(path.join(UPLOADS_DIR, safeName)).catch(() => {});
  if (pool) {
    await pool.query('DELETE FROM mm_photo_blobs WHERE filename = $1', [safeName]).catch(() => {});
  }
}

// --- Historique de reprojection ---------------------------------------------

export async function readReprojectHistoryDb(layerId) {
  const safeId = path.basename(String(layerId || ''));
  if (pool) {
    const res = await pool.query('SELECT data FROM mm_reproject_history WHERE layer_id = $1', [safeId]);
    return res.rows.length ? res.rows[0].data : null;
  }
  try {
    const p = path.join(REPROJECT_HISTORY_DIR, `${safeId}.json`);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export async function writeReprojectHistoryDb(layerId, hist) {
  const safeId = path.basename(String(layerId || ''));
  if (pool) {
    await pool.query(
      `INSERT INTO mm_reproject_history (layer_id, data, updated_at)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (layer_id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [safeId, JSON.stringify(hist), Date.now()],
    );
    return;
  }
  fs.mkdirSync(REPROJECT_HISTORY_DIR, { recursive: true });
  const p = path.join(REPROJECT_HISTORY_DIR, `${safeId}.json`);
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(hist));
  fs.renameSync(tmp, p);
}

// Enregistré pour quitter proprement en mode fichier local.
process.on('exit', () => {
  if (!pool && db) flushSync();
});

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
