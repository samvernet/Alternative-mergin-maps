// Outils de dessin : point, ligne, polygone + interactions carte.
import { state, on, setTool, activeLayer, canEdit, layerById } from './store.js';
import { toast, icon } from './ui.js';
import { map, ghostLayer, getFeatureLayer } from './map.js';

let mode = 'idle';          // idle | point | draw
let geomType = null;        // point | line | polygon
let vertices = [];          // [[lng, lat], ...] en cours
let ghostShapes = [];
let hoverMarker = null;
let hintEl = null;

const GEO_ICON = { point: 'point', line: 'line', polygon: 'poly' };
const GEO_LABEL = { point: 'point', line: 'ligne', polygon: 'polygone' };

export function initDrawing() {
  hintEl = document.getElementById('draw-hint');
  const toolbar = document.getElementById('draw-toolbar');
  toolbar.hidden = !canEdit();

  toolbar.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.tool) setTool(btn.dataset.tool);
    else if (btn.dataset.action === 'locate') import('./map.js').then((m) => m.locateMe());
    else if (btn.dataset.action === 'fit') import('./map.js').then((m) => m.fitAll());
  });

  on('tool', syncToolUI);
  on('layers', syncToolAvailability);
  on('snapshot', () => { toolbar.hidden = !canEdit(); syncToolAvailability(); });

  document.addEventListener('keydown', onKeyDown);
  syncToolUI(state.tool);
}

function onKeyDown(e) {
  if (e.target.matches('input, textarea, select') || document.getElementById('modal-root')?.hidden === false) return;
  if (!canEdit()) return;
  const k = e.key.toLowerCase();
  if (k === 's') setTool('select');
  else if (k === 'p') setTool('point');
  else if (k === 'l') setTool('line');
  else if (k === 'g') setTool('polygon');
  else if (k === 'm') import('./map.js').then((m) => m.locateMe());
  else if (k === 'a') import('./map.js').then((m) => m.fitAll());
  else if (k === 'escape') { if (mode !== 'idle') cancelDraw(); else window.__mmForm && window.__mmForm.close(true); }
  else if (k === 'enter' && mode === 'draw') finishDraw();
  else if ((k === 'backspace' || k === 'delete') && mode === 'draw') { e.preventDefault(); undoVertex(); }
}

function syncToolUI(tool) {
  const toolbar = document.getElementById('draw-toolbar');
  toolbar.querySelectorAll('[data-tool]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === tool);
  });
  if (tool !== 'select') startDraw(tool);
  else cancelDraw(true);
  map.getContainer().style.cursor = tool === 'select' ? '' : 'crosshair';
}

function syncToolAvailability() {
  const layer = activeLayer();
  const toolbar = document.getElementById('draw-toolbar');
  toolbar.querySelectorAll('[data-tool]').forEach((b) => {
    if (b.dataset.tool === 'select') { b.disabled = false; return; }
    const geo = b.dataset.tool;
    b.disabled = !layer || layer.geometry !== geo;
    b.title = !layer
      ? 'Créez d\'abord une couche'
      : layer.geometry !== geo
        ? `Couche active « ${layer.name} » de type ${GEO_LABEL[layer.geometry]}`
        : b.title;
  });
}

function startDraw(tool) {
  if (!canEdit()) { setTool('select'); return; }
  const layer = activeLayer();
  if (!layer) {
    toast('Créez d\'abord une couche pour dessiner', 'warn');
    setTool('select');
    return;
  }
  if (layer.geometry !== tool) {
    toast(`La couche active est de type ${GEO_LABEL[layer.geometry]} — changez d'outil ou de couche`, 'warn');
    setTool('select');
    return;
  }
  mode = 'point';
  geomType = tool;
  vertices = [];
  clearGhost();
  if (tool !== 'point') {
    mode = 'draw';
    showHint('Cliquez sur la carte pour ajouter des sommets', tool);
  } else {
    showHint('Cliquez sur la carte pour placer le point', 'point');
  }
}

export function cancelDraw(silent = false) {
  mode = 'idle';
  geomType = null;
  vertices = [];
  clearGhost();
  hideHint();
  if (!silent && state.tool !== 'select') setTool('select');
}

function clearGhost() {
  ghostShapes.forEach((s) => { try { ghostLayer.removeLayer(s); } catch { /* ignore */ } });
  ghostShapes = [];
  if (hoverMarker) { try { ghostLayer.removeLayer(hoverMarker); } catch { /* ignore */ } hoverMarker = null; }
}

function showHint(text, geo) {
  hintEl.hidden = false;
  hintEl.innerHTML = '';
  hintEl.append(document.createTextNode(text));
  if (geo === 'line' || geo === 'polygon') {
    hintEl.append(elKbd('Clic gauche : sommet'), elKbd('Double-clic / Entrée : terminer'), elKbd('⌫ : annuler'));
    const fin = document.createElement('button');
    fin.className = 'hint-finish';
    fin.textContent = 'Terminer';
    fin.onclick = () => finishDraw();
    hintEl.append(fin);
  } else {
    hintEl.append(elKbd('Échap : annuler'));
  }
}
function elKbd(t) {
  const s = document.createElement('span');
  const k = document.createElement('kbd');
  k.textContent = t.split(' : ')[0];
  s.append(k);
  if (t.includes(' : ')) s.append(document.createTextNode(' ' + t.split(' : ').slice(1).join(' : ')));
  s.style.display = 'inline-flex';
  s.style.gap = '5px';
  s.style.alignItems = 'center';
  return s;
}
function hideHint() { if (hintEl) hintEl.hidden = true; }

function redrawGhost(cursorLngLat) {
  clearGhost();
  if (!vertices.length) return;
  const style = ghostStyle();
  if (geomType === 'line' || geomType === 'polygon') {
    const pts = vertices.map(([lng, lat]) => [lat, lng]);
    if (cursorLngLat && (mode === 'draw')) pts.push([cursorLngLat.lat, cursorLngLat.lng]);
    if (pts.length >= 2) {
      const pl = geomType === 'polygon' && pts.length >= 3
        ? L.polygon(pts, { ...style, dashArray: '6 6' })
        : L.polyline(pts, { ...style, dashArray: '6 6' });
      pl.addTo(ghostLayer);
      ghostShapes.push(pl);
    }
    // Sommets existants
    for (const [lng, lat] of vertices) {
      const m = L.circleMarker([lat, lng], { radius: 5, color: '#0f172a', weight: 2, fillColor: '#fff', fillOpacity: 1, className: 'mm-ghost' });
      m.addTo(ghostLayer);
      ghostShapes.push(m);
    }
  }
}

function ghostStyle() {
  const layer = activeLayer();
  const c = layer?.style?.color || '#0d9488';
  return { color: c, weight: 3, fillColor: c, fillOpacity: geomType === 'polygon' ? 0.14 : 0 };
}

function updateHover(ll) {
  if (mode === 'point') {
    if (hoverMarker) ghostLayer.removeLayer(hoverMarker);
    const layer = activeLayer();
    const c = layer?.style?.color || '#0d9488';
    const r = (layer?.style?.radius || 9) + 3;
    hoverMarker = L.circleMarker(ll, {
      radius: r, color: c, weight: 2, fillColor: c, fillOpacity: 0.35, className: 'mm-ghost',
    }).addTo(ghostLayer);
  } else if (mode === 'draw') {
    redrawGhost(ll);
  }
}

// --- Handlers appelés par map.js ---------------------------------------------

function onMapClick(ll) {
  if (!canEdit()) return;
  if (mode === 'point') {
    const layer = activeLayer();
    if (!layer) { cancelDraw(); return; }
    const geometry = { type: 'Point', coordinates: [ll.lng, ll.lat] };
    cancelDraw();
    setTool('select');
    window.__mmForm && window.__mmForm.openDraft(layer.id, geometry);
  } else if (mode === 'draw') {
    vertices.push([ll.lng, ll.lat]);
    redrawGhost(null);
    if (geomType === 'polygon' && vertices.length >= 3) showHint(`${vertices.length} sommets`, 'polygon');
    else if (geomType === 'line') showHint(`${vertices.length} points`, 'line');
  } else {
    // Select : rien (le clic sur feature est géré par Leaflet)
  }
}

function onMapDblClick(ll) {
  if (mode !== 'draw') return;
  // Le double-clic ajoute un dernier point puis termine
  const last = vertices[vertices.length - 1];
  if (!last || Math.abs(last[0] - ll.lng) > 1e-9 || Math.abs(last[1] - ll.lat) > 1e-9) {
    vertices.push([ll.lng, ll.lat]);
  }
  finishDraw();
}

function onMapRightClick() {
  if (mode === 'draw') undoVertex();
}

function undoVertex() {
  vertices.pop();
  if (!vertices.length && geomType === 'line') { cancelDraw(); setTool('select'); return; }
  redrawGhost(null);
}

function finishDraw() {
  if (mode !== 'draw') return;
  const layer = activeLayer();
  if (!layer) { cancelDraw(); return; }
  const min = geomType === 'polygon' ? 3 : 2;
  if (vertices.length < min) {
    toast(`Il faut au moins ${min} points pour un ${GEO_LABEL[geomType]}`, 'warn');
    return;
  }
  const geometry = geomType === 'line'
    ? { type: 'LineString', coordinates: vertices }
    : { type: 'Polygon', coordinates: [[...vertices, vertices[0]]] };
  cancelDraw();
  setTool('select');
  window.__mmForm && window.__mmForm.openDraft(layer.id, geometry);
}

// Appels depuis les marqueurs de sélection (clic sur feature en mode select)
function consumeClick() {
  return mode !== 'idle';
}

// Expose globalement pour map.js
window.__mmDrawing = { onMapClick, onMapDblClick, onMapRightClick, consumeClick };

// Rafraîchit la dispo des outils quand l'active layer change
on('layers', () => { if (mode !== 'idle') { const l = activeLayer(); if (!l || l.geometry !== geomType) cancelDraw(); } });
void getFeatureLayer;
