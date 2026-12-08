import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { eq } from 'drizzle-orm';
import {
  activityLogs,
  db,
  equipment,
  haulRoads,
  iotDevices,
  mines,
  rfidTags,
  zones,
} from './index.ts';

export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

let seedPromise: Promise<void> | null = null;

/**
 * Lazy, idempotent mine configuration seeder.
 * - Runs on first API request (never blocks server boot).
 * - Preserves existing records and NEVER modifies or resets users or system_ownership.
 */
export async function ensureDatabaseInitialized(): Promise<void> {
  if (!seedPromise) {
    seedPromise = (async () => {
      await seedBharathiCementPrimaryMine();
      await seedVindhyaMultiMineralMine();
    })().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

async function seedBharathiCementPrimaryMine(): Promise<void> {
  const existing = await db.select({ id: mines.id }).from(mines).where(eq(mines.id, 'MINE-BCCPL')).limit(1);
  if (existing.length > 0) return;

  const now = new Date().toISOString();
  const mineId = 'MINE-BCCPL';
  const baseLat = 14.5869;
  const baseLng = 78.5798;

  await db
    .insert(mines)
    .values({
      id: mineId,
      name: 'Bharathi Cement Limestone Mine',
      location: 'Kamalapuram / Yerraguntla Region, YSR Kadapa, Andhra Pradesh (Provisional Reference)',
      lat: baseLat,
      lng: baseLng,
      crs: 'EPSG:32644',
      boundaryJson: '[]',
      materialsJson: JSON.stringify(['Limestone', 'High-Grade Limestone', 'Overburden']),
      plannedMineralT: 6200,
      plannedObT: 2400,
      crusherCapTph: 1200,
      rfidDedupSec: 120,
      idleThresholdSec: 300,
      crusherQueueAlert: 2,
      loadingQueueAlert: 2,
      gpsTimeoutSec: 180,
      terrainMode: 'provisional',
      terrainStatus: 'Provisional Model',
      terrainSourceLabel: 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Awaiting DEM / Survey Upload)',
      terrainUploadedAt: null,
      demManifestKey: null,
      isDefault: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  const toLat = (z: number) => Number((baseLat - (z * 12) / 111320).toFixed(6));
  const toLng = (x: number) =>
    Number((baseLng + (x * 12) / (111320 * Math.cos((baseLat * Math.PI) / 180))).toFixed(6));

  const bccplZones = [
    ['BCCPL-LZ01', 'LZ-01', 'East Limestone Bench Face B2 (Provisional)', 'Loading', 'Bench B2 (194 mRL)', 'Limestone', 'EX-01', 8.5, 0.0, 12.0, 95],
    ['BCCPL-LZ02', 'LZ-02', 'Central Deep Limestone Floor B3 (Provisional)', 'Loading', 'Bench B3 (182 mRL)', 'High-Grade Limestone', 'EX-02', -7.5, -2.5, 3.0, 90],
    ['BCCPL-LZ03', 'LZ-03', 'West Overburden Stripping Cut B1 (Provisional)', 'Loading', 'Bench B1 (206 mRL)', 'Overburden', 'EX-03', -23.0, 3.2, 7.5, 100],
    ['BCCPL-LZ04', 'LZ-04', 'South Limestone Surge Reclaim Pad (Provisional)', 'Loading', 'Surface (216 mRL)', 'Limestone', 'LD-01', 18.0, 5.8, 16.5, 85],
    ['BCCPL-CR01', 'CR-01', 'Primary Limestone Crusher Hopper (Provisional)', 'Crusher', 'Surface (218 mRL)', 'Limestone', null, 28.0, 6.2, -14.0, 115],
    ['BCCPL-OB01', 'OB-DUMP-01', 'Northwest Overburden Spoil Dump (Provisional)', 'Dumping', 'Surface (220 mRL)', 'Overburden', null, -27.5, 6.6, -18.0, 130],
    ['BCCPL-RZ01', 'RZ-BLAST-01', 'North Bench Blasting Buffer (Provisional)', 'Restricted', 'Bench B1 (206 mRL)', 'Overburden', null, -2.0, 3.0, -19.5, 125],
  ] as const;

  await db
    .insert(zones)
    .values(
      bccplZones.map((z) => ({
        id: z[0],
        mineId,
        code: z[1],
        name: z[2],
        zoneType: z[3],
        benchLevel: z[4],
        materialType: z[5],
        assignedExcavatorCode: z[6],
        posX: z[7],
        posY: z[8],
        posZ: z[9],
        lat: toLat(z[9]),
        lng: toLng(z[7]),
        radiusM: z[10],
        polygonJson: '[]',
        active: true,
        zoneStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoNothing();

  const bccplRoads = [
    [
      'BCCPL-HR01',
      'HR-LIM-EAST',
      'East Bench B2 Switchback to Crusher',
      'Mineral',
      [
        { x: 8.5, z: 12.0 },
        { x: 14.2, z: 10.4 },
        { x: 18.8, z: 4.5 },
        { x: 21.5, z: -3.2 },
        { x: 25.0, z: -9.5 },
        { x: 28.0, z: -14.0 },
      ],
      28,
    ],
    [
      'BCCPL-HR02',
      'HR-LIM-DEEP',
      'Deep Sump B3 Ramp to Crusher',
      'Mineral',
      [
        { x: -7.5, z: 3.0 },
        { x: -1.5, z: 9.8 },
        { x: 8.5, z: 12.0 },
        { x: 15.6, z: 9.2 },
        { x: 20.4, z: 1.5 },
        { x: 24.4, z: -8.0 },
        { x: 28.0, z: -14.0 },
      ],
      26,
    ],
    [
      'BCCPL-HR03',
      'HR-OB-WEST',
      'West Bench B1 Overburden Haul Corridor',
      'Overburden',
      [
        { x: -23.0, z: 7.5 },
        { x: -26.2, z: 1.5 },
        { x: -28.0, z: -6.8 },
        { x: -27.5, z: -18.0 },
      ],
      30,
    ],
  ] as const;

  await db
    .insert(haulRoads)
    .values(
      bccplRoads.map((r) => ({
        id: r[0],
        mineId,
        code: r[1],
        name: r[2],
        materialStream: r[3],
        waypointsJson: JSON.stringify(r[4].map((p) => ({ x: p.x, z: p.z, lat: toLat(p.z), lng: toLng(p.x) }))),
        corridorWidthM: r[5],
        sourceStatus: 'Provisional Model',
        active: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoNothing();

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

  await db
    .insert(equipment)
    .values(
      bccplFleet.map((eqRow) => ({
        id: `EQ-BCCPL-${eqRow[0]}`,
        mineId,
        code: eqRow[0],
        category: eqRow[1],
        model: eqRow[2],
        materialType: eqRow[3],
        capacityTonnes: eqRow[4],
        minPayloadTonnes: eqRow[5],
        maxPayloadTonnes: eqRow[6],
        assignedLoadingZoneCode: eqRow[7],
        assignedDumpZoneCode: eqRow[8],
        rfidTagUid: eqRow[9],
        active: true,
        operationalStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoNothing();

  const bccplTags = bccplFleet
    .filter((e) => e[9])
    .map((e) => ({
      uid: e[9]!,
      mineId,
      equipmentCode: e[0],
      assignedAt: now,
      notes: `Bharathi Cement fleet RFID tag (${e[0]})`,
    }));
  if (bccplTags.length > 0) {
    await db.insert(rfidTags).values(bccplTags).onConflictDoNothing();
  }

  const bccplDevices = [
    ['DEV-BCCPL-01', 'BCCPL-ESP32-NODE01', 'ESP32 Direct Wi-Fi Multi-Sensor Node (DT-201)', 'esp32_wifi_node', 'Direct Wi-Fi HTTPS POST (JSON)', 'wifi_https', 'DT-201', 'CR-01', 2280.0, false, '{"gps":true,"rfid":true,"ir":true,"loadCell":true}'],
    ['DEV-BCCPL-02', 'BCCPL-RFID-CR01', 'Crusher Weighbridge RFID Reader (RC522)', 'rfid_reader', 'ESP32 Wi-Fi HTTPS (MFRC522)', 'wifi_https', null, 'CR-01', 1.0, false, '{"gps":false,"rfid":true,"ir":true,"loadCell":false}'],
    ['DEV-BCCPL-03', 'BCCPL-IR-LZ01', 'Loading Face & Crusher IR Detection Node', 'ir_sensor', 'ESP32 Wi-Fi HTTPS (GPIO IR)', 'wifi_https', null, 'LZ-01', 1.0, false, '{"gps":false,"rfid":false,"ir":true,"loadCell":false}'],
    ['DEV-BCCPL-04', 'BCCPL-HX711-DT201', 'HX711 24-bit Load Cell Weighbridge Node', 'load_cell_hx711', 'ESP32 Wi-Fi HTTPS (HX711)', 'wifi_https', 'DT-201', 'CR-01', 2280.0, true, '{"gps":false,"rfid":true,"ir":false,"loadCell":true}'],
    ['DEV-BCCPL-05', 'BCCPL-GPS-DT201', 'NEO-6M / U-Blox GPS Truck Tracker', 'gps_module', 'ESP32 Wi-Fi HTTPS (UART NMEA)', 'wifi_https', 'DT-201', null, 1.0, false, '{"gps":true,"rfid":false,"ir":false,"loadCell":false}'],
  ] as const;

  await db
    .insert(iotDevices)
    .values(
      bccplDevices.map((d) => ({
        id: d[0],
        mineId,
        deviceCode: d[1],
        name: d[2],
        deviceType: d[3],
        protocol: d[4],
        transport: d[5],
        assignedEquipmentCode: d[6],
        assignedZoneCode: d[7],
        calibrationFactor: d[8],
        tareOffset: 0,
        calibrationRequired: d[9],
        sensorCapabilitiesJson: d[10],
        lastSensorStatusJson: '{}',
        revoked: false,
        packetCount: 0,
        createdAt: now,
      }))
    )
    .onConflictDoNothing();
}

async function seedVindhyaMultiMineralMine(): Promise<void> {
  const existing = await db.select({ id: mines.id }).from(mines).where(eq(mines.id, 'MINE-01')).limit(1);
  if (existing.length > 0) return;

  const now = new Date().toISOString();
  const mineId = 'MINE-01';
  const baseLat = 15.1618;
  const baseLng = 76.9214;

  await db
    .insert(mines)
    .values({
      id: mineId,
      name: 'Vindhya Multi-Mineral Open-Cast Pit',
      location: 'Ballari Limestone & Iron Ore Belt, Karnataka (Provisional Reference)',
      lat: baseLat,
      lng: baseLng,
      crs: 'EPSG:32643',
      boundaryJson: '[]',
      materialsJson: JSON.stringify(['Limestone', 'Overburden', 'Iron Ore', 'Coal']),
      plannedMineralT: 5400,
      plannedObT: 2200,
      crusherCapTph: 1050,
      rfidDedupSec: 120,
      idleThresholdSec: 300,
      crusherQueueAlert: 2,
      loadingQueueAlert: 2,
      gpsTimeoutSec: 180,
      terrainMode: 'provisional',
      terrainStatus: 'Provisional Model',
      terrainSourceLabel: 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Multi-Mineral Pit)',
      terrainUploadedAt: null,
      demManifestKey: null,
      isDefault: false,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  const toLat = (z: number) => Number((baseLat - (z * 12) / 111320).toFixed(6));
  const toLng = (x: number) =>
    Number((baseLng + (x * 12) / (111320 * Math.cos((baseLat * Math.PI) / 180))).toFixed(6));

  const defaultZones = [
    ['Z-LZ01', 'LZ-01', 'South Limestone Face B2', 'Loading', 'Bench B2 (488 mRL)', 'Limestone', 'EX-01', -4.0, 0.2, 14.2, 95],
    ['Z-LZ02', 'LZ-02', 'Deep High-Grade Ore Sump B3', 'Loading', 'Bench B3 (474 mRL)', 'Iron Ore', 'EX-02', -9.2, -2.6, 4.5, 90],
    ['Z-LZ03', 'LZ-03', 'West Overburden Strip B1', 'Loading', 'Bench B1 (502 mRL)', 'Overburden', 'EX-03', -22.2, 3.2, 5.5, 100],
    ['Z-LZ04', 'LZ-04', 'East Stockpile Reclaim Bay', 'Loading', 'Surface (512 mRL)', 'Limestone', 'LD-01', 15.5, 6.0, 12.0, 80],
    ['Z-CR01', 'CR-01', 'Primary Jaw Crusher Station', 'Crusher', 'Surface (514 mRL)', 'Limestone', null, 23.5, 6.0, -13.5, 110],
    ['Z-OB01', 'OB-DUMP-01', 'Northwest OB Spoil Dump', 'Dumping', 'Surface (516 mRL)', 'Overburden', null, -24.5, 6.2, -18.5, 130],
    ['Z-RZ01', 'RZ-BLAST-01', 'North Bench Blasting Exclusion Zone', 'Restricted', 'Bench B1 (502 mRL)', 'Overburden', null, -4.5, 3.2, -17.0, 120],
  ] as const;

  await db
    .insert(zones)
    .values(
      defaultZones.map((z) => ({
        id: z[0],
        mineId,
        code: z[1],
        name: z[2],
        zoneType: z[3],
        benchLevel: z[4],
        materialType: z[5],
        assignedExcavatorCode: z[6],
        posX: z[7],
        posY: z[8],
        posZ: z[9],
        lat: toLat(z[9]),
        lng: toLng(z[7]),
        radiusM: z[10],
        polygonJson: '[]',
        active: true,
        zoneStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoNothing();

  const roads = [
    [
      'VIND-HR01',
      'HR-MIN-SOUTH',
      'South Bench B2 Ramp to Crusher',
      'Mineral',
      [
        { x: -4.0, z: 14.2 },
        { x: 6.5, z: 15.8 },
        { x: 14.8, z: 9.2 },
        { x: 18.6, z: -1.5 },
        { x: 21.5, z: -8.8 },
        { x: 23.5, z: -13.5 },
      ],
      26,
    ],
    [
      'VIND-HR02',
      'HR-ORE-DEEP',
      'Deep Iron Ore Sump B3 Spiral Ramp',
      'Mineral',
      [
        { x: -9.2, z: 4.5 },
        { x: -4.8, z: 11.4 },
        { x: 6.5, z: 15.8 },
        { x: 15.5, z: 8.4 },
        { x: 19.5, z: -3.0 },
        { x: 23.5, z: -13.5 },
      ],
      24,
    ],
    [
      'VIND-HR03',
      'HR-OB-NW',
      'West Overburden Strip to NW Dump',
      'Overburden',
      [
        { x: -22.2, z: 5.5 },
        { x: -25.4, z: -2.0 },
        { x: -26.2, z: -10.5 },
        { x: -24.5, z: -18.5 },
      ],
      28,
    ],
  ] as const;

  await db
    .insert(haulRoads)
    .values(
      roads.map((r) => ({
        id: r[0],
        mineId,
        code: r[1],
        name: r[2],
        materialStream: r[3],
        waypointsJson: JSON.stringify(r[4].map((p) => ({ x: p.x, z: p.z, lat: toLat(p.z), lng: toLng(p.x) }))),
        corridorWidthM: r[5],
        sourceStatus: 'Provisional Model',
        active: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoNothing();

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

  await db
    .insert(equipment)
    .values(
      defaultEquipment.map((eqRow) => ({
        id: `EQ-${eqRow[0]}`,
        mineId,
        code: eqRow[0],
        category: eqRow[1],
        model: eqRow[2],
        materialType: eqRow[3],
        capacityTonnes: eqRow[4],
        minPayloadTonnes: eqRow[5],
        maxPayloadTonnes: eqRow[6],
        assignedLoadingZoneCode: eqRow[7],
        assignedDumpZoneCode: eqRow[8],
        rfidTagUid: eqRow[9],
        active: true,
        operationalStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      }))
    )
    .onConflictDoNothing();

  const tags = defaultEquipment
    .filter((e) => e[9])
    .map((e) => ({
      uid: e[9]!,
      mineId,
      equipmentCode: e[0],
      assignedAt: now,
      notes: `Factory tag mapped to ${e[0]}`,
    }));
  if (tags.length > 0) {
    await db.insert(rfidTags).values(tags).onConflictDoNothing();
  }

  const defaultDevices = [
    ['DEV-01', 'ESP32-VIND-NODE01', 'ESP32 Direct Wi-Fi Multi-Sensor Node (DT-101)', 'esp32_wifi_node', 'Direct Wi-Fi HTTPS POST (JSON)', 'wifi_https', 'DT-101', 'CR-01', 2280.0, false, '{"gps":true,"rfid":true,"ir":true,"loadCell":true}'],
    ['DEV-02', 'ESP32-RFID-CR01', 'RFID Checkpoint Reader (RC522)', 'rfid_reader', 'ESP32 Wi-Fi HTTPS (MFRC522)', 'wifi_https', null, 'CR-01', 1.0, false, '{"gps":false,"rfid":true,"ir":true,"loadCell":false}'],
    ['DEV-03', 'ESP32-IR-QUEUE01', 'IR Presence Sensor (Crusher Queue)', 'ir_sensor', 'ESP32 Wi-Fi HTTPS (GPIO IR)', 'wifi_https', null, 'CR-01', 1.0, false, '{"gps":false,"rfid":false,"ir":true,"loadCell":false}'],
    ['DEV-04', 'ESP32-HX711-DT101', 'HX711 24-bit Load Cell Amplifier', 'load_cell_hx711', 'ESP32 Wi-Fi HTTPS (HX711)', 'wifi_https', 'DT-101', null, 2280.0, true, '{"gps":false,"rfid":false,"ir":false,"loadCell":true}'],
    ['DEV-05', 'ESP32-GPS-DT101', 'NEO-6M / U-Blox GPS Tracker Module', 'gps_module', 'ESP32 Wi-Fi HTTPS (UART NMEA)', 'wifi_https', 'DT-101', null, 1.0, false, '{"gps":true,"rfid":false,"ir":false,"loadCell":false}'],
  ] as const;

  await db
    .insert(iotDevices)
    .values(
      defaultDevices.map((d) => ({
        id: d[0],
        mineId,
        deviceCode: d[1],
        name: d[2],
        deviceType: d[3],
        protocol: d[4],
        transport: d[5],
        assignedEquipmentCode: d[6],
        assignedZoneCode: d[7],
        calibrationFactor: d[8],
        tareOffset: 0,
        calibrationRequired: d[9],
        sensorCapabilitiesJson: d[10],
        lastSensorStatusJson: '{}',
        revoked: false,
        packetCount: 0,
        createdAt: now,
      }))
    )
    .onConflictDoNothing();
}

export async function logActivity(params: {
  mineId?: string | null;
  userId?: string | null;
  userEmail: string;
  designation: string;
  action: string;
  details: string;
}): Promise<void> {
  await db.insert(activityLogs).values({
    id: `LOG-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    mineId: params.mineId ?? null,
    userId: params.userId ?? null,
    userEmail: params.userEmail,
    designation: params.designation,
    action: params.action,
    details: params.details,
    createdAt: new Date().toISOString(),
  });
}
