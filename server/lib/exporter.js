// Exportateur GeoPackage (.gpkg) et Excel (.xlsx) avec statut de recensement.
import ExcelJS from 'exceljs';
import proj4 from 'proj4';
import { KNOWN_CRS, getSql, ensureProjDef, resolveCrsCode } from './importer.js';

const WGS84_WKT = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563,AUTHORITY["EPSG","7030"]],AUTHORITY["EPSG","6326"]],PRIMEM["Greenwich",0,AUTHORITY["EPSG","8901"]],UNIT["degree",0.0174532925199433,AUTHORITY["EPSG","9122"]],AXIS["Latitude",NORTH],AXIS["Longitude",EAST],AUTHORITY["EPSG","4326"]]';

function slugName(str, fallback = 'export') {
  const s = String(str || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 44);
  return s || fallback;
}

function sqlTableName(name, used) {
  let base = slugName(name, 'couche').toLowerCase();
  if (!/^[a-z]/.test(base)) base = 'c_' + base;
  if (base.startsWith('gpkg_') || base.startsWith('sqlite_')) base = 'lyr_' + base;
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 42)}_${n++}`;
  }
  used.add(candidate);
  return candidate;
}

function sqlColName(raw, used) {
  let base = slugName(raw, 'champ');
  if (!/^[a-zA-Z_]/.test(base)) base = 'c_' + base;
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base.slice(0, 38)}_${n++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function collectLayerColumns(layer, feats) {
  const cols = [];
  const seenKeys = new Set();
  for (const fd of (layer.fields || [])) {
    seenKeys.add(fd.id);
    cols.push({
      propKey: fd.id,
      label: fd.label || fd.id,
      type: fd.type || 'text',
    });
  }
  // Inclure aussi les éventuelles propriétés libres présentes sur les éléments
  for (const f of feats) {
    for (const k of Object.keys(f.properties || {})) {
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      cols.push({ propKey: k, label: k, type: 'text' });
    }
  }
  return cols;
}

function featureCenterWgs84(f) {
  const g = f?.geometry;
  if (!g) return null;
  if (g.type === 'Point' && Array.isArray(g.coordinates)) {
    return [g.coordinates[0], g.coordinates[1]];
  }
  if (g.type === 'LineString' && Array.isArray(g.coordinates) && g.coordinates.length) {
    const mid = g.coordinates[Math.floor(g.coordinates.length / 2)];
    return [mid[0], mid[1]];
  }
  if (g.type === 'Polygon' && Array.isArray(g.coordinates?.[0]) && g.coordinates[0].length) {
    const ring = g.coordinates[0];
    let sx = 0;
    let sy = 0;
    for (const p of ring) { sx += p[0]; sy += p[1]; }
    return [sx / ring.length, sy / ring.length];
  }
  return null;
}

// --- GeoPackage (.gpkg) -----------------------------------------------------

function transformCoords(pt, projector) {
  const x = Number(pt[0]);
  const y = Number(pt[1]);
  if (!projector) return [x, y];
  const out = projector.forward([x, y]);
  return [Number(out[0]), Number(out[1])];
}

function closeRing(pts) {
  if (pts.length < 3) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return [...pts, [first[0], first[1]]];
  }
  return pts;
}

function encodeWkb(geometry, projector) {
  const chunks = [];
  const pushU8 = (v) => { const b = Buffer.allocUnsafe(1); b.writeUInt8(v, 0); chunks.push(b); };
  const pushU32 = (v) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0, 0); chunks.push(b); };
  const pushF64 = (v) => { const b = Buffer.allocUnsafe(8); b.writeDoubleLE(v, 0); chunks.push(b); };

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const track = ([x, y]) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  if (geometry.type === 'Point') {
    const pt = transformCoords(geometry.coordinates, projector);
    track(pt);
    pushU8(1); // little endian
    pushU32(1); // wkbPoint
    pushF64(pt[0]);
    pushF64(pt[1]);
  } else if (geometry.type === 'LineString') {
    const pts = geometry.coordinates.map((p) => { const tp = transformCoords(p, projector); track(tp); return tp; });
    pushU8(1);
    pushU32(2); // wkbLineString
    pushU32(pts.length);
    for (const [x, y] of pts) { pushF64(x); pushF64(y); }
  } else if (geometry.type === 'Polygon') {
    const rings = geometry.coordinates.map((r) => closeRing(r.map((p) => { const tp = transformCoords(p, projector); track(tp); return tp; })));
    pushU8(1);
    pushU32(3); // wkbPolygon
    pushU32(rings.length);
    for (const ring of rings) {
      pushU32(ring.length);
      for (const [x, y] of ring) { pushF64(x); pushF64(y); }
    }
  } else {
    return null;
  }

  return { wkb: Buffer.concat(chunks), bbox: [minX, minY, maxX, maxY] };
}

function encodeGpkgGeometry(geometry, srsId, projector) {
  const res = encodeWkb(geometry, projector);
  if (!res) return null;
  // En-tête GeoPackage Binary ("GP") : 8 octets + enveloppe XY (32 octets)
  const hdr = Buffer.allocUnsafe(40);
  hdr.writeUInt8(0x47, 0); // 'G'
  hdr.writeUInt8(0x50, 1); // 'P'
  hdr.writeUInt8(0, 2);    // version 0
  hdr.writeUInt8(0x03, 3); // little-endian WKB (1) + enveloppe XY (1 << 1)
  hdr.writeInt32LE(srsId, 4);
  hdr.writeDoubleLE(res.bbox[0], 8);  // minX
  hdr.writeDoubleLE(res.bbox[2], 16); // maxX
  hdr.writeDoubleLE(res.bbox[1], 24); // minY
  hdr.writeDoubleLE(res.bbox[3], 32); // maxY
  return { blob: new Uint8Array(Buffer.concat([hdr, res.wkb])), bbox: res.bbox };
}

function gpkgGeometryTypeName(kind) {
  if (kind === 'point') return 'POINT';
  if (kind === 'line') return 'LINESTRING';
  if (kind === 'polygon') return 'POLYGON';
  return 'GEOMETRY';
}

function sqlTypeForField(type) {
  if (type === 'number') return 'REAL';
  if (type === 'boolean') return 'BOOLEAN';
  return 'TEXT';
}

export async function buildGeoPackageExport({ project, layers, features, targetCrs = 'EPSG:4326', resolveUser }) {
  const SQL = await getSql();
  const db = new SQL.Database();

  try {
    const crsNorm = resolveCrsCode(targetCrs) || 'EPSG:4326';
    const def = ensureProjDef(crsNorm);
    const epsgMatch = /^EPSG:(\d+)$/.exec(crsNorm);
    const srsId = (def && epsgMatch) ? Number(epsgMatch[1]) : 4326;
    const projector = (srsId !== 4326 && def) ? proj4('EPSG:4326', def) : null;

    db.run('PRAGMA application_id = 1196444487;'); // 'GPKG'
    db.run('PRAGMA user_version = 10200;');

    db.run(`
      CREATE TABLE gpkg_spatial_ref_sys (
        srs_name TEXT NOT NULL,
        srs_id INTEGER NOT NULL PRIMARY KEY,
        organization TEXT NOT NULL,
        organization_coordsys_id INTEGER NOT NULL,
        definition TEXT NOT NULL,
        description TEXT
      );
      CREATE TABLE gpkg_contents (
        table_name TEXT NOT NULL PRIMARY KEY,
        data_type TEXT NOT NULL,
        identifier TEXT UNIQUE,
        description TEXT DEFAULT '',
        last_change DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        min_x DOUBLE,
        min_y DOUBLE,
        max_x DOUBLE,
        max_y DOUBLE,
        srs_id INTEGER,
        CONSTRAINT fk_gc_r_srs_id FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
      );
      CREATE TABLE gpkg_geometry_columns (
        table_name TEXT NOT NULL,
        column_name TEXT NOT NULL,
        geometry_type_name TEXT NOT NULL,
        srs_id INTEGER NOT NULL,
        z TINYINT NOT NULL,
        m TINYINT NOT NULL,
        CONSTRAINT pk_geom_cols PRIMARY KEY (table_name, column_name),
        CONSTRAINT fk_gc_tn FOREIGN KEY (table_name) REFERENCES gpkg_contents(table_name),
        CONSTRAINT fk_gc_srs FOREIGN KEY (srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id)
      );
    `);

    const insertSrs = db.prepare(
      'INSERT INTO gpkg_spatial_ref_sys (srs_name, srs_id, organization, organization_coordsys_id, definition, description) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertSrs.run(['Undefined cartesian SRS', -1, 'NONE', -1, 'undefined', 'undefined cartesian coordinate reference system']);
    insertSrs.run(['Undefined geographic SRS', 0, 'NONE', 0, 'undefined', 'undefined geographic coordinate reference system']);
    insertSrs.run(['WGS 84 geodetic', 4326, 'EPSG', 4326, WGS84_WKT, 'longitude/latitude coordinates in decimal degrees on the WGS 84 spheroid']);
    if (srsId !== 4326) {
      const projStr = KNOWN_CRS[crsNorm] || (typeof def === 'string' && def.startsWith('+') ? def : '');
      const wktOrPlaceholder = `PROJCS["${crsNorm}",EXTENSION["PROJ4","${String(projStr || '')}"]]`;
      insertSrs.run([crsNorm, srsId, 'EPSG', srsId, wktOrPlaceholder, `Projection ${crsNorm}`]);
    }
    insertSrs.free();

    const usedTables = new Set();
    const usedIdentifiers = new Set();

    for (const layer of layers) {
      const layerFeats = features.filter((f) => f.layerId === layer.id);
      const tableName = sqlTableName(layer.name, usedTables);

      let identifier = String(layer.name || tableName).slice(0, 60);
      if (usedIdentifiers.has(identifier)) identifier = `${identifier} (${tableName})`;
      usedIdentifiers.add(identifier);

      const cols = collectLayerColumns(layer, layerFeats);
      const usedColNames = new Set(['fid', 'geom']);
      const colDefs = cols.map((c) => {
        const sqlCol = sqlColName(c.label || c.propKey, usedColNames);
        return { ...c, sqlCol, sqlType: sqlTypeForField(c.type) };
      });

      const colUpdated = sqlColName('mis_a_jour', usedColNames);
      const colUpdatedBy = sqlColName('modifie_par', usedColNames);
      const colUpdatedAt = sqlColName('modifie_le', usedColNames);
      const colAppId = sqlColName('feature_id', usedColNames);

      const ddlCols = [
        '"fid" INTEGER PRIMARY KEY AUTOINCREMENT',
        '"geom" BLOB',
        ...colDefs.map((c) => `"${c.sqlCol}" ${c.sqlType}`),
        `"${colUpdated}" BOOLEAN`,
        `"${colUpdatedBy}" TEXT`,
        `"${colUpdatedAt}" TEXT`,
        `"${colAppId}" TEXT`,
      ];
      db.run(`CREATE TABLE "${tableName}" (${ddlCols.join(', ')});`);

      const allInsertCols = ['geom', ...colDefs.map((c) => c.sqlCol), colUpdated, colUpdatedBy, colUpdatedAt, colAppId];
      const placeholders = allInsertCols.map(() => '?').join(', ');
      const stmt = db.prepare(`INSERT INTO "${tableName}" (${allInsertCols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders})`);

      let tMinX = Infinity, tMinY = Infinity, tMaxX = -Infinity, tMaxY = -Infinity;
      for (const f of layerFeats) {
        const encoded = encodeGpkgGeometry(f.geometry, srsId, projector);
        if (!encoded) continue;
        const [fx0, fy0, fx1, fy1] = encoded.bbox;
        if (fx0 < tMinX) tMinX = fx0;
        if (fy0 < tMinY) tMinY = fy0;
        if (fx1 > tMaxX) tMaxX = fx1;
        if (fy1 > tMaxY) tMaxY = fy1;

        const attrVals = colDefs.map((c) => {
          const v = f.properties?.[c.propKey];
          if (v === undefined || v === null || v === '') return null;
          if (c.type === 'boolean') return v ? 1 : 0;
          if (c.type === 'number') {
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
          }
          return typeof v === 'boolean' ? (v ? 1 : 0) : String(v);
        });
        const updFlag = f.isUpdated ? 1 : 0;
        const updBy = resolveUser ? resolveUser(f.updatedBy) : (f.updatedBy || '');
        const updAt = f.updatedAt ? new Date(f.updatedAt).toISOString() : '';
        stmt.run([encoded.blob, ...attrVals, updFlag, updBy, updAt, f.id]);
      }
      stmt.free();

      const hasBounds = Number.isFinite(tMinX);
      db.run(
        `INSERT INTO gpkg_contents (table_name, data_type, identifier, description, last_change, min_x, min_y, max_x, max_y, srs_id)
         VALUES (?, 'features', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          tableName,
          identifier,
          `Projet ${project.name} — ${layer.name}`,
          new Date().toISOString(),
          hasBounds ? tMinX : null,
          hasBounds ? tMinY : null,
          hasBounds ? tMaxX : null,
          hasBounds ? tMaxY : null,
          srsId,
        ],
      );
      db.run(
        `INSERT INTO gpkg_geometry_columns (table_name, column_name, geometry_type_name, srs_id, z, m)
         VALUES (?, 'geom', ?, ?, 0, 0)`,
        [tableName, gpkgGeometryTypeName(layer.geometry), srsId],
      );
    }

    return Buffer.from(db.export());
  } finally {
    db.close();
  }
}

// --- Excel (.xlsx) ----------------------------------------------------------

function excelSheetName(raw, used) {
  let clean = String(raw || 'Couche')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Couche';
  clean = clean.slice(0, 31);
  let candidate = clean;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n++})`;
    candidate = clean.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function styleHeaderRow(row) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF0F766E' } },
    };
  });
}

function autoFitColumns(sheet) {
  sheet.columns.forEach((col) => {
    let maxLen = 10;
    col.eachCell({ includeEmpty: false }, (cell) => {
      const s = cell.value === null || cell.value === undefined ? '' : String(cell.value);
      maxLen = Math.max(maxLen, s.length + 3);
    });
    col.width = Math.min(48, Math.max(12, maxLen));
  });
}

export async function buildExcelExport({ project, layers, features, resolveUser }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Data maps';
  wb.created = new Date();

  const usedSheets = new Set(['résumé']);
  const summary = wb.addWorksheet('Résumé');
  summary.views = [{ state: 'frozen', ySplit: 5 }];

  summary.addRow(['Projet', project.name]);
  summary.addRow(['Exporté le', new Date().toLocaleString('fr-FR')]);
  summary.addRow(['Nombre de couches', layers.length]);
  summary.addRow([]);

  summary.getCell('A1').font = { bold: true };
  summary.getCell('A2').font = { bold: true };
  summary.getCell('A3').font = { bold: true };

  const sumHead = summary.addRow(['Couche', 'Géométrie', 'SCR', 'Total éléments', 'Mis à jour', 'Restants', 'Avancement (%)']);
  styleHeaderRow(sumHead);

  for (const layer of layers) {
    const layerFeats = features.filter((f) => f.layerId === layer.id);
    const total = layerFeats.length;
    const updatedCount = layerFeats.filter((f) => !!f.isUpdated).length;
    const pct = total > 0 ? Math.round((updatedCount / total) * 100) : 0;
    summary.addRow([
      layer.name,
      layer.geometry === 'polygon' ? 'Polygone' : (layer.geometry === 'line' ? 'Ligne' : 'Point'),
      layer.crs || 'EPSG:4326',
      total,
      updatedCount,
      total - updatedCount,
      `${pct} %`,
    ]);
  }
  autoFitColumns(summary);

  for (const layer of layers) {
    const layerFeats = features.filter((f) => f.layerId === layer.id);
    const sheet = wb.addWorksheet(excelSheetName(layer.name, usedSheets));
    sheet.views = [{ state: 'frozen', ySplit: 1 }];

    const cols = collectLayerColumns(layer, layerFeats);
    const headers = [
      'ID',
      'Mis à jour',
      ...cols.map((c) => c.label),
      'Modifié par',
      'Date modification',
      'Créé par',
      'Latitude (WGS84)',
      'Longitude (WGS84)',
    ];
    const headRow = sheet.addRow(headers);
    styleHeaderRow(headRow);
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: headers.length },
    };

    for (const f of layerFeats) {
      const center = featureCenterWgs84(f);
      const attrVals = cols.map((c) => {
        const v = f.properties?.[c.propKey];
        if (v === undefined || v === null) return '';
        if (c.type === 'boolean') return v ? 'Oui' : 'Non';
        if (c.type === 'number') {
          const n = Number(v);
          return Number.isFinite(n) ? n : '';
        }
        return typeof v === 'boolean' ? (v ? 'Oui' : 'Non') : v;
      });
      const row = sheet.addRow([
        f.id,
        f.isUpdated ? 'Oui' : 'Non',
        ...attrVals,
        resolveUser ? resolveUser(f.updatedBy) : (f.updatedBy || ''),
        f.updatedAt ? new Date(f.updatedAt).toLocaleString('fr-FR') : '',
        resolveUser ? resolveUser(f.createdBy) : (f.createdBy || ''),
        center ? Number(center[1].toFixed(6)) : '',
        center ? Number(center[0].toFixed(6)) : '',
      ]);
      const statusCell = row.getCell(2);
      if (f.isUpdated) {
        statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
        statusCell.font = { bold: true, color: { argb: 'FF166534' } };
      } else {
        statusCell.font = { color: { argb: 'FF64748B' } };
      }
    }
    autoFitColumns(sheet);
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export { slugName };
