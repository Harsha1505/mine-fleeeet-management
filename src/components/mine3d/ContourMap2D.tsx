import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Compass, Crosshair } from 'lucide-react';
import {
  extractContourSegments,
  formatProjectedCoordinates,
  getElevationColorRgb,
  localXZToLatLng,
  sampleTerrainAtXZ,
  type TerrainSurface,
} from '../../engine/terrainEngine';
import type {
  FleetStateSnapshot,
  HaulRoadConfig,
  SpatialSelectionPoint,
} from '../../engine/types';

interface ContourMap2DProps {
  surface: TerrainSurface;
  fleetState: FleetStateSnapshot;
  haulRoads: HaulRoadConfig[];
  contourIntervalM: number;
  colorMode: 'natural' | 'topographic' | 'bench' | 'geological';
  showBenchLabels: boolean;
  selectedPoint: SpatialSelectionPoint | null;
  onSelectPoint: (pt: SpatialSelectionPoint) => void;
  onSelectEquipment?: (type: 'truck' | 'excavator' | 'loader' | 'dozer' | 'crusher' | 'zone', id: string) => void;
}

export const ContourMap2D: React.FC<ContourMap2DProps> = ({
  surface,
  fleetState,
  haulRoads,
  contourIntervalM,
  colorMode,
  showBenchLabels,
  selectedPoint,
  onSelectPoint,
  onSelectEquipment,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoverInfo, setHoverInfo] = useState<{
    lat: number;
    lng: number;
    elevM: number;
    benchTag: string;
  } | null>(null);

  // Pre-compute contour segments & offscreen raster whenever surface / interval / colorMode changes
  const contourSegments = useMemo(
    () => extractContourSegments(surface, contourIntervalM, 1.0, surface.width >= 180 ? 2 : 1),
    [surface, contourIntervalM]
  );

  const rasterBitmapCanvas = useMemo(() => {
    const off = document.createElement('canvas');
    off.width = surface.width;
    off.height = surface.height;
    const ctx = off.getContext('2d');
    if (!ctx) return off;

    const img = ctx.createImageData(surface.width, surface.height);
    const data = img.data;
    const { width, height, elevationsM, worldYGrid, minElevationM, maxElevationM, worldWidth, worldDepth } = surface;
    const cellW = worldWidth / (width - 1);
    const cellH = worldDepth / (height - 1);

    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const idx = r * width + c;
        const cPrev = Math.max(0, c - 1);
        const cNext = Math.min(width - 1, c + 1);
        const rPrev = Math.max(0, r - 1);
        const rNext = Math.min(height - 1, r + 1);
        const dydx = (worldYGrid[r * width + cNext] - worldYGrid[r * width + cPrev]) / ((cNext - cPrev) * cellW || 1);
        const dydz = (worldYGrid[rNext * width + c] - worldYGrid[rPrev * width + c]) / ((rNext - rPrev) * cellH || 1);
        const slopeDeg = (Math.atan(Math.hypot(dydx, dydz)) * 180) / Math.PI;

        const [cr, cg, cb] = getElevationColorRgb(
          elevationsM[idx],
          minElevationM,
          maxElevationM,
          slopeDeg,
          colorMode === 'natural' ? 'topographic' : colorMode
        );
        // Subtle hillshade modulation (NW sun illumination)
        const shade = Math.max(0.74, Math.min(1.16, 0.96 - dydx * 0.25 - dydz * 0.25));
        const p = idx * 4;
        data[p] = Math.min(255, Math.round(cr * shade));
        data[p + 1] = Math.min(255, Math.round(cg * shade));
        data[p + 2] = Math.min(255, Math.round(cb * shade));
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return off;
  }, [surface, colorMode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 360;
    const h = canvas.clientHeight || 300;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const worldToCanvas = (x: number, z: number): [number, number] => {
      const u = (x + surface.worldWidth * 0.5) / surface.worldWidth;
      const v = (z + surface.worldDepth * 0.5) / surface.worldDepth;
      return [u * w, v * h];
    };

    // 1. Hypsometric hillshaded elevation raster
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(rasterBitmapCanvas, 0, 0, w, h);

    // 2. Subtle coordinate grid overlay
    ctx.strokeStyle = 'rgba(10, 13, 18, 0.18)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = (w * i) / 4;
      const gy = (h * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    // 3. Marching-squares topographic contour lines
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.42)';
    ctx.lineWidth = 0.85;
    for (const seg of contourSegments) {
      if (seg.isIndex) continue;
      const [x1, y1] = worldToCanvas(seg.x1, seg.z1);
      const [x2, y2] = worldToCanvas(seg.x2, seg.z2);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.82)';
    ctx.lineWidth = 1.4;
    for (const seg of contourSegments) {
      if (!seg.isIndex) continue;
      const [x1, y1] = worldToCanvas(seg.x1, seg.z1);
      const [x2, y2] = worldToCanvas(seg.x2, seg.z2);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();

    // 4. Shared Haul Road Corridors
    for (const road of haulRoads) {
      if (!road.active || road.waypoints.length < 2) continue;
      ctx.beginPath();
      road.waypoints.forEach((wp, idx) => {
        const [cx, cy] = worldToCanvas(wp.x, wp.z);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.strokeStyle = road.materialStream === 'Mineral' ? '#38BDF8' : '#F59E0B';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 5. Operational Zones (Loading Faces & Primary Crusher)
    for (const z of fleetState.loadingZones) {
      const [zx, zy] = worldToCanvas(z.position.x, z.position.z);
      ctx.beginPath();
      ctx.arc(zx, zy, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = z.materialType === 'Mineral' ? 'rgba(56, 189, 248, 0.25)' : 'rgba(245, 158, 11, 0.25)';
      ctx.fill();
      ctx.strokeStyle = z.materialType === 'Mineral' ? '#38BDF8' : '#F59E0B';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.font = '600 9px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(z.id, zx + 7, zy + 3);
    }

    // Crusher station square marker
    const [crX, crY] = worldToCanvas(fleetState.crusher.position.x, fleetState.crusher.position.z);
    ctx.fillStyle = '#0EA5E9';
    ctx.strokeStyle = '#0A0D12';
    ctx.lineWidth = 1.4;
    ctx.fillRect(crX - 5, crY - 5, 10, 10);
    ctx.strokeRect(crX - 5, crY - 5, 10, 10);
    ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = '#E0F2FE';
    ctx.fillText(fleetState.crusher.id, crX - 12, crY - 8);

    // 6. Bench Elevation Labels (when toggled)
    if (showBenchLabels) {
      ctx.font = '600 9px ui-monospace, SFMono-Regular, monospace';
      for (const b of surface.benches) {
        const [bx, by] = worldToCanvas(b.worldX, b.worldZ);
        const tag = `${b.id} · ${b.elevationM}m`;
        const tw = ctx.measureText(tag).width;
        ctx.fillStyle = 'rgba(10, 13, 18, 0.82)';
        ctx.fillRect(bx - tw / 2 - 4, by - 16, tw + 8, 13);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx - tw / 2 - 4, by - 16, tw + 8, 13);
        ctx.fillStyle = '#FDE68A';
        ctx.fillText(tag, bx - tw / 2, by - 6.5);
      }
    }

    // 7. Live Equipment Positions (Excavators, Loaders, Dozers, Dump Trucks)
    for (const ex of fleetState.excavators) {
      const [exX, exY] = worldToCanvas(ex.worldPos.x, ex.worldPos.z);
      ctx.fillStyle = '#F59E0B';
      ctx.beginPath();
      ctx.moveTo(exX, exY - 4.5);
      ctx.lineTo(exX + 4, exY + 3.5);
      ctx.lineTo(exX - 4, exY + 3.5);
      ctx.closePath();
      ctx.fill();
    }

    for (const t of fleetState.trucks) {
      const [tx, ty] = worldToCanvas(t.worldPos.x, t.worldPos.z);
      ctx.beginPath();
      ctx.arc(tx, ty, 3.6, 0, Math.PI * 2);
      ctx.fillStyle =
        t.status === 'Waiting'
          ? '#EAB308'
          : t.status === 'Idle'
            ? '#94A3B8'
            : t.status === 'Offline'
              ? '#EF4444'
              : t.materialType === 'Mineral'
                ? '#38BDF8'
                : '#FB923C';
      ctx.fill();
      ctx.strokeStyle = '#0A0D12';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // 8. Synchronized Selection Crosshair (2D <-> 3D highlight)
    if (selectedPoint) {
      const [sx, sy] = worldToCanvas(selectedPoint.x, selectedPoint.z);
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sx, sy, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx - 13, sy);
      ctx.lineTo(sx + 13, sy);
      ctx.moveTo(sx, sy - 13);
      ctx.lineTo(sx, sy + 13);
      ctx.stroke();
    }
  }, [surface, rasterBitmapCanvas, contourSegments, haulRoads, fleetState, showBenchLabels, selectedPoint]);

  const handleCanvasEvent = (ev: React.MouseEvent<HTMLCanvasElement>, isClick: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    const x = (u - 0.5) * surface.worldWidth;
    const z = (v - 0.5) * surface.worldDepth;
    const sample = sampleTerrainAtXZ(surface, x, z, 1.0);
    const { lat, lng } = localXZToLatLng(x, z, surface);

    if (!isClick) {
      setHoverInfo({ lat, lng, elevM: sample.elevationM, benchTag: sample.benchTag });
      return;
    }

    // Check if user clicked close to a truck or loading zone first
    if (onSelectEquipment) {
      for (const t of fleetState.trucks) {
        if (Math.hypot(t.worldPos.x - x, t.worldPos.z - z) < 3.0) {
          onSelectEquipment('truck', t.id);
          break;
        }
      }
    }

    onSelectPoint({
      x,
      z,
      worldY: sample.worldY,
      elevationM: sample.elevationM,
      lat,
      lng,
      benchTag: sample.benchTag,
      source: '2d',
    });
  };

  const projected = hoverInfo
    ? formatProjectedCoordinates(hoverInfo.lat, hoverInfo.lng, surface.crsCode)
    : null;

  return (
    <div className="flex flex-col rounded-lg border border-[#263040] bg-[#0D1118] overflow-hidden h-full">
      <div className="flex items-center justify-between border-b border-[#263040] bg-[#12171F] px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <Compass className="h-3.5 w-3.5 text-amber-400 shrink-0" />
          <span className="text-xs font-semibold text-white truncate">
            Synchronized 2D Topographic Contour Map
          </span>
        </div>
        <span className="font-mono text-[10px] text-slate-400 shrink-0">
          {contourIntervalM}m CI · {surface.crsCode}
        </span>
      </div>

      {/* Quick Bench Jump Chips */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[#1E2633] bg-[#0A0D12] px-2.5 py-1.5">
        {surface.benches.map((b) => (
          <button
            key={b.id}
            onClick={() => {
              const sample = sampleTerrainAtXZ(surface, b.worldX, b.worldZ, 1.0);
              const { lat, lng } = localXZToLatLng(b.worldX, b.worldZ, surface);
              onSelectPoint({
                x: b.worldX,
                z: b.worldZ,
                worldY: sample.worldY,
                elevationM: sample.elevationM,
                lat,
                lng,
                label: b.label,
                benchTag: b.label,
                source: '2d',
              });
            }}
            className="rounded border border-[#263040] bg-[#12171F] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-amber-500/60 hover:text-amber-300 transition-colors"
          >
            {b.id} · {b.elevationM}m
          </button>
        ))}
      </div>

      {/* Interactive 2D Contour Canvas */}
      <div className="relative flex-1 min-h-[250px] bg-[#0A0D12]">
        <canvas
          ref={canvasRef}
          onMouseMove={(e) => handleCanvasEvent(e, false)}
          onMouseLeave={() => setHoverInfo(null)}
          onClick={(e) => handleCanvasEvent(e, true)}
          className="h-full w-full block cursor-crosshair"
        />

        {/* North Indicator */}
        <div className="pointer-events-none absolute top-2 right-2 rounded border border-[#263040] bg-[#0A0D12]/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
          N ↑
        </div>

        {/* Elevation Scale Bar */}
        <div className="pointer-events-none absolute bottom-2 left-2 rounded border border-[#263040] bg-[#0A0D12]/90 px-2 py-1 text-[10px] font-mono text-slate-300">
          <div className="flex items-center gap-2">
            <span>{Math.round(surface.minElevationM)} mRL</span>
            <div
              className="h-2 w-20 rounded-sm"
              style={{
                background:
                  'linear-gradient(90deg, #224E6C 0%, #367E7C 28%, #8A9E60 56%, #C49C56 80%, #A86044 100%)',
              }}
            />
            <span>{Math.round(surface.maxElevationM)} mRL</span>
          </div>
        </div>
      </div>

      {/* Live 2D<->3D Coordinate & Elevation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#263040] bg-[#12171F] px-3 py-1.5 text-[10px] font-mono text-slate-400">
        {hoverInfo && projected ? (
          <>
            <span className="text-amber-300 tabular-nums">
              {hoverInfo.elevM.toFixed(1)} mRL · {hoverInfo.benchTag}
            </span>
            <span className="tabular-nums">
              {projected.eastingLabel} · {projected.northingLabel}
            </span>
          </>
        ) : (
          <span className="flex items-center gap-1.5 text-slate-400">
            <Crosshair className="h-3 w-3 text-amber-400" />
            Click any bench or terrain point on 2D contour map to focus 3D mine view
          </span>
        )}
      </div>
    </div>
  );
};
