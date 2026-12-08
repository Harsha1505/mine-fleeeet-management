export type NavSection =
  | 'overview'
  | 'live-operation'
  | 'fleet-config'
  | 'equipment'
  | 'rfid-trips'
  | 'payload'
  | 'gps-tracking'
  | 'geological-maps'
  | 'analytics'
  | 'decision-support'
  | 'iot-connectivity'
  | 'user-management'
  | 'feedback'
  | 'reports-settings';

export type UserRole =
  | 'Super Admin'
  | 'Mine Manager'
  | 'Assistant Manager'
  | 'Mining Engineer'
  | 'Supervisor'
  | 'Operator'
  | 'Viewer';

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  designation: string;
  department: string;
  role: UserRole;
  isPrimarySuperAdmin: boolean;
  assignedMines: string[];
  active: boolean;
  lastLoginAt: string | null;
  lastLogoutAt: string | null;
  createdAt: string;
}

export interface SessionMonitorRecord {
  id: string;
  userId: string;
  userEmail: string;
  fullName: string;
  role: UserRole;
  isPrimarySuperAdmin: boolean;
  rememberMe: boolean;
  status: string;
  effectiveStatus: 'Active' | 'Revoked' | 'Expired' | string;
  userAgent: string;
  ipAddress: string;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface FailedLoginRecord {
  id: string;
  attemptedEmail: string;
  reason: string;
  ipAddress: string;
  userAgent: string;
  attemptedAt: string;
}

export interface MineAccessRecord {
  id: string;
  userId: string;
  userEmail: string;
  mineId: string;
  mineName: string;
  section: string;
  accessedAt: string;
}

export interface IrDetectionRecord {
  id: string;
  mineId: string;
  deviceCode: string;
  equipmentCode: string | null;
  locationId: string;
  pointRole: 'loading' | 'crusher' | 'checkpoint' | string;
  detected: boolean;
  distanceCm: number | null;
  source: string;
  recordedAt: string;
}

export interface FirmwareTemplateResponse {
  type: 'combined' | 'gps' | 'rfid' | 'ir' | 'hx711';
  filename: string;
  title: string;
  description: string;
  libraries: string[];
  code: string;
}

export type TerrainMode = 'provisional' | 'dem_raster' | 'contour_interpolated';

export type DataProvenanceStatus =
  | 'Verified Survey Data'
  | 'Uploaded – Not Verified'
  | 'User Georeferenced – Pending Verification'
  | 'Provisional Model'
  | 'Demonstration Data'
  | 'Hardware Data';

export type TerrainViewMode =
  | '3d-terrain'
  | 'topographic'
  | 'bench'
  | 'haul-road'
  | 'equipment'
  | 'geological'
  | 'ob-mineral';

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

export interface HaulRoadWaypoint {
  x: number;
  z: number;
  lat: number;
  lng: number;
}

export interface HaulRoadConfig {
  id: string;
  mineId: string;
  code: string;
  name: string;
  materialStream: 'Mineral' | 'Overburden';
  waypoints: HaulRoadWaypoint[];
  corridorWidthM: number;
  sourceStatus: string;
  active: boolean;
}

export interface MineSpatialData {
  mineId: string;
  crs: string;
  terrainMode: TerrainMode;
  terrainStatus: string;
  terrainSourceLabel: string;
  terrainUploadedAt: string | null;
  demManifest: DemManifest | null;
  haulRoads: HaulRoadConfig[];
  supportedCrs: string[];
  layerCategories: string[];
}

export interface SpatialSelectionPoint {
  x: number;
  z: number;
  worldY: number;
  elevationM: number;
  lat: number;
  lng: number;
  label?: string;
  benchTag?: string;
  source: '2d' | '3d';
}

export interface GcpPointInput {
  id: string;
  label?: string;
  imageX: number;
  imageY: number;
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

export interface MineConfig {
  id: string;
  name: string;
  location: string;
  lat: number;
  lng: number;
  crs?: string;
  boundary: Array<{ lat: number; lng: number }>;
  materials: string[];
  plannedMineralT: number;
  plannedObT: number;
  crusherCapTph: number;
  rfidDedupSec: number;
  idleThresholdSec: number;
  crusherQueueAlert: number;
  loadingQueueAlert: number;
  gpsTimeoutSec: number;
  terrainMode?: TerrainMode;
  terrainStatus?: string;
  terrainSourceLabel?: string;
  terrainUploadedAt?: string | null;
  demManifest?: DemManifest | null;
  isDefault?: boolean;
  updatedAt?: string;
}

export type EquipmentCategory = 'Dump Truck' | 'Excavator' | 'Loader' | 'Dozer' | 'Crusher';

export interface ConfiguredEquipment {
  id: string;
  mineId: string;
  code: string;
  category: EquipmentCategory;
  model: string;
  materialType: string;
  capacityTonnes: number;
  minPayloadTonnes: number;
  maxPayloadTonnes: number;
  assignedLoadingZoneCode: string | null;
  assignedDumpZoneCode: string | null;
  rfidTagUid: string | null;
  active: boolean;
  operationalStatus: string;
  updatedAt: string;
}

export interface ConfiguredZone {
  id: string;
  mineId: string;
  code: string;
  name: string;
  zoneType: 'Loading' | 'Dumping' | 'Crusher' | 'Restricted' | 'Haul Road';
  benchLevel: string;
  materialType: string;
  assignedExcavatorCode: string | null;
  position: Vec3;
  lat: number | null;
  lng: number | null;
  radiusM: number;
  polygon: Array<{ lat: number; lng: number }>;
  active: boolean;
  zoneStatus: 'Active' | 'Blasting Hold' | 'Relocating' | 'Standby';
  updatedAt: string;
}

export type DataSourceMode = 'demonstration' | 'live_sensor';

export type MaterialType = 'Mineral' | 'Overburden';

export type EquipmentType = EquipmentCategory;

export type EquipmentStatus =
  | 'Active'
  | 'Loading'
  | 'Travelling'
  | 'Waiting'
  | 'Unloading'
  | 'Idle'
  | 'Offline';

export type TruckPhase =
  | 'to_loading'
  | 'queue_loading'
  | 'loading'
  | 'to_destination'
  | 'queue_crusher'
  | 'unloading'
  | 'idle'
  | 'offline';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface LoadingZone {
  id: string;
  name: string;
  benchLevel: string;
  materialType: MaterialType;
  materialName: string;
  assignedExcavatorId: string;
  position: Vec3;
  queueEntryPoint: Vec3;
  lat?: number | null;
  lng?: number | null;
  radiusM?: number;
  active: boolean;
  zoneStatus: 'Active' | 'Blasting Hold' | 'Relocating' | 'Standby';
  availabilityPct: number;
  ratedLoadingRateTph: number;
  totalLoadedTonnes: number;
  completedLoads: number;
  avgLoadingSec: number;
  lastModified: string;
}

export interface CrusherStation {
  id: string;
  name: string;
  position: Vec3;
  queueEntryPoint: Vec3;
  availabilityPct: number;
  ratedCapacityTph: number;
  currentThroughputTph: number;
  materialReceivedTonnes: number;
  completedUnloads: number;
  avgUnloadingSec: number;
  hopperFillPct: number;
  motorCurrentAmps: number | null;
  status: 'Operational' | 'Reduced Capacity' | 'Maintenance Hold';
}

export interface DumpTruck {
  id: string;
  model: string;
  rfidTagUid: string;
  type: 'Dump Truck';
  status: EquipmentStatus;
  phase: TruckPhase;
  assignedLoadingPointId: string;
  destinationId: string;
  destinationName: string;
  materialType: MaterialType;
  materialName: string;
  capacityTonnes: number;
  minPayloadTonnes: number;
  maxPayloadTonnes: number;
  payloadTonnes: number;
  currentActivity: string;
  idleDurationSec: number;
  cumulativeIdleSec: number;
  activeDurationSec: number;
  lastCycleTimeSec: number;
  completedCycles: number;
  totalTonnesMoved: number;
  speedKmh: number;
  routeProgress: number;
  phaseProgress: number;
  queueIndex: number;
  worldPos: Vec3;
  headingRad: number;
  pitchRad?: number;
  bedTiltRad: number;
  lastUpdated: string;
  cycleAccum: {
    loadSec: number;
    travelLoadedSec: number;
    queueSec: number;
    unloadSec: number;
    travelEmptySec: number;
  };
}

export interface Excavator {
  id: string;
  model: string;
  type: 'Excavator';
  assignedLoadingPointId: string;
  materialType: MaterialType;
  materialName: string;
  status: EquipmentStatus;
  currentActivity: string;
  bucketCapacityTonnes: number;
  idleDurationSec: number;
  cumulativeIdleSec: number;
  activeDurationSec: number;
  totalTonnesLoaded: number;
  availabilityPct: number;
  worldPos: Vec3;
  swingAngleRad: number;
  boomAngleRad: number;
  stickAngleRad: number;
  bucketAngleRad: number;
  loadingTruckId: string | null;
  lastUpdated: string;
}

export interface LoaderUnit {
  id: string;
  model: string;
  type: 'Loader';
  assignedZoneId: string;
  materialType: MaterialType;
  materialName: string;
  status: EquipmentStatus;
  currentActivity: string;
  bucketCapacityTonnes: number;
  idleDurationSec: number;
  cumulativeIdleSec: number;
  activeDurationSec: number;
  totalTonnesReclaimed: number;
  worldPos: Vec3;
  anchorPos: Vec3;
  headingRad: number;
  bucketLift: number;
  shuttlePhase: number;
  lastUpdated: string;
}

export interface DozerUnit {
  id: string;
  model: string;
  type: 'Dozer';
  assignedZoneId: string;
  materialType: MaterialType;
  materialName: string;
  status: EquipmentStatus;
  currentActivity: string;
  idleDurationSec: number;
  cumulativeIdleSec: number;
  activeDurationSec: number;
  worldPos: Vec3;
  anchorPos: Vec3;
  headingRad: number;
  bladeHeight: number;
  gradePhase: number;
  lastUpdated: string;
}

export interface CompletedCycleRecord {
  id: string;
  timestamp: string;
  truckId: string;
  loadingPointId: string;
  destinationId: string;
  materialType: MaterialType;
  materialName?: string;
  payloadTonnes: number;
  loadingSec: number;
  travelLoadedSec: number;
  queueSec: number;
  unloadingSec: number;
  travelEmptySec: number;
  totalCycleSec: number;
  hourSlot: number;
  dayOffset: number;
}

export interface DecisionRecommendation {
  id: string;
  scenarioCode: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J';
  category:
    | 'Crusher Congestion'
    | 'Excavator Waiting'
    | 'Loading-Point Congestion'
    | 'Excessive Idle Time'
    | 'Fleet Imbalance'
    | 'Payload Underloading'
    | 'Payload Overload'
    | 'Restricted Geofence Breach'
    | 'GPS Signal Timeout'
    | 'RFID / Payload Mismatch';
  priority: 'High' | 'Medium' | 'Low';
  observation: string;
  reason: string;
  recommendedAction: string;
  targetEntity: string;
  targetType: 'crusher' | 'excavator' | 'loading_zone' | 'truck' | 'fleet' | 'gps' | 'payload';
  timestamp: string;
  isDemonstration: boolean;
  suggestedAction?: {
    label: string;
    type: 'reassign_truck' | 'resume_truck' | 'restore_crusher';
    truckId?: string;
    targetZoneId?: string;
  };
}

export interface SupervisorActionLog {
  id: string;
  timestamp: string;
  recommendationId: string;
  category: string;
  actionTaken: string;
  targetEntity: string;
  status: 'Executed by Supervisor' | 'Acknowledged';
}

export interface SystemThresholds {
  idleThresholdSec: number;
  crusherQueueAlertCount: number;
  loadingQueueAlertCount: number;
  plannedShiftMineralTonnes: number;
  plannedShiftObTonnes: number;
  crusherRatedCapacityTph: number;
  obToMineralWarningRatio: number;
  rfidDedupSec: number;
  gpsTimeoutSec: number;
}

export type IotDeviceState =
  | 'Connected'
  | 'Device Offline'
  | 'Disconnected'
  | 'Data Not Received'
  | 'Calibration Required'
  | 'Fault Detected'
  | 'Revoked';

export interface IotDeviceRecord {
  id: string;
  mineId: string;
  deviceCode: string;
  name: string;
  deviceType: string;
  protocol: string;
  transport: string;
  assignedEquipmentCode: string | null;
  assignedZoneCode: string | null;
  tokenPrefix?: string | null;
  hasToken?: boolean;
  revoked?: boolean;
  calibrationFactor: number;
  tareOffset?: number;
  calibrationRequired: boolean;
  sensorCapabilities?: {
    gps?: boolean;
    rfid?: boolean;
    ir?: boolean;
    loadCell?: boolean;
  };
  lastSensorStatus?: Record<string, string>;
  status: IotDeviceState;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  packetCount: number;
}

export interface SensorPacketRecord {
  id: string;
  mineId: string;
  deviceId: string;
  sensorType: string;
  transport: string;
  source?: string;
  payload: Record<string, unknown>;
  valid: boolean;
  validationMessage: string;
  receivedAt: string;
}

export interface RfidEventRecord {
  id: string;
  mine_id: string;
  equipment_code: string;
  rfid_uid: string;
  reader_id: string;
  zone_code: string;
  event_type: string;
  material_type: string;
  is_duplicate: number;
  is_corrected: number;
  correction_note: string | null;
  corrected_by: string | null;
  source: string;
  recorded_at: string;
}

export interface TripRecord {
  id: string;
  mine_id: string;
  equipment_code: string;
  loading_zone_code: string;
  dumping_zone_code: string;
  material_type: string;
  payload_tonnes: number | null;
  shift_name: string;
  source: string;
  started_at: string;
  completed_at: string;
}

export interface RfidTagRecord {
  uid: string;
  mine_id: string;
  equipment_code: string;
  assigned_at: string;
  notes: string;
}

export interface PayloadRecord {
  id: string;
  mine_id: string;
  equipment_code: string;
  rfid_uid: string | null;
  device_id: string;
  raw_reading?: number | null;
  payload_kg?: number | null;
  payload_tonnes: number;
  rated_capacity_tonnes: number;
  status_flag: 'Normal' | 'Underloaded' | 'Overloaded';
  trip_id: string | null;
  source: string;
  recorded_at: string;
}

export interface GpsRecord {
  id: string;
  mine_id: string;
  equipment_code: string;
  device_id: string;
  lat: number;
  lng: number;
  speed_kmh: number;
  heading_deg: number | null;
  satellites?: number | null;
  movement_status: string;
  geofence_zone: string | null;
  geofence_alert: string | null;
  source: string;
  recorded_at: string;
}

export interface GeologicalLayer {
  id: string;
  mineId: string;
  name: string;
  layerCategory: string;
  fileName: string;
  fileUrl: string;
  vectorUrl?: string | null;
  hasVectorData?: boolean;
  fileSizeBytes?: number;
  format: string;
  visible: boolean;
  opacity: number;
  zOrder?: number;
  processingStatus?: 'Ready' | 'Warning' | 'Failed' | string;
  crsCode?: string;
  crsUnits?: string;
  crsWarning?: string | null;
  sourceLabel?: string;
  verificationStatus?: string;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  bounds: { north?: number; south?: number; east?: number; west?: number };
  gcps?: GcpResidualResult[];
  affineMatrix?: AffineCalibrationResult['affineMatrix'] | null;
  rmsErrorM?: number | null;
  alignmentNotes?: string;
  featureCount?: number;
  geojsonData?: any | null;
  uploadedBy: string;
  createdAt: string;
}

export interface FeedbackRecord {
  id: string;
  mine_id: string;
  mine_name: string;
  user_id: string;
  user_email: string;
  designation: string;
  category: string;
  description: string;
  status: 'Pending' | 'Under Review' | 'Resolved';
  admin_response: string;
  created_at: string;
  updated_at: string;
}

export interface ActivityLogRecord {
  id: string;
  mine_id: string | null;
  user_id: string | null;
  user_email: string;
  designation: string;
  action: string;
  details: string;
  created_at: string;
}

export interface KpiSnapshot {
  totalEquipment: number;
  activeEquipment: number;
  totalMaterialMovedTonnes: number;
  mineralMovedTonnes: number;
  obMovedTonnes: number;
  avgIdleTimeMin: number;
  waitingTrucks: number;
  equipmentUtilizationPct: number;
  avgTruckCycleTimeMin: number;
  crusherUtilizationPct: number;
  crusherQueueCount: number;
  crusherApproachingCount: number;
  crusherCongestionStatus: 'Normal' | 'Moderate Queue' | 'Congested';
  strippingRatio: number;
}

export interface FleetStateSnapshot {
  mineId: string;
  mineName: string;
  mode: DataSourceMode;
  simulationElapsedSec: number;
  isPaused: boolean;
  speedMultiplier: number;
  trucks: DumpTruck[];
  excavators: Excavator[];
  loaders: LoaderUnit[];
  dozers: DozerUnit[];
  loadingZones: LoadingZone[];
  crusher: CrusherStation;
  cycles: CompletedCycleRecord[];
  thresholds: SystemThresholds;
  supervisorLog: SupervisorActionLog[];
  lastUpdated: string;
}
