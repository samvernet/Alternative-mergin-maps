// Proxy de tuiles cartographiques : mise en cache disque + repli SVG hors ligne.
import fs from 'node:fs';
import path from 'node:path';
import { TILE_CACHE_DIR } from './db.js';

const UPSTREAM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const UA = 'MerginMapsClone/1.0 (educational demo; local)';
const memCache = new Map(); // "z/x/y" -> Buffer
const MEM_MAX = 300;
const inflight = new Map();

function cachePath(z, x, y) {
  return path.join(TILE_CACHE_DIR, String(z), String(x), y + '.png');
}

function fallbackTile(z, x, y) {
  // Tuile SVG de repli : fond neutre + quadrillage, pour rester utilisable hors ligne.
  const seed = (z * 73856093) ^ (x * 19349663) ^ (y * 83492791);
  const hue = Math.abs(seed) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<rect width="256" height="256" fill="hsl(${hue},12%,92%)"/>
<g stroke="hsl(${hue},10%,80%)" stroke-width="1" fill="none">
<path d="M0 64H256M0 128H256M0 192H256M64 0V256M128 0V256M192 0V256"/>
</g>
<g stroke="hsl(${hue},14%,74%)" stroke-width="2" fill="none">
<path d="M0 ${40 + (Math.abs(seed) % 60)} Q128 ${100 + (Math.abs(seed >> 3) % 80)} 256 ${60 + (Math.abs(seed >> 5) % 90)}"/>
<path d="M${30 + (Math.abs(seed >> 7) % 70)} 0 Q${100 + (Math.abs(seed >> 9) % 80)} 128 ${50 + (Math.abs(seed >> 11) % 90)} 256"/>
</g>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

async function fetchUpstream(z, x, y) {
  const url = UPSTREAM.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'image/png' },
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 50 || buf.length > 400000) return null;
    // Vérifie l'en-tête PNG.
    if (!(buf[0] === 0x89 && buf[1] === 0x50)) return null;
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (memCache.has(key)) return memCache.get(key);

  const file = cachePath(z, x, y);
  try {
    const buf = await fs.promises.readFile(file);
    memCache.set(key, buf);
    if (memCache.size > MEM_MAX) memCache.delete(memCache.keys().next().value);
    return buf;
  } catch { /* pas en cache */ }

  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const buf = await fetchUpstream(z, x, y);
    if (!buf) return fallbackTile(z, x, y); // repli non mis en cache
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, buf);
    } catch { /* cache best effort */ }
    memCache.set(key, buf);
    if (memCache.size > MEM_MAX) memCache.delete(memCache.keys().next().value);
    return buf;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export async function handleTile(req, res, z, x, y) {
  z = Number(z); x = Number(x); y = Number(y);
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y) ||
      z < 0 || z > 19 || x < 0 || y < 0 || x > 2 ** z - 1 || y > 2 ** z - 1) {
    res.writeHead(400); res.end(); return;
  }
  try {
    const buf = await loadTile(z, x, y);
    const isSvg = buf[0] === 0x3c; // '<'
    res.writeHead(200, {
      'Content-Type': isSvg ? 'image/svg+xml; charset=utf-8' : 'image/png',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=604800',
    });
    res.end(buf);
  } catch (e) {
    const buf = fallbackTile(z, x, y);
    res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=60' });
    res.end(buf);
  }
}
