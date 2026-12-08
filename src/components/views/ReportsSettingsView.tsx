import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Save, Settings } from 'lucide-react';
import type {
  DataSourceMode,
  FleetStateSnapshot,
  KpiSnapshot,
  MineConfig,
  UserRole,
} from '../../engine/types';

interface ReportsSettingsViewProps {
  activeMine: MineConfig;
  fleetState: FleetStateSnapshot;
  kpis: KpiSnapshot;
  userRole: UserRole;
  onModeChange: (mode: DataSourceMode) => void;
  onSaveThresholds: (patch: Partial<MineConfig>) => Promise<void>;
}

const CAN_SAVE_ROLES: UserRole[] = ['Super Admin', 'Mine Manager', 'Mining Engineer'];

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const ReportsSettingsView: React.FC<ReportsSettingsViewProps> = ({
  activeMine,
  fleetState,
  kpis,
  userRole,
  onModeChange,
  onSaveThresholds,
}) => {
  const canSave = CAN_SAVE_ROLES.includes(userRole);
  const [plannedMin, setPlannedMin] = useState(activeMine.plannedMineralT);
  const [plannedOb, setPlannedOb] = useState(activeMine.plannedObT);
  const [crusherCap, setCrusherCap] = useState(activeMine.crusherCapTph);
  const [idleSec, setIdleSec] = useState(activeMine.idleThresholdSec);
  const [crusherQ, setCrusherQ] = useState(activeMine.crusherQueueAlert);
  const [loadQ, setLoadQ] = useState(activeMine.loadingQueueAlert);
  const [rfidDedup, setRfidDedup] = useState(activeMine.rfidDedupSec);
  const [gpsTimeout, setGpsTimeout] = useState(activeMine.gpsTimeoutSec);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    setPlannedMin(activeMine.plannedMineralT);
    setPlannedOb(activeMine.plannedObT);
    setCrusherCap(activeMine.crusherCapTph);
    setIdleSec(activeMine.idleThresholdSec);
    setCrusherQ(activeMine.crusherQueueAlert);
    setLoadQ(activeMine.loadingQueueAlert);
    setRfidDedup(activeMine.rfidDedupSec);
    setGpsTimeout(activeMine.gpsTimeoutSec);
  }, [activeMine]);

  const exportFleetCsv = () => {
    const header = 'EquipmentID,Category,Model,Material,Status,Location,PayloadTonnes,IdleMin,TotalTonnesMoved\n';
    const lines = [
      ...fleetState.trucks.map(
        (t) =>
          `${t.id},Dump Truck,"${t.model}",${t.materialName},${t.status},${t.assignedLoadingPointId},${t.payloadTonnes},${(
            t.idleDurationSec / 60
          ).toFixed(1)},${t.totalTonnesMoved}`
      ),
      ...fleetState.excavators.map(
        (e) =>
          `${e.id},Excavator,"${e.model}",${e.materialName},${e.status},${e.assignedLoadingPointId},0,${(
            e.idleDurationSec / 60
          ).toFixed(1)},${e.totalTonnesLoaded}`
      ),
      ...fleetState.loaders.map(
        (l) =>
          `${l.id},Loader,"${l.model}",${l.materialName},${l.status},${l.assignedZoneId},0,${(
            l.idleDurationSec / 60
          ).toFixed(1)},${l.totalTonnesReclaimed}`
      ),
      ...fleetState.dozers.map(
        (d) =>
          `${d.id},Dozer,"${d.model}",${d.materialName},${d.status},${d.assignedZoneId},0,${(
            d.idleDurationSec / 60
          ).toFixed(1)},0`
      ),
    ];
    triggerDownload(`${activeMine.id}_fleet_status.csv`, header + lines.join('\n'), 'text/csv;charset=utf-8');
  };

  const exportCyclesCsv = () => {
    const header = 'CycleID,Timestamp,TruckID,LoadingZone,Destination,Material,PayloadTonnes,TotalCycleSec\n';
    const rows = fleetState.cycles
      .filter((c) => c.dayOffset === 0)
      .map(
        (c) =>
          `${c.id},${c.timestamp},${c.truckId},${c.loadingPointId},${c.destinationId},${c.materialName || c.materialType},${c.payloadTonnes},${c.totalCycleSec}`
      );
    triggerDownload(`${activeMine.id}_shift_trips.csv`, header + rows.join('\n'), 'text/csv;charset=utf-8');
  };

  const exportShiftSummaryJson = () => {
    const payload = {
      generatedAt: new Date().toISOString(),
      mine: activeMine,
      dataMode: fleetState.mode,
      kpis,
      crusher: fleetState.crusher,
      fleetCounts: {
        trucks: fleetState.trucks.length,
        excavators: fleetState.excavators.length,
        loaders: fleetState.loaders.length,
        dozers: fleetState.dozers.length,
      },
    };
    triggerDownload(
      `${activeMine.id}_operational_summary.json`,
      JSON.stringify(payload, null, 2),
      'application/json'
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    await onSaveThresholds({
      plannedMineralT: plannedMin,
      plannedObT: plannedOb,
      crusherCapTph: crusherCap,
      idleThresholdSec: idleSec,
      crusherQueueAlert: crusherQ,
      loadingQueueAlert: loadQ,
      rfidDedupSec: rfidDedup,
      gpsTimeoutSec: gpsTimeout,
    });
    setSavedNotice('Operational thresholds persisted to SQLite database.');
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-display text-lg font-semibold text-white">
          Operational Reports &amp; System Threshold Settings
        </h2>
        <p className="text-xs text-slate-400">
          Export shift production ledgers (CSV/JSON) and calibrate alert thresholds, RFID duplicate suppression windows, and operating modes.
        </p>
      </div>

      {/* Reports Export Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <FileSpreadsheet className="h-4 w-4 text-amber-400" />
              Fleet Status &amp; Utilization (CSV)
            </div>
            <p className="mt-1 text-xs text-slate-400">
              All configured Dump Trucks, Excavators, Loaders, and Dozers with material assignment, payload, and shift tonnage.
            </p>
          </div>
          <button
            onClick={exportFleetCsv}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25"
          >
            <Download className="h-3.5 w-3.5" /> Export Fleet CSV
          </button>
        </div>

        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <FileSpreadsheet className="h-4 w-4 text-sky-400" />
              Shift Trip &amp; Cycle Ledger (CSV)
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Granular completed haul cycles with loading zone, destination, material class, payload tonnes, and cycle duration.
            </p>
          </div>
          <button
            onClick={exportCyclesCsv}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/25"
          >
            <Download className="h-3.5 w-3.5" /> Export Trips CSV
          </button>
        </div>

        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <Download className="h-4 w-4 text-emerald-400" />
              Executive KPI Snapshot (JSON)
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Structured JSON summary of mine metadata, active mode, KPIs, stripping ratio, and crusher throughput for ERP/MIS ingestion.
            </p>
          </div>
          <button
            onClick={exportShiftSummaryJson}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
          >
            <Download className="h-3.5 w-3.5" /> Export JSON Summary
          </button>
        </div>
      </div>

      {/* Settings & Threshold Calibration */}
      <form onSubmit={handleSave} className="rounded-lg border border-[#263040] bg-[#12171F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#263040] pb-3">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-amber-400" />
            <h3 className="font-display text-sm font-semibold text-white">
              Mine Operational Thresholds &amp; Telemetry Mode
            </h3>
          </div>
          <div className="inline-flex rounded-md border border-[#263040] bg-[#0A0D12] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onModeChange('demonstration')}
              className={`rounded px-2.5 py-1 font-medium ${
                fleetState.mode === 'demonstration'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Demonstration Mode
            </button>
            <button
              type="button"
              onClick={() => onModeChange('live_sensor')}
              className={`rounded px-2.5 py-1 font-medium ${
                fleetState.mode === 'live_sensor'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Actual Hardware Mode
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
          {[
            { label: 'Planned Shift Mineral (t)', val: plannedMin, set: setPlannedMin },
            { label: 'Planned Shift Overburden (t)', val: plannedOb, set: setPlannedOb },
            { label: 'Crusher Rated Capacity (t/hr)', val: crusherCap, set: setCrusherCap },
            { label: 'Excessive Idle Alert (sec)', val: idleSec, set: setIdleSec },
            { label: 'Crusher Queue Alert (trucks)', val: crusherQ, set: setCrusherQ },
            { label: 'Loading Queue Alert (trucks)', val: loadQ, set: setLoadQ },
            { label: 'RFID Duplicate Window (sec)', val: rfidDedup, set: setRfidDedup },
            { label: 'GPS Timeout Alert (sec)', val: gpsTimeout, set: setGpsTimeout },
          ].map((f) => (
            <div key={f.label}>
              <label className="block text-[11px] text-slate-400 mb-1">{f.label}</label>
              <input
                type="number"
                disabled={!canSave}
                value={f.val}
                onChange={(e) => f.set(Number(e.target.value))}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 font-mono text-white disabled:opacity-60"
              />
            </div>
          ))}
        </div>

        {savedNotice && <div className="text-xs text-emerald-400">{savedNotice}</div>}

        {canSave && (
          <div className="flex justify-end">
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              <Save className="h-3.5 w-3.5" /> Save Mine Settings
            </button>
          </div>
        )}
      </form>
    </div>
  );
};
