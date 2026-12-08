import {
  buildHaulWaypoints,
  CRUSHER_POS,
  CRUSHER_QUEUE_START,
  createDefaultLoadingZones,
  getQueueSlotPosition,
  OB_DUMP_POS,
  samplePolyline,
} from './mineTopology';
import { sampleTerrainAtXZ, type TerrainSurface } from './terrainEngine';
import type {
  CompletedCycleRecord,
  ConfiguredEquipment,
  ConfiguredZone,
  CrusherStation,
  DataSourceMode,
  DozerUnit,
  DumpTruck,
  Excavator,
  FleetStateSnapshot,
  HaulRoadConfig,
  LoaderUnit,
  LoadingZone,
  MaterialType,
  MineConfig,
  SupervisorActionLog,
  SystemThresholds,
  Vec3,
} from './types';

export const DEFAULT_THRESHOLDS: SystemThresholds = {
  idleThresholdSec: 300,
  crusherQueueAlertCount: 2,
  loadingQueueAlertCount: 2,
  plannedShiftMineralTonnes: 5400,
  plannedShiftObTonnes: 2200,
  crusherRatedCapacityTph: 1050,
  obToMineralWarningRatio: 0.48,
  rfidDedupSec: 120,
  gpsTimeoutSec: 180,
};

export function classifyMaterialStream(materialName: string): MaterialType {
  const lower = (materialName || '').toLowerCase();
  if (lower.includes('overburden') || lower === 'ob' || lower.includes('waste')) {
    return 'Overburden';
  }
  return 'Mineral';
}

function generateInitialHistoricalCycles(
  truckIds: string[],
  obTruckIds: string[],
  options?: {
    mineId?: string;
    mineralZones?: Array<{ id: string; materialName: string }>;
    obZoneId?: string;
    crusherCode?: string;
  }
): CompletedCycleRecord[] {
  const records: CompletedCycleRecord[] = [];
  const now = Date.now();
  const mineKey = options?.mineId || 'MINE-BCCPL';
  const mineralTrucks =
    truckIds.length > 0
      ? truckIds
      : ['DT-201', 'DT-202', 'DT-203', 'DT-204', 'DT-205', 'DT-206', 'DT-207'];
  const obTrucks = obTruckIds.length > 0 ? obTruckIds : ['DT-208', 'DT-209', 'DT-210'];
  const mineralZones =
    options?.mineralZones && options.mineralZones.length > 0
      ? options.mineralZones
      : [
          { id: 'LZ-01', materialName: 'Limestone' },
          { id: 'LZ-02', materialName: 'High-Grade Limestone' },
        ];
  const obZoneId = options?.obZoneId || 'LZ-03';
  const crusherCode = options?.crusherCode || 'CR-01';

  let seed = 4219;
  for (let i = 0; i < mineKey.length; i++) {
    seed = (seed * 31 + mineKey.charCodeAt(i)) % 2147483640;
  }
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let hour = 6; hour <= 13; hour++) {
    const mineralTrips = 7 + Math.floor(rand() * 3);
    for (let i = 0; i < mineralTrips; i++) {
      const truckId = mineralTrucks[(hour * 3 + i) % mineralTrucks.length];
      const mz = mineralZones[i % mineralZones.length];
      const loadingSec = Math.round(150 + rand() * 55);
      const travelLoadedSec = Math.round(240 + rand() * 75);
      const queueSec = Math.round(35 + rand() * 140);
      const unloadingSec = Math.round(85 + rand() * 35);
      const travelEmptySec = Math.round(195 + rand() * 55);
      const totalCycleSec = loadingSec + travelLoadedSec + queueSec + unloadingSec + travelEmptySec;
      const payloadTonnes = Number((44.5 + rand() * 11.5).toFixed(1));
      records.push({
        id: `CYC-${mineKey}-D0-H${hour}-M${i}`,
        timestamp: new Date(now - (14 - hour) * 3600_000 + i * 320_000).toISOString(),
        truckId,
        loadingPointId: mz.id,
        destinationId: crusherCode,
        materialType: 'Mineral',
        materialName: mz.materialName,
        payloadTonnes,
        loadingSec,
        travelLoadedSec,
        queueSec,
        unloadingSec,
        travelEmptySec,
        totalCycleSec,
        hourSlot: hour,
        dayOffset: 0,
      });
    }

    const obTrips = 3 + Math.floor(rand() * 2);
    for (let i = 0; i < obTrips; i++) {
      const truckId = obTrucks[(hour + i) % obTrucks.length];
      const loadingSec = Math.round(155 + rand() * 45);
      const travelLoadedSec = Math.round(215 + rand() * 65);
      const queueSec = Math.round(20 + rand() * 75);
      const unloadingSec = Math.round(70 + rand() * 25);
      const travelEmptySec = Math.round(180 + rand() * 45);
      const totalCycleSec = loadingSec + travelLoadedSec + queueSec + unloadingSec + travelEmptySec;
      const payloadTonnes = Number((35.0 + rand() * 7.8).toFixed(1));
      records.push({
        id: `CYC-${mineKey}-D0-H${hour}-OB${i}`,
        timestamp: new Date(now - (14 - hour) * 3600_000 + i * 540_000).toISOString(),
        truckId,
        loadingPointId: obZoneId,
        destinationId: 'OB-DUMP-01',
        materialType: 'Overburden',
        materialName: 'Overburden',
        payloadTonnes,
        loadingSec,
        travelLoadedSec,
        queueSec,
        unloadingSec,
        travelEmptySec,
        totalCycleSec,
        hourSlot: hour,
        dayOffset: 0,
      });
    }
  }

  for (let day = 1; day <= 14; day++) {
    const mineralCount = 62 + Math.floor(rand() * 14);
    const obCount = 24 + Math.floor(rand() * 10);
    for (let i = 0; i < mineralCount; i++) {
      const mz = mineralZones[i % mineralZones.length];
      const loadingSec = Math.round(155 + rand() * 50);
      const travelLoadedSec = Math.round(245 + rand() * 70);
      const queueSec = Math.round(40 + rand() * 125);
      const unloadingSec = Math.round(88 + rand() * 32);
      const travelEmptySec = Math.round(195 + rand() * 50);
      records.push({
        id: `CYC-${mineKey}-D${day}-M${i}`,
        timestamp: new Date(now - day * 86_400_000 + i * 420_000).toISOString(),
        truckId: mineralTrucks[i % mineralTrucks.length],
        loadingPointId: mz.id,
        destinationId: crusherCode,
        materialType: 'Mineral',
        materialName: mz.materialName,
        payloadTonnes: Number((45.8 + rand() * 8.4).toFixed(1)),
        loadingSec,
        travelLoadedSec,
        queueSec,
        unloadingSec,
        travelEmptySec,
        totalCycleSec: loadingSec + travelLoadedSec + queueSec + unloadingSec + travelEmptySec,
        hourSlot: 6 + (i % 10),
        dayOffset: day,
      });
    }
    for (let i = 0; i < obCount; i++) {
      const loadingSec = Math.round(160 + rand() * 45);
      const travelLoadedSec = Math.round(215 + rand() * 60);
      const queueSec = Math.round(25 + rand() * 70);
      const unloadingSec = Math.round(72 + rand() * 24);
      const travelEmptySec = Math.round(178 + rand() * 45);
      records.push({
        id: `CYC-${mineKey}-D${day}-OB${i}`,
        timestamp: new Date(now - day * 86_400_000 + i * 750_000).toISOString(),
        truckId: obTrucks[i % obTrucks.length],
        loadingPointId: obZoneId,
        destinationId: 'OB-DUMP-01',
        materialType: 'Overburden',
        materialName: 'Overburden',
        payloadTonnes: Number((35.2 + rand() * 6.5).toFixed(1)),
        loadingSec,
        travelLoadedSec,
        queueSec,
        unloadingSec,
        travelEmptySec,
        totalCycleSec: loadingSec + travelLoadedSec + queueSec + unloadingSec + travelEmptySec,
        hourSlot: 6 + (i % 10),
        dayOffset: day,
      });
    }
  }

  return records;
}

const LOADER_ANCHORS: Vec3[] = [
  { x: 15.5, y: 6.0, z: 12.0 },
  { x: 29.5, y: 6.0, z: -15.5 },
  { x: 19.5, y: 6.0, z: 14.5 },
  { x: 28.0, y: 6.0, z: -8.5 },
];

const DOZER_ANCHORS: Vec3[] = [
  { x: -24.5, y: 6.2, z: -14.5 },
  { x: -12.5, y: 0.2, z: 12.2 },
  { x: -28.0, y: 6.2, z: -17.5 },
  { x: -18.0, y: 3.2, z: 10.5 },
];

export function createInitialFleetState(mode: DataSourceMode = 'demonstration'): FleetStateSnapshot {
  const now = new Date().toISOString();
  const baseZones = createDefaultLoadingZones();
  const loadingZones: LoadingZone[] = baseZones.map((z) => ({
    ...z,
    materialName: z.id === 'LZ-02' ? 'High-Grade Limestone' : z.materialType === 'Mineral' ? 'Limestone' : 'Overburden',
  }));

  const cycles = generateInitialHistoricalCycles(
    ['DT-201', 'DT-202', 'DT-203', 'DT-204', 'DT-205', 'DT-206', 'DT-207'],
    ['DT-208', 'DT-209', 'DT-210'],
    {
      mineId: 'MINE-BCCPL',
      mineralZones: [
        { id: 'LZ-01', materialName: 'Limestone' },
        { id: 'LZ-02', materialName: 'High-Grade Limestone' },
      ],
      obZoneId: 'LZ-03',
      crusherCode: 'CR-01',
    }
  );

  const todayCycles = cycles.filter((c) => c.dayOffset === 0);
  const crusherTodayTonnes = todayCycles
    .filter((c) => c.destinationId === 'CR-01')
    .reduce((acc, c) => acc + c.payloadTonnes, 0);
  const crusherTodayCount = todayCycles.filter((c) => c.destinationId === 'CR-01').length;

  loadingZones.forEach((zone) => {
    const zCycles = todayCycles.filter((c) => c.loadingPointId === zone.id);
    zone.totalLoadedTonnes = Math.round(zCycles.reduce((s, c) => s + c.payloadTonnes, 0));
    zone.completedLoads = zCycles.length;
    zone.avgLoadingSec = zCycles.length
      ? Math.round(zCycles.reduce((s, c) => s + c.loadingSec, 0) / zCycles.length)
      : 170;
  });

  const excavators: Excavator[] = [
    {
      id: 'EX-01',
      model: 'Komatsu PC850-8',
      type: 'Excavator',
      assignedLoadingPointId: 'LZ-01',
      materialType: 'Mineral',
      materialName: 'Limestone',
      status: 'Loading',
      currentActivity: 'Loading DT-101 at Bench B2',
      bucketCapacityTonnes: 5.5,
      idleDurationSec: 0,
      cumulativeIdleSec: 420,
      activeDurationSec: 23800,
      totalTonnesLoaded: loadingZones[0].totalLoadedTonnes,
      availabilityPct: 94.5,
      worldPos: {
        x: loadingZones[0].position.x - 2.9,
        y: loadingZones[0].position.y,
        z: loadingZones[0].position.z + 1.5,
      },
      swingAngleRad: 0.4,
      boomAngleRad: 0.35,
      stickAngleRad: -0.65,
      bucketAngleRad: -0.4,
      loadingTruckId: 'DT-101',
      lastUpdated: now,
    },
    {
      id: 'EX-02',
      model: 'CAT 374F L',
      type: 'Excavator',
      assignedLoadingPointId: 'LZ-02',
      materialType: 'Mineral',
      materialName: 'Iron Ore',
      status: 'Active',
      currentActivity: 'Ready at Deep Ore Sump B3',
      bucketCapacityTonnes: 5.2,
      idleDurationSec: 48,
      cumulativeIdleSec: 690,
      activeDurationSec: 22900,
      totalTonnesLoaded: loadingZones[1].totalLoadedTonnes,
      availabilityPct: 91.2,
      worldPos: {
        x: loadingZones[1].position.x - 2.9,
        y: loadingZones[1].position.y,
        z: loadingZones[1].position.z - 1.2,
      },
      swingAngleRad: 1.1,
      boomAngleRad: 0.25,
      stickAngleRad: -0.5,
      bucketAngleRad: -0.2,
      loadingTruckId: null,
      lastUpdated: now,
    },
    {
      id: 'EX-03',
      model: 'Hitachi EX1200-7',
      type: 'Excavator',
      assignedLoadingPointId: 'LZ-03',
      materialType: 'Overburden',
      materialName: 'Overburden',
      status: 'Loading',
      currentActivity: 'Loading DT-108 at West OB Strip B1',
      bucketCapacityTonnes: 6.2,
      idleDurationSec: 0,
      cumulativeIdleSec: 540,
      activeDurationSec: 22100,
      totalTonnesLoaded: loadingZones[2].totalLoadedTonnes,
      availabilityPct: 89.8,
      worldPos: {
        x: loadingZones[2].position.x - 3.0,
        y: loadingZones[2].position.y,
        z: loadingZones[2].position.z + 1.2,
      },
      swingAngleRad: -0.3,
      boomAngleRad: 0.3,
      stickAngleRad: -0.6,
      bucketAngleRad: -0.35,
      loadingTruckId: 'DT-108',
      lastUpdated: now,
    },
  ];

  const loaders: LoaderUnit[] = [
    {
      id: 'LD-01',
      model: 'CAT 988K Wheel Loader',
      type: 'Loader',
      assignedZoneId: 'LZ-04',
      materialType: 'Mineral',
      materialName: 'Limestone',
      status: 'Active',
      currentActivity: 'Reclaiming crushed surge pile at East Bay',
      bucketCapacityTonnes: 6.4,
      idleDurationSec: 0,
      cumulativeIdleSec: 380,
      activeDurationSec: 21500,
      totalTonnesReclaimed: 1120,
      worldPos: { ...LOADER_ANCHORS[0] },
      anchorPos: { ...LOADER_ANCHORS[0] },
      headingRad: 0.5,
      bucketLift: 0.25,
      shuttlePhase: 0.2,
      lastUpdated: now,
    },
    {
      id: 'LD-02',
      model: 'Komatsu WA600-8',
      type: 'Loader',
      assignedZoneId: 'CR-01',
      materialType: 'Mineral',
      materialName: 'Limestone',
      status: 'Active',
      currentActivity: 'Feeding crusher surge pad & dressing apron',
      bucketCapacityTonnes: 6.0,
      idleDurationSec: 0,
      cumulativeIdleSec: 510,
      activeDurationSec: 20100,
      totalTonnesReclaimed: 940,
      worldPos: { ...LOADER_ANCHORS[1] },
      anchorPos: { ...LOADER_ANCHORS[1] },
      headingRad: -1.1,
      bucketLift: 0.4,
      shuttlePhase: 1.7,
      lastUpdated: now,
    },
  ];

  const dozers: DozerUnit[] = [
    {
      id: 'DZ-01',
      model: 'CAT D9T Track Dozer',
      type: 'Dozer',
      assignedZoneId: 'OB-DUMP-01',
      materialType: 'Overburden',
      materialName: 'Overburden',
      status: 'Active',
      currentActivity: 'Pushing & grading OB spoil dump crest',
      idleDurationSec: 0,
      cumulativeIdleSec: 460,
      activeDurationSec: 22400,
      worldPos: { ...DOZER_ANCHORS[0] },
      anchorPos: { ...DOZER_ANCHORS[0] },
      headingRad: -0.7,
      bladeHeight: 0.1,
      gradePhase: 0.4,
      lastUpdated: now,
    },
    {
      id: 'DZ-02',
      model: 'Komatsu D275AX-5',
      type: 'Dozer',
      assignedZoneId: 'LZ-01',
      materialType: 'Mineral',
      materialName: 'Limestone',
      status: 'Active',
      currentActivity: 'Clearing bench floor & haul berm at LZ-01',
      idleDurationSec: 0,
      cumulativeIdleSec: 590,
      activeDurationSec: 19800,
      worldPos: { ...DOZER_ANCHORS[1] },
      anchorPos: { ...DOZER_ANCHORS[1] },
      headingRad: 1.3,
      bladeHeight: 0.15,
      gradePhase: 2.1,
      lastUpdated: now,
    },
  ];

  const truckConfigs: Array<{
    id: string;
    model: string;
    rfidTagUid: string;
    zoneId: string;
    phase: DumpTruck['phase'];
    routeProgress: number;
    payload: number;
    idleSec: number;
  }> = [
    { id: 'DT-101', model: 'CAT 772G (45t)', rfidTagUid: 'E2:80:11:60:01:01', zoneId: 'LZ-01', phase: 'loading', routeProgress: 0, payload: 21.4, idleSec: 0 },
    { id: 'DT-102', model: 'CAT 772G (45t)', rfidTagUid: 'E2:80:11:60:01:02', zoneId: 'LZ-01', phase: 'queue_loading', routeProgress: 1, payload: 0, idleSec: 0 },
    { id: 'DT-103', model: 'CAT 772G (45t)', rfidTagUid: 'E2:80:11:60:01:03', zoneId: 'LZ-01', phase: 'to_destination', routeProgress: 0.42, payload: 41.2, idleSec: 0 },
    { id: 'DT-104', model: 'Komatsu HD465 (50t)', rfidTagUid: 'E2:80:11:60:01:04', zoneId: 'LZ-02', phase: 'unloading', routeProgress: 1, payload: 45.8, idleSec: 0 },
    { id: 'DT-105', model: 'Komatsu HD465 (50t)', rfidTagUid: 'E2:80:11:60:01:05', zoneId: 'LZ-02', phase: 'queue_crusher', routeProgress: 1, payload: 46.6, idleSec: 0 },
    { id: 'DT-106', model: 'Komatsu HD465 (50t)', rfidTagUid: 'E2:80:11:60:01:06', zoneId: 'LZ-02', phase: 'to_loading', routeProgress: 0.55, payload: 0, idleSec: 0 },
    { id: 'DT-107', model: 'Volvo A45G (42t)', rfidTagUid: 'E2:80:11:60:01:07', zoneId: 'LZ-01', phase: 'idle', routeProgress: 0.25, payload: 0, idleSec: 365 },
    { id: 'DT-108', model: 'Volvo A45G (42t)', rfidTagUid: 'E2:80:11:60:01:08', zoneId: 'LZ-03', phase: 'loading', routeProgress: 0, payload: 18.2, idleSec: 0 },
    { id: 'DT-109', model: 'Volvo A45G (42t)', rfidTagUid: 'E2:80:11:60:01:09', zoneId: 'LZ-03', phase: 'to_destination', routeProgress: 0.58, payload: 35.4, idleSec: 0 },
    { id: 'DT-110', model: 'Volvo A45G (42t)', rfidTagUid: 'E2:80:11:60:01:10', zoneId: 'LZ-03', phase: 'to_loading', routeProgress: 0.45, payload: 0, idleSec: 0 },
  ];

  const trucks: DumpTruck[] = truckConfigs.map((cfg) => {
    const zone = loadingZones.find((z) => z.id === cfg.zoneId) ?? loadingZones[0];
    const materialType = zone.materialType;
    const isMineral = materialType === 'Mineral';
    const truckCycles = todayCycles.filter((c) => c.truckId === cfg.id);
    const totalMoved = Math.round(truckCycles.reduce((s, c) => s + c.payloadTonnes, 0));
    const avgCycle = truckCycles.length
      ? Math.round(truckCycles.reduce((s, c) => s + c.totalCycleSec, 0) / truckCycles.length)
      : 740;
    const cap = cfg.model.includes('50t') ? 50 : cfg.model.includes('45t') ? 45 : 42;

    let worldPos = { ...zone.position };
    let headingRad = 0;
    let status: DumpTruck['status'] = 'Travelling';
    let currentActivity = 'Hauling along pit ramp';

    if (cfg.phase === 'loading') {
      worldPos = { ...zone.position };
      status = 'Loading';
      currentActivity = `Loading ${zone.materialName} at ${zone.id}`;
    } else if (cfg.phase === 'queue_loading') {
      const slot = getQueueSlotPosition(zone.position, zone.queueEntryPoint, 0);
      worldPos = slot.pos;
      headingRad = slot.headingRad;
      status = 'Waiting';
      currentActivity = `Queued at ${zone.id} (#1)`;
    } else if (cfg.phase === 'to_destination') {
      const pts = buildHaulWaypoints(zone, true);
      const sample = samplePolyline(pts, cfg.routeProgress);
      worldPos = sample.pos;
      headingRad = sample.headingRad;
      status = 'Travelling';
      currentActivity = isMineral ? `Hauling ${zone.materialName} to CR-01` : 'Hauling Overburden to OB Dump';
    } else if (cfg.phase === 'queue_crusher') {
      const slot = getQueueSlotPosition(CRUSHER_POS, CRUSHER_QUEUE_START, 0);
      worldPos = slot.pos;
      headingRad = slot.headingRad;
      status = 'Waiting';
      currentActivity = 'Queued at Primary Crusher CR-01';
    } else if (cfg.phase === 'unloading') {
      worldPos = isMineral ? { ...CRUSHER_POS } : { ...OB_DUMP_POS };
      headingRad = Math.PI * 0.75;
      status = 'Unloading';
      currentActivity = isMineral ? `Dumping ${zone.materialName} into CR-01` : 'Tipping OB at Waste Dump';
    } else if (cfg.phase === 'to_loading') {
      const pts = buildHaulWaypoints(zone, false);
      const sample = samplePolyline(pts, cfg.routeProgress);
      worldPos = sample.pos;
      headingRad = sample.headingRad;
      status = 'Travelling';
      currentActivity = `Returning empty to ${zone.id}`;
    } else if (cfg.phase === 'idle') {
      worldPos = { x: 16.0, y: 5.8, z: 10.5 };
      headingRad = -0.8;
      status = 'Idle';
      currentActivity = 'Parked at Pit Rim Staging Bay';
    }

    return {
      id: cfg.id,
      model: cfg.model,
      rfidTagUid: cfg.rfidTagUid,
      type: 'Dump Truck',
      status,
      phase: cfg.phase,
      assignedLoadingPointId: zone.id,
      destinationId: isMineral ? 'CR-01' : 'OB-DUMP-01',
      destinationName: isMineral ? 'Primary Crusher CR-01' : 'OB Waste Dump OB-01',
      materialType,
      materialName: zone.materialName,
      capacityTonnes: cap,
      minPayloadTonnes: Math.round(cap * 0.78),
      maxPayloadTonnes: Math.round(cap * 1.05),
      payloadTonnes: cfg.payload,
      currentActivity,
      idleDurationSec: cfg.idleSec,
      cumulativeIdleSec: cfg.idleSec + 420,
      activeDurationSec: 21800,
      lastCycleTimeSec: avgCycle,
      completedCycles: truckCycles.length,
      totalTonnesMoved: totalMoved,
      speedKmh: status === 'Travelling' ? (cfg.payload > 0 ? 24 : 34) : 0,
      routeProgress: cfg.routeProgress,
      phaseProgress: cfg.phase === 'loading' || cfg.phase === 'unloading' ? 0.45 : 0,
      queueIndex: cfg.phase === 'queue_loading' || cfg.phase === 'queue_crusher' ? 0 : -1,
      worldPos,
      headingRad,
      bedTiltRad: cfg.phase === 'unloading' ? 0.55 : 0,
      lastUpdated: now,
      cycleAccum: {
        loadSec: 165,
        travelLoadedSec: 240,
        queueSec: 55,
        unloadSec: 85,
        travelEmptySec: 190,
      },
    };
  });

  const crusher: CrusherStation = {
    id: 'CR-01',
    name: 'Primary Jaw Crusher Station',
    position: { ...CRUSHER_POS },
    queueEntryPoint: { ...CRUSHER_QUEUE_START },
    availabilityPct: 93.4,
    ratedCapacityTph: DEFAULT_THRESHOLDS.crusherRatedCapacityTph,
    currentThroughputTph: 765,
    materialReceivedTonnes: Math.round(crusherTodayTonnes),
    completedUnloads: crusherTodayCount,
    avgUnloadingSec: 96,
    hopperFillPct: 58,
    motorCurrentAmps: null,
    status: 'Operational',
  };

  return {
    mineId: 'MINE-BCCPL',
    mineName: 'Bharathi Cement Limestone Mine',
    mode,
    simulationElapsedSec: 0,
    isPaused: false,
    speedMultiplier: 1,
    trucks,
    excavators,
    loaders,
    dozers,
    loadingZones,
    crusher,
    cycles,
    thresholds: { ...DEFAULT_THRESHOLDS, plannedShiftMineralTonnes: 6200, plannedShiftObTonnes: 2400, crusherRatedCapacityTph: 1200 },
    supervisorLog: [],
    lastUpdated: now,
  };
}

/**
 * Synchronizes the live runtime simulation state with configured SQLite Mine, Equipment, and Zone records.
 * Dynamically spawns/removes Dump Trucks, Excavators, Loaders, Dozers, and updates thresholds/zones.
 */
export function syncFleetWithConfig(
  prev: FleetStateSnapshot,
  mine: MineConfig,
  configuredEquipment: ConfiguredEquipment[],
  configuredZones: ConfiguredZone[],
  haulRoads?: HaulRoadConfig[],
  terrainSurface?: TerrainSurface | null
): FleetStateSnapshot {
  const now = new Date().toISOString();
  const mineSwitched = prev.mineId !== mine.id;

  const groundPos = (pos: Vec3): Vec3 => {
    if (!terrainSurface) return { ...pos };
    return { x: pos.x, y: sampleTerrainAtXZ(terrainSurface, pos.x, pos.z, 1.0).worldY, z: pos.z };
  };

  // Resolve this mine's own Crusher and OB Dump positions (zero cross-mine coordinate bleed)
  const crusherZone = configuredZones.find((z) => z.zoneType === 'Crusher');
  const dumpZone = configuredZones.find((z) => z.zoneType === 'Dumping');
  const activeCrusherPos = groundPos(crusherZone?.position ?? CRUSHER_POS);
  const activeCrusherQueue: Vec3 = groundPos({
    x: activeCrusherPos.x - 5.2,
    y: activeCrusherPos.y - 0.5,
    z: activeCrusherPos.z + 4.5,
  });
  const activeObDumpPos = groundPos(dumpZone?.position ?? OB_DUMP_POS);

  // 1. Reconcile Loading Zones
  const dbLoadZones = configuredZones.filter((z) => z.zoneType === 'Loading');
  const defaultZoneCoords: Vec3[] = [
    { x: 8.5, y: 0.0, z: 12.0 },
    { x: -7.5, y: -2.5, z: 3.0 },
    { x: -23.0, y: 3.1, z: 7.5 },
    { x: 18.0, y: 5.8, z: 16.5 },
    { x: 6.0, y: 0.2, z: 12.5 },
  ];

  const loadingZones: LoadingZone[] =
    dbLoadZones.length > 0
      ? dbLoadZones.map((cz, idx) => {
          const existing = mineSwitched ? undefined : prev.loadingZones.find((z) => z.id === cz.code);
          const rawPos =
            cz.position && (cz.position.x !== 0 || cz.position.z !== 0)
              ? cz.position
              : defaultZoneCoords[idx % defaultZoneCoords.length];
          const pos = groundPos(rawPos);
          const matClass = classifyMaterialStream(cz.materialType);
          return {
            id: cz.code,
            name: cz.name,
            benchLevel: cz.benchLevel,
            materialType: matClass,
            materialName: cz.materialType,
            assignedExcavatorId: cz.assignedExcavatorCode || `EX-0${(idx % 3) + 1}`,
            position: pos,
            queueEntryPoint: groundPos({ x: pos.x + 4.4, y: pos.y, z: pos.z + 1.8 }),
            lat: cz.lat,
            lng: cz.lng,
            radiusM: cz.radiusM,
            active: cz.active,
            zoneStatus: cz.zoneStatus,
            availabilityPct: existing?.availabilityPct ?? 92.5,
            ratedLoadingRateTph: existing?.ratedLoadingRateTph ?? 540,
            totalLoadedTonnes: existing?.totalLoadedTonnes ?? 920,
            completedLoads: existing?.completedLoads ?? 19,
            avgLoadingSec: existing?.avgLoadingSec ?? 168,
            lastModified: now,
          };
        })
      : prev.loadingZones;

  // 2. Reconcile Dump Trucks (strictly per active mine)
  const dbTrucks = configuredEquipment.filter((e) => e.category === 'Dump Truck');
  const dbCrusher = configuredEquipment.find((e) => e.category === 'Crusher');
  const crusherCode = dbCrusher?.code ?? crusherZone?.code ?? 'CR-01';
  const obDumpCode = dumpZone?.code ?? 'OB-DUMP-01';

  const trucks: DumpTruck[] = dbTrucks.map((cfg, idx) => {
    const existing = mineSwitched ? undefined : prev.trucks.find((t) => t.id === cfg.code);
    const zone =
      loadingZones.find((z) => z.id === cfg.assignedLoadingZoneCode) ??
      loadingZones[idx % loadingZones.length] ??
      loadingZones[0];
    const matClass = classifyMaterialStream(cfg.materialType || zone.materialName);
    const isMineral = matClass === 'Mineral';

    if (existing) {
      return {
        ...existing,
        model: cfg.model,
        rfidTagUid: cfg.rfidTagUid || existing.rfidTagUid,
        materialType: matClass,
        materialName: cfg.materialType || zone.materialName,
        capacityTonnes: cfg.capacityTonnes,
        minPayloadTonnes: cfg.minPayloadTonnes,
        maxPayloadTonnes: cfg.maxPayloadTonnes,
        assignedLoadingPointId: zone.id,
        destinationId: isMineral ? crusherCode : obDumpCode,
        destinationName: isMineral ? `Primary Crusher ${crusherCode}` : `OB Waste Dump ${obDumpCode}`,
        worldPos: groundPos(existing.worldPos),
        phase: !cfg.active ? 'offline' : existing.phase === 'offline' ? 'to_loading' : existing.phase,
        status: !cfg.active ? 'Offline' : existing.status === 'Offline' ? 'Travelling' : existing.status,
      };
    }

    // Spawn dump truck along the mine's shared haul roads at staggered progress
    const progress = (0.14 + (idx * 0.17) % 0.78);
    const goingLoaded = idx % 2 === 0;
    const pts = buildHaulWaypoints(zone, goingLoaded, {
      haulRoads,
      crusherPos: activeCrusherPos,
      crusherQueueStart: activeCrusherQueue,
      obDumpPos: activeObDumpPos,
      terrainSurface,
    });
    const sample = samplePolyline(pts, progress, terrainSurface);
    return {
      id: cfg.code,
      model: cfg.model,
      rfidTagUid: cfg.rfidTagUid || `E2:80:11:60:99:${String(idx + 1).padStart(2, '0')}`,
      type: 'Dump Truck',
      status: cfg.active ? 'Travelling' : 'Offline',
      phase: !cfg.active ? 'offline' : goingLoaded ? 'to_destination' : 'to_loading',
      assignedLoadingPointId: zone.id,
      destinationId: isMineral ? 'CR-01' : 'OB-DUMP-01',
      destinationName: isMineral ? 'Primary Crusher CR-01' : 'OB Waste Dump OB-01',
      materialType: matClass,
      materialName: cfg.materialType || zone.materialName,
      capacityTonnes: cfg.capacityTonnes || 45,
      minPayloadTonnes: cfg.minPayloadTonnes || 35,
      maxPayloadTonnes: cfg.maxPayloadTonnes || 47,
      payloadTonnes: goingLoaded ? Number((cfg.capacityTonnes * 0.88).toFixed(1)) : 0,
      currentActivity: goingLoaded
        ? `Hauling ${cfg.materialType} to ${isMineral ? 'CR-01' : 'OB Dump'}`
        : `Returning empty to ${zone.id}`,
      idleDurationSec: 0,
      cumulativeIdleSec: 180,
      activeDurationSec: 8400,
      lastCycleTimeSec: 720,
      completedCycles: 4,
      totalTonnesMoved: Math.round((cfg.capacityTonnes || 45) * 3.6),
      speedKmh: cfg.active ? (goingLoaded ? 24 : 33) : 0,
      routeProgress: progress,
      phaseProgress: 0,
      queueIndex: -1,
      worldPos: sample.pos,
      headingRad: sample.headingRad,
      bedTiltRad: 0,
      lastUpdated: now,
      cycleAccum: { loadSec: 155, travelLoadedSec: 230, queueSec: 35, unloadSec: 85, travelEmptySec: 185 },
    };
  });

  // 3. Reconcile Excavators
  const dbExcavators = configuredEquipment.filter((e) => e.category === 'Excavator');
  const excavators: Excavator[] = dbExcavators.map((cfg, idx) => {
    const existing = prev.excavators.find((e) => e.id === cfg.code);
    const zone =
      loadingZones.find((z) => z.id === cfg.assignedLoadingZoneCode) ??
      loadingZones[idx % loadingZones.length] ??
      loadingZones[0];
    const matClass = classifyMaterialStream(cfg.materialType || zone.materialName);
    const offsetZ = idx >= loadingZones.length ? 3.8 : 1.3;
    const pos = {
      x: zone.position.x - 2.9 - (idx >= loadingZones.length ? 2.4 : 0),
      y: zone.position.y,
      z: zone.position.z + offsetZ,
    };

    if (existing) {
      return {
        ...existing,
        model: cfg.model,
        assignedLoadingPointId: zone.id,
        materialType: matClass,
        materialName: cfg.materialType || zone.materialName,
        bucketCapacityTonnes: cfg.capacityTonnes || existing.bucketCapacityTonnes,
        worldPos: pos,
        status: !cfg.active ? 'Offline' : existing.status === 'Offline' ? 'Active' : existing.status,
      };
    }

    return {
      id: cfg.code,
      model: cfg.model,
      type: 'Excavator',
      assignedLoadingPointId: zone.id,
      materialType: matClass,
      materialName: cfg.materialType || zone.materialName,
      status: cfg.active ? 'Active' : 'Offline',
      currentActivity: `Assigned to ${zone.id} (${zone.name})`,
      bucketCapacityTonnes: cfg.capacityTonnes || 5.5,
      idleDurationSec: 0,
      cumulativeIdleSec: 320,
      activeDurationSec: 16200,
      totalTonnesLoaded: 820,
      availabilityPct: 92.4,
      worldPos: pos,
      swingAngleRad: 0.25,
      boomAngleRad: 0.3,
      stickAngleRad: -0.55,
      bucketAngleRad: -0.25,
      loadingTruckId: null,
      lastUpdated: now,
    };
  });

  // 4. Reconcile Wheel Loaders
  const dbLoaders = configuredEquipment.filter((e) => e.category === 'Loader');
  const loaders: LoaderUnit[] = dbLoaders.map((cfg, idx) => {
    const existing = prev.loaders.find((l) => l.id === cfg.code);
    const base = LOADER_ANCHORS[idx % LOADER_ANCHORS.length];
    const anchor: Vec3 = {
      x: base.x + (idx >= LOADER_ANCHORS.length ? (idx - 3) * 3.8 : 0),
      y: base.y,
      z: base.z + (idx >= LOADER_ANCHORS.length ? 2.5 : 0),
    };
    const matClass = classifyMaterialStream(cfg.materialType);
    if (existing) {
      return {
        ...existing,
        model: cfg.model,
        materialType: matClass,
        materialName: cfg.materialType,
        assignedZoneId: cfg.assignedLoadingZoneCode || existing.assignedZoneId,
        status: !cfg.active ? 'Offline' : existing.status === 'Offline' ? 'Active' : existing.status,
      };
    }
    return {
      id: cfg.code,
      model: cfg.model,
      type: 'Loader',
      assignedZoneId: cfg.assignedLoadingZoneCode || 'LZ-04',
      materialType: matClass,
      materialName: cfg.materialType,
      status: cfg.active ? 'Active' : 'Offline',
      currentActivity: `Reclaiming ${cfg.materialType} stockpile`,
      bucketCapacityTonnes: cfg.capacityTonnes || 6.0,
      idleDurationSec: 0,
      cumulativeIdleSec: 290,
      activeDurationSec: 17400,
      totalTonnesReclaimed: 760,
      worldPos: { ...anchor },
      anchorPos: anchor,
      headingRad: idx * 0.8,
      bucketLift: 0.2,
      shuttlePhase: idx * 1.4,
      lastUpdated: now,
    };
  });

  // 5. Reconcile Track Dozers
  const dbDozers = configuredEquipment.filter((e) => e.category === 'Dozer');
  const dozers: DozerUnit[] = dbDozers.map((cfg, idx) => {
    const existing = prev.dozers.find((d) => d.id === cfg.code);
    const base = DOZER_ANCHORS[idx % DOZER_ANCHORS.length];
    const anchor: Vec3 = {
      x: base.x - (idx >= DOZER_ANCHORS.length ? (idx - 3) * 3.5 : 0),
      y: base.y,
      z: base.z + (idx >= DOZER_ANCHORS.length ? 3.0 : 0),
    };
    const matClass = classifyMaterialStream(cfg.materialType);
    if (existing) {
      return {
        ...existing,
        model: cfg.model,
        materialType: matClass,
        materialName: cfg.materialType,
        assignedZoneId: cfg.assignedLoadingZoneCode || existing.assignedZoneId,
        status: !cfg.active ? 'Offline' : existing.status === 'Offline' ? 'Active' : existing.status,
      };
    }
    return {
      id: cfg.code,
      model: cfg.model,
      type: 'Dozer',
      assignedZoneId: cfg.assignedLoadingZoneCode || 'OB-DUMP-01',
      materialType: matClass,
      materialName: cfg.materialType,
      status: cfg.active ? 'Active' : 'Offline',
      currentActivity: `Grading haul bench & spoil pad`,
      idleDurationSec: 0,
      cumulativeIdleSec: 340,
      activeDurationSec: 18200,
      worldPos: { ...anchor },
      anchorPos: anchor,
      headingRad: -0.6 + idx * 0.9,
      bladeHeight: 0.12,
      gradePhase: idx * 1.6,
      lastUpdated: now,
    };
  });

  // 6. Sync Crusher, Isolated Cycles & Mine Thresholds
  const crusher: CrusherStation = {
    ...prev.crusher,
    id: crusherCode,
    name: crusherZone?.name || prev.crusher.name,
    position: activeCrusherPos,
    queueEntryPoint: activeCrusherQueue,
    ratedCapacityTph: mine.crusherCapTph || prev.crusher.ratedCapacityTph,
  };

  let cycles = prev.cycles;
  if (mineSwitched) {
    const mineralTruckIds = trucks.filter((t) => t.materialType === 'Mineral').map((t) => t.id);
    const obTruckIds = trucks.filter((t) => t.materialType === 'Overburden').map((t) => t.id);
    const minZones = loadingZones
      .filter((z) => z.materialType === 'Mineral')
      .map((z) => ({ id: z.id, materialName: z.materialName }));
    const obZone = loadingZones.find((z) => z.materialType === 'Overburden');
    cycles = generateInitialHistoricalCycles(mineralTruckIds, obTruckIds, {
      mineId: mine.id,
      mineralZones: minZones,
      obZoneId: obZone?.id || 'LZ-03',
      crusherCode,
    });
  }

  return {
    ...prev,
    mineId: mine.id,
    mineName: mine.name,
    trucks,
    excavators: excavators.map((e) => ({ ...e, worldPos: groundPos(e.worldPos) })),
    loaders: loaders.map((l) => ({ ...l, anchorPos: groundPos(l.anchorPos), worldPos: groundPos(l.worldPos) })),
    dozers: dozers.map((d) => ({ ...d, anchorPos: groundPos(d.anchorPos), worldPos: groundPos(d.worldPos) })),
    loadingZones,
    crusher,
    cycles,
    supervisorLog: mineSwitched ? [] : prev.supervisorLog,
    thresholds: {
      ...prev.thresholds,
      idleThresholdSec: mine.idleThresholdSec,
      crusherQueueAlertCount: mine.crusherQueueAlert,
      loadingQueueAlertCount: mine.loadingQueueAlert,
      plannedShiftMineralTonnes: mine.plannedMineralT,
      plannedShiftObTonnes: mine.plannedObT,
      crusherRatedCapacityTph: mine.crusherCapTph,
      rfidDedupSec: mine.rfidDedupSec,
      gpsTimeoutSec: mine.gpsTimeoutSec,
    },
    lastUpdated: now,
  };
}

export function stepFleetSimulation(
  state: FleetStateSnapshot,
  dtSec: number,
  options?: {
    haulRoads?: HaulRoadConfig[];
    terrainSurface?: TerrainSurface | null;
    obDumpPos?: Vec3;
  }
): FleetStateSnapshot {
  if (state.isPaused || state.mode === 'live_sensor' || dtSec <= 0) {
    return state;
  }

  const haulRoads = options?.haulRoads;
  const terrainSurface = options?.terrainSurface ?? null;
  const activeCrusherPos = state.crusher.position ?? CRUSHER_POS;
  const activeCrusherQueue = state.crusher.queueEntryPoint ?? CRUSHER_QUEUE_START;
  const activeObDumpPos = options?.obDumpPos ?? OB_DUMP_POS;
  const routeOpts = {
    haulRoads,
    crusherPos: activeCrusherPos,
    crusherQueueStart: activeCrusherQueue,
    obDumpPos: activeObDumpPos,
    terrainSurface,
  };

  const clampedDt = Math.min(dtSec, 0.25) * state.speedMultiplier;
  const opsDt = clampedDt * 8;
  const nowIso = new Date().toISOString();

  const loadingZones = state.loadingZones.map((z) => ({ ...z }));
  const crusher: CrusherStation = { ...state.crusher };
  const excavators = state.excavators.map((e) => ({ ...e }));
  const loaders = state.loaders.map((l) => ({ ...l, worldPos: { ...l.worldPos } }));
  const dozers = state.dozers.map((d) => ({ ...d, worldPos: { ...d.worldPos } }));
  const trucks = state.trucks.map((t) => ({
    ...t,
    worldPos: { ...t.worldPos },
    cycleAccum: { ...t.cycleAccum },
  }));
  const newCycles: CompletedCycleRecord[] = [];

  const zoneLoaderMap = new Map<string, string>();
  trucks.forEach((t) => {
    if (t.phase === 'loading') {
      zoneLoaderMap.set(t.assignedLoadingPointId, t.id);
    }
  });

  let crusherUnloaderId: string | null =
    trucks.find((t) => t.phase === 'unloading' && t.destinationId === 'CR-01')?.id ?? null;

  const zoneQueues = new Map<string, DumpTruck[]>();
  const crusherQueue: DumpTruck[] = [];

  trucks.forEach((t) => {
    if (t.phase === 'queue_loading') {
      const list = zoneQueues.get(t.assignedLoadingPointId) ?? [];
      list.push(t);
      zoneQueues.set(t.assignedLoadingPointId, list);
    } else if (t.phase === 'queue_crusher') {
      crusherQueue.push(t);
    }
  });

  zoneQueues.forEach((list) => list.sort((a, b) => a.queueIndex - b.queueIndex || a.id.localeCompare(b.id)));
  crusherQueue.sort((a, b) => a.queueIndex - b.queueIndex || a.id.localeCompare(b.id));

  zoneQueues.forEach((list, zoneId) => {
    const zone = loadingZones.find((z) => z.id === zoneId);
    if (zone && zone.active && !zoneLoaderMap.has(zoneId) && list.length > 0) {
      const nextTruck = list.shift()!;
      nextTruck.phase = 'loading';
      nextTruck.status = 'Loading';
      nextTruck.phaseProgress = 0;
      nextTruck.payloadTonnes = 0;
      nextTruck.queueIndex = -1;
      nextTruck.worldPos = { ...zone.position };
      nextTruck.currentActivity = `Loading ${zone.materialName} at ${zone.id}`;
      zoneLoaderMap.set(zoneId, nextTruck.id);
    }
    list.forEach((t, idx) => {
      t.queueIndex = idx;
    });
  });

  if (crusher.status !== 'Maintenance Hold' && !crusherUnloaderId && crusherQueue.length > 0) {
    const nextTruck = crusherQueue.shift()!;
    nextTruck.phase = 'unloading';
    nextTruck.status = 'Unloading';
    nextTruck.phaseProgress = 0;
    nextTruck.queueIndex = -1;
    nextTruck.worldPos = { ...activeCrusherPos };
    nextTruck.pitchRad = 0;
    nextTruck.currentActivity = `Dumping ${nextTruck.materialName} into ${crusher.id} Hopper`;
    crusherUnloaderId = nextTruck.id;
  }
  crusherQueue.forEach((t, idx) => {
    t.queueIndex = idx;
  });

  for (const truck of trucks) {
    const zone = loadingZones.find((z) => z.id === truck.assignedLoadingPointId) ?? loadingZones[0];
    if (!zone) continue;
    const isMineral = zone.materialType === 'Mineral';
    truck.materialType = zone.materialType;
    truck.materialName = zone.materialName;
    truck.destinationId = isMineral ? crusher.id : 'OB-DUMP-01';
    truck.destinationName = isMineral ? `Primary Crusher ${crusher.id}` : 'OB Waste Dump OB-01';
    truck.lastUpdated = nowIso;

    if (truck.phase === 'offline') {
      truck.status = 'Offline';
      truck.speedKmh = 0;
      truck.bedTiltRad = 0;
      continue;
    }

    if (truck.phase === 'idle') {
      truck.status = 'Idle';
      truck.speedKmh = 0;
      truck.bedTiltRad = 0;
      truck.idleDurationSec += opsDt;
      truck.cumulativeIdleSec += opsDt;
      continue;
    }

    truck.activeDurationSec += opsDt;

    if (truck.phase === 'to_loading') {
      const pts = buildHaulWaypoints(zone, false, routeOpts);
      const travelRate = 0.055;
      truck.routeProgress += clampedDt * travelRate;
      truck.cycleAccum.travelEmptySec += opsDt;
      truck.speedKmh = 33;
      truck.bedTiltRad = 0;
      truck.status = 'Travelling';
      truck.currentActivity = `Returning empty to ${zone.id}`;

      if (truck.routeProgress >= 1) {
        truck.routeProgress = 1;
        if (zone.active && !zoneLoaderMap.has(zone.id)) {
          truck.phase = 'loading';
          truck.status = 'Loading';
          truck.phaseProgress = 0;
          truck.payloadTonnes = 0;
          truck.queueIndex = -1;
          truck.worldPos = { ...zone.position };
          truck.pitchRad = 0;
          truck.currentActivity = `Loading ${zone.materialName} at ${zone.id}`;
          zoneLoaderMap.set(zone.id, truck.id);
        } else {
          const existingQ = zoneQueues.get(zone.id) ?? [];
          truck.phase = 'queue_loading';
          truck.status = 'Waiting';
          truck.queueIndex = existingQ.length;
          existingQ.push(truck);
          zoneQueues.set(zone.id, existingQ);
          truck.currentActivity = `Queued at ${zone.id} (#${truck.queueIndex + 1})`;
        }
      } else {
        const sample = samplePolyline(pts, truck.routeProgress, terrainSurface);
        truck.worldPos = sample.pos;
        truck.headingRad = sample.headingRad;
        truck.pitchRad = sample.pitchRad;
      }
    } else if (truck.phase === 'queue_loading') {
      const slot = getQueueSlotPosition(zone.position, zone.queueEntryPoint, Math.max(0, truck.queueIndex), terrainSurface);
      truck.worldPos = slot.pos;
      truck.headingRad = slot.headingRad;
      truck.pitchRad = 0;
      truck.speedKmh = 0;
      truck.status = 'Waiting';
      truck.cycleAccum.queueSec += opsDt;
      truck.currentActivity = zone.active
        ? `Queued at ${zone.id} (#${truck.queueIndex + 1})`
        : `Holding — ${zone.id} (${zone.zoneStatus})`;
    } else if (truck.phase === 'loading') {
      const loadDurationVisualSec = 10.5;
      truck.phaseProgress += clampedDt / loadDurationVisualSec;
      truck.cycleAccum.loadSec += opsDt;
      truck.speedKmh = 0;
      truck.bedTiltRad = 0;
      truck.pitchRad = 0;
      truck.status = 'Loading';
      truck.worldPos = { ...zone.position };
      // Slight deterministic variance per truck for realistic payload monitoring
      const factor = truck.id.endsWith('7') ? 0.76 : isMineral ? 0.92 : 0.85;
      const targetPayload = Number((truck.capacityTonnes * factor).toFixed(1));
      truck.payloadTonnes = Number((Math.min(1, truck.phaseProgress) * targetPayload).toFixed(1));
      truck.currentActivity = `Loading ${zone.materialName} (${Math.round(Math.min(1, truck.phaseProgress) * 100)}%)`;

      if (truck.phaseProgress >= 1) {
        truck.payloadTonnes = targetPayload;
        zone.totalLoadedTonnes = Math.round(zone.totalLoadedTonnes + targetPayload);
        zone.completedLoads += 1;
        zone.avgLoadingSec = Math.round(zone.avgLoadingSec * 0.85 + truck.cycleAccum.loadSec * 0.15);

        const ex = excavators.find((e) => e.id === zone.assignedExcavatorId);
        if (ex) {
          ex.totalTonnesLoaded = Math.round(ex.totalTonnesLoaded + targetPayload);
        }

        truck.phase = 'to_destination';
        truck.status = 'Travelling';
        truck.routeProgress = 0;
        truck.phaseProgress = 0;
        truck.currentActivity = isMineral
          ? `Hauling ${zone.materialName} to ${crusher.id}`
          : 'Hauling Overburden to OB Dump';
      }
    } else if (truck.phase === 'to_destination') {
      const pts = buildHaulWaypoints(zone, true, routeOpts);
      const travelRate = isMineral ? 0.044 : 0.05;
      truck.routeProgress += clampedDt * travelRate;
      truck.cycleAccum.travelLoadedSec += opsDt;
      truck.speedKmh = isMineral ? 23 : 26;
      truck.bedTiltRad = 0;
      truck.status = 'Travelling';
      truck.currentActivity = isMineral
        ? `Hauling ${zone.materialName} to ${crusher.id}`
        : 'Hauling Overburden to OB Dump';

      if (truck.routeProgress >= 1) {
        truck.routeProgress = 1;
        if (isMineral) {
          if (crusher.status !== 'Maintenance Hold' && !crusherUnloaderId) {
            truck.phase = 'unloading';
            truck.status = 'Unloading';
            truck.phaseProgress = 0;
            truck.queueIndex = -1;
            truck.worldPos = { ...activeCrusherPos };
            truck.pitchRad = 0;
            truck.currentActivity = `Dumping ${zone.materialName} into ${crusher.id} Hopper`;
            crusherUnloaderId = truck.id;
          } else {
            truck.phase = 'queue_crusher';
            truck.status = 'Waiting';
            truck.queueIndex = crusherQueue.length;
            crusherQueue.push(truck);
            truck.currentActivity = `Queued at ${crusher.id} (#${truck.queueIndex + 1})`;
          }
        } else {
          truck.phase = 'unloading';
          truck.status = 'Unloading';
          truck.phaseProgress = 0;
          truck.worldPos = { ...activeObDumpPos };
          truck.pitchRad = 0;
          truck.currentActivity = 'Tipping Overburden at OB Dump';
        }
      } else {
        const sample = samplePolyline(pts, truck.routeProgress, terrainSurface);
        truck.worldPos = sample.pos;
        truck.headingRad = sample.headingRad;
        truck.pitchRad = sample.pitchRad;
      }
    } else if (truck.phase === 'queue_crusher') {
      const slot = getQueueSlotPosition(activeCrusherPos, activeCrusherQueue, Math.max(0, truck.queueIndex), terrainSurface);
      truck.worldPos = slot.pos;
      truck.headingRad = slot.headingRad;
      truck.pitchRad = 0;
      truck.speedKmh = 0;
      truck.status = 'Waiting';
      truck.cycleAccum.queueSec += opsDt;
      truck.currentActivity =
        crusher.status === 'Maintenance Hold'
          ? `Holding — ${crusher.id} Maintenance`
          : `Queued at ${crusher.id} (#${truck.queueIndex + 1})`;
    } else if (truck.phase === 'unloading') {
      const capacityFactor = crusher.status === 'Reduced Capacity' && isMineral ? 1.85 : 1.0;
      const unloadDurationVisualSec = (isMineral ? 7.5 : 5.5) * capacityFactor;
      truck.phaseProgress += clampedDt / unloadDurationVisualSec;
      truck.cycleAccum.unloadSec += opsDt;
      truck.speedKmh = 0;
      truck.status = 'Unloading';
      truck.worldPos = isMineral ? { ...activeCrusherPos } : { ...activeObDumpPos };
      truck.headingRad = isMineral ? Math.PI * 0.75 : -Math.PI * 0.25;
      truck.pitchRad = 0;

      const tiltCurve = Math.sin(Math.min(1, truck.phaseProgress) * Math.PI);
      truck.bedTiltRad = tiltCurve * 0.78;
      truck.currentActivity = isMineral
        ? `Unloading at CR-01 (${Math.round(Math.min(1, truck.phaseProgress) * 100)}%)`
        : `Tipping at OB Dump (${Math.round(Math.min(1, truck.phaseProgress) * 100)}%)`;

      if (isMineral) {
        crusher.hopperFillPct = Math.min(96, crusher.hopperFillPct + clampedDt * 6.5);
      }

      if (truck.phaseProgress >= 1) {
        const deliveredTonnes = truck.payloadTonnes > 0 ? truck.payloadTonnes : 39.5;
        if (isMineral) {
          crusher.materialReceivedTonnes = Math.round(crusher.materialReceivedTonnes + deliveredTonnes);
          crusher.completedUnloads += 1;
          crusher.avgUnloadingSec = Math.round(crusher.avgUnloadingSec * 0.85 + truck.cycleAccum.unloadSec * 0.15);
        }

        const totalCycleSec = Math.max(
          240,
          Math.round(
            truck.cycleAccum.loadSec +
              truck.cycleAccum.travelLoadedSec +
              truck.cycleAccum.queueSec +
              truck.cycleAccum.unloadSec +
              truck.cycleAccum.travelEmptySec
          )
        );

        newCycles.push({
          id: `CYC-LIVE-${Date.now()}-${truck.id}`,
          timestamp: nowIso,
          truckId: truck.id,
          loadingPointId: zone.id,
          destinationId: truck.destinationId,
          materialType: zone.materialType,
          materialName: zone.materialName,
          payloadTonnes: Number(deliveredTonnes.toFixed(1)),
          loadingSec: Math.round(truck.cycleAccum.loadSec),
          travelLoadedSec: Math.round(truck.cycleAccum.travelLoadedSec),
          queueSec: Math.round(truck.cycleAccum.queueSec),
          unloadingSec: Math.round(truck.cycleAccum.unloadSec),
          travelEmptySec: Math.round(truck.cycleAccum.travelEmptySec),
          totalCycleSec,
          hourSlot: new Date().getHours(),
          dayOffset: 0,
        });

        truck.completedCycles += 1;
        truck.totalTonnesMoved = Math.round(truck.totalTonnesMoved + deliveredTonnes);
        truck.lastCycleTimeSec = totalCycleSec;
        truck.payloadTonnes = 0;
        truck.bedTiltRad = 0;
        truck.phaseProgress = 0;
        truck.routeProgress = 0;
        truck.phase = 'to_loading';
        truck.status = 'Travelling';
        truck.cycleAccum = {
          loadSec: 0,
          travelLoadedSec: 0,
          queueSec: 0,
          unloadSec: 0,
          travelEmptySec: 0,
        };
      }
    }
  }

  if (crusher.status !== 'Maintenance Hold') {
    const drainRate = crusher.status === 'Reduced Capacity' ? 1.8 : 3.6;
    crusher.hopperFillPct = Math.max(18, crusher.hopperFillPct - clampedDt * drainRate);
    const activeUnloadBoost = crusherUnloaderId ? 140 : 0;
    const baseThroughput = crusher.status === 'Reduced Capacity' ? 420 : 690;
    crusher.currentThroughputTph = Math.round(
      Math.min(crusher.ratedCapacityTph, baseThroughput + activeUnloadBoost + (crusher.hopperFillPct - 30) * 2.1)
    );
  } else {
    crusher.currentThroughputTph = 0;
  }

  for (const ex of excavators) {
    const zone = loadingZones.find((z) => z.id === ex.assignedLoadingPointId);
    ex.lastUpdated = nowIso;
    if (ex.status === 'Offline') continue;
    if (!zone || !zone.active) {
      ex.status = 'Idle';
      ex.loadingTruckId = null;
      ex.idleDurationSec += opsDt;
      ex.cumulativeIdleSec += opsDt;
      ex.currentActivity = zone ? `Standby — ${zone.id} (${zone.zoneStatus})` : 'Unassigned';
      continue;
    }

    ex.materialType = zone.materialType;
    ex.materialName = zone.materialName;
    const loadingTruckId = zoneLoaderMap.get(zone.id) ?? null;
    ex.loadingTruckId = loadingTruckId;

    if (loadingTruckId) {
      const loadingTruck = trucks.find((t) => t.id === loadingTruckId);
      const tAnim = (state.simulationElapsedSec + clampedDt) * 1.4;
      ex.status = 'Loading';
      ex.idleDurationSec = 0;
      ex.activeDurationSec += opsDt;
      ex.swingAngleRad = Math.sin(tAnim) * 0.85 + 0.35;
      ex.boomAngleRad = 0.32 + Math.sin(tAnim * 2) * 0.24;
      ex.stickAngleRad = -0.65 + Math.cos(tAnim * 2) * 0.28;
      ex.bucketAngleRad = -0.35 + Math.sin(tAnim * 2 + 0.8) * 0.38;
      ex.currentActivity = `Loading ${loadingTruck?.id ?? ''} at ${zone.id}`;
    } else {
      ex.status = 'Waiting';
      ex.idleDurationSec += opsDt;
      ex.cumulativeIdleSec += opsDt;
      ex.swingAngleRad = ex.swingAngleRad * 0.94 + 0.1 * 0.06;
      ex.boomAngleRad = ex.boomAngleRad * 0.94 + 0.26 * 0.06;
      ex.stickAngleRad = ex.stickAngleRad * 0.94 + -0.52 * 0.06;
      ex.currentActivity = `Awaiting haul truck at ${zone.id}`;
    }
  }

  // Animate Wheel Loaders shuttling smoothly at stockpile / reclaim bays
  for (const ld of loaders) {
    ld.lastUpdated = nowIso;
    if (ld.status === 'Offline') continue;
    ld.activeDurationSec += opsDt;
    ld.shuttlePhase += clampedDt * 0.65;
    const travel = Math.sin(ld.shuttlePhase) * 2.4;
    ld.worldPos.x = ld.anchorPos.x + Math.sin(ld.headingRad) * travel;
    ld.worldPos.z = ld.anchorPos.z + Math.cos(ld.headingRad) * travel;
    if (terrainSurface) {
      ld.worldPos.y = sampleTerrainAtXZ(terrainSurface, ld.worldPos.x, ld.worldPos.z, 1.0).worldY;
    }
    ld.bucketLift = 0.15 + Math.max(0, Math.cos(ld.shuttlePhase)) * 0.7;
    ld.totalTonnesReclaimed = Math.round(ld.totalTonnesReclaimed + clampedDt * 0.35);
    ld.status = ld.bucketLift > 0.55 ? 'Loading' : 'Active';
  }

  // Animate Track Dozers grading spoil pads and bench surfaces
  for (const dz of dozers) {
    dz.lastUpdated = nowIso;
    if (dz.status === 'Offline') continue;
    dz.activeDurationSec += opsDt;
    dz.gradePhase += clampedDt * 0.42;
    const push = Math.sin(dz.gradePhase) * 3.1;
    dz.worldPos.x = dz.anchorPos.x + Math.sin(dz.headingRad) * push;
    dz.worldPos.z = dz.anchorPos.z + Math.cos(dz.headingRad) * push;
    if (terrainSurface) {
      dz.worldPos.y = sampleTerrainAtXZ(terrainSurface, dz.worldPos.x, dz.worldPos.z, 1.0).worldY;
    }
    dz.bladeHeight = Math.cos(dz.gradePhase) > 0 ? 0.04 : 0.28;
    dz.status = 'Active';
  }

  return {
    ...state,
    simulationElapsedSec: state.simulationElapsedSec + clampedDt,
    trucks,
    excavators,
    loaders,
    dozers,
    loadingZones,
    crusher,
    cycles: newCycles.length > 0 ? [...newCycles, ...state.cycles].slice(0, 1800) : state.cycles,
    lastUpdated: nowIso,
  };
}

export function reassignTruckToZone(
  state: FleetStateSnapshot,
  truckId: string,
  targetZoneId: string,
  actionLabel?: string
): FleetStateSnapshot {
  const zone = state.loadingZones.find((z) => z.id === targetZoneId);
  if (!zone) return state;

  const nowIso = new Date().toISOString();
  const trucks = state.trucks.map((t) => {
    if (t.id !== truckId) return t;
    const isMineral = zone.materialType === 'Mineral';
    const nextPhase = t.payloadTonnes > 5 ? 'to_destination' : 'to_loading';
    return {
      ...t,
      assignedLoadingPointId: zone.id,
      materialType: zone.materialType,
      materialName: zone.materialName,
      destinationId: isMineral ? 'CR-01' : 'OB-DUMP-01',
      destinationName: isMineral ? 'Primary Crusher CR-01' : 'OB Waste Dump OB-01',
      phase: nextPhase as DumpTruck['phase'],
      status: 'Travelling' as DumpTruck['status'],
      idleDurationSec: 0,
      queueIndex: -1,
      routeProgress: nextPhase === 'to_loading' ? 0.12 : t.routeProgress,
      currentActivity:
        nextPhase === 'to_loading'
          ? `Dispatched by supervisor to ${zone.id}`
          : `Completing haul before relocating to ${zone.id}`,
      lastUpdated: nowIso,
    };
  });

  const logEntry: SupervisorActionLog = {
    id: `ACT-${Date.now()}`,
    timestamp: nowIso,
    recommendationId: 'MANUAL-DISPATCH',
    category: 'Supervisor Dispatch',
    actionTaken: actionLabel ?? `Reassigned ${truckId} to ${zone.id} (${zone.name})`,
    targetEntity: truckId,
    status: 'Executed by Supervisor',
  };

  return {
    ...state,
    trucks,
    supervisorLog: [logEntry, ...state.supervisorLog].slice(0, 80),
    lastUpdated: nowIso,
  };
}
