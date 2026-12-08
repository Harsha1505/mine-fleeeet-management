import type {
  CompletedCycleRecord,
  FleetStateSnapshot,
  KpiSnapshot,
} from './types';

export function computeKpiSnapshot(state: FleetStateSnapshot): KpiSnapshot {
  const allEquipmentCount =
    state.trucks.length +
    state.excavators.length +
    state.loaders.length +
    state.dozers.length +
    1; // Primary Crusher

  const activeTrucks = state.trucks.filter((t) => t.status !== 'Idle' && t.status !== 'Offline').length;
  const activeExcavators = state.excavators.filter((e) => e.status !== 'Idle' && e.status !== 'Offline').length;
  const activeLoaders = state.loaders.filter((l) => l.status !== 'Idle' && l.status !== 'Offline').length;
  const activeDozers = state.dozers.filter((d) => d.status !== 'Idle' && d.status !== 'Offline').length;
  const activeCrusher = state.crusher.status !== 'Maintenance Hold' ? 1 : 0;
  const activeEquipment = activeTrucks + activeExcavators + activeLoaders + activeDozers + activeCrusher;

  const todayCycles = state.cycles.filter((c) => c.dayOffset === 0);
  const mineralMovedTonnes = Math.round(
    todayCycles
      .filter((c) => c.materialType === 'Mineral')
      .reduce((sum, c) => sum + c.payloadTonnes, 0)
  );
  const obMovedTonnes = Math.round(
    todayCycles
      .filter((c) => c.materialType === 'Overburden')
      .reduce((sum, c) => sum + c.payloadTonnes, 0)
  );
  const totalMaterialMovedTonnes = mineralMovedTonnes + obMovedTonnes;

  const totalIdleSec = state.trucks.reduce((sum, t) => sum + t.cumulativeIdleSec, 0);
  const avgIdleTimeMin =
    state.trucks.length > 0 ? Number((totalIdleSec / state.trucks.length / 60).toFixed(1)) : 0;

  const waitingTrucks = state.trucks.filter((t) => t.status === 'Waiting').length;

  const totalActiveSec =
    state.trucks.reduce((s, t) => s + t.activeDurationSec, 0) +
    state.excavators.reduce((s, e) => s + e.activeDurationSec, 0) +
    state.loaders.reduce((s, l) => s + l.activeDurationSec, 0) +
    state.dozers.reduce((s, d) => s + d.activeDurationSec, 0);
  const totalAllIdleSec =
    state.trucks.reduce((s, t) => s + t.cumulativeIdleSec, 0) +
    state.excavators.reduce((s, e) => s + e.cumulativeIdleSec, 0) +
    state.loaders.reduce((s, l) => s + l.cumulativeIdleSec, 0) +
    state.dozers.reduce((s, d) => s + d.cumulativeIdleSec, 0);

  const equipmentUtilizationPct =
    totalActiveSec + totalAllIdleSec > 0
      ? Number(((totalActiveSec / (totalActiveSec + totalAllIdleSec)) * 100).toFixed(1))
      : 0;

  const avgTruckCycleTimeMin =
    todayCycles.length > 0
      ? Number(
          (
            todayCycles.reduce((sum, c) => sum + c.totalCycleSec, 0) /
            todayCycles.length /
            60
          ).toFixed(1)
        )
      : 0;

  const crusherUtilizationPct =
    state.crusher.ratedCapacityTph > 0
      ? Number(
          Math.min(
            100,
            (state.crusher.currentThroughputTph / state.crusher.ratedCapacityTph) * 100
          ).toFixed(1)
        )
      : 0;

  const crusherQueueCount = state.trucks.filter((t) => t.phase === 'queue_crusher').length;
  const crusherApproachingCount = state.trucks.filter(
    (t) => t.phase === 'to_destination' && t.destinationId === 'CR-01'
  ).length;

  const crusherCongestionStatus: KpiSnapshot['crusherCongestionStatus'] =
    crusherQueueCount >= state.thresholds.crusherQueueAlertCount || state.crusher.status === 'Maintenance Hold'
      ? 'Congested'
      : crusherQueueCount === 1
      ? 'Moderate Queue'
      : 'Normal';

  const strippingRatio =
    mineralMovedTonnes > 0 ? Number((obMovedTonnes / mineralMovedTonnes).toFixed(2)) : 0;

  return {
    totalEquipment: allEquipmentCount,
    activeEquipment,
    totalMaterialMovedTonnes,
    mineralMovedTonnes,
    obMovedTonnes,
    avgIdleTimeMin,
    waitingTrucks,
    equipmentUtilizationPct,
    avgTruckCycleTimeMin,
    crusherUtilizationPct,
    crusherQueueCount,
    crusherApproachingCount,
    crusherCongestionStatus,
    strippingRatio,
  };
}

export function filterCyclesByRange(
  cycles: CompletedCycleRecord[],
  range: 'shift' | 'today' | '7d' | '14d'
): CompletedCycleRecord[] {
  if (range === 'shift' || range === 'today') {
    return cycles.filter((c) => c.dayOffset === 0);
  }
  if (range === '7d') {
    return cycles.filter((c) => c.dayOffset <= 6);
  }
  return cycles.filter((c) => c.dayOffset <= 14);
}

export function computeHourlyProductionTrend(state: FleetStateSnapshot) {
  const todayCycles = state.cycles.filter((c) => c.dayOffset === 0);
  const hourMap = new Map<number, { mineral: number; ob: number; trips: number }>();

  for (let h = 6; h <= 14; h++) {
    hourMap.set(h, { mineral: 0, ob: 0, trips: 0 });
  }

  todayCycles.forEach((c) => {
    const slot = Math.min(14, Math.max(6, c.hourSlot));
    const entry = hourMap.get(slot) ?? { mineral: 0, ob: 0, trips: 0 };
    if (c.materialType === 'Mineral') entry.mineral += c.payloadTonnes;
    else entry.ob += c.payloadTonnes;
    entry.trips += 1;
    hourMap.set(slot, entry);
  });

  const plannedMineralHr = Math.round(state.thresholds.plannedShiftMineralTonnes / 8);
  const plannedObHr = Math.round(state.thresholds.plannedShiftObTonnes / 8);

  return Array.from(hourMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hour, data]) => ({
      hour: `${String(hour).padStart(2, '0')}:00`,
      mineral: Math.round(data.mineral),
      overburden: Math.round(data.ob),
      total: Math.round(data.mineral + data.ob),
      planned: plannedMineralHr + plannedObHr,
      trips: data.trips,
    }));
}

export function computeDailyComparisonTrend(
  cycles: CompletedCycleRecord[],
  plannedDailyTotal: number,
  days: number
) {
  const result = [];
  for (let d = days - 1; d >= 0; d--) {
    const dayCycles = cycles.filter((c) => c.dayOffset === d);
    const mineral = Math.round(
      dayCycles.filter((c) => c.materialType === 'Mineral').reduce((s, c) => s + c.payloadTonnes, 0)
    );
    const overburden = Math.round(
      dayCycles.filter((c) => c.materialType === 'Overburden').reduce((s, c) => s + c.payloadTonnes, 0)
    );
    const dateObj = new Date(Date.now() - d * 86_400_000);
    const label =
      d === 0
        ? 'Today'
        : dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    result.push({
      day: label,
      mineral,
      overburden,
      actual: mineral + overburden,
      planned: plannedDailyTotal,
    });
  }
  return result;
}

export function computeTruckCycleBreakdown(cycles: CompletedCycleRecord[]) {
  const byTruck = new Map<
    string,
    { load: number; haulLoaded: number; queue: number; unload: number; haulEmpty: number; count: number; avgPayload: number }
  >();

  cycles.forEach((c) => {
    const curr = byTruck.get(c.truckId) ?? {
      load: 0,
      haulLoaded: 0,
      queue: 0,
      unload: 0,
      haulEmpty: 0,
      count: 0,
      avgPayload: 0,
    };
    curr.load += c.loadingSec / 60;
    curr.haulLoaded += c.travelLoadedSec / 60;
    curr.queue += c.queueSec / 60;
    curr.unload += c.unloadingSec / 60;
    curr.haulEmpty += c.travelEmptySec / 60;
    curr.avgPayload += c.payloadTonnes;
    curr.count += 1;
    byTruck.set(c.truckId, curr);
  });

  return Array.from(byTruck.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([truckId, v]) => ({
      truckId,
      loading: Number((v.load / v.count).toFixed(1)),
      travelLoaded: Number((v.haulLoaded / v.count).toFixed(1)),
      queue: Number((v.queue / v.count).toFixed(1)),
      unloading: Number((v.unload / v.count).toFixed(1)),
      travelEmpty: Number((v.haulEmpty / v.count).toFixed(1)),
      totalMin: Number(
        ((v.load + v.haulLoaded + v.queue + v.unload + v.haulEmpty) / v.count).toFixed(1)
      ),
      avgPayload: Number((v.avgPayload / v.count).toFixed(1)),
      trips: v.count,
    }));
}

export function computeEquipmentUtilizationChart(state: FleetStateSnapshot) {
  return [
    ...state.trucks.map((t) => {
      const total = t.activeDurationSec + t.cumulativeIdleSec;
      const util = total > 0 ? Number(((t.activeDurationSec / total) * 100).toFixed(1)) : 0;
      return {
        id: t.id,
        type: 'Truck',
        material: t.materialName,
        utilization: util,
        idleMin: Number((t.cumulativeIdleSec / 60).toFixed(1)),
        tonnes: t.totalTonnesMoved,
      };
    }),
    ...state.excavators.map((e) => {
      const total = e.activeDurationSec + e.cumulativeIdleSec;
      const util = total > 0 ? Number(((e.activeDurationSec / total) * 100).toFixed(1)) : 0;
      return {
        id: e.id,
        type: 'Excavator',
        material: e.materialName,
        utilization: util,
        idleMin: Number((e.cumulativeIdleSec / 60).toFixed(1)),
        tonnes: e.totalTonnesLoaded,
      };
    }),
    ...state.loaders.map((l) => {
      const total = l.activeDurationSec + l.cumulativeIdleSec;
      const util = total > 0 ? Number(((l.activeDurationSec / total) * 100).toFixed(1)) : 0;
      return {
        id: l.id,
        type: 'Loader',
        material: l.materialName,
        utilization: util,
        idleMin: Number((l.cumulativeIdleSec / 60).toFixed(1)),
        tonnes: l.totalTonnesReclaimed,
      };
    }),
    ...state.dozers.map((d) => {
      const total = d.activeDurationSec + d.cumulativeIdleSec;
      const util = total > 0 ? Number(((d.activeDurationSec / total) * 100).toFixed(1)) : 0;
      return {
        id: d.id,
        type: 'Dozer',
        material: d.materialName,
        utilization: util,
        idleMin: Number((d.cumulativeIdleSec / 60).toFixed(1)),
        tonnes: 0,
      };
    }),
  ];
}
