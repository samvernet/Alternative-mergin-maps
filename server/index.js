// Serveur HTTP : statique, API, tuiles, uploads. Zéro dépendance.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { init, ROOT, flushAll, isPostgres, loadPhotoBlob } from './lib/db.js';
import { matchRoute } from './lib/api.js';
import { handleTile } from './lib/tiles.js';
import { err } from './lib/util.js';

await init();

// Le serveur ne doit JAMAIS mourir d'une erreur isolée (démo interactive).
process.on('uncaughtException', (e) => console.error('[fatal|uncaught]', e && e.stack || e));
process.on('unhandledRejection', (e) => console.error('[fatal|rejection]', e && e.stack || e));

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

function sendFile(res, file, cache = false) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) { notFound(res); return; }
    try {
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': cache ? 'public, max-age=3600' : 'no-cache',
      });
      const stream = fs.createReadStream(file);
      stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      res.on('error', () => { try { stream.destroy(); } catch { /* ignore */ } });
      stream.pipe(res);
    } catch { try { res.destroy(); } catch { /* ignore */ } }
  });
}

function notFound(res) {
  try {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  } catch { /* socket déjà fermé */ }
}

function serverError(res) {
  try { err(res, 500, 'Erreur serveur'); } catch { /* socket déjà fermé */ }
}

const server = http.createServer(async (req, res) => {
  // Les erreurs de socket client (déconnexion, onglet fermé) ne doivent pas tuer le processus.
  req.on('error', () => {});
  res.on('error', () => {});
  // En-têtes de base (origine du proxy de prévisualisation acceptée).
  try { res.setHeader('X-Content-Type-Options', 'nosniff'); } catch { return; }
  const cors = {
    'Access-Control-Allow-Origin': req.headers.origin || '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Credentials': 'true',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400); res.end(); return;
  }

  try {
    // Tuiles cartographiques
    const tile = /^\/tiles\/(\d+)\/(\d+)\/(\d+)\.(png|svg)$/.exec(pathname);
    if (tile && req.method === 'GET') {
      await handleTile(req, res, tile[1], tile[2], tile[3]);
      return;
    }

    // Photos uploadées (disque cache ou PostgreSQL)
    if (pathname.startsWith('/uploads/') && req.method === 'GET') {
      const name = path.basename(pathname);
      if (!/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp|gif)$/.test(name)) { notFound(res); return; }
      const blob = await loadPhotoBlob(name);
      if (!blob) { notFound(res); return; }
      if (blob.localPath) {
        sendFile(res, blob.localPath, true);
      } else {
        res.writeHead(200, {
          'Content-Type': blob.mime,
          'Content-Length': blob.buffer.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(blob.buffer);
      }
      return;
    }

    // API
    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, storage: isPostgres() ? 'postgres' : 'file', at: Date.now() }));
      return;
    }
    if (pathname.startsWith('/api/')) {
      const m = matchRoute(req.method, pathname);
      if (!m) { err(res, 404, 'Route inconnue : ' + req.method + ' ' + pathname); return; }
      await m.handler(req, res, m.params);
      return;
    }

    // Statique
    if (req.method === 'GET' || req.method === 'HEAD') {
      let rel = pathname === '/' ? '/index.html' : pathname;
      const file = path.normalize(path.join(PUBLIC_DIR, rel));
      if (!file.startsWith(PUBLIC_DIR)) { notFound(res); return; }
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const isVendor = file.includes(`${path.sep}vendor${path.sep}`);
        sendFile(res, file, isVendor);
        return;
      }
      // SPA : toute autre route renvoie index.html
      sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
      return;
    }

    notFound(res);
  } catch (e) {
    console.error('[server]', e);
    if (!res.headersSent) serverError(res);
    else try { res.end(); } catch { /* rien */ }
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mergin Maps Clone — http://localhost:${PORT}`);
});

async function shutdown() {
  await flushAll();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
