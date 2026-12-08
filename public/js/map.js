// Carte Leaflet : rendu des features, présence, géolocalisation, popups.
import { state, on, layerById, canEdit, selectFeature, activeLayer } from './store.js';
import { el, esc, fmtVal, initials, icon } from './ui.js';

export let map = null;
let baseLayer = null;
const layerGroups = new Map();   // layerId -> L.LayerGroup
const featureLayers = new Map(); // featureId -> L.Layer (marqueur ou shape)
const vertexGroup = null;
let ghostLayer = null;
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
  });
  window.__mmMapView = map;

  on('layers', syncLayerGroups);
  on('features', syncFeatures);
  on('snapshot', () => {
    clearVertices();
    map.closePopup();
    syncLayerGroups();
    syncFeatures();
    fitAll();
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

function shapeStyle(layer) {
  const s = layer.style || {};
  if (layer.geometry === 'point') return {};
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
  else if (f.geometry.type === 'LineString') lyr = L.polyline(lineToLatLngs(f.geometry.coordinates), shapeStyle(layer));
  else if (f.geometry.type === 'Polygon') lyr = L.polygon(f.geometry.coordinates.map(lineToLatLngs), shapeStyle(layer));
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

export function openPopup(f) {
  const layer = layerById(f.layerId);
  if (!layer || !featureLayers.has(f.id)) return;
  const lyr = featureLayers.get(f.id);
  const titleField = layer.fields.find((x) => x.type === 'text');
  const title = (titleField && f.properties[titleField.id]) || layer.name;
  const rows = layer.fields.filter((x) => x.id in f.properties && x.type !== 'longtext')
    .slice(0, 6)
    .map((x) => `<dt>${esc(x.label)}</dt><dd>${esc(fmtVal(f.properties[x.id]))}</dd>`).join('');
  const photos = (f.photos || []).slice(0, 6)
    .map((p) => `<img src="${esc(p.url)}" alt="" loading="lazy" data-full="${esc(p.url)}">`).join('');
  const html = `
    <div class="popup">
      <div class="popup-layer" style="color:${esc(layer.style?.color || '#0d9488')}">${esc(layer.name)}</div>
      <h4>${esc(title)}</h4>
      ${rows ? `<dl class="popup-props">${rows}</dl>` : ''}
      ${photos ? `<div class="popup-photos">${photos}</div>` : ''}
      ${canEdit() ? `<button class="btn btn-soft popup-edit" data-edit="${esc(f.id)}">${'✎'} Modifier</button>` : ''}
    </div>`;
  lyr.bindPopup(html, { closeButton: true, maxWidth: 320, minWidth: 230 });
  lyr.openPopup();
  setTimeout(() => {
    const node = lyr.getPopup()?.getElement();
    if (!node) return;
    node.querySelectorAll('.popup-photos img').forEach((img) => {
      img.addEventListener('click', (ev) => { ev.stopPropagation(); window.__mmLightbox(img.dataset.full); });
    });
    const btn = node.querySelector('[data-edit]');
    if (btn) btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      window.__mmForm && window.__mmForm.open(btn.dataset.edit);
    });
  }, 30);
}

export function refreshFeaturePopup(f) {
  const lyr = featureLayers.get(f.id);
  if (lyr && lyr.isPopupBound && lyr.isPopupBound() && lyr.isPopupOpen()) {
    lyr.setPopupContent('');
    lyr.closePopup();
    openPopup(f);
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
    lyr.setStyle(shapeStyle(layer));
    return;
  }
  if (f.geometry.type === 'Polygon') {
    const latlngs = f.geometry.coordinates.map(lineToLatLngs);
    if (!sameCoords(lyr.getLatLngs?.(), latlngs)) lyr.setLatLngs(latlngs);
    lyr.setStyle(shapeStyle(layer));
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
