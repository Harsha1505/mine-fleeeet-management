import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'strataops.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      crs TEXT NOT NULL DEFAULT 'EPSG:4326',
      boundary_json TEXT NOT NULL DEFAULT '[]',
      materials_json TEXT NOT NULL DEFAULT '["Limestone","Overburden"]',
      planned_mineral_t REAL NOT NULL DEFAULT 5400,
      planned_ob_t REAL NOT NULL DEFAULT 2200,
      crusher_cap_tph REAL NOT NULL DEFAULT 1050,
      rfid_dedup_sec INTEGER NOT NULL DEFAULT 120,
      idle_threshold_sec INTEGER NOT NULL DEFAULT 300,
      crusher_queue_alert INTEGER NOT NULL DEFAULT 2,
      loading_queue_alert INTEGER NOT NULL DEFAULT 2,
      gps_timeout_sec INTEGER NOT NULL DEFAULT 180,
      terrain_mode TEXT NOT NULL DEFAULT 'provisional',
      terrain_status TEXT NOT NULL DEFAULT 'Provisional Model',
      terrain_source_label TEXT NOT NULL DEFAULT 'Provisional Multi-Bench Open-Cast Limestone Model',
      terrain_uploaded_at TEXT,
      dem_manifest_key TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      designation TEXT NOT NULL,
      department TEXT NOT NULL,
      role TEXT NOT NULL,
      assigned_mines_json TEXT NOT NULL DEFAULT '["MINE-BCCPL","MINE-01"]',
      active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      last_logout_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS equipment (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      code TEXT NOT NULL,
      category TEXT NOT NULL,
      model TEXT NOT NULL,
      material_type TEXT NOT NULL DEFAULT 'Limestone',
      capacity_tonnes REAL NOT NULL DEFAULT 45,
      min_payload_tonnes REAL NOT NULL DEFAULT 34,
      max_payload_tonnes REAL NOT NULL DEFAULT 47,
      assigned_loading_zone_code TEXT,
      assigned_dump_zone_code TEXT,
      rfid_tag_uid TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      operational_status TEXT NOT NULL DEFAULT 'Active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(mine_id, code),
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS zones (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      zone_type TEXT NOT NULL,
      bench_level TEXT NOT NULL DEFAULT 'Bench B2',
      material_type TEXT NOT NULL DEFAULT 'Limestone',
      assigned_excavator_code TEXT,
      pos_x REAL NOT NULL DEFAULT 0,
      pos_y REAL NOT NULL DEFAULT 0.2,
      pos_z REAL NOT NULL DEFAULT 0,
      lat REAL,
      lng REAL,
      radius_m REAL NOT NULL DEFAULT 85,
      polygon_json TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      zone_status TEXT NOT NULL DEFAULT 'Active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(mine_id, code),
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS haul_roads (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      material_stream TEXT NOT NULL DEFAULT 'Mineral',
      waypoints_json TEXT NOT NULL DEFAULT '[]',
      corridor_width_m REAL NOT NULL DEFAULT 24,
      source_status TEXT NOT NULL DEFAULT 'Provisional Model',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(mine_id, code),
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rfid_tags (
      uid TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      equipment_code TEXT NOT NULL,
      assigned_at TEXT NOT NULL,
      notes TEXT DEFAULT '',
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rfid_events (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      equipment_code TEXT NOT NULL,
      rfid_uid TEXT NOT NULL,
      reader_id TEXT NOT NULL,
      zone_code TEXT NOT NULL,
      event_type TEXT NOT NULL,
      material_type TEXT NOT NULL,
      is_duplicate INTEGER NOT NULL DEFAULT 0,
      is_corrected INTEGER NOT NULL DEFAULT 0,
      correction_note TEXT,
      corrected_by TEXT,
      source TEXT NOT NULL DEFAULT 'hardware',
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trips (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      equipment_code TEXT NOT NULL,
      loading_zone_code TEXT NOT NULL,
      dumping_zone_code TEXT NOT NULL,
      material_type TEXT NOT NULL,
      payload_tonnes REAL,
      shift_name TEXT NOT NULL DEFAULT 'Shift A',
      source TEXT NOT NULL DEFAULT 'hardware',
      started_at TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS payload_records (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      equipment_code TEXT NOT NULL,
      rfid_uid TEXT,
      device_id TEXT NOT NULL,
      payload_tonnes REAL NOT NULL,
      rated_capacity_tonnes REAL NOT NULL,
      status_flag TEXT NOT NULL,
      trip_id TEXT,
      source TEXT NOT NULL DEFAULT 'hardware',
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS gps_records (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      equipment_code TEXT NOT NULL,
      device_id TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      speed_kmh REAL NOT NULL DEFAULT 0,
      heading_deg REAL,
      movement_status TEXT NOT NULL DEFAULT 'Moving',
      geofence_zone TEXT,
      geofence_alert TEXT,
      source TEXT NOT NULL DEFAULT 'hardware',
      recorded_at TEXT NOT NULL,
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS iot_devices (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      device_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      device_type TEXT NOT NULL,
      protocol TEXT NOT NULL,
      transport TEXT NOT NULL DEFAULT 'usb_serial_bridge',
      assigned_equipment_code TEXT,
      assigned_zone_code TEXT,
      calibration_factor REAL NOT NULL DEFAULT 2280.0,
      calibration_required INTEGER NOT NULL DEFAULT 0,
      fault_message TEXT,
      last_heartbeat_at TEXT,
      last_error TEXT,
      packet_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sensor_packets (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      device_code TEXT NOT NULL,
      sensor_type TEXT NOT NULL,
      transport TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      valid INTEGER NOT NULL DEFAULT 1,
      validation_message TEXT NOT NULL,
      received_at TEXT NOT NULL
    );

    -- Metadata-only geological layer registry: raw files, processed GeoJSON, and DEM pyramids live in file storage
    CREATE TABLE IF NOT EXISTS geological_layers (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      name TEXT NOT NULL,
      layer_category TEXT NOT NULL,
      file_name TEXT NOT NULL,
      stored_file TEXT NOT NULL,
      raw_storage_key TEXT,
      processed_storage_key TEXT,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      format TEXT NOT NULL,
      visible INTEGER NOT NULL DEFAULT 1,
      opacity REAL NOT NULL DEFAULT 0.72,
      z_order INTEGER NOT NULL DEFAULT 0,
      processing_status TEXT NOT NULL DEFAULT 'Ready',
      crs_code TEXT NOT NULL DEFAULT 'Unknown',
      crs_units TEXT NOT NULL DEFAULT 'unknown',
      crs_warning TEXT,
      source_label TEXT NOT NULL DEFAULT 'User Upload',
      verification_status TEXT NOT NULL DEFAULT 'Uploaded – Not Verified',
      verified_by TEXT,
      verified_at TEXT,
      bounds_json TEXT NOT NULL DEFAULT '{}',
      gcps_json TEXT NOT NULL DEFAULT '[]',
      affine_matrix_json TEXT,
      rms_error_m REAL,
      alignment_notes TEXT,
      feature_count INTEGER NOT NULL DEFAULT 0,
      geojson_data TEXT,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (mine_id) REFERENCES mines(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      mine_id TEXT NOT NULL,
      mine_name TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_email TEXT NOT NULL,
      designation TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      admin_response TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      mine_id TEXT,
      user_id TEXT,
      user_email TEXT NOT NULL,
      designation TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rfid_events_mine_time ON rfid_events(mine_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_payload_mine_time ON payload_records(mine_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gps_mine_equip_time ON gps_records(mine_id, equipment_code, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_time ON activity_logs(created_at DESC);
  `);

  // Non-destructive column migrations for pre-existing databases
  ensureColumn('mines', 'crs', "TEXT NOT NULL DEFAULT 'EPSG:4326'");
  ensureColumn('mines', 'terrain_mode', "TEXT NOT NULL DEFAULT 'provisional'");
  ensureColumn('mines', 'terrain_status', "TEXT NOT NULL DEFAULT 'Provisional Model'");
  ensureColumn('mines', 'terrain_source_label', "TEXT NOT NULL DEFAULT 'Provisional Multi-Bench Open-Cast Limestone Model'");
  ensureColumn('mines', 'terrain_uploaded_at', 'TEXT');
  ensureColumn('mines', 'dem_manifest_key', 'TEXT');
  ensureColumn('mines', 'is_default', 'INTEGER NOT NULL DEFAULT 0');

  ensureColumn('geological_layers', 'raw_storage_key', 'TEXT');
  ensureColumn('geological_layers', 'processed_storage_key', 'TEXT');
  ensureColumn('geological_layers', 'file_size_bytes', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('geological_layers', 'z_order', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('geological_layers', 'processing_status', "TEXT NOT NULL DEFAULT 'Ready'");
  ensureColumn('geological_layers', 'crs_code', "TEXT NOT NULL DEFAULT 'Unknown'");
  ensureColumn('geological_layers', 'crs_units', "TEXT NOT NULL DEFAULT 'unknown'");
  ensureColumn('geological_layers', 'crs_warning', 'TEXT');
  ensureColumn('geological_layers', 'source_label', "TEXT NOT NULL DEFAULT 'User Upload'");
  ensureColumn('geological_layers', 'verification_status', "TEXT NOT NULL DEFAULT 'Uploaded – Not Verified'");
  ensureColumn('geological_layers', 'verified_by', 'TEXT');
  ensureColumn('geological_layers', 'verified_at', 'TEXT');
  ensureColumn('geological_layers', 'gcps_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('geological_layers', 'affine_matrix_json', 'TEXT');
  ensureColumn('geological_layers', 'rms_error_m', 'REAL');
  ensureColumn('geological_layers', 'alignment_notes', 'TEXT');
  ensureColumn('geological_layers', 'feature_count', 'INTEGER NOT NULL DEFAULT 0');

  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_geo_layers_mine_order ON geological_layers(mine_id, z_order DESC, created_at DESC);'
  );

  seedBharathiCementPrimaryMine();
  seedVindhyaMultiMineralMine();
}

/**
 * Seeds Bharathi Cement Limestone Mine as the primary default mine (MINE-BCCPL).
 * STRICT DATA HONESTY:
 * - Uses only publicly known approximate regional vicinity (Kamalapuram / Yerraguntla, YSR Kadapa, AP)
 *   as map center datum.
 * - Never invents official mine lease boundaries (boundary_json stays empty until uploaded).
 * - Clearly marked as 'Provisional Model' until actual DEM / survey files are uploaded.
 */
function seedBharathiCementPrimaryMine(): void {
  const existing = db.prepare('SELECT id FROM mines WHERE id = ?').get('MINE-BCCPL');
  if (existing) return;

  const now = new Date().toISOString();
  const mineId = 'MINE-BCCPL';
  // Approximate regional vicinity of Kamalapuram / Yerraguntla cement belt (provisional reference center only)
  const baseLat = 14.5869;
  const baseLng = 78.5798;

  // Ensure Bharathi Cement is the primary default mine
  db.prepare('UPDATE mines SET is_default = 0').run();

  db.prepare(`
    INSERT INTO mines (
      id, name, location, lat, lng, crs, boundary_json, materials_json,
      planned_mineral_t, planned_ob_t, crusher_cap_tph,
      rfid_dedup_sec, idle_threshold_sec, crusher_queue_alert, loading_queue_alert, gps_timeout_sec,
      terrain_mode, terrain_status, terrain_source_label, terrain_uploaded_at, dem_manifest_key, is_default,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?, ?)
  `).run(
    mineId,
    'Bharathi Cement Limestone Mine',
    'Kamalapuram / Yerraguntla Region, YSR Kadapa, Andhra Pradesh (Provisional Reference)',
    baseLat,
    baseLng,
    'EPSG:32644',
    '[]', // Never invent official Bharathi Cement lease boundary coordinates
    JSON.stringify(['Limestone', 'High-Grade Limestone', 'Overburden']),
    6200,
    2400,
    1200,
    120,
    300,
    2,
    2,
    180,
    'provisional',
    'Provisional Model',
    'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Awaiting DEM / Survey Upload)',
    now,
    now
  );

  // Provisional operational zones aligned with the irregular elongated multi-bench limestone pit coordinate frame
  const insertZone = db.prepare(`
    INSERT INTO zones (
      id, mine_id, code, name, zone_type, bench_level, material_type, assigned_excavator_code,
      pos_x, pos_y, pos_z, lat, lng, radius_m, polygon_json, active, zone_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Local coordinate scale: 1 world unit = 12 meters around mine origin
  const toLat = (z: number) => Number((baseLat - (z * 12) / 111320).toFixed(6));
  const toLng = (x: number) => Number((baseLng + (x * 12) / (111320 * Math.cos((baseLat * Math.PI) / 180))).toFixed(6));

  const bccplZones = [
    ['BCCPL-LZ01', 'LZ-01', 'East Limestone Bench Face B2 (Provisional)', 'Loading', 'Bench B2 (194 mRL)', 'Limestone', 'EX-01', 8.5, 0.0, 12.0, 95, 1, 'Active'],
    ['BCCPL-LZ02', 'LZ-02', 'Central Deep Limestone Floor B3 (Provisional)', 'Loading', 'Bench B3 (182 mRL)', 'High-Grade Limestone', 'EX-02', -7.5, -2.5, 3.0, 90, 1, 'Active'],
    ['BCCPL-LZ03', 'LZ-03', 'West Overburden Stripping Cut B1 (Provisional)', 'Loading', 'Bench B1 (206 mRL)', 'Overburden', 'EX-03', -23.0, 3.2, 7.5, 100, 1, 'Active'],
    ['BCCPL-LZ04', 'LZ-04', 'South Limestone Surge Reclaim Pad (Provisional)', 'Loading', 'Surface (216 mRL)', 'Limestone', 'LD-01', 18.0, 5.8, 16.5, 85, 1, 'Active'],
    ['BCCPL-CR01', 'CR-01', 'Primary Limestone Crusher Hopper (Provisional)', 'Crusher', 'Surface (218 mRL)', 'Limestone', null, 28.0, 6.2, -14.0, 115, 1, 'Active'],
    ['BCCPL-OB01', 'OB-DUMP-01', 'Northwest Overburden Spoil Dump (Provisional)', 'Dumping', 'Surface (220 mRL)', 'Overburden', null, -27.5, 6.6, -18.0, 130, 1, 'Active'],
    ['BCCPL-RZ01', 'RZ-BLAST-01', 'North Bench Blasting Buffer (Provisional)', 'Restricted', 'Bench B1 (206 mRL)', 'Overburden', null, -2.0, 3.0, -19.5, 125, 1, 'Active'],
  ] as const;

  for (const z of bccplZones) {
    insertZone.run(
      z[0], mineId, z[1], z[2], z[3], z[4], z[5], z[6],
      z[7], z[8], z[9], toLat(z[9]), toLng(z[7]), z[10], '[]', z[11], z[12], now, now
    );
  }

  // Seed irregular haul roads shared across 3D scene, 2D contour view, and GPS route-deviation monitor
  const insertRoad = db.prepare(`
    INSERT INTO haul_roads (
      id, mine_id, code, name, material_stream, waypoints_json, corridor_width_m, source_status, active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const bccplRoads = [
    [
      'BCCPL-HR01', 'HR-LIM-EAST', 'East Bench B2 Switchback to Crusher', 'Mineral',
      [
        { x: 8.5, z: 12.0 }, { x: 14.2, z: 10.4 }, { x: 18.8, z: 4.5 },
        { x: 21.5, z: -3.2 }, { x: 25.0, z: -9.5 }, { x: 28.0, z: -14.0 },
      ],
      28,
    ],
    [
      'BCCPL-HR02', 'HR-LIM-DEEP', 'Deep Sump B3 Ramp to Crusher', 'Mineral',
      [
        { x: -7.5, z: 3.0 }, { x: -1.5, z: 9.8 }, { x: 8.5, z: 12.0 },
        { x: 15.6, z: 9.2 }, { x: 20.4, z: 1.5 }, { x: 24.4, z: -8.0 }, { x: 28.0, z: -14.0 },
      ],
      26,
    ],
    [
      'BCCPL-HR03', 'HR-OB-WEST', 'West Bench B1 Overburden Haul Corridor', 'Overburden',
      [
        { x: -23.0, z: 7.5 }, { x: -26.2, z: 1.5 }, { x: -28.0, z: -6.8 }, { x: -27.5, z: -18.0 },
      ],
      30,
    ],
  ] as const;

  for (const r of bccplRoads) {
    const geoPts = r[4].map((p) => ({ x: p.x, z: p.z, lat: toLat(p.z), lng: toLng(p.x) }));
    insertRoad.run(r[0], mineId, r[1], r[2], r[3], JSON.stringify(geoPts), r[5], 'Provisional Model', now, now);
  }

  // Independent fleet for Bharathi Cement Limestone Mine (no shared equipment IDs with MINE-01)
  const insertEq = db.prepare(`
    INSERT INTO equipment (
      id, mine_id, code, category, model, material_type, capacity_tonnes,
      min_payload_tonnes, max_payload_tonnes, assigned_loading_zone_code, assigned_dump_zone_code,
      rfid_tag_uid, active, operational_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertRfid = db.prepare(`
    INSERT INTO rfid_tags (uid, mine_id, equipment_code, assigned_at, notes)
    VALUES (?, ?, ?, ?, ?)
  `);

  const bccplFleet: Array<[string, string, string, string, number, number, number, string | null, string | null, string | null]> = [
    ['DT-201', 'Dump Truck', 'CAT 773E (55t)', 'Limestone', 55, 44, 58, 'LZ-01', 'CR-01', 'E2:80:22:10:01:01'],
    ['DT-202', 'Dump Truck', 'CAT 773E (55t)', 'Limestone', 55, 44, 58, 'LZ-01', 'CR-01', 'E2:80:22:10:01:02'],
    ['DT-203', 'Dump Truck', 'CAT 773E (55t)', 'Limestone', 55, 44, 58, 'LZ-01', 'CR-01', 'E2:80:22:10:01:03'],
    ['DT-204', 'Dump Truck', 'BEML BH60M (60t)', 'High-Grade Limestone', 60, 48, 63, 'LZ-02', 'CR-01', 'E2:80:22:10:01:04'],
    ['DT-205', 'Dump Truck', 'BEML BH60M (60t)', 'High-Grade Limestone', 60, 48, 63, 'LZ-02', 'CR-01', 'E2:80:22:10:01:05'],
    ['DT-206', 'Dump Truck', 'BEML BH60M (60t)', 'High-Grade Limestone', 60, 48, 63, 'LZ-02', 'CR-01', 'E2:80:22:10:01:06'],
    ['DT-207', 'Dump Truck', 'Komatsu HD465 (50t)', 'Limestone', 50, 40, 52, 'LZ-01', 'CR-01', 'E2:80:22:10:01:07'],
    ['DT-208', 'Dump Truck', 'Volvo A45G (45t)', 'Overburden', 45, 35, 47, 'LZ-03', 'OB-DUMP-01', 'E2:80:22:10:01:08'],
    ['DT-209', 'Dump Truck', 'Volvo A45G (45t)', 'Overburden', 45, 35, 47, 'LZ-03', 'OB-DUMP-01', 'E2:80:22:10:01:09'],
    ['DT-210', 'Dump Truck', 'Volvo A45G (45t)', 'Overburden', 45, 35, 47, 'LZ-03', 'OB-DUMP-01', 'E2:80:22:10:01:10'],
    ['EX-01', 'Excavator', 'Komatsu PC850-8', 'Limestone', 5.5, 0, 6.5, 'LZ-01', null, 'E2:80:22:10:02:01'],
    ['EX-02', 'Excavator', 'CAT 390F L', 'High-Grade Limestone', 6.2, 0, 7.2, 'LZ-02', null, 'E2:80:22:10:02:02'],
    ['EX-03', 'Excavator', 'Hitachi EX1200-7', 'Overburden', 6.5, 0, 7.5, 'LZ-03', null, 'E2:80:22:10:02:03'],
    ['LD-01', 'Loader', 'CAT 988K Wheel Loader', 'Limestone', 6.4, 0, 7.5, 'LZ-04', 'CR-01', 'E2:80:22:10:03:01'],
    ['LD-02', 'Loader', 'Komatsu WA600-8', 'Limestone', 6.0, 0, 7.0, 'CR-01', 'CR-01', 'E2:80:22:10:03:02'],
    ['DZ-01', 'Dozer', 'CAT D9T Track Dozer', 'Overburden', 0, 0, 0, 'OB-DUMP-01', 'OB-DUMP-01', 'E2:80:22:10:04:01'],
    ['DZ-02', 'Dozer', 'BEML BD355 Dozer', 'Limestone', 0, 0, 0, 'LZ-01', 'LZ-01', 'E2:80:22:10:04:02'],
    ['CR-01', 'Crusher', 'L&T Primary Impact Crusher', 'Limestone', 1200, 0, 1350, 'CR-01', 'CR-01', null],
  ];

  for (const eq of bccplFleet) {
    insertEq.run(
      `EQ-BCCPL-${eq[0]}`, mineId, eq[0], eq[1], eq[2], eq[3], eq[4], eq[5], eq[6],
      eq[7], eq[8], eq[9], 1, 'Active', now, now
    );
    if (eq[9]) {
      insertRfid.run(eq[9], mineId, eq[0], now, `Bharathi Cement fleet RFID tag (${eq[0]})`);
    }
  }

  // Disconnected hardware slots specific to Bharathi Cement mine
  const insertDev = db.prepare(`
    INSERT INTO iot_devices (
      id, mine_id, device_code, name, device_type, protocol, transport,
      assigned_equipment_code, assigned_zone_code, calibration_factor, calibration_required,
      last_heartbeat_at, last_error, packet_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?)
  `);

  const bccplDevices = [
    ['DEV-BCCPL-01', 'BCCPL-ESP32-GW01', 'ESP32-WROOM Limestone Pit Gateway', 'esp32_gateway', 'USB Serial 115200 (Python Bridge) / Wi-Fi HTTPS', 'usb_serial_bridge', null, 'CR-01', 1.0, 0],
    ['DEV-BCCPL-02', 'BCCPL-RFID-CR01', 'Crusher Weighbridge RFID Reader (RC522)', 'rfid_reader', 'SPI -> ESP32 -> JSON Packet', 'usb_serial_bridge', null, 'CR-01', 1.0, 0],
    ['DEV-BCCPL-03', 'BCCPL-IR-QUEUE01', 'Crusher Hopper Queue Proximity Array', 'proximity_sensor', 'GPIO Digital / Echo -> ESP32', 'usb_serial_bridge', null, 'CR-01', 1.0, 0],
    ['DEV-BCCPL-04', 'BCCPL-HX711-DT201', 'HX711 24-bit Load Cell Amplifier', 'load_cell_hx711', 'DOUT/SCK -> ESP32 Calibrated Tonnes', 'usb_serial_bridge', 'DT-201', null, 2280.0, 1],
    ['DEV-BCCPL-05', 'BCCPL-GPS-DT201', 'NEO-6M / U-Blox GPS Tracker Module', 'gps_module', 'UART NMEA -> ESP32 -> Lat/Lng JSON', 'wifi_http', 'DT-201', null, 1.0, 0],
    ['DEV-BCCPL-06', 'BCCPL-CURR-CR01', 'ACS712 / SCT-013 Crusher Current Sensor', 'current_sensor', 'ADC 12-bit RMS Amps -> ESP32', 'wifi_http', 'CR-01', 'CR-01', 1.0, 0],
  ] as const;

  for (const d of bccplDevices) {
    insertDev.run(d[0], mineId, d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9], now);
  }
}

/**
 * Preserves Vindhya Multi-Mineral Open-Cast Pit (MINE-01) as a completely separate selectable configuration.
 */
function seedVindhyaMultiMineralMine(): void {
  const existingMine = db.prepare('SELECT id FROM mines WHERE id = ?').get('MINE-01');
  if (existingMine) {
    // Ensure haul roads exist for pre-existing MINE-01 databases
    const hasRoads = db.prepare('SELECT id FROM haul_roads WHERE mine_id = ? LIMIT 1').get('MINE-01');
    if (!hasRoads) {
      seedVindhyaHaulRoads(15.1618, 76.9214, new Date().toISOString());
    }
    return;
  }

  const now = new Date().toISOString();
  const mineId = 'MINE-01';
  const baseLat = 15.1618;
  const baseLng = 76.9214;

  db.prepare(`
    INSERT INTO mines (
      id, name, location, lat, lng, crs, boundary_json, materials_json,
      planned_mineral_t, planned_ob_t, crusher_cap_tph,
      rfid_dedup_sec, idle_threshold_sec, crusher_queue_alert, loading_queue_alert, gps_timeout_sec,
      terrain_mode, terrain_status, terrain_source_label, terrain_uploaded_at, dem_manifest_key, is_default,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?)
  `).run(
    mineId,
    'Vindhya Multi-Mineral Open-Cast Pit',
    'Ballari Limestone & Iron Ore Belt, Karnataka (Provisional Reference)',
    baseLat,
    baseLng,
    'EPSG:32643',
    '[]',
    JSON.stringify(['Limestone', 'Overburden', 'Iron Ore', 'Coal']),
    5400,
    2200,
    1050,
    120,
    300,
    2,
    2,
    180,
    'provisional',
    'Provisional Model',
    'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Multi-Mineral Pit)',
    now,
    now
  );

  const insertZone = db.prepare(`
    INSERT INTO zones (
      id, mine_id, code, name, zone_type, bench_level, material_type, assigned_excavator_code,
      pos_x, pos_y, pos_z, lat, lng, radius_m, polygon_json, active, zone_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const toLat = (z: number) => Number((baseLat - (z * 12) / 111320).toFixed(6));
  const toLng = (x: number) => Number((baseLng + (x * 12) / (111320 * Math.cos((baseLat * Math.PI) / 180))).toFixed(6));

  const defaultZones = [
    ['Z-LZ01', 'LZ-01', 'South Limestone Face B2', 'Loading', 'Bench B2 (488 mRL)', 'Limestone', 'EX-01', -4.0, 0.2, 14.2, 95, 1, 'Active'],
    ['Z-LZ02', 'LZ-02', 'Deep High-Grade Ore Sump B3', 'Loading', 'Bench B3 (474 mRL)', 'Iron Ore', 'EX-02', -9.2, -2.6, 4.5, 90, 1, 'Active'],
    ['Z-LZ03', 'LZ-03', 'West Overburden Strip B1', 'Loading', 'Bench B1 (502 mRL)', 'Overburden', 'EX-03', -22.2, 3.2, 5.5, 100, 1, 'Active'],
    ['Z-LZ04', 'LZ-04', 'East Stockpile Reclaim Bay', 'Loading', 'Surface (512 mRL)', 'Limestone', 'LD-01', 15.5, 6.0, 12.0, 80, 1, 'Active'],
    ['Z-CR01', 'CR-01', 'Primary Jaw Crusher Station', 'Crusher', 'Surface (514 mRL)', 'Limestone', null, 23.5, 6.0, -13.5, 110, 1, 'Active'],
    ['Z-OB01', 'OB-DUMP-01', 'Northwest OB Spoil Dump', 'Dumping', 'Surface (516 mRL)', 'Overburden', null, -24.5, 6.2, -18.5, 130, 1, 'Active'],
    ['Z-RZ01', 'RZ-BLAST-01', 'North Bench Blasting Exclusion Zone', 'Restricted', 'Bench B1 (502 mRL)', 'Overburden', null, -4.5, 3.2, -17.0, 120, 1, 'Active'],
  ] as const;

  for (const z of defaultZones) {
    insertZone.run(
      z[0], mineId, z[1], z[2], z[3], z[4], z[5], z[6],
      z[7], z[8], z[9], toLat(z[9]), toLng(z[7]), z[10], '[]', z[11], z[12], now, now
    );
  }

  seedVindhyaHaulRoads(baseLat, baseLng, now);

  const insertEq = db.prepare(`
    INSERT INTO equipment (
      id, mine_id, code, category, model, material_type, capacity_tonnes,
      min_payload_tonnes, max_payload_tonnes, assigned_loading_zone_code, assigned_dump_zone_code,
      rfid_tag_uid, active, operational_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertRfid = db.prepare(`
    INSERT INTO rfid_tags (uid, mine_id, equipment_code, assigned_at, notes)
    VALUES (?, ?, ?, ?, ?)
  `);

  const defaultEquipment: Array<[string, string, string, string, number, number, number, string | null, string | null, string | null]> = [
    ['DT-101', 'Dump Truck', 'CAT 772G (45t)', 'Limestone', 45, 36, 47, 'LZ-01', 'CR-01', 'E2:80:11:60:01:01'],
    ['DT-102', 'Dump Truck', 'CAT 772G (45t)', 'Limestone', 45, 36, 47, 'LZ-01', 'CR-01', 'E2:80:11:60:01:02'],
    ['DT-103', 'Dump Truck', 'CAT 772G (45t)', 'Limestone', 45, 36, 47, 'LZ-01', 'CR-01', 'E2:80:11:60:01:03'],
    ['DT-104', 'Dump Truck', 'Komatsu HD465 (50t)', 'Iron Ore', 50, 40, 52, 'LZ-02', 'CR-01', 'E2:80:11:60:01:04'],
    ['DT-105', 'Dump Truck', 'Komatsu HD465 (50t)', 'Iron Ore', 50, 40, 52, 'LZ-02', 'CR-01', 'E2:80:11:60:01:05'],
    ['DT-106', 'Dump Truck', 'Komatsu HD465 (50t)', 'Iron Ore', 50, 40, 52, 'LZ-02', 'CR-01', 'E2:80:11:60:01:06'],
    ['DT-107', 'Dump Truck', 'Volvo A45G (42t)', 'Limestone', 42, 33, 44, 'LZ-01', 'CR-01', 'E2:80:11:60:01:07'],
    ['DT-108', 'Dump Truck', 'Volvo A45G (42t)', 'Overburden', 42, 32, 44, 'LZ-03', 'OB-DUMP-01', 'E2:80:11:60:01:08'],
    ['DT-109', 'Dump Truck', 'Volvo A45G (42t)', 'Overburden', 42, 32, 44, 'LZ-03', 'OB-DUMP-01', 'E2:80:11:60:01:09'],
    ['DT-110', 'Dump Truck', 'Volvo A45G (42t)', 'Overburden', 42, 32, 44, 'LZ-03', 'OB-DUMP-01', 'E2:80:11:60:01:10'],
    ['EX-01', 'Excavator', 'Komatsu PC850-8', 'Limestone', 5.5, 0, 6.5, 'LZ-01', null, 'E2:80:11:60:02:01'],
    ['EX-02', 'Excavator', 'CAT 374F L', 'Iron Ore', 5.2, 0, 6.2, 'LZ-02', null, 'E2:80:11:60:02:02'],
    ['EX-03', 'Excavator', 'Hitachi EX1200-7', 'Overburden', 6.2, 0, 7.2, 'LZ-03', null, 'E2:80:11:60:02:03'],
    ['LD-01', 'Loader', 'CAT 988K Wheel Loader', 'Limestone', 6.4, 0, 7.5, 'LZ-04', 'CR-01', 'E2:80:11:60:03:01'],
    ['LD-02', 'Loader', 'Komatsu WA600-8', 'Limestone', 6.0, 0, 7.0, 'CR-01', 'CR-01', 'E2:80:11:60:03:02'],
    ['DZ-01', 'Dozer', 'CAT D9T Track Dozer', 'Overburden', 0, 0, 0, 'OB-DUMP-01', 'OB-DUMP-01', 'E2:80:11:60:04:01'],
    ['DZ-02', 'Dozer', 'Komatsu D275AX-5', 'Limestone', 0, 0, 0, 'LZ-01', 'LZ-01', 'E2:80:11:60:04:02'],
    ['CR-01', 'Crusher', 'Metso Nordberg C160 Jaw', 'Limestone', 1050, 0, 1200, 'CR-01', 'CR-01', null],
  ];

  for (const eq of defaultEquipment) {
    insertEq.run(
      `EQ-${eq[0]}`, mineId, eq[0], eq[1], eq[2], eq[3], eq[4], eq[5], eq[6],
      eq[7], eq[8], eq[9], 1, 'Active', now, now
    );
    if (eq[9]) {
      insertRfid.run(eq[9], mineId, eq[0], now, `Factory tag mapped to ${eq[0]}`);
    }
  }

  const insertDev = db.prepare(`
    INSERT INTO iot_devices (
      id, mine_id, device_code, name, device_type, protocol, transport,
      assigned_equipment_code, assigned_zone_code, calibration_factor, calibration_required,
      last_heartbeat_at, last_error, packet_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?)
  `);

  const defaultDevices = [
    ['DEV-01', 'ESP32-GATEWAY-01', 'ESP32-WROOM Telemetry Gateway', 'esp32_gateway', 'USB Serial 115200 (Python Bridge) / Wi-Fi HTTPS', 'usb_serial_bridge', null, 'CR-01', 1.0, 0],
    ['DEV-02', 'ESP32-RFID-CR01', 'RFID Checkpoint Reader (RC522 / PN532)', 'rfid_reader', 'SPI -> ESP32 -> JSON Packet', 'usb_serial_bridge', null, 'CR-01', 1.0, 0],
    ['DEV-03', 'ESP32-IR-QUEUE01', 'IR / Ultrasonic Proximity Queue Sensor', 'proximity_sensor', 'GPIO Digital / Echo -> ESP32', 'usb_serial_bridge', null, 'CR-01', 1.0, 0],
    ['DEV-04', 'ESP32-HX711-DT101', 'HX711 24-bit Load Cell Amplifier', 'load_cell_hx711', 'DOUT/SCK -> ESP32 Calibrated Tonnes', 'usb_serial_bridge', 'DT-101', null, 2280.0, 1],
    ['DEV-05', 'ESP32-GPS-DT101', 'NEO-6M / U-Blox GPS Tracker Module', 'gps_module', 'UART NMEA -> ESP32 -> Lat/Lng JSON', 'wifi_http', 'DT-101', null, 1.0, 0],
    ['DEV-06', 'ESP32-CURR-CR01', 'ACS712 / SCT-013 Crusher Motor Current Sensor', 'current_sensor', 'ADC 12-bit RMS Amps -> ESP32', 'wifi_http', 'CR-01', 'CR-01', 1.0, 0],
  ] as const;

  for (const d of defaultDevices) {
    insertDev.run(d[0], mineId, d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9], now);
  }
}

function seedVindhyaHaulRoads(baseLat: number, baseLng: number, now: string): void {
  const toLat = (z: number) => Number((baseLat - (z * 12) / 111320).toFixed(6));
  const toLng = (x: number) => Number((baseLng + (x * 12) / (111320 * Math.cos((baseLat * Math.PI) / 180))).toFixed(6));

  const insertRoad = db.prepare(`
    INSERT OR IGNORE INTO haul_roads (
      id, mine_id, code, name, material_stream, waypoints_json, corridor_width_m, source_status, active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const roads = [
    [
      'VIND-HR01', 'HR-MIN-SOUTH', 'South Bench B2 Ramp to Crusher', 'Mineral',
      [
        { x: -4.0, z: 14.2 }, { x: 6.5, z: 15.8 }, { x: 14.8, z: 9.2 },
        { x: 18.6, z: -1.5 }, { x: 21.5, z: -8.8 }, { x: 23.5, z: -13.5 },
      ],
      26,
    ],
    [
      'VIND-HR02', 'HR-ORE-DEEP', 'Deep Iron Ore Sump B3 Spiral Ramp', 'Mineral',
      [
        { x: -9.2, z: 4.5 }, { x: -4.8, z: 11.4 }, { x: 6.5, z: 15.8 },
        { x: 15.5, z: 8.4 }, { x: 19.5, z: -3.0 }, { x: 23.5, z: -13.5 },
      ],
      24,
    ],
    [
      'VIND-HR03', 'HR-OB-NW', 'West Overburden Strip to NW Dump', 'Overburden',
      [
        { x: -22.2, z: 5.5 }, { x: -25.4, z: -2.0 }, { x: -26.2, z: -10.5 }, { x: -24.5, z: -18.5 },
      ],
      28,
    ],
  ] as const;

  for (const r of roads) {
    const geoPts = r[4].map((p) => ({ x: p.x, z: p.z, lat: toLat(p.z), lng: toLng(p.x) }));
    insertRoad.run(r[0], 'MINE-01', r[1], r[2], r[3], JSON.stringify(geoPts), r[5], 'Provisional Model', now, now);
  }
}

export function logActivity(params: {
  mineId?: string | null;
  userId?: string | null;
  userEmail: string;
  designation: string;
  action: string;
  details: string;
}): void {
  db.prepare(`
    INSERT INTO activity_logs (id, mine_id, user_id, user_email, designation, action, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `LOG-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    params.mineId ?? null,
    params.userId ?? null,
    params.userEmail,
    params.designation,
    params.action,
    params.details,
    new Date().toISOString()
  );
}
