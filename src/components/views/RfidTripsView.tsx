import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Edit3, Radio, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiClient } from '../../api/client';
import type {
  FleetStateSnapshot,
  MineConfig,
  RfidEventRecord,
  RfidTagRecord,
  TripRecord,
  UserRole,
} from '../../engine/types';

interface RfidTripsViewProps {
  activeMine: MineConfig;
  fleetState: FleetStateSnapshot;
  userRole: UserRole;
  onUpdateDedupSec: (sec: number) => Promise<void>;
  telemetryVersion?: number;
}

const CAN_CORRECT_ROLES: UserRole[] = ['Super Admin', 'Mine Manager', 'Mining Engineer', 'Supervisor'];

export const RfidTripsView: React.FC<RfidTripsViewProps> = ({
  activeMine,
  fleetState,
  userRole,
  onUpdateDedupSec,
  telemetryVersion = 0,
}) => {
  const canCorrect = CAN_CORRECT_ROLES.includes(userRole);
  const [events, setEvents] = useState<RfidEventRecord[]>([]);
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [tags, setTags] = useState<RfidTagRecord[]>([]);
  const [dedupInput, setDedupInput] = useState(activeMine.rfidDedupSec);
  const [loading, setLoading] = useState(false);

  // Correction modal state
  const [editingEvent, setEditingEvent] = useState<RfidEventRecord | null>(null);
  const [corrZone, setCorrZone] = useState('');
  const [corrMat, setCorrMat] = useState('');
  const [corrDup, setCorrDup] = useState(false);
  const [corrNote, setCorrNote] = useState('');

  const loadData = async () => {
    setLoading(true);
    try {
      const res = await apiClient.getRfidData(activeMine.id);
      setEvents(res.events);
      setTrips(res.trips);
      setTags(res.tags);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setDedupInput(activeMine.rfidDedupSec);
    void loadData();
  }, [activeMine.id, activeMine.rfidDedupSec, telemetryVersion]);

  // Combine hardware trips in live_sensor mode, or simulated cycles in demonstration mode
  const isDemo = fleetState.mode === 'demonstration';
  const todayDemoCycles = useMemo(
    () => fleetState.cycles.filter((c) => c.dayOffset === 0),
    [fleetState.cycles]
  );

  const summary = useMemo(() => {
    if (isDemo) {
      const byTruck = new Map<string, { trips: number; mineral: number; ob: number }>();
      todayDemoCycles.forEach((c) => {
        const cur = byTruck.get(c.truckId) ?? { trips: 0, mineral: 0, ob: 0 };
        cur.trips += 1;
        if (c.materialType === 'Mineral') cur.mineral += 1;
        else cur.ob += 1;
        byTruck.set(c.truckId, cur);
      });
      return {
        totalTrips: todayDemoCycles.length,
        mineralTrips: todayDemoCycles.filter((c) => c.materialType === 'Mineral').length,
        obTrips: todayDemoCycles.filter((c) => c.materialType === 'Overburden').length,
        duplicatesSuppressed: events.filter((e) => e.is_duplicate === 1).length,
        perTruck: Array.from(byTruck.entries()).sort((a, b) => b[1].trips - a[1].trips),
      };
    }

    const byTruck = new Map<string, { trips: number; mineral: number; ob: number }>();
    trips.forEach((t) => {
      const cur = byTruck.get(t.equipment_code) ?? { trips: 0, mineral: 0, ob: 0 };
      cur.trips += 1;
      if (t.material_type.toLowerCase().includes('overburden')) cur.ob += 1;
      else cur.mineral += 1;
      byTruck.set(t.equipment_code, cur);
    });
    return {
      totalTrips: trips.length,
      mineralTrips: trips.filter((t) => !t.material_type.toLowerCase().includes('overburden')).length,
      obTrips: trips.filter((t) => t.material_type.toLowerCase().includes('overburden')).length,
      duplicatesSuppressed: events.filter((e) => e.is_duplicate === 1).length,
      perTruck: Array.from(byTruck.entries()).sort((a, b) => b[1].trips - a[1].trips),
    };
  }, [isDemo, todayDemoCycles, trips, events]);

  const handleSaveCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEvent) return;
    await apiClient.correctRfidEvent(activeMine.id, editingEvent.id, {
      zoneCode: corrZone,
      materialType: corrMat,
      isDuplicate: corrDup,
      correctionNote: corrNote || 'Supervisor review correction',
    });
    setEditingEvent(null);
    await loadData();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            RFID Identification &amp; Trip Management
          </h2>
          <p className="text-xs text-slate-400">
            Automated truck checkpoint tagging, duplicate-scan suppression, shift trip counts, and authorized supervisor event corrections.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs">
            <span className="text-slate-400">Dedup Window:</span>
            <input
              type="number"
              min={15}
              max={600}
              value={dedupInput}
              onChange={(e) => setDedupInput(Number(e.target.value))}
              className="w-16 rounded border border-[#263040] bg-[#0A0D12] px-1.5 py-0.5 font-mono text-amber-400 text-center"
            />
            <span className="text-slate-500">sec</span>
            {canCorrect && (
              <button
                onClick={() => onUpdateDedupSec(dedupInput)}
                className="ml-1 rounded bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
              >
                Save
              </button>
            )}
          </div>
          <button
            onClick={loadData}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Mode Banner */}
      <div className="rounded-md border border-[#263040] bg-[#12171F] px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
        <span className="text-slate-300">
          Active Data Source:{' '}
          <span className={isDemo ? 'font-semibold text-amber-400' : 'font-semibold text-emerald-400'}>
            {isDemo ? 'Simulation / Demonstration Mode (Simulated shift trips shown below)' : 'Actual Hardware Mode (Strict ESP32 RC522 / PN532 RFID events only)'}
          </span>
        </span>
        <span className="font-mono text-[11px] text-slate-400">
          Mapped RFID Tags: {tags.length} · Hardware Scans Logged: {events.length}
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Verified Shift Trips</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">{summary.totalTrips}</div>
          <div className="mt-1 text-[11px] text-slate-500">{isDemo ? 'Demonstration dataset' : 'Hardware RFID verified'}</div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Mineral Trips</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-sky-400 tabular-nums">{summary.mineralTrips}</div>
          <div className="mt-1 text-[11px] text-slate-500">Routed to Primary Crusher</div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Overburden Trips</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-amber-400 tabular-nums">{summary.obTrips}</div>
          <div className="mt-1 text-[11px] text-slate-500">Routed to OB Spoil Dump</div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Duplicate Scans Blocked</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
            {summary.duplicatesSuppressed}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">Within {activeMine.rfidDedupSec}s cooldown</div>
        </div>
      </div>

      {/* Per-Truck Trips & Registered RFID Tag Registry */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">Trips per Haul Truck</h3>
            <span className="font-mono text-[11px] text-slate-400">{isDemo ? 'Demo Shift' : 'Live RFID'}</span>
          </div>
          {summary.perTruck.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No verified hardware RFID trips recorded yet. Connect an ESP32 RC522/PN532 reader via USB Serial Bridge or Wi-Fi to count trips live.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                  <tr>
                    <th className="px-4 py-2">Truck ID</th>
                    <th className="px-4 py-2">Total Trips</th>
                    <th className="px-4 py-2">Mineral</th>
                    <th className="px-4 py-2">Overburden</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2633] font-mono tabular-nums">
                  {summary.perTruck.map(([truckId, stat]) => (
                    <tr key={truckId} className="hover:bg-[#19202B]/50">
                      <td className="px-4 py-2 font-semibold text-white">{truckId}</td>
                      <td className="px-4 py-2 text-amber-400">{stat.trips}</td>
                      <td className="px-4 py-2 text-sky-400">{stat.mineral}</td>
                      <td className="px-4 py-2 text-slate-300">{stat.ob}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">Mapped Equipment RFID Tags</h3>
            </div>
            <span className="font-mono text-[11px] text-slate-400">{tags.length} tags</span>
          </div>
          <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-4 py-2">Equipment</th>
                  <th className="px-4 py-2">RFID Tag UID</th>
                  <th className="px-4 py-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {tags.map((t) => (
                  <tr key={t.uid} className="hover:bg-[#19202B]/50">
                    <td className="px-4 py-2 font-mono font-semibold text-white">{t.equipment_code}</td>
                    <td className="px-4 py-2 font-mono text-amber-300">{t.uid}</td>
                    <td className="px-4 py-2 text-slate-400">{t.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Authentic Hardware RFID Checkpoint Events Log & Supervisor Correction */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
        <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-white">
            Hardware RFID Checkpoint Event Log (ESP32 Ingested)
          </h3>
          <span className="text-[11px] text-slate-400">
            {canCorrect ? 'Authorized supervisors can review & correct misreads' : 'Read-only log'}
          </span>
        </div>

        {events.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            <ShieldAlert className="h-5 w-5 text-slate-500 mx-auto mb-2" />
            No physical RFID reader scans received yet for {activeMine.name}. Hardware events appear here automatically once your ESP32 RC522/PN532 node posts to <code className="font-mono text-amber-300">/api/iot/ingest</code>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Equipment</th>
                  <th className="px-4 py-2.5">RFID UID</th>
                  <th className="px-4 py-2.5">Zone</th>
                  <th className="px-4 py-2.5">Material</th>
                  <th className="px-4 py-2.5">Validation</th>
                  {canCorrect && <th className="px-4 py-2.5 text-right">Review</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {events.map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#19202B]/50">
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-400">
                      {new Date(ev.recorded_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-2 font-mono font-semibold text-white">{ev.equipment_code}</td>
                    <td className="px-4 py-2 font-mono text-slate-300">{ev.rfid_uid}</td>
                    <td className="px-4 py-2 font-mono text-slate-300">{ev.zone_code}</td>
                    <td className="px-4 py-2 text-slate-300">{ev.material_type}</td>
                    <td className="px-4 py-2">
                      {ev.is_duplicate ? (
                        <span className="text-amber-400">Duplicate Suppressed</span>
                      ) : ev.is_corrected ? (
                        <span className="text-sky-400">Corrected by {ev.corrected_by}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" /> Verified
                        </span>
                      )}
                    </td>
                    {canCorrect && (
                      <td className="px-4 py-2 text-right">
                        <button
                          onClick={() => {
                            setEditingEvent(ev);
                            setCorrZone(ev.zone_code);
                            setCorrMat(ev.material_type);
                            setCorrDup(Boolean(ev.is_duplicate));
                            setCorrNote(ev.correction_note || '');
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline"
                        >
                          <Edit3 className="h-3 w-3" /> Correct
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Supervisor RFID Correction Modal */}
      {editingEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSaveCorrection}
            className="w-full max-w-md rounded-lg border border-amber-500/40 bg-[#12171F] p-5 space-y-3.5 text-xs"
          >
            <div className="font-display text-sm font-semibold text-white">
              Correct RFID Event — {editingEvent.equipment_code}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Checkpoint Zone</label>
                <input
                  type="text"
                  value={corrZone}
                  onChange={(e) => setCorrZone(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Material Type</label>
                <input
                  type="text"
                  value={corrMat}
                  onChange={(e) => setCorrMat(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={corrDup}
                onChange={(e) => setCorrDup(e.target.checked)}
                className="accent-amber-500"
              />
              Mark as duplicate scan (exclude from trip count)
            </label>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Correction Reason (Logged to Audit Trail)</label>
              <input
                type="text"
                required
                value={corrNote}
                onChange={(e) => setCorrNote(e.target.value)}
                placeholder="e.g. Truck passed weighbridge twice during shift change"
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingEvent(null)}
                className="rounded border border-[#263040] px-3 py-1.5 text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-amber-500 px-3.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-400"
              >
                Save Correction
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
