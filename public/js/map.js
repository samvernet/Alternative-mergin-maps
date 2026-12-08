// Carte Leaflet : rendu des features, présence, géolocalisation, popups.
import { state, on, layerById, canEdit, selectFeature, activeLayer, updateFeature } from './store.js';
import { el, esc, fmtVal, initials, icon } from './ui.js';

export let map = null;
let baseLayer = null;
const layerGroups = new Map();   // layerId -> L.LayerGroup
const featureLayers = new Map(); // featureId -> L.Layer (marqueur ou shape)
const vertexGroup = null;
let ghostLayer = null;
let labelGroup = null;
let presenceGroup = null;
let userMarkers = new Map(); // userId -> L.Marker
let locateCircle = null;

const HYERES = [43.1242, 6.1266];

function ptToLatLng(c) { return [c[1], c[0]]; }
function lineToLatLngs(coords) { return coords.map(ptToLatLng); }

export function initMap(containerId) {
  map = L.map(containerId, {
    zoomControl: false,
    attributionControl: true,
    doubleClickZoom: false,
    preferCanvas: false,
  }).setView(HYERES, 13);

  baseLayer = L.tileLayer('/tiles/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    className: 'mm-tiles',
  }).addTo(map);

  L.control.zoom({ position: 'bottomright' }).addTo(map);

  presenceGroup = L.layerGroup().addTo(map);
  ghostLayer = L.layerGroup().addTo(map);
  labelGroup = L.layerGroup().addTo(map);

  map.on('click', (e) => {
    if (activePick && activePick.onClick(e.latlng)) return;
    if (window.__mmDrawing && window.__mmDrawing.onMapClick) window.__mmDrawing.onMapClick(e.latlng);
  });
  map.on('dblclick', (e) => {
    if (activePick) { L.DomEvent.stopPropagation(e); return; }
    if (window.__mmDrawing && window.__mmDrawing.onMapDblClick) window.__mmDrawing.onMapDblClick(e.latlng);
    L.DomEvent.stopPropagation(e);
  });
  map.on('contextmenu', (e) => {
    if (activePick) { activePick.cancel(); return; }
    if (window.__mmDrawing && window.__mmDrawing.onMapRightClick) window.__mmDrawing.onMapRightClick(e.latlng);
  });
  map.on('moveend', () => {
    const c = map.getCenter();
    window.__mmMapView = map;
    void c;
    syncPolygonLabels();
  });
  map.on('zoomend', syncPolygonLabels);
  window.__mmMapView = map;

  on('layers', () => {
    syncLayerGroups();
    syncFeatures();
    syncPolygonLabels();
  });
  on('features', syncFeatures);
  on('snapshot', () => {
    clearVertices();
    map.closePopup();
    syncLayerGroups();
    syncFeatures();
    fitAll();
    syncPolygonLabels();
  });
  on('presence', syncPresence);
  on('select', syncSelection);
  on('feature:closed', () => clearVertices());

  return map;
}

function ensureGroup(layerId) {
  let g = layerGroups.get(layerId);
  if (!g) {
    g = L.layerGroup().addTo(map);
    layerGroups.set(layerId, g);
  }
  return g;
}

function syncLayerGroups() {
  const ids = new Set(state.layers.map((l) => l.id));
  for (const [lid, g] of layerGroups) {
    if (!ids.has(lid)) { map.removeLayer(g); layerGroups.delete(lid); }
  }
  for (const l of state.layers) {
    ensureGroup(l.id);
    const shouldHave = !state.hidden.has(l.id);
    const has = map.hasLayer(layerGroups.get(l.id));
    if (shouldHave && !has) map.addLayer(layerGroups.get(l.id));
    if (!shouldHave && has) map.removeLayer(layerGroups.get(l.id));
  }
}

function normalizeKey(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function establishmentName(f, layer) {
  const props = f?.properties || {};
  const fields = layer?.fields || [];
  // 1. Champ contenant "Etablissement" dans l'id ou le libellé
  for (const fd of fields) {
    if (normalizeKey(fd.id).includes('etablissement') || normalizeKey(fd.label).includes('etablissement')) {
      const v = props[fd.id];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
  }
  // 2. Clé directe dans properties
  for (const [k, v] of Object.entries(props)) {
    if (normalizeKey(k).includes('etablissement') && v !== undefined && v !== null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  // 3. Secours : enseigne / nom / raison sociale / titre
  const fallbackKeys = ['enseigne', 'nom', 'name', 'raison_sociale', 'raisonsociale', 'libelle', 'title'];
  for (const fd of fields) {
    if (fallbackKeys.includes(normalizeKey(fd.id)) || fallbackKeys.includes(normalizeKey(fd.label))) {
      const v = props[fd.id];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
  }
  for (const [k, v] of Object.entries(props)) {
    if (fallbackKeys.includes(normalizeKey(k)) && v !== undefined && v !== null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return '';
}

function updatedColorOf(layer) {
  const custom = layer?.style?.updatedColor;
  if (custom) return custom;
  const base = String(layer?.style?.color || '#0d9488').toLowerCase();
  if (['#059669', '#16a34a', '#10b981', '#22c55e', '#15803d'].includes(base)) return '#ea580c';
  return '#16a34a';
}

function isFeatureUpdated(f) {
  if (!f) return false;
  if (f.isUpdated !== undefined) return !!f.isUpdated;
  const props = f.properties || {};
  for (const [k, v] of Object.entries(props)) {
    if (/^mis[_\s-]?a[_\s-]?jour$/.test(normalizeKey(k))) return !!v && v !== 'false' && v !== '0';
  }
  return false;
}

function shapeStyle(layer, f) {
  const s = layer.style || {};
  if (layer.geometry === 'point') return {};
  if (layer.geometry === 'polygon' && isFeatureUpdated(f)) {
    const uc = updatedColorOf(layer);
    return {
      color: uc,
      weight: Math.max(3, (s.weight || 3) + 0.5),
      fillColor: uc,
      fillOpacity: Math.min(0.55, Math.max(0.36, (s.fillOpacity ?? 0.18) + 0.18)),
    };
  }
  return {
    color: s.color || '#0d9488',
    weight: s.weight || 3,
    fillColor: s.color || '#0d9488',
    fillOpacity: s.fillOpacity ?? 0.18,
  };
}

function makePointMarker(f, layer) {
  const s = layer.style || {};
  const color = s.color || '#0d9488';
  const r = s.radius || 9;
  const div = L.divIcon({
    className: '',
    html: `<div class="mm-dot" style="background:${esc(color)};width:${r * 2}px;height:${r * 2}px"></div>`,
    iconSize: [r * 2, r * 2],
    iconAnchor: [r, r],
  });
  return L.marker(ptToLatLng(f.geometry.coordinates), { icon: div, draggable: false, riseOnHover: true });
}

function buildLayerFor(f) {
  const layer = layerById(f.layerId);
  if (!layer) return null;
  let lyr;
  if (f.geometry.type === 'Point') lyr = makePointMarker(f, layer);
  else if (f.geometry.type === 'LineString') lyr = L.polyline(lineToLatLngs(f.geometry.coordinates), shapeStyle(layer, f));
  else if (f.geometry.type === 'Polygon') lyr = L.polygon(f.geometry.coordinates.map(lineToLatLngs), shapeStyle(layer, f));
  else return null;
  lyr.on('click', (e) => {
    if (activePick) {
      L.DomEvent.stopPropagation(e);
      activePick.onClick(e.latlng);
      return;
    }
    if (window.__mmDrawing && window.__mmDrawing.consumeClick) {
      if (window.__mmDrawing.consumeClick(e)) return;
    }
    L.DomEvent.stopPropagation(e);
    selectFeature(f.id);
    openPopup(f);
    if (canEdit() && state.tool === 'select') window.__mmForm && window.__mmForm.open(f.id);
  });
  return lyr;
}

function buildPopupHtml(f, layer) {
  const etab = establishmentName(f, layer);
  const titleField = layer.fields.find((x) => x.type === 'text');
  const title = etab || (titleField && f.properties[titleField.id]) || layer.name;
  const rows = layer.fields.filter((x) => x.id in (f.properties || {}) && x.type !== 'longtext')
    .slice(0, 6)
    .map((x) => `<dt>${esc(x.label)}</dt><dd>${esc(fmtVal(f.properties[x.id]))}</dd>`).join('');
  const photos = (f.photos || []).slice(0, 6)
    .map((p) => `<img src="${esc(p.url)}" alt="" loading="lazy" data-full="${esc(p.url)}">`).join('');
  const updated = isFeatureUpdated(f);
  const updatedBlock = layer.geometry === 'polygon'
    ? (canEdit()
      ? `<label class="popup-updated-row${updated ? ' is-updated' : ''}">
           <input type="checkbox" data-toggle-updated="${esc(f.id)}"${updated ? ' checked' : ''}>
           <span>Polygone mis à jour</span>
         </label>`
      : `<div class="popup-updated-badge${updated ? ' is-updated' : ''}">${updated ? '✓ Mis à jour' : 'À mettre à jour'}</div>`)
    : '';
  return `
    <div class="popup">
      <div class="popup-layer" style="color:${esc(updated && layer.geometry === 'polygon' ? updatedColorOf(layer) : (layer.style?.color || '#0d9488'))}">${esc(layer.name)}</div>
      <h4>${esc(title)}</h4>
      ${updatedBlock}
      ${rows ? `<dl class="popup-props">${rows}</dl>` : ''}
      ${photos ? `<div class="popup-photos">${photos}</div>` : ''}
      ${canEdit() ? `<button class="btn btn-soft popup-edit" data-edit="${esc(f.id)}">${'✎'} Modifier</button>` : ''}
    </div>`;
}

function bindPopupEvents(lyr, f) {
  setTimeout(() => {
    const node = lyr.getPopup()?.getElement();
    if (!node) return;
    node.querySelectorAll('.popup-photos img').forEach((img) => {
      img.addEventListener('click', (ev) => { ev.stopPropagation(); window.__mmLightbox(img.dataset.full); });
    });
    const cb = node.querySelector('[data-toggle-updated]');
    if (cb) cb.addEventListener('change', (ev) => {
      ev.stopPropagation();
      const row = cb.closest('.popup-updated-row');
      if (row) row.classList.toggle('is-updated', cb.checked);
      updateFeature(f.id, { isUpdated: cb.checked });
    });
    const btn = node.querySelector('[data-edit]');
    if (btn) btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      window.__mmForm && window.__mmForm.open(btn.dataset.edit);
    });
  }, 20);
}

export function openPopup(f) {
  const layer = layerById(f.layerId);
  if (!layer || !featureLayers.has(f.id)) return;
  const lyr = featureLayers.get(f.id);
  lyr.bindPopup(buildPopupHtml(f, layer), { closeButton: true, maxWidth: 320, minWidth: 230 });
  lyr.openPopup();
  bindPopupEvents(lyr, f);
}

export function refreshFeaturePopup(f) {
  const lyr = featureLayers.get(f.id);
  const layer = layerById(f.layerId);
  if (lyr && layer && lyr.isPopupBound && lyr.isPopupBound() && lyr.isPopupOpen()) {
    lyr.setPopupContent(buildPopupHtml(f, layer));
    bindPopupEvents(lyr, f);
  }
}

function syncFeatures(evt = {}) {
  syncLayerGroups();
  const alive = new Set();
  for (const f of state.features) {
    alive.add(f.id);
    const layer = layerById(f.layerId);
    if (!layer || state.hidden.has(f.layerId)) continue;
    const existing = featureLayers.get(f.id);
    if (existing) {
      // Mise à jour si la géométrie/le style a bougé
      updateExisting(f, existing, layer);
    } else {
      const lyr = buildLayerFor(f);
      if (lyr) {
        const g = ensureGroup(f.layerId);
        lyr.addTo(g);
        featureLayers.set(f.id, lyr);
      }
    }
  }
  for (const [fid, lyr] of featureLayers) {
    if (!alive.has(fid)) {
      try { lyr.removeFrom ? lyr.remove() : lyr._map?.removeLayer(lyr); } catch { /* déjà retiré */ }
      try { if (lyr._group) lyr._group.removeLayer(lyr); } catch { /* ignore */ }
      featureLayers.delete(fid);
      clearVertices();
    }
  }
  if (evt.changed && state.selectedId === evt.changed.id) syncVertices(evt.changed);
  if (evt.changed) refreshFeaturePopup(evt.changed);
  syncPolygonLabels();
}

function sameCoords(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function updateExisting(f, lyr, layer) {
  if (f.geometry.type === 'Point' && lyr.getLatLng) {
    const ll = ptToLatLng(f.geometry.coordinates);
    const cur = lyr.getLatLng();
    if (!cur || Math.abs(cur.lat - ll[0]) > 1e-10 || Math.abs(cur.lng - ll[1]) > 1e-10) lyr.setLatLng(ll);
    const r = layer.style?.radius || 9;
    if (lyr._icon) {
      const dot = lyr._icon.querySelector('.mm-dot');
      if (dot) {
        dot.style.background = layer.style?.color || '#0d9488';
        dot.style.width = dot.style.height = r * 2 + 'px';
      }
      lyr.options.icon && (lyr.options.icon.options.iconSize = [r * 2, r * 2]);
    }
    return;
  }
  if (f.geometry.type === 'LineString') {
    const latlngs = lineToLatLngs(f.geometry.coordinates);
    if (!sameCoords(lyr.getLatLngs?.(), latlngs)) lyr.setLatLngs(latlngs);
    lyr.setStyle(shapeStyle(layer, f));
    return;
  }
  if (f.geometry.type === 'Polygon') {
    const latlngs = f.geometry.coordinates.map(lineToLatLngs);
    if (!sameCoords(lyr.getLatLngs?.(), latlngs)) lyr.setLatLngs(latlngs);
    lyr.setStyle(shapeStyle(layer, f));
  }
}

function polygonCenter(f) {
  const ring = f?.geometry?.coordinates?.[0];
  if (!Array.isArray(ring) || !ring.length) return null;
  if (f._centroidCache && f._centroidCache.ref === ring) return f._centroidCache.ll;
  // Centroïde pondéré par aire signée (avec repli sur moyenne simple)
  let area = 0;
  let cx = 0;
  let cy = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % n];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  let ll;
  if (Math.abs(area) > 1e-12) {
    ll = [cy / (3 * area), cx / (3 * area)];
  } else {
    let sx = 0;
    let sy = 0;
    for (const p of ring) { sx += p[0]; sy += p[1]; }
    ll = [sy / n, sx / n];
  }
  f._centroidCache = { ref: ring, ll };
  return ll;
}

function syncPolygonLabels() {
  if (!map || !labelGroup) return;
  labelGroup.clearLayers();
  const zoom = map.getZoom();
  if (zoom < 13) return;
  const bounds = map.getBounds().pad(0.12);
  const candidates = [];
  for (const f of state.features) {
    if (f.geometry?.type !== 'Polygon') continue;
    if (state.hidden.has(f.layerId)) continue;
    const layer = layerById(f.layerId);
    if (!layer) continue;
    const label = establishmentName(f, layer);
    if (!label) continue;
    const ll = polygonCenter(f);
    if (!ll || !bounds.contains(ll)) continue;
    candidates.push({ f, layer, label, ll });
  }
  if (!candidates.length) return;
  if (zoom < 15 && candidates.length > 35) return;
  const limit = zoom >= 17 ? 240 : 140;
  const slice = candidates.length > limit ? candidates.slice(0, limit) : candidates;
  for (const item of slice) {
    const updated = isFeatureUpdated(item.f);
    const m = L.marker(item.ll, {
      interactive: false,
      keyboard: false,
      zIndexOffset: 250,
      icon: L.divIcon({
        className: 'mm-poly-label-wrap',
        html: `<span class="mm-poly-label${updated ? ' updated' : ''}">${esc(item.label)}</span>`,
        iconSize: null,
      }),
    });
    labelGroup.addLayer(m);
  }
}

// --- Sélection + édition des sommets ----------------------------------------

let vertexMarkers = [];

export function clearVertices() {
  for (const v of vertexMarkers) { try { v.remove(); } catch { /* ignore */ } }
  vertexMarkers = [];
}

function syncVertices(f) {
  clearVertices();
  if (!f || !canEdit() || state.tool !== 'select') return;
  const coords = coordsOf(f);
  if (!coords || coords.length === 0) return;
  coords.forEach((c, i) => {
    const m = L.marker(ptToLatLng(c), {
      icon: L.divIcon({ className: '', html: '<div class="mm-vertex"></div>', iconSize: [13, 13], iconAnchor: [7, 7] }),
      draggable: true,
      zIndexOffset: 1000,
    }).addTo(map);
    m.on('drag', (e) => {
      const ll = e.target.getLatLng();
      c[0] = ll.lng; c[1] = ll.lat;
      const lyr = featureLayers.get(f.id);
      if (lyr) applyCoords(f, lyr);
    });
    m.on('dragend', () => {
      if (window.__mmForm) window.__mmForm.geometryDirty(f.id, f.geometry);
    });
    vertexMarkers.push(m);
  });
}

function coordsOf(f) {
  if (f.geometry.type === 'Point') return null;
  if (f.geometry.type === 'LineString') return f.geometry.coordinates;
  return f.geometry.coordinates[0];
}

function applyCoords(f, lyr) {
  if (f.geometry.type === 'LineString') lyr.setLatLngs(lineToLatLngs(f.geometry.coordinates));
  else if (f.geometry.type === 'Polygon') lyr.setLatLngs(f.geometry.coordinates.map(lineToLatLngs));
}

on('select', (id) => {
  const f = state.features.find((x) => x.id === id);
  syncVertices(f || null);
});

function syncSelection() { /* géré par on('select') ci-dessus */ }

// --- Présence ---------------------------------------------------------------

function syncPresence() {
  const seen = new Set();
  for (const p of state.presence) {
    if (state.user && p.userId === state.user.id) continue;
    seen.add(p.userId);
    let m = userMarkers.get(p.userId);
    if (p.lat != null && p.lng != null) {
      if (!m) {
        m = L.marker([p.lat, p.lng], {
          icon: L.divIcon({
            className: '',
            html: `<div class="mm-user" style="color:${esc(p.color || '#0d9488')}">${esc(initials(p.username))}</div>`,
            iconSize: [34, 30],
            iconAnchor: [17, 15],
          }),
          zIndexOffset: 900,
          interactive: true,
        }).addTo(presenceGroup);
        m.bindTooltip(`${p.username} · en ligne`, { direction: 'top', offset: [0, -14] });
        userMarkers.set(p.userId, m);
      } else {
        m.setLatLng([p.lat, p.lng]);
        m.setTooltipContent(`${p.username} · en ligne`);
      }
    } else if (m) {
      m.remove();
      userMarkers.delete(p.userId);
    }
  }
  for (const [uid, m] of userMarkers) {
    if (!seen.has(uid)) { m.remove(); userMarkers.delete(uid); }
  }
}

// --- Géolocalisation ----------------------------------------------------------

export function locateMe() {
  if (!navigator.geolocation) {
    toastGeo('Géolocalisation indisponible sur ce navigateur');
    map.setView(HYERES, 14);
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const ll = [pos.coords.latitude, pos.coords.longitude];
      map.setView(ll, 16);
      if (locateCircle) locateCircle.remove();
      locateCircle = L.circle(ll, {
        radius: Math.max(15, pos.coords.accuracy),
        color: '#2563eb', weight: 1.5, fillColor: '#3b82f6', fillOpacity: 0.12,
      }).addTo(map);
      L.marker(ll, {
        icon: L.divIcon({ className: '', html: '<div class="mm-dot" style="background:#2563eb;width:16px;height:16px;box-shadow:0 0 0 5px rgba(37,99,235,.25),0 1px 4px rgba(0,0,0,.4)"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
      }).addTo(map);
    },
    () => {
      toastGeo('Position refusée — recentrage sur Hyères');
      map.setView(HYERES, 13);
    },
    { enableHighAccuracy: true, timeout: 8000 },
  );
}

function toastGeo(msg) {
  import('./ui.js').then((u) => u.toast(msg, 'warn'));
}

export function fitAll() {
  const ids = new Set(state.layers.filter((l) => !state.hidden.has(l.id)).map((l) => l.id));
  const feats = state.features.filter((f) => ids.has(f.layerId));
  if (!feats.length) { map.setView(HYERES, 13); return; }
  const group = L.featureGroup();
  for (const f of feats) {
    const lyr = featureLayers.get(f.id);
    if (lyr) group.addLayer(lyr);
  }
  if (group.getLayers().length) map.fitBounds(group.getBounds().pad(0.15), { maxZoom: 16 });
}

export function fitLayer(layerId) {
  if (!map) return;
  const feats = state.features.filter((f) => f.layerId === layerId);
  if (!feats.length) return;
  const group = L.featureGroup();
  for (const f of feats) {
    const lyr = featureLayers.get(f.id);
    if (lyr) group.addLayer(lyr);
  }
  if (group.getLayers().length) map.fitBounds(group.getBounds().pad(0.15), { maxZoom: 17 });
}
window.__mmFitLayer = fitLayer;

let activePick = null;
window.__mmPickPoint = (label, onPicked, onCancel) => {
  if (!map) return;
  if (activePick) activePick.cancel(true);
  const mapEl = map.getContainer();
  mapEl.style.cursor = 'crosshair';

  const banner = el('div', { class: 'draw-hint', style: 'z-index:2500' },
    el('span', { text: label || 'Cliquez sur la carte à l\'emplacement exact voulu' }),
    el('button', {
      class: 'hint-finish',
      style: 'background:rgba(255,255,255,.2)',
      type: 'button',
      onClick: () => activePick && activePick.cancel(),
    }, 'Annuler'),
  );
  document.getElementById('view-editor')?.append(banner);

  const onKey = (ev) => {
    if (ev.key === 'Escape' && activePick) activePick.cancel();
  };
  document.addEventListener('keydown', onKey);

  const cleanup = () => {
    mapEl.style.cursor = '';
    banner.remove();
    document.removeEventListener('keydown', onKey);
    activePick = null;
  };

  activePick = {
    onClick: (latlng) => {
      cleanup();
      onPicked && onPicked({ lng: latlng.lng, lat: latlng.lat });
      return true;
    },
    cancel: (silent = false) => {
      cleanup();
      if (!silent) onCancel && onCancel();
    },
  };
};

export function getFeatureLayer(id) { return featureLayers.get(id) || null; }

export function redrawFeature(f) {
  const lyr = featureLayers.get(f.id);
  const layer = layerById(f.layerId);
  if (!lyr || !layer) return;
  updateExisting(f, lyr, layer);
}

export { ghostLayer };
