// Utilitaires partagés : IDs, temps, réponses HTTP, corps de requête.
import crypto from 'node:crypto';

export function id(prefix = '') {
  return (prefix ? prefix + '_' : '') + crypto.randomBytes(9).toString('base64url');
}

export function token() {
  return crypto.randomBytes(32).toString('hex');
}

export function now() {
  return Date.now();
}

export function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function err(res, status, message) {
  json(res, status, { error: message });
}

export function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Corps de requête trop volumineux'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readJson(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON invalide'), { status: 400 });
  }
}

export function sanitizeFilename(name) {
  const base = String(name || 'photo').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
  return base.includes('.') ? base : base + '.jpg';
}

export function extFromBuffer(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buf.length > 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  return null;
}

// Chemin sûr contre les traversées de répertoire.
export function safeJoin(root, rel) {
  const path = new URL(rel, 'file:///');
  const decoded = decodeURIComponent(path.pathname);
  const full = root.replace(/\/+$/, '') + decoded;
  const norm = full.replace(/\/+/g, '/');
  if (!norm.startsWith(root.replace(/\/+$/, ''))) return null;
  if (norm.includes('..')) return null;
  return norm;
}
