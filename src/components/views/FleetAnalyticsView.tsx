import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeDailyComparisonTrend,
  computeEquipmentUtilizationChart,
  computeTruckCycleBreakdown,
  filterCyclesByRange,
} from '../../engine/kpiCalculator';
import type { FleetStateSnapshot } from '../../engine/types';

interface FleetAnalyticsViewProps {
  fleetState: FleetStateSnapshot;
}

export const FleetAnalyticsView: React.FC<FleetAnalyticsViewProps> = ({ fleetState }) => {
  const [range, setRange] = useState<'today' | '7d' | '14d'>('today');
  const [materialFilter, setMaterialFilter] = useState<'ALL' | 'Mineral' | 'Overburden'>('ALL');

  const filteredCycles = useMemo(() => {
    const byRange = filterCyclesByRange(fleetState.cycles, range);
    if (materialFilter === 'ALL') return byRange;
    return byRange.filter((c) => c.materialType === materialFilter);
  }, [fleetState.cycles, range, materialFilter]);

  const dailyTrend = useMemo(
    () =>
      computeDailyComparisonTrend(
        fleetState.cycles,
        fleetState.thresholds.plannedShiftMineralTonnes + fleetState.thresholds.plannedShiftObTonnes,
        range === 'today' ? 7 : range === '7d' ? 7 : 14
      ),
    [fleetState.cycles, fleetState.thresholds, range]
  );

  const cycleBreakdown = useMemo(() => computeTruckCycleBreakdown(filteredCycles), [filteredCycles]);
  const utilData = useMemo(() => computeEquipmentUtilizationChart(fleetState), [fleetState]);

  const summary = useMemo(() => {
    const mineral = Math.round(
      filteredCycles.filter((c) => c.materialType === 'Mineral').reduce((s, c) => s + c.payloadTonnes, 0)
    );
    const ob = Math.round(
      filteredCycles.filter((c) => c.materialType === 'Overburden').reduce((s, c) => s + c.payloadTonnes, 0)
    );
    const avgCycle = filteredCycles.length
      ? (filteredCycles.reduce((s, c) => s + c.totalCycleSec, 0) / filteredCycles.length / 60).toFixed(1)
      : '0.0';
    return { mineral, ob, total: mineral + ob, trips: filteredCycles.length, avgCycle };
  }, [filteredCycles]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Fleet Analytics &amp; Material Movement Intelligence
          </h2>
          <p className="text-xs text-slate-400">
            Mineral vs Overburden tonnage trends, truck haulage cycle breakdown, and equipment utilization benchmarks.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-md border border-[#263040] bg-[#12171F] p-0.5">
            {(
              [
                { id: 'today', label: 'Current Shift' },
                { id: '7d', label: 'Last 7 Days' },
                { id: '14d', label: 'Last 14 Days' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                onClick={() => setRange(opt.id)}
                className={`rounded px-2.5 py-1 font-medium ${
                  range === opt.id ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            value={materialFilter}
            onChange={(e) => setMaterialFilter(e.target.value as any)}
            className="rounded-md border border-[#263040] bg-[#12171F] px-2.5 py-1.5 text-white"
          >
            <option value="ALL">All Materials</option>
            <option value="Mineral">Mineral Only</option>
            <option value="Overburden">Overburden Only</option>
          </select>
        </div>
      </div>

      {/* Totals Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase text-slate-400">Total Material Moved</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">
            {summary.total.toLocaleString()} t
          </div>
          <div className="mt-1 text-[11px] text-slate-500">{summary.trips.toLocaleString()} completed cycles</div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase text-slate-400">Mineral Tonnage</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-sky-400 tabular-nums">
            {summary.mineral.toLocaleString()} t
          </div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase text-slate-400">Overburden Tonnage</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-amber-400 tabular-nums">
            {summary.ob.toLocaleString()} t
          </div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="text-[11px] uppercase text-slate-400">Mean Haul Cycle Time</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
            {summary.avgCycle} min
          </div>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <h3 className="font-display text-sm font-semibold text-white mb-3">
            Daily Production — Mineral vs Overburden (Tonnes)
          </h3>
          <div className="h-[270px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dailyTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E2633" />
                <XAxis dataKey="day" stroke="#94A3B8" fontSize={11} />
                <YAxis stroke="#94A3B8" fontSize={11} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#12171F', borderColor: '#263040', fontSize: '12px' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar dataKey="mineral" name="Mineral (t)" stackId="a" fill="#38BDF8" />
                <Bar dataKey="overburden" name="Overburden (t)" stackId="a" fill="#F59E0B" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <h3 className="font-display text-sm font-semibold text-white mb-3">
            Cycle Time Breakdown per Truck (Minutes)
          </h3>
          <div className="h-[270px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cycleBreakdown}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E2633" />
                <XAxis dataKey="truckId" stroke="#94A3B8" fontSize={11} />
                <YAxis stroke="#94A3B8" fontSize={11} unit="m" />
                <Tooltip
                  contentStyle={{ backgroundColor: '#12171F', borderColor: '#263040', fontSize: '12px' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar dataKey="loading" name="Loading" stackId="c" fill="#F59E0B" />
                <Bar dataKey="travelLoaded" name="Haul Loaded" stackId="c" fill="#38BDF8" />
                <Bar dataKey="queue" name="Queue Wait" stackId="c" fill="#EF4444" />
                <Bar dataKey="unloading" name="Unload" stackId="c" fill="#22C55E" />
                <Bar dataKey="travelEmpty" name="Return Empty" stackId="c" fill="#64748B" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Equipment Utilization Chart */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
        <h3 className="font-display text-sm font-semibold text-white mb-3">
          Equipment Utilization Across Configured Fleet (%)
        </h3>
        <div className="h-[250px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={utilData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E2633" />
              <XAxis dataKey="id" stroke="#94A3B8" fontSize={10} />
              <YAxis domain={[0, 100]} stroke="#94A3B8" fontSize={11} unit="%" />
              <Tooltip
                contentStyle={{ backgroundColor: '#12171F', borderColor: '#263040', fontSize: '12px' }}
              />
              <Bar dataKey="utilization" name="Utilization (%)" fill="#F59E0B" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
};
