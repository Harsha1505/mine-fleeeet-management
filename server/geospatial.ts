import crypto from 'crypto';
import fs from 'fs';
import { fromFile as geoTiffFromFile } from 'geotiff';
import JSZip from 'jszip';
import proj4 from 'proj4';
import * as shapefile from 'shapefile';
import {
  buildMineDemDirKey,
  buildMineProcessedKey,
  readJson,
  resolveSafeStoragePath,
  saveBuffer,
  saveJson,
} from './storage';

// Register standard WGS84, Web Mercator, and Indian Mining UTM / Kalianpur CRS definitions
proj4.defs([
  ['EPSG:4326', '+proj=longlat +datum=WGS84 +no_defs +type=crs'],
  ['EPSG:3857', '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs +type=crs'],
  ['EPSG:32643', '+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs +type=crs'],
  ['EPSG:32644', '+proj=utm +zone=44 +datum=WGS84 +units=m +no_defs +type=crs'],
  ['EPSG:32645', '+proj=utm +zone=45 +datum=WGS84 +units=m +no_defs +type=crs'],
  ['EPSG:32642', '+proj=utm +zone=42 +datum=WGS84 +units=m +no_defs +type=crs'],
  ['EPSG:24378', '+proj=lcc +lat_1=32.5 +lat_0=32.5 +lon_0=68 +k_0=0.99878641 +x_0=2743195.5 +y_0=914398.5 +a=6377299.151 +rf=300.8017255 +units=m +no_defs'],
  ['EPSG:24379', '+proj=lcc +lat_1=26 +lat_0=26 +lon_0=74 +k_0=0.99878641 +x_0=2743195.5 +y_0=914398.5 +a=6377299.151 +rf=300.8017255 +units=m +no_defs'],
  ['EPSG:24380', '+proj=lcc +lat_1=26 +lat_0=26 +lon_0=90 +k_0=0.99878641 +x_0=2743195.5 +y_0=914398.5 +a=6377299.151 +rf=300.8017255 +units=m +no_defs'],
  ['EPSG:24382', '+proj=lcc +lat_1=19 +lat_0=19 +lon_0=80 +k_0=0.99878641 +x_0=2743195.5 +y_0=914398.5 +a=6377299.151 +rf=300.8017255 +units=m +no_defs'],
]);

export const SUPPORTED_CRS_CODES = [
  'EPSG:4326',
  'EPSG:32644',
  'EPSG:32643',
  'EPSG:32645',
  'EPSG:32642',
  'EPSG:3857',
  'EPSG:24378',
  'EPSG:24379',
  'EPSG:24380',
  'EPSG:24382',
] as const;

export const ALLOWED_GEOLOGICAL_CATEGORIES = [
  'Mine Boundary',
  'Geological Formations',
  'Bench Contours',
  'Elevation',
  'Haul Roads',
  'Loading Zones',
  'Dumping Zones',
  'Crusher Locations',
  'Restricted Areas',
] as const;

export const ELEVATION_ELIGIBLE_CATEGORIES = new Set(['Elevation', 'Bench Contours']);

export interface GeoBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface DemLodLevelInfo {
  level: 0 | 1 | 2;
  width: number;
  height: number;
  storageKey: string;
  bytes: number;
}

export interface DemManifest {
  demId: string;
  mineId: string;
  layerId: string;
  sourceType: 'dem_raster' | 'contour_interpolated';
  sourceLabel: string;
  verificationStatus: 'Verified Survey Data' | 'Uploaded – Not Verified';
  crsCode: string;
  crsUnits: string;
  bounds: GeoBounds;
  minElevationM: number;
  maxElevationM: number;
  sourceWidth: number;
  sourceHeight: number;
  contourFeatureCount?: number;
  interpolationMethod?: string;
  createdAt: string;
  lods: DemLodLevelInfo[];
}

export interface ProcessedLayerResult {
  format: string;
  crsCode: string;
  crsUnits: 'degrees' | 'meters' | 'unknown';
  crsWarning: string | null;
  processingStatus: 'Ready' | 'Warning' | 'Failed';
  verificationStatus: 'Uploaded – Not Verified' | 'User Georeferenced – Pending Verification';
  bounds: Partial<GeoBounds>;
  processedStorageKey: string | null;
  demManifestKey: string | null;
  demManifest: DemManifest | null;
  featureCount: number;
  alignmentNotes: string;
}

export interface GcpPointInput {
  id: string;
  label?: string;
  imageX: number; // pixel or normalized X in image space
  imageY: number; // pixel or normalized Y in image space
  mapLat: number;
  mapLng: number;
  inputCrs?: string;
  inputX?: number;
  inputY?: number;
}

export interface GcpResidualResult {
  id: string;
  label: string;
  imageX: number;
  imageY: number;
  mapLat: number;
  mapLng: number;
  predictedLat: number;
  predictedLng: number;
  dxMeters: number;
  dyMeters: number;
  errorMeters: number;
}

export interface AffineCalibrationResult {
  valid: boolean;
  error?: string;
  warning?: string;
  crsCode: string;
  pointCount: number;
  affineMatrix: {
    // lng = a0 + a1 * x + a2 * y; lat = b0 + b1 * x + b2 * y
    a0: number;
    a1: number;
    a2: number;
    b0: number;
    b1: number;
    b2: number;
  };
  corners: {
    topLeft: { lat: number; lng: number };
    topRight: { lat: number; lng: number };
    bottomRight: { lat: number; lng: number };
    bottomLeft: { lat: number; lng: number };
  };
  bounds: GeoBounds;
  residuals: GcpResidualResult[];
  rmsErrorMeters: number;
  maxResidualMeters: number;
}

const MAX_ZIP_ENTRIES = 25;
const MAX_ZIP_UNCOMPRESSED_BYTES = 80 * 1024 * 1024; // 80 MB bomb guard

export function haversineDistanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function resolveProj4Source(crsCodeOrWkt: string | null | undefined): {
  valid: boolean;
  code: string;
  units: 'degrees' | 'meters' | 'unknown';
  projDef: string | null;
} {
  if (!crsCodeOrWkt || !crsCodeOrWkt.trim()) {
    return { valid: false, code: 'Unknown', units: 'unknown', projDef: null };
  }
  const raw = crsCodeOrWkt.trim();
  const upper = raw.toUpperCase();

  // Direct EPSG code match
  const epsgMatch = upper.match(/EPSG[:\s]*(\d{4,5})/);
  if (epsgMatch) {
    const code = `EPSG:${epsgMatch[1]}`;
    if (proj4.defs(code)) {
      return {
        valid: true,
        code,
        units: code === 'EPSG:4326' ? 'degrees' : 'meters',
        projDef: code,
      };
    }
    // Dynamic UTM WGS84 North (32601..32660) or South (32701..32760)
    const num = Number(epsgMatch[1]);
    if (num >= 32601 && num <= 32660) {
      const zone = num - 32600;
      const def = `+proj=utm +zone=${zone} +datum=WGS84 +units=m +no_defs +type=crs`;
      proj4.defs(code, def);
      return { valid: true, code, units: 'meters', projDef: code };
    }
    if (num >= 32701 && num <= 32760) {
      const zone = num - 32700;
      const def = `+proj=utm +zone=${zone} +south +datum=WGS84 +units=m +no_defs +type=crs`;
      proj4.defs(code, def);
      return { valid: true, code, units: 'meters', projDef: code };
    }
  }

  // WKT string (.prj file)
  if (raw.startsWith('PROJCS[') || raw.startsWith('GEOGCS[') || raw.startsWith('PROJCRS[') || raw.startsWith('GEOGCRS[')) {
    try {
      // Test proj4 parse
      proj4(raw, 'EPSG:4326', [0, 0]);
      const isGeog = raw.startsWith('GEOG');
      const nameMatch = raw.match(/(?:PROJCS|GEOGCS|PROJCRS|GEOGCRS)\["([^"]+)"/);
      return {
        valid: true,
        code: nameMatch ? `WKT:${nameMatch[1]}` : 'WKT:Custom',
        units: isGeog ? 'degrees' : 'meters',
        projDef: raw,
      };
    } catch {
      return { valid: false, code: 'Unrecognized WKT', units: 'unknown', projDef: null };
    }
  }

  return { valid: false, code: raw, units: 'unknown', projDef: null };
}

export function transformPointToWgs84(
  x: number,
  y: number,
  crsCodeOrWkt: string
): { lat: number; lng: number } {
  if (!crsCodeOrWkt || crsCodeOrWkt.toUpperCase() === 'EPSG:4326') {
    return { lng: x, lat: y };
  }
  const resolved = resolveProj4Source(crsCodeOrWkt);
  if (!resolved.valid || !resolved.projDef) {
    throw new Error(`Unsupported coordinate reference system: ${crsCodeOrWkt}`);
  }
  const [lng, lat] = proj4(resolved.projDef, 'EPSG:4326', [x, y]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error(`Coordinate transformation produced non-finite values for ${crsCodeOrWkt}`);
  }
  return { lat, lng };
}

function inspectGeoJsonCoordinateExtent(geojson: any): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  count: number;
  hasZ: boolean;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;
  let hasZ = false;

  const visitCoords = (coords: any) => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const [x, y, z] = coords;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count += 1;
        if (typeof z === 'number' && Number.isFinite(z) && z !== 0) hasZ = true;
      }
      return;
    }
    for (const item of coords) visitCoords(item);
  };

  const visitGeom = (g: any) => {
    if (!g) return;
    if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      g.geometries.forEach(visitGeom);
    } else if (g.coordinates) {
      visitCoords(g.coordinates);
    }
  };

  if (geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    geojson.features.forEach((f: any) => visitGeom(f?.geometry));
  } else if (geojson?.type === 'Feature') {
    visitGeom(geojson.geometry);
  } else {
    visitGeom(geojson);
  }

  return { minX, maxX, minY, maxY, count, hasZ };
}

export function reprojectGeoJsonToWgs84(geojson: any, projDef: string): any {
  if (!projDef || projDef === 'EPSG:4326') return geojson;
  const converter = proj4(projDef, 'EPSG:4326');

  const transformCoords = (coords: any): any => {
    if (!Array.isArray(coords) || coords.length === 0) return coords;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const [lng, lat] = converter.forward([coords[0], coords[1]]);
      return coords.length >= 3 ? [lng, lat, coords[2]] : [lng, lat];
    }
    return coords.map(transformCoords);
  };

  const transformGeom = (g: any): any => {
    if (!g) return g;
    if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      return { ...g, geometries: g.geometries.map(transformGeom) };
    }
    if (g.coordinates) {
      return { ...g, coordinates: transformCoords(g.coordinates) };
    }
    return g;
  };

  if (geojson?.type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    return {
      ...geojson,
      features: geojson.features.map((f: any) => ({
        ...f,
        geometry: transformGeom(f?.geometry),
      })),
    };
  }
  if (geojson?.type === 'Feature') {
    return { ...geojson, geometry: transformGeom(geojson.geometry) };
  }
  return transformGeom(geojson);
}

function validateSpatialAlignment(
  bounds: Partial<GeoBounds>,
  mineCenter: { lat: number; lng: number }
): { warning: string | null; note: string } {
  if (
    bounds.north === undefined ||
    bounds.south === undefined ||
    bounds.east === undefined ||
    bounds.west === undefined
  ) {
    return {
      warning: 'Layer has no geographic bounding box. Georeference or assign CRS before spatial analysis.',
      note: 'Unreferenced spatial extent',
    };
  }
  if (
    Math.abs(bounds.north) > 90 ||
    Math.abs(bounds.south) > 90 ||
    Math.abs(bounds.east) > 180 ||
    Math.abs(bounds.west) > 180
  ) {
    return {
      warning: 'Coordinates fall outside valid WGS84 latitude/longitude bounds (-90..90, -180..180). Check CRS projection.',
      note: 'Out-of-range coordinates detected',
    };
  }
  const cLat = (bounds.north + bounds.south) / 2;
  const cLng = (bounds.east + bounds.west) / 2;
  const distKm = haversineDistanceM(cLat, cLng, mineCenter.lat, mineCenter.lng) / 1000;
  if (distKm > 150) {
    return {
      warning: `Layer centroid is ${distKm.toFixed(1)} km from active mine reference coordinates. Verify CRS or mine assignment.`,
      note: `Offset ${distKm.toFixed(1)} km from mine origin`,
    };
  }
  return {
    warning: null,
    note: `Aligned within ${distKm.toFixed(2)} km of mine reference datum`,
  };
}

/**
 * Safely parse KML XML string into a normalized GeoJSON FeatureCollection
 * preserving optional elevation Z values and Placemark names/attributes.
 */
export function parseKmlToGeoJson(xmlText: string, fallbackName: string): any {
  const features: any[] = [];
  const placemarkRegex = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
  let pmMatch: RegExpExecArray | null;
  let idx = 0;

  while ((pmMatch = placemarkRegex.exec(xmlText)) !== null) {
    const block = pmMatch[1];
    const nameMatch = block.match(/<name>([\s\S]*?)<\/name>/i);
    const pmName = nameMatch ? nameMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : `${fallbackName} #${idx + 1}`;

    // Extract optional elevation from ExtendedData / SimpleData or name (e.g. "194m", "RL 200")
    const elevMatch =
      block.match(/<SimpleData\s+name="(?:ELEV|ELEVATION|CONTOUR|MRL|Z)"[^>]*>([\d.-]+)<\/SimpleData>/i) ||
      block.match(/<Data\s+name="(?:ELEV|ELEVATION|CONTOUR|MRL|Z)"[^>]*>[\s\S]*?<value>([\d.-]+)<\/value>/i);
    const props: Record<string, unknown> = { name: pmName };
    if (elevMatch && Number.isFinite(Number(elevMatch[1]))) {
      props.elevation = Number(elevMatch[1]);
    }

    const coordRegex = /<coordinates>([\s\S]*?)<\/coordinates>/gi;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = coordRegex.exec(block)) !== null) {
      const pts = cMatch[1]
        .trim()
        .split(/\s+/)
        .map((tuple) => {
          const parts = tuple.split(',').map(Number);
          if (parts.length >= 3 && Number.isFinite(parts[2])) {
            return [parts[0], parts[1], parts[2]];
          }
          return [parts[0], parts[1]];
        })
        .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));

      if (pts.length === 1) {
        features.push({
          type: 'Feature',
          properties: props,
          geometry: { type: 'Point', coordinates: pts[0] },
        });
      } else if (pts.length >= 2) {
        const isClosed =
          pts.length >= 4 &&
          Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-7 &&
          Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-7 &&
          /<Polygon\b/i.test(block);
        features.push({
          type: 'Feature',
          properties: props,
          geometry: isClosed
            ? { type: 'Polygon', coordinates: [pts] }
            : { type: 'LineString', coordinates: pts },
        });
      }
    }
    idx += 1;
  }

  // Fallback for KML files without explicit Placemark wrappers
  if (features.length === 0) {
    const matches = Array.from(xmlText.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi));
    matches.forEach((m, i) => {
      const pts = m[1]
        .trim()
        .split(/\s+/)
        .map((t) => t.split(',').map(Number))
        .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { name: `${fallbackName} #${i + 1}` },
          geometry: { type: 'LineString', coordinates: pts },
        });
      }
    });
  }

  return { type: 'FeatureCollection', features };
}

/**
 * Safely unpack ZIP archive with entry count, path traversal, and uncompressed size guards.
 */
async function safeLoadZipEntries(filePath: string): Promise<Map<string, Buffer>> {
  const raw = fs.readFileSync(filePath);
  const zip = await JSZip.loadAsync(raw);
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive exceeds maximum allowed entry count (${MAX_ZIP_ENTRIES}).`);
  }

  let totalBytes = 0;
  const map = new Map<string, Buffer>();
  for (const entry of entries) {
    if (entry.name.includes('..') || entry.name.startsWith('/') || entry.name.includes('\0')) {
      throw new Error(`Unsafe archive entry path rejected: ${entry.name}`);
    }
    const buf = await entry.async('nodebuffer');
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('Archive exceeds maximum uncompressed size limit (80 MB).');
    }
    map.set(entry.name.toLowerCase(), buf);
  }
  return map;
}

/**
 * Server-side progressive multi-LOD DEM pyramid builder for GeoTIFF rasters.
 * Uses windowed/resampled reads (never loads full giant arrays into browser RAM)
 * and persists compact Float32 LOD0 (65x65), LOD1 (129x129), and LOD2 (257x257) files to object/file storage.
 */
export async function processGeoTiffDemToLodPyramid(params: {
  mineId: string;
  layerId: string;
  rawStorageKey: string;
  sourceLabel: string;
  requestedCrs?: string;
  mineCenter: { lat: number; lng: number };
  isElevationLayer: boolean;
}): Promise<{
  crsCode: string;
  crsUnits: 'degrees' | 'meters' | 'unknown';
  crsWarning: string | null;
  bounds: Partial<GeoBounds>;
  demManifestKey: string | null;
  demManifest: DemManifest | null;
  alignmentNotes: string;
}> {
  const fullPath = resolveSafeStoragePath(params.rawStorageKey);
  const tiff = await geoTiffFromFile(fullPath);
  const image = await tiff.getImage();

  const srcWidth = image.getWidth();
  const srcHeight = image.getHeight();
  const geoKeys = image.getGeoKeys?.() ?? {};

  // Detect CRS from GeoTIFF GeoKeys
  let detectedCrsCode = 'Unknown';
  let crsUnits: 'degrees' | 'meters' | 'unknown' = 'unknown';
  let projDef: string | null = null;
  let crsWarning: string | null = null;

  const epsgCandidate =
    geoKeys.ProjectedCSTypeGeoKey && geoKeys.ProjectedCSTypeGeoKey !== 32767
      ? `EPSG:${geoKeys.ProjectedCSTypeGeoKey}`
      : geoKeys.GeographicTypeGeoKey && geoKeys.GeographicTypeGeoKey !== 32767
      ? `EPSG:${geoKeys.GeographicTypeGeoKey}`
      : params.requestedCrs || '';

  if (epsgCandidate) {
    const resolved = resolveProj4Source(epsgCandidate);
    if (resolved.valid) {
      detectedCrsCode = resolved.code;
      crsUnits = resolved.units;
      projDef = resolved.projDef;
    } else {
      detectedCrsCode = epsgCandidate;
      crsWarning = `GeoTIFF CRS (${epsgCandidate}) is not in the built-in projection registry; assign a supported EPSG code.`;
    }
  } else {
    crsWarning = 'GeoTIFF lacks embedded EPSG GeoKeys. Verify or assign CRS before spatial alignment.';
  }

  let bboxRaw: number[] | null = null;
  try {
    bboxRaw = image.getBoundingBox();
  } catch {
    bboxRaw = null;
  }

  let bounds: Partial<GeoBounds> = {};
  if (bboxRaw && bboxRaw.length === 4 && bboxRaw.every(Number.isFinite)) {
    const [minX, minY, maxX, maxY] = bboxRaw;
    if (detectedCrsCode === 'Unknown' && Math.abs(minX) <= 180 && Math.abs(maxX) <= 180 && Math.abs(minY) <= 90 && Math.abs(maxY) <= 90) {
      detectedCrsCode = 'EPSG:4326';
      crsUnits = 'degrees';
      projDef = 'EPSG:4326';
      crsWarning = 'GeoTIFF had no GeoKeys; inferred geographic WGS84 (EPSG:4326) from coordinate range. Please verify CRS.';
    }

    if (projDef && projDef !== 'EPSG:4326') {
      const sw = transformPointToWgs84(minX, minY, projDef);
      const ne = transformPointToWgs84(maxX, maxY, projDef);
      bounds = { south: sw.lat, west: sw.lng, north: ne.lat, east: ne.lng };
    } else if (Math.abs(minX) <= 180 && Math.abs(maxX) <= 180 && Math.abs(minY) <= 90 && Math.abs(maxY) <= 90) {
      bounds = { west: minX, south: minY, east: maxX, north: maxY };
    } else {
      crsWarning =
        crsWarning ??
        'GeoTIFF coordinates appear projected (meters), but no valid EPSG CRS was provided. Assign UTM/projected CRS to align.';
    }
  } else {
    crsWarning = 'GeoTIFF does not contain georeferencing tiepoints or pixel scale metadata.';
  }

  const alignment = validateSpatialAlignment(bounds, params.mineCenter);
  if (alignment.warning) {
    crsWarning = crsWarning ? `${crsWarning} ${alignment.warning}` : alignment.warning;
  }

  // Only build DEM elevation pyramid if layer is explicitly categorized as 'Elevation'
  if (!params.isElevationLayer) {
    return {
      crsCode: detectedCrsCode,
      crsUnits,
      crsWarning,
      bounds,
      demManifestKey: null,
      demManifest: null,
      alignmentNotes: `${srcWidth}×${srcHeight} raster · ${alignment.note}`,
    };
  }

  if (
    bounds.north === undefined ||
    bounds.south === undefined ||
    bounds.east === undefined ||
    bounds.west === undefined
  ) {
    return {
      crsCode: detectedCrsCode,
      crsUnits,
      crsWarning: crsWarning ?? 'Elevation GeoTIFF requires valid geographic bounds before DEM pyramid generation.',
      bounds,
      demManifestKey: null,
      demManifest: null,
      alignmentNotes: `DEM build skipped — missing georeferenced bounds (${srcWidth}×${srcHeight})`,
    };
  }

  const noDataVal = image.getGDALNoData();
  const demId = `DEM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const demDirKey = buildMineDemDirKey(params.mineId, demId);

  const targetSizes: Array<{ level: 0 | 1 | 2; size: number }> = [
    { level: 0, size: Math.min(65, Math.max(17, Math.min(srcWidth, srcHeight))) },
    { level: 1, size: Math.min(129, Math.max(33, Math.min(srcWidth, srcHeight))) },
    { level: 2, size: Math.min(257, Math.max(65, Math.min(srcWidth, srcHeight))) },
  ];

  let globalMin = Infinity;
  let globalMax = -Infinity;
  const lods: DemLodLevelInfo[] = [];

  for (const spec of targetSizes) {
    const rasters = await image.readRasters({
      samples: [0],
      width: spec.size,
      height: spec.size,
      resampleMethod: 'bilinear',
      interleave: true,
    });
    const rawArr = rasters as unknown as ArrayLike<number>;
    const f32 = new Float32Array(spec.size * spec.size);

    let sum = 0;
    let validCount = 0;
    for (let i = 0; i < f32.length; i++) {
      const v = Number(rawArr[i]);
      const isNoData =
        !Number.isFinite(v) ||
        (noDataVal !== null && Math.abs(v - noDataVal) < 1e-4) ||
        v < -500 ||
        v > 9000;
      if (isNoData) {
        f32[i] = Number.NaN;
      } else {
        f32[i] = v;
        sum += v;
        validCount += 1;
        if (v < globalMin) globalMin = v;
        if (v > globalMax) globalMax = v;
      }
    }

    const fillMean = validCount > 0 ? sum / validCount : 200;
    for (let i = 0; i < f32.length; i++) {
      if (!Number.isFinite(f32[i])) f32[i] = fillMean;
    }

    const lodKey = `${demDirKey}/lod${spec.level}.f32`;
    const saved = saveBuffer(lodKey, new Uint8Array(f32.buffer));
    lods.push({
      level: spec.level,
      width: spec.size,
      height: spec.size,
      storageKey: saved.key,
      bytes: saved.bytes,
    });
  }

  if (!Number.isFinite(globalMin) || !Number.isFinite(globalMax)) {
    throw new Error('GeoTIFF Elevation raster contains no valid numeric elevation values.');
  }

  const manifest: DemManifest = {
    demId,
    mineId: params.mineId,
    layerId: params.layerId,
    sourceType: 'dem_raster',
    sourceLabel: params.sourceLabel,
    verificationStatus: 'Uploaded – Not Verified',
    crsCode: detectedCrsCode,
    crsUnits,
    bounds: bounds as GeoBounds,
    minElevationM: Number(globalMin.toFixed(2)),
    maxElevationM: Number(globalMax.toFixed(2)),
    sourceWidth: srcWidth,
    sourceHeight: srcHeight,
    createdAt: new Date().toISOString(),
    lods,
  };

  const manifestKey = `${demDirKey}/manifest.json`;
  saveJson(manifestKey, manifest);

  return {
    crsCode: detectedCrsCode,
    crsUnits,
    crsWarning,
    bounds,
    demManifestKey: manifestKey,
    demManifest: manifest,
    alignmentNotes: `Multi-LOD DEM pyramid built (${srcWidth}×${srcHeight} -> LOD0..2, ${manifest.minElevationM}–${manifest.maxElevationM} mRL) · ${alignment.note}`,
  };
}

/**
 * Extract numeric elevation samples from a Bench Contours GeoJSON FeatureCollection
 * and build a multi-LOD interpolated DEM pyramid using Inverse Distance Weighting (IDW).
 * Strictly enforces numeric elevation presence and stamps as derived contour interpolation.
 */
export function buildDemPyramidFromContours(params: {
  mineId: string;
  layerId: string;
  processedStorageKey: string;
  crsCode: string;
  sourceLabel: string;
}): { manifestKey: string; manifest: DemManifest } {
  const geojson = readJson<any>(params.processedStorageKey);
  if (!geojson || !Array.isArray(geojson.features) || geojson.features.length === 0) {
    throw new Error('Contour layer contains no valid GeoJSON features.');
  }

  const samples: Array<{ lng: number; lat: number; elev: number }> = [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  const extractPropElev = (props: Record<string, unknown> | null | undefined): number | null => {
    if (!props) return null;
    for (const key of Object.keys(props)) {
      if (/^(elev|elevation|contour|z|mrl|rl|height|level)$/i.test(key)) {
        const val = Number(props[key]);
        if (Number.isFinite(val)) return val;
      }
    }
    return null;
  };

  const addSample = (coord: number[], propElev: number | null) => {
    if (coord.length < 2) return;
    const [lng, lat, z] = coord;
    const elev =
      typeof z === 'number' && Number.isFinite(z) && z !== 0
        ? z
        : propElev;
    if (elev === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    samples.push({ lng, lat, elev });
  };

  let contourFeaturesWithElev = 0;
  for (const feat of geojson.features) {
    const propElev = extractPropElev(feat?.properties);
    const geom = feat?.geometry;
    if (!geom) continue;
    const beforeCount = samples.length;

    const walk = (c: any) => {
      if (!Array.isArray(c) || c.length === 0) return;
      if (typeof c[0] === 'number') {
        addSample(c, propElev);
        return;
      }
      // Subsample dense polylines slightly so server IDW stays fast
      const step = c.length > 60 && typeof c[0]?.[0] === 'number' ? Math.ceil(c.length / 40) : 1;
      for (let i = 0; i < c.length; i += step) {
        walk(c[i]);
      }
    };
    walk(geom.coordinates);
    if (samples.length > beforeCount) contourFeaturesWithElev += 1;
  }

  if (samples.length < 6 || contourFeaturesWithElev < 2) {
    throw new Error(
      'Contour layer does not contain sufficient numeric elevation attributes (ELEV, CONTOUR, MRL, or Z coordinates) to reconstruct terrain.'
    );
  }

  // Cap sample set deterministically to 1,200 points for responsive server IDW
  const decimated =
    samples.length > 1200
      ? samples.filter((_, idx) => idx % Math.ceil(samples.length / 1200) === 0)
      : samples;

  const latPad = Math.max(0.0002, (maxLat - minLat) * 0.04);
  const lngPad = Math.max(0.0002, (maxLng - minLng) * 0.04);
  const bounds: GeoBounds = {
    south: minLat - latPad,
    north: maxLat + latPad,
    west: minLng - lngPad,
    east: maxLng + lngPad,
  };

  const demId = `DEM-CNT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const demDirKey = buildMineDemDirKey(params.mineId, demId);

  const idwEvaluate = (lat: number, lng: number): number => {
    let wSum = 0;
    let vSum = 0;
    for (let i = 0; i < decimated.length; i++) {
      const s = decimated[i];
      const dLat = s.lat - lat;
      const dLng = s.lng - lng;
      const d2 = dLat * dLat + dLng * dLng;
      if (d2 < 1e-12) return s.elev;
      const w = 1 / (d2 * Math.sqrt(d2)); // power = 3 for crisp bench steps
      wSum += w;
      vSum += w * s.elev;
    }
    return wSum > 0 ? vSum / wSum : decimated[0].elev;
  };

  const lodSpecs: Array<{ level: 0 | 1 | 2; size: number }> = [
    { level: 0, size: 65 },
    { level: 1, size: 129 },
    { level: 2, size: 193 },
  ];

  let minElev = Infinity;
  let maxElev = -Infinity;
  const lods: DemLodLevelInfo[] = [];

  for (const spec of lodSpecs) {
    const grid = new Float32Array(spec.size * spec.size);
    for (let row = 0; row < spec.size; row++) {
      const v = row / (spec.size - 1);
      const lat = bounds.north - v * (bounds.north - bounds.south);
      for (let col = 0; col < spec.size; col++) {
        const u = col / (spec.size - 1);
        const lng = bounds.west + u * (bounds.east - bounds.west);
        const elev = idwEvaluate(lat, lng);
        grid[row * spec.size + col] = elev;
        if (elev < minElev) minElev = elev;
        if (elev > maxElev) maxElev = elev;
      }
    }
    const lodKey = `${demDirKey}/lod${spec.level}.f32`;
    const saved = saveBuffer(lodKey, new Uint8Array(grid.buffer));
    lods.push({
      level: spec.level,
      width: spec.size,
      height: spec.size,
      storageKey: saved.key,
      bytes: saved.bytes,
    });
  }

  const manifest: DemManifest = {
    demId,
    mineId: params.mineId,
    layerId: params.layerId,
    sourceType: 'contour_interpolated',
    sourceLabel: `Interpolated Surface – Derived from Survey Contours (${params.sourceLabel})`,
    verificationStatus: 'Uploaded – Not Verified',
    crsCode: params.crsCode,
    crsUnits: 'degrees',
    bounds,
    minElevationM: Number(minElev.toFixed(2)),
    maxElevationM: Number(maxElev.toFixed(2)),
    sourceWidth: 193,
    sourceHeight: 193,
    contourFeatureCount: contourFeaturesWithElev,
    interpolationMethod: 'Inverse Distance Weighting (IDW p=3)',
    createdAt: new Date().toISOString(),
    lods,
  };

  const manifestKey = `${demDirKey}/manifest.json`;
  saveJson(manifestKey, manifest);
  return { manifestKey, manifest };
}

/**
 * Unified GIS file processor supporting GeoTIFF, KML/KMZ, Shapefile ZIP, GeoJSON, PDF, PNG/JPG.
 * Stores processed vectors & DEM pyramids in file storage — NEVER embeds large blobs in SQLite.
 */
export async function ingestAndProcessGeoLayer(params: {
  mineId: string;
  layerId: string;
  layerCategory: string;
  originalName: string;
  rawStorageKey: string;
  requestedCrs?: string;
  mineCenter: { lat: number; lng: number };
}): Promise<ProcessedLayerResult> {
  const ext = params.originalName.split('.').pop()?.toUpperCase() || 'BIN';
  const fullRawPath = resolveSafeStoragePath(params.rawStorageKey);

  // 1. Non-georeferenced PDF / PNG / JPG mine plans — NEVER assume coordinates
  if (ext === 'PDF' || ext === 'PNG' || ext === 'JPG' || ext === 'JPEG') {
    return {
      format: ext,
      crsCode: 'Unreferenced Plan',
      crsUnits: 'unknown',
      crsWarning:
        'Non-georeferenced document/image. Complete Ground Control Point (GCP) calibration (>= 3 non-collinear points) before treating as a spatial layer.',
      processingStatus: 'Warning',
      verificationStatus: 'Uploaded – Not Verified',
      bounds: {},
      processedStorageKey: null,
      demManifestKey: null,
      demManifest: null,
      featureCount: 0,
      alignmentNotes: 'Pending Ground Control Point georeferencing',
    };
  }

  // 2. GeoTIFF Raster / DEM
  if (ext === 'TIF' || ext === 'TIFF') {
    const res = await processGeoTiffDemToLodPyramid({
      mineId: params.mineId,
      layerId: params.layerId,
      rawStorageKey: params.rawStorageKey,
      sourceLabel: params.originalName,
      requestedCrs: params.requestedCrs,
      mineCenter: params.mineCenter,
      isElevationLayer: params.layerCategory === 'Elevation',
    });

    return {
      format: 'GEOTIFF',
      crsCode: res.crsCode,
      crsUnits: res.crsUnits,
      crsWarning: res.crsWarning,
      processingStatus: res.crsWarning ? 'Warning' : 'Ready',
      verificationStatus: 'Uploaded – Not Verified',
      bounds: res.bounds,
      processedStorageKey: null,
      demManifestKey: res.demManifestKey,
      demManifest: res.demManifest,
      featureCount: res.demManifest ? res.demManifest.lods.length : 1,
      alignmentNotes: res.alignmentNotes,
    };
  }

  // 3. Vector GIS formats (GeoJSON, KML, KMZ, Shapefile ZIP)
  let rawGeoJson: any = null;
  let detectedCrsInput: string | undefined = params.requestedCrs;
  let formatLabel = ext;

  if (ext === 'GEOJSON' || ext === 'JSON') {
    formatLabel = 'GEOJSON';
    rawGeoJson = JSON.parse(fs.readFileSync(fullRawPath, 'utf-8'));
    const embeddedCrs = rawGeoJson?.crs?.properties?.name;
    if (!detectedCrsInput && typeof embeddedCrs === 'string') {
      detectedCrsInput = embeddedCrs;
    }
  } else if (ext === 'KML') {
    formatLabel = 'KML';
    const xml = fs.readFileSync(fullRawPath, 'utf-8');
    rawGeoJson = parseKmlToGeoJson(xml, params.originalName);
    detectedCrsInput = 'EPSG:4326'; // Per OGC KML 2.2 spec
  } else if (ext === 'KMZ') {
    formatLabel = 'KMZ';
    const entries = await safeLoadZipEntries(fullRawPath);
    const kmlEntry = Array.from(entries.entries()).find(([k]) => k.endsWith('.kml'));
    if (!kmlEntry) {
      throw new Error('KMZ archive does not contain a valid .kml document.');
    }
    rawGeoJson = parseKmlToGeoJson(kmlEntry[1].toString('utf-8'), params.originalName);
    detectedCrsInput = 'EPSG:4326';
  } else if (ext === 'ZIP') {
    formatLabel = 'SHAPEFILE';
    const entries = await safeLoadZipEntries(fullRawPath);
    const shpEntry = Array.from(entries.entries()).find(([k]) => k.endsWith('.shp'));
    if (!shpEntry) {
      throw new Error('Shapefile ZIP must contain a .shp geometry file.');
    }
    const dbfEntry = Array.from(entries.entries()).find(([k]) => k.endsWith('.dbf'));
    const prjEntry = Array.from(entries.entries()).find(([k]) => k.endsWith('.prj'));

    if (!detectedCrsInput && prjEntry) {
      detectedCrsInput = prjEntry[1].toString('utf-8').trim();
    }

    const features: any[] = [];
    const src = await shapefile.open(shpEntry[1], dbfEntry ? dbfEntry[1] : undefined);
    while (true) {
      const next = await src.read();
      if (next.done) break;
      if (next.value) features.push(next.value);
      if (features.length > 15000) break; // safety cap
    }
    rawGeoJson = { type: 'FeatureCollection', features };
  } else {
    throw new Error(`Unsupported GIS file format: ${ext}`);
  }

  // Inspect raw coordinate extent & validate CRS
  const rawExtent = inspectGeoJsonCoordinateExtent(rawGeoJson);
  let crsCode = 'Unknown';
  let crsUnits: 'degrees' | 'meters' | 'unknown' = 'unknown';
  let crsWarning: string | null = null;
  let normalizedGeoJson = rawGeoJson;

  if (detectedCrsInput) {
    const resolved = resolveProj4Source(detectedCrsInput);
    if (resolved.valid && resolved.projDef) {
      crsCode = resolved.code;
      crsUnits = resolved.units;
      if (resolved.projDef !== 'EPSG:4326') {
        normalizedGeoJson = reprojectGeoJsonToWgs84(rawGeoJson, resolved.projDef);
      }
    } else {
      crsCode = detectedCrsInput.slice(0, 60);
      crsWarning = `Unrecognized CRS (${crsCode}). Assign a supported EPSG code (e.g., EPSG:4326 or EPSG:32644) to reproject.`;
    }
  } else if (
    rawExtent.count > 0 &&
    Math.abs(rawExtent.minX) <= 180 &&
    Math.abs(rawExtent.maxX) <= 180 &&
    Math.abs(rawExtent.minY) <= 90 &&
    Math.abs(rawExtent.maxY) <= 90
  ) {
    crsCode = 'EPSG:4326';
    crsUnits = 'degrees';
    if (formatLabel === 'SHAPEFILE') {
      crsWarning = 'Shapefile ZIP missing .prj projection file; assumed WGS84 (EPSG:4326) based on coordinate range. Verify CRS.';
    }
  } else if (rawExtent.count > 0) {
    crsCode = 'Missing Projected CRS';
    crsUnits = 'meters';
    crsWarning =
      'Coordinates appear projected (meters), but no .prj / EPSG CRS was provided. Re-upload with .prj or specify the source EPSG code (e.g., EPSG:32644).';
  } else {
    crsWarning = 'Vector file contained zero valid geometries.';
  }

  const wgsExtent = inspectGeoJsonCoordinateExtent(normalizedGeoJson);
  const bounds: Partial<GeoBounds> =
    wgsExtent.count > 0 &&
    Math.abs(wgsExtent.minY) <= 90 &&
    Math.abs(wgsExtent.maxY) <= 90 &&
    Math.abs(wgsExtent.minX) <= 180 &&
    Math.abs(wgsExtent.maxX) <= 180
      ? {
          south: wgsExtent.minY,
          north: wgsExtent.maxY,
          west: wgsExtent.minX,
          east: wgsExtent.maxX,
        }
      : {};

  const alignment = validateSpatialAlignment(bounds, params.mineCenter);
  if (alignment.warning) {
    crsWarning = crsWarning ? `${crsWarning} ${alignment.warning}` : alignment.warning;
  }

  const processedKey = buildMineProcessedKey(params.mineId, params.layerId);
  saveJson(processedKey, normalizedGeoJson);

  const featureCount =
    normalizedGeoJson?.type === 'FeatureCollection' && Array.isArray(normalizedGeoJson.features)
      ? normalizedGeoJson.features.length
      : rawExtent.count > 0
      ? 1
      : 0;

  return {
    format: formatLabel,
    crsCode,
    crsUnits,
    crsWarning,
    processingStatus: crsWarning ? 'Warning' : 'Ready',
    verificationStatus: 'Uploaded – Not Verified',
    bounds,
    processedStorageKey: processedKey,
    demManifestKey: null,
    demManifest: null,
    featureCount,
    alignmentNotes: `${featureCount} feature${featureCount === 1 ? '' : 's'} normalized · ${alignment.note}`,
  };
}

/**
 * 3x3 linear system solver via Gaussian elimination with partial pivoting.
 */
function solve3x3(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(M[r][col]) > maxAbs) {
        maxAbs = Math.abs(M[r][col]);
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j < 4; j++) M[col][j] /= diag;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j < 4; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

/**
 * Ground Control Point (GCP) Least-Squares Affine Georeferencing Solver.
 * - Requires at least 3 non-collinear control points (rejects collinear point sets).
 * - Prefers 4+ points for independent least-squares residual & RMS validation.
 * - Supports WGS84 (EPSG:4326) or projected CRS coordinate entry via proj4.
 */
export function solveAffineGcpCalibration(params: {
  gcps: GcpPointInput[];
  imageWidth: number;
  imageHeight: number;
  crsCode?: string;
}): AffineCalibrationResult {
  const crsCode = params.crsCode || 'EPSG:4326';
  const w = Math.max(1, Number(params.imageWidth) || 1000);
  const h = Math.max(1, Number(params.imageHeight) || 1000);

  if (!Array.isArray(params.gcps) || params.gcps.length < 3) {
    return {
      valid: false,
      error: 'At least 3 non-collinear Ground Control Points are required for affine georeferencing (4+ points recommended for residual validation).',
      crsCode,
      pointCount: params.gcps?.length ?? 0,
      affineMatrix: { a0: 0, a1: 0, a2: 0, b0: 0, b1: 0, b2: 0 },
      corners: {
        topLeft: { lat: 0, lng: 0 },
        topRight: { lat: 0, lng: 0 },
        bottomRight: { lat: 0, lng: 0 },
        bottomLeft: { lat: 0, lng: 0 },
      },
      bounds: { north: 0, south: 0, east: 0, west: 0 },
      residuals: [],
      rmsErrorMeters: 0,
      maxResidualMeters: 0,
    };
  }

  // Normalize all GCP target coordinates to WGS84 (lat, lng)
  const pts: Array<{ id: string; label: string; u: number; v: number; imageX: number; imageY: number; lat: number; lng: number }> = [];
  for (let i = 0; i < params.gcps.length; i++) {
    const p = params.gcps[i];
    let lat = Number(p.mapLat);
    let lng = Number(p.mapLng);

    if (p.inputCrs && p.inputCrs !== 'EPSG:4326' && p.inputX !== undefined && p.inputY !== undefined) {
      const converted = transformPointToWgs84(Number(p.inputX), Number(p.inputY), p.inputCrs);
      lat = converted.lat;
      lng = converted.lng;
    }

    if (
      !Number.isFinite(p.imageX) ||
      !Number.isFinite(p.imageY) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      return {
        valid: false,
        error: `Control point ${p.label || `#${i + 1}`} has invalid image or geographic coordinates.`,
        crsCode,
        pointCount: params.gcps.length,
        affineMatrix: { a0: 0, a1: 0, a2: 0, b0: 0, b1: 0, b2: 0 },
        corners: {
          topLeft: { lat: 0, lng: 0 },
          topRight: { lat: 0, lng: 0 },
          bottomRight: { lat: 0, lng: 0 },
          bottomLeft: { lat: 0, lng: 0 },
        },
        bounds: { north: 0, south: 0, east: 0, west: 0 },
        residuals: [],
        rmsErrorMeters: 0,
        maxResidualMeters: 0,
      };
    }

    pts.push({
      id: p.id || `GCP-${i + 1}`,
      label: p.label || `GCP-${i + 1}`,
      u: p.imageX / w,
      v: p.imageY / h,
      imageX: p.imageX,
      imageY: p.imageY,
      lat,
      lng,
    });
  }

  // Collinearity check in normalized image space (check max triangle area among triples)
  let maxArea2 = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      for (let k = j + 1; k < pts.length; k++) {
        const area2 = Math.abs(
          (pts[j].u - pts[i].u) * (pts[k].v - pts[i].v) -
            (pts[k].u - pts[i].u) * (pts[j].v - pts[i].v)
        );
        if (area2 > maxArea2) maxArea2 = area2;
      }
    }
  }

  if (maxArea2 < 1e-4) {
    return {
      valid: false,
      error: 'Selected Ground Control Points are collinear (lie along a single line). Spread at least 3 points across distinct corners of the mine plan.',
      crsCode,
      pointCount: pts.length,
      affineMatrix: { a0: 0, a1: 0, a2: 0, b0: 0, b1: 0, b2: 0 },
      corners: {
        topLeft: { lat: 0, lng: 0 },
        topRight: { lat: 0, lng: 0 },
        bottomRight: { lat: 0, lng: 0 },
        bottomLeft: { lat: 0, lng: 0 },
      },
      bounds: { north: 0, south: 0, east: 0, west: 0 },
      residuals: [],
      rmsErrorMeters: 0,
      maxResidualMeters: 0,
    };
  }

  // Build normal equations (A^T A) c = A^T b where row_i = [1, u_i, v_i]
  const ATA = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const ATbLng = [0, 0, 0];
  const ATbLat = [0, 0, 0];

  for (const p of pts) {
    const row = [1, p.u, p.v];
    for (let r = 0; r < 3; r++) {
      ATbLng[r] += row[r] * p.lng;
      ATbLat[r] += row[r] * p.lat;
      for (let c = 0; c < 3; c++) {
        ATA[r][c] += row[r] * row[c];
      }
    }
  }

  const coeffLng = solve3x3(ATA, ATbLng);
  const coeffLat = solve3x3(ATA, ATbLat);

  if (!coeffLng || !coeffLat) {
    return {
      valid: false,
      error: 'Affine least-squares matrix is singular. Choose more spatially distributed control points.',
      crsCode,
      pointCount: pts.length,
      affineMatrix: { a0: 0, a1: 0, a2: 0, b0: 0, b1: 0, b2: 0 },
      corners: {
        topLeft: { lat: 0, lng: 0 },
        topRight: { lat: 0, lng: 0 },
        bottomRight: { lat: 0, lng: 0 },
        bottomLeft: { lat: 0, lng: 0 },
      },
      bounds: { north: 0, south: 0, east: 0, west: 0 },
      residuals: [],
      rmsErrorMeters: 0,
      maxResidualMeters: 0,
    };
  }

  const [a0, a1, a2] = coeffLng;
  const [b0, b1, b2] = coeffLat;
  const evalUV = (u: number, v: number) => ({
    lng: a0 + a1 * u + a2 * v,
    lat: b0 + b1 * u + b2 * v,
  });

  const meanLatRad = ((pts.reduce((s, p) => s + p.lat, 0) / pts.length) * Math.PI) / 180;
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos(meanLatRad);

  let sumSqErr = 0;
  let maxResidualMeters = 0;
  const residuals: GcpResidualResult[] = pts.map((p) => {
    const pred = evalUV(p.u, p.v);
    const dxMeters = (pred.lng - p.lng) * mPerDegLng;
    const dyMeters = (pred.lat - p.lat) * mPerDegLat;
    const errorMeters = Math.hypot(dxMeters, dyMeters);
    sumSqErr += errorMeters * errorMeters;
    if (errorMeters > maxResidualMeters) maxResidualMeters = errorMeters;
    return {
      id: p.id,
      label: p.label,
      imageX: p.imageX,
      imageY: p.imageY,
      mapLat: p.lat,
      mapLng: p.lng,
      predictedLat: Number(pred.lat.toFixed(7)),
      predictedLng: Number(pred.lng.toFixed(7)),
      dxMeters: Number(dxMeters.toFixed(2)),
      dyMeters: Number(dyMeters.toFixed(2)),
      errorMeters: Number(errorMeters.toFixed(2)),
    };
  });

  const rmsErrorMeters = Number(Math.sqrt(sumSqErr / pts.length).toFixed(2));
  const topLeft = evalUV(0, 0);
  const topRight = evalUV(1, 0);
  const bottomRight = evalUV(1, 1);
  const bottomLeft = evalUV(0, 1);
  const allCorners = [topLeft, topRight, bottomRight, bottomLeft];

  const bounds: GeoBounds = {
    north: Math.max(...allCorners.map((c) => c.lat)),
    south: Math.min(...allCorners.map((c) => c.lat)),
    east: Math.max(...allCorners.map((c) => c.lng)),
    west: Math.min(...allCorners.map((c) => c.lng)),
  };

  let warning: string | undefined;
  if (pts.length === 3) {
    warning =
      '3 control points produce an exact affine fit (0.00 m mathematical residual). Add a 4th+ check point for independent least-squares accuracy validation.';
  } else if (rmsErrorMeters > 15) {
    warning = `High alignment RMS error (${rmsErrorMeters} m). Inspect outlier control points before accepting.`;
  }

  return {
    valid: true,
    warning,
    crsCode,
    pointCount: pts.length,
    affineMatrix: { a0, a1, a2, b0, b1, b2 },
    corners: { topLeft, topRight, bottomRight, bottomLeft },
    bounds,
    residuals,
    rmsErrorMeters,
    maxResidualMeters: Number(maxResidualMeters.toFixed(2)),
  };
}
