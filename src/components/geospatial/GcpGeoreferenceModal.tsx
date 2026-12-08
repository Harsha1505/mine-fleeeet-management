import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import * as pdfjsLib from 'pdfjs-dist';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import type {
  AffineCalibrationResult,
  GcpPointInput,
  GeologicalLayer,
  MineConfig,
} from '../../engine/types';

// Configure local Vite-bundled PDF.js worker (no external CDN dependency)
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

interface GcpGeoreferenceModalProps {
  mine: MineConfig;
  layer: GeologicalLayer;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

const SUPPORTED_CRS = [
  { code: 'EPSG:4326', label: 'WGS84 Lat/Lng (EPSG:4326)' },
  { code: 'EPSG:32644', label: 'UTM Zone 44N / Andhra Pradesh (EPSG:32644)' },
  { code: 'EPSG:32643', label: 'UTM Zone 43N / West India (EPSG:32643)' },
  { code: 'EPSG:32645', label: 'UTM Zone 45N / East India (EPSG:32645)' },
  { code: 'EPSG:3857', label: 'Web Mercator (EPSG:3857)' },
];

export const GcpGeoreferenceModal: React.FC<GcpGeoreferenceModalProps> = ({
  mine,
  layer,
  onClose,
  onSaved,
}) => {
  const isPdf = layer.format === 'PDF';
  const [crsCode, setCrsCode] = useState<string>('EPSG:4326');
  const [imageDims, setImageDims] = useState<{ width: number; height: number }>({
    width: 1000,
    height: 750,
  });
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [loadingPlan, setLoadingPlan] = useState<boolean>(isPdf);

  const [gcps, setGcps] = useState<GcpPointInput[]>(() => {
    if (layer.gcps && layer.gcps.length > 0) {
      return layer.gcps.map((g, idx) => ({
        id: g.id || `GCP-${idx + 1}`,
        label: g.label || `GCP-${idx + 1}`,
        imageX: g.imageX,
        imageY: g.imageY,
        mapLat: g.mapLat,
        mapLng: g.mapLng,
      }));
    }
    return [];
  });
  const [activeGcpIndex, setActiveGcpIndex] = useState<number | null>(null);
  const [preview, setPreview] = useState<AffineCalibrationResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const planImgRef = useRef<HTMLImageElement>(null);
  const mapHostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayGroupRef = useRef<L.LayerGroup | null>(null);

  // Render first page of PDF to data URL using local pdfjs-dist worker
  useEffect(() => {
    if (!isPdf) return;
    let cancelled = false;
    setLoadingPlan(true);
    setPdfError(null);

    const renderPdf = async () => {
      try {
        const res = await fetch(layer.fileUrl);
        if (!res.ok) throw new Error(`Failed to fetch PDF (${res.status})`);
        const data = await res.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data }).promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Unable to initialize canvas context for PDF rendering.');
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        if (!cancelled) {
          setImageDims({ width: canvas.width, height: canvas.height });
          setPdfPreviewUrl(canvas.toDataURL('image/png'));
        }
      } catch (err) {
        if (!cancelled) {
          setPdfError(
            err instanceof Error
              ? err.message
              : 'Could not render PDF page. You can still enter pixel/coordinate GCPs manually.'
          );
        }
      } finally {
        if (!cancelled) setLoadingPlan(false);
      }
    };

    void renderPdf();
    return () => {
      cancelled = true;
    };
  }, [isPdf, layer.fileUrl]);

  const planImageSrc = isPdf ? pdfPreviewUrl : layer.fileUrl;

  // Initialize interactive Leaflet satellite map for picking target coordinates & inspecting warped preview
  useEffect(() => {
    if (!mapHostRef.current) return;
    const map = L.map(mapHostRef.current, {
      center: [mine.lat, mine.lng],
      zoom: 15,
      zoomControl: true,
    });
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Esri World Imagery', maxZoom: 19 }
    ).addTo(map);
    const lg = L.layerGroup().addTo(map);
    mapRef.current = map;
    overlayGroupRef.current = lg;

    return () => {
      map.remove();
      mapRef.current = null;
      overlayGroupRef.current = null;
    };
  }, [mine.lat, mine.lng]);

  // Map click assigns target Lat/Lng to the active GCP (when CRS is EPSG:4326)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onMapClick = (e: L.LeafletMouseEvent) => {
      if (activeGcpIndex == null) return;
      if (crsCode !== 'EPSG:4326') {
        setErrorMsg('Map click populates WGS84 Lat/Lng. Switch CRS to EPSG:4326 or type Easting/Northing directly.');
        return;
      }
      setErrorMsg(null);
      setGcps((prev) =>
        prev.map((pt, idx) =>
          idx === activeGcpIndex
            ? {
                ...pt,
                mapLat: Number(e.latlng.lat.toFixed(6)),
                mapLng: Number(e.latlng.lng.toFixed(6)),
              }
            : pt
        )
      );
      setPreview(null);
    };
    map.on('click', onMapClick);
    return () => {
      map.off('click', onMapClick);
    };
  }, [activeGcpIndex, crsCode]);

  // Draw GCP markers + calibrated bounding box + live image overlay preview on Leaflet map
  useEffect(() => {
    const lg = overlayGroupRef.current;
    const map = mapRef.current;
    if (!lg || !map) return;
    lg.clearLayers();

    if (preview && planImageSrc) {
      const b = preview.bounds;
      L.imageOverlay(
        planImageSrc,
        [
          [b.south, b.west],
          [b.north, b.east],
        ],
        { opacity: 0.62 }
      ).addTo(lg);

      L.rectangle(
        [
          [b.south, b.west],
          [b.north, b.east],
        ],
        { color: '#F59E0B', weight: 2, fillOpacity: 0.04, dashArray: '5 4' }
      ).addTo(lg);
    }

    gcps.forEach((pt, idx) => {
      if (!Number.isFinite(pt.mapLat) || !Number.isFinite(pt.mapLng)) return;
      if (crsCode !== 'EPSG:4326') return;
      if (Math.abs(pt.mapLat) > 90 || Math.abs(pt.mapLng) > 180) return;

      const isActive = idx === activeGcpIndex;
      L.circleMarker([pt.mapLat, pt.mapLng], {
        radius: isActive ? 8 : 6,
        color: '#FFFFFF',
        weight: 2,
        fillColor: isActive ? '#F59E0B' : '#38BDF8',
        fillOpacity: 1,
      })
        .bindTooltip(`GCP-${idx + 1} (${pt.mapLat.toFixed(5)}, ${pt.mapLng.toFixed(5)})`, {
          permanent: true,
        })
        .addTo(lg);
    });
  }, [gcps, activeGcpIndex, preview, planImageSrc, crsCode]);

  const handlePlanClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    const imageX = Math.round(relX * imageDims.width);
    const imageY = Math.round(relY * imageDims.height);

    const newIndex = gcps.length;
    const defaultLat =
      crsCode === 'EPSG:4326'
        ? Number((mine.lat + (0.5 - relY) * 0.008).toFixed(6))
        : 0;
    const defaultLng =
      crsCode === 'EPSG:4326'
        ? Number((mine.lng + (relX - 0.5) * 0.01).toFixed(6))
        : 0;

    setGcps((prev) => [
      ...prev,
      {
        id: `GCP-${newIndex + 1}`,
        label: `GCP-${newIndex + 1}`,
        imageX,
        imageY,
        mapLat: defaultLat,
        mapLng: defaultLng,
        inputCrs: crsCode,
        inputX: crsCode === 'EPSG:4326' ? undefined : 0,
        inputY: crsCode === 'EPSG:4326' ? undefined : 0,
      },
    ]);
    setActiveGcpIndex(newIndex);
    setPreview(null);
    setErrorMsg(null);
  };

  const handleAddManualGcp = () => {
    const idx = gcps.length;
    setGcps((prev) => [
      ...prev,
      {
        id: `GCP-${idx + 1}`,
        label: `GCP-${idx + 1}`,
        imageX: Math.round(imageDims.width * (idx % 2 === 0 ? 0.2 : 0.8)),
        imageY: Math.round(imageDims.height * (idx < 2 ? 0.2 : 0.8)),
        mapLat: crsCode === 'EPSG:4326' ? Number(mine.lat.toFixed(6)) : 0,
        mapLng: crsCode === 'EPSG:4326' ? Number(mine.lng.toFixed(6)) : 0,
        inputCrs: crsCode,
        inputX: crsCode === 'EPSG:4326' ? undefined : 0,
        inputY: crsCode === 'EPSG:4326' ? undefined : 0,
      },
    ]);
    setActiveGcpIndex(idx);
    setPreview(null);
  };

  const handleRemoveGcp = (idx: number) => {
    setGcps((prev) => prev.filter((_, i) => i !== idx));
    if (activeGcpIndex === idx) setActiveGcpIndex(null);
    setPreview(null);
  };

  const handleUpdateGcpField = (
    idx: number,
    field: 'imageX' | 'imageY' | 'mapLat' | 'mapLng' | 'inputX' | 'inputY',
    val: number
  ) => {
    setGcps((prev) =>
      prev.map((g, i) => (i === idx ? { ...g, [field]: val, inputCrs: crsCode } : g))
    );
    setPreview(null);
  };

  const buildPayloadGcps = (): GcpPointInput[] =>
    gcps.map((g) => ({
      ...g,
      inputCrs: crsCode,
      ...(crsCode !== 'EPSG:4326'
        ? { inputX: g.inputX ?? g.mapLng, inputY: g.inputY ?? g.mapLat }
        : {}),
    }));

  const handleRunPreview = async () => {
    if (gcps.length < 3) {
      setErrorMsg('At least 3 non-collinear Ground Control Points are required (4+ recommended for residual validation).');
      return;
    }
    setPreviewLoading(true);
    setErrorMsg(null);
    try {
      const result = await apiClient.previewGcpCalibration(mine.id, layer.id, {
        gcps: buildPayloadGcps(),
        imageWidth: imageDims.width,
        imageHeight: imageDims.height,
        crsCode,
      });
      if (!result.valid) {
        setPreview(null);
        setErrorMsg(result.error || 'Calibration points are invalid or collinear.');
      } else {
        setPreview(result);
      }
    } catch (err) {
      setPreview(null);
      setErrorMsg(err instanceof Error ? err.message : 'GCP affine least-squares calculation failed.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSave = async () => {
    if (!preview) {
      setErrorMsg('Run Least-Squares Preview and inspect residuals before saving calibration.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      await apiClient.saveGcpCalibration(mine.id, layer.id, {
        gcps: buildPayloadGcps(),
        imageWidth: imageDims.width,
        imageHeight: imageDims.height,
        crsCode,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save georeferencing calibration.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-[#263040] bg-[#0D1117] text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#263040] bg-[#12171F] px-4 py-3">
          <div>
            <div className="flex items-center gap-2">
              <Crosshair className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm sm:text-base font-semibold text-white">
                Ground Control Point (GCP) Georeferencing Studio — {layer.name}
              </h3>
            </div>
            <p className="text-[11px] text-slate-400">
              Click control points on the mine plan (left), assign known coordinates or click the satellite base map (right), preview affine least-squares residuals, and save as Pending Verification.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-slate-400 hover:bg-[#19202B] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Workspace Split */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Left: Mine Plan Canvas */}
            <div className="rounded-md border border-[#263040] bg-[#0A0D12] flex flex-col overflow-hidden">
              <div className="flex items-center justify-between border-b border-[#263040] bg-[#12171F] px-3 py-2 text-xs">
                <span className="font-medium text-slate-200">
                  1. Click Plan to Place GCP Markers ({layer.format})
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  {imageDims.width} × {imageDims.height} px
                </span>
              </div>

              <div className="relative h-[300px] flex items-center justify-center bg-[#080B0F] overflow-hidden">
                {loadingPlan ? (
                  <div className="text-xs text-slate-400 flex items-center gap-2">
                    <RefreshCw className="h-4 w-4 animate-spin text-amber-400" />
                    Rendering PDF page 1...
                  </div>
                ) : planImageSrc ? (
                  <div
                    onClick={handlePlanClick}
                    className="relative h-full w-full cursor-crosshair select-none"
                  >
                    <img
                      ref={planImgRef}
                      src={planImageSrc}
                      alt={layer.name}
                      onLoad={(e) => {
                        if (!isPdf) {
                          setImageDims({
                            width: e.currentTarget.naturalWidth || 1000,
                            height: e.currentTarget.naturalHeight || 750,
                          });
                        }
                      }}
                      className="h-full w-full object-contain pointer-events-none"
                    />
                    {gcps.map((pt, idx) => {
                      const leftPct = (pt.imageX / Math.max(1, imageDims.width)) * 100;
                      const topPct = (pt.imageY / Math.max(1, imageDims.height)) * 100;
                      const isActive = idx === activeGcpIndex;
                      return (
                        <button
                          key={pt.id + idx}
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setActiveGcpIndex(idx);
                          }}
                          style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold shadow ${
                            isActive
                              ? 'border-white bg-amber-500 text-slate-950 scale-110'
                              : 'border-sky-300 bg-[#0A0D12] text-sky-300'
                          }`}
                        >
                          {idx + 1}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-4 text-center text-xs text-slate-400">
                    {pdfError || 'Plan preview unavailable. Add manual pixel/coordinate GCPs below.'}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Satellite Base Map Picker & Live Preview */}
            <div className="rounded-md border border-[#263040] bg-[#0A0D12] flex flex-col overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#263040] bg-[#12171F] px-3 py-2 text-xs">
                <span className="font-medium text-slate-200 flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-amber-400" />
                  2. Click Map to Set Active GCP Target {activeGcpIndex != null ? `(GCP-${activeGcpIndex + 1})` : ''}
                </span>
                <select
                  value={crsCode}
                  onChange={(e) => {
                    setCrsCode(e.target.value);
                    setPreview(null);
                  }}
                  className="rounded border border-[#263040] bg-[#0A0D12] px-2 py-0.5 font-mono text-[11px] text-amber-300"
                >
                  {SUPPORTED_CRS.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div ref={mapHostRef} className="h-[300px] w-full" />
            </div>
          </div>

          {/* GCP Table & Controls */}
          <div className="rounded-md border border-[#263040] bg-[#12171F] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-white">Ground Control Points ({gcps.length})</span>
                <span className="text-[11px] text-slate-400">
                  Minimum 3 non-collinear points required · 4+ recommended for RMS residual validation
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddManualGcp}
                  className="inline-flex items-center gap-1 rounded border border-[#263040] bg-[#19202B] px-2.5 py-1 text-xs text-slate-200 hover:border-amber-500/60"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Row
                </button>
                <button
                  type="button"
                  disabled={previewLoading || gcps.length < 3}
                  onClick={() => void handleRunPreview()}
                  className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${previewLoading ? 'animate-spin' : ''}`} />
                  Run Least-Squares Preview
                </button>
              </div>
            </div>

            {gcps.length === 0 ? (
              <div className="rounded border border-dashed border-[#263040] py-5 text-center text-xs text-slate-500">
                Click recognizable landmarks on the mine plan image above (pit corner, crusher pad, haul junction, survey benchmark) to add GCPs.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="border-b border-[#263040] text-[10px] uppercase text-slate-500">
                    <tr>
                      <th className="py-1.5 pr-2">Point</th>
                      <th className="py-1.5 pr-2">Plan X (px)</th>
                      <th className="py-1.5 pr-2">Plan Y (px)</th>
                      <th className="py-1.5 pr-2">
                        {crsCode === 'EPSG:4326' ? 'Target Lat (°)' : 'Target Northing (m)'}
                      </th>
                      <th className="py-1.5 pr-2">
                        {crsCode === 'EPSG:4326' ? 'Target Lng (°)' : 'Target Easting (m)'}
                      </th>
                      <th className="py-1.5 pr-2 text-right">Residual (m)</th>
                      <th className="py-1.5 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2633]">
                    {gcps.map((pt, idx) => {
                      const res = preview?.residuals[idx];
                      const isActive = idx === activeGcpIndex;
                      return (
                        <tr
                          key={pt.id + idx}
                          onClick={() => setActiveGcpIndex(idx)}
                          className={`cursor-pointer ${isActive ? 'bg-amber-500/10' : 'hover:bg-[#19202B]/50'}`}
                        >
                          <td className="py-1.5 pr-2 font-semibold text-amber-300">GCP-{idx + 1}</td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              value={pt.imageX}
                              onChange={(e) => handleUpdateGcpField(idx, 'imageX', Number(e.target.value))}
                              className="w-20 rounded border border-[#263040] bg-[#0A0D12] px-1.5 py-0.5 text-white"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              value={pt.imageY}
                              onChange={(e) => handleUpdateGcpField(idx, 'imageY', Number(e.target.value))}
                              className="w-20 rounded border border-[#263040] bg-[#0A0D12] px-1.5 py-0.5 text-white"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              step="0.00001"
                              value={crsCode === 'EPSG:4326' ? pt.mapLat : pt.inputY ?? 0}
                              onChange={(e) =>
                                handleUpdateGcpField(
                                  idx,
                                  crsCode === 'EPSG:4326' ? 'mapLat' : 'inputY',
                                  Number(e.target.value)
                                )
                              }
                              className="w-28 rounded border border-[#263040] bg-[#0A0D12] px-1.5 py-0.5 text-white"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <input
                              type="number"
                              step="0.00001"
                              value={crsCode === 'EPSG:4326' ? pt.mapLng : pt.inputX ?? 0}
                              onChange={(e) =>
                                handleUpdateGcpField(
                                  idx,
                                  crsCode === 'EPSG:4326' ? 'mapLng' : 'inputX',
                                  Number(e.target.value)
                                )
                              }
                              className="w-28 rounded border border-[#263040] bg-[#0A0D12] px-1.5 py-0.5 text-white"
                            />
                          </td>
                          <td className="py-1.5 pr-2 text-right tabular-nums">
                            {res ? (
                              <span
                                className={
                                  res.errorMeters > 15
                                    ? 'text-red-400 font-semibold'
                                    : res.errorMeters > 5
                                    ? 'text-amber-300'
                                    : 'text-emerald-400'
                                }
                              >
                                {res.errorMeters.toFixed(2)} m
                                <span className="text-[10px] text-slate-500 ml-1">
                                  (ΔE {res.dxMeters.toFixed(1)}, ΔN {res.dyMeters.toFixed(1)})
                                </span>
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="py-1.5 text-right">
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                handleRemoveGcp(idx);
                              }}
                              className="rounded p-1 text-slate-500 hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Preview Diagnostics & Warnings */}
            {errorMsg && (
              <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {preview && (
              <div className="rounded border border-emerald-500/35 bg-[#0A0D12] p-3 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                    <CheckCircle2 className="h-4 w-4" />
                    Affine Transform Solved — RMS Error: {preview.rmsErrorMeters.toFixed(2)} m
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    Bounds N:{preview.bounds.north.toFixed(5)} S:{preview.bounds.south.toFixed(5)} E:
                    {preview.bounds.east.toFixed(5)} W:{preview.bounds.west.toFixed(5)}
                  </span>
                </div>
                {preview.warning && (
                  <div className="flex items-start gap-1.5 text-[11px] text-amber-300">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{preview.warning}</span>
                  </div>
                )}
                <div className="text-[11px] text-slate-400">
                  Saved calibration is flagged as <strong className="text-amber-300">User Georeferenced – Pending Verification</strong> until reviewed and signed off by an authorized Mining Engineer or Mine Manager.
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-[#263040] bg-[#12171F] px-4 py-3 text-xs">
          <span className="text-slate-400">
            Non-elevation plans remain 2D overlays and are never used to generate 3D DEM terrain.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-[#263040] bg-[#19202B] px-3 py-1.5 text-slate-300 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!preview || saving}
              onClick={() => void handleSave()}
              className="rounded bg-amber-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              {saving ? 'Saving Calibration...' : 'Save Calibration (Pending Verification)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
