import crypto from 'crypto';
import { and, desc, eq } from 'drizzle-orm';
import {
  db,
  equipment,
  gpsRecords,
  iotDevices,
  irDetections,
  mines,
  payloadRecords,
  rfidEvents,
  rfidTags,
  sensorPackets,
  trips,
  zones,
} from '../src/db/index.ts';
import { broadcastMineTelemetry } from './sse.ts';

export const HEARTBEAT_CONNECTED_MS = 35_000;
export const HEARTBEAT_OFFLINE_MS = 90_000;

export type DeviceLiveState =
  | 'Connected'
  | 'Device Offline'
  | 'Data Not Received'
  | 'Calibration Required'
  | 'Fault Detected'
  | 'Revoked';

export function computeDeviceStatus(row: {
  lastHeartbeatAt: string | null;
  faultMessage: string | null;
  calibrationRequired: boolean;
  revoked?: boolean;
}): DeviceLiveState {
  if (row.revoked) return 'Revoked';
  if (row.faultMessage) return 'Fault Detected';
  if (!row.lastHeartbeatAt) return 'Device Offline';
  const elapsed = Date.now() - new Date(row.lastHeartbeatAt).getTime();
  if (elapsed > HEARTBEAT_OFFLINE_MS) return 'Device Offline';
  if (elapsed > HEARTBEAT_CONNECTED_MS) return 'Data Not Received';
  if (row.calibrationRequired) return 'Calibration Required';
  return 'Connected';
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface TelemetryIngestResult {
  accepted: boolean;
  status: number;
  packetId: string;
  receivedAt: string;
  error?: string;
  summary?: {
    mineId: string;
    deviceId: string;
    equipmentCode: string | null;
    gpsRecorded: boolean;
    rfidRecorded: boolean;
    rfidDuplicate: boolean;
    tripCompleted: boolean;
    irRecorded: boolean;
    payloadRecorded: boolean;
    payloadTonnes: number | null;
    payloadFlag: string | null;
    geofenceAlert: string | null;
  };
}

/**
 * Unified telemetry processor for both:
 * 1. Direct ESP32 Wi-Fi Combined JSON:
 *    {
 *      deviceId, mineId, equipmentId, locationId, timestamp,
 *      sensors: {
 *        gps?: { connected?: boolean, lat, lng, speedKmh?, headingDeg?, satellites? },
 *        rfid?: { connected?: boolean, tagId },
 *        ir?: { connected?: boolean, detected, distanceCm? },
 *        loadCell?: { connected?: boolean, raw?, weightKg?, tonnes? }
 *      }
 *    }
 * 2. Legacy flat single-sensor packets:
 *    { deviceId, mineId, sensorType, rfidUid?, locationId?, payloadTonnes?, lat?, lng?, proximityDetected?, ... }
 */
export async function processTelemetryPacket(params: {
  body: Record<string, unknown>;
  device: typeof iotDevices.$inferSelect | null;
  source: 'hardware' | 'simulator_test';
}): Promise<TelemetryIngestResult> {
  const { body, device, source } = params;
  const now = new Date().toISOString();
  const deviceCode = String(body.deviceId || device?.deviceCode || '').trim().toUpperCase().slice(0, 64);
  const mineId = String(body.mineId || device?.mineId || 'MINE-BCCPL').trim();
  const transport = String(body.transport || (source === 'simulator_test' ? 'simulator_api' : 'wifi_https')).trim();
  const pktId = `PKT-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;

  if (!deviceCode) {
    await db.insert(sensorPackets).values({
      id: pktId,
      mineId,
      deviceCode: 'UNKNOWN',
      sensorType: 'unknown',
      transport,
      source,
      payloadJson: JSON.stringify(body),
      valid: false,
      validationMessage: 'Missing deviceId string',
      receivedAt: now,
    });
    return { accepted: false, status: 422, packetId: pktId, receivedAt: now, error: 'Missing deviceId string' };
  }

  // Verify mine exists
  const mineRows = await db.select().from(mines).where(eq(mines.id, mineId)).limit(1);
  const mineRow = mineRows[0];
  if (!mineRow) {
    await db.insert(sensorPackets).values({
      id: pktId,
      mineId,
      deviceCode,
      sensorType: 'unknown',
      transport,
      source,
      payloadJson: JSON.stringify(body),
      valid: false,
      validationMessage: `Unknown mineId "${mineId}"`,
      receivedAt: now,
    });
    return { accepted: false, status: 404, packetId: pktId, receivedAt: now, error: `Unknown mineId "${mineId}"` };
  }

  // Normalize flat legacy payloads into the unified `sensors` structure
  const rawSensors =
    body.sensors && typeof body.sensors === 'object' && !Array.isArray(body.sensors)
      ? (body.sensors as Record<string, any>)
      : null;

  const flatType = typeof body.sensorType === 'string' ? body.sensorType.trim() : '';
  const sensorsObj: Record<string, any> = rawSensors ? { ...rawSensors } : {};

  if (!rawSensors) {
    if (flatType === 'gps' || (typeof body.lat === 'number' && typeof body.lng === 'number')) {
      sensorsObj.gps = {
        connected: true,
        lat: body.lat,
        lng: body.lng,
        speedKmh: body.speedKmh ?? 0,
        headingDeg: body.headingDeg ?? null,
        satellites: body.satellites ?? null,
      };
    }
    if (flatType === 'rfid' || typeof body.rfidUid === 'string') {
      sensorsObj.rfid = { connected: true, tagId: body.rfidUid };
    }
    if (flatType === 'proximity' || flatType === 'ir' || typeof body.proximityDetected === 'boolean') {
      sensorsObj.ir = {
        connected: true,
        detected: Boolean(body.proximityDetected ?? body.irDetected),
        distanceCm: typeof body.distanceCm === 'number' ? body.distanceCm : null,
      };
    }
    if (
      flatType === 'load_cell' ||
      typeof body.payloadTonnes === 'number' ||
      typeof body.weightKg === 'number' ||
      typeof body.rawReading === 'number'
    ) {
      sensorsObj.loadCell = {
        connected: true,
        tonnes: body.payloadTonnes,
        weightKg: body.weightKg,
        raw: body.rawReading,
      };
    }
  }

  const detectedTypes: string[] = [];
  if (sensorsObj.gps) detectedTypes.push('gps');
  if (sensorsObj.rfid) detectedTypes.push('rfid');
  if (sensorsObj.ir) detectedTypes.push('ir');
  if (sensorsObj.loadCell) detectedTypes.push('load_cell');
  const sensorTypeLabel =
    detectedTypes.length > 1
      ? 'combined'
      : detectedTypes[0] || flatType || 'heartbeat';

  // Validate numeric bounds strictly before persisting
  const validationErrors: string[] = [];

  if (sensorsObj.gps && sensorsObj.gps.connected !== false && (sensorsObj.gps.lat !== undefined || sensorsObj.gps.lng !== undefined)) {
    const lat = Number(sensorsObj.gps.lat);
    const lng = Number(sensorsObj.gps.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      validationErrors.push('GPS coordinates must be valid finite lat (-90..90) and lng (-180..180).');
    }
  }

  if (sensorsObj.loadCell && sensorsObj.loadCell.connected !== false) {
    const t = sensorsObj.loadCell.tonnes;
    const kg = sensorsObj.loadCell.weightKg;
    if (t !== undefined && (!Number.isFinite(Number(t)) || Number(t) < 0 || Number(t) > 400)) {
      validationErrors.push('loadCell.tonnes must be between 0 and 400.');
    }
    if (kg !== undefined && (!Number.isFinite(Number(kg)) || Number(kg) < 0 || Number(kg) > 400_000)) {
      validationErrors.push('loadCell.weightKg must be between 0 and 400000.');
    }
  }

  if (validationErrors.length > 0) {
    const errMsg = validationErrors.join(' ');
    await db.insert(sensorPackets).values({
      id: pktId,
      mineId,
      deviceCode,
      sensorType: sensorTypeLabel,
      transport,
      source,
      payloadJson: JSON.stringify(body),
      valid: false,
      validationMessage: errMsg,
      receivedAt: now,
    });
    if (device) {
      await db.update(iotDevices).set({ lastError: errMsg }).where(eq(iotDevices.id, device.id));
    }
    return { accepted: false, status: 422, packetId: pktId, receivedAt: now, error: errMsg };
  }

  // Persist raw validated packet record
  await db.insert(sensorPackets).values({
    id: pktId,
    mineId,
    deviceCode,
    sensorType: sensorTypeLabel,
    transport,
    source,
    payloadJson: JSON.stringify(body),
    valid: true,
    validationMessage: 'Validated and persisted to Cloud SQL',
    receivedAt: now,
  });

  // Track real per-sensor availability reported by this ESP32 node
  const sensorAvailability: Record<string, string> = {};
  if (sensorsObj.gps !== undefined) {
    sensorAvailability.gps =
      sensorsObj.gps.connected === false || sensorsObj.gps.lat === undefined
        ? 'GPS Not Connected'
        : 'Connected';
  }
  if (sensorsObj.rfid !== undefined) {
    sensorAvailability.rfid = sensorsObj.rfid.connected === false ? 'Sensor Not Connected' : 'Connected';
  }
  if (sensorsObj.ir !== undefined) {
    sensorAvailability.ir = sensorsObj.ir.connected === false ? 'Sensor Not Connected' : 'Connected';
  }
  if (sensorsObj.loadCell !== undefined) {
    sensorAvailability.loadCell =
      sensorsObj.loadCell.connected === false ? 'Sensor Not Connected' : 'Connected';
  }

  // Update device heartbeat & availability
  if (device) {
    await db
      .update(iotDevices)
      .set({
        lastHeartbeatAt: now,
        lastError: null,
        faultMessage: null,
        packetCount: device.packetCount + 1,
        lastSensorStatusJson: JSON.stringify(sensorAvailability),
      })
      .where(eq(iotDevices.id, device.id));
  } else {
    const existingDevs = await db
      .select()
      .from(iotDevices)
      .where(eq(iotDevices.deviceCode, deviceCode))
      .limit(1);
    if (existingDevs[0]) {
      await db
        .update(iotDevices)
        .set({
          lastHeartbeatAt: now,
          lastError: null,
          faultMessage: null,
          packetCount: existingDevs[0].packetCount + 1,
          lastSensorStatusJson: JSON.stringify(sensorAvailability),
        })
        .where(eq(iotDevices.id, existingDevs[0].id));
    }
  }

  // Resolve RFID UID & Equipment Code
  const rfidUid =
    typeof sensorsObj.rfid?.tagId === 'string' && sensorsObj.rfid.tagId.trim()
      ? sensorsObj.rfid.tagId.trim().toUpperCase()
      : undefined;

  const locationId =
    typeof body.locationId === 'string' && body.locationId.trim()
      ? body.locationId.trim().toUpperCase()
      : device?.assignedZoneCode || undefined;

  let equipmentCode: string | null =
    typeof body.equipmentId === 'string' && body.equipmentId.trim()
      ? body.equipmentId.trim().toUpperCase()
      : typeof body.equipmentCode === 'string' && body.equipmentCode.trim()
        ? body.equipmentCode.trim().toUpperCase()
        : device?.assignedEquipmentCode || null;

  if (!equipmentCode && rfidUid) {
    const tagMatch = await db
      .select()
      .from(rfidTags)
      .where(and(eq(rfidTags.uid, rfidUid), eq(rfidTags.mineId, mineId)))
      .limit(1);
    if (tagMatch[0]) {
      equipmentCode = tagMatch[0].equipmentCode;
    } else {
      const anyTag = await db.select().from(rfidTags).where(eq(rfidTags.uid, rfidUid)).limit(1);
      if (anyTag[0]) equipmentCode = anyTag[0].equipmentCode;
    }
  }

  const eqRow = equipmentCode
    ? (
        await db
          .select()
          .from(equipment)
          .where(and(eq(equipment.mineId, mineId), eq(equipment.code, equipmentCode)))
          .limit(1)
      )[0]
    : undefined;

  let gpsRecorded = false;
  let rfidRecorded = false;
  let rfidDuplicate = false;
  let tripCompleted = false;
  let irRecorded = false;
  let payloadRecorded = false;
  let computedPayloadTonnes: number | null = null;
  let payloadFlag: string | null = null;
  let geofenceAlert: string | null = null;

  const sseDelta: Record<string, unknown> = {
    mineId,
    deviceId: deviceCode,
    equipmentCode,
    locationId: locationId ?? null,
    source,
    receivedAt: now,
    sensorAvailability,
  };

  // ---- 1. HX711 LOAD CELL PROCESSING ----
  if (sensorsObj.loadCell && sensorsObj.loadCell.connected !== false) {
    const rawVal =
      typeof sensorsObj.loadCell.raw === 'number' && Number.isFinite(sensorsObj.loadCell.raw)
        ? sensorsObj.loadCell.raw
        : null;
    const calFactor = device?.calibrationFactor && device.calibrationFactor > 0 ? device.calibrationFactor : 2280.0;
    const tareOffset = device?.tareOffset ?? 0;

    let weightKg: number | null =
      typeof sensorsObj.loadCell.weightKg === 'number' && Number.isFinite(sensorsObj.loadCell.weightKg)
        ? Math.max(0, sensorsObj.loadCell.weightKg)
        : null;
    let tonnes: number | null =
      typeof sensorsObj.loadCell.tonnes === 'number' && Number.isFinite(sensorsObj.loadCell.tonnes)
        ? Math.max(0, sensorsObj.loadCell.tonnes)
        : null;

    if (weightKg === null && tonnes !== null) {
      weightKg = Number((tonnes * 1000).toFixed(2));
    } else if (weightKg === null && rawVal !== null) {
      weightKg = Math.max(0, Number(((rawVal - tareOffset) / calFactor).toFixed(2)));
    }
    if (tonnes === null && weightKg !== null) {
      tonnes = Number((weightKg / 1000).toFixed(3));
    }

    if (tonnes !== null && Number.isFinite(tonnes)) {
      const resolvedEq = equipmentCode || 'UNASSIGNED';
      const ratedCap = eqRow?.capacityTonnes ?? 55;
      const minP = eqRow?.minPayloadTonnes ?? ratedCap * 0.78;
      const maxP = eqRow?.maxPayloadTonnes ?? ratedCap * 1.05;
      const flag = tonnes < minP ? 'Underloaded' : tonnes > maxP ? 'Overloaded' : 'Normal';

      const payId = `PAY-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      await db.insert(payloadRecords).values({
        id: payId,
        mineId,
        equipmentCode: resolvedEq,
        rfidUid: rfidUid ?? null,
        deviceId: deviceCode,
        rawReading: rawVal,
        payloadKg: weightKg,
        payloadTonnes: tonnes,
        ratedCapacityTonnes: ratedCap,
        statusFlag: flag,
        tripId: null,
        source,
        recordedAt: now,
      });

      if (device && device.calibrationRequired) {
        await db.update(iotDevices).set({ calibrationRequired: false }).where(eq(iotDevices.id, device.id));
      }

      payloadRecorded = true;
      computedPayloadTonnes = tonnes;
      payloadFlag = flag;
      sseDelta.payload = {
        id: payId,
        equipmentCode: resolvedEq,
        rawReading: rawVal,
        payloadKg: weightKg,
        payloadTonnes: tonnes,
        ratedCapacityTonnes: ratedCap,
        statusFlag: flag,
        recordedAt: now,
      };
    }
  }

  // ---- 2. RFID CHECKPOINT & VERIFIED TRIP PROCESSING ----
  if (rfidUid && sensorsObj.rfid?.connected !== false) {
    const resolvedEq = equipmentCode ?? `UNMAPPED-${rfidUid.slice(-5)}`;
    const zoneCode = locationId || eqRow?.assignedDumpZoneCode || 'CR-01';
    const materialType = eqRow?.materialType || 'Limestone';
    const dedupSec = mineRow.rfidDedupSec ?? 120;

    // Resolve zone type from database
    const zoneRows = await db
      .select()
      .from(zones)
      .where(and(eq(zones.mineId, mineId), eq(zones.code, zoneCode)))
      .limit(1);
    const zoneType = zoneRows[0]?.zoneType;
    const isDumpPoint =
      zoneType === 'Crusher' ||
      zoneType === 'Dumping' ||
      zoneCode.startsWith('CR') ||
      zoneCode.includes('DUMP');
    const eventType = isDumpPoint ? 'Dump Checkpoint' : 'Loading Checkpoint';

    // Duplicate prevention window
    const recentSame = await db
      .select()
      .from(rfidEvents)
      .where(
        and(
          eq(rfidEvents.mineId, mineId),
          eq(rfidEvents.rfidUid, rfidUid),
          eq(rfidEvents.zoneCode, zoneCode),
          eq(rfidEvents.isDuplicate, false)
        )
      )
      .orderBy(desc(rfidEvents.recordedAt))
      .limit(1);

    const isDuplicate =
      Boolean(recentSame[0]) &&
      Date.now() - new Date(recentSame[0].recordedAt).getTime() < dedupSec * 1000;

    const evId = `RFID-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    await db.insert(rfidEvents).values({
      id: evId,
      mineId,
      equipmentCode: resolvedEq,
      rfidUid,
      readerId: deviceCode,
      zoneCode,
      eventType,
      materialType,
      isDuplicate,
      isCorrected: false,
      correctionNote: null,
      correctedBy: null,
      source,
      recordedAt: now,
    });

    rfidRecorded = true;
    rfidDuplicate = isDuplicate;
    sseDelta.rfid = {
      id: evId,
      equipmentCode: resolvedEq,
      rfidUid,
      zoneCode,
      eventType,
      materialType,
      isDuplicate,
      recordedAt: now,
    };

    // VERIFIED TRIP RULE: Count a completed trip ONLY when a non-duplicate Dump Checkpoint
    // follows a verified Loading Checkpoint for the same truck after its last completed trip!
    if (!isDuplicate && isDumpPoint) {
      const lastLoading = await db
        .select()
        .from(rfidEvents)
        .where(
          and(
            eq(rfidEvents.mineId, mineId),
            eq(rfidEvents.equipmentCode, resolvedEq),
            eq(rfidEvents.eventType, 'Loading Checkpoint'),
            eq(rfidEvents.isDuplicate, false)
          )
        )
        .orderBy(desc(rfidEvents.recordedAt))
        .limit(1);

      const lastTrip = await db
        .select()
        .from(trips)
        .where(and(eq(trips.mineId, mineId), eq(trips.equipmentCode, resolvedEq)))
        .orderBy(desc(trips.completedAt))
        .limit(1);

      const loadEv = lastLoading[0];
      const hasUnconsumedLoad =
        loadEv &&
        (!lastTrip[0] || new Date(loadEv.recordedAt).getTime() > new Date(lastTrip[0].completedAt).getTime());

      if (hasUnconsumedLoad) {
        // Attach latest payload within last 15 minutes if not in this packet
        let tripPayload = computedPayloadTonnes;
        if (tripPayload === null) {
          const recentPay = await db
            .select()
            .from(payloadRecords)
            .where(and(eq(payloadRecords.mineId, mineId), eq(payloadRecords.equipmentCode, resolvedEq)))
            .orderBy(desc(payloadRecords.recordedAt))
            .limit(1);
          if (
            recentPay[0] &&
            Date.now() - new Date(recentPay[0].recordedAt).getTime() < 15 * 60_000
          ) {
            tripPayload = recentPay[0].payloadTonnes;
          }
        }

        const tripId = `TRIP-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
        await db.insert(trips).values({
          id: tripId,
          mineId,
          equipmentCode: resolvedEq,
          loadingZoneCode: loadEv.zoneCode,
          dumpingZoneCode: zoneCode,
          materialType,
          payloadTonnes: tripPayload,
          shiftName: 'Live Shift',
          source,
          startedAt: loadEv.recordedAt,
          completedAt: now,
        });
        tripCompleted = true;
        sseDelta.trip = {
          id: tripId,
          equipmentCode: resolvedEq,
          loadingZoneCode: loadEv.zoneCode,
          dumpingZoneCode: zoneCode,
          materialType,
          payloadTonnes: tripPayload,
          startedAt: loadEv.recordedAt,
          completedAt: now,
        };
      }
    }
  }

  // ---- 3. IR PRESENCE DETECTION (LOADING POINT & CRUSHER POINT) ----
  if (sensorsObj.ir && sensorsObj.ir.connected !== false && typeof sensorsObj.ir.detected === 'boolean') {
    const loc = locationId || 'CR-01';
    const pointRole =
      loc.startsWith('LZ') || loc.includes('LOAD')
        ? 'loading'
        : loc.startsWith('CR') || loc.includes('CRUSH')
          ? 'crusher'
          : 'checkpoint';
    const irId = `IR-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const distCm =
      typeof sensorsObj.ir.distanceCm === 'number' && Number.isFinite(sensorsObj.ir.distanceCm)
        ? sensorsObj.ir.distanceCm
        : null;

    await db.insert(irDetections).values({
      id: irId,
      mineId,
      deviceCode,
      equipmentCode,
      locationId: loc,
      pointRole,
      detected: Boolean(sensorsObj.ir.detected),
      distanceCm: distCm,
      source,
      recordedAt: now,
    });

    irRecorded = true;
    sseDelta.ir = {
      id: irId,
      deviceCode,
      locationId: loc,
      pointRole,
      detected: Boolean(sensorsObj.ir.detected),
      distanceCm: distCm,
      recordedAt: now,
    };
  }

  // ---- 4. GPS LOCATION & GEOFENCE EVALUATION ----
  if (
    sensorsObj.gps &&
    sensorsObj.gps.connected !== false &&
    typeof sensorsObj.gps.lat === 'number' &&
    typeof sensorsObj.gps.lng === 'number'
  ) {
    const lat = Number(sensorsObj.gps.lat);
    const lng = Number(sensorsObj.gps.lng);
    const speedKmh =
      typeof sensorsObj.gps.speedKmh === 'number' && Number.isFinite(sensorsObj.gps.speedKmh)
        ? Math.max(0, sensorsObj.gps.speedKmh)
        : 0;
    const headingDeg =
      typeof sensorsObj.gps.headingDeg === 'number' && Number.isFinite(sensorsObj.gps.headingDeg)
        ? sensorsObj.gps.headingDeg
        : null;
    const satellites =
      typeof sensorsObj.gps.satellites === 'number' && Number.isFinite(sensorsObj.gps.satellites)
        ? Math.max(0, Math.round(sensorsObj.gps.satellites))
        : null;

    const resolvedEq = equipmentCode || (mineId === 'MINE-BCCPL' ? 'DT-201' : 'DT-101');
    const mineZones = await db.select().from(zones).where(eq(zones.mineId, mineId));
    let matchedZone: string | null = null;

    for (const z of mineZones) {
      if (z.lat === null || z.lng === null) continue;
      const dist = haversineMeters(lat, lng, z.lat, z.lng);
      if (dist <= (z.radiusM || 90)) {
        matchedZone = z.code;
        if (z.zoneType === 'Restricted') {
          geofenceAlert = `Entered Restricted Zone ${z.code} (${z.name})`;
        }
        break;
      }
    }

    const gpsId = `GPS-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    await db.insert(gpsRecords).values({
      id: gpsId,
      mineId,
      equipmentCode: resolvedEq,
      deviceId: deviceCode,
      lat,
      lng,
      speedKmh,
      headingDeg,
      satellites,
      movementStatus: speedKmh > 1.5 ? 'Moving' : 'Stationary',
      geofenceZone: matchedZone,
      geofenceAlert,
      source,
      recordedAt: now,
    });

    gpsRecorded = true;
    sseDelta.gps = {
      id: gpsId,
      equipmentCode: resolvedEq,
      lat,
      lng,
      speedKmh,
      headingDeg,
      satellites,
      geofenceZone: matchedZone,
      geofenceAlert,
      recordedAt: now,
    };
  }

  // Broadcast real-time update to all live SSE dashboard subscribers for this mine
  broadcastMineTelemetry(mineId, 'telemetry', sseDelta);

  return {
    accepted: true,
    status: 201,
    packetId: pktId,
    receivedAt: now,
    summary: {
      mineId,
      deviceId: deviceCode,
      equipmentCode,
      gpsRecorded,
      rfidRecorded,
      rfidDuplicate,
      tripCompleted,
      irRecorded,
      payloadRecorded,
      payloadTonnes: computedPayloadTonnes,
      payloadFlag,
      geofenceAlert,
    },
  };
}
