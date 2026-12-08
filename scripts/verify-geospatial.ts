import assert from 'node:assert/strict';
import fs from 'node:fs';
import { writeArrayBuffer } from 'geotiff';
import { db, initializeDatabase } from '../server/db';
import {
  buildDemPyramidFromContours,
  ELEVATION_ELIGIBLE_CATEGORIES,
  ingestAndProcessGeoLayer,
  processGeoTiffDemToLodPyramid,
  solveAffineGcpCalibration,
  transformPointToWgs84,
} from '../server/geospatial';
import { deleteStorageKey, resolveSafeStoragePath, saveBuffer, saveJson } from '../server/storage';

async function main() {
  console.log('=== StrataOps Geospatial & Multi-Mine Verification Suite ===');

  // 1. Multi-mine database isolation & Bharathi Cement primary default
  initializeDatabase();
  const mines = db.prepare('SELECT id, name, lat, lng, is_default, terrain_mode, boundary_json FROM mines').all() as any[];
  const bccpl = mines.find((m) => m.id === 'MINE-BCCPL');
  const vindhya = mines.find((m) => m.id === 'MINE-01');

  assert.ok(bccpl, 'Expected Bharathi Cement mine (MINE-BCCPL) to be seeded');
  assert.ok(vindhya, 'Expected Vindhya mine (MINE-01) to be preserved');
  assert.equal(bccpl.is_default, 1, 'Expected MINE-BCCPL to be primary default (is_default=1)');
  assert.equal(vindhya.is_default, 0, 'Expected MINE-01 to be secondary selectable mine (is_default=0)');
  assert.notEqual(bccpl.lat, vindhya.lat, 'Mines must not share coordinates');
  assert.equal(bccpl.terrain_mode, 'provisional', 'MINE-BCCPL must start in provisional mode until DEM uploaded');
  assert.deepEqual(JSON.parse(bccpl.boundary_json || '[]'), [], 'MINE-BCCPL must not invent official mine boundary');

  const bccplTrucks = db.prepare("SELECT code FROM equipment WHERE mine_id = 'MINE-BCCPL' AND category = 'Dump Truck'").all() as any[];
  const vindhyaTrucks = db.prepare("SELECT code FROM equipment WHERE mine_id = 'MINE-01' AND category = 'Dump Truck'").all() as any[];
  const bccplSet = new Set(bccplTrucks.map((t) => t.code));
  const overlap = vindhyaTrucks.filter((t) => bccplSet.has(t.code));
  assert.equal(overlap.length, 0, 'Equipment codes must remain isolated between MINE-BCCPL and MINE-01');

  const bccplRoads = db.prepare("SELECT id FROM haul_roads WHERE mine_id = 'MINE-BCCPL'").all();
  const vindhyaRoads = db.prepare("SELECT id FROM haul_roads WHERE mine_id = 'MINE-01'").all();
  assert.ok(bccplRoads.length >= 2 && vindhyaRoads.length >= 2, 'Each mine must have isolated haul roads');
  console.log('[PASS] 1. Multi-mine isolation & Bharathi Cement primary default verified.');

  // 2. Metadata-only SQLite schema check (no raw binary GIS BLOB columns)
  const cols = db.prepare('PRAGMA table_info(geological_layers)').all() as Array<{ name: string; type: string }>;
  const colNames = new Set(cols.map((c) => c.name));
  assert.ok(colNames.has('raw_storage_key'), 'geological_layers must reference raw_storage_key');
  assert.ok(colNames.has('processed_storage_key'), 'geological_layers must reference processed_storage_key');
  assert.ok(!cols.some((c) => String(c.type).toUpperCase().includes('BLOB')), 'geological_layers must not store binary BLOBs');
  console.log('[PASS] 2. Metadata-only SQLite + file storage reference schema verified.');

  // 3. CRS conversion (EPSG:32644 -> EPSG:4326) & missing CRS warning
  const wgs = transformPointToWgs84(239200, 1613900, 'EPSG:32644');
  assert.ok(wgs.lat > 14.0 && wgs.lat < 15.2, `Expected Kadapa latitude ~14.58, got ${wgs.lat}`);
  assert.ok(wgs.lng > 78.0 && wgs.lng < 79.2, `Expected Kadapa longitude ~78.58, got ${wgs.lng}`);

  const testMineId = 'MINE-TEST-VERIFY';
  const tempGeoKey = `mines/${testMineId}/raw/test_projected_missing_crs.geojson`;
  const projectedGeoJson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: 'Formation A' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[239100, 1613800], [239600, 1613800], [239600, 1614300], [239100, 1614300], [239100, 1613800]]],
        },
      },
    ],
  };
  saveBuffer(tempGeoKey, Buffer.from(JSON.stringify(projectedGeoJson), 'utf8'));
  const missingCrsRes = await ingestAndProcessGeoLayer({
    mineId: testMineId,
    layerId: 'LYR-TEST-1',
    originalName: 'test_projected_missing_crs.geojson',
    layerCategory: 'Geological Formations',
    rawStorageKey: tempGeoKey,
    mineCenter: { lat: 14.5869, lng: 78.5798 },
  });
  assert.ok(
    Boolean(missingCrsRes.crsWarning && missingCrsRes.crsWarning.length > 10),
    'Projected coordinates without CRS metadata must produce a clear CRS warning'
  );
  assert.equal(missingCrsRes.demManifest, null, 'Geological Formations must NEVER build a DEM');
  console.log('[PASS] 3. CRS conversion (EPSG:32644 -> EPSG:4326) & missing-CRS warning verified.');

  // 4. Strict elevation-source guardrail & contour-interpolated DEM pyramid
  assert.equal(ELEVATION_ELIGIBLE_CATEGORIES.has('Geological Formations'), false);
  assert.equal(ELEVATION_ELIGIBLE_CATEGORIES.has('Mine Boundary'), false);
  assert.equal(ELEVATION_ELIGIBLE_CATEGORIES.has('Elevation'), true);
  assert.equal(ELEVATION_ELIGIBLE_CATEGORIES.has('Bench Contours'), true);

  const contourStorageKey = `mines/${testMineId}/processed/contours_valid.geojson`;
  saveJson(contourStorageKey, {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { elevation: 240 },
        geometry: { type: 'LineString', coordinates: [[78.575, 14.582], [78.584, 14.582]] },
      },
      {
        type: 'Feature',
        properties: { elevation: 215 },
        geometry: { type: 'LineString', coordinates: [[78.576, 14.587], [78.583, 14.587]] },
      },
      {
        type: 'Feature',
        properties: { elevation: 190 },
        geometry: { type: 'LineString', coordinates: [[78.577, 14.591], [78.582, 14.591]] },
      },
    ],
  });
  const contourDem = buildDemPyramidFromContours({
    mineId: testMineId,
    layerId: 'LYR-CONTOUR-1',
    processedStorageKey: contourStorageKey,
    crsCode: 'EPSG:4326',
    sourceLabel: 'Surveyed Bench Contours',
  });
  assert.equal(contourDem.manifest.sourceType, 'contour_interpolated');
  assert.equal(contourDem.manifest.lods.length, 3, 'Contour DEM must build 3 progressive LOD levels');
  assert.ok(contourDem.manifest.minElevationM >= 189 && contourDem.manifest.maxElevationM <= 241);

  // Confirm contours without numeric elevation throw guardrail error
  const badContourKey = `mines/${testMineId}/processed/contours_no_elev.geojson`;
  saveJson(badContourKey, {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { lithology: 'Dolomitic Limestone' },
        geometry: { type: 'LineString', coordinates: [[78.575, 14.582], [78.584, 14.582]] },
      },
    ],
  });
  let threwNoElev = false;
  try {
    buildDemPyramidFromContours({
      mineId: testMineId,
      layerId: 'LYR-CONTOUR-BAD',
      processedStorageKey: badContourKey,
      crsCode: 'EPSG:4326',
      sourceLabel: 'No Elev',
    });
  } catch {
    threwNoElev = true;
  }
  assert.equal(threwNoElev, true, 'Contours without numeric elevation attributes must be rejected');
  console.log('[PASS] 4. Elevation-source guardrail & contour-interpolated LOD pyramid verified.');

  // 5. Synthetic 512x512 GeoTIFF DEM windowed multi-LOD pyramid downsampling
  const width = 512;
  const height = 512;
  const rasters = new Float32Array(width * height);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      // Irregular stepped limestone benches from 180 mRL to 260 mRL
      const nx = c / (width - 1) - 0.5;
      const ny = r / (height - 1) - 0.5;
      const dist = Math.hypot(nx * 1.3, ny * 0.9);
      const raw = 180 + Math.min(80, Math.floor(dist * 10) * 10);
      rasters[r * width + c] = raw;
    }
  }
  const tiffArrayBuffer = await writeArrayBuffer(rasters, {
    width,
    height,
    ModelPixelScale: [0.00002, 0.00002, 0],
    ModelTiepoint: [0, 0, 0, 78.574, 14.592, 0],
    GeographicTypeGeoKey: 4326,
    GTModelTypeGeoKey: 2,
  } as any);
  const rawTifKey = `mines/${testMineId}/raw/synthetic_512_dem.tif`;
  saveBuffer(rawTifKey, Buffer.from(tiffArrayBuffer));

  const tifResult = await processGeoTiffDemToLodPyramid({
    mineId: testMineId,
    layerId: 'LYR-TIF-1',
    rawStorageKey: rawTifKey,
    requestedCrs: 'EPSG:4326',
    sourceLabel: 'Synthetic 512x512 DEM GeoTIFF',
    mineCenter: { lat: 14.5869, lng: 78.5798 },
    isElevationLayer: true,
  });
  assert.ok(tifResult.demManifest, 'Expected GeoTIFF DEM manifest to be generated');
  const tifManifest = tifResult.demManifest!;
  assert.equal(tifManifest.sourceType, 'dem_raster');
  assert.equal(tifManifest.sourceWidth, 512);
  assert.equal(tifManifest.sourceHeight, 512);
  assert.equal(tifManifest.lods.length, 3);
  assert.equal(tifManifest.lods[0].width, 65);
  assert.equal(tifManifest.lods[1].width, 129);
  assert.equal(tifManifest.lods[2].width, 257);
  for (const lod of tifManifest.lods) {
    const abs = resolveSafeStoragePath(lod.storageKey);
    assert.ok(fs.existsSync(abs), `LOD file must exist in file storage: ${lod.storageKey}`);
    assert.equal(fs.statSync(abs).size, lod.width * lod.height * 4, 'LOD binary size must equal W*H*4 bytes');
  }
  console.log('[PASS] 5. 512x512 GeoTIFF windowed multi-LOD Float32 pyramid verified.');

  // 6. Least-Squares Affine GCP Georeferencing Solver
  const collinear = solveAffineGcpCalibration({
    imageWidth: 1000,
    imageHeight: 1000,
    crsCode: 'EPSG:4326',
    gcps: [
      { id: '1', imageX: 100, imageY: 100, mapLat: 14.59, mapLng: 78.575 },
      { id: '2', imageX: 500, imageY: 500, mapLat: 14.585, mapLng: 78.58 },
      { id: '3', imageX: 900, imageY: 900, mapLat: 14.58, mapLng: 78.585 },
    ],
  });
  assert.equal(collinear.valid, false, 'Collinear GCPs must be rejected');

  const threePt = solveAffineGcpCalibration({
    imageWidth: 1000,
    imageHeight: 800,
    crsCode: 'EPSG:4326',
    gcps: [
      { id: '1', imageX: 100, imageY: 100, mapLat: 14.591, mapLng: 78.575 },
      { id: '2', imageX: 900, imageY: 100, mapLat: 14.591, mapLng: 78.585 },
      { id: '3', imageX: 100, imageY: 700, mapLat: 14.583, mapLng: 78.575 },
    ],
  });
  assert.equal(threePt.valid, true, '3 non-collinear GCPs must solve');
  assert.ok(Boolean(threePt.warning), '3-point fit must emit validation warning recommending 4+ points');

  const fourPt = solveAffineGcpCalibration({
    imageWidth: 1000,
    imageHeight: 800,
    crsCode: 'EPSG:4326',
    gcps: [
      { id: '1', imageX: 100, imageY: 100, mapLat: 14.591, mapLng: 78.575 },
      { id: '2', imageX: 900, imageY: 100, mapLat: 14.591, mapLng: 78.585 },
      { id: '3', imageX: 100, imageY: 700, mapLat: 14.583, mapLng: 78.575 },
      { id: '4', imageX: 900, imageY: 700, mapLat: 14.58301, mapLng: 78.58499 },
    ],
  });
  assert.equal(fourPt.valid, true, '4 non-collinear GCPs must solve');
  assert.ok(fourPt.rmsErrorMeters < 2.0, `Expected sub-2m RMS error, got ${fourPt.rmsErrorMeters}`);
  assert.equal(fourPt.residuals.length, 4);
  console.log(`[PASS] 6. Least-squares affine GCP calibration verified (4-pt RMS=${fourPt.rmsErrorMeters.toFixed(3)} m).`);

  // Cleanup test storage directory
  deleteStorageKey(`mines/${testMineId}`);
  console.log('=== ALL GEOSPATIAL & MULTI-MINE VERIFICATION CHECKS PASSED ===');
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
