// Formulaire d'élément : champs dynamiques, photos, création/édition, conflits.
import {
  state, on, layerById, featureById, canEdit, createFeature, updateFeature,
  deleteFeature, addPhoto, removePhoto, selectFeature, mapId,
} from './store.js';
import { el, icon, esc, fmtDate, toast, confirmModal, fmtVal } from './ui.js';

let root, headLayer, headTitle, body, btnDelete, btnCancel, btnSave, metaEl;
let draft = null; // {mode:'new'|'edit', layerId, featureId?, geometry, properties, photos:[File], dirty}
let conflict = null; // feature serveur en cas de conflit

export function initForm() {
  root = document.getElementById('feature-form');
  headLayer = document.getElementById('ff-layer');
  headTitle = document.getElementById('ff-title');
  body = document.getElementById('ff-body');
  btnDelete = document.getElementById('ff-delete');
  btnCancel = document.getElementById('ff-cancel');
  btnSave = document.getElementById('ff-save');
  metaEl = document.getElementById('ff-meta');

  document.getElementById('ff-close').addEventListener('click', () => close(true));
  btnCancel.addEventListener('click', () => close(true));
  btnSave.addEventListener('click', save);
  btnDelete.addEventListener('click', remove);

  on('feature:closed', () => close(false));
  on('features', (evt) => {
    if (!draft || draft.mode !== 'edit') return;
    const fid = mapId(draft.featureId);
    const f = featureById(fid);
    if (!f && evt?.deletedId) { close(false); return; }
    if (evt?.changed && evt.changed.id === fid && !draft.dirty) {
      // Rafraîchir l'affichage avec la version serveur
      draft.properties = { ...f.properties };
      draft.geometry = f.geometry;
      draft.isUpdated = !!f.isUpdated;
      draft.featureId = f.id;
      renderBody();
      renderMeta(f);
    } else if (evt?.changed && evt.changed.id === fid) {
      draft.isUpdated = !!f.isUpdated;
      const updIn = body.querySelector('[data-ff-updated]');
      if (updIn && updIn.checked !== draft.isUpdated) {
        updIn.checked = draft.isUpdated;
        updIn.closest('.ff-updated-card')?.classList.toggle('is-updated', draft.isUpdated);
      }
      renderMeta(f);
    }
  });
  window.__mmForm = { open, openDraft, close, geometryDirty };
}

// --- Ouverture ---------------------------------------------------------------

export function open(featureId) {
  const fid = mapId(featureId);
  const f = featureById(fid);
  if (!f) return;
  const layer = layerById(f.layerId);
  if (!layer) return;
  draft = {
    mode: 'edit', layerId: layer.id, featureId: f.id,
    geometry: JSON.parse(JSON.stringify(f.geometry)),
    originalGeometry: JSON.parse(JSON.stringify(f.geometry)),
    geoDirty: false,
    properties: { ...f.properties }, isUpdated: !!f.isUpdated, photos: [], dirty: false,
  };
  conflict = null;
  selectFeature(f.id);
  revealPanel();
  renderHead(layer, 'Modifier — ' + layer.name);
  renderBody();
  renderMeta(f);
  btnDelete.hidden = !canEdit();
  btnSave.disabled = !canEdit();
  root.classList.remove('hidden');
  document.getElementById('panel-layers')?.classList.add('hidden');
  document.getElementById('panel-activity')?.classList.add('hidden');
  document.querySelector('.panel-tabs')?.classList.add('hidden');
}

export function openDraft(layerId, geometry) {
  const layer = layerById(layerId);
  if (!layer || !canEdit()) return;
  draft = {
    mode: 'new', layerId, featureId: null,
    geometry, properties: null, isUpdated: false, photos: [], dirty: true,
  };
  conflict = null;
  revealPanel();
  renderHead(layer, 'Nouvel élément');
  renderBody();
  metaEl.textContent = 'Non enregistré';
  btnDelete.hidden = true;
  btnSave.disabled = false;
  root.classList.remove('hidden');
  document.getElementById('panel-layers')?.classList.add('hidden');
  document.getElementById('panel-activity')?.classList.add('hidden');
  document.querySelector('.panel-tabs')?.classList.add('hidden');
}

function renderHead(layer, title) {
  headLayer.textContent = layer.name;
  headLayer.style.color = layer.style?.color || '';
  headTitle.textContent = title;
}

export function close(force = false) {
  if (!draft) { root?.classList.add('hidden'); return; }
  if (draft.dirty && force) {
    confirmModal('Abandonner les modifications ?', 'Les informations saisies ne seront pas enregistrées.', { confirmLabel: 'Abandonner', danger: true })
      .then((ok) => { if (ok) doClose(); });
    return;
  }
  doClose();
}

function revealPanel() {
  const sp = document.getElementById('side-panel');
  sp?.classList.remove('collapsed');
  sp?.classList.add('editing-feature');
  document.getElementById('panel-fab')?.classList.remove('open');
}

function doClose() {
  // Restaure la géométrie d'origine si elle a été déplacée sans enregistrement
  if (draft && draft.mode === 'edit' && draft.geoDirty && draft.originalGeometry) {
    const f = featureById(mapId(draft.featureId));
    if (f) {
      f.geometry = draft.originalGeometry;
      import('./store.js').then((s) => s.emit('features', { changed: f }));
    }
  }
  draft = null;
  conflict = null;
  root.classList.add('hidden');
  document.getElementById('side-panel')?.classList.remove('editing-feature');
  document.querySelector('.panel-tabs')?.classList.remove('hidden');
  const active = document.querySelector('.panel-tab.active')?.dataset.panel || 'layers';
  document.getElementById('panel-layers')?.classList.toggle('hidden', active !== 'layers');
  document.getElementById('panel-activity')?.classList.toggle('hidden', active !== 'activity');
  selectFeature(null);
}

export function geometryDirty(featureId, geometry) {
  if (!draft) return;
  draft.geometry = JSON.parse(JSON.stringify(geometry));
  draft.geoDirty = true;
  draft.dirty = true;
  void featureId;
}

// --- Rendu --------------------------------------------------------------------

function defaultProperties(layer) {
  const p = {};
  for (const f of layer.fields) p[f.id] = f.type === 'boolean' ? false : (f.type === 'number' ? null : '');
  return p;
}

function renderBody() {
  const layer = layerById(draft.layerId);
  body.innerHTML = '';
  if (!draft.properties) draft.properties = defaultProperties(layer);

  if (conflict) {
    body.append(el('div', { class: 'conflict-banner' },
      el('div', {},
        el('b', { text: 'Conflit de modification' }),
        el('div', { text: `Un autre collaborateur a modifié cet élément (${fmtDate(conflict.updatedAt)}, par ${conflict.updatedBy}).` }),
        el('button', {
          class: 'btn btn-mini btn-white', style: 'margin-top:8px',
          onClick: () => {
            draft.properties = { ...conflict.properties };
            draft.geometry = JSON.parse(JSON.stringify(conflict.geometry));
            draft.isUpdated = !!conflict.isUpdated;
            draft.dirty = false;
            conflict = null;
            renderBody();
          },
        }, 'Charger leur version'),
        el('button', {
          class: 'btn btn-mini btn-primary', style: 'margin-top:8px;margin-left:6px',
          onClick: () => { conflict = null; renderBody(); save(true); },
        }, 'Écraser avec la mienne'),
      ),
    ));
  }

  // Case "Mis à jour" en temps réel (polygones)
  if (layer.geometry === 'polygon') {
    const updInput = el('input', {
      type: 'checkbox',
      checked: !!draft.isUpdated,
      disabled: !canEdit(),
      'data-ff-updated': '1',
    });
    const updCard = el('label', { class: 'ff-updated-card' + (draft.isUpdated ? ' is-updated' : '') },
      el('div', { class: 'ff-updated-text' },
        el('span', { class: 'ff-updated-title', text: 'Polygone mis à jour' }),
        el('span', { class: 'ff-updated-sub', text: 'Synchronisé en temps réel avec les autres utilisateurs' }),
      ),
      el('span', { class: 'switch' }, updInput, el('span', { class: 'track' })),
    );
    updInput.addEventListener('change', async () => {
      draft.isUpdated = updInput.checked;
      updCard.classList.toggle('is-updated', draft.isUpdated);
      if (draft.mode === 'edit' && canEdit()) {
        const feat = await updateFeature(mapId(draft.featureId), { isUpdated: draft.isUpdated });
        if (feat) renderMeta(feat);
        toast(draft.isUpdated ? 'Polygone marqué comme mis à jour' : 'Marquage « mis à jour » retiré', 'ok');
      } else {
        draft.dirty = true;
      }
    });
    body.append(updCard);
  }

  // Photos
  const photoHead = el('div', { class: 'photos-head' },
    el('span', { text: 'Photos' }),
    el('span', { class: 'muted', style: 'font-weight:500', text: `${(currentPhotos()).length + draft.photos.length}` }),
  );
  const grid = el('div', { class: 'photos-grid' });
  for (const p of currentPhotos()) {
    grid.append(el('div', { class: 'photo-cell' },
      el('img', { src: p.url, alt: p.filename, loading: 'lazy', onClick: () => window.__mmLightbox(p.url) }),
      el('button', {
        class: 'photo-del', title: 'Supprimer', onClick: async () => {
          if (!canEdit()) return;
          removePhoto(mapId(draft.featureId), p.id);
          toast('Photo supprimée', 'ok');
        },
      }, icon('x')),
    ));
  }
  for (const f of draft.photos) {
    const url = URL.createObjectURL(f);
    grid.append(el('div', { class: 'photo-cell' },
      el('img', { src: url, alt: f.name }),
      el('button', {
        class: 'photo-del', title: 'Retirer', onClick: () => {
          draft.photos = draft.photos.filter((x) => x !== f);
          URL.revokeObjectURL(url);
          renderBody();
        },
      }, icon('x')),
    ));
  }
  const fileInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  fileInput.addEventListener('change', () => {
    for (const f of fileInput.files) {
      if (f.size > 11 * 1024 * 1024) { toast('Image trop lourde (max 11 Mo)', 'err'); continue; }
      draft.photos.push(f);
    }
    draft.dirty = true;
    renderBody();
  });
  grid.append(el('button', {
    class: 'photo-add', title: 'Ajouter une photo', onClick: () => fileInput.click(),
  }, icon('camera')));
  body.append(photoHead, grid, fileInput);

  // Champs
  for (const fd of layer.fields) {
    if (fd.type === 'boolean') {
      const input = el('input', { type: 'checkbox', checked: !!draft.properties[fd.id] });
      input.addEventListener('change', () => { draft.properties[fd.id] = input.checked; draft.dirty = true; });
      body.append(el('div', { class: 'bool-row' },
        el('span', { text: fd.label }),
        el('label', { class: 'switch' }, input, el('span', { class: 'track' })),
      ));
      continue;
    }
    const label = el('span', {}, fd.label, fd.required ? el('b', { class: 'req', text: ' *' }) : null);
    let input;
    const val = draft.properties[fd.id];
    if (fd.type === 'longtext') {
      input = el('textarea', { placeholder: '…' });
      input.value = val ?? '';
    } else if (fd.type === 'number') {
      input = el('input', { type: 'number', step: 'any', placeholder: '0' });
      input.value = val ?? '';
    } else if (fd.type === 'date') {
      input = el('input', { type: 'date' });
      input.value = val ?? '';
    } else if (fd.type === 'choice') {
      input = el('select', {}, el('option', { value: '', text: '— Choisir —' }),
        ...(fd.options || []).map((o) => el('option', { value: o, text: o })));
      input.value = val ?? '';
    } else {
      input = el('input', { type: 'text', placeholder: '…' });
      input.value = val ?? '';
    }
    input.addEventListener('input', () => {
      draft.properties[fd.id] = fd.type === 'number' ? (input.value === '' ? null : Number(input.value)) : input.value;
      draft.dirty = true;
    });
    input.addEventListener('change', () => {
      draft.properties[fd.id] = fd.type === 'number' ? (input.value === '' ? null : Number(input.value)) : input.value;
      draft.dirty = true;
    });
    body.append(el('label', { class: 'field' }, label, input));
  }

  // Géométrie résumée
  const g = draft.geometry;
  const gLabel = g.type === 'Point'
    ? `${g.coordinates[1].toFixed(5)}, ${g.coordinates[0].toFixed(5)}`
    : g.type === 'LineString'
      ? `${g.coordinates.length} points · ${lineLen(g)}`
      : `${g.coordinates[0].length} sommets`;
  body.append(el('div', { class: 'field' },
    el('span', { text: 'Géométrie' }),
    el('div', {
      style: 'display:flex;align-items:center;gap:8px;background:var(--bg);border:1.5px solid var(--line);border-radius:10px;padding:9px 12px;font-size:13px;color:var(--ink-soft)',
    }, icon(g.type === 'Point' ? 'point' : g.type === 'LineString' ? 'line' : 'poly'), el('span', { text: gLabel })),
  ));
}

function currentPhotos() {
  if (draft.mode !== 'edit') return [];
  const f = featureById(mapId(draft.featureId));
  return f?.photos || [];
}

function lineLen(g) {
  let m = 0;
  const R = 6371000;
  for (let i = 1; i < g.coordinates.length; i++) {
    const [x1, y1] = g.coordinates[i - 1], [x2, y2] = g.coordinates[i];
    const dLat = (y2 - y1) * Math.PI / 180, dLng = (x2 - x1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(y1 * Math.PI / 180) * Math.cos(y2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    m += 2 * R * Math.asin(Math.sqrt(a));
  }
  return m > 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m';
}

function renderMeta(f) {
  if (!f) { metaEl.textContent = ''; return; }
  metaEl.textContent = `Créé par ${f.createdBy} · ${fmtDate(f.createdAt)} · modifié par ${f.updatedBy} le ${fmtDate(f.updatedAt)} · v${f.version}`;
}

// --- Actions -------------------------------------------------------------------

async function save(force = false) {
  if (!draft || !canEdit()) return;
  const layer = layerById(draft.layerId);
  // Validation des champs requis
  for (const fd of layer.fields) {
    if (!fd.required) continue;
    const v = draft.properties[fd.id];
    if (v === null || v === undefined || v === '') {
      toast(`Le champ « ${fd.label} » est requis`, 'err');
      return;
    }
  }
  btnSave.disabled = true;
  try {
    if (draft.mode === 'new') {
      const photos = draft.photos;
      const feat = await createFeature(draft.layerId, draft.geometry, draft.properties, draft.isUpdated);
      toast('Élément créé', 'ok');
      // Les photos partent après création (file d'attente ordonnée)
      for (const p of photos) {
        addPhoto(feat.id, p, p.name || 'photo.jpg');
      }
      draft = null;
      doClose();
    } else {
      const fid = mapId(draft.featureId);
      const feat = await updateFeature(fid, { geometry: draft.geometry, properties: draft.properties, isUpdated: draft.isUpdated });
      draft.geoDirty = false;
      draft.originalGeometry = JSON.parse(JSON.stringify(draft.geometry));
      const photos = draft.photos;
      for (const p of photos) addPhoto(fid, p, p.name || 'photo.jpg');
      renderMeta(feat);
      draft.dirty = false;
      toast('Modifications enregistrées', 'ok');
      // Reste ouvert si des photos restent à pousser, sinon ferme
      if (!photos.length && !force) {
        const f = featureById(fid);
        renderMeta(f);
      } else if (force) {
        doClose();
      } else {
        draft.photos = [];
        renderBody();
      }
    }
  } catch (e) {
    toast(e.message || 'Enregistrement impossible', 'err');
  } finally {
    btnSave.disabled = false;
  }
}

async function remove() {
  if (!draft || draft.mode !== 'edit') return;
  const ok = await confirmModal('Supprimer cet élément ?', 'Cette action est définitive (y compris ses photos).', { confirmLabel: 'Supprimer', danger: true });
  if (!ok) return;
  await deleteFeature(mapId(draft.featureId));
  toast('Élément supprimé', 'ok');
  doClose();
}

void esc; void fmtVal;
