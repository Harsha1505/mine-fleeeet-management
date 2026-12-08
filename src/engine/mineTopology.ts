import { sampleTerrainAtXZ, type TerrainSurface } from './terrainEngine';
import type { HaulRoadConfig, LoadingZone, Vec3 } from './types';

/**
 * Spatial haul-road routing & queue slot kinematics shared across:
 *  - Bharathi Cement Limestone Mine (MINE-BCCPL)
 *  - Vindhya Multi-Mineral Open-Cast Pit (MINE-01)
 *  - Any administrator-created mines
 *
 * All waypoints automatically ground onto the active mine's TerrainSurface (either
 * uploaded multi-LOD GeoTIFF/contour DEM or irregular provisional multi-bench model).
 */

export const CRUSHER_POS: Vec3 = { x: 28.0, y: 6.2, z: -14.0 };
export const CRUSHER_QUEUE_START: Vec3 = { x: 22.8, y: 5.7, z: -9.5 };
export const OB_DUMP_POS: Vec3 = { x: -27.5, y: 6.6, z: -18.0 };

export const PIT_CENTER = { x: -2.0, z: 3.5 };

export const BENCH_LEVELS = [
  { id: 'B1', label: 'Bench B1 (Upper OB)', y: 3.1, radiusX: 24.0, radiusZ: 17.0 },
  { id: 'B2', label: 'Bench B2 (Mid Limestone)', y: 0.0, radiusX: 16.5, radiusZ: 12.5 },
  { id: 'B3', label: 'Bench B3 (Deep Limestone)', y: -2.5, radiusX: 10.2, radiusZ: 7.4 },
] as const;

export function createDefaultLoadingZones(): LoadingZone[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'LZ-01',
      name: 'East Limestone Bench Face B2 (Provisional)',
      benchLevel: 'Bench B2 (194 mRL)',
      materialType: 'Mineral',
      materialName: 'Limestone',
      assignedExcavatorId: 'EX-01',
      position: { x: 8.5, y: 0.0, z: 12.0 },
      queueEntryPoint: { x: 13.0, y: 0.2, z: 11.4 },
      active: true,
      zoneStatus: 'Active',
      availabilityPct: 94.5,
      ratedLoadingRateTph: 650,
      totalLoadedTonnes: 1620,
      completedLoads: 32,
      avgLoadingSec: 164,
      lastModified: now,
    },
    {
      id: 'LZ-02',
      name: 'Central Deep Limestone Floor B3 (Provisional)',
      benchLevel: 'Bench B3 (184 mRL)',
      materialType: 'Mineral',
      materialName: 'High-Grade Limestone',
      assignedExcavatorId: 'EX-02',
      position: { x: -7.5, y: -2.5, z: 3.0 },
      queueEntryPoint: { x: -2.4, y: -2.2, z: 6.8 },
      active: true,
      zoneStatus: 'Active',
      availabilityPct: 91.8,
      ratedLoadingRateTph: 610,
      totalLoadedTonnes: 1480,
      completedLoads: 26,
      avgLoadingSec: 178,
      lastModified: now,
    },
    {
      id: 'LZ-03',
      name: 'West Overburden Stripping Cut B1 (Provisional)',
      benchLevel: 'Bench B1 (206 mRL)',
      materialType: 'Overburden',
      materialName: 'Overburden',
      assignedExcavatorId: 'EX-03',
      position: { x: -23.0, y: 3.1, z: 7.5 },
      queueEntryPoint: { x: -24.5, y: 3.4, z: 2.0 },
      active: true,
      zoneStatus: 'Active',
      availabilityPct: 90.2,
      ratedLoadingRateTph: 550,
      totalLoadedTonnes: 1020,
      completedLoads: 25,
      avgLoadingSec: 172,
      lastModified: now,
    },
  ];
}

function groundWaypoint(
  x: number,
  z: number,
  fallbackY: number,
  surface?: TerrainSurface | null
): Vec3 {
  if (surface) {
    const sample = sampleTerrainAtXZ(surface, x, z, 1.0);
    return { x, y: sample.worldY, z };
  }
  return { x, y: fallbackY, z };
}

/**
 * Generates smooth 3D haul road waypoints from any loading zone to its active destination
 * (Crusher or Overburden Dump), prioritizing the active mine's shared SQLite `haulRoads`
 * corridors so 3D visualization, 2D contour view, and GPS route-deviation share one geometry.
 */
export function buildHaulWaypoints(
  zone: LoadingZone,
  outbound: boolean,
  options?: {
    haulRoads?: HaulRoadConfig[];
    crusherPos?: Vec3;
    crusherQueueStart?: Vec3;
    obDumpPos?: Vec3;
    terrainSurface?: TerrainSurface | null;
  }
): Vec3[] {
  const surface = options?.terrainSurface ?? null;
  const crusherPos = options?.crusherPos ?? CRUSHER_POS;
  const crusherQueue = options?.crusherQueueStart ?? CRUSHER_QUEUE_START;
  const obDumpPos = options?.obDumpPos ?? OB_DUMP_POS;
  const roads = options?.haulRoads ?? [];

  // 1. Try matching a shared haul road polyline belonging to this mine & material stream
  const matchingStreamRoads = roads.filter(
    (r) => r.active && r.materialStream === zone.materialType && r.waypoints.length >= 2
  );
  if (matchingStreamRoads.length > 0) {
    // Pick the road whose first waypoint is closest to this loading zone
    let bestRoad = matchingStreamRoads[0];
    let bestDist = Infinity;
    for (const r of matchingStreamRoads) {
      const first = r.waypoints[0];
      const d = Math.hypot(first.x - zone.position.x, first.z - zone.position.z);
      if (d < bestDist) {
        bestDist = d;
        bestRoad = r;
      }
    }

    const basePts: Vec3[] = bestRoad.waypoints.map((wp, idx) => {
      const frac = idx / Math.max(1, bestRoad.waypoints.length - 1);
      const endY = zone.materialType === 'Overburden' ? obDumpPos.y : crusherPos.y;
      const interpY = zone.position.y + (endY - zone.position.y) * frac;
      return groundWaypoint(wp.x, wp.z, interpY, surface);
    });

    // Ensure start connects cleanly to the loading zone
    if (Math.hypot(basePts[0].x - zone.position.x, basePts[0].z - zone.position.z) > 2.2) {
      basePts.unshift(groundWaypoint(zone.position.x, zone.position.z, zone.position.y, surface));
    }

    if (outbound) {
      return basePts;
    }

    // Offset return lane slightly laterally (+1.6 world units) for clean two-way haul traffic
    const reversed = [...basePts].reverse();
    const returnPts: Vec3[] = reversed.map((pt, idx) => {
      if (idx === 0 || idx === reversed.length - 1) return pt;
      const prev = reversed[idx - 1];
      const next = reversed[idx + 1];
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;
      const ox = pt.x + nx * 1.5;
      const oz = pt.z + nz * 1.5;
      return groundWaypoint(ox, oz, pt.y, surface);
    });
    return returnPts;
  }

  // 2. Fallback switchback geometry grounded to active terrain
  if (zone.materialType === 'Overburden') {
    const haulOut: Vec3[] = [
      groundWaypoint(zone.position.x, zone.position.z, zone.position.y, surface),
      groundWaypoint(zone.position.x - 2.4, zone.position.z - 5.8, zone.position.y + 0.9, surface),
      groundWaypoint(obDumpPos.x - 0.8, (zone.position.z + obDumpPos.z) * 0.5, 5.2, surface),
      groundWaypoint(obDumpPos.x, obDumpPos.z, obDumpPos.y, surface),
    ];
    if (outbound) return haulOut;
    return [...haulOut].reverse();
  }

  const haulOut: Vec3[] = [
    groundWaypoint(zone.position.x, zone.position.z, zone.position.y, surface),
    groundWaypoint(zone.position.x + 6.5, zone.position.z + 1.2, zone.position.y + 1.0, surface),
    groundWaypoint(18.5, 4.0, 2.5, surface),
    groundWaypoint(crusherQueue.x, crusherQueue.z, crusherQueue.y, surface),
    groundWaypoint(crusherPos.x, crusherPos.z, crusherPos.y, surface),
  ];
  if (outbound) return haulOut;
  return [...haulOut].reverse();
}

/**
 * Sample a point, heading, and longitudinal slope pitch along a polyline of waypoints at t in [0, 1].
 */
export function samplePolyline(
  points: Vec3[],
  t: number,
  terrainSurface?: TerrainSurface | null
): { pos: Vec3; headingRad: number; pitchRad: number } {
  if (points.length === 0) {
    return { pos: { x: 0, y: 0, z: 0 }, headingRad: 0, pitchRad: 0 };
  }
  if (points.length === 1) {
    return { pos: { ...points[0] }, headingRad: 0, pitchRad: 0 };
  }

  const clamped = Math.max(0, Math.min(1, t));
  const segLengths: number[] = [];
  let totalLen = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    const dz = points[i + 1].z - points[i].z;
    const len = Math.hypot(dx, dy, dz);
    segLengths.push(len);
    totalLen += len;
  }

  if (totalLen < 1e-4) {
    return { pos: { ...points[0] }, headingRad: 0, pitchRad: 0 };
  }

  let targetDist = clamped * totalLen;
  for (let i = 0; i < segLengths.length; i++) {
    const segLen = segLengths[i];
    if (targetDist <= segLen || i === segLengths.length - 1) {
      const localT = segLen > 1e-4 ? Math.max(0, Math.min(1, targetDist / segLen)) : 0;
      const a = points[i];
      const b = points[i + 1];
      const x = a.x + (b.x - a.x) * localT;
      const z = a.z + (b.z - a.z) * localT;
      let y = a.y + (b.y - a.y) * localT;

      const horizLen = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const headingRad = Math.atan2(b.x - a.x, b.z - a.z);
      let pitchRad = Math.atan2(b.y - a.y, horizLen);

      if (terrainSurface) {
        const s0 = sampleTerrainAtXZ(terrainSurface, x, z, 1.0);
        y = s0.worldY;
        const aheadX = x + Math.sin(headingRad) * 1.1;
        const aheadZ = z + Math.cos(headingRad) * 1.1;
        const s1 = sampleTerrainAtXZ(terrainSurface, aheadX, aheadZ, 1.0);
        pitchRad = Math.max(-0.28, Math.min(0.28, Math.atan2(s1.worldY - s0.worldY, 1.1)));
      }

      return { pos: { x, y, z }, headingRad, pitchRad };
    }
    targetDist -= segLen;
  }

  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  return {
    pos: { ...last },
    headingRad: Math.atan2(last.x - prev.x, last.z - prev.z),
    pitchRad: 0,
  };
}

/**
 * Compute world slot position for a truck waiting in queue at a loading zone or crusher.
 */
export function getQueueSlotPosition(
  anchor: Vec3,
  entry: Vec3,
  queueIndex: number,
  terrainSurface?: TerrainSurface | null
): { pos: Vec3; headingRad: number } {
  const dx = entry.x - anchor.x;
  const dz = entry.z - anchor.z;
  const dist = Math.hypot(dx, dz) || 1;
  const nx = dx / dist;
  const nz = dz / dist;
  const spacing = 3.5;
  const offset = 3.6 + queueIndex * spacing;
  const x = anchor.x + nx * offset;
  const z = anchor.z + nz * offset;
  const y = terrainSurface ? sampleTerrainAtXZ(terrainSurface, x, z, 1.0).worldY : anchor.y;
  return {
    pos: { x, y, z },
    headingRad: Math.atan2(-nx, -nz),
  };
}
