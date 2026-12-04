// Utilitaires UI : toasts, modales, formatage, mini-constructeur DOM.

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function icon(name, cls = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function toast(message, kind = '', ms = 3200) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const t = el('div', { class: 'toast ' + kind });
  if (kind === 'ok') t.append(icon('check'));
  else if (kind === 'err') t.append(icon('cloud-off'));
  else if (kind === 'warn') t.append(icon('activity'));
  t.append(el('span', { text: message }));
  root.append(t);
  setTimeout(() => {
    t.style.transition = 'opacity .3s, transform .3s';
    t.style.opacity = '0';
    t.style.transform = 'translateY(-6px)';
    setTimeout(() => t.remove(), 320);
  }, ms);
}

// --- Modales --------------------------------------------------------------
let modalOnClose = null;

export function openModal({ title, body, footer, onClose }) {
  const root = document.getElementById('modal-root');
  root.innerHTML = '';
  root.hidden = false;
  const close = () => closeModal();
  const modal = el('div', { class: 'modal', role: 'dialog' },
    el('div', { class: 'modal-head' },
      el('h2', { text: title }),
      el('button', { class: 'icon-btn', onClick: close, title: 'Fermer' }, icon('x')),
    ),
    el('div', { class: 'modal-body' }, body),
    footer ? el('div', { class: 'modal-foot' }, footer) : null,
  );
  root.append(modal);
  root.onclick = (e) => { if (e.target === root) close(); };
  modalOnClose = onClose || null;
  const first = modal.querySelector('input, select, textarea, button.btn-primary');
  if (first) setTimeout(() => first.focus(), 40);
  return { modal, close };
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root || root.hidden) return;
  root.hidden = true;
  root.innerHTML = '';
  root.onclick = null;
  if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
}

export function confirmModal(title, message, { confirmLabel = 'Confirmer', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const { close } = openModal({
      title,
      body: el('p', { class: 'muted', text: message, style: 'font-size:14px;line-height:1.55' }),
      footer: [
        el('button', { class: 'btn btn-ghost', onClick: () => { finish(false); close(); } }, 'Annuler'),
        el('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), onClick: () => { finish(true); close(); } }, confirmLabel),
      ],
      onClose: () => finish(false),
    });
  });
}

// --- Formatage --------------------------------------------------------------

export function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return "à l'instant";
  const m = s / 60;
  if (m < 60) return 'il y a ' + Math.round(m) + ' min';
  const h = m / 60;
  if (h < 24) return 'il y a ' + Math.round(h) + ' h';
  const d = h / 24;
  if (d < 7) return 'il y a ' + Math.round(d) + ' j';
  return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

export function fmtDate(ts) {
  return new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtVal(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Oui' : 'Non';
  return String(v);
}

export function initials(name) {
  return String(name || '?').trim().slice(0, 2).toUpperCase();
}
