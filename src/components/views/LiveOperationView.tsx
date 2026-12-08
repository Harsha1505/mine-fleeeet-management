import React, { useState } from 'react';
import {
  AlertTriangle,
  Compass,
  Layers,
  Map as MapIcon,
  Mountain,
  Sliders,
} from 'lucide-react';
import type { TerrainSurface } from '../../engine/terrainEngine';
import type {
  FleetStateSnapshot,
  HaulRoadConfig,
  MineConfig,
  NavSection,
  SpatialSelectionPoint,
  TerrainViewMode,
} from '../../engine/types';
import { ContourMap2D } from '../mine3d/ContourMap2D';
import { IsometricMineViewport, type SelectedEntity } from '../mine3d/IsometricMineViewport';

interface LiveOperationViewProps {
  activeMine: MineConfig | null;
  fleetState: FleetStateSnapshot;
  terrainSurface: TerrainSurface;
  haulRoads: HaulRoadConfig[];
  onTogglePause: () => void;
  onChangeSpeed: (speed: number) => void;
  onReassignTruck: (truckId: string, zoneId: string) => void;
  onRequestLodUpgrade: (level: 0 | 1 | 2) => void;
  onNavigate?: (section: NavSection) => void;
}

const VIEW_MODES: Array<{ id: TerrainViewMode; label: string }> = [
  { id: '3d-terrain', label: '3D Terrain' },
  { id: 'topographic', label: 'Topographic' },
  { id: 'bench', label: 'Bench View' },
  { id: 'haul-road', label: 'Haul Roads' },
  { id: 'equipment', label: 'Equipment' },
  { id: 'geological', label: 'Geological' },
  { id: 'ob-mineral', label: 'OB & Mineral' },
];

export const LiveOperationView: React.FC<LiveOperationViewProps> = ({
  activeMine,
  fleetState,
  terrainSurface,
  haulRoads,
  onTogglePause,
  onChangeSpeed,
  onReassignTruck,
  onRequestLodUpgrade,
  onNavigate,
}) => {
  const [viewMode, setViewMode] = useState<TerrainViewMode>('3d-terrain');
  const [verticalExaggeration, setVerticalExaggeration] = useState<number>(1.0);
  const [terrainOpacity, setTerrainOpacity] = useState<number>(1.0);
  const [contourIntervalM, setContourIntervalM] = useState<number>(5);
  const [showContours, setShowContours] = useState<boolean>(true);
  const [showBenchLabels, setShowBenchLabels] = useState<boolean>(true);
  const [show2DContourPane, setShow2DContourPane] = useState<boolean>(true);
  const [selectedPoint, setSelectedPoint] = useState<SpatialSelectionPoint | null>(null);
  const [externalEntity, setExternalEntity] = useState<SelectedEntity | null>(null);

  const contourColorMode =
    viewMode === 'bench'
      ? 'bench'
      : viewMode === 'geological'
        ? 'geological'
        : 'topographic';

  return (
    <div className="space-y-3.5">
      {/* Header & Provenance Context */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Live Open-Cast Mine Operations — 3D DEM Terrain & Synchronized 2D Contours
          </h2>
          <p className="text-xs text-slate-400">
            {activeMine?.name || fleetState.mineName} · {terrainSurface.sourceLabel}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShow2DContourPane((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
              show2DContourPane
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-[#263040] bg-[#12171F] text-slate-300 hover:text-white'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            {show2DContourPane ? 'Hide 2D Contours' : 'Show 2D Contours'}
          </button>

          {onNavigate && (
            <button
              onClick={() => onNavigate('geological-maps')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:border-sky-500/60"
            >
              <MapIcon className="h-3.5 w-3.5" />
              Upload DEM / Survey Maps
            </button>
          )}
        </div>
      </div>

      {/* Explicit Provisional / Interpolated Survey Disclaimer Strip */}
      {terrainSurface.isProvisional && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              <strong>PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA:</strong> Displaying irregular multi-bench limestone quarry geometry. Upload an Elevation GeoTIFF DEM or surveyed Bench Contours in <em>Geological Maps</em> to reconstruct verified mine topography.
            </span>
          </div>
          <span className="font-mono text-[11px] text-amber-300 shrink-0">
            CRS {terrainSurface.crsCode}
          </span>
        </div>
      )}

      {/* Compact Terrain & Visualization Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#263040] bg-[#12171F] px-3 py-2">
        {/* 7 Visualization Modes */}
        <div className="flex flex-wrap items-center gap-1">
          <Mountain className="h-3.5 w-3.5 text-amber-400 mr-1 shrink-0" />
          {VIEW_MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => setViewMode(m.id)}
              className={`rounded px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                viewMode === m.id
                  ? 'bg-amber-500 text-black font-semibold'
                  : 'text-slate-300 hover:bg-[#1B2330] hover:text-white'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Terrain Analysis Sliders & Contour Controls */}
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
          <label className="flex items-center gap-1.5 whitespace-nowrap">
            <Sliders className="h-3 w-3 text-slate-400" />
            <span>Exag</span>
            <input
              type="range"
              min={0.5}
              max={2.5}
              step={0.1}
              value={verticalExaggeration}
              onChange={(e) => setVerticalExaggeration(Number(e.target.value))}
              className="w-16 accent-amber-500"
            />
            <span className="font-mono text-amber-300 w-7 tabular-nums">{verticalExaggeration.toFixed(1)}×</span>
          </label>

          <label className="flex items-center gap-1.5 whitespace-nowrap">
            <span>Opacity</span>
            <input
              type="range"
              min={0.45}
              max={1.0}
              step={0.05}
              value={terrainOpacity}
              onChange={(e) => setTerrainOpacity(Number(e.target.value))}
              className="w-14 accent-amber-500"
            />
            <span className="font-mono text-slate-300 w-8 tabular-nums">{Math.round(terrainOpacity * 100)}%</span>
          </label>

          <div className="flex items-center gap-1">
            <Layers className="h-3 w-3 text-slate-400" />
            <select
              value={contourIntervalM}
              onChange={(e) => setContourIntervalM(Number(e.target.value))}
              className="rounded border border-[#263040] bg-[#0A0D12] px-1.5 py-0.5 font-mono text-[11px] text-slate-200"
            >
              <option value={2}>2m CI</option>
              <option value={5}>5m CI</option>
              <option value={10}>10m CI</option>
            </select>
            <button
              onClick={() => setShowContours((v) => !v)}
              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                showContours
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                  : 'border-[#263040] text-slate-400'
              }`}
            >
              Contours
            </button>
            <button
              onClick={() => setShowBenchLabels((v) => !v)}
              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                showBenchLabels
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                  : 'border-[#263040] text-slate-400'
              }`}
            >
              Benches
            </button>
          </div>
        </div>
      </div>

      {/* Main Synchronized 3D DEM + 2D Contour Workspace */}
      <div className={`grid grid-cols-1 gap-3.5 ${show2DContourPane ? 'xl:grid-cols-12' : ''}`}>
        <div className={show2DContourPane ? 'xl:col-span-8' : 'w-full'}>
          <IsometricMineViewport
            fleetState={fleetState}
            terrainSurface={terrainSurface}
            haulRoads={haulRoads}
            viewMode={viewMode}
            verticalExaggeration={verticalExaggeration}
            terrainOpacity={terrainOpacity}
            contourIntervalM={contourIntervalM}
            showContours={showContours}
            showBenchLabels={showBenchLabels}
            selectedPoint={selectedPoint}
            externalSelectedEntity={externalEntity}
            onSelectPoint={setSelectedPoint}
            onTogglePause={onTogglePause}
            onChangeSpeed={onChangeSpeed}
            onReassignTruck={onReassignTruck}
            onRequestLodUpgrade={onRequestLodUpgrade}
          />
        </div>

        {show2DContourPane && (
          <div className="xl:col-span-4 h-[460px] xl:h-[630px] flex flex-col gap-3">
            <div className="flex-1 min-h-0">
              <ContourMap2D
                surface={terrainSurface}
                fleetState={fleetState}
                haulRoads={haulRoads}
                contourIntervalM={contourIntervalM}
                colorMode={contourColorMode}
                showBenchLabels={showBenchLabels}
                selectedPoint={selectedPoint}
                onSelectPoint={setSelectedPoint}
                onSelectEquipment={(type, id) => setExternalEntity({ type, id })}
              />
            </div>

            {/* Selected Location / Bench Telemetry Summary */}
            <div className="rounded-lg border border-[#263040] bg-[#12171F] p-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#263040] pb-1.5">
                <span className="font-semibold text-white">Spatial Inspection Readout</span>
                <span className="font-mono text-[10px] text-slate-400">
                  {fleetState.trucks.length}T · {fleetState.excavators.length}EX · {fleetState.loaders.length}LD · {fleetState.dozers.length}DZ
                </span>
              </div>
              {selectedPoint ? (
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
                  <div className="text-slate-400">Elevation</div>
                  <div className="text-right text-amber-300 font-semibold">
                    {selectedPoint.elevationM.toFixed(1)} mRL
                  </div>
                  <div className="text-slate-400">Bench / Zone</div>
                  <div className="text-right text-slate-200 truncate">
                    {selectedPoint.label || selectedPoint.benchTag || 'Surface'}
                  </div>
                  <div className="text-slate-400">WGS84 Lat/Lng</div>
                  <div className="text-right text-slate-300">
                    {selectedPoint.lat.toFixed(5)}, {selectedPoint.lng.toFixed(5)}
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-[11px] text-slate-400">
                  Select any bench chip, contour location, or terrain surface point to cross-highlight coordinates and elevation across both 2D and 3D views.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
