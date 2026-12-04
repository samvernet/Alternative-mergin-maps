// Point d'entrée : authentification, liste des projets, routage, éditeur.
import { api, setToken, getToken, clearToken } from './api.js';
import { state, openProject, closeProject, startHeartbeat, on, pendingCount } from './store.js';
import { el, toast, openModal, closeModal, confirmModal, initials, timeAgo } from './ui.js';
import { initMap } from './map.js';
import { initDrawing } from './drawing.js';
import { initForm } from './form.js';
import { initEditor, enterEditor } from './editor.js';

const viewAuth = document.getElementById('view-auth');
const viewProjects = document.getElementById('view-projects');
const viewEditor = document.getElementById('view-editor');

let mapReady = false;

// --- Lightbox global -----------------------------------------------------------
window.__mmLightbox = (url) => {
  const lb = document.getElementById('lightbox');
  lb.querySelector('img').src = url;
  lb.hidden = false;
};
document.getElementById('lightbox').addEventListener('click', () => {
  document.getElementById('lightbox').hidden = true;
});

// Capteurs d'erreur : toute exception JS devient un toast visible (jamais de panne silencieuse)
window.addEventListener('error', (e) => toast('Erreur JS : ' + e.message, 'err', 8000));
window.addEventListener('unhandledrejection', (e) => {
  const m = (e.reason && (e.reason.message || String(e.reason))) || 'inconnue';
  toast('Erreur : ' + m, 'err', 8000);
});

// Voyant d'état sur l'écran de connexion (version du code + santé de l'API)
async function updateAuthStatus() {
  const box = document.getElementById('auth-status');
  if (!box) return;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch('/api/health', { signal: ctrl.signal });
    clearTimeout(t);
    if (res.ok) {
      box.textContent = '✓ Serveur connecté · code v4';
      box.style.color = '#a7f3d0';
    } else {
      box.textContent = '⚠ Serveur : HTTP ' + res.status + ' — rechargez la page';
      box.style.color = '#fecaca';
    }
  } catch {
    box.textContent = '⚠ Serveur injoignable — rechargez la page (F5)';
    box.style.color = '#fecaca';
  }
}
updateAuthStatus();

// --- Authentification ------------------------------------------------------------

function selectAuthTab(name) {
  const isLogin = name === 'login';
  document.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.authTab === name));
  document.getElementById('form-login').hidden = !isLogin;
  document.getElementById('form-register').hidden = isLogin;
  document.getElementById('login-error').hidden = true;
  document.getElementById('register-error').hidden = true;
}

function showAuth(prefillUsername) {
  viewAuth.classList.remove('hidden');
  viewProjects.classList.add('hidden');
  viewEditor.classList.add('hidden');
  selectAuthTab('login'); // toujours revenir sur l'onglet Connexion
  if (prefillUsername) {
    const u = document.querySelector('#form-login input[name=username]');
    const p = document.querySelector('#form-login input[name=password]');
    if (u) u.value = prefillUsername;
    if (p) p.value = '';
  }
}

document.querySelectorAll('.auth-tab').forEach((tab) => {
  tab.addEventListener('click', () => selectAuthTab(tab.dataset.authTab));
});

function authError(id, msg) {
  const box = document.getElementById(id);
  box.textContent = msg;
  box.hidden = false;
}

// Bascule VISUELLE immédiate après auth — même si la suite échoue, on quitte l'écran login.
async function afterAuth(r, welcomeMsg) {
  if (!r || !r.token || !r.user) {
    throw new Error('Réponse invalide du serveur (token absent). Vérifiez le réseau puis réessayez.');
  }
  setToken(r.token);
  state.user = r.user;
  viewAuth.classList.add('hidden');
  viewProjects.classList.remove('hidden');
  viewEditor.classList.add('hidden');
  document.getElementById('user-name').textContent = state.user.username;
  const av = document.getElementById('user-avatar');
  av.textContent = initials(state.user.username);
  av.style.background = state.user.color || '#0d9488';
  try {
    await loadProjects();
  } catch (e) {
    toast('Projets : ' + e.message, 'err', 6000);
  }
  if (welcomeMsg) toast(welcomeMsg, 'ok', 4500);
}

document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const btn = e.target.querySelector('button[type=submit]');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Connexion…';
  try {
    const r = await api.post('/api/auth/login', { username: fd.get('username'), password: fd.get('password') });
    await afterAuth(r, 'Bienvenue, ' + (r.user ? r.user.username : '') + ' !');
  } catch (err) {
    authError('login-error', 'Échec de connexion : ' + (err.message || err));
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

document.getElementById('form-register').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  if (fd.get('password') !== fd.get('password2')) {
    authError('register-error', 'Les mots de passe ne correspondent pas.');
    return;
  }
  const btn = e.target.querySelector('button[type=submit]');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Création…';
  try {
    const r = await api.post('/api/auth/register', { username: fd.get('username'), password: fd.get('password') });
    await afterAuth(r, 'Compte créé — bon terrain !');
  } catch (err) {
    authError('register-error', 'Échec d\'inscription : ' + (err.message || err));
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  const who = state.user ? state.user.username : '';
  try { await api.post('/api/auth/logout'); } catch { /* ignore */ }
  clearToken();
  state.user = null;
  closeProject();
  location.hash = '#/';
  showAuth(who);
});

// --- Projets ---------------------------------------------------------------------

async function showProjects() {
  viewAuth.classList.add('hidden');
  viewEditor.classList.add('hidden');
  viewProjects.classList.remove('hidden');
  document.getElementById('user-name').textContent = state.user.username;
  const av = document.getElementById('user-avatar');
  av.textContent = initials(state.user.username);
  av.style.background = state.user.color || '#0d9488';
  await loadProjects();
}

async function loadProjects() {
  const grid = document.getElementById('project-grid');
  const empty = document.getElementById('projects-empty');
  const count = document.getElementById('projects-count');
  try {
    const r = await api.get('/api/projects');
    grid.innerHTML = '';
    empty.classList.toggle('hidden', r.projects.length > 0);
    count.textContent = r.projects.length
      ? `${r.projects.length} projet${r.projects.length > 1 ? 's' : ''} — cliquez pour ouvrir`
      : 'Aucun projet pour l\'instant';
    for (const p of r.projects) {
      const card = el('article', { class: 'project-card', role: 'button', tabindex: '0' },
        el('span', { class: 'role-pill ' + p.role, text: p.role === 'owner' ? 'Propriétaire' : p.role === 'editor' ? 'Éditeur' : 'Lecteur' }),
        el('h3', { text: p.name }),
        el('p', { class: 'desc', text: p.description || 'Aucune description.' }),
        el('div', { class: 'project-stats' },
          el('span', {}, el('b', { text: p.layerCount }), ' couche(s)'),
          el('span', {}, el('b', { text: p.featureCount }), ' élément(s)'),
        ),
        el('div', { class: 'project-foot' },
          el('div', { class: 'avatars' },
            ...p.members.slice(0, 4).map((m) => el('span', {
              class: 'avatar', style: `background:${m.color || '#0d9488'}`, title: m.username, text: initials(m.username),
            })),
          ),
          el('span', { class: 'updated', text: 'maj ' + timeAgo(p.updatedAt) }),
        ),
      );
      const open = () => { location.hash = '#/p/' + p.id; };
      card.addEventListener('click', open);
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      grid.append(card);
    }
  } catch (e) {
    if (e.status === 401) { showAuth(); return; }
    toast(e.message, 'err');
  }
}

function newProjectModal() {
  const nameIn = el('input', { type: 'text', placeholder: 'ex. Inventaire floraire 2026', maxlength: 80 });
  const descIn = el('textarea', { placeholder: 'Objectif du projet, zone, équipe…', maxlength: 300 });
  openModal({
    title: 'Nouveau projet',
    body: [
      el('label', { class: 'field' }, el('span', { text: 'Nom du projet' }), nameIn),
      el('label', { class: 'field' }, el('span', { text: 'Description (optionnel)' }), descIn),
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Annuler'),
      el('button', {
        class: 'btn btn-primary',
        onClick: async () => {
          const name = nameIn.value.trim();
          if (!name) { toast('Donnez un nom au projet', 'warn'); return; }
          try {
            const r = await api.post('/api/projects', { name, description: descIn.value });
            closeModal();
            location.hash = '#/p/' + r.project.id;
          } catch (e) { toast(e.message, 'err'); }
        },
      }, 'Créer'),
    ],
  });
}

function joinProjectModal() {
  const codeIn = el('input', { type: 'text', placeholder: 'ex. K3M9P2', maxlength: 8, style: 'text-transform:uppercase' });
  openModal({
    title: 'Rejoindre un projet',
    body: [
      el('p', { class: 'muted', style: 'font-size:13.5px;margin-bottom:14px', text: 'Demandez le code d\'invitation à un propriétaire du projet.' }),
      el('label', { class: 'field' }, el('span', { text: 'Code d\'invitation' }), codeIn),
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Annuler'),
      el('button', {
        class: 'btn btn-primary',
        onClick: async () => {
          try {
            const r = await api.post('/api/projects/join', { inviteCode: codeIn.value.trim() });
            closeModal();
            toast(`Bienvenue dans « ${r.name} »`, 'ok');
            location.hash = '#/p/' + r.projectId;
          } catch (e) { toast(e.message, 'err'); }
        },
      }, 'Rejoindre'),
    ],
  });
}

async function createDemo() {
  try {
    const r = await api.post('/api/demo');
    toast('Projet d\'exemple créé', 'ok');
    location.hash = '#/p/' + r.projectId;
  } catch (e) { toast(e.message, 'err'); }
}

document.getElementById('btn-new-project').addEventListener('click', newProjectModal);
document.getElementById('btn-new-project-empty').addEventListener('click', newProjectModal);
document.getElementById('btn-join').addEventListener('click', joinProjectModal);
document.getElementById('btn-demo').addEventListener('click', createDemo);
document.getElementById('btn-demo-empty').addEventListener('click', createDemo);

// --- Routage ----------------------------------------------------------------------

async function route() {
  const hash = location.hash || '#/';
  if (!getToken()) { showAuth(); return; }
  if (!state.user) {
    try {
      const r = await api.get('/api/auth/me');
      state.user = r.user;
    } catch {
      clearToken();
      showAuth();
      return;
    }
  }
  const m = hash.match(/^#\/p\/(.+)$/);
  if (m) {
    await enterEditorView(m[1]);
  } else {
    closeProject();
    currentProjectId = null;
    await showProjects();
  }
}

let currentProjectId = null;
async function enterEditorView(projectId) {
  viewAuth.classList.add('hidden');
  viewProjects.classList.add('hidden');
  viewEditor.classList.remove('hidden');

  if (!mapReady) {
    initMap('map');
    initDrawing();
    initForm();
    initEditor();
    mapReady = true;
    setTimeout(() => window.__mmMapView && window.__mmMapView.invalidateSize(), 60);
  }

  // Nouveau projet ou même projet
  if (currentProjectId !== projectId) {
    currentProjectId = projectId;
    openProject({ id: projectId, name: '…' }, 'editor');
    startHeartbeat();
    enterEditor();
    // Récupère le rôle exact après snapshot (loadSnapshot le met à jour)
    setTimeout(() => window.__mmMapView && window.__mmMapView.invalidateSize(), 120);
  }
}

// Rafraîchissement carte depuis le panneau couches
window.__mmRefreshMap = () => {
  import('./map.js').then((m) => {
    // force un re-sync via un événement layers
    import('./store.js').then((s) => s.emit('layers'));
    void m;
  });
};
window.__mmDrawingSync = () => {
  import('./store.js').then((s) => s.emit('tool', s.state.tool));
};

// Met à jour le compteur "en attente" de la pill de sync
on('sync', () => {
  state.pending = pendingCount();
  // l'éditeur écoute déjà 'sync' pour renderSync
});

window.addEventListener('hashchange', route);
route();
