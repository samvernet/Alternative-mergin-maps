// Importateur GeoJSON, GeoPackage (.gpkg) et QGIS (.qgs, .qgz) avec reprojection vers WGS84 (EPSG:4326).
import zlib from 'node:zlib';
import path from 'node:path';
import initSqlJs from 'sql.js';
import proj4 from 'proj4';

const PALETTE = ['#0d9488', '#2563eb', '#db2777', '#ea580c', '#7c3aed', '#059669', '#d97706', '#dc2626', '#0891b2'];

// --- Projections (proj4) -----------------------------------------------------

export const KNOWN_CRS = {
  'EPSG:4326': '+proj=longlat +datum=WGS84 +no_defs',
  'CRS:84': '+proj=longlat +datum=WGS84 +no_defs',
  'EPSG:3857': '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
  'EPSG:900913': '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
  'EPSG:4171': '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs',
  'EPSG:4258': '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs',
  'EPSG:2154': '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:9794': '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:27571': '+proj=lcc +lat_1=49.5 +lat_0=49.5 +lon_0=0 +k_0=0.999877341 +x_0=600000 +y_0=1200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27572': '+proj=lcc +lat_1=46.8 +lat_0=46.8 +lon_0=0 +k_0=0.99987742 +x_0=600000 +y_0=2200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27573': '+proj=lcc +lat_1=44.1 +lat_0=44.1 +lon_0=0 +k_0=0.999877499 +x_0=600000 +y_0=3200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27574': '+proj=lcc +lat_1=42.165 +lat_0=42.165 +lon_0=0 +k_0=0.99994471 +x_0=234.358 +y_0=4185861.369 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27581': '+proj=lcc +lat_1=49.5 +lat_0=49.5 +lon_0=0 +k_0=0.999877341 +x_0=600000 +y_0=1200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27582': '+proj=lcc +lat_1=46.8 +lat_0=46.8 +lon_0=0 +k_0=0.99987742 +x_0=600000 +y_0=2200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27583': '+proj=lcc +lat_1=44.1 +lat_0=44.1 +lon_0=0 +k_0=0.999877499 +x_0=600000 +y_0=3200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27584': '+proj=lcc +lat_1=42.165 +lat_0=42.165 +lon_0=0 +k_0=0.99994471 +x_0=234.358 +y_0=4185861.369 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27561': '+proj=lcc +lat_1=49.5 +lat_0=49.5 +lon_0=0 +k_0=0.999877341 +x_0=600000 +y_0=200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27562': '+proj=lcc +lat_1=46.8 +lat_0=46.8 +lon_0=0 +k_0=0.99987742 +x_0=600000 +y_0=200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27563': '+proj=lcc +lat_1=44.1 +lat_0=44.1 +lon_0=0 +k_0=0.999877499 +x_0=600000 +y_0=200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27564': '+proj=lcc +lat_1=42.165 +lat_0=42.165 +lon_0=0 +k_0=0.99994471 +x_0=234.358 +y_0=185861.369 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27591': '+proj=lcc +lat_1=49.5 +lat_0=49.5 +lon_0=0 +k_0=0.999877341 +x_0=600000 +y_0=200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27592': '+proj=lcc +lat_1=46.8 +lat_0=46.8 +lon_0=0 +k_0=0.99987742 +x_0=600000 +y_0=200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27593': '+proj=lcc +lat_1=44.1 +lat_0=44.1 +lon_0=0 +k_0=0.999877499 +x_0=600000 +y_0=200000 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:27594': '+proj=lcc +lat_1=42.165 +lat_0=42.165 +lon_0=0 +k_0=0.99994471 +x_0=234.358 +y_0=185861.369 +ellps=clrk80ign +pm=paris +towgs84=-168,-60,320,0,0,0,0 +units=m +no_defs',
  'EPSG:23030': '+proj=utm +zone=30 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs',
  'EPSG:23031': '+proj=utm +zone=31 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs',
  'EPSG:23032': '+proj=utm +zone=32 +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +units=m +no_defs',
  'EPSG:3035': '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3942': '+proj=lcc +lat_0=42 +lon_0=3 +lat_1=41.25 +lat_2=42.75 +x_0=1700000 +y_0=1200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3943': '+proj=lcc +lat_0=43 +lon_0=3 +lat_1=42.25 +lat_2=43.75 +x_0=1700000 +y_0=2200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3944': '+proj=lcc +lat_0=44 +lon_0=3 +lat_1=43.25 +lat_2=44.75 +x_0=1700000 +y_0=3200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3945': '+proj=lcc +lat_0=45 +lon_0=3 +lat_1=44.25 +lat_2=45.75 +x_0=1700000 +y_0=4200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3946': '+proj=lcc +lat_0=46 +lon_0=3 +lat_1=45.25 +lat_2=46.75 +x_0=1700000 +y_0=5200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3947': '+proj=lcc +lat_0=47 +lon_0=3 +lat_1=46.25 +lat_2=47.75 +x_0=1700000 +y_0=6200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3948': '+proj=lcc +lat_0=48 +lon_0=3 +lat_1=47.25 +lat_2=48.75 +x_0=1700000 +y_0=7200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3949': '+proj=lcc +lat_0=49 +lon_0=3 +lat_1=48.25 +lat_2=49.75 +x_0=1700000 +y_0=8200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:3950': '+proj=lcc +lat_0=50 +lon_0=3 +lat_1=49.25 +lat_2=50.75 +x_0=1700000 +y_0=9200000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:2975': '+proj=utm +zone=40 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:2972': '+proj=utm +zone=22 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:5490': '+proj=utm +zone=20 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:4471': '+proj=utm +zone=38 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'EPSG:2056': '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs',
  'EPSG:21781': '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=600000 +y_0=200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs',
  'EPSG:31370': '+proj=lcc +lat_0=90 +lon_0=4.36748666666667 +lat_1=51.1666672333333 +lat_2=49.8333339 +x_0=150000.013 +y_0=5400088.438 +ellps=intl +towgs84=-106.8686,52.2978,-103.7239,0.3366,-0.457,1.8422,-1.2747 +units=m +no_defs',
  'EPSG:3812': '+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 +lat_2=51.1666666666667 +x_0=649328 +y_0=665262 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
};

for (const [code, def] of Object.entries(KNOWN_CRS)) {
  proj4.defs(code, def);
}

function normalizeCrsInput(crs) {
  if (!crs) return null;
  const s = String(crs).trim();
  if (!s || s.toLowerCase() === 'auto') return null;
  if (/^\d+$/.test(s)) return `EPSG:${s}`;
  const epsgMatch = /EPSG[:/]+(?:[\d.]+[:/]+)?(\d+)/i.exec(s);
  if (epsgMatch) return `EPSG:${epsgMatch[1]}`;
  if (/CRS84/i.test(s) || /WGS\s*84/i.test(s)) return 'EPSG:4326';
  return s;
}

export function ensureProjDef(codeOrDef) {
  const norm = normalizeCrsInput(codeOrDef);
  if (!norm) return null;
  if (norm === 'EPSG:4326') return 'EPSG:4326';
  try {
    if (proj4.defs(norm)) return norm;
  } catch { /* pas encore défini */ }

  // UTM WGS84 Nord (32601..32660) et Sud (32701..32760)
  const utmN = /^EPSG:326(\d{2})$/.exec(norm);
  if (utmN) {
    const z = Number(utmN[1]);
    if (z >= 1 && z <= 60) {
      proj4.defs(norm, `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`);
      return norm;
    }
  }
  const utmS = /^EPSG:327(\d{2})$/.exec(norm);
  if (utmS) {
    const z = Number(utmS[1]);
    if (z >= 1 && z <= 60) {
      proj4.defs(norm, `+proj=utm +zone=${z} +south +datum=WGS84 +units=m +no_defs`);
      return norm;
    }
  }
  // ETRS89 UTM (25828..25838)
  const etrs = /^EPSG:258(\d{2})$/.exec(norm);
  if (etrs) {
    const z = Number(etrs[1]);
    if (z >= 28 && z <= 38) {
      proj4.defs(norm, `+proj=utm +zone=${z} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`);
      return norm;
    }
  }

  // Si c'est un WKT ou une chaîne +proj=...
  if (norm.includes('+proj=') || norm.startsWith('PROJCS[') || norm.startsWith('GEOGCS[') || norm.startsWith('PROJCRS[')) {
    return norm;
  }
  return null;
}

function sanitizeWkt(wkt) {
  const w = String(wkt || '').trim();
  if (!w || /^undefined$/i.test(w)) return null;

  // Pseudo-Mercator sans nadgrids=@null décalerait la latitude de ~21 km
  if (/Pseudo[-_ ]?Mercator|Mercator_Auxiliary_Sphere|Popular Visualisation/i.test(w)) {
    return 'EPSG:3857';
  }

  // EXTENSION["PROJ4", "..."] embarquée par GDAL/QGIS
  const extProj4 = /EXTENSION\["PROJ4"\s*,\s*"([^"]+)"\]/i.exec(w);
  if (extProj4) return extProj4[1];

  // Si un code EPSG connu est explicitement cité à la racine du WKT, le préférer
  const rootAuth = /(?:AUTHORITY\["EPSG"\s*,\s*"(\d+)"\]|ID\["EPSG"\s*,\s*(\d+)\])\s*\]\s*$/i.exec(w);
  if (rootAuth) {
    const epsg = `EPSG:${rootAuth[1] || rootAuth[2]}`;
    const known = ensureProjDef(epsg);
    if (known) return known;
  }

  return w;
}

function makeProjector(sourceCrs, wktFallback = null) {
  let def = ensureProjDef(sourceCrs);
  if (!def && wktFallback) {
    const cleaned = sanitizeWkt(wktFallback);
    if (cleaned) def = ensureProjDef(cleaned) || cleaned;
  }
  if (!def || def === 'EPSG:4326') return null;
  try {
    return proj4(def, 'EPSG:4326');
  } catch {
    return null;
  }
}

export function resolveCrsCode(crs) {
  return normalizeCrsInput(crs);
}

export class ImportCrsError extends Error {
  constructor(message, sample) {
    super(message);
    this.needsCrs = true;
    this.sample = sample;
  }
}

// --- SQLite WASM singleton (pour .gpkg) --------------------------------------

let sqlPromise = null;
export function getSql() {
  if (!sqlPromise) sqlPromise = initSqlJs();
  return sqlPromise;
}

// --- Lecteur ZIP minimal (pour .qgz) -----------------------------------------

function unzipEntries(buf) {
  let eocd = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Archive .qgz invalide (en-tête ZIP introuvable)');

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset >= buf.length) throw new Error('Archive .qgz corrompue');

  const files = new Map();
  let off = cdOffset;
  for (let n = 0; n < totalEntries && off + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localHeaderOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (localHeaderOff + 30 > buf.length || buf.readUInt32LE(localHeaderOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);

    let raw;
    if (method === 0) raw = comp;
    else if (method === 8) raw = zlib.inflateRawSync(comp);
    else continue;

    files.set(name.replace(/\\/g, '/'), raw);
  }
  return files;
}

// --- Utilitaires XML (pour .qgs) --------------------------------------------

function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function xmlAttr(tag, name) {
  const rx = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = rx.exec(tag);
  return m ? decodeXml(m[1] ?? m[2] ?? '') : '';
}

function tagText(xml, tag) {
  const rx = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i');
  const m = rx.exec(xml);
  return m ? decodeXml(m[1].trim()) : '';
}

function qgisColorToHex(val) {
  if (!val) return null;
  const s = String(val).trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  const parts = s.split(',').map((x) => Number(x.trim()));
  if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n) && n >= 0 && n <= 255)) {
    return '#' + parts.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
  }
  return null;
}

function qgisFieldType(widgetType, typeName) {
  const w = String(widgetType || '').toLowerCase();
  const t = String(typeName || '').toLowerCase();
  if (w === 'checkbox' || t.includes('bool')) return 'boolean';
  if (w === 'datetime' || t.includes('date')) return 'date';
  if (w === 'valuemap') return 'choice';
  if (w === 'range' || t.includes('int') || t.includes('real') || t.includes('double') || t.includes('numeric')) return 'number';
  if (w === 'textedit') return 'text';
  return 'text';
}

function parseQgsXml(xmlText, fallbackName) {
  const title = tagText(xmlText, 'title') || fallbackName || 'Projet QGIS';
  const layers = [];
  const layerRx = /<maplayer\b([^>]*)>([\s\S]*?)<\/maplayer>/gi;
  let m;
  let idx = 0;
  while ((m = layerRx.exec(xmlText)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const layerType = xmlAttr(attrs, 'type');
    if (layerType && layerType !== 'vector') continue;

    const geomAttr = xmlAttr(attrs, 'geometry').toLowerCase();
    const wkb = tagText(body, 'wkbType').toLowerCase();
    let geometry = null;
    if (geomAttr === 'point' || wkb.includes('point')) geometry = 'point';
    else if (geomAttr === 'line' || wkb.includes('line')) geometry = 'line';
    else if (geomAttr === 'polygon' || wkb.includes('polygon')) geometry = 'polygon';
    if (!geometry) continue;

    const name = tagText(body, 'layername') || `Couche ${idx + 1}`;
    const datasource = tagText(body, 'datasource');
    const authid = tagText(body, 'authid');
    const proj4Str = tagText(body, 'proj4');

    let color = null;
    const colorMatch = /(?:k="color"|name="color")\s+(?:v|value)="([^"]+)"/i.exec(body);
    if (colorMatch) color = qgisColorToHex(colorMatch[1]);
    if (!color) color = PALETTE[idx % PALETTE.length];

    const widgetMap = new Map();
    const fcRx = /<field\b([^>]*)>([\s\S]*?)<\/field>/gi;
    let fm;
    while ((fm = fcRx.exec(body)) !== null) {
      const fName = xmlAttr(fm[1], 'name');
      if (!fName) continue;
      const ewMatch = /<editWidget\b([^>]*)>([\s\S]*?)<\/editWidget>/i.exec(fm[2]);
      const ewType = ewMatch ? xmlAttr(ewMatch[1], 'type') : '';
      const options = [];
      if (ewType.toLowerCase() === 'valuemap' && ewMatch) {
        const optRx = /<Option\b([^>]*)/gi;
        let om;
        while ((om = optRx.exec(ewMatch[2])) !== null) {
          const optName = xmlAttr(om[1], 'name');
          if (optName && optName !== 'map') options.push(optName.slice(0, 60));
        }
      }
      const multiline = /name="IsMultiline"[^>]*value="true"/i.test(fm[2]);
      widgetMap.set(fName, { ewType, options, multiline });
    }

    const fields = [];
    const seen = new Set();
    const aliases = new Map();
    const aliasRx = /<alias\b([^>]*)\/>/gi;
    let am;
    while ((am = aliasRx.exec(body)) !== null) {
      const fn = xmlAttr(am[1], 'field');
      const al = xmlAttr(am[1], 'name');
      if (fn && al) aliases.set(fn, al);
    }

    const fieldDefRx = /<field\b([^>]*)\/>/gi;
    let dm;
    while ((dm = fieldDefRx.exec(body)) !== null) {
      const fName = xmlAttr(dm[1], 'name');
      if (!fName || fName === 'fid' || seen.has(fName)) continue;
      seen.add(fName);
      const tName = xmlAttr(dm[1], 'typeName');
      const widget = widgetMap.get(fName);
      let type = qgisFieldType(widget?.ewType, tName);
      if (type === 'text' && widget?.multiline) type = 'longtext';
      const field = {
        id: safeFieldId(fName),
        origKey: fName,
        label: (aliases.get(fName) || fName).slice(0, 80),
        type,
        required: false,
      };
      if (type === 'choice') {
        if (widget?.options?.length) field.options = widget.options.slice(0, 40);
        else type = field.type = 'text';
      }
      fields.push(field);
      if (fields.length >= 50) break;
    }

    if (!fields.length && widgetMap.size) {
      for (const [fName, widget] of widgetMap) {
        if (fName === 'fid') continue;
        let type = qgisFieldType(widget.ewType, '');
        if (type === 'text' && widget.multiline) type = 'longtext';
        const field = {
          id: safeFieldId(fName),
          origKey: fName,
          label: (aliases.get(fName) || fName).slice(0, 80),
          type,
          required: false,
        };
        if (type === 'choice') {
          if (widget.options?.length) field.options = widget.options.slice(0, 40);
          else type = field.type = 'text';
        }
        fields.push(field);
        if (fields.length >= 50) break;
      }
    }

    layers.push({ name: name.slice(0, 60), geometry, color, fields, datasource, authid, proj4Str });
    idx++;
  }
  return { title: title.slice(0, 80), layers };
}

// --- Normalisation / Reprojection de coordonnées ---------------------------

function safeFieldId(key) {
  const s = String(key || 'champ').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
  return s || 'champ';
}

function transformPt(pt, projector) {
  if (!Array.isArray(pt) || pt.length < 2) return null;
  let x = Number(pt[0]);
  let y = Number(pt[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  if (projector) {
    try {
      const out = projector.forward([x, y]);
      x = out[0];
      y = out[1];
    } catch {
      return null;
    }
  }

  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) {
    throw new ImportCrsError(
      `Coordonnées hors WGS84 (ex. X=${Math.round(pt[0])}, Y=${Math.round(pt[1])}). Sélectionnez la projection source (SCR) dans la fenêtre d'import (ex. EPSG:2154 Lambert-93 ou EPSG:3857) pour reprojeter automatiquement.`,
      { x: pt[0], y: pt[1] },
    );
  }
  return [x, y];
}

function normalizeRing(arr, projector) {
  if (!Array.isArray(arr)) return null;
  const pts = arr.map((p) => transformPt(p, projector)).filter(Boolean);
  return pts.length >= 3 ? pts : null;
}

function splitGeometry(geom, projector) {
  if (!geom || typeof geom !== 'object') return [];
  const t = geom.type;
  const c = geom.coordinates;
  if (t === 'Point') {
    const p = transformPt(c, projector);
    return p ? [{ kind: 'point', geometry: { type: 'Point', coordinates: p } }] : [];
  }
  if (t === 'MultiPoint' && Array.isArray(c)) {
    return c.map((pt) => transformPt(pt, projector)).filter(Boolean).map((p) => ({ kind: 'point', geometry: { type: 'Point', coordinates: p } }));
  }
  if (t === 'LineString' && Array.isArray(c)) {
    const pts = c.map((pt) => transformPt(pt, projector)).filter(Boolean);
    return pts.length >= 2 ? [{ kind: 'line', geometry: { type: 'LineString', coordinates: pts } }] : [];
  }
  if (t === 'MultiLineString' && Array.isArray(c)) {
    return c.map((line) => Array.isArray(line) ? line.map((pt) => transformPt(pt, projector)).filter(Boolean) : [])
      .filter((pts) => pts.length >= 2)
      .map((pts) => ({ kind: 'line', geometry: { type: 'LineString', coordinates: pts } }));
  }
  if (t === 'Polygon' && Array.isArray(c)) {
    const ring0 = normalizeRing(c[0], projector);
    if (!ring0) return [];
    const holes = c.slice(1).map((r) => normalizeRing(r, projector)).filter(Boolean);
    return [{ kind: 'polygon', geometry: { type: 'Polygon', coordinates: [ring0, ...holes] } }];
  }
  if (t === 'MultiPolygon' && Array.isArray(c)) {
    const out = [];
    for (const poly of c) {
      if (!Array.isArray(poly)) continue;
      const ring0 = normalizeRing(poly[0], projector);
      if (!ring0) continue;
      const holes = poly.slice(1).map((r) => normalizeRing(r, projector)).filter(Boolean);
      out.push({ kind: 'polygon', geometry: { type: 'Polygon', coordinates: [ring0, ...holes] } });
    }
    return out;
  }
  if (t === 'GeometryCollection' && Array.isArray(geom.geometries)) {
    return geom.geometries.flatMap((g) => splitGeometry(g, projector));
  }
  return [];
}

function inferFields(rawFeatures) {
  const stats = new Map();
  for (const f of rawFeatures) {
    const props = f.properties && typeof f.properties === 'object' ? f.properties : {};
    for (const [k, v] of Object.entries(props)) {
      if (!stats.has(k)) stats.set(k, { key: k, values: [] });
      if (v !== null && v !== undefined && v !== '') stats.get(k).values.push(v);
    }
  }
  const fields = [];
  const usedIds = new Set();
  for (const { key, values } of stats.values()) {
    let fid = safeFieldId(key);
    while (usedIds.has(fid)) fid = (fid + '_' + usedIds.size).slice(0, 40);
    usedIds.add(fid);

    let type = 'text';
    if (values.length) {
      if (values.every((v) => typeof v === 'boolean')) type = 'boolean';
      else if (values.every((v) => typeof v === 'number' && Number.isFinite(v))) type = 'number';
      else if (values.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))) type = 'date';
      else if (values.some((v) => typeof v === 'string' && (v.length > 120 || v.includes('\n')))) type = 'longtext';
    }
    fields.push({ id: fid, origKey: key, label: String(key).slice(0, 80), type, required: false });
    if (fields.length >= 50) break;
  }
  return fields;
}

const KIND_SUFFIX = { point: 'Points', line: 'Lignes', polygon: 'Polygones' };

function finalizeLayers(byKind, cleanName, colorIndex, existingSchema, crsCode = 'EPSG:4326') {
  const kinds = Object.keys(byKind).filter((k) => byKind[k].length > 0);
  if (!kinds.length) {
    if (existingSchema) {
      return [{
        name: cleanName,
        geometry: existingSchema.geometry,
        crs: crsCode,
        style: existingSchema.geometry === 'point'
          ? { color: existingSchema.color || PALETTE[colorIndex % PALETTE.length], radius: 9 }
          : { color: existingSchema.color || PALETTE[colorIndex % PALETTE.length], weight: 3, fillOpacity: 0.18 },
        fields: (existingSchema.fields || []).map(({ origKey, ...rest }) => { void origKey; return rest; }),
        features: [],
      }];
    }
    return [];
  }

  const layersOut = [];
  kinds.forEach((kind, i) => {
    const items = byKind[kind];
    const fields = existingSchema?.fields?.length ? existingSchema.fields : inferFields(items);
    const layerName = kinds.length === 1 ? cleanName : `${cleanName.slice(0, 48)} (${KIND_SUFFIX[kind]})`;
    const color = existingSchema?.color || PALETTE[(colorIndex + i) % PALETTE.length];
    const style = kind === 'point'
      ? { color, radius: 9 }
      : { color, weight: 3, fillOpacity: 0.18 };

    const features = items.map((it) => {
      const mapped = {};
      for (const fd of fields) {
        const rawKey = fd.origKey || fd.label;
        if (fd.id in it.properties) mapped[fd.id] = it.properties[fd.id];
        else if (rawKey in it.properties) mapped[fd.id] = it.properties[rawKey];
      }
      return { geometry: it.geometry, properties: mapped };
    });

    layersOut.push({
      name: layerName,
      geometry: kind,
      crs: crsCode,
      style,
      fields: fields.map(({ origKey, ...rest }) => { void origKey; return rest; }),
      features,
    });
  });

  return layersOut;
}

// --- Analyse GeoJSON ---------------------------------------------------------

export function parseGeoJsonBuffer(buf, baseName, colorIndex = 0, existingSchema = null, sourceCrs = null) {
  let obj;
  try {
    obj = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new Error(`Le fichier « ${baseName} » n'est pas un JSON/GeoJSON valide.`);
  }

  // Priorité SCR : choix explicite utilisateur > CRS du GeoJSON > SCR de la couche QGS
  const declaredCrs = obj?.crs?.properties?.name || '';
  const chosenCrs = normalizeCrsInput(sourceCrs)
    || normalizeCrsInput(declaredCrs)
    || normalizeCrsInput(existingSchema?.authid)
    || existingSchema?.proj4Str
    || null;
  const projector = makeProjector(chosenCrs);

  if (!projector && chosenCrs && chosenCrs !== 'EPSG:4326') {
    throw new ImportCrsError(
      `Projection « ${chosenCrs} » non reconnue automatiquement. Essayez un code EPSG courant (ex. EPSG:2154 ou EPSG:3857) ou exportez en EPSG:4326.`,
      null,
    );
  }

  let rawFeatures = [];
  if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
    rawFeatures = obj.features;
  } else if (obj.type === 'Feature') {
    rawFeatures = [obj];
  } else if (obj.type && (obj.coordinates || obj.geometries)) {
    rawFeatures = [{ type: 'Feature', geometry: obj, properties: {} }];
  } else {
    throw new Error(`Structure GeoJSON non reconnue dans « ${baseName} ».`);
  }

  let effectiveChosen = normalizeCrsInput(chosenCrs);
  const firstRawPt = firstCoordOfFeatures(rawFeatures);
  const zoneFixed = fixFrenchLambertZone(effectiveChosen, firstRawPt);
  const activeProjector = zoneFixed ? makeProjector(zoneFixed) : projector;
  if (zoneFixed) effectiveChosen = zoneFixed;

  const byKind = { point: [], line: [], polygon: [] };
  for (const rf of rawFeatures) {
    if (!rf || !rf.geometry) continue;
    const parts = splitGeometry(rf.geometry, activeProjector);
    const props = rf.properties && typeof rf.properties === 'object' ? rf.properties : {};
    for (const part of parts) {
      byKind[part.kind].push({ geometry: part.geometry, properties: props });
    }
  }

  const cleanName = (existingSchema?.name || obj.name || baseName.replace(/\.(geo)?json$/i, '') || 'Couche importée').slice(0, 60);
  const effectiveCrs = effectiveChosen || 'EPSG:4326';
  const layersOut = finalizeLayers(byKind, cleanName, colorIndex, existingSchema, effectiveCrs);
  if (!layersOut.length) {
    throw new Error(`Aucune géométrie valide (Point, Ligne, Polygone) trouvée dans « ${baseName} ».`);
  }
  return layersOut;
}

// --- Analyse WKB & GeoPackage (.gpkg) ----------------------------------------

function parseWkb(view, startOffset) {
  if (startOffset + 5 > view.byteLength) return null;
  let off = startOffset;
  const le = view.getUint8(off) === 1;
  off += 1;
  const rawType = view.getUint32(off, le);
  off += 4;

  const ewkbZ = (rawType & 0x80000000) !== 0;
  const ewkbM = (rawType & 0x40000000) !== 0;
  const ewkbSrid = (rawType & 0x20000000) !== 0;
  if (ewkbSrid) off += 4;

  const isoCode = (rawType & 0x0fffffff) % 10000;
  const baseType = isoCode % 1000;
  const hasZ = ewkbZ || (isoCode >= 1000 && isoCode < 2000) || (isoCode >= 3000 && isoCode < 4000);
  const hasM = ewkbM || (isoCode >= 2000 && isoCode < 4000);
  const dims = 2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0);

  const readPt = () => {
    if (off + dims * 8 > view.byteLength) return null;
    const x = view.getFloat64(off, le);
    const y = view.getFloat64(off + 8, le);
    off += dims * 8;
    return [x, y];
  };

  const readRing = () => {
    if (off + 4 > view.byteLength) return [];
    const n = view.getUint32(off, le);
    off += 4;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const p = readPt();
      if (p) pts.push(p);
    }
    return pts;
  };

  if (baseType === 1) { // Point
    const p = readPt();
    return { geometry: p && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? { type: 'Point', coordinates: p } : null, nextOffset: off };
  }
  if (baseType === 2) { // LineString
    const pts = readRing();
    return { geometry: pts.length >= 2 ? { type: 'LineString', coordinates: pts } : null, nextOffset: off };
  }
  if (baseType === 3) { // Polygon
    const numRings = view.getUint32(off, le); off += 4;
    const rings = [];
    for (let i = 0; i < numRings; i++) rings.push(readRing());
    return { geometry: rings.length ? { type: 'Polygon', coordinates: rings } : null, nextOffset: off };
  }
  if (baseType === 4) { // MultiPoint
    const n = view.getUint32(off, le); off += 4;
    const coords = [];
    for (let i = 0; i < n; i++) {
      const sub = parseWkb(view, off);
      if (!sub) break;
      off = sub.nextOffset;
      if (sub.geometry?.type === 'Point') coords.push(sub.geometry.coordinates);
    }
    return { geometry: { type: 'MultiPoint', coordinates: coords }, nextOffset: off };
  }
  if (baseType === 5) { // MultiLineString
    const n = view.getUint32(off, le); off += 4;
    const lines = [];
    for (let i = 0; i < n; i++) {
      const sub = parseWkb(view, off);
      if (!sub) break;
      off = sub.nextOffset;
      if (sub.geometry?.type === 'LineString') lines.push(sub.geometry.coordinates);
    }
    return { geometry: { type: 'MultiLineString', coordinates: lines }, nextOffset: off };
  }
  if (baseType === 6) { // MultiPolygon
    const n = view.getUint32(off, le); off += 4;
    const polys = [];
    for (let i = 0; i < n; i++) {
      const sub = parseWkb(view, off);
      if (!sub) break;
      off = sub.nextOffset;
      if (sub.geometry?.type === 'Polygon') polys.push(sub.geometry.coordinates);
    }
    return { geometry: { type: 'MultiPolygon', coordinates: polys }, nextOffset: off };
  }
  if (baseType === 7) { // GeometryCollection
    const n = view.getUint32(off, le); off += 4;
    const geoms = [];
    for (let i = 0; i < n; i++) {
      const sub = parseWkb(view, off);
      if (!sub) break;
      off = sub.nextOffset;
      if (sub.geometry) geoms.push(sub.geometry);
    }
    return { geometry: { type: 'GeometryCollection', geometries: geoms }, nextOffset: off };
  }
  return null;
}

function parseGpkgGeometryBlob(rawBytes) {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.length < 13) return null;
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

  // En-tête GeoPackage Binary ("GP")
  if (rawBytes[0] === 0x47 && rawBytes[1] === 0x50) {
    const flags = rawBytes[3];
    const le = (flags & 0x01) === 1;
    const envType = (flags >> 1) & 0x07;
    const isEmpty = (flags & 0x10) !== 0;
    if (isEmpty) return null;
    const envSize = [0, 32, 48, 48, 64][envType] ?? 0;
    const srsId = view.getInt32(4, le);
    const wkbStart = 8 + envSize;
    const parsed = parseWkb(view, wkbStart);
    return parsed?.geometry ? { geometry: parsed.geometry, srsId } : null;
  }

  // Repli WKB brut
  if (rawBytes[0] === 0 || rawBytes[0] === 1) {
    const parsed = parseWkb(view, 0);
    return parsed?.geometry ? { geometry: parsed.geometry, srsId: null } : null;
  }
  return null;
}

function gpkgColTypeToFieldType(sqlType) {
  const t = String(sqlType || '').toUpperCase();
  if (t.includes('BOOL')) return 'boolean';
  if (t === 'DATE' || t === 'DATETIME' || t.includes('TIME')) return 'date';
  if (t.includes('INT') || t.includes('REAL') || t.includes('FLOAT') || t.includes('DOUBLE') || t.includes('NUM')) return 'number';
  return 'text';
}

function gpkgGeomKind(typeName) {
  const t = String(typeName || '').toUpperCase();
  if (t.includes('POINT')) return 'point';
  if (t.includes('LINE')) return 'line';
  if (t.includes('POLY')) return 'polygon';
  return 'point';
}

export async function parseGeoPackageBuffer(buf, baseName, sourceCrs = null, schemasByTable = null) {
  const SQL = await getSql();
  let db;
  try {
    db = new SQL.Database(new Uint8Array(buf));
  } catch {
    throw new Error(`Le fichier « ${baseName} » n'est pas un GeoPackage (.gpkg) valide.`);
  }

  try {
    const queryAll = (sql) => {
      const res = db.exec(sql);
      if (!res.length) return [];
      const { columns, values } = res[0];
      return values.map((row) => {
        const obj = {};
        columns.forEach((c, i) => { obj[c] = row[i]; });
        return obj;
      });
    };

    // Vérification table gpkg_contents
    const hasContents = queryAll("SELECT name FROM sqlite_master WHERE type='table' AND name='gpkg_contents'");
    if (!hasContents.length) {
      throw new Error(`Le fichier « ${baseName} » ne contient pas de métadonnées GeoPackage (gpkg_contents).`);
    }

    const srsMap = new Map();
    try {
      const srsCols = queryAll('PRAGMA table_info(gpkg_spatial_ref_sys)').map((c) => c.name);
      const hasWkt2 = srsCols.includes('definition_12_063');
      const sql = hasWkt2
        ? 'SELECT srs_id, organization, organization_coordsys_id, definition, definition_12_063 FROM gpkg_spatial_ref_sys'
        : 'SELECT srs_id, organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys';
      for (const s of queryAll(sql)) {
        const code = s.organization && s.organization_coordsys_id > 0
          ? `${String(s.organization).toUpperCase()}:${s.organization_coordsys_id}`
          : null;
        const wkt = (s.definition && !/^undefined$/i.test(s.definition))
          ? s.definition
          : (s.definition_12_063 && !/^undefined$/i.test(s.definition_12_063) ? s.definition_12_063 : null);
        srsMap.set(Number(s.srs_id), { code, definition: wkt });
      }
    } catch { /* ignore */ }

    const geomCols = new Map();
    try {
      for (const g of queryAll('SELECT table_name, column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns')) {
        geomCols.set(g.table_name, g);
      }
    } catch { /* ignore */ }

    const contents = queryAll("SELECT table_name, identifier, srs_id FROM gpkg_contents WHERE data_type = 'features'");
    if (!contents.length) {
      throw new Error(`Aucune couche vectorielle trouvée dans le GeoPackage « ${baseName} ».`);
    }

    const layersOut = [];
    const userCrsNorm = normalizeCrsInput(sourceCrs);

    contents.forEach((entry, idx) => {
      const tableName = entry.table_name;
      const gColInfo = geomCols.get(tableName);
      const geomCol = gColInfo?.column_name || 'geom';
      const defaultSrsId = Number(gColInfo?.srs_id ?? entry.srs_id ?? 4326);
      const schemaOverride = schemasByTable ? (schemasByTable.get(tableName) || schemasByTable.get(tableName.toLowerCase())) : null;

      const safeTable = `"${String(tableName).replace(/"/g, '""')}"`;
      const colsInfo = queryAll(`PRAGMA table_info(${safeTable})`);
      const attrCols = colsInfo.filter((c) => {
        if (c.name === geomCol) return false;
        if (c.pk && /^(fid|ogc_fid|id)$/i.test(c.name)) return false;
        return true;
      });

      const rows = queryAll(`SELECT * FROM ${safeTable}`);
      const byKind = { point: [], line: [], polygon: [] };
      const projectorCache = new Map();

      const parsedBlobs = [];
      for (const row of rows) {
        const parsedBlob = parseGpkgGeometryBlob(row[geomCol]);
        if (parsedBlob) parsedBlobs.push({ row, parsedBlob });
      }

      const firstBlobPt = parsedBlobs.length
        ? firstCoordOfFeatures([{ geometry: parsedBlobs[0].parsedBlob.geometry }])
        : null;
      const tableSrsInfo = srsMap.get(Number(defaultSrsId));
      const baseCode = userCrsNorm || tableSrsInfo?.code || normalizeCrsInput(schemaOverride?.authid);
      const zoneOverride = fixFrenchLambertZone(baseCode, firstBlobPt);

      const getProjector = (srsId) => {
        const effectiveId = (srsId && srsId > 0) ? srsId : defaultSrsId;
        const key = `${zoneOverride || userCrsNorm || ''}|${effectiveId}`;
        if (projectorCache.has(key)) return projectorCache.get(key);
        const srsInfo = srsMap.get(Number(effectiveId));
        const proj = zoneOverride
          ? makeProjector(zoneOverride)
          : userCrsNorm
            ? makeProjector(userCrsNorm)
            : makeProjector(srsInfo?.code || schemaOverride?.authid, srsInfo?.definition || schemaOverride?.proj4Str);
        projectorCache.set(key, proj);
        return proj;
      };

      for (const { row, parsedBlob } of parsedBlobs) {
        const proj = getProjector(parsedBlob.srsId);
        const parts = splitGeometry(parsedBlob.geometry, proj);
        const props = {};
        for (const col of attrCols) {
          const val = row[col.name];
          if (val !== undefined && val !== null && !(val instanceof Uint8Array)) {
            props[col.name] = val;
          }
        }
        for (const part of parts) {
          byKind[part.kind].push({ geometry: part.geometry, properties: props });
        }
      }

      const fallbackFields = attrCols.slice(0, 50).map((c) => ({
        id: safeFieldId(c.name),
        origKey: c.name,
        label: String(c.name).slice(0, 80),
        type: gpkgColTypeToFieldType(c.type),
        required: false,
      }));

      const effectiveSchema = schemaOverride
        ? { ...schemaOverride, fields: schemaOverride.fields?.length ? schemaOverride.fields : fallbackFields }
        : {
          name: entry.identifier || tableName,
          geometry: gpkgGeomKind(gColInfo?.geometry_type_name),
          color: PALETTE[idx % PALETTE.length],
          fields: fallbackFields,
        };

      const cleanName = (effectiveSchema.name || entry.identifier || tableName).slice(0, 60);
      const effectiveCrs = zoneOverride || baseCode || 'EPSG:4326';
      layersOut.push(...finalizeLayers(byKind, cleanName, idx, effectiveSchema, effectiveCrs));
    });

    if (!layersOut.length) {
      throw new Error(`Aucune géométrie exploitable trouvée dans « ${baseName} ».`);
    }
    return layersOut;
  } finally {
    db.close();
  }
}

// --- Point d'entrée principal ------------------------------------------------

export async function parseImportFile(filename, buf, sourceCrs = null) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  const baseName = path.basename(String(filename || 'import'), ext) || 'Projet QGIS';

  if (ext === '.geojson' || ext === '.json') {
    const layers = parseGeoJsonBuffer(buf, path.basename(filename), 0, null, sourceCrs);
    return { projectName: baseName.slice(0, 80), layers, warnings: [] };
  }

  if (ext === '.gpkg') {
    const layers = await parseGeoPackageBuffer(buf, path.basename(filename), sourceCrs);
    return { projectName: baseName.slice(0, 80), layers, warnings: [] };
  }

  if (ext === '.qgs') {
    const parsed = parseQgsXml(buf.toString('utf8'), baseName);
    if (!parsed.layers.length) {
      throw new Error('Aucune couche vectorielle trouvée dans ce fichier .qgs.');
    }
    const warnings = parsed.layers.map((l) => `Couche « ${l.name} » : structure importée sans données (exportez la couche en .gpkg ou .geojson pour importer ses géométries).`);
    const layers = parsed.layers.map((l) => ({
      name: l.name,
      geometry: l.geometry,
      style: l.geometry === 'point' ? { color: l.color, radius: 9 } : { color: l.color, weight: 3, fillOpacity: 0.18 },
      fields: l.fields.map(({ origKey, ...rest }) => { void origKey; return rest; }),
      features: [],
    }));
    return { projectName: parsed.title, layers, warnings };
  }

  if (ext === '.qgz') {
    const entries = unzipEntries(buf);
    let qgsEntry = null;
    const geojsonEntries = [];
    const gpkgEntries = [];

    for (const [name, data] of entries) {
      const e = path.extname(name).toLowerCase();
      if (e === '.qgs' && !qgsEntry) qgsEntry = { name, data };
      else if (e === '.geojson' || e === '.json') geojsonEntries.push({ name, base: path.basename(name).toLowerCase(), data });
      else if (e === '.gpkg') gpkgEntries.push({ name, base: path.basename(name).toLowerCase(), data });
    }

    const warnings = [];
    const layers = [];
    let projectName = baseName.slice(0, 80);
    const usedGeo = new Set();
    const gpkgSchemas = new Map(); // gpkgEntry.name -> Map<tableName, schema>
    const unmatchedQgs = [];

    if (qgsEntry) {
      const parsed = parseQgsXml(qgsEntry.data.toString('utf8'), baseName);
      projectName = parsed.title;

      parsed.layers.forEach((ql, idx) => {
        const parts = ql.datasource.split('|');
        const dsClean = parts[0].replace(/\\/g, '/').trim();
        const dsBase = path.basename(dsClean).toLowerCase();
        const layerOpt = parts.slice(1).find((p) => p.startsWith('layername='));
        const targetTable = layerOpt ? layerOpt.slice('layername='.length) : null;

        const geoMatch = geojsonEntries.find((g) => !usedGeo.has(g.name) && (g.name.toLowerCase() === dsClean.toLowerCase() || g.base === dsBase));
        if (geoMatch) {
          usedGeo.add(geoMatch.name);
          layers.push(...parseGeoJsonBuffer(geoMatch.data, geoMatch.base, idx, ql, sourceCrs));
          return;
        }

        const gpkgMatch = gpkgEntries.find((g) => g.name.toLowerCase() === dsClean.toLowerCase() || g.base === dsBase);
        if (gpkgMatch) {
          if (!gpkgSchemas.has(gpkgMatch.name)) gpkgSchemas.set(gpkgMatch.name, new Map());
          const tKey = targetTable || ql.name;
          gpkgSchemas.get(gpkgMatch.name).set(tKey, ql);
          gpkgSchemas.get(gpkgMatch.name).set(tKey.toLowerCase(), ql);
          return;
        }

        unmatchedQgs.push({ ql, dsBase });
      });
    }

    for (const gp of gpkgEntries) {
      const schemas = gpkgSchemas.get(gp.name) || null;
      const gpLayers = await parseGeoPackageBuffer(gp.data, gp.base, sourceCrs, schemas);
      layers.push(...gpLayers);
    }

    geojsonEntries.forEach((g, idx) => {
      if (usedGeo.has(g.name)) return;
      layers.push(...parseGeoJsonBuffer(g.data, g.base, layers.length + idx, null, sourceCrs));
    });

    for (const { ql, dsBase } of unmatchedQgs) {
      layers.push({
        name: ql.name,
        geometry: ql.geometry,
        style: ql.geometry === 'point' ? { color: ql.color, radius: 9 } : { color: ql.color, weight: 3, fillOpacity: 0.18 },
        fields: ql.fields.map(({ origKey, ...rest }) => { void origKey; return rest; }),
        features: [],
      });
      warnings.push(`Couche « ${ql.name} » : structure importée sans données (${dsBase || 'source externe'} absente de l'archive .qgz).`);
    }

    if (!layers.length) {
      throw new Error('Aucune couche vectorielle, GeoPackage ou GeoJSON exploitable trouvée dans cette archive .qgz.');
    }
    return { projectName, layers, warnings };
  }

  if (ext === '.shp' || ext === '.zip') {
    throw new Error(`Format ${ext} non supporté directement. Dans QGIS : exportez la couche en GeoPackage (.gpkg) ou GeoJSON (.geojson).`);
  }

  throw new Error('Format non supporté. Utilisez un fichier .gpkg, .geojson, .json, .qgz ou .qgs.');
}

// --- Reprojection et alignement d'une couche déjà importée ------------------

export function transformPointToWgs84(pt, crsCode = 'EPSG:4326') {
  const x = Number(pt?.[0]);
  const y = Number(pt?.[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('Coordonnées cibles invalides');
  }
  const norm = normalizeCrsInput(crsCode) || 'EPSG:4326';
  const def = ensureProjDef(norm);
  if (!def) throw new Error(`SCR cible inconnu : « ${crsCode} »`);
  const out = def === 'EPSG:4326' ? [x, y] : proj4(def, 'EPSG:4326', [x, y]);
  if (!Number.isFinite(out[0]) || !Number.isFinite(out[1]) || Math.abs(out[0]) > 180 || Math.abs(out[1]) > 90) {
    throw new Error(`Les coordonnées saisies (${x}, ${y}) en ${norm} sortent du domaine WGS84. Vérifiez l'ordre X/Y et le SCR.`);
  }
  return out;
}

function fixFrenchLambertZone(crsCode, samplePt) {
  const m = /^EPSG:2757([1-4])$/.exec(String(crsCode || '').trim());
  if (!m || !Array.isArray(samplePt) || samplePt.length < 2) return null;
  const x = Number(samplePt[0]);
  const y = Number(samplePt[1]);
  // En France métropolitaine, Lambert Carto (2757x) a Y > 900 000 m, tandis que Lambert Zone (2756x) a Y < 600 000 m.
  if (Number.isFinite(x) && Number.isFinite(y) && x > 0 && x < 1400000 && y > -100000 && y < 600000) {
    return `EPSG:2756${m[1]}`;
  }
  return null;
}

function firstCoordOfFeatures(features) {
  for (const f of features) {
    const g = f?.geometry;
    if (!g) continue;
    let pt = null;
    if (g.type === 'Point') pt = g.coordinates;
    else if (g.type === 'LineString') pt = g.coordinates?.[0];
    else if (g.type === 'Polygon') pt = g.coordinates?.[0]?.[0];
    else if (g.type === 'MultiPoint') pt = g.coordinates?.[0];
    else if (g.type === 'MultiLineString') pt = g.coordinates?.[0]?.[0];
    else if (g.type === 'MultiPolygon') pt = g.coordinates?.[0]?.[0]?.[0];
    if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(+pt[0]) && Number.isFinite(+pt[1])) {
      return [+pt[0], +pt[1]];
    }
  }
  return null;
}

function bboxOfFeatures(features) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const visit = (pt) => {
    if (!Array.isArray(pt) || pt.length < 2) return;
    const x = +pt[0], y = +pt[1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const f of features) {
    const g = f?.geometry;
    if (!g) continue;
    if (g.type === 'Point') visit(g.coordinates);
    else if (g.type === 'LineString') g.coordinates.forEach(visit);
    else if (g.type === 'Polygon') g.coordinates.forEach((ring) => ring.forEach(visit));
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY, span: Math.max(maxX - minX, maxY - minY) };
}

function mapFeatureGeometries(features, transformCoord) {
  return features.map((f) => {
    const g = f.geometry;
    if (g.type === 'Point') {
      return { type: 'Point', coordinates: transformCoord(g.coordinates) };
    }
    if (g.type === 'LineString') {
      return { type: 'LineString', coordinates: g.coordinates.map(transformCoord) };
    }
    if (g.type === 'Polygon') {
      return { type: 'Polygon', coordinates: g.coordinates.map((ring) => ring.map(transformCoord)) };
    }
    return g;
  });
}

export function reprojectLayerGeometries(features, opts = {}) {
  if (!features.length) return [];

  const mode = opts.mode || (
    opts.targetX !== undefined || opts.targetY !== undefined
      ? 'align'
      : (!opts.fromCrs && !opts.toCrs ? 'align' : 'crs')
  );
  const dx = Number.isFinite(+opts.offsetX) ? +opts.offsetX : 0;
  const dy = Number.isFinite(+opts.offsetY) ? +opts.offsetY : 0;

  if (mode === 'align') {
    let hasTarget = opts.targetX !== undefined && opts.targetX !== null && String(opts.targetX).trim() !== ''
      && opts.targetY !== undefined && opts.targetY !== null && String(opts.targetY).trim() !== '';

    if (hasTarget) {
      const refPt = Array.isArray(opts.sourcePoint) && opts.sourcePoint.length >= 2
        ? [Number(opts.sourcePoint[0]), Number(opts.sourcePoint[1])]
        : firstCoordOfFeatures(features);
      if (!refPt || !Number.isFinite(refPt[0]) || !Number.isFinite(refPt[1])) {
        throw new Error('Point de référence introuvable dans la couche');
      }
      const targetWgs = transformPointToWgs84([opts.targetX, opts.targetY], opts.targetCrs || 'EPSG:4326');
      const cosLat = Math.max(0.05, Math.cos((targetWgs[1] * Math.PI) / 180));
      const dLon = (targetWgs[0] - refPt[0]) + (dx ? dx / (111320 * cosLat) : 0);
      const dLat = (targetWgs[1] - refPt[1]) + (dy ? dy / 111320 : 0);

      return mapFeatureGeometries(features, (pt) => {
        const x = Number(pt[0]) + dLon;
        const y = Number(pt[1]) + dLat;
        if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) {
          throw new Error(`Le déplacement sort du domaine WGS84 (${x.toFixed(4)}, ${y.toFixed(4)}).`);
        }
        return [x, y];
      });
    }

    if (!dx && !dy) {
      throw new Error('Saisissez des coordonnées cibles ou un décalage en mètres non nul.');
    }
    return mapFeatureGeometries(features, (pt) => {
      let x = Number(pt[0]);
      let y = Number(pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error('Coordonnée invalide dans la couche');
      }
      const cosLat = Math.max(0.05, Math.cos((y * Math.PI) / 180));
      y += dy / 111320;
      x += dx / (111320 * cosLat);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) {
        throw new Error(`Le décalage sort du domaine WGS84 (${x.toFixed(4)}, ${y.toFixed(4)}).`);
      }
      return [x, y];
    });
  }

  // Mode 'crs' : changement de projection
  const fromNorm = normalizeCrsInput(opts.fromCrs) || 'EPSG:4326';
  const toNorm = normalizeCrsInput(opts.toCrs) || 'EPSG:4326';

  const fromDef = ensureProjDef(fromNorm);
  if (!fromDef) throw new Error(`SCR source inconnu : « ${opts.fromCrs} »`);
  const toDef = ensureProjDef(toNorm);
  if (!toDef) throw new Error(`SCR cible inconnu : « ${opts.toCrs} »`);

  const sample = firstCoordOfFeatures(features);
  if (fromDef === 'EPSG:4326' && toDef !== 'EPSG:4326' && sample && Math.abs(sample[0]) <= 180 && Math.abs(sample[1]) <= 90) {
    throw new Error(
      `Les coordonnées actuelles sont déjà en degrés WGS84 (${sample[0].toFixed(4)}, ${sample[1].toFixed(4)}). `
      + `Passer directement de EPSG:4326 vers ${toNorm} interpréterait des degrés comme des mètres et écraserait toute la couche. `
      + `Utilisez plutôt l'onglet « Aligner / Déplacer » pour repositionner la couche.`
    );
  }

  const invProj = fromDef === 'EPSG:4326' ? null : proj4('EPSG:4326', fromDef);
  const fwdProj = toDef === 'EPSG:4326' ? null : proj4(toDef, 'EPSG:4326');
  const beforeBox = bboxOfFeatures(features);

  const nextGeoms = mapFeatureGeometries(features, (pt) => {
    let x = Number(pt[0]);
    let y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('Coordonnée invalide dans la couche');
    }
    if (invProj) {
      const raw = invProj.forward([x, y]);
      x = raw[0];
      y = raw[1];
    }
    if (fwdProj) {
      const wgs = fwdProj.forward([x, y]);
      x = wgs[0];
      y = wgs[1];
    }
    if (dx || dy) {
      const cosLat = Math.max(0.05, Math.cos((y * Math.PI) / 180));
      y += dy / 111320;
      x += dx / (111320 * cosLat);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) {
      throw new Error(`Les coordonnées résultantes sortent de WGS84 (${x.toFixed(2)}, ${y.toFixed(2)}). Vérifiez les SCR sélectionnés.`);
    }
    return [x, y];
  });

  if (beforeBox && beforeBox.span > 1e-4) {
    const afterBox = bboxOfFeatures(nextGeoms.map((geometry) => ({ geometry })));
    if (afterBox && afterBox.span < 1e-6) {
      throw new Error('Cette combinaison de SCR écraserait toute la couche sur un point minuscule. Opération annulée.');
    }
  }
  return nextGeoms;
}
