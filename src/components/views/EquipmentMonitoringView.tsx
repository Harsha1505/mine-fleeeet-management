import React, { useMemo, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import type { EquipmentCategory, FleetStateSnapshot } from '../../engine/types';
import { StatusText } from '../shared/StatusText';

interface EquipmentMonitoringViewProps {
  fleetState: FleetStateSnapshot;
  onReassignTruck: (truckId: string, zoneId: string) => void;
  onToggleTruckIdle: (truckId: string) => void;
  onSetCrusherStatus: (status: FleetStateSnapshot['crusher']['status']) => void;
}

interface UnifiedProfile {
  id: string;
  category: EquipmentCategory;
  model: string;
  status: string;
  location: string;
  material: string;
  payloadDisplay: string;
  idleMin: string;
  cycleMin: string;
  activity: string;
  rfidTag?: string;
  totalMoved: string;
  lastUpdated: string;
}

export const EquipmentMonitoringView: React.FC<EquipmentMonitoringViewProps> = ({
  fleetState,
  onReassignTruck,
  onToggleTruckIdle,
  onSetCrusherStatus,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const profiles = useMemo<UnifiedProfile[]>(() => {
    const list: UnifiedProfile[] = [];

    fleetState.trucks.forEach((t) => {
      list.push({
        id: t.id,
        category: 'Dump Truck',
        model: t.model,
        status: t.status,
        location: `${t.assignedLoadingPointId} → ${t.destinationId}`,
        material: t.materialName,
        payloadDisplay: `${t.payloadTonnes.toFixed(1)} / ${t.capacityTonnes} t`,
        idleMin: `${(t.idleDurationSec / 60).toFixed(1)} min`,
        cycleMin: `${(t.lastCycleTimeSec / 60).toFixed(1)} min`,
        activity: t.currentActivity,
        rfidTag: t.rfidTagUid,
        totalMoved: `${t.totalTonnesMoved.toLocaleString()} t (${t.completedCycles} trips)`,
        lastUpdated: t.lastUpdated,
      });
    });

    fleetState.excavators.forEach((e) => {
      list.push({
        id: e.id,
        category: 'Excavator',
        model: e.model,
        status: e.status,
        location: e.assignedLoadingPointId,
        material: e.materialName,
        payloadDisplay: `${e.bucketCapacityTonnes} t bucket`,
        idleMin: `${(e.idleDurationSec / 60).toFixed(1)} min`,
        cycleMin: '—',
        activity: e.currentActivity,
        totalMoved: `${e.totalTonnesLoaded.toLocaleString()} t loaded`,
        lastUpdated: e.lastUpdated,
      });
    });

    fleetState.loaders.forEach((l) => {
      list.push({
        id: l.id,
        category: 'Loader',
        model: l.model,
        status: l.status,
        location: l.assignedZoneId,
        material: l.materialName,
        payloadDisplay: `${l.bucketCapacityTonnes} t bucket`,
        idleMin: `${(l.idleDurationSec / 60).toFixed(1)} min`,
        cycleMin: '—',
        activity: l.currentActivity,
        totalMoved: `${l.totalTonnesReclaimed.toLocaleString()} t reclaimed`,
        lastUpdated: l.lastUpdated,
      });
    });

    fleetState.dozers.forEach((d) => {
      list.push({
        id: d.id,
        category: 'Dozer',
        model: d.model,
        status: d.status,
        location: d.assignedZoneId,
        material: d.materialName,
        payloadDisplay: 'Grading Blade',
        idleMin: `${(d.idleDurationSec / 60).toFixed(1)} min`,
        cycleMin: '—',
        activity: d.currentActivity,
        totalMoved: 'Bench / Dump Support',
        lastUpdated: d.lastUpdated,
      });
    });

    list.push({
      id: fleetState.crusher.id,
      category: 'Crusher',
      model: 'Primary Jaw Crusher',
      status: fleetState.crusher.status === 'Operational' ? 'Active' : fleetState.crusher.status === 'Reduced Capacity' ? 'Waiting' : 'Offline',
      location: 'Surface Crusher Pad',
      material: 'Mineral Ore Feed',
      payloadDisplay: `${fleetState.crusher.currentThroughputTph} / ${fleetState.crusher.ratedCapacityTph} t/hr`,
      idleMin: '0.0 min',
      cycleMin: `${(fleetState.crusher.avgUnloadingSec / 60).toFixed(1)} min unload`,
      activity: `Hopper Fill ${Math.round(fleetState.crusher.hopperFillPct)}% · ${fleetState.crusher.status}`,
      totalMoved: `${fleetState.crusher.materialReceivedTonnes.toLocaleString()} t crushed`,
      lastUpdated: fleetState.lastUpdated,
    });

    return list;
  }, [fleetState]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles.filter((p) => {
      if (categoryFilter !== 'ALL' && p.category !== categoryFilter) return false;
      if (statusFilter !== 'ALL' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        p.model.toLowerCase().includes(q) ||
        p.location.toLowerCase().includes(q) ||
        p.material.toLowerCase().includes(q) ||
        p.activity.toLowerCase().includes(q)
      );
    });
  }, [profiles, search, categoryFilter, statusFilter]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? null,
    [profiles, selectedId]
  );

  const selectedTruck = useMemo(
    () => (selectedProfile?.category === 'Dump Truck' ? fleetState.trucks.find((t) => t.id === selectedProfile.id) : null),
    [selectedProfile, fleetState.trucks]
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">Equipment Monitoring &amp; Unit Profiles</h2>
          <p className="text-xs text-slate-400">
            Real-time operational telemetry across Dump Trucks, Excavators, Wheel Loaders, Track Dozers, and Primary Crusher.
          </p>
        </div>
        <div className="font-mono text-xs text-slate-400 tabular-nums">
          {filtered.length} of {profiles.length} units shown
        </div>
      </div>

      {/* Category & Search Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#263040] bg-[#12171F] p-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search equipment ID, model, zone, or material..."
            className="w-full rounded-md border border-[#263040] bg-[#0A0D12] pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500 mr-1" />
          {['ALL', 'Dump Truck', 'Excavator', 'Loader', 'Dozer', 'Crusher'].map((cat) => (
            <button
              key={cat}
              onClick={() => setCategoryFilter(cat)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                categoryFilter === cat
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'bg-[#19202B] text-slate-300 hover:text-white'
              }`}
            >
              {cat === 'ALL' ? 'All Units' : cat}
            </button>
          ))}
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-md border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
        >
          <option value="ALL">All Statuses</option>
          <option value="Active">Active</option>
          <option value="Loading">Loading</option>
          <option value="Travelling">Travelling</option>
          <option value="Waiting">Waiting</option>
          <option value="Unloading">Unloading</option>
          <option value="Idle">Idle</option>
          <option value="Offline">Offline</option>
        </select>
      </div>

      {/* Main Table + Profile Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div
          className={`${
            selectedProfile ? 'xl:col-span-2' : 'xl:col-span-3'
          } rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden`}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase tracking-wider text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-4 py-2.5">Equipment ID</th>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Assigned Location</th>
                  <th className="px-4 py-2.5">Material</th>
                  <th className="px-4 py-2.5">Payload / Rate</th>
                  <th className="px-4 py-2.5">Idle</th>
                  <th className="px-4 py-2.5">Cycle Time</th>
                  <th className="px-4 py-2.5">Last Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {filtered.map((p) => {
                  const isSel = selectedId === p.id;
                  return (
                    <tr
                      key={p.id}
                      onClick={() => setSelectedId(p.id)}
                      className={`cursor-pointer transition-colors ${
                        isSel ? 'bg-amber-500/10' : 'hover:bg-[#19202B]/70'
                      }`}
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-white">{p.id}</div>
                        <div className="text-[11px] text-slate-500">{p.model}</div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-300">{p.category}</td>
                      <td className="px-4 py-2.5">
                        <StatusText status={p.status as any} />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-300">{p.location}</td>
                      <td className="px-4 py-2.5 text-slate-300">{p.material}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-200">{p.payloadDisplay}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-300">{p.idleMin}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-300">{p.cycleMin}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                        {new Date(p.lastUpdated).toLocaleTimeString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Detailed Equipment Profile Drawer */}
        {selectedProfile && (
          <div className="rounded-lg border border-amber-500/35 bg-[#12171F] p-5 space-y-4 h-fit">
            <div className="flex items-start justify-between border-b border-[#263040] pb-3">
              <div>
                <div className="font-mono text-base font-semibold text-amber-400">{selectedProfile.id}</div>
                <div className="text-xs text-slate-400">
                  {selectedProfile.category} · {selectedProfile.model}
                </div>
              </div>
              <button
                onClick={() => setSelectedId(null)}
                className="rounded p-1 text-slate-400 hover:bg-[#19202B] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
                <div className="text-[10px] uppercase text-slate-500">Status</div>
                <div className="mt-1 font-medium text-white">{selectedProfile.status}</div>
              </div>
              <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
                <div className="text-[10px] uppercase text-slate-500">Material Stream</div>
                <div className="mt-1 font-medium text-white">{selectedProfile.material}</div>
              </div>
              <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
                <div className="text-[10px] uppercase text-slate-500">Payload / Capacity</div>
                <div className="mt-1 font-mono text-white tabular-nums">{selectedProfile.payloadDisplay}</div>
              </div>
              <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
                <div className="text-[10px] uppercase text-slate-500">Shift Production</div>
                <div className="mt-1 font-mono text-white tabular-nums">{selectedProfile.totalMoved}</div>
              </div>
            </div>

            <div className="space-y-1.5 text-xs border-t border-[#263040] pt-3">
              <div className="flex justify-between">
                <span className="text-slate-400">Assigned Location</span>
                <span className="font-mono text-slate-200">{selectedProfile.location}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Idle Duration</span>
                <span className="font-mono text-slate-200">{selectedProfile.idleMin}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Cycle Time</span>
                <span className="font-mono text-slate-200">{selectedProfile.cycleMin}</span>
              </div>
              {selectedProfile.rfidTag && (
                <div className="flex justify-between">
                  <span className="text-slate-400">RFID Tag UID</span>
                  <span className="font-mono text-amber-300">{selectedProfile.rfidTag}</span>
                </div>
              )}
              <div className="pt-1 text-slate-400">{selectedProfile.activity}</div>
            </div>

            {selectedTruck && (
              <div className="border-t border-[#263040] pt-3 space-y-2.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Supervisor Dispatch Controls
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fleetState.loadingZones
                    .filter((z) => z.active)
                    .map((z) => (
                      <button
                        key={z.id}
                        onClick={() => onReassignTruck(selectedTruck.id, z.id)}
                        className={`rounded border px-2.5 py-1 font-mono text-[11px] ${
                          selectedTruck.assignedLoadingPointId === z.id
                            ? 'border-amber-500 bg-amber-500/20 text-amber-200'
                            : 'border-[#263040] bg-[#0A0D12] text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {z.id} ({z.materialName})
                      </button>
                    ))}
                </div>
                <button
                  onClick={() => onToggleTruckIdle(selectedTruck.id)}
                  className="w-full rounded border border-[#263040] bg-[#19202B] py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/50"
                >
                  {selectedTruck.phase === 'idle' ? 'Resume Haulage Assignment' : 'Stage Truck Idle (Demo)'}
                </button>
              </div>
            )}

            {selectedProfile.category === 'Crusher' && (
              <div className="border-t border-[#263040] pt-3 space-y-2">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Crusher Operating State (Simulation Test)
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['Operational', 'Reduced Capacity', 'Maintenance Hold'] as const).map((st) => (
                    <button
                      key={st}
                      onClick={() => onSetCrusherStatus(st)}
                      className={`rounded border px-2 py-1.5 text-[11px] font-medium ${
                        fleetState.crusher.status === st
                          ? 'border-amber-500 bg-amber-500/20 text-amber-200'
                          : 'border-[#263040] bg-[#0A0D12] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
