// Éditeur de projet : topbar, panneaux couches/activité, partage, paramètres.
import {
  state, on, layerById, featuresOfLayer, canEdit, activeLayer,
  createLayer, updateLayer, deleteLayer, reprojectLayer, getReprojectHistory, loadSnapshot, closeProject,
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
  document.getElementById('btn-import-layer').addEventListener('click', importLayerModal);
  document.getElementById('btn-export-sig')?.addEventListener('click', () => exportSigModal());
  document.getElementById('btn-export-layers')?.addEventListener('click', () => exportSigModal());
  document.getElementById('btn-share').addEventListener('click', shareModal);
  document.getElementById('menu-export-sig')?.addEventListener('click', () => {
    document.getElementById('project-menu').hidden = true;
    exportSigModal();
  });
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
    const layerFeats = featuresOfLayer(l.id);
    const count = layerFeats.length;
    const updatedCount = l.geometry === 'polygon' ? layerFeats.filter((f) => f.isUpdated).length : 0;
    const updColor = l.style?.updatedColor || (['#059669', '#16a34a', '#10b981', '#22c55e', '#15803d'].includes(String(l.style?.color || '').toLowerCase()) ? '#ea580c' : '#16a34a');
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
            class: 'icon-btn', title: 'Modifier le SCR / Repositionner',
            onClick: (e) => { e.stopPropagation(); reprojectLayerModal(l); },
          }, icon('target')) : null,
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
        l.geometry === 'polygon' && count > 0
          ? el('span', { class: 'geo-badge geo-updated-badge', title: 'Polygones mis à jour' },
            el('span', { class: 'updated-dot', style: `background:${esc(updColor)}` }),
            `${updatedCount}/${count} mis à jour`)
          : null,
        l.crs ? el('span', { class: 'geo-badge', text: l.crs, title: 'Système de coordonnées de référence' }) : null,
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
  const importBtn = document.getElementById('btn-import-layer');
  if (importBtn) importBtn.style.display = canEdit() ? '' : 'none';
}

// --- Activité ------------------------------------------------------------------

const ACT_ICONS = {
  'project:created': 'folder', 'layer:created': 'layers', 'layer:updated': 'edit', 'layer:reprojected': 'target', 'layer:deleted': 'trash',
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
    case 'layer:reprojected': return `${who} a modifié le SCR de${label}`;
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
  let updatedColor = existing?.style?.updatedColor || '';
  let fields = existing ? existing.fields.map((f) => ({ ...f, options: f.options ? [...f.options] : undefined })) : [
    { id: 'nom', label: 'Nom', type: 'text', required: true },
  ];

  let updatedColorField = null;
  const geoRow = el('div', { class: 'geo-choice' },
    ...['point', 'line', 'polygon'].map((g) => el('button', {
      class: 'geo-opt' + (g === geometry ? ' active' : ''),
      type: 'button',
      onClick: (e) => {
        geometry = g;
        geoRow.querySelectorAll('.geo-opt').forEach((b) => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        if (updatedColorField) updatedColorField.hidden = geometry !== 'polygon';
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

  const updatedColorRow = el('div', { class: 'color-row' },
    el('button', {
      class: 'btn btn-mini ' + (!updatedColor ? 'btn-soft' : 'btn-ghost'),
      type: 'button',
      onClick: (e) => {
        updatedColor = '';
        updatedColorRow.querySelectorAll('.color-dot').forEach((b) => b.classList.remove('active'));
        e.currentTarget.className = 'btn btn-mini btn-soft';
      },
    }, 'Auto'),
    ...['#16a34a', '#2563eb', '#ea580c', '#7c3aed', '#db2777', '#d97706'].map((c) => el('button', {
      class: 'color-dot' + (c === updatedColor ? ' active' : ''),
      type: 'button', style: `background:${c}`, title: c,
      onClick: (e) => {
        updatedColor = c;
        updatedColorRow.querySelectorAll('.color-dot').forEach((b) => b.classList.remove('active'));
        const autoBtn = updatedColorRow.querySelector('button.btn');
        if (autoBtn) autoBtn.className = 'btn btn-mini btn-ghost';
        e.currentTarget.classList.add('active');
      },
    })),
  );
  updatedColorField = el('div', { class: 'field', hidden: geometry !== 'polygon' },
    el('span', { text: 'Couleur si polygone mis à jour' }),
    updatedColorRow,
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
      updatedColorField,
      isEdit ? el('div', { class: 'field' },
        el('span', { text: `Projection (SCR) : ${existing.crs || 'Non définie (WGS 84 par défaut)'}` }),
        el('button', {
          class: 'btn btn-soft btn-mini',
          type: 'button',
          style: 'align-self:flex-start',
          onClick: () => { closeModal(); reprojectLayerModal(existing); },
        }, icon('target'), ' Modifier le SCR / Repositionner'),
      ) : null,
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
          const extraUpdated = geometry === 'polygon' && updatedColor ? { updatedColor } : {};
          try {
            if (isEdit) {
              await updateLayer(existing.id, { name, style: { color, ...extraUpdated, ...(existing.geometry === 'point' ? { radius: existing.style?.radius } : { weight: existing.style?.weight, fillOpacity: existing.style?.fillOpacity }) }, fields: cleanFields });
              toast('Couche mise à jour', 'ok');
            } else {
              await createLayer({
                name, geometry,
                style: geometry === 'point' ? { color, radius: 9 } : { color, ...extraUpdated, weight: 3, fillOpacity: 0.18 },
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

const CRS_OPTIONS = [
  ['EPSG:4326', 'EPSG:4326 — WGS 84 (GPS)'],
  ['EPSG:2154', 'EPSG:2154 — RGF93 / Lambert-93 (France)'],
  ['EPSG:3857', 'EPSG:3857 — Web Mercator'],
  ['EPSG:27563', 'EPSG:27563 — NTF Lambert zone III (Sud, Y ~ 100 000 m)'],
  ['EPSG:27573', 'EPSG:27573 — NTF Lambert III Carto (Sud, Y ~ 3 100 000 m)'],
  ['EPSG:27562', 'EPSG:27562 — NTF Lambert zone II (Y ~ 100 000–500 000 m)'],
  ['EPSG:27572', 'EPSG:27572 — NTF Lambert II étendu (Y ~ 1 800 000–2 500 000 m)'],
  ['EPSG:3942', 'EPSG:3942 — RGF93 / CC42 (Corse)'],
  ['EPSG:3943', 'EPSG:3943 — RGF93 / CC43 (Var, Alpes-Maritimes, Sud)'],
  ['EPSG:3944', 'EPSG:3944 — RGF93 / CC44'],
  ['EPSG:3945', 'EPSG:3945 — RGF93 / CC45'],
  ['EPSG:3946', 'EPSG:3946 — RGF93 / CC46'],
  ['EPSG:3947', 'EPSG:3947 — RGF93 / CC47'],
  ['EPSG:3948', 'EPSG:3948 — RGF93 / CC48'],
  ['EPSG:3949', 'EPSG:3949 — RGF93 / CC49'],
  ['EPSG:3950', 'EPSG:3950 — RGF93 / CC50'],
  ['EPSG:32631', 'EPSG:32631 — UTM zone 31N'],
  ['EPSG:32632', 'EPSG:32632 — UTM zone 32N'],
  ['EPSG:2056', 'EPSG:2056 — CH1903+ / LV95 (Suisse)'],
  ['EPSG:31370', 'EPSG:31370 — Belge 1972 / Lambert 72'],
];

function buildCrsPicker({ label = 'Projection source (SCR)', includeAuto = true, defaultValue = 'auto' } = {}) {
  const opts = [];
  if (includeAuto) opts.push(el('option', { value: 'auto', text: 'Détection automatique (fichier)' }));
  for (const [val, txt] of CRS_OPTIONS) {
    opts.push(el('option', { value: val, text: txt }));
  }
  opts.push(el('option', { value: 'custom', text: 'Autre code EPSG…' }));

  const sel = el('select', {}, ...opts);
  const customIn = el('input', { type: 'text', placeholder: 'ex. EPSG:27582 ou 2975', maxlength: 24, style: 'margin-top:6px', hidden: true });

  const knownVals = new Set(CRS_OPTIONS.map(([v]) => v));
  if (defaultValue && defaultValue !== 'auto') {
    const up = String(defaultValue).toUpperCase();
    if (knownVals.has(up)) {
      sel.value = up;
    } else {
      sel.value = 'custom';
      customIn.hidden = false;
      customIn.value = defaultValue;
    }
  } else if (!includeAuto) {
    sel.value = 'EPSG:4326';
  }

  sel.addEventListener('change', () => {
    customIn.hidden = sel.value !== 'custom';
    if (!customIn.hidden) customIn.focus();
  });
  const wrap = el('div', { class: 'field' }, el('span', { text: label }), sel, customIn);
  return {
    wrap,
    sel,
    getCrs: () => (sel.value === 'custom' ? customIn.value.trim() : sel.value === 'auto' ? '' : sel.value),
  };
}

function featureFirstCoord(f) {
  const g = f?.geometry;
  if (!g) return null;
  let pt = null;
  if (g.type === 'Point') pt = g.coordinates;
  else if (g.type === 'LineString') pt = g.coordinates?.[0];
  else if (g.type === 'Polygon') pt = g.coordinates?.[0]?.[0];
  if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
    return [pt[0], pt[1]];
  }
  return null;
}

function featureLabel(f, layer, idx) {
  const props = f.properties || {};
  const preferred = (layer.fields || []).find((fd) => /nom|name|etab|adresse|voie|label|titre|id/i.test(fd.label || fd.id));
  const val = (preferred && props[preferred.id]) || Object.values(props).find((v) => v !== null && v !== undefined && String(v).trim() !== '');
  const txt = val ? String(val).trim().slice(0, 42) : `Élément #${idx + 1}`;
  return `#${idx + 1} · ${txt}`;
}

function reprojectLayerModal(layer, preset = null) {
  if (!canEdit()) return;
  const feats = featuresOfLayer(layer.id);
  const currentCrs = layer.crs || 'EPSG:4326';
  let activeTab = preset?.tab || 'align';

  // Liste des éléments utilisables comme point de repère
  const candidates = [];
  if (state.selectedId) {
    const selIdx = feats.findIndex((f) => f.id === state.selectedId);
    if (selIdx >= 0 && featureFirstCoord(feats[selIdx])) {
      candidates.push({ f: feats[selIdx], idx: selIdx, selected: true });
    }
  }
  for (let i = 0; i < feats.length && candidates.length < 40; i++) {
    if (candidates.some((c) => c.f.id === feats[i].id)) continue;
    if (featureFirstCoord(feats[i])) candidates.push({ f: feats[i], idx: i, selected: false });
  }

  const refSel = el('select', {},
    ...(candidates.length
      ? candidates.map((c) => el('option', {
        value: c.f.id,
        text: (c.selected ? '★ Sélectionné — ' : '') + featureLabel(c.f, layer, c.idx),
      }))
      : [el('option', { value: '', text: 'Aucun élément géolocalisé' })]),
  );
  if (preset?.refFeatureId && candidates.some((c) => c.f.id === preset.refFeatureId)) {
    refSel.value = preset.refFeatureId;
  }

  const getRefCoord = () => {
    const f = feats.find((x) => x.id === refSel.value) || candidates[0]?.f;
    return f ? featureFirstCoord(f) : null;
  };

  const refCoordInfo = el('div', { class: 'muted small', style: 'margin-top:4px' });
  const updateRefInfo = () => {
    const pt = getRefCoord();
    refCoordInfo.textContent = pt
      ? `Position actuelle sur la carte : Lon ${pt[0].toFixed(6)}, Lat ${pt[1].toFixed(6)}`
      : 'Aucune coordonnée dans cette couche.';
  };
  refSel.addEventListener('change', updateRefInfo);
  updateRefInfo();

  // Onglet 1 : Aligner sur QGIS / Déplacer
  const targetCrsPicker = buildCrsPicker({
    label: 'SCR des coordonnées saisies ci-dessous',
    includeAuto: false,
    defaultValue: preset?.targetCrs || 'EPSG:4326',
  });
  const targetXIn = el('input', {
    type: 'text',
    inputmode: 'decimal',
    value: preset?.targetX ?? '',
    placeholder: 'ex. 6.53160',
  });
  const targetYIn = el('input', {
    type: 'text',
    inputmode: 'decimal',
    value: preset?.targetY ?? '',
    placeholder: 'ex. 43.17270',
  });
  const targetXLabel = el('span', { text: 'Longitude / X cible (Est)' });
  const targetYLabel = el('span', { text: 'Latitude / Y cible (Nord)' });
  const syncTargetPlaceholders = () => {
    const c = targetCrsPicker.getCrs();
    if (c === 'EPSG:4326') {
      targetXLabel.textContent = 'Longitude cible (WGS84, Est)';
      targetYLabel.textContent = 'Latitude cible (WGS84, Nord)';
      targetXIn.placeholder = 'ex. 6.53160';
      targetYIn.placeholder = 'ex. 43.17270';
    } else {
      targetXLabel.textContent = `Coordonnée X (${c})`;
      targetYLabel.textContent = `Coordonnée Y (${c})`;
      targetXIn.placeholder = 'ex. 987314';
      targetYIn.placeholder = 'ex. 6236812';
    }
  };
  targetCrsPicker.sel.addEventListener('change', syncTargetPlaceholders);
  syncTargetPlaceholders();

  const pickOnMapBtn = el('button', {
    class: 'btn btn-soft btn-mini',
    type: 'button',
    style: 'margin-bottom:10px',
    onClick: () => {
      const saved = {
        tab: 'align',
        refFeatureId: refSel.value,
        offsetX: dxIn.value,
        offsetY: dyIn.value,
      };
      closeModal();
      if (window.__mmPickPoint) {
        window.__mmPickPoint(
          'Cliquez sur la carte à l\'emplacement exact où doit se trouver le point de repère',
          (ll) => {
            reprojectLayerModal(layer, {
              ...saved,
              targetCrs: 'EPSG:4326',
              targetX: ll.lng.toFixed(6),
              targetY: ll.lat.toFixed(6),
            });
          },
          () => { reprojectLayerModal(layer, saved); },
        );
      }
    },
  }, icon('target'), ' Pointer l\'emplacement sur la carte');

  const dxIn = el('input', { type: 'number', step: '0.5', value: preset?.offsetX ?? '0', placeholder: '0' });
  const dyIn = el('input', { type: 'number', step: '0.5', value: preset?.offsetY ?? '0', placeholder: '0' });

  const alignPanel = el('div', {},
    el('div', { class: 'field' },
      el('span', { text: '1. Point de repère sur la couche' }),
      refSel,
      refCoordInfo,
    ),
    el('div', { style: 'border-top:1px solid var(--line-soft);padding-top:12px;margin-top:4px' },
      el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px' },
        el('span', { style: 'font-size:12.5px;font-weight:600;color:var(--ink-soft)', text: '2. Nouvelle position voulue (QGIS ou carte)' }),
      ),
      pickOnMapBtn,
      targetCrsPicker.wrap,
      el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px' },
        el('label', { class: 'field' }, targetXLabel, targetXIn),
        el('label', { class: 'field' }, targetYLabel, targetYIn),
      ),
    ),
    el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;border-top:1px solid var(--line-soft);padding-top:12px' },
      el('label', { class: 'field' }, el('span', { text: 'Ou décalage Est / Ouest (m)' }), dxIn),
      el('label', { class: 'field' }, el('span', { text: 'Décalage Nord / Sud (m)' }), dyIn),
    ),
    el('div', { class: 'import-hint' },
      el('b', { text: 'Depuis QGIS : ' }),
      'placez le curseur sur le même coin de parcelle dans QGIS, relevez ses coordonnées X et Y (ou Lon/Lat), choisissez le SCR correspondant ci-dessus puis collez-les — ou cliquez simplement sur la carte avec le bouton ci-dessus.',
    ),
  );

  // Onglet 2 : Changer de SCR (uniquement si mauvaise projection à l'import)
  const fromPicker = buildCrsPicker({
    label: 'SCR erroné actuellement supposé',
    includeAuto: false,
    defaultValue: currentCrs,
  });
  const toPicker = buildCrsPicker({
    label: 'Vrai SCR d\'origine dans QGIS',
    includeAuto: false,
    defaultValue: currentCrs === 'EPSG:4326' ? 'EPSG:2154' : currentCrs,
  });
  const crsPanel = el('div', { hidden: activeTab !== 'crs' },
    fromPicker.wrap,
    toPicker.wrap,
    el('div', { class: 'import-hint' },
      el('b', { text: 'Quand utiliser cet onglet ? ' }),
      'Uniquement si votre couche est à des centaines de kilomètres du bon endroit parce que le fichier a été interprété avec une mauvaise projection à l\'import. Pour un décalage local de quelques mètres, utilisez l\'onglet « Aligner / Déplacer ».',
    ),
  );

  if (activeTab === 'crs') alignPanel.hidden = true;

  const tabAlign = el('button', {
    class: 'reproj-tab' + (activeTab === 'align' ? ' active' : ''),
    type: 'button',
    onClick: () => {
      activeTab = 'align';
      tabAlign.classList.add('active');
      tabCrs.classList.remove('active');
      alignPanel.hidden = false;
      crsPanel.hidden = true;
      errBox.hidden = true;
    },
  }, 'Aligner / Déplacer');

  const tabCrs = el('button', {
    class: 'reproj-tab' + (activeTab === 'crs' ? ' active' : ''),
    type: 'button',
    onClick: () => {
      activeTab = 'crs';
      tabCrs.classList.add('active');
      tabAlign.classList.remove('active');
      crsPanel.hidden = false;
      alignPanel.hidden = true;
      errBox.hidden = true;
    },
  }, 'Changer de SCR');

  const errBox = el('div', { class: 'auth-error', style: 'margin-top:10px', hidden: true });

  // Barre historique (Annuler / Revenir à l'origine)
  const historyBox = el('div', { class: 'reproj-history', hidden: true });
  const runHistoryAction = async (action, label) => {
    errBox.hidden = true;
    try {
      const r = await reprojectLayer(layer.id, { action });
      closeModal();
      window.__mmFitLayer && window.__mmFitLayer(layer.id);
      toast(`${label} (${r.updatedCount} élément(s))`, 'ok', 4500);
    } catch (e) {
      errBox.textContent = e.message || 'Impossible de restaurer la position';
      errBox.hidden = false;
    }
  };
  getReprojectHistory(layer.id).then((h) => {
    if (!h?.hasPrevious && !h?.hasOriginal) return;
    historyBox.hidden = false;
    if (h.hasPrevious) {
      historyBox.append(el('button', {
        class: 'btn btn-mini btn-ghost',
        type: 'button',
        onClick: () => runHistoryAction('undo', 'Dernier déplacement annulé'),
      }, '↩ Annuler le dernier déplacement'));
    }
    if (h.hasOriginal) {
      historyBox.append(el('button', {
        class: 'btn btn-mini btn-ghost',
        type: 'button',
        onClick: () => runHistoryAction('restore_original', 'Position d\'origine restaurée'),
      }, '⟲ Revenir à la position d\'origine'));
    }
  }).catch(() => {});

  const submitBtn = el('button', {
    class: 'btn btn-primary',
    onClick: async () => {
      errBox.hidden = true;
      let payload;
      if (activeTab === 'align') {
        const tx = targetXIn.value.trim().replace(',', '.');
        const ty = targetYIn.value.trim().replace(',', '.');
        const offsetX = parseFloat(dxIn.value || '0') || 0;
        const offsetY = parseFloat(dyIn.value || '0') || 0;
        const hasCoords = tx !== '' || ty !== '';
        if (hasCoords && (tx === '' || ty === '')) {
          errBox.textContent = 'Renseignez les deux coordonnées cibles (X/Lon et Y/Lat), ou laissez-les vides pour n\'utiliser que le décalage en mètres.';
          errBox.hidden = false;
          return;
        }
        if (!hasCoords && !offsetX && !offsetY) {
          errBox.textContent = 'Indiquez des coordonnées cibles (ou cliquez sur la carte) ou saisissez un décalage en mètres.';
          errBox.hidden = false;
          return;
        }
        payload = {
          mode: 'align',
          sourcePoint: getRefCoord(),
          ...(hasCoords ? { targetX: tx, targetY: ty, targetCrs: targetCrsPicker.getCrs() } : {}),
          offsetX,
          offsetY,
        };
      } else {
        const fromCrs = fromPicker.getCrs();
        const toCrs = toPicker.getCrs();
        if (!fromCrs || !toCrs) {
          errBox.textContent = 'Veuillez renseigner les deux codes EPSG.';
          errBox.hidden = false;
          return;
        }
        payload = { mode: 'crs', fromCrs, toCrs };
      }

      submitBtn.disabled = true;
      const oldLabel = submitBtn.textContent;
      submitBtn.textContent = 'Repositionnement…';
      try {
        const r = await reprojectLayer(layer.id, payload);
        closeModal();
        window.__mmFitLayer && window.__mmFitLayer(layer.id);
        toast(`${r.updatedCount} élément(s) repositionné(s)`, 'ok', 5000);
      } catch (e) {
        errBox.textContent = e.message || 'Impossible de repositionner la couche';
        errBox.hidden = false;
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = oldLabel;
      }
    },
  }, 'Appliquer et repositionner');

  openModal({
    title: `Repositionner / SCR — ${layer.name}`,
    body: [
      el('p', {
        class: 'muted small',
        style: 'margin-bottom:10px',
        text: `${feats.length} élément(s) · SCR enregistré : ${currentCrs}`,
      }),
      el('div', { class: 'reproj-tabs' }, tabAlign, tabCrs),
      alignPanel,
      crsPanel,
      errBox,
      historyBox,
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Annuler'),
      submitBtn,
    ],
  });
}

function importLayerModal() {
  if (!canEdit()) return;
  let chosenFiles = [];
  const fileIn = el('input', { type: 'file', accept: '.gpkg,.geojson,.json,.qgz,.qgs', multiple: true, hidden: true });
  const dropTitle = el('span', { class: 'import-drop-title', text: 'Choisir un ou plusieurs fichiers (.gpkg, .geojson, .qgz, .qgs)' });
  const dropSub = el('span', { class: 'import-drop-sub', text: 'ou glissez-déposez ici · max 50 Mo par fichier' });
  const drop = el('div', { class: 'import-drop', tabindex: '0', role: 'button' }, icon('upload'), dropTitle, dropSub, fileIn);
  const crs = buildCrsPicker();
  const errBox = el('div', { class: 'auth-error', hidden: true });

  const pickFiles = (list) => {
    const arr = Array.from(list || []);
    if (!arr.length) return;
    chosenFiles = arr;
    dropTitle.textContent = arr.length === 1 ? arr[0].name : `${arr.length} fichiers sélectionnés`;
    const totalKb = arr.reduce((s, f) => s + f.size, 0) / 1024;
    dropSub.textContent = `${totalKb.toFixed(1)} Ko au total`;
    errBox.hidden = true;
  };

  drop.addEventListener('click', () => fileIn.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('drag');
    if (e.dataTransfer?.files?.length) pickFiles(e.dataTransfer.files);
  });
  fileIn.addEventListener('change', () => { if (fileIn.files?.length) pickFiles(fileIn.files); });

  const submitBtn = el('button', {
    class: 'btn btn-primary',
    onClick: async () => {
      if (!chosenFiles.length) { toast('Sélectionnez au moins un fichier', 'warn'); return; }
      submitBtn.disabled = true;
      const oldLabel = submitBtn.textContent;
      submitBtn.textContent = 'Importation…';
      errBox.hidden = true;
      let totalLayers = 0;
      let totalFeatures = 0;
      const warnings = [];
      try {
        const chosenCrs = crs.getCrs();
        for (const f of chosenFiles) {
          const qs = new URLSearchParams({ filename: f.name });
          if (chosenCrs) qs.set('crs', chosenCrs);
          const res = await api.postRaw(`/api/projects/${state.project.id}/import?` + qs.toString(), f);
          const r = await res.json();
          totalLayers += r.stats.layers;
          totalFeatures += r.stats.features;
          if (r.warnings?.length) warnings.push(...r.warnings);
        }
        await loadSnapshot();
        closeModal();
        toast(`Import réussi : ${totalLayers} couche(s), ${totalFeatures} élément(s)`, 'ok', 5000);
        if (warnings.length) toast(warnings[0], 'warn', 7000);
      } catch (e) {
        errBox.textContent = e.message || 'Échec de l\'import';
        errBox.hidden = false;
        if (e.data?.needsCrs) crs.sel.focus();
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = oldLabel;
      }
    },
  }, 'Importer dans le projet');

  openModal({
    title: 'Importer des couches QGIS / GeoPackage / GeoJSON',
    body: [
      drop,
      crs.wrap,
      errBox,
      el('div', { class: 'import-hint' },
        el('b', { text: 'Formats supportés : ' }),
        el('b', { text: '.gpkg' }),
        ' (GeoPackage), ',
        el('b', { text: '.geojson' }),
        ' et ',
        el('b', { text: '.qgz / .qgs' }),
        '. La reprojection vers WGS84 est automatique si le SCR est présent dans le fichier ; sinon, choisissez la projection d\'origine ci-dessus (ex. EPSG:2154 Lambert-93).',
      ),
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Annuler'),
      submitBtn,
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

// --- Export SIG (GeoPackage) & Excel -------------------------------------------

async function downloadExportFile(endpoint, fallbackName, btn) {
  const prev = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Génération…';
  try {
    const res = await api.getRaw(endpoint);
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename="([^"]+)"/i.exec(cd);
    const filename = m ? m[1] : fallbackName;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`Export téléchargé : ${filename}`, 'ok');
  } catch (e) {
    toast(e.message || 'Échec de l\'export', 'err');
  } finally {
    btn.disabled = false;
    btn.innerHTML = prev;
  }
}

function exportSigModal() {
  if (!state.layers.length) {
    toast('Aucune couche à exporter dans ce projet', 'warn');
    return;
  }

  const layerSel = el('select', {},
    el('option', { value: '', text: `Toutes les couches du projet (${state.layers.length})` }),
    ...state.layers.map((l) => {
      const cnt = featuresOfLayer(l.id).length;
      return el('option', { value: l.id, text: `${l.name} (${cnt} élément${cnt > 1 ? 's' : ''})` });
    }),
  );

  const crsOpts = [
    ['EPSG:4326', 'EPSG:4326 — WGS 84 (GPS / défaut QGIS)'],
    ['EPSG:2154', 'EPSG:2154 — RGF93 / Lambert-93 (France)'],
    ['EPSG:27563', 'EPSG:27563 — Lambert III Sud (NTF)'],
    ['EPSG:3943', 'EPSG:3943 — RGF93 / CC43 (Var / PACA)'],
    ['EPSG:3857', 'EPSG:3857 — Web Mercator'],
  ];
  const crsSel = el('select', {},
    ...crsOpts.map(([v, label]) => el('option', { value: v, text: label })),
  );

  const statsBox = el('div', { class: 'import-hint' });
  const renderStats = () => {
    const lid = layerSel.value;
    const feats = lid ? featuresOfLayer(lid) : state.features;
    const polys = feats.filter((f) => f.geometry?.type === 'Polygon');
    const upd = polys.filter((f) => !!f.isUpdated).length;
    statsBox.innerHTML = '';
    statsBox.append(
      el('b', { text: `${feats.length} élément(s)` }),
      document.createTextNode(polys.length ? ` dont ${upd} / ${polys.length} polygone(s) marqué(s) « Mis à jour ». ` : '. '),
      document.createTextNode('La colonne '),
      el('b', { text: 'mis_a_jour' }),
      document.createTextNode(' (Oui/Non, auteur et date) est incluse dans les deux formats.'),
    );
    if (lid) {
      const l = layerById(lid);
      if (l?.crs && [...crsSel.options].some((o) => o.value === l.crs)) crsSel.value = l.crs;
    }
  };
  layerSel.addEventListener('change', renderStats);
  renderStats();

  const btnGpkg = el('button', {
    class: 'btn btn-primary btn-block',
    type: 'button',
    onClick: () => {
      const qs = new URLSearchParams({ crs: crsSel.value });
      if (layerSel.value) qs.set('layerId', layerSel.value);
      downloadExportFile(`/api/projects/${state.project.id}/export/gpkg?${qs.toString()}`, 'export-sig.gpkg', btnGpkg);
    },
  }, icon('download'), ' Export SIG (.gpkg GeoPackage)');

  const btnXlsx = el('button', {
    class: 'btn btn-soft btn-block',
    type: 'button',
    onClick: () => {
      const qs = new URLSearchParams();
      if (layerSel.value) qs.set('layerId', layerSel.value);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      downloadExportFile(`/api/projects/${state.project.id}/export/xlsx${suffix}`, 'recensement.xlsx', btnXlsx);
    },
  }, icon('download'), ' Export Excel (.xlsx)');

  openModal({
    title: 'Export SIG & Excel du recensement',
    body: [
      el('label', { class: 'field' }, el('span', { text: 'Couches à exporter' }), layerSel),
      el('label', { class: 'field' }, el('span', { text: 'Projection du GeoPackage (.gpkg)' }), crsSel),
      statsBox,
      el('div', { class: 'export-actions' }, btnGpkg, btnXlsx),
    ],
    footer: [
      el('button', { class: 'btn btn-ghost', onClick: closeModal }, 'Fermer'),
    ],
  });
}

void layerById; void timeAgo;
