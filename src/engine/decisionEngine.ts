import type {
  DecisionRecommendation,
  FleetStateSnapshot,
  GpsRecord,
  PayloadRecord,
  RfidEventRecord,
} from './types';

export interface TelemetryExtras {
  payloadRecords?: PayloadRecord[];
  gpsLatest?: GpsRecord[];
  rfidEvents?: RfidEventRecord[];
}

/**
 * Rule-Based Intelligent Decision Support Engine
 * Advisory-only: assists mine supervisors with operational observations, root reasons,
 * affected equipment, priority, and human-supervised recommendations.
 * Never claims automatic execution and strictly tags Demonstration Mode alerts.
 */
export function evaluateDecisionSupport(
  state: FleetStateSnapshot,
  extras: TelemetryExtras = {}
): DecisionRecommendation[] {
  const recommendations: DecisionRecommendation[] = [];
  const nowIso = state.lastUpdated;
  const { thresholds } = state;
  const isDemo = state.mode === 'demonstration';

  // SCENARIO A: Crusher Congestion
  const crusherQueuedTrucks = state.trucks.filter((t) => t.phase === 'queue_crusher');
  const crusherApproachingTrucks = state.trucks.filter(
    (t) => t.phase === 'to_destination' && t.destinationId === 'CR-01'
  );

  if (
    crusherQueuedTrucks.length >= thresholds.crusherQueueAlertCount ||
    (state.crusher.status !== 'Operational' && crusherQueuedTrucks.length >= 1)
  ) {
    recommendations.push({
      id: 'REC-A-CR01',
      scenarioCode: 'A',
      category: 'Crusher Congestion',
      priority:
        crusherQueuedTrucks.length >= thresholds.crusherQueueAlertCount + 1 ||
        state.crusher.status === 'Maintenance Hold'
          ? 'High'
          : 'Medium',
      observation: `${crusherQueuedTrucks.length} haul truck${crusherQueuedTrucks.length === 1 ? '' : 's'} (${crusherQueuedTrucks.map((t) => t.id).join(', ')}) waiting at Primary Crusher ${state.crusher.id} (${crusherApproachingTrucks.length} approaching).`,
      reason:
        state.crusher.status !== 'Operational'
          ? `Crusher operating in ${state.crusher.status} (${state.crusher.currentThroughputTph} t/hr vs ${state.crusher.ratedCapacityTph} t/hr rated).`
          : `Queue exceeds configured threshold of ${thresholds.crusherQueueAlertCount} trucks; hopper fill is ${Math.round(state.crusher.hopperFillPct)}%.`,
      recommendedAction:
        'Regulate dispatch intervals from active mineral benches, inspect primary crusher discharge flow, and sequence unloading manually.',
      targetEntity: `Primary Crusher ${state.crusher.id}`,
      targetType: 'crusher',
      timestamp: nowIso,
      isDemonstration: isDemo,
      suggestedAction:
        state.crusher.status !== 'Operational'
          ? { label: 'Restore Crusher Capacity (Simulation)', type: 'restore_crusher' }
          : undefined,
    });
  }

  // SCENARIO B: Excavator Waiting / Starvation
  for (const ex of state.excavators) {
    const zone = state.loadingZones.find((z) => z.id === ex.assignedLoadingPointId);
    if (!zone || !zone.active || ex.status === 'Offline') continue;

    const assignedTrucksAtOrHeading = state.trucks.filter(
      (t) =>
        t.assignedLoadingPointId === zone.id &&
        (t.phase === 'loading' || t.phase === 'queue_loading' || t.phase === 'to_loading')
    );

    if (!ex.loadingTruckId && assignedTrucksAtOrHeading.length === 0) {
      const candidateIdle = state.trucks.find((t) => t.phase === 'idle');
      const candidateQueued = state.trucks.find(
        (t) => t.phase === 'queue_loading' && t.assignedLoadingPointId !== zone.id
      );
      const suggestedTruck = candidateIdle ?? candidateQueued;

      recommendations.push({
        id: `REC-B-${ex.id}`,
        scenarioCode: 'B',
        category: 'Excavator Waiting',
        priority: zone.materialType === 'Mineral' ? 'High' : 'Medium',
        observation: `Excavator ${ex.id} at ${zone.id} (${zone.name}) has zero trucks loading or approaching.`,
        reason: `Active ${zone.materialName} excavator accumulated ${Math.round(ex.idleDurationSec / 60)} min hang time, reducing bench output.`,
        recommendedAction: suggestedTruck
          ? `Advise supervisor to dispatch ${suggestedTruck.id} (${suggestedTruck.status}) to ${zone.id} to restore loading continuity.`
          : `Review haulage cycle balance and assign an available truck to ${zone.id}.`,
        targetEntity: `${ex.id} · ${zone.id}`,
        targetType: 'excavator',
        timestamp: nowIso,
        isDemonstration: isDemo,
        suggestedAction: suggestedTruck
          ? {
              label: `Reassign ${suggestedTruck.id} to ${zone.id}`,
              type: 'reassign_truck',
              truckId: suggestedTruck.id,
              targetZoneId: zone.id,
            }
          : undefined,
      });
    }
  }

  // SCENARIO C: Loading-Point Congestion
  for (const zone of state.loadingZones) {
    if (!zone.active) continue;
    const queuedAtZone = state.trucks.filter(
      (t) => t.assignedLoadingPointId === zone.id && t.phase === 'queue_loading'
    );
    if (queuedAtZone.length >= thresholds.loadingQueueAlertCount) {
      const altZone = state.loadingZones.find((other) => {
        if (other.id === zone.id || !other.active || other.materialType !== zone.materialType) return false;
        const otherQ = state.trucks.filter(
          (t) => t.assignedLoadingPointId === other.id && t.phase === 'queue_loading'
        ).length;
        return otherQ < queuedAtZone.length;
      });
      const redirectCandidate = queuedAtZone[queuedAtZone.length - 1];

      recommendations.push({
        id: `REC-C-${zone.id}`,
        scenarioCode: 'C',
        category: 'Loading-Point Congestion',
        priority: queuedAtZone.length >= thresholds.loadingQueueAlertCount + 1 ? 'High' : 'Medium',
        observation: `${queuedAtZone.length} trucks (${queuedAtZone.map((t) => t.id).join(', ')}) queued at ${zone.id} (${zone.name}).`,
        reason: `Loading queue reached alert threshold (${thresholds.loadingQueueAlertCount}+ trucks), increasing cycle queue times and fuel burn.`,
        recommendedAction: altZone
          ? `Advise redirecting ${redirectCandidate.id} to ${altZone.id} (${altZone.name}) where excavator capacity is available.`
          : `Stagger dispatch spacing for ${zone.id} and check excavator ${zone.assignedExcavatorId} pass time.`,
        targetEntity: `${zone.id} (${zone.name})`,
        targetType: 'loading_zone',
        timestamp: nowIso,
        isDemonstration: isDemo,
        suggestedAction: altZone
          ? {
              label: `Redirect ${redirectCandidate.id} to ${altZone.id}`,
              type: 'reassign_truck',
              truckId: redirectCandidate.id,
              targetZoneId: altZone.id,
            }
          : undefined,
      });
    }
  }

  // SCENARIO D: Excessive Equipment Idle Time
  const idleTrucks = state.trucks.filter(
    (t) => t.phase === 'idle' && t.idleDurationSec >= thresholds.idleThresholdSec
  );
  for (const truck of idleTrucks) {
    const activeZones = state.loadingZones.filter((z) => z.active);
    const bestZone = [...activeZones].sort((a, b) => {
      const qa = state.trucks.filter((t) => t.assignedLoadingPointId === a.id && t.phase === 'queue_loading').length;
      const qb = state.trucks.filter((t) => t.assignedLoadingPointId === b.id && t.phase === 'queue_loading').length;
      if (a.materialType !== b.materialType) return a.materialType === 'Mineral' ? -1 : 1;
      return qa - qb;
    })[0];

    const idleMin = (truck.idleDurationSec / 60).toFixed(1);
    recommendations.push({
      id: `REC-D-${truck.id}`,
      scenarioCode: 'D',
      category: 'Excessive Idle Time',
      priority: truck.idleDurationSec >= thresholds.idleThresholdSec * 1.6 ? 'High' : 'Medium',
      observation: `Haul truck ${truck.id} has remained idle for ${idleMin} min (threshold: ${(thresholds.idleThresholdSec / 60).toFixed(0)} min).`,
      reason: 'Extended unscheduled staging lowers fleet utilization and impacts shift tonnage targets.',
      recommendedAction: bestZone
        ? `Confirm operator readiness via radio and dispatch ${truck.id} to ${bestZone.id} (${bestZone.name}).`
        : `Verify operator availability and maintenance hold status for ${truck.id}.`,
      targetEntity: truck.id,
      targetType: 'truck',
      timestamp: nowIso,
      isDemonstration: isDemo,
      suggestedAction: bestZone
        ? {
            label: `Dispatch ${truck.id} to ${bestZone.id}`,
            type: 'reassign_truck',
            truckId: truck.id,
            targetZoneId: bestZone.id,
          }
        : undefined,
    });
  }

  // SCENARIO E: Fleet Imbalance (OB vs Mineral)
  const activeHaulingTrucks = state.trucks.filter((t) => t.phase !== 'offline' && t.phase !== 'idle');
  const obTrucks = activeHaulingTrucks.filter((t) => t.materialType === 'Overburden');
  const mineralTrucks = activeHaulingTrucks.filter((t) => t.materialType === 'Mineral');
  const waitingMineralExcavator = state.excavators.find(
    (e) => e.materialType === 'Mineral' && !e.loadingTruckId && e.status !== 'Idle' && e.status !== 'Offline'
  );
  const obShare = activeHaulingTrucks.length > 0 ? obTrucks.length / activeHaulingTrucks.length : 0;

  if (
    (obShare >= thresholds.obToMineralWarningRatio && waitingMineralExcavator) ||
    (obTrucks.length > mineralTrucks.length && mineralTrucks.length > 0)
  ) {
    const targetMineralZone = state.loadingZones.find(
      (z) =>
        z.active &&
        z.materialType === 'Mineral' &&
        (!waitingMineralExcavator || z.id === waitingMineralExcavator.assignedLoadingPointId)
    );
    const reallocateTruck = obTrucks[obTrucks.length - 1];

    recommendations.push({
      id: 'REC-E-FLEET',
      scenarioCode: 'E',
      category: 'Fleet Imbalance',
      priority: 'Medium',
      observation: `${obTrucks.length} of ${activeHaulingTrucks.length} active trucks (${Math.round(obShare * 100)}%) are assigned to Overburden while mineral loading faces need haulage.`,
      reason: `OB allocation exceeds target share (${Math.round(thresholds.obToMineralWarningRatio * 100)}%) while primary crusher feed requires steady ore haulage.`,
      recommendedAction:
        reallocateTruck && targetMineralZone
          ? `Review shift stripping priorities and consider reallocating ${reallocateTruck.id} to ${targetMineralZone.id}.`
          : 'Rebalance haul fleet distribution between Overburden and Mineral loading zones.',
      targetEntity: 'Fleet Allocation (OB vs Mineral)',
      targetType: 'fleet',
      timestamp: nowIso,
      isDemonstration: isDemo,
      suggestedAction:
        reallocateTruck && targetMineralZone
          ? {
              label: `Reallocate ${reallocateTruck.id} to ${targetMineralZone.id}`,
              type: 'reassign_truck',
              truckId: reallocateTruck.id,
              targetZoneId: targetMineralZone.id,
            }
          : undefined,
    });
  }

  // SCENARIO F & G: Payload Underloading & Overloading (Hardware records in Live mode, cycle records in Demo mode)
  if (!isDemo && extras.payloadRecords && extras.payloadRecords.length > 0) {
    const overloads = extras.payloadRecords.filter((p) => p.status_flag === 'Overloaded').slice(0, 3);
    for (const ov of overloads) {
      recommendations.push({
        id: `REC-G-${ov.id}`,
        scenarioCode: 'G',
        category: 'Payload Overload',
        priority: 'High',
        observation: `${ov.equipment_code} recorded ${ov.payload_tonnes.toFixed(1)} t via ${ov.device_id} (rated ${ov.rated_capacity_tonnes} t).`,
        reason: 'Exceeding rated haul payload accelerates tire/suspension wear and increases ramp braking risk.',
        recommendedAction: `Alert excavator operator and dispatch ${ov.equipment_code} for immediate load check & HX711 verification.`,
        targetEntity: ov.equipment_code,
        targetType: 'payload',
        timestamp: ov.recorded_at,
        isDemonstration: false,
      });
    }

    const underByTruck = new Map<string, number>();
    extras.payloadRecords
      .filter((p) => p.status_flag === 'Underloaded')
      .forEach((p) => underByTruck.set(p.equipment_code, (underByTruck.get(p.equipment_code) ?? 0) + 1));
    underByTruck.forEach((count, eqCode) => {
      if (count >= 2) {
        recommendations.push({
          id: `REC-F-${eqCode}`,
          scenarioCode: 'F',
          category: 'Payload Underloading',
          priority: 'Medium',
          observation: `${eqCode} logged ${count} underloaded HX711 cycles below minimum target payload.`,
          reason: 'Repeated underloading wastes haulage fuel and increases cost per tonne moved.',
          recommendedAction: `Review bucket pass count with assigned excavator operator for ${eqCode}.`,
          targetEntity: eqCode,
          targetType: 'payload',
          timestamp: nowIso,
          isDemonstration: false,
        });
      }
    });
  } else if (isDemo) {
    // Analyze today's simulated cycles for repeated underload patterns
    const todayCycles = state.cycles.filter((c) => c.dayOffset === 0);
    for (const truck of state.trucks) {
      const tCycles = todayCycles.filter((c) => c.truckId === truck.id).slice(0, 8);
      const underCount = tCycles.filter((c) => c.payloadTonnes < truck.minPayloadTonnes).length;
      if (underCount >= 3) {
        recommendations.push({
          id: `REC-F-DEMO-${truck.id}`,
          scenarioCode: 'F',
          category: 'Payload Underloading',
          priority: 'Low',
          observation: `${truck.id} recorded ${underCount} recent cycles below minimum payload target (${truck.minPayloadTonnes} t).`,
          reason: 'Underfilled truck beds reduce haulage efficiency per trip and inflate cycle cost per tonne.',
          recommendedAction: `Coordinate with excavator at ${truck.assignedLoadingPointId} to standardize bucket fill factor for ${truck.id}.`,
          targetEntity: truck.id,
          targetType: 'payload',
          timestamp: nowIso,
          isDemonstration: true,
        });
        break; // Keep advisory queue concise
      }
    }
  }

  // SCENARIO H & I: Real GPS Geofence Breach & Signal Timeout (strictly from authentic hardware GPS records)
  if (extras.gpsLatest && extras.gpsLatest.length > 0) {
    const nowMs = Date.now();
    for (const gps of extras.gpsLatest) {
      if (gps.geofence_alert) {
        recommendations.push({
          id: `REC-H-${gps.equipment_code}`,
          scenarioCode: 'H',
          category: 'Restricted Geofence Breach',
          priority: 'High',
          observation: `${gps.equipment_code}: ${gps.geofence_alert} at (${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)}).`,
          reason: 'Equipment GPS coordinates entered a configured blasting or exclusion geofence boundary.',
          recommendedAction: `Contact ${gps.equipment_code} operator immediately via VHF radio and confirm clearance from restricted perimeter.`,
          targetEntity: gps.equipment_code,
          targetType: 'gps',
          timestamp: gps.recorded_at,
          isDemonstration: false,
        });
      }

      const ageSec = (nowMs - new Date(gps.recorded_at).getTime()) / 1000;
      if (ageSec > thresholds.gpsTimeoutSec) {
        recommendations.push({
          id: `REC-I-${gps.equipment_code}`,
          scenarioCode: 'I',
          category: 'GPS Signal Timeout',
          priority: 'Medium',
          observation: `No GPS fix received from ${gps.equipment_code} (${gps.device_id}) for ${Math.round(ageSec / 60)} min.`,
          reason: `Signal gap exceeds configured ${thresholds.gpsTimeoutSec}s timeout (possible deep-pit canyon occlusion or antenna disconnect).`,
          recommendedAction: `Inspect NEO-6M/ESP32 GPS module power and antenna placement on ${gps.equipment_code}.`,
          targetEntity: gps.equipment_code,
          targetType: 'gps',
          timestamp: gps.recorded_at,
          isDemonstration: false,
        });
      }
    }
  }

  // SCENARIO J: RFID vs Payload Mismatch (Hardware mode check)
  if (!isDemo && extras.rfidEvents && extras.payloadRecords) {
    const recentValidRfid = extras.rfidEvents.filter((e) => !e.is_duplicate).slice(0, 15);
    const unmatched = recentValidRfid.filter((ev) => {
      const evMs = new Date(ev.recorded_at).getTime();
      return !extras.payloadRecords!.some(
        (p) => p.equipment_code === ev.equipment_code && Math.abs(new Date(p.recorded_at).getTime() - evMs) < 180_000
      );
    });
    if (unmatched.length >= 2) {
      recommendations.push({
        id: 'REC-J-MISMATCH',
        scenarioCode: 'J',
        category: 'RFID / Payload Mismatch',
        priority: 'Medium',
        observation: `${unmatched.length} recent RFID checkpoint passes lacked a matching HX711 payload reading within 3 minutes.`,
        reason: 'Load-cell amplifier may be disconnected, uncalibrated, or not transmitting simultaneously with RFID reads.',
        recommendedAction: 'Check HX711 DOUT/SCK wiring and calibration status in IoT Device Management.',
        targetEntity: unmatched[0].equipment_code,
        targetType: 'payload',
        timestamp: unmatched[0].recorded_at,
        isDemonstration: false,
      });
    }
  }

  const order = { High: 0, Medium: 1, Low: 2 };
  return recommendations.sort((a, b) => order[a.priority] - order[b.priority]);
}
