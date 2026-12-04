// Éditeur de projet : topbar, panneaux couches/activité, partage, paramètres.
import {
  state, on, layerById, featuresOfLayer, canEdit, activeLayer,
  createLayer, updateLayer, deleteLayer, loadSnapshot, closeProject,
} from './store.js';
import { api } from './api.js';
import { el, icon, esc, timeAgo, toast, openModal, closeModal, confirmModal, initials } from './ui.js';

let projectNameEl, roleBadge, presenceEl, syncPill, syncLabel;
let layerList, layersEmpty, activeHint, activityList, activityEmpty;
let sidePanel;

const PALETTE = ['#0d9488', '#2563eb', '#db2777', '#ea580c', '#7c3aed', '#059669', '#d97706', '#dc2626', '#0f172a', '#0891b2'];
const GEO_LABEL = { point: 'Point', line: 'Ligne', polygon: 'Polygone' };
const GEO_ICON = { point: 'point', line: 'line', polygon: 'poly' };

export function initEditor() {
  projectNameEl = document.getElementById('editor-project-name');
  roleBadge = document.getElementById('editor-role-badge');
  presenceEl = document.getElementById('presence');
  syncPill = document.getElementById('sync-pill');
  syncLabel = document.getElementById('sync-label');
  layerList = document.getElementById('layer-list');
  layersEmpty = document.getElementById('layers-empty');
  activeHint = document.getElementById('active-layer-hint');
  activityList = document.getElementById('activity-list');
  activityEmpty = document.getElementById('activity-empty');
  sidePanel = document.getElementById('side-panel');

  document.getElementById('btn-back').addEventListener('click', async () => {
    closeProject();
    location.hash = '#/';
    location.reload(); // rechargement simple pour repartir d'un état propre
  });

  // Onglets de panneau
  document.querySelectorAll('.panel-tab[data-panel]').forEach((tab) => {
    tab.addEventListener('click', () => showPanel(tab.dataset.panel));
  });
  document.getElementById('panel-toggle').addEventListener('click', () => {
    sidePanel.classList.add('collapsed');
    document.getElementById('panel-fab').classList.add('open');
  });
  document.getElementById('panel-fab').addEventListener('click', () => {
    sidePanel.classList.remove('collapsed');
    document.getElementById('panel-fab').classList.remove('open');
  });

  document.getElementById('btn-add-layer').addEventListener('click', () => layerModal(null));
  document.getElementById('btn-share').addEventListener('click', shareModal);
  document.getElementById('menu-activity-mobile').addEventListener('click', () => {
    showPanel('activity');
    document.getElementById('project-menu').hidden = true;
  });
  document.getElementById('btn-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    const m = document.getElementById('project-menu');
    m.hidden = !m.hidden;
  });
  document.addEventListener('click', () => { document.getElementById('project-menu').hidden = true; });
  document.getElementById('project-menu').addEventListener('click', (e) => e.stopPropagation());

  document.getElementById('menu-settings').addEventListener('click', () => {
    document.getElementById('project-menu').hidden = true;
    settingsModal();
  });
  document.getElementById('menu-delete').addEventListener('click', async () => {
    document.getElementById('project-menu').hidden = true;
    if (state.role !== 'owner') { toast('Seul le propriétaire peut supprimer le projet', 'err'); return; }
    const ok = await confirmModal('Supprimer le projet ?', `« ${state.project.name} » et toutes ses données seront définitivement supprimés.`, { confirmLabel: 'Tout supprimer', danger: true });
    if (!ok) return;
    await api.del(`/api/projects/${state.project.id}`);
    toast('Projet supprimé', 'ok');
    location.hash = '#/';
    setTimeout(() => location.reload(), 400);
  });

  on('project', renderTopbar);
  on('snapshot', () => { renderTopbar(); renderLayers(); renderActivity(); renderPresence(); renderSync(); });
  on('layers', renderLayers);
  on('features', renderLayers); // compteurs de features à jour en direct
  on('activity', renderActivity);
  on('presence', renderPresence);
  on('collaborators', renderShareIfOpen);
  on('sync', renderSync);
  on('online', renderSync);
  on('sse', renderSync);
}

export function enterEditor() {
  renderTopbar();
  renderLayers();
  renderActivity();
  renderPresence();
  renderSync();
  showPanel('layers');
  if (window.innerWidth <= 720) {
    sidePanel.classList.add('collapsed');
    document.getElementById('panel-fab').classList.add('open');
  }
  loadSnapshot().catch((e) => {
    toast(e.message || 'Impossible de charger le projet', 'err');
    if (e.status === 401 || e.status === 403 || e.status === 404) {
      setTimeout(() => { location.hash = '#/'; }, 900);
    }
  });
}

function showPanel(name) {
  document.querySelectorAll('.panel-tab[data-panel]').forEach((t) => t.classList.toggle('active', t.dataset.panel === name));
  document.getElementById('panel-layers').classList.toggle('hidden', name !== 'layers');
  document.getElementById('panel-activity').classList.toggle('hidden', name !== 'activity');
  sidePanel.classList.remove('collapsed');
  document.getElementById('panel-fab').classList.remove('open');
  // Ferme un éventuel formulaire ouvert en rouvrant les onglets
  const ff = document.getElementById('feature-form');
  if (!ff.classList.contains('hidden') && !name) return;
}

// --- Topbar -------------------------------------------------------------------

function renderTopbar() {
  if (!state.project) return;
  projectNameEl.textContent = state.project.name;
  roleBadge.hidden = false;
  roleBadge.textContent = state.role === 'owner' ? 'Propriétaire' : state.role === 'editor' ? 'Éditeur' : 'Lecteur';
  const del = document.getElementById('menu-delete');
  del.style.display = state.role === 'owner' ? '' : 'none';
  document.getElementById('menu-settings').style.display = state.role === 'owner' ? '' : 'none';
}

function renderPresence() {
  presenceEl.innerHTML = '';
  const others = state.presence.filter((p) => !state.user || p.userId !== state.user.id);
  const me = state.presence.find((p) => state.user && p.userId === state.user.id);
  const list = me ? [me, ...others] : others;
  for (const p of list.slice(0, 5)) {
    const a = el('span', {
      class: 'avatar',
      style: `background:${esc(p.color || '#0d9488')}`,
      title: (p.userId === me?.userId ? 'Vous · ' : '') + p.username,
      text: initials(p.username),
    });
    presenceEl.append(a);
  }
  if (others.length) presenceEl.title = `${others.length} collaborateur(s) en ligne : ${others.map((p) => p.username).join(', ')}`;
  else presenceEl.title = 'Personne d\'autre en ligne pour l\'instant';
}

function renderSync() {
  if (!state.project) return;
  const pending = state.pending || 0;
  if (!state.online || !state.sseConnected) {
    syncPill.dataset.state = 'offline';
    syncLabel.textContent = 'Hors ligne';
    syncPill.title = 'Connexion au serveur perdue — les modifications seront envoyées au retour du réseau';
  } else if (pending > 0) {
    syncPill.dataset.state = 'syncing';
    syncLabel.textContent = `${pending} en attente`;
    syncPill.title = 'Synchronisation des modifications…';
  } else {
    syncPill.dataset.state = 'synced';
    syncLabel.textContent = 'Synchronisé';
    syncPill.title = 'Toutes les modifications sont envoyées';
  }
}

// --- Couches ------------------------------------------------------------------

function renderLayers() {
  if (!layerList) return;
  layerList.innerHTML = '';
  layersEmpty.classList.toggle('hidden', state.layers.length > 0);
  const active = activeLayer();

  for (const l of state.layers) {
    const hidden = state.hidden.has(l.id);
    const count = featuresOfLayer(l.id).length;
    const item = el('div', { class: 'layer-item' + (state.activeLayerId === l.id ? ' active' : '') + (hidden ? ' dim' : '') },
      el('div', { class: 'li-top' },
        el('span', { class: 'layer-swatch', style: `background:${esc(l.style?.color || '#0d9488')}` }),
        el('span', { class: 'layer-name', text: l.name, title: l.name }),
        el('span', { class: 'layer-count', text: count }),
        el('div', { class: 'layer-actions' },
          el('button', {
            class: 'icon-btn', title: hidden ? 'Afficher' : 'Masquer',
            onClick: (e) => {
              e.stopPropagation();
              hidden ? state.hidden.delete(l.id) : state.hidden.add(l.id);
              renderLayers();
              window.__mmRefreshMap && window.__mmRefreshMap();
            },
          }, icon(hidden ? 'eye-off' : 'eye')),
          canEdit() ? el('button', {
            class: 'icon-btn', title: 'Modifier la couche',
            onClick: (e) => { e.stopPropagation(); layerModal(l); },
          }, icon('edit')) : null,
          canEdit() ? el('button', {
            class: 'icon-btn', title: 'Supprimer la couche',
            onClick: async (e) => {
              e.stopPropagation();
              const n = featuresOfLayer(l.id).length;
              const ok = await confirmModal('Supprimer la couche ?', `« ${l.name} »${n ? ` et ses ${n} élément(s)` : ''} seront supprimés.`, { confirmLabel: 'Supprimer', danger: true });
              if (ok) { await deleteLayer(l.id); toast('Couche supprimée', 'ok'); }
            },
          }, icon('trash')) : null,
        ),
      ),
      el('div', { class: 'li-bottom' },
        el('span', { class: 'geo-badge' }, icon(GEO_ICON[l.geometry]), GEO_LABEL[l.geometry]),
        el('span', { class: 'geo-badge', text: `${l.fields.length} champ(s)` }),
      ),
    );
    item.addEventListener('click', () => {
      if (state.activeLayerId === l.id) return;
      state.activeLayerId = l.id;
      renderLayers();
      window.__mmDrawingSync && window.__mmDrawingSync();
    });
    layerList.append(item);
  }

  if (active && canEdit()) {
    activeHint.innerHTML = '';
    activeHint.append(
      icon('pin'),
      document.createTextNode(` Cible : ${active.name} — un ${GEO_LABEL[active.geometry].toLowerCase()} sera ajouté à cette couche.`),
    );
    activeHint.style.display = '';
  } else {
    activeHint.innerHTML = '';
    if (!active && canEdit()) activeHint.innerHTML = 'Créez une couche pour commencer la collecte.';
  }
  const addBtn = document.getElementById('btn-add-layer');
  if (addBtn) addBtn.style.display = canEdit() ? '' : 'none';
}

// --- Activité ------------------------------------------------------------------

const ACT_ICONS = {
  'project:created': 'folder', 'layer:created': 'layers', 'layer:updated': 'edit', 'layer:deleted': 'trash',
  'feature:created': 'point', 'feature:updated': 'edit', 'feature:deleted': 'trash',
  'photo:added': 'camera', 'photo:removed': 'trash',
  'member:added': 'users', 'member:removed': 'users', 'member:joined': 'users', 'member:left': 'users',
};

function renderActivity() {
  activityList.innerHTML = '';
  activityEmpty.classList.toggle('hidden', state.activity.length > 0);
  for (const a of state.activity.slice(0, 80)) {
    activityList.append(el('div', { class: 'activity-item' },
      el('span', { class: 'activity-dot', style: `background:${dotColor(a)}`, text: initials(a.username) }),
      el('div', {},
        el('div', { class: 'activity-text', html: describeActivity(a) }),
        el('div', { class: 'activity-time', text: timeAgo(a.at) }),
      ),
    ));
  }
}

function dotColor(a) {
  const u = state.collaborators.find((c) => c.username === a.username);
  return u?.color || '#0d9488';
}

function describeActivity(a) {
  const who = `<b>${esc(a.username)}</b>`;
  const label = a.label ? ` « ${esc(a.label)} »` : '';
  switch (a.action) {
    case 'project:created': return `${who} a créé le projet${label}`;
    case 'layer:created': return `${who} a créé la couche${label}`;
    case 'layer:updated': return `${who} a modifié la couche${label}`;
    case 'layer:deleted': return `${who} a supprimé la couche${label}`;
    case 'feature:created': return `${who} a ajouté un élément dans${label}`;
    case 'feature:updated': return `${who} a modifié un élément de${label}`;
    case 'feature:deleted': return `${who} a supprimé un élément de${label}`;
    case 'photo:added': return `${who} a ajouté une photo dans${label}`;
    case 'photo:removed': return `${who} a retiré une photo de${label}`;
    case 'member:added': return `${who} a invité ${esc(a.label || '')}`;
    case 'member:joined': return `${who} a rejoint le projet`;
    case 'member:removed': return `${who} a retiré ${esc(a.label || '')}`;
    case 'member:left': return `${who} a quitté le projet`;
    default: return `${who} a effectué une action${label}`;
  }
}

// --- Modale couche -------------------------------------------------------------

function layerModal(existing) {
  const isEdit = !!existing;
  let geometry = existing?.geometry || 'point';
  let color = existing?.style?.color || PALETTE[0];
  let fields = existing ? existing.fields.map((f) => ({ ...f, options: f.options ? [...f.options] : undefined })) : [
    { id: 'nom', label: 'Nom', type: 'text', required: true },
  ];

  const geoRow = el('div', { class: 'geo-choice' },
    ...['point', 'line', 'polygon'].map((g) => el('button', {
      class: 'geo-opt' + (g === geometry ? ' active' : ''),
      type: 'button',
      onClick: (e) => {
        geometry = g;
        geoRow.querySelectorAll('.geo-opt').forEach((b) => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
      },
    }, icon(GEO_ICON[g]), GEO_LABEL[g])),
  );
  if (isEdit) geoRow.style.opacity = '.55', geoRow.style.pointerEvents = 'none';

  const colorRow = el('div', { class: 'color-row' },
    ...PALETTE.map((c) => el('button', {
      class: 'color-dot' + (c === color ? ' active' : ''),
      type: 'button', style: `background:${c}`, title: c,
      onClick: (e) => {
        color = c;
        colorRow.querySelectorAll('.color-dot').forEach((b) => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
      },
    })),
  );

  const fieldsBox = el('div', { class: 'field-editor' });
  const TYPE_OPTS = [['text', 'Texte'], ['longtext', 'Texte long'], ['number', 'Nombre'], ['date', 'Date'], ['choice', 'Liste'], ['boolean', 'Oui/Non']];

  function renderFields() {
    fieldsBox.innerHTML = '';
    fields.forEach((f, i) => {
      const row = el('div', { class: 'fe-row' });
      const nameIn = el('input', { type: 'text', value: f.label, placeholder: 'Nom du champ' });
      nameIn.addEventListener('input', () => { f.label = nameIn.value; });
      const typeSel = el('select', {}, ...TYPE_OPTS.map(([v, t]) => el('option', { value: v, text: t, selected: f.type === v })));
      typeSel.addEventListener('change', () => {
        f.type = typeSel.value;
        if (f.type === 'choice' && !f.options) f.options = ['Option 1', 'Option 2'];
        if (f.type !== 'choice') delete f.options;
        renderFields();
      });
      const del = el('button', { class: 'icon-btn', type: 'button', title: 'Supprimer' }, icon('trash'));
      del.addEventListener('click', () => { fields.splice(i, 1); renderFields(); });
      row.append(nameIn, typeSel, del);
      if (f.type === 'choice') {
        const optBox = el('div', { class: 'fe-options' });
        (f.options || []).forEach((o, oi) => {
          const oi_ = el('input', { type: 'text', value: o, placeholder: `Option ${oi + 1}` });
          oi_.addEventListener('input', () => { f.options[oi] = oi_.value; });
          const rm = el('button', { class: 'icon-btn', type: 'button', title: 'Retirer' }, icon('x'));
          rm.addEventListener('click', () => { f.options.splice(oi, 1); renderFields(); });
          optBox.append(el('div', { class: 'fe-row', style: 'grid-template-columns:1fr 30px' }, oi_, rm));
        });
        const addOpt = el('button', { class: 'btn btn-mini btn-ghost fe-add', type: 'button' }, '+ Option');
        addOpt.addEventListener('click', () => { f.options.push(''); renderFields(); });
        optBox.append(addOpt);
        row.append(optBox);
      }
      fieldsBox.append(row);
    });
    if (!fields.length) fieldsBox.append(el('p', { class: 'muted small', text: 'Aucun champ — l\'élément n\'aura que sa géométrie.' }));
  }
  renderFields();

  const addField = el('button', { class: 'btn btn-mini btn-soft', type: 'button' }, icon('plus'), ' Champ');
  addField.addEventListener('click', () => {
    fields.push({ id: 'c' + Math.random().toString(36).slice(2, 8), label: '', type: 'text' });
    renderFields();
  });

  const nameIn = el('input', { type: 'text', value: existing?.name || '', placeholder: 'ex. Points d\'intérêt', maxlength: 60 });
  const colorWrap = colorRow;
  void colorWrap;

  openModal({
    title: isEdit ? 'Modifier la couche' : 'Nouvelle couche',
    body: [
      el('label', { class: 'field' }, el('span', { text: 'Nom de la couche' }), nameIn),
      el('div', { class: 'field' }, el('span', { text: 'Type de géométrie' }), geoRow),
      el('div', { class: 'field' }, el('span', { text: 'Couleur' }), colorRow),
      el('div', { class: 'field' },
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px' },
          el('span', { text: 'Champs du formulaire', style: 'font-size:12.5px;font-weight:600;color:var(--ink-soft)' }),
          addField,
        ),
        fieldsBox,
      ),
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Annuler'),
      el('button', {
        class: 'btn btn-primary',
        onClick: async () => {
          const name = nameIn.value.trim() || 'Nouvelle couche';
          const cleanFields = fields
            .filter((f) => f.label.trim())
            .map((f) => ({
              id: f.id, label: f.label.trim(), type: f.type,
              required: !!f.required,
              ...(f.type === 'choice' ? { options: (f.options || []).map((o) => o.trim()).filter(Boolean) } : {}),
            }))
            .filter((f) => f.type !== 'choice' || f.options.length);
          try {
            if (isEdit) {
              await updateLayer(existing.id, { name, style: { color, ...(existing.geometry === 'point' ? { radius: existing.style?.radius } : { weight: existing.style?.weight, fillOpacity: existing.style?.fillOpacity }) }, fields: cleanFields });
              toast('Couche mise à jour', 'ok');
            } else {
              await createLayer({
                name, geometry,
                style: geometry === 'point' ? { color, radius: 9 } : { color, weight: 3, fillOpacity: 0.18 },
                fields: cleanFields,
              });
              toast('Couche créée', 'ok');
            }
            closeModal();
          } catch (e) {
            toast(e.message || 'Erreur', 'err');
          }
        },
      }, isEdit ? 'Enregistrer' : 'Créer la couche'),
    ],
  });
}

// --- Partage ---------------------------------------------------------------------

let shareOpen = false;
function renderShareIfOpen() { if (shareOpen) shareModal(true); }

function shareModal(keepOpen = false) {
  if (!keepOpen) shareOpen = true;
  const code = state.project.inviteCode || '—';
  const owner = state.collaborators.find((c) => c.role === 'owner');
  const rows = state.collaborators.map((c) => el('div', { class: 'member-row' },
    el('span', { class: 'avatar', style: `background:${esc(c.color || '#0d9488')}`, text: initials(c.username) }),
    el('span', { class: 'member-name', text: c.username + (state.user && c.username === state.user.username ? ' (vous)' : '') }),
    el('span', { class: 'member-role ' + c.role, text: c.role === 'owner' ? 'Propriétaire' : c.role === 'editor' ? 'Éditeur' : 'Lecteur' }),
    state.role === 'owner' && c.role !== 'owner' ? el('button', {
      class: 'icon-btn', title: 'Retirer',
      onClick: async () => {
        await api.del(`/api/projects/${state.project.id}/collaborators/${c.id}`);
        toast(`${c.username} retiré du projet`, 'ok');
      },
    }, icon('trash')) : null,
  ));

  const userIn = el('input', { type: 'text', placeholder: 'Pseudo de l\'utilisateur', maxlength: 20 });
  const roleSel = el('select', {},
    el('option', { value: 'editor', text: 'Éditeur' }),
    el('option', { value: 'viewer', text: 'Lecteur' }),
  );

  const joinIn = el('input', { type: 'text', placeholder: 'CODE-EXEMPLE', maxlength: 8, style: 'text-transform:uppercase' });

  const body = el('div', {},
    state.role === 'owner' ? el('div', {},
      el('div', { class: 'field' },
        el('span', { text: 'Code d\'invitation' }),
        el('div', { class: 'invite-box' },
          el('span', { class: 'invite-code', text: code }),
          el('button', {
            class: 'btn btn-mini btn-white',
            onClick: () => {
              navigator.clipboard?.writeText(code).then(() => toast('Code copié', 'ok')).catch(() => toast('Copie impossible : ' + code, 'warn'));
            },
          }, icon('copy'), ' Copier'),
        ),
      ),
      el('div', { class: 'field' },
        el('span', { text: 'Inviter un collaborateur' }),
        el('div', { class: 'add-member' },
          userIn, roleSel,
          el('button', {
            class: 'btn btn-primary',
            onClick: async () => {
              const u = userIn.value.trim();
              if (!u) return;
              try {
                await api.post(`/api/projects/${state.project.id}/collaborators`, { username: u, role: roleSel.value });
                toast(`${u} a été invité`, 'ok');
                userIn.value = '';
              } catch (e) { toast(e.message, 'err'); }
            },
          }, 'Inviter'),
        ),
        el('p', { class: 'muted small', style: 'margin-top:7px', text: 'L\'utilisateur doit déjà avoir un compte. Partagez aussi le code pour un auto-rejoint.' }),
      ),
    ) : null,
    el('div', { class: 'field' },
      el('span', { text: 'Membres du projet' }),
      el('div', { class: 'member-list' }, rows),
    ),
    !owner || state.role !== 'owner' ? null : null,
    el('div', { class: 'field', style: 'border-top:1px solid var(--line-soft);padding-top:12px' },
      el('span', { text: 'Vous avez un code ?' }),
      el('div', { class: 'add-member' },
        joinIn,
        el('button', {
          class: 'btn btn-soft',
          onClick: async () => {
            try {
              const r = await api.post('/api/projects/join', { inviteCode: joinIn.value.trim() });
              toast(`Bienvenue dans « ${r.name} »`, 'ok');
              closeModal();
              location.hash = '#/p/' + r.projectId;
              location.reload();
            } catch (e) { toast(e.message, 'err'); }
          },
        }, 'Rejoindre'),
      ),
    ),
  );

  const { close } = openModal({
    title: 'Partager le projet',
    body,
    footer: [el('button', { class: 'btn btn-primary', onClick: () => { shareOpen = false; close(); } }, 'Fermer')],
    onClose: () => { shareOpen = false; },
  });
}

// --- Paramètres du projet --------------------------------------------------------

function settingsModal() {
  const nameIn = el('input', { type: 'text', value: state.project.name, maxlength: 80 });
  const descIn = el('textarea', { maxlength: 300 });
  descIn.value = state.project.description || '';
  openModal({
    title: 'Paramètres du projet',
    body: [
      el('label', { class: 'field' }, el('span', { text: 'Nom' }), nameIn),
      el('label', { class: 'field' }, el('span', { text: 'Description' }), descIn),
      el('p', { class: 'muted small', text: `Code d'invitation : ${state.project.inviteCode || '—'} · Créé le ${new Date(state.project.createdAt).toLocaleDateString('fr-FR')}` }),
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Annuler'),
      el('button', {
        class: 'btn btn-primary',
        onClick: async () => {
          try {
            await api.patch(`/api/projects/${state.project.id}`, { name: nameIn.value.trim(), description: descIn.value });
            state.project.name = nameIn.value.trim();
            state.project.description = descIn.value;
            renderTopbar();
            toast('Projet mis à jour', 'ok');
            closeModal();
          } catch (e) { toast(e.message, 'err'); }
        },
      }, 'Enregistrer'),
    ],
  });
}

void layerById; void timeAgo;
