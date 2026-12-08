import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ============================================================================
// MINES & SPATIAL CONFIGURATION
// ============================================================================
export const mines = pgTable('mines', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  location: text('location').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  crs: text('crs').notNull().default('EPSG:4326'),
  boundaryJson: text('boundary_json').notNull().default('[]'),
  materialsJson: text('materials_json').notNull().default('["Limestone","Overburden"]'),
  plannedMineralT: doublePrecision('planned_mineral_t').notNull().default(5400),
  plannedObT: doublePrecision('planned_ob_t').notNull().default(2200),
  crusherCapTph: doublePrecision('crusher_cap_tph').notNull().default(1050),
  rfidDedupSec: integer('rfid_dedup_sec').notNull().default(120),
  idleThresholdSec: integer('idle_threshold_sec').notNull().default(300),
  crusherQueueAlert: integer('crusher_queue_alert').notNull().default(2),
  loadingQueueAlert: integer('loading_queue_alert').notNull().default(2),
  gpsTimeoutSec: integer('gps_timeout_sec').notNull().default(180),
  terrainMode: text('terrain_mode').notNull().default('provisional'),
  terrainStatus: text('terrain_status').notNull().default('Provisional Model'),
  terrainSourceLabel: text('terrain_source_label')
    .notNull()
    .default('Provisional Multi-Bench Open-Cast Limestone Model'),
  terrainUploadedAt: text('terrain_uploaded_at'),
  demManifestKey: text('dem_manifest_key'),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// ============================================================================
// AUTHENTICATION, EXCLUSIVE PRIMARY SUPER ADMIN & SESSION PERSISTENCE
// ============================================================================
export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    fullName: text('full_name').notNull(),
    designation: text('designation').notNull(),
    department: text('department').notNull(),
    role: text('role').notNull(),
    isPrimarySuperAdmin: boolean('is_primary_super_admin').notNull().default(false),
    firebaseUid: text('firebase_uid'),
    assignedMinesJson: text('assigned_mines_json').notNull().default('["MINE-BCCPL","MINE-01"]'),
    active: boolean('active').notNull().default(true),
    lastLoginAt: text('last_login_at'),
    lastLogoutAt: text('last_logout_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    // Database-level guarantee: at most ONE Primary Super Admin can ever exist
    uniqueIndex('idx_single_primary_super_admin')
      .on(table.isPrimarySuperAdmin)
      .where(sql`${table.isPrimarySuperAdmin} = true`),
  ]
);

// Singleton ownership lock table: survives redeployments, migrations, and restarts.
// ON DELETE RESTRICT prevents deleting the Primary Super Admin row at the DB level.
export const systemOwnership = pgTable('system_ownership', {
  id: text('id').primaryKey(), // Always 'PRIMARY_OWNER'
  primaryUserId: text('primary_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  establishedAt: text('established_at').notNull(),
  recoveryKeyHash: text('recovery_key_hash').notNull(),
  bootstrapLocked: boolean('bootstrap_locked').notNull().default(true),
  lastRecoveredAt: text('last_recovered_at'),
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rememberMe: boolean('remember_me').notNull().default(false),
    status: text('status').notNull().default('Active'), // 'Active' | 'Revoked' | 'Expired'
    userAgent: text('user_agent').notNull().default('Unknown'),
    ipAddress: text('ip_address').notNull().default('Unknown'),
    lastSeenAt: text('last_seen_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_sessions_user_status').on(table.userId, table.status),
  ]
);

export const passwordResets = pgTable(
  'password_resets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    deliveryMode: text('delivery_mode').notNull().default('admin_fallback'), // 'smtp' | 'admin_fallback'
    expiresAt: text('expires_at').notNull(),
    usedAt: text('used_at'),
    createdBy: text('created_by'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_pw_resets_user').on(table.userId, table.createdAt)]
);

export const failedLoginAttempts = pgTable(
  'failed_login_attempts',
  {
    id: text('id').primaryKey(),
    attemptedEmail: text('attempted_email').notNull(),
    reason: text('reason').notNull(),
    ipAddress: text('ip_address').notNull().default('Unknown'),
    userAgent: text('user_agent').notNull().default('Unknown'),
    attemptedAt: text('attempted_at').notNull(),
  },
  (table) => [index('idx_failed_logins_time').on(table.attemptedAt)]
);

export const mineAccessLogs = pgTable(
  'mine_access_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userEmail: text('user_email').notNull(),
    mineId: text('mine_id').notNull(),
    mineName: text('mine_name').notNull(),
    section: text('section').notNull().default('overview'),
    accessedAt: text('accessed_at').notNull(),
  },
  (table) => [index('idx_mine_access_time').on(table.accessedAt)]
);

export const activityLogs = pgTable(
  'activity_logs',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id'),
    userId: text('user_id'),
    userEmail: text('user_email').notNull(),
    designation: text('designation').notNull(),
    action: text('action').notNull(),
    details: text('details').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_activity_time').on(table.createdAt)]
);

// ============================================================================
// FLEET, ZONES & HAUL ROADS
// ============================================================================
export const equipment = pgTable(
  'equipment',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    category: text('category').notNull(),
    model: text('model').notNull(),
    materialType: text('material_type').notNull().default('Limestone'),
    capacityTonnes: doublePrecision('capacity_tonnes').notNull().default(45),
    minPayloadTonnes: doublePrecision('min_payload_tonnes').notNull().default(34),
    maxPayloadTonnes: doublePrecision('max_payload_tonnes').notNull().default(47),
    assignedLoadingZoneCode: text('assigned_loading_zone_code'),
    assignedDumpZoneCode: text('assigned_dump_zone_code'),
    rfidTagUid: text('rfid_tag_uid'),
    active: boolean('active').notNull().default(true),
    operationalStatus: text('operational_status').notNull().default('Active'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('uq_equipment_mine_code').on(table.mineId, table.code)]
);

export const zones = pgTable(
  'zones',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    zoneType: text('zone_type').notNull(),
    benchLevel: text('bench_level').notNull().default('Bench B2'),
    materialType: text('material_type').notNull().default('Limestone'),
    assignedExcavatorCode: text('assigned_excavator_code'),
    posX: doublePrecision('pos_x').notNull().default(0),
    posY: doublePrecision('pos_y').notNull().default(0.2),
    posZ: doublePrecision('pos_z').notNull().default(0),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    radiusM: doublePrecision('radius_m').notNull().default(85),
    polygonJson: text('polygon_json').notNull().default('[]'),
    active: boolean('active').notNull().default(true),
    zoneStatus: text('zone_status').notNull().default('Active'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('uq_zones_mine_code').on(table.mineId, table.code)]
);

export const haulRoads = pgTable(
  'haul_roads',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    materialStream: text('material_stream').notNull().default('Mineral'),
    waypointsJson: text('waypoints_json').notNull().default('[]'),
    corridorWidthM: doublePrecision('corridor_width_m').notNull().default(24),
    sourceStatus: text('source_status').notNull().default('Provisional Model'),
    active: boolean('active').notNull().default(true),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('uq_haul_roads_mine_code').on(table.mineId, table.code)]
);

// ============================================================================
// RFID, TRIPS, PAYLOAD, GPS, IR & DIRECT ESP32 WI-FI IOT DEVICES
// ============================================================================
export const rfidTags = pgTable('rfid_tags', {
  uid: text('uid').primaryKey(),
  mineId: text('mine_id')
    .notNull()
    .references(() => mines.id, { onDelete: 'cascade' }),
  equipmentCode: text('equipment_code').notNull(),
  assignedAt: text('assigned_at').notNull(),
  notes: text('notes').notNull().default(''),
});

export const rfidEvents = pgTable(
  'rfid_events',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    equipmentCode: text('equipment_code').notNull(),
    rfidUid: text('rfid_uid').notNull(),
    readerId: text('reader_id').notNull(),
    zoneCode: text('zone_code').notNull(),
    eventType: text('event_type').notNull(), // 'Loading Checkpoint' | 'Dump Checkpoint'
    materialType: text('material_type').notNull(),
    isDuplicate: boolean('is_duplicate').notNull().default(false),
    isCorrected: boolean('is_corrected').notNull().default(false),
    correctionNote: text('correction_note'),
    correctedBy: text('corrected_by'),
    source: text('source').notNull().default('hardware'), // 'hardware' | 'simulator_test'
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [index('idx_rfid_events_mine_time').on(table.mineId, table.recordedAt)]
);

export const trips = pgTable(
  'trips',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    equipmentCode: text('equipment_code').notNull(),
    loadingZoneCode: text('loading_zone_code').notNull(),
    dumpingZoneCode: text('dumping_zone_code').notNull(),
    materialType: text('material_type').notNull(),
    payloadTonnes: doublePrecision('payload_tonnes'),
    shiftName: text('shift_name').notNull().default('Live Shift'),
    source: text('source').notNull().default('hardware'),
    startedAt: text('started_at').notNull(),
    completedAt: text('completed_at').notNull(),
  },
  (table) => [index('idx_trips_mine_time').on(table.mineId, table.completedAt)]
);

export const payloadRecords = pgTable(
  'payload_records',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    equipmentCode: text('equipment_code').notNull(),
    rfidUid: text('rfid_uid'),
    deviceId: text('device_id').notNull(),
    rawReading: doublePrecision('raw_reading'),
    payloadKg: doublePrecision('payload_kg'),
    payloadTonnes: doublePrecision('payload_tonnes').notNull(),
    ratedCapacityTonnes: doublePrecision('rated_capacity_tonnes').notNull(),
    statusFlag: text('status_flag').notNull(), // 'Normal' | 'Underloaded' | 'Overloaded'
    tripId: text('trip_id'),
    source: text('source').notNull().default('hardware'),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [index('idx_payload_mine_time').on(table.mineId, table.recordedAt)]
);

export const gpsRecords = pgTable(
  'gps_records',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    equipmentCode: text('equipment_code').notNull(),
    deviceId: text('device_id').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    speedKmh: doublePrecision('speed_kmh').notNull().default(0),
    headingDeg: doublePrecision('heading_deg'),
    satellites: integer('satellites'),
    movementStatus: text('movement_status').notNull().default('Moving'),
    geofenceZone: text('geofence_zone'),
    geofenceAlert: text('geofence_alert'),
    source: text('source').notNull().default('hardware'),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [
    index('idx_gps_mine_equip_time').on(table.mineId, table.equipmentCode, table.recordedAt),
  ]
);

export const irDetections = pgTable(
  'ir_detections',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    deviceCode: text('device_code').notNull(),
    equipmentCode: text('equipment_code'),
    locationId: text('location_id').notNull(),
    pointRole: text('point_role').notNull().default('crusher'), // 'loading' | 'crusher' | 'checkpoint'
    detected: boolean('detected').notNull(),
    distanceCm: doublePrecision('distance_cm'),
    source: text('source').notNull().default('hardware'),
    recordedAt: text('recorded_at').notNull(),
  },
  (table) => [index('idx_ir_mine_time').on(table.mineId, table.recordedAt)]
);

export const iotDevices = pgTable('iot_devices', {
  id: text('id').primaryKey(),
  mineId: text('mine_id')
    .notNull()
    .references(() => mines.id, { onDelete: 'cascade' }),
  deviceCode: text('device_code').notNull().unique(),
  name: text('name').notNull(),
  deviceType: text('device_type').notNull(),
  protocol: text('protocol').notNull(),
  transport: text('transport').notNull().default('wifi_https'),
  assignedEquipmentCode: text('assigned_equipment_code'),
  assignedZoneCode: text('assigned_zone_code'),
  apiTokenHash: text('api_token_hash'),
  tokenPrefix: text('token_prefix'),
  revoked: boolean('revoked').notNull().default(false),
  calibrationFactor: doublePrecision('calibration_factor').notNull().default(2280.0),
  tareOffset: doublePrecision('tare_offset').notNull().default(0.0),
  calibrationRequired: boolean('calibration_required').notNull().default(false),
  sensorCapabilitiesJson: text('sensor_capabilities_json')
    .notNull()
    .default('{"gps":true,"rfid":true,"ir":true,"loadCell":true}'),
  lastSensorStatusJson: text('last_sensor_status_json').notNull().default('{}'),
  faultMessage: text('fault_message'),
  lastHeartbeatAt: text('last_heartbeat_at'),
  lastError: text('last_error'),
  packetCount: integer('packet_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const sensorPackets = pgTable(
  'sensor_packets',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id').notNull(),
    deviceCode: text('device_code').notNull(),
    sensorType: text('sensor_type').notNull(),
    transport: text('transport').notNull(),
    source: text('source').notNull().default('hardware'),
    payloadJson: text('payload_json').notNull(),
    valid: boolean('valid').notNull().default(true),
    validationMessage: text('validation_message').notNull(),
    receivedAt: text('received_at').notNull(),
  },
  (table) => [index('idx_sensor_packets_time').on(table.receivedAt)]
);

// ============================================================================
// GEOLOGICAL LAYERS (METADATA ONLY — LARGE FILES STAY IN FILE STORAGE) & FEEDBACK
// ============================================================================
export const geologicalLayers = pgTable(
  'geological_layers',
  {
    id: text('id').primaryKey(),
    mineId: text('mine_id')
      .notNull()
      .references(() => mines.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    layerCategory: text('layer_category').notNull(),
    fileName: text('file_name').notNull(),
    storedFile: text('stored_file').notNull(),
    rawStorageKey: text('raw_storage_key'),
    processedStorageKey: text('processed_storage_key'),
    fileSizeBytes: integer('file_size_bytes').notNull().default(0),
    format: text('format').notNull(),
    visible: boolean('visible').notNull().default(true),
    opacity: doublePrecision('opacity').notNull().default(0.72),
    zOrder: integer('z_order').notNull().default(0),
    processingStatus: text('processing_status').notNull().default('Ready'),
    crsCode: text('crs_code').notNull().default('Unknown'),
    crsUnits: text('crs_units').notNull().default('unknown'),
    crsWarning: text('crs_warning'),
    sourceLabel: text('source_label').notNull().default('User Upload'),
    verificationStatus: text('verification_status').notNull().default('Uploaded – Not Verified'),
    verifiedBy: text('verified_by'),
    verifiedAt: text('verified_at'),
    boundsJson: text('bounds_json').notNull().default('{}'),
    gcpsJson: text('gcps_json').notNull().default('[]'),
    affineMatrixJson: text('affine_matrix_json'),
    rmsErrorM: doublePrecision('rms_error_m'),
    alignmentNotes: text('alignment_notes'),
    featureCount: integer('feature_count').notNull().default(0),
    geojsonData: text('geojson_data'),
    uploadedBy: text('uploaded_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_geo_layers_mine_order').on(table.mineId, table.zOrder, table.createdAt)]
);

export const feedback = pgTable('feedback', {
  id: text('id').primaryKey(),
  mineId: text('mine_id').notNull(),
  mineName: text('mine_name').notNull(),
  userId: text('user_id').notNull(),
  userEmail: text('user_email').notNull(),
  designation: text('designation').notNull(),
  category: text('category').notNull(),
  description: text('description').notNull(),
  status: text('status').notNull().default('Pending'),
  adminResponse: text('admin_response').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});
