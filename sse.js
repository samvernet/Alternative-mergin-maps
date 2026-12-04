// Diffusion temps réel (Server-Sent Events) + présence des connectés.
import { getDb, scheduleSave } from './db.js';

const channels = new Map(); // projectId -> Set<res>
const presence = new Map(); // projectId -> Map<userId, {username, color, lat, lng, at}>

export function subscribe(projectId, res) {
  if (!channels.has(projectId)) channels.set(projectId, new Set());
  channels.get(projectId).add(res);
  res.on('close', () => {
    const set = channels.get(projectId);
    if (set) {
      set.delete(res);
      if (!set.size) channels.delete(projectId);
    }
  });
}

export function broadcast(projectId, type, payload, actorId = null) {
  const set = channels.get(projectId);
  if (!set || !set.size) return;
  const frame = `event: ${type}\ndata: ${JSON.stringify({ type, payload, actorId, at: Date.now() })}\n\n`;
  for (const res of set) {
    try {
      res.write(frame);
    } catch { /* client parti */ }
  }
}

// --- Présence ---------------------------------------------------------------

export function setPresence(projectId, userId, info) {
  if (!presence.has(projectId)) presence.set(projectId, new Map());
  const m = presence.get(projectId);
  const prev = m.get(userId);
  const entry = { ...info, userId, at: Date.now() };
  m.set(userId, entry);
  if (!prev) broadcast(projectId, 'presence', { join: true, user: entry });
  else broadcast(projectId, 'presence', { join: false, user: entry });
}

export function dropPresence(projectId, userId) {
  const m = presence.get(projectId);
  if (!m || !m.has(userId)) return;
  const u = m.get(userId);
  m.delete(userId);
  if (!m.size) presence.delete(projectId);
  broadcast(projectId, 'presence', { leave: true, user: u });
}

export function presenceOf(projectId) {
  const m = presence.get(projectId);
  return m ? [...m.values()] : [];
}

// Nettoyage périodique des présences gelées (> 45 s sans battement).
setInterval(() => {
  const t = Date.now();
  for (const [pid, m] of presence) {
    for (const [uid, e] of m) {
      if (t - e.at > 45000) dropPresence(pid, uid);
    }
  }
}, 20000);

export function sseHeaders() {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
}

export function touch() { scheduleSave(); }
