import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw, Scale } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiClient } from '../../api/client';
import type { FleetStateSnapshot, MineConfig, PayloadRecord } from '../../engine/types';

interface PayloadMonitoringViewProps {
  activeMine: MineConfig;
  fleetState: FleetStateSnapshot;
  telemetryVersion?: number;
}

export const PayloadMonitoringView: React.FC<PayloadMonitoringViewProps> = ({
  activeMine,
  fleetState,
  telemetryVersion = 0,
}) => {
  const isDemo = fleetState.mode === 'demonstration';
  const [hwRecords, setHwRecords] = useState<PayloadRecord[]>([]);
  const [selectedTruckId, setSelectedTruckId] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);

  const loadHardwarePayloads = async () => {
    setLoading(true);
    try {
      const res = await apiClient.getPayloads(activeMine.id);
      setHwRecords(res.records);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHardwarePayloads();
  }, [activeMine.id, telemetryVersion]);

  // Unified dataset obeying strict separation: Demo uses simulation cycles; Live Hardware uses ONLY SQLite HX711 records
  const rows = useMemo(() => {
    if (!isDemo) {
      return hwRecords
        .filter((r) => selectedTruckId === 'ALL' || r.equipment_code === selectedTruckId)
        .map((r) => ({
          id: r.id,
          equipmentCode: r.equipment_code,
          deviceId: r.device_id,
          payloadTonnes: r.payload_tonnes,
          ratedCapacity: r.rated_capacity_tonnes,
          statusFlag: r.status_flag,
          recordedAt: r.recorded_at,
        }));
    }

    const today = fleetState.cycles.filter((c) => c.dayOffset === 0);
    return today
      .filter((c) => selectedTruckId === 'ALL' || c.truckId === selectedTruckId)
      .slice(0, 60)
      .map((c) => {
        const truck = fleetState.trucks.find((t) => t.id === c.truckId);
        const cap = truck?.capacityTonnes ?? 45;
        const minP = truck?.minPayloadTonnes ?? Math.round(cap * 0.78);
        const maxP = truck?.maxPayloadTonnes ?? Math.round(cap * 1.05);
        const statusFlag: 'Normal' | 'Underloaded' | 'Overloaded' =
          c.payloadTonnes < minP ? 'Underloaded' : c.payloadTonnes > maxP ? 'Overloaded' : 'Normal';
        return {
          id: c.id,
          equipmentCode: c.truckId,
          deviceId: 'DEMO-SIM-HX711',
          payloadTonnes: c.payloadTonnes,
          ratedCapacity: cap,
          statusFlag,
          recordedAt: c.timestamp,
        };
      });
  }, [isDemo, hwRecords, fleetState.cycles, fleetState.trucks, selectedTruckId]);

  const metrics = useMemo(() => {
    if (rows.length === 0) {
      return { totalTonnes: 0, avgPayload: 0, maxPayload: 0, underCount: 0, overCount: 0 };
    }
    const totalTonnes = Math.round(rows.reduce((s, r) => s + r.payloadTonnes, 0));
    const avgPayload = Number((totalTonnes / rows.length).toFixed(1));
    const maxPayload = Number(Math.max(...rows.map((r) => r.payloadTonnes)).toFixed(1));
    const underCount = rows.filter((r) => r.statusFlag === 'Underloaded').length;
    const overCount = rows.filter((r) => r.statusFlag === 'Overloaded').length;
    return { totalTonnes, avgPayload, maxPayload, underCount, overCount };
  }, [rows]);

  const perTruckChart = useMemo(() => {
    const map = new Map<string, { sum: number; max: number; count: number; cap: number }>();
    rows.forEach((r) => {
      const cur = map.get(r.equipmentCode) ?? { sum: 0, max: 0, count: 0, cap: r.ratedCapacity };
      cur.sum += r.payloadTonnes;
      cur.max = Math.max(cur.max, r.payloadTonnes);
      cur.count += 1;
      map.set(r.equipmentCode, cur);
    });
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([truckId, v]) => ({
        truckId,
        avgPayload: Number((v.sum / v.count).toFixed(1)),
        maxPayload: Number(v.max.toFixed(1)),
        rated: v.cap,
      }));
  }, [rows]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Real-Time Load Cell &amp; Payload Monitoring
          </h2>
          <p className="text-xs text-slate-400">
            HX711 24-bit load cell payload tracking, underload/overload detection, and per-truck payload compliance.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={selectedTruckId}
            onChange={(e) => setSelectedTruckId(e.target.value)}
            className="rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-white"
          >
            <option value="ALL">All Haul Trucks</option>
            {fleetState.trucks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} ({t.capacityTonnes}t)
              </option>
            ))}
          </select>
          <button
            onClick={loadHardwarePayloads}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Strict Hardware vs Demonstration Mode Separation Banner */}
      <div className="rounded-md border border-[#263040] bg-[#12171F] px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
        <span className="text-slate-300">
          Measurement Source:{' '}
          <span className={isDemo ? 'font-semibold text-amber-400' : 'font-semibold text-emerald-400'}>
            {isDemo
              ? 'Demonstration Simulation Mode (Synthetic payloads clearly separated from physical HX711 sensors)'
              : 'Actual Hardware Mode (Strictly calibrated ESP32 + HX711 load cell measurements)'}
          </span>
        </span>
        <span className="font-mono text-[11px] text-slate-400">
          Hardware HX711 Records Stored: {hwRecords.length}
        </span>
      </div>

      {!isDemo && rows.length === 0 ? (
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-10 text-center space-y-2">
          <Scale className="h-7 w-7 text-amber-400 mx-auto" />
          <div className="font-display text-sm font-semibold text-white">
            No Calibrated HX711 Hardware Readings Received Yet
          </div>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            Actual Hardware Mode never fabricates load cell measurements. Connect your ESP32 with an HX711 amplifier via the local Python USB Serial Bridge or Wi-Fi and transmit a <code className="font-mono text-amber-300">sensorType: "load_cell"</code> frame to view real tonnage here.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
            <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Total Tonnage Logged</div>
              <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">
                {metrics.totalTonnes.toLocaleString()} t
              </div>
            </div>
            <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Average Payload</div>
              <div className="mt-1.5 font-mono text-2xl font-semibold text-amber-400 tabular-nums">
                {metrics.avgPayload} t
              </div>
            </div>
            <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Peak Payload</div>
              <div className="mt-1.5 font-mono text-2xl font-semibold text-sky-400 tabular-nums">
                {metrics.maxPayload} t
              </div>
            </div>
            <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Underload Alerts</div>
              <div className="mt-1.5 font-mono text-2xl font-semibold text-amber-300 tabular-nums">
                {metrics.underCount}
              </div>
            </div>
            <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">Overload Alerts</div>
              <div className="mt-1.5 font-mono text-2xl font-semibold text-red-400 tabular-nums">
                {metrics.overCount}
              </div>
            </div>
          </div>

          {/* Per-Truck Avg vs Max Payload Chart */}
          <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">
                Average vs Peak Payload by Truck (Tonnes)
              </h3>
              <span className="font-mono text-[11px] text-slate-400">
                {isDemo ? 'Demonstration Cycle Data' : 'Live HX711 Telemetry'}
              </span>
            </div>
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={perTruckChart} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2633" />
                  <XAxis dataKey="truckId" stroke="#94A3B8" fontSize={11} />
                  <YAxis stroke="#94A3B8" fontSize={11} unit="t" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#12171F',
                      borderColor: '#263040',
                      fontSize: '12px',
                      color: '#EEF2F6',
                    }}
                  />
                  <ReferenceLine y={45} stroke="#EF4444" strokeDasharray="4 4" label={{ value: '45t Rated', fill: '#EF4444', fontSize: 10 }} />
                  <Bar dataKey="avgPayload" name="Avg Payload (t)" fill="#F59E0B" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="maxPayload" name="Peak Payload (t)" fill="#38BDF8" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Payload History Table */}
          <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
            <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">Payload Weighment Ledger</h3>
              <span className="font-mono text-[11px] text-slate-400">{rows.length} records</span>
            </div>
            <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                  <tr>
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Truck</th>
                    <th className="px-4 py-2.5">Sensor / Source</th>
                    <th className="px-4 py-2.5">Measured Payload</th>
                    <th className="px-4 py-2.5">Rated Capacity</th>
                    <th className="px-4 py-2.5">Fill Factor</th>
                    <th className="px-4 py-2.5">Compliance Flag</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2633]">
                  {rows.map((r) => {
                    const fillPct = r.ratedCapacity > 0 ? Math.round((r.payloadTonnes / r.ratedCapacity) * 100) : 0;
                    return (
                      <tr key={r.id} className="hover:bg-[#19202B]/50">
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-400">
                          {new Date(r.recordedAt).toLocaleTimeString()}
                        </td>
                        <td className="px-4 py-2 font-mono font-semibold text-white">{r.equipmentCode}</td>
                        <td className="px-4 py-2 font-mono text-[11px] text-slate-400">{r.deviceId}</td>
                        <td className="px-4 py-2 font-mono tabular-nums text-white font-semibold">
                          {r.payloadTonnes.toFixed(1)} t
                        </td>
                        <td className="px-4 py-2 font-mono tabular-nums text-slate-400">{r.ratedCapacity} t</td>
                        <td className="px-4 py-2 font-mono tabular-nums text-slate-300">{fillPct}%</td>
                        <td className="px-4 py-2">
                          {r.statusFlag === 'Overloaded' ? (
                            <span className="inline-flex items-center gap-1 font-medium text-red-400">
                              <AlertTriangle className="h-3 w-3" /> Overloaded
                            </span>
                          ) : r.statusFlag === 'Underloaded' ? (
                            <span className="font-medium text-amber-400">Underloaded</span>
                          ) : (
                            <span className="text-emerald-400">Normal</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
