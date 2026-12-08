import type {
  DemManifest,
  GeoBounds,
  HaulRoadConfig,
  MineConfig,
  TerrainMode,
  Vec3,
} from './types';

/**
 * Shared StrataOps Spatial & Terrain Reconstruction Engine.
 *
 * Single source of truth used simultaneously by:
 *  1. 3D Multi-LOD DEM Terrain Viewport (Three.js heightfield + 3D contour lines + vehicle grounding)
 *  2. Synchronized 2D Topographic Contour Map (hypsometric shading + marching-squares contours + bench labels)
 *  3. Fleet Simulation Kinematics (haul road profiles & exact slope pitch)
 *  4. GPS Equipment Tracking & Route-Deviation Engine
 *
 * STRICT DATA HONESTY:
 *  - Provisional open-cast terrain is an irregular, multi-bench strike-elongated quarry (NEVER a circular bowl)
 *    and is permanently flagged as `PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA` until a real GeoTIFF DEM
 *    or verified elevation contour survey is uploaded.
 *  - Never derives terrain elevation from geological formation polygons or ordinary non-elevation maps.
 */

export const WORLD_WIDTH = 92; // world X extent: [-46, +46] -> ~1104 m at 12 m/unit
export const WORLD_DEPTH = 76; // world Z extent: [-38, +38] -> ~912 m at 12 m/unit
export const WORLD_SCALE_M = 12; // 1 world unit = 12 meters (matches server/db.ts)

export interface BenchInfo {
  id: string;
  label: string;
  elevationM: number;
  worldY: number;
  worldX: number;
  worldZ: number;
  material: 'Overburden' | 'Limestone' | 'High-Grade Limestone' | 'Iron Ore' | 'Surface';
}

export interface TerrainSurface {
  mineId: string;
  mode: TerrainMode;
  statusLabel: string;
  sourceLabel: string;
  crsCode: string;
  lodLevel: 0 | 1 | 2;
  width: number; // grid columns
  height: number; // grid rows
  worldWidth: number;
  worldDepth: number;
  bounds: GeoBounds;
  minElevationM: number;
  maxElevationM: number;
  baseWorldMrl: number;
  metersPerWorldY: number;
  /** Real-world elevation in meters above mean sea level (mRL), row-major [row * width + col], row 0 = North (-Z) */
  elevationsM: Float32Array;
  /** World Y heightfield for Three.js rendering (un-exaggerated), row-major */
  worldYGrid: Float32Array;
  /** Bench labels positioned in shared local world coordinates */
  benches: BenchInfo[];
  isProvisional: boolean;
  isInterpolated: boolean;
  demManifest: DemManifest | null;
}

export interface TerrainSample {
  worldY: number;
  elevationM: number;
  slopeDeg: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  benchTag: string;
}

export interface ContourSegment {
  x1: number;
  z1: number;
  y1: number;
  x2: number;
  z2: number;
  y2: number;
  elevationM: number;
  isIndex: boolean;
}

// ============================================================================
// COORDINATE PROJECTION (SHARED DATUM: LOCAL XZ <-> WGS84 <-> PROJECTED UTM)
// ============================================================================

export function computeProvisionalBounds(mine: Pick<MineConfig, 'lat' | 'lng'>): GeoBounds {
  const halfNorthDeg = ((WORLD_DEPTH * 0.5) * WORLD_SCALE_M) / 111320;
  const cosLat = Math.max(0.2, Math.cos((mine.lat * Math.PI) / 180));
  const halfEastDeg = ((WORLD_WIDTH * 0.5) * WORLD_SCALE_M) / (111320 * cosLat);
  return {
    north: Number((mine.lat + halfNorthDeg).toFixed(6)),
    south: Number((mine.lat - halfNorthDeg).toFixed(6)),
    east: Number((mine.lng + halfEastDeg).toFixed(6)),
    west: Number((mine.lng - halfEastDeg).toFixed(6)),
  };
}

export function localXZToLatLng(
  x: number,
  z: number,
  surface: Pick<TerrainSurface, 'bounds' | 'worldWidth' | 'worldDepth'>
): { lat: number; lng: number } {
  const u = (x + surface.worldWidth * 0.5) / surface.worldWidth;
  const v = (z + surface.worldDepth * 0.5) / surface.worldDepth; // 0 = North (-Z), 1 = South (+Z)
  const lng = surface.bounds.west + u * (surface.bounds.east - surface.bounds.west);
  const lat = surface.bounds.north - v * (surface.bounds.north - surface.bounds.south);
  return { lat, lng };
}

export function latLngToLocalXZ(
  lat: number,
  lng: number,
  surface: Pick<TerrainSurface, 'bounds' | 'worldWidth' | 'worldDepth'>
): { x: number; z: number } {
  const spanLng = Math.max(1e-7, surface.bounds.east - surface.bounds.west);
  const spanLat = Math.max(1e-7, surface.bounds.north - surface.bounds.south);
  const u = (lng - surface.bounds.west) / spanLng;
  const v = (surface.bounds.north - lat) / spanLat;
  return {
    x: (u - 0.5) * surface.worldWidth,
    z: (v - 0.5) * surface.worldDepth,
  };
}

/**
 * Lightweight analytical WGS84 -> UTM Easting/Northing projection for cursor coordinate readouts.
 * Supports EPSG:32601..32660 (Northern Hemisphere UTM) and falls back cleanly for EPSG:4326.
 */
export function formatProjectedCoordinates(
  lat: number,
  lng: number,
  crsCode: string
): { eastingLabel: string; northingLabel: string; zoneLabel: string } {
  const utmMatch = crsCode.match(/^EPSG:326(\d{2})$/);
  if (!utmMatch) {
    return {
      eastingLabel: `${lng.toFixed(6)}° E`,
      northingLabel: `${lat.toFixed(6)}° N`,
      zoneLabel: crsCode || 'EPSG:4326',
    };
  }

  const zone = Number(utmMatch[1]);
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);

  const phi = (lat * Math.PI) / 180;
  const lam = (lng * Math.PI) / 180;
  const lam0 = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;

  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const tanPhi = Math.tan(phi);

  const N = a / Math.sqrt(1 - e2 * sinPhi * sinPhi);
  const T = tanPhi * tanPhi;
  const C = ep2 * cosPhi * cosPhi;
  const A = cosPhi * (lam - lam0);

  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * phi));

  const easting =
    500000 +
    k0 *
      N *
      (A +
        ((1 - T + C) * A * A * A) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5)) / 120);

  const northing =
    k0 *
    (M +
      N *
        tanPhi *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6)) / 720));

  return {
    eastingLabel: `${easting.toFixed(1)} mE`,
    northingLabel: `${northing.toFixed(1)} mN`,
    zoneLabel: `${crsCode} (UTM ${zone}N)`,
  };
}

// ============================================================================
// IRREGULAR MULTI-BENCH OPEN-CAST QUARRY GENERATOR (PROVISIONAL MODEL ONLY)
// ============================================================================

function hash2D(ix: number, iz: number, seed: number): number {
  let n = ix * 374761393 + iz * 668265263 + seed * 1442695041;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function smoothNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2D(x: number, z: number, seed: number): number {
  let val = 0;
  let amp = 0.55;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    val += smoothNoise2D(x * freq, z * freq, seed + i * 31) * amp;
    freq *= 2.04;
    amp *= 0.48;
  }
  return val;
}

/**
 * Signed distance to a closed 2D polygon:
 *   negative = inside polygon, positive = outside polygon.
 * Enables authentic, irregular, multi-lobe open-cast pit benches (NEVER a circular bowl).
 */
function signedDistanceToPolygon(px: number, pz: number, poly: Array<[number, number]>): number {
  let minDistSq = Infinity;
  let inside = false;
  const n = poly.length;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];

    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;

    const dx = xj - xi;
    const dz = zj - zi;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - xi) * dx + (pz - zi) * dz) / lenSq)) : 0;
    const projX = xi + t * dx;
    const projZ = zi + t * dz;
    const distSq = (px - projX) * (px - projX) + (pz - projZ) * (pz - projZ);
    if (distSq < minDistSq) minDistSq = distSq;
  }

  const dist = Math.sqrt(minDistSq);
  return inside ? -dist : dist;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function distanceToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq)) : 0;
  const projX = ax + t * dx;
  const projZ = az + t * dz;
  return { dist: Math.hypot(px - projX, pz - projZ), t };
}

interface ProvisionalQuarrySpec {
  seed: number;
  baseMrl: number;
  metersPerWorldY: number;
  surfaceY: number;
  b1Poly: Array<[number, number]>;
  b1Y: number;
  b2Poly: Array<[number, number]>;
  b2Y: number;
  b3Poly: Array<[number, number]>;
  b3Y: number;
  sumpPoly: Array<[number, number]>;
  sumpY: number;
  dumpPoly: Array<[number, number]>;
  dumpY: number;
  crusherPad: { x: number; z: number; rx: number; rz: number; y: number };
  benches: BenchInfo[];
}

function getProvisionalQuarrySpec(mineId: string): ProvisionalQuarrySpec {
  if (mineId === 'MINE-01') {
    // Vindhya Multi-Mineral Open-Cast Pit — distinct irregular terraced contour (NOT a circular bowl)
    return {
      seed: 1337,
      baseMrl: 410,
      metersPerWorldY: 4.0,
      surfaceY: 6.0,
      b1Poly: [
        [-29, 12], [-27, -7], [-14, -18], [5, -16], [19, -8],
        [20, 9], [12, 22], [-5, 24], [-22, 20],
      ],
      b1Y: 3.2,
      b2Poly: [
        [-19, 11], [-17, -4], [-7, -12], [7, -9], [13, 3],
        [10, 16], [-3, 18], [-15, 16],
      ],
      b2Y: 0.2,
      b3Poly: [
        [-13, 7], [-12, -2], [-4, -6], [4, -3], [5, 7], [-2, 10], [-10, 9],
      ],
      b3Y: -2.6,
      sumpPoly: [
        [-10, 5], [-9, 0], [-4, -2], [-1, 4], [-5, 6],
      ],
      sumpY: -3.8,
      dumpPoly: [
        [-36, -12], [-37, -26], [-20, -28], [-16, -18], [-22, -12],
      ],
      dumpY: 8.1,
      crusherPad: { x: 23.5, z: -13.5, rx: 9.5, rz: 7.5, y: 6.0 },
      benches: [
        { id: 'B1', label: 'Bench B1 (423 mRL · OB)', elevationM: 423, worldY: 3.2, worldX: -22.2, worldZ: 5.5, material: 'Overburden' },
        { id: 'B2', label: 'Bench B2 (411 mRL · Limestone)', elevationM: 411, worldY: 0.2, worldX: -4.0, worldZ: 14.2, material: 'Limestone' },
        { id: 'B3', label: 'Bench B3 (400 mRL · Iron Ore)', elevationM: 400, worldY: -2.6, worldX: -9.2, worldZ: 4.5, material: 'Iron Ore' },
        { id: 'CR', label: 'Crusher Terrace (434 mRL)', elevationM: 434, worldY: 6.0, worldX: 23.5, worldZ: -13.5, material: 'Surface' },
        { id: 'OB', label: 'OB Spoil Crest (442 mRL)', elevationM: 442, worldY: 8.1, worldX: -24.5, worldZ: -18.5, material: 'Overburden' },
      ],
    };
  }

  // Primary Default: Bharathi Cement Limestone Mine (MINE-BCCPL) — Elongated Irregular Strike-Ridge Limestone Quarry
  // Explicitly asymmetric multi-lobe working faces, recessed west OB cut, eastern switchback ramp, and NW spoil dump.
  let seed = 7919;
  if (mineId !== 'MINE-BCCPL') {
    for (let i = 0; i < mineId.length; i++) {
      seed = (seed * 33 + mineId.charCodeAt(i)) % 99991;
    }
  }

  return {
    seed,
    baseMrl: 194,
    metersPerWorldY: 4.0,
    surfaceY: 6.0,
    // Irregular WNW-ESE strike-elongated upper excavation boundary (11-vertex polygon, NOT circular)
    b1Poly: [
      [-32, 13], [-31, 0], [-24, -10], [-10, -17], [8, -15],
      [21, -7], [25, 4], [22, 17], [9, 22], [-8, 20], [-23, 19],
    ],
    b1Y: 3.1,
    // Mid-level limestone working bench with recessed southern/eastern working bays (LZ-01 at 8.5, 12.0)
    b2Poly: [
      [-19, 12], [-18, -2], [-9, -11], [6, -9], [16, -2],
      [18, 9], [13, 17], [1, 16], [-11, 15],
    ],
    b2Y: 0.0,
    // Deep high-grade limestone strike cut (LZ-02 at -7.5, 3.0)
    b3Poly: [
      [-14, 7], [-13, -3], [-4, -6], [6, -3], [9, 5], [3, 9], [-7, 9],
    ],
    b3Y: -2.5,
    // Drainage sump pocket at deepest northern face
    sumpPoly: [
      [-10, 2], [-8, -3], [-2, -3], [1, 2], [-4, 4],
    ],
    sumpY: -3.7,
    // Stepped trapezoidal NW overburden spoil dump plateau (OB-DUMP-01 at -27.5, -18.0)
    dumpPoly: [
      [-39, -11], [-40, -27], [-21, -28], [-17, -18], [-23, -11],
    ],
    dumpY: 7.9,
    // Engineered flat crusher & hopper apron (CR-01 at 28.0, -14.0)
    crusherPad: { x: 28.0, z: -14.0, rx: 10.5, rz: 8.5, y: 6.2 },
    benches: [
      { id: 'B1', label: 'Bench B1 (206 mRL · OB Cut)', elevationM: 206, worldY: 3.1, worldX: -23.0, worldZ: 7.5, material: 'Overburden' },
      { id: 'B2', label: 'Bench B2 (194 mRL · Limestone)', elevationM: 194, worldY: 0.0, worldX: 8.5, worldZ: 12.0, material: 'Limestone' },
      { id: 'B3', label: 'Bench B3 (184 mRL · High-Grade)', elevationM: 184, worldY: -2.5, worldX: -7.5, worldZ: 3.0, material: 'High-Grade Limestone' },
      { id: 'CR', label: 'Crusher Terrace (219 mRL)', elevationM: 219, worldY: 6.2, worldX: 28.0, worldZ: -14.0, material: 'Surface' },
      { id: 'OB', label: 'NW Spoil Dump (226 mRL)', elevationM: 226, worldY: 7.9, worldX: -27.5, worldZ: -18.0, material: 'Overburden' },
    ],
  };
}

/**
 * Generates an irregular multi-bench open-cast limestone quarry TerrainSurface.
 * Always explicitly flagged `isProvisional: true` so the UI stamps
 * `PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA`.
 */
export function buildProvisionalTerrainSurface(
  mine: MineConfig,
  haulRoads: HaulRoadConfig[],
  lodLevel: 0 | 1 | 2 = 1
): TerrainSurface {
  const gridDim = lodLevel === 0 ? 65 : lodLevel === 1 ? 129 : 193;
  const width = gridDim;
  const height = Math.round(gridDim * (WORLD_DEPTH / WORLD_WIDTH));
  const spec = getProvisionalQuarrySpec(mine.id);
  const bounds = computeProvisionalBounds(mine);

  const worldYGrid = new Float32Array(width * height);
  const elevationsM = new Float32Array(width * height);

  // Pre-compute approximate road endpoint world Y heights for smooth ramp grading
  const roadProfiles = haulRoads
    .filter((r) => r.active && r.waypoints.length >= 2)
    .map((road) => {
      const pts = road.waypoints.map((wp) => {
        const d3 = signedDistanceToPolygon(wp.x, wp.z, spec.b3Poly);
        const d2 = signedDistanceToPolygon(wp.x, wp.z, spec.b2Poly);
        const d1 = signedDistanceToPolygon(wp.x, wp.z, spec.b1Poly);
        const dDump = signedDistanceToPolygon(wp.x, wp.z, spec.dumpPoly);
        let y = spec.surfaceY;
        if (dDump < 0) y = spec.dumpY - 1.2;
        else if (d3 < 0) y = spec.b3Y;
        else if (d2 < 0) y = spec.b2Y;
        else if (d1 < 0) y = spec.b1Y;
        return { x: wp.x, z: wp.z, y };
      });
      // Enforce smooth monotonic ascent from start (loading bench) to end (crusher/dump)
      const startY = pts[0].y;
      const endY = road.materialStream === 'Overburden' ? spec.surfaceY + 0.5 : spec.crusherPad.y;
      let totalLen = 0;
      const cumLens = [0];
      for (let i = 1; i < pts.length; i++) {
        totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        cumLens.push(totalLen);
      }
      const gradedPts = pts.map((p, idx) => {
        const frac = totalLen > 1e-4 ? cumLens[idx] / totalLen : 0;
        const smoothFrac = smoothstep(0.05, 0.95, frac);
        return { x: p.x, z: p.z, y: startY + (endY - startY) * smoothFrac };
      });
      return {
        corridorHalfW: Math.max(1.8, (road.corridorWidthM || 26) / (WORLD_SCALE_M * 1.4)),
        pts: gradedPts,
      };
    });

  let minM = Infinity;
  let maxM = -Infinity;

  for (let row = 0; row < height; row++) {
    const v = row / (height - 1);
    const z = (v - 0.5) * WORLD_DEPTH;

    for (let col = 0; col < width; col++) {
      const u = col / (width - 1);
      const x = (u - 0.5) * WORLD_WIDTH;

      // 1. Natural undulating regional limestone ridge topography (gentle cuesta slope + micro-relief)
      const regionalSlope = -z * 0.032 - x * 0.014;
      const macroNoise = (fbm2D(x * 0.038 + 11.4, z * 0.038 - 7.1, spec.seed) - 0.5) * 3.1;
      const rockMicro = (fbm2D(x * 0.19, z * 0.19, spec.seed + 77) - 0.5) * 0.42;
      let y = spec.surfaceY + regionalSlope + macroNoise + rockMicro;

      // 2. Stepped Overburden Spoil Dump Plateau in NW
      const dDump = signedDistanceToPolygon(x, z, spec.dumpPoly);
      if (dDump < 5.5) {
        const dumpBlend = 1 - smoothstep(-1.6, 5.2, dDump);
        const dumpTop = spec.dumpY + rockMicro * 0.65;
        y = y + (dumpTop - y) * dumpBlend;
      }

      // 3. Irregular Multi-Bench Open-Cast Excavation Cuts (sharp batter slopes ~58 deg + flat working benches)
      const warpX = (fbm2D(x * 0.09, z * 0.09, spec.seed + 13) - 0.5) * 2.4;
      const warpZ = (fbm2D(x * 0.09 + 5.2, z * 0.09 - 3.7, spec.seed + 29) - 0.5) * 2.4;
      const wx = x + warpX;
      const wz = z + warpZ;

      const d1 = signedDistanceToPolygon(wx, wz, spec.b1Poly);
      if (d1 < 3.6) {
        const cut1 = 1 - smoothstep(-1.1, 3.2, d1);
        const b1Target = spec.b1Y + rockMicro * 0.35;
        y = y + (b1Target - y) * cut1;
      }

      const d2 = signedDistanceToPolygon(wx, wz, spec.b2Poly);
      if (d2 < 3.2) {
        const cut2 = 1 - smoothstep(-0.9, 2.8, d2);
        const b2Target = spec.b2Y + rockMicro * 0.28;
        y = y + (b2Target - y) * cut2;
      }

      const d3 = signedDistanceToPolygon(wx, wz, spec.b3Poly);
      if (d3 < 2.8) {
        const cut3 = 1 - smoothstep(-0.8, 2.4, d3);
        const b3Target = spec.b3Y + rockMicro * 0.22;
        y = y + (b3Target - y) * cut3;
      }

      const dSump = signedDistanceToPolygon(wx, wz, spec.sumpPoly);
      if (dSump < 2.0) {
        const cutSump = 1 - smoothstep(-0.5, 1.7, dSump);
        y = y + (spec.sumpY - y) * cutSump;
      }

      // 4. Engineered Flat Crusher Pad & Surge Apron
      const cdx = (x - spec.crusherPad.x) / spec.crusherPad.rx;
      const cdz = (z - spec.crusherPad.z) / spec.crusherPad.rz;
      const cDist = Math.hypot(cdx, cdz);
      if (cDist < 1.35) {
        const padBlend = 1 - smoothstep(0.68, 1.35, cDist);
        y = y + (spec.crusherPad.y - y) * padBlend;
      }

      // 5. Cut & Grade Switchback Haul Ramps Directly Into the Bench Walls
      for (const road of roadProfiles) {
        let bestDist = Infinity;
        let bestRoadY = y;
        for (let i = 0; i < road.pts.length - 1; i++) {
          const a = road.pts[i];
          const b = road.pts[i + 1];
          const seg = distanceToSegment2D(x, z, a.x, a.z, b.x, b.z);
          if (seg.dist < bestDist) {
            bestDist = seg.dist;
            bestRoadY = a.y + (b.y - a.y) * seg.t;
          }
        }
        const halfW = road.corridorHalfW;
        if (bestDist < halfW * 2.1) {
          const roadBlend = 1 - smoothstep(halfW * 0.65, halfW * 2.05, bestDist);
          y = y + (bestRoadY - y) * roadBlend;
        }
      }

      const idx = row * width + col;
      worldYGrid[idx] = y;
      const elevM = spec.baseMrl + y * spec.metersPerWorldY;
      elevationsM[idx] = elevM;
      if (elevM < minM) minM = elevM;
      if (elevM > maxM) maxM = elevM;
    }
  }

  return {
    mineId: mine.id,
    mode: 'provisional',
    statusLabel: 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA',
    sourceLabel: mine.terrainSourceLabel || 'Provisional Multi-Bench Open-Cast Limestone Model (Awaiting DEM / Survey Upload)',
    crsCode: mine.crs || 'EPSG:32644',
    lodLevel,
    width,
    height,
    worldWidth: WORLD_WIDTH,
    worldDepth: WORLD_DEPTH,
    bounds,
    minElevationM: Number(minM.toFixed(2)),
    maxElevationM: Number(maxM.toFixed(2)),
    baseWorldMrl: spec.baseMrl,
    metersPerWorldY: spec.metersPerWorldY,
    elevationsM,
    worldYGrid,
    benches: spec.benches,
    isProvisional: true,
    isInterpolated: false,
    demManifest: null,
  };
}

/**
 * Constructs a TerrainSurface directly from a streamed binary Float32 DEM LOD grid
 * (either an uploaded GeoTIFF DEM or a contour-interpolated derived elevation surface).
 */
export function buildDemTerrainSurface(
  mine: MineConfig,
  manifest: DemManifest,
  lodGrid: {
    level: 0 | 1 | 2;
    width: number;
    height: number;
    minElevationM: number;
    maxElevationM: number;
    elevations: Float32Array;
  }
): TerrainSurface {
  const { width, height, elevations } = lodGrid;
  const minM = Number.isFinite(manifest.minElevationM) ? manifest.minElevationM : lodGrid.minElevationM;
  const maxM = Number.isFinite(manifest.maxElevationM) ? manifest.maxElevationM : lodGrid.maxElevationM;
  const spanM = Math.max(4, maxM - minM);
  // Map full elevation range onto a clean 14-world-unit relief envelope [-5, +9]
  const metersPerWorldY = spanM / 14.0;
  const midM = (minM + maxM) * 0.5;

  const worldYGrid = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const m = Number.isFinite(elevations[i]) ? elevations[i] : midM;
    worldYGrid[i] = (m - midM) / metersPerWorldY + 1.5;
  }

  // Derive 4 representative elevation markers from actual DEM quantiles for bench/elevation inspection
  const benches: BenchInfo[] = [];
  const levels = [0.18, 0.45, 0.72, 0.9];
  levels.forEach((frac, idx) => {
    const targetM = minM + spanM * frac;
    let bestRow = Math.floor(height * 0.5);
    let bestCol = Math.floor(width * 0.5);
    let bestDiff = Infinity;
    const step = Math.max(2, Math.floor(width / 24));
    for (let r = step; r < height - step; r += step) {
      for (let c = step; c < width - step; c += step) {
        const diff = Math.abs(elevations[r * width + c] - targetM);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestRow = r;
          bestCol = c;
        }
      }
    }
    const worldX = (bestCol / (width - 1) - 0.5) * WORLD_WIDTH;
    const worldZ = (bestRow / (height - 1) - 0.5) * WORLD_DEPTH;
    const elevM = elevations[bestRow * width + bestCol];
    const wy = worldYGrid[bestRow * width + bestCol];
    benches.push({
      id: `EL-${idx + 1}`,
      label: `Level ${Math.round(elevM)} mRL`,
      elevationM: Math.round(elevM),
      worldY: wy,
      worldX,
      worldZ,
      material: idx === 0 ? 'High-Grade Limestone' : idx === 1 ? 'Limestone' : idx === 2 ? 'Overburden' : 'Surface',
    });
  });

  const isInterpolated = manifest.sourceType === 'contour_interpolated';
  const statusLabel = isInterpolated
    ? `INTERPOLATED SURFACE – DERIVED FROM SURVEY CONTOURS (${manifest.verificationStatus})`
    : manifest.verificationStatus === 'Verified Survey Data'
      ? 'VERIFIED SURVEY DATA – REAL DEM'
      : 'UPLOADED DEM – NOT VERIFIED';

  return {
    mineId: mine.id,
    mode: manifest.sourceType,
    statusLabel,
    sourceLabel: manifest.sourceLabel,
    crsCode: manifest.crsCode || mine.crs || 'EPSG:4326',
    lodLevel: lodGrid.level,
    width,
    height,
    worldWidth: WORLD_WIDTH,
    worldDepth: WORLD_DEPTH,
    bounds: manifest.bounds,
    minElevationM: Number(minM.toFixed(2)),
    maxElevationM: Number(maxM.toFixed(2)),
    baseWorldMrl: midM - 1.5 * metersPerWorldY,
    metersPerWorldY,
    elevationsM: elevations,
    worldYGrid,
    benches,
    isProvisional: false,
    isInterpolated,
    demManifest: manifest,
  };
}

// ============================================================================
// BILINEAR ELEVATION & NORMAL SAMPLER (USED BY 3D, 2D, AND TRUCK KINEMATICS)
// ============================================================================

export function sampleTerrainAtXZ(
  surface: TerrainSurface,
  x: number,
  z: number,
  verticalExaggeration = 1.0
): TerrainSample {
  const u = Math.max(0, Math.min(1, (x + surface.worldWidth * 0.5) / surface.worldWidth));
  const v = Math.max(0, Math.min(1, (z + surface.worldDepth * 0.5) / surface.worldDepth));

  const gx = u * (surface.width - 1);
  const gz = v * (surface.height - 1);
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gz);
  const c1 = Math.min(surface.width - 1, c0 + 1);
  const r1 = Math.min(surface.height - 1, r0 + 1);
  const tx = gx - c0;
  const tz = gz - r0;

  const i00 = r0 * surface.width + c0;
  const i10 = r0 * surface.width + c1;
  const i01 = r1 * surface.width + c0;
  const i11 = r1 * surface.width + c1;

  const wy00 = surface.worldYGrid[i00];
  const wy10 = surface.worldYGrid[i10];
  const wy01 = surface.worldYGrid[i01];
  const wy11 = surface.worldYGrid[i11];
  const rawWorldY =
    wy00 * (1 - tx) * (1 - tz) +
    wy10 * tx * (1 - tz) +
    wy01 * (1 - tx) * tz +
    wy11 * tx * tz;

  const em00 = surface.elevationsM[i00];
  const em10 = surface.elevationsM[i10];
  const em01 = surface.elevationsM[i01];
  const em11 = surface.elevationsM[i11];
  const elevationM =
    em00 * (1 - tx) * (1 - tz) +
    em10 * tx * (1 - tz) +
    em01 * (1 - tx) * tz +
    em11 * tx * tz;

  const cellW = surface.worldWidth / (surface.width - 1);
  const cellH = surface.worldDepth / (surface.height - 1);
  const dydx = ((wy10 - wy00) * (1 - tz) + (wy11 - wy01) * tz) / cellW * verticalExaggeration;
  const dydz = ((wy01 - wy00) * (1 - tx) + (wy11 - wy10) * tx) / cellH * verticalExaggeration;

  const nx = -dydx;
  const ny = 1.0;
  const nz = -dydz;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const slopeDeg = (Math.atan(Math.hypot(dydx, dydz)) * 180) / Math.PI;

  // Determine nearest bench tag for operational context
  let benchTag = `${Math.round(elevationM)} mRL`;
  let nearestDiff = Infinity;
  for (const b of surface.benches) {
    const diff = Math.abs(elevationM - b.elevationM);
    if (diff < nearestDiff && diff < 6.5) {
      nearestDiff = diff;
      benchTag = b.label;
    }
  }

  return {
    worldY: rawWorldY * verticalExaggeration,
    elevationM,
    slopeDeg,
    normalX: nx / nLen,
    normalY: ny / nLen,
    normalZ: nz / nLen,
    benchTag,
  };
}

/**
 * Projects any 2D/3D waypoint onto the exact terrain surface elevation so equipment
 * and haul roads hug real DEM topography or provisional multi-bench ramps seamlessly.
 */
export function groundPointOnTerrain(
  surface: TerrainSurface,
  x: number,
  z: number,
  verticalExaggeration = 1.0,
  yOffset = 0
): Vec3 {
  const s = sampleTerrainAtXZ(surface, x, z, verticalExaggeration);
  return { x, y: s.worldY + yOffset, z };
}

// ============================================================================
// HYPSOMETRIC & GEOLOGICAL COLOR RAMP (SHARED BY 3D MESH & 2D CONTOUR MAP)
// ============================================================================

export function getElevationColorRgb(
  elevationM: number,
  minM: number,
  maxM: number,
  slopeDeg: number,
  colorMode: 'natural' | 'topographic' | 'bench' | 'geological'
): [number, number, number] {
  const t = Math.max(0, Math.min(1, (elevationM - minM) / Math.max(1e-4, maxM - minM)));

  if (colorMode === 'topographic') {
    // High-contrast hypsometric topographic ramp (deep pit slate-teal -> ochre -> limestone buff -> ridge russet)
    const stops: Array<[number, [number, number, number]]> = [
      [0.0, [34, 78, 108]],
      [0.25, [54, 126, 124]],
      [0.5, [138, 158, 96]],
      [0.75, [196, 156, 86]],
      [1.0, [168, 96, 68]],
    ];
    return lerpRgbStops(stops, t);
  }

  if (colorMode === 'bench') {
    // Quantized elevation bench bands for crisp bench-step inspection
    const band = Math.floor(t * 5.999);
    const palette: Array<[number, number, number]> = [
      [58, 86, 118],
      [78, 114, 128],
      [126, 134, 118],
      [168, 152, 116],
      [182, 138, 94],
      [142, 112, 86],
    ];
    const base = palette[band] ?? palette[3];
    const shade = slopeDeg > 24 ? 0.78 : 1.0;
    return [Math.round(base[0] * shade), Math.round(base[1] * shade), Math.round(base[2] * shade)];
  }

  if (colorMode === 'geological') {
    // Lithological strata bands (deep high-grade grey limestone -> dolomitic limestone -> marl -> weathered red OB cap)
    if (t < 0.28) return [96, 110, 126]; // High-grade crystalline limestone
    if (t < 0.56) return [158, 154, 134]; // Bedded grey-buff limestone
    if (t < 0.78) return [166, 132, 92]; // Calcareous shale / transition
    return [148, 94, 68]; // Lateritic overburden caprock
  }

  // Natural realistic open-cast limestone quarry shading (pale grey-buff limestone benches, darker exposed batters, warm earthy rim)
  const stops: Array<[number, [number, number, number]]> = [
    [0.0, [94, 99, 106]], // Deep pit limestone floor
    [0.32, [134, 133, 122]], // Mid limestone working bench
    [0.62, [154, 144, 124]], // Upper buff limestone / transition
    [0.82, [132, 116, 94]], // Natural weathered rim / overburden
    [1.0, [118, 98, 78]], // Spoil dump / high ridge
  ];
  const [r, g, b] = lerpRgbStops(stops, t);
  // Subtle batter face darkening on steep excavated rock walls
  const rockWallShade = slopeDeg > 26 ? 0.76 : slopeDeg > 14 ? 0.88 : 1.0;
  return [
    Math.round(r * rockWallShade),
    Math.round(g * rockWallShade),
    Math.round(b * rockWallShade),
  ];
}

function lerpRgbStops(
  stops: Array<[number, [number, number, number]]>,
  t: number
): [number, number, number] {
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

// ============================================================================
// MARCHING-SQUARES CONTOUR EXTRACTOR (SHARED BY 3D OVERLAY & 2D CONTOUR MAP)
// ============================================================================

/**
 * Extracts iso-elevation contour segments directly from the active TerrainSurface grid.
 * Caps total segments cleanly for smooth 60fps WebGL & 2D Canvas performance.
 */
export function extractContourSegments(
  surface: TerrainSurface,
  intervalM: number,
  verticalExaggeration = 1.0,
  stride = 1
): ContourSegment[] {
  const safeInterval = Math.max(1, intervalM);
  const startElev = Math.ceil(surface.minElevationM / safeInterval) * safeInterval;
  const endElev = Math.floor(surface.maxElevationM / safeInterval) * safeInterval;
  if (endElev < startElev) return [];

  const levels: number[] = [];
  for (let e = startElev; e <= endElev; e += safeInterval) {
    levels.push(e);
    if (levels.length >= 42) break;
  }

  const segments: ContourSegment[] = [];
  const step = Math.max(1, stride);
  const w = surface.width;
  const h = surface.height;
  const elev = surface.elevationsM;
  const wyGrid = surface.worldYGrid;

  const colToX = (c: number) => (c / (w - 1) - 0.5) * surface.worldWidth;
  const rowToZ = (r: number) => (r / (h - 1) - 0.5) * surface.worldDepth;

  for (const level of levels) {
    const isIndex = Math.round(level / safeInterval) % 5 === 0;
    for (let r = 0; r < h - step; r += step) {
      const rNext = Math.min(h - 1, r + step);
      const z0 = rowToZ(r);
      const z1 = rowToZ(rNext);

      for (let c = 0; c < w - step; c += step) {
        const cNext = Math.min(w - 1, c + step);
        const v00 = elev[r * w + c];
        const v10 = elev[r * w + cNext];
        const v11 = elev[rNext * w + cNext];
        const v01 = elev[rNext * w + c];

        const minCell = Math.min(v00, v10, v11, v01);
        const maxCell = Math.max(v00, v10, v11, v01);
        if (level < minCell || level > maxCell) continue;

        const x0 = colToX(c);
        const x1 = colToX(cNext);
        const y00 = wyGrid[r * w + c] * verticalExaggeration;
        const y10 = wyGrid[r * w + cNext] * verticalExaggeration;
        const y11 = wyGrid[rNext * w + cNext] * verticalExaggeration;
        const y01 = wyGrid[rNext * w + c] * verticalExaggeration;

        const pts: Array<[number, number, number]> = [];
        const checkEdge = (
          va: number,
          vb: number,
          xa: number,
          za: number,
          ya: number,
          xb: number,
          zb: number,
          yb: number
        ) => {
          if ((va < level && vb >= level) || (vb < level && va >= level)) {
            const t = (level - va) / (vb - va || 1e-6);
            pts.push([xa + (xb - xa) * t, za + (zb - za) * t, ya + (yb - ya) * t]);
          }
        };

        checkEdge(v00, v10, x0, z0, y00, x1, z0, y10);
        checkEdge(v10, v11, x1, z0, y10, x1, z1, y11);
        checkEdge(v11, v01, x1, z1, y11, x0, z1, y01);
        checkEdge(v01, v00, x0, z1, y01, x0, z0, y00);

        if (pts.length >= 2) {
          segments.push({
            x1: pts[0][0],
            z1: pts[0][1],
            y1: pts[0][2],
            x2: pts[1][0],
            z2: pts[1][1],
            y2: pts[1][2],
            elevationM: level,
            isIndex,
          });
          if (pts.length === 4) {
            segments.push({
              x1: pts[2][0],
              z1: pts[2][1],
              y1: pts[2][2],
              x2: pts[3][0],
              z2: pts[3][1],
              y2: pts[3][2],
              elevationM: level,
              isIndex,
            });
          }
        }
      }
    }
  }

  return segments;
}

// ============================================================================
// ROUTE DEVIATION & GEOFENCE GEOMETRY HELPERS (FOR GPS TRACKING)
// ============================================================================

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Computes minimum perpendicular distance (meters) from a GPS point to the active mine's
 * shared haul road corridors. Used for authentic Route Deviation detection in GPS Tracking.
 */
export function distanceToNearestHaulRoadM(
  lat: number,
  lng: number,
  haulRoads: HaulRoadConfig[]
): { distanceM: number; nearestRoad: HaulRoadConfig | null; isDeviated: boolean } {
  let bestDist = Infinity;
  let nearestRoad: HaulRoadConfig | null = null;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  for (const road of haulRoads) {
    if (!road.active || road.waypoints.length < 2) continue;
    for (let i = 0; i < road.waypoints.length - 1; i++) {
      const a = road.waypoints[i];
      const b = road.waypoints[i + 1];
      const ax = (a.lng - lng) * 111320 * cosLat;
      const ay = (a.lat - lat) * 111320;
      const bx = (b.lng - lng) * 111320 * cosLat;
      const by = (b.lat - lat) * 111320;
      const seg = distanceToSegment2D(0, 0, ax, ay, bx, by);
      if (seg.dist < bestDist) {
        bestDist = seg.dist;
        nearestRoad = road;
      }
    }
  }

  const thresholdM = Math.max(38, (nearestRoad?.corridorWidthM || 28) * 1.45);
  return {
    distanceM: Number.isFinite(bestDist) ? Math.round(bestDist) : 0,
    nearestRoad,
    isDeviated: Boolean(nearestRoad) && bestDist > thresholdM,
  };
}
