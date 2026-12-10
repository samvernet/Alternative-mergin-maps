// Client HTTP : token, erreurs typées, file d'attente hors ligne.

let token = null;

export function setToken(t) { token = t; try { t ? sessionStorage.setItem('mm_token', t) : sessionStorage.removeItem('mm_token'); } catch { /* stockage indisponible */ } }
export function getToken() {
  if (token) return token;
  try { token = sessionStorage.getItem('mm_token'); } catch { token = null; }
  return token;
}
export function clearToken() { setToken(null); }

export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

async function request(method, path, body, raw = false) {
  const headers = {};
  const t = getToken();
  if (t) headers.Authorization = 'Bearer ' + t;
  let payload;
  if (body instanceof ArrayBuffer || body instanceof Blob || body instanceof Uint8Array) {
    payload = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  const ctrl = new AbortController();
  const isHeavy = raw || path.includes('/reproject') || path.includes('/snapshot');
  const timer = setTimeout(() => ctrl.abort(), isHeavy ? 45000 : 15000);
  try {
    res = await fetch(path, { method, headers, body: payload, signal: ctrl.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new ApiError(0, 'Le serveur ne répond pas (délai dépassé). Rechargez la page.');
    throw new ApiError(0, 'Connexion au serveur impossible. Rechargez la page (F5).');
  } finally {
    clearTimeout(timer);
  }
  if (raw) {
    if (!res.ok) {
      let msg = 'Erreur ' + res.status;
      let errData = null;
      try { errData = await res.json(); msg = errData.error || msg; } catch { /* ignore */ }
      throw new ApiError(res.status, msg, errData);
    }
    return res;
  }
  let data = null;
  let text = '';
  try { text = await res.text(); data = text ? JSON.parse(text) : null; } catch { /* corps non JSON */ }
  if (!res.ok) {
    const msg = (data && (data.error || data.message))
      || `Erreur HTTP ${res.status}${text ? ' — ' + text.slice(0, 140) : ''}`;
    throw new ApiError(res.status, msg, data);
  }
  if (data === null && text) {
    throw new ApiError(500, 'Réponse illisible du serveur : ' + text.slice(0, 140));
  }
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  getRaw: (p) => request('GET', p, undefined, true),
  post: (p, b) => request('POST', p, b),
  patch: (p, b) => request('PATCH', p, b),
  del: (p, b) => request('DELETE', p, b),
  postRaw: (p, body) => request('POST', p, body, true),
};
