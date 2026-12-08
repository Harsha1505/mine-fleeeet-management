import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Factory,
  Gauge,
  Layers,
  Truck,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { computeHourlyProductionTrend } from '../../engine/kpiCalculator';
import type { TerrainSurface } from '../../engine/terrainEngine';
import type {
  DecisionRecommendation,
  FleetStateSnapshot,
  HaulRoadConfig,
  KpiSnapshot,
  NavSection,
} from '../../engine/types';
import { IsometricMineViewport } from '../mine3d/IsometricMineViewport';
import { PriorityText } from '../shared/StatusText';

interface OverviewDashboardViewProps {
  fleetState: FleetStateSnapshot;
  terrainSurface: TerrainSurface;
  haulRoads: HaulRoadConfig[];
  kpis: KpiSnapshot;
  recommendations: DecisionRecommendation[];
  onNavigate: (section: NavSection) => void;
  onTogglePause: () => void;
  onChangeSpeed: (speed: number) => void;
  onReassignTruck: (truckId: string, zoneId: string) => void;
}

export const OverviewDashboardView: React.FC<OverviewDashboardViewProps> = ({
  fleetState,
  terrainSurface,
  haulRoads,
  kpis,
  recommendations,
  onNavigate,
  onTogglePause,
  onChangeSpeed,
  onReassignTruck,
}) => {
  const hourlyTrend = useMemo(() => computeHourlyProductionTrend(fleetState), [fleetState]);
  const topAlerts = recommendations.slice(0, 3);

  const kpiCards = [
    {
      label: 'Active Fleet Units',
      value: `${kpis.activeEquipment} / ${kpis.totalEquipment}`,
      sub: `${fleetState.trucks.length}T · ${fleetState.excavators.length}EX · ${fleetState.loaders.length}LD · ${fleetState.dozers.length}DZ`,
      icon: Truck,
      accent: 'text-amber-400',
    },
    {
      label: 'Mineral Moved (Shift)',
      value: `${kpis.mineralMovedTonnes.toLocaleString()} t`,
      sub: `Target ${fleetState.thresholds.plannedShiftMineralTonnes.toLocaleString()} t`,
      icon: Layers,
      accent: 'text-sky-400',
    },
    {
      label: 'Overburden Moved',
      value: `${kpis.obMovedTonnes.toLocaleString()} t`,
      sub: `Stripping Ratio ${kpis.strippingRatio.toFixed(2)} : 1`,
      icon: Factory,
      accent: 'text-amber-300',
    },
    {
      label: 'Fleet Utilization',
      value: `${kpis.equipmentUtilizationPct}%`,
      sub: `Avg Cycle ${kpis.avgTruckCycleTimeMin} min`,
      icon: Gauge,
      accent: 'text-emerald-400',
    },
    {
      label: 'Crusher Utilization',
      value: `${kpis.crusherUtilizationPct}%`,
      sub: `${fleetState.crusher.currentThroughputTph} t/hr · ${kpis.crusherCongestionStatus}`,
      icon: Factory,
      accent: kpis.crusherCongestionStatus === 'Congested' ? 'text-red-400' : 'text-sky-400',
    },
    {
      label: 'Avg Idle & Queues',
      value: `${kpis.avgIdleTimeMin} min`,
      sub: `${kpis.waitingTrucks} queued · ${kpis.crusherQueueCount} at ${fleetState.crusher.id}`,
      icon: Clock,
      accent: kpis.waitingTrucks >= 3 ? 'text-amber-400' : 'text-slate-200',
    },
  ];

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-lg border border-[#263040] bg-[#12171F] p-4 flex flex-col justify-between"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {card.label}
                </span>
                <Icon className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              </div>
              <div className={`mt-2 font-mono text-xl font-semibold tabular-nums ${card.accent}`}>
                {card.value}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 truncate">{card.sub}</div>
            </div>
          );
        })}
      </div>

      {/* Live 3D Mine Preview (shared DEM/Provisional geometry) + Priority Decision Support */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">
                Live Mine Operations Preview — {fleetState.mineName}
              </h3>
              <p className="text-[11px] text-slate-400">
                Synchronized multi-bench terrain preview · {terrainSurface.isProvisional ? 'Provisional Model' : terrainSurface.statusLabel}
              </p>
            </div>
            <button
              onClick={() => onNavigate('live-operation')}
              className="inline-flex items-center gap-1 text-xs font-medium text-amber-400 hover:text-amber-300"
            >
              Full Mine View <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <IsometricMineViewport
            fleetState={fleetState}
            terrainSurface={terrainSurface}
            haulRoads={haulRoads}
            compact
            showBenchLabels={false}
            onTogglePause={onTogglePause}
            onChangeSpeed={onChangeSpeed}
            onReassignTruck={onReassignTruck}
            onOpenFullView={() => onNavigate('live-operation')}
          />
        </div>

        {/* Decision Support Summary */}
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 flex flex-col">
          <div className="flex items-center justify-between border-b border-[#263040] pb-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">
                Advisory Alerts ({recommendations.length})
              </h3>
            </div>
            <button
              onClick={() => onNavigate('decision-support')}
              className="text-xs text-amber-400 hover:underline"
            >
              View All
            </button>
          </div>

          <div className="mt-3 flex-1 space-y-3 overflow-y-auto">
            {topAlerts.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                No congestion, idle, or payload threshold breaches detected.
              </div>
            ) : (
              topAlerts.map((rec) => (
                <div
                  key={rec.id}
                  className="rounded-md border border-[#263040] bg-[#0A0D12] p-3 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{rec.category}</span>
                    <PriorityText priority={rec.priority} />
                  </div>
                  <p className="text-slate-300 leading-snug">{rec.observation}</p>
                  <p className="text-[11px] text-amber-300/90 leading-snug">
                    Advisory: {rec.recommendedAction}
                  </p>
                  <div className="flex items-center justify-between pt-1 text-[10px] font-mono text-slate-500">
                    <span>{rec.targetEntity}</span>
                    <span>{rec.isDemonstration ? 'DEMO DATA · ADVISORY' : 'LIVE SENSOR · ADVISORY'}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Hourly Mineral vs Overburden Movement Chart */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-white">
              Hourly Material Movement — Mineral vs Overburden (Tonnes)
            </h3>
            <p className="text-xs text-slate-400">
              Current shift production cadence compared against planned hourly tonnage target.
            </p>
          </div>
          <button
            onClick={() => onNavigate('analytics')}
            className="text-xs font-medium text-amber-400 hover:underline"
          >
            Open Full Analytics
          </button>
        </div>
        <div className="h-[230px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={hourlyTrend} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E2633" />
              <XAxis dataKey="hour" stroke="#94A3B8" fontSize={11} />
              <YAxis stroke="#94A3B8" fontSize={11} unit="t" />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#12171F',
                  borderColor: '#263040',
                  fontSize: '12px',
                  color: '#EEF2F6',
                }}
              />
              <Area
                type="monotone"
                dataKey="mineral"
                name="Mineral (t)"
                stackId="1"
                stroke="#38BDF8"
                fill="#38BDF8"
                fillOpacity={0.22}
              />
              <Area
                type="monotone"
                dataKey="overburden"
                name="Overburden (t)"
                stackId="1"
                stroke="#F59E0B"
                fill="#F59E0B"
                fillOpacity={0.25}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
};
