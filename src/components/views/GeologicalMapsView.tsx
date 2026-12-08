import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import L from 'leaflet';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Crosshair,
  Eye,
  EyeOff,
  FileWarning,
  Layers,
  MapPin,
  Mountain,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import type {
  GeologicalLayer,
  MineConfig,
  MineSpatialData,
  UserRole,
} from '../../engine/types';
import { GcpGeoreferenceModal } from '../geospatial/GcpGeoreferenceModal';

interface GeologicalMapsViewProps {
  activeMine: MineConfig;
  spatialData: MineSpatialData | null;
  layers: GeologicalLayer[];
  layerGeoJsonMap: Record<string, any>;
  userRole: UserRole;
  hasGoogleMapsKey: boolean;
  googleMapsQuotaExceeded: boolean;
  onRefreshMine: () => Promise<void>;
  onRefreshSpatial: () => Promise<void>;
}

const LAYER_CATEGORIES = [
  'Mine Boundary',
  'Geological Formations',
  'Bench Contours',
  'Elevation',
  'Haul Roads',
  'Loading Zones',
  'Dumping Zones',
  'Crusher Locations',
  'Restricted Areas',
];

const SOURCE_CRS_OPTIONS = [
  { code: 'AUTO', label: 'Auto-Detect from File' },
  { code: 'EPSG:4326', label: 'WGS84 Lat/Lng (EPSG:4326)' },
  { code: 'EPSG:32644', label: 'UTM Zone 44N / Andhra Pradesh (EPSG:32644)' },
  { code: 'EPSG:32643', label: 'UTM Zone 43N / West India (EPSG:32643)' },
  { code: 'EPSG:32645', label: 'UTM Zone 45N / East India (EPSG:32645)' },
  { code: 'EPSG:3857', label: 'Web Mercator (EPSG:3857)' },
];

const CAN_UPLOAD_ROLES: UserRole[] = ['Super Admin', 'Mine Manager', 'Mining Engineer'];

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getCategoryColor(category: string): string {
  if (category.includes('Restricted')) return '#EF4444';
  if (category.includes('Boundary')) return '#F59E0B';
  if (category.includes('Contour') || category === 'Elevation') return '#38BDF8';
  if (category.includes('Haul')) return '#FB923C';
  if (category.includes('Loading')) return '#22C55E';
  if (category.includes('Dumping')) return '#D97706';
  if (category.includes('Crusher')) return '#06B6D4';
  return '#A78BFA';
}

function canReconstructElevation(layer: GeologicalLayer): { allowed: boolean; reason: string } {
  const isDemRaster = layer.layerCategory === 'Elevation' && ['TIF', 'TIFF'].includes(layer.format);
  const isContourVector =
    layer.layerCategory === 'Bench Contours' &&
    ['GEOJSON', 'JSON', 'KML', 'KMZ', 'ZIP'].includes(layer.format);

  if (isDemRaster) {
    return { allowed: true, reason: 'Rebuild 3D DEM terrain pyramid directly from elevation GeoTIFF raster.' };
  }
  if (isContourVector) {
    return {
      allowed: true,
      reason: 'Interpolate derived 3D terrain surface from surveyed elevation contour attributes.',
    };
  }
  return {
    allowed: false,
    reason:
      'Elevation guardrail: 3D terrain can ONLY be generated from Elevation GeoTIFF rasters or Bench Contours with numeric elevation values — never from Geological Formations, Mine Boundaries, or non-elevation plans.',
  };
}

/**
 * Places API (New) location search component inside Google Maps context
 */
const GooglePlacesSearchBar: React.FC<{
  onLocationFound: (lat: number, lng: number, label: string) => void;
}> = ({ onLocationFound }) => {
  const placesLib = useMapsLibrary('places');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || !placesLib) return;
    setSearching(true);
    setErr(null);
    try {
      const { places } = await placesLib.Place.searchByText({
        textQuery: query.trim(),
        fields: ['displayName', 'location', 'formattedAddress'],
      });
      if (places && places.length > 0 && places[0].location) {
        const loc = places[0].location;
        onLocationFound(loc.lat(), loc.lng(), places[0].formattedAddress || places[0].displayName || query);
      } else {
        setErr('No matching mine site or location found.');
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Location search failed.');
    } finally {
      setSearching(false);
    }
  };

  return (
    <form onSubmit={handleSearch} className="flex items-center gap-2">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search mine site or quarry location via Google Places..."
          className="w-full rounded border border-[#263040] bg-[#0A0D12] pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
        />
      </div>
      <button
        type="submit"
        disabled={searching || !placesLib}
        className="rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
      >
        {searching ? 'Locating...' : 'Locate Mine'}
      </button>
      {err && <span className="text-[11px] text-red-400">{err}</span>}
    </form>
  );
};

/**
 * Renders simultaneous multi-layer geological & survey overlays on Google Maps
 */
const GoogleGeologicalOverlays: React.FC<{
  mine: MineConfig;
  layers: GeologicalLayer[];
  layerGeoJsonMap: Record<string, any>;
  markingBoundary: boolean;
  draftBoundary: Array<{ lat: number; lng: number }>;
  onAddBoundaryPoint: (pt: { lat: number; lng: number }) => void;
}> = ({ mine, layers, layerGeoJsonMap, markingBoundary, draftBoundary, onAddBoundaryPoint }) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib) return;
    const cleanup: Array<() => void> = [];

    const pts = draftBoundary.length > 0 ? draftBoundary : mine.boundary;
    if (pts && pts.length >= 2) {
      const poly = new mapsLib.Polygon({
        paths: pts,
        strokeColor: '#F59E0B',
        strokeWeight: 2,
        fillColor: '#F59E0B',
        fillOpacity: 0.08,
        map,
      });
      cleanup.push(() => poly.setMap(null));
    }

    [...layers]
      .filter((l) => l.visible)
      .sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0))
      .forEach((layer) => {
        const geojson = layerGeoJsonMap[layer.id] ?? layer.geojsonData;
        const color = getCategoryColor(layer.layerCategory);
        if (geojson) {
          const dataLayer = new mapsLib.Data({ map });
          try {
            dataLayer.addGeoJson(geojson);
            dataLayer.setStyle({
              strokeColor: color,
              strokeWeight: 2,
              strokeOpacity: Math.min(1, layer.opacity + 0.15),
              fillColor: color,
              fillOpacity: Math.min(0.55, layer.opacity * 0.45),
            });
            cleanup.push(() => dataLayer.setMap(null));
          } catch {
            dataLayer.setMap(null);
          }
        } else if (
          ['PNG', 'JPG', 'JPEG'].includes(layer.format) &&
          layer.bounds?.north != null &&
          layer.bounds?.south != null &&
          layer.bounds?.east != null &&
          layer.bounds?.west != null
        ) {
          const overlay = new mapsLib.GroundOverlay(
            layer.fileUrl,
            {
              north: layer.bounds.north,
              south: layer.bounds.south,
              east: layer.bounds.east,
              west: layer.bounds.west,
            },
            { opacity: layer.opacity, map }
          );
          cleanup.push(() => overlay.setMap(null));
        }
      });

    let clickListener: { remove: () => void } | null = null;
    if (markingBoundary) {
      clickListener = map.addListener(
        'click',
        (e: { latLng?: { lat: () => number; lng: () => number } | null }) => {
          if (e.latLng) {
            onAddBoundaryPoint({ lat: e.latLng.lat(), lng: e.latLng.lng() });
          }
        }
      );
    }

    return () => {
      cleanup.forEach((fn) => fn());
      if (clickListener) clickListener.remove();
    };
  }, [map, mapsLib, mine.boundary, layers, layerGeoJsonMap, markingBoundary, draftBoundary, onAddBoundaryPoint]);

  return null;
};

/**
 * Fallback Leaflet Satellite Geological Map
 */
const LeafletGeologicalMap: React.FC<{
  mine: MineConfig;
  layers: GeologicalLayer[];
  layerGeoJsonMap: Record<string, any>;
  markingBoundary: boolean;
  draftBoundary: Array<{ lat: number; lng: number }>;
  onAddBoundaryPoint: (pt: { lat: number; lng: number }) => void;
}> = ({ mine, layers, layerGeoJsonMap, markingBoundary, draftBoundary, onAddBoundaryPoint }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const groupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const map = L.map(hostRef.current, { center: [mine.lat, mine.lng], zoom: 15 });
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { attribution: 'Esri World Imagery', maxZoom: 19 }
    ).addTo(map);
    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    groupRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
      groupRef.current = null;
    };
  }, [mine.id, mine.lat, mine.lng]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const handler = (e: L.LeafletMouseEvent) => {
      if (markingBoundary) {
        onAddBoundaryPoint({ lat: e.latlng.lat, lng: e.latlng.lng });
      }
    };
    map.on('click', handler);
    return () => {
      map.off('click', handler);
    };
  }, [markingBoundary, onAddBoundaryPoint]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    group.clearLayers();

    const pts = draftBoundary.length > 0 ? draftBoundary : mine.boundary;
    if (pts && pts.length >= 2) {
      L.polygon(
        pts.map((p) => [p.lat, p.lng] as [number, number]),
        { color: '#F59E0B', weight: 2, fillOpacity: 0.08 }
      ).addTo(group);
    }

    [...layers]
      .filter((l) => l.visible)
      .sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0))
      .forEach((layer) => {
        const geojson = layerGeoJsonMap[layer.id] ?? layer.geojsonData;
        const color = getCategoryColor(layer.layerCategory);
        if (geojson) {
          try {
            L.geoJSON(geojson, {
              style: {
                color,
                weight: 2,
                opacity: Math.min(1, layer.opacity + 0.15),
                fillColor: color,
                fillOpacity: Math.min(0.55, layer.opacity * 0.45),
              },
            }).addTo(group);
          } catch {
            // ignore malformed geojson
          }
        } else if (
          ['PNG', 'JPG', 'JPEG'].includes(layer.format) &&
          layer.bounds?.north != null &&
          layer.bounds?.south != null &&
          layer.bounds?.east != null &&
          layer.bounds?.west != null
        ) {
          L.imageOverlay(
            layer.fileUrl,
            [
              [layer.bounds.south, layer.bounds.west],
              [layer.bounds.north, layer.bounds.east],
            ],
            { opacity: layer.opacity }
          ).addTo(group);
        }
      });
  }, [mine.boundary, layers, layerGeoJsonMap, draftBoundary]);

  return <div ref={hostRef} className="h-full w-full" />;
};

export const GeologicalMapsView: React.FC<GeologicalMapsViewProps> = ({
  activeMine,
  spatialData,
  layers,
  layerGeoJsonMap,
  userRole,
  hasGoogleMapsKey,
  googleMapsQuotaExceeded,
  onRefreshMine,
  onRefreshSpatial,
}) => {
  const canEdit = CAN_UPLOAD_ROLES.includes(userRole);
  const canUseGoogle = hasGoogleMapsKey && !googleMapsQuotaExceeded;
  const [provider, setProvider] = useState<'google' | 'open'>(canUseGoogle ? 'google' : 'open');

  // Upload form state
  const [layerName, setLayerName] = useState('');
  const [layerCategory, setLayerCategory] = useState(LAYER_CATEGORIES[3]); // Elevation default or easily changed
  const [sourceCrs, setSourceCrs] = useState('AUTO');
  const [sourceLabel, setSourceLabel] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busyLayerId, setBusyLayerId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'info' | 'warn' | 'error'; text: string } | null>(null);

  // Manual mine coordinate positioning
  const [latInput, setLatInput] = useState(String(activeMine.lat));
  const [lngInput, setLngInput] = useState(String(activeMine.lng));
  const [markingBoundary, setMarkingBoundary] = useState(false);
  const [draftBoundary, setDraftBoundary] = useState<Array<{ lat: number; lng: number }>>([]);

  // GCP Georeferencing Modal
  const [gcpLayer, setGcpLayer] = useState<GeologicalLayer | null>(null);

  useEffect(() => {
    if (!canUseGoogle && provider === 'google') setProvider('open');
  }, [canUseGoogle, provider]);

  useEffect(() => {
    setLatInput(String(activeMine.lat));
    setLngInput(String(activeMine.lng));
    setDraftBoundary([]);
    setGcpLayer(null);
  }, [activeMine.id, activeMine.lat, activeMine.lng]);

  const sortedLayers = useMemo(
    () => [...layers].sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0)),
    [layers]
  );

  const handleRepositionMine = async (lat: number, lng: number, label?: string) => {
    if (!canEdit) return;
    await apiClient.updateMine(activeMine.id, {
      lat,
      lng,
      location: label || activeMine.location,
    });
    await onRefreshMine();
    setStatusMsg({
      kind: 'info',
      text: `Updated mine reference datum to (${lat.toFixed(5)}, ${lng.toFixed(5)}).`,
    });
  };

  const handleSaveBoundary = async () => {
    if (!canEdit || draftBoundary.length < 3) return;
    await apiClient.updateMine(activeMine.id, { boundary: draftBoundary });
    setMarkingBoundary(false);
    setDraftBoundary([]);
    await onRefreshMine();
    setStatusMsg({
      kind: 'info',
      text: `Saved custom mine boundary polygon (${draftBoundary.length} vertices).`,
    });
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !selectedFile) return;
    setUploading(true);
    setStatusMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('name', layerName.trim() || selectedFile.name);
      fd.append('layerCategory', layerCategory);
      if (sourceCrs !== 'AUTO') fd.append('crsCode', sourceCrs);
      if (sourceLabel.trim()) fd.append('sourceLabel', sourceLabel.trim());

      const res = await apiClient.uploadGeologicalLayer(activeMine.id, fd);
      setLayerName('');
      setSourceLabel('');
      setSelectedFile(null);
      await onRefreshSpatial();

      if (res.crsWarning) {
        setStatusMsg({
          kind: 'warn',
          text: `Uploaded (${res.format}, ${res.crsCode}). Warning: ${res.crsWarning}`,
        });
      } else if (res.demActivated) {
        setStatusMsg({
          kind: 'info',
          text: `Uploaded DEM (${res.crsCode}) and built multi-LOD 3D terrain pyramid automatically.`,
        });
      } else {
        setStatusMsg({
          kind: 'info',
          text: `Uploaded "${layerName.trim() || selectedFile.name}" (${res.format} · ${res.crsCode} · ${res.verificationStatus}).`,
        });
      }
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Layer upload failed.',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleToggleLayer = async (layer: GeologicalLayer) => {
    await apiClient.updateGeologicalLayer(activeMine.id, layer.id, { visible: !layer.visible });
    await onRefreshSpatial();
  };

  const handleOpacityChange = async (layer: GeologicalLayer, opacity: number) => {
    await apiClient.updateGeologicalLayer(activeMine.id, layer.id, { opacity });
    await onRefreshSpatial();
  };

  const handleMoveLayer = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sortedLayers.length) return;
    const nextOrder = sortedLayers.map((l) => l.id);
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(target, 0, moved);
    await apiClient.reorderGeologicalLayers(activeMine.id, nextOrder);
    await onRefreshSpatial();
  };

  const handleReconstructDem = async (layer: GeologicalLayer) => {
    setBusyLayerId(layer.id);
    setStatusMsg(null);
    try {
      const res = await apiClient.reconstructDemFromLayer(activeMine.id, layer.id);
      await onRefreshSpatial();
      setStatusMsg({
        kind: 'info',
        text: `3D Terrain updated (${res.demManifest.sourceType === 'contour_interpolated' ? 'Interpolated Surface – Derived from Survey Contours' : 'DEM Raster Pyramid'} · ${res.demManifest.minElevationM}–${res.demManifest.maxElevationM} mRL).`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Terrain reconstruction rejected.',
      });
    } finally {
      setBusyLayerId(null);
    }
  };

  const handleVerifyLayer = async (layer: GeologicalLayer) => {
    setBusyLayerId(layer.id);
    setStatusMsg(null);
    try {
      const res = await apiClient.verifyGeologicalLayer(activeMine.id, layer.id);
      await onRefreshSpatial();
      setStatusMsg({
        kind: 'info',
        text: `Layer "${layer.name}" verified by ${res.verifiedBy} as Verified Survey Data.`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setBusyLayerId(null);
    }
  };

  const handleResetProvisional = async () => {
    if (!canEdit) return;
    await apiClient.resetMineTerrainToProvisional(activeMine.id);
    await onRefreshSpatial();
    setStatusMsg({
      kind: 'info',
      text: `Terrain for ${activeMine.name} reset to Provisional Multi-Bench Model.`,
    });
  };

  const handleDeleteLayer = async (id: string) => {
    await apiClient.deleteGeologicalLayer(activeMine.id, id);
    await onRefreshSpatial();
  };

  const activeDem = spatialData?.demManifest ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Geological Map, DEM &amp; Survey Layer Management
          </h2>
          <p className="text-xs text-slate-400">
            Ingest GeoTIFF DEMs, surveyed Bench Contours, KML/KMZ, Shapefile ZIPs, GeoJSON, and PDF/PNG/JPG plans with CRS validation, GCP affine calibration, and strict elevation-source guardrails.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {canEdit && activeDem && (
            <button
              type="button"
              onClick={() => void handleResetProvisional()}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Terrain to Provisional
            </button>
          )}
          <div className="inline-flex rounded-md border border-[#263040] bg-[#12171F] p-0.5 text-xs">
            <button
              type="button"
              disabled={!canUseGoogle}
              onClick={() => setProvider('google')}
              className={`rounded px-2.5 py-1 font-medium ${
                provider === 'google'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white disabled:opacity-40'
              }`}
            >
              Google Satellite
            </button>
            <button
              type="button"
              onClick={() => setProvider('open')}
              className={`rounded px-2.5 py-1 font-medium ${
                provider === 'open'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Open Tiles
            </button>
          </div>
        </div>
      </div>

      {/* Active Terrain Status Strip */}
      <div className="rounded-md border border-[#263040] bg-[#12171F] px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Mountain className="h-4 w-4 text-amber-400 shrink-0" />
          <span className="text-slate-200">
            Active 3D Terrain for <strong>{activeMine.name}</strong>:{' '}
            {activeDem ? (
              <span className="text-emerald-300 font-medium">
                {activeDem.sourceType === 'contour_interpolated'
                  ? 'Interpolated Surface – Derived from Survey Contours'
                  : 'DEM GeoTIFF Multi-LOD Pyramid'}{' '}
                ({activeDem.minElevationM}–{activeDem.maxElevationM} mRL · {activeDem.crsCode} · {activeDem.verificationStatus})
              </span>
            ) : (
              <span className="text-amber-300 font-medium">
                PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Upload an Elevation GeoTIFF or surveyed Bench Contours to reconstruct real 3D topography)
              </span>
            )}
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-400">
          CRS: {activeMine.crs || 'EPSG:32644'} · Storage: File Object Store
        </span>
      </div>

      {/* Location Search & Boundary Marking Toolbar */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] p-3.5 space-y-3">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-center">
          {canUseGoogle ? (
            <GooglePlacesSearchBar onLocationFound={(lat, lng, lbl) => void handleRepositionMine(lat, lng, lbl)} />
          ) : (
            <div className="text-xs text-slate-400">
              Using open satellite imagery. Enter verified mine reference coordinates or draw lease boundary on the right.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
            <input
              type="number"
              step="0.0001"
              disabled={!canEdit}
              value={latInput}
              onChange={(e) => setLatInput(e.target.value)}
              className="w-28 rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 font-mono text-white"
              placeholder="Lat"
            />
            <input
              type="number"
              step="0.0001"
              disabled={!canEdit}
              value={lngInput}
              onChange={(e) => setLngInput(e.target.value)}
              className="w-28 rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 font-mono text-white"
              placeholder="Lng"
            />
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => void handleRepositionMine(Number(latInput), Number(lngInput))}
                  className="rounded border border-[#263040] bg-[#19202B] px-2.5 py-1.5 text-slate-200 hover:border-amber-500/60"
                >
                  Set Datum
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMarkingBoundary((v) => !v);
                    setDraftBoundary([]);
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1.5 font-medium ${
                    markingBoundary
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'border border-amber-500/40 bg-amber-500/15 text-amber-300'
                  }`}
                >
                  <MapPin className="h-3.5 w-3.5" />
                  {markingBoundary ? `Click Map (${draftBoundary.length} pts)` : 'Draw Boundary'}
                </button>
                {markingBoundary && draftBoundary.length >= 3 && (
                  <button
                    type="button"
                    onClick={() => void handleSaveBoundary()}
                    className="rounded bg-emerald-500 px-2.5 py-1.5 font-semibold text-slate-950"
                  >
                    Save Polygon
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {statusMsg && (
          <div
            className={`rounded border px-3 py-2 text-xs flex items-center gap-2 ${
              statusMsg.kind === 'error'
                ? 'border-red-500/40 bg-red-950/40 text-red-200'
                : statusMsg.kind === 'warn'
                ? 'border-amber-500/40 bg-amber-950/40 text-amber-200'
                : 'border-emerald-500/35 bg-emerald-950/30 text-emerald-200'
            }`}
          >
            {statusMsg.kind === 'info' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        )}
      </div>

      {/* Main Map + Upload / Layer Manager */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 h-[600px] rounded-lg border border-[#263040] bg-[#0A0D12] overflow-hidden">
          {provider === 'google' && canUseGoogle ? (
            <GoogleMap
              defaultCenter={{ lat: activeMine.lat, lng: activeMine.lng }}
              center={{ lat: activeMine.lat, lng: activeMine.lng }}
              defaultZoom={15}
              mapId="DEMO_MAP_ID"
              mapTypeId="satellite"
              gestureHandling="greedy"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              className="h-full w-full"
            >
              <GoogleGeologicalOverlays
                mine={activeMine}
                layers={sortedLayers}
                layerGeoJsonMap={layerGeoJsonMap}
                markingBoundary={markingBoundary}
                draftBoundary={draftBoundary}
                onAddBoundaryPoint={(pt) => setDraftBoundary((prev) => [...prev, pt])}
              />
            </GoogleMap>
          ) : (
            <LeafletGeologicalMap
              mine={activeMine}
              layers={sortedLayers}
              layerGeoJsonMap={layerGeoJsonMap}
              markingBoundary={markingBoundary}
              draftBoundary={draftBoundary}
              onAddBoundaryPoint={(pt) => setDraftBoundary((prev) => [...prev, pt])}
            />
          )}
        </div>

        {/* Upload Form & Multi-Layer Stack */}
        <div className="space-y-4">
          {canEdit && (
            <form
              onSubmit={handleUpload}
              className="rounded-lg border border-[#263040] bg-[#12171F] p-4 space-y-2.5 text-xs"
            >
              <div className="flex items-center gap-2 border-b border-[#263040] pb-2">
                <Upload className="h-4 w-4 text-amber-400" />
                <h3 className="font-display text-sm font-semibold text-white">Upload GIS / DEM / Mine Plan</h3>
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Layer Title</label>
                <input
                  type="text"
                  value={layerName}
                  onChange={(e) => setLayerName(e.target.value)}
                  placeholder="e.g. Drone Photogrammetry DEM Q2 or Bench Contours"
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Layer Category</label>
                  <select
                    value={layerCategory}
                    onChange={(e) => setLayerCategory(e.target.value)}
                    className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 text-white"
                  >
                    {LAYER_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Source CRS</label>
                  <select
                    value={sourceCrs}
                    onChange={(e) => setSourceCrs(e.target.value)}
                    className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 text-white"
                  >
                    {SOURCE_CRS_OPTIONS.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code === 'AUTO' ? 'Auto-Detect' : c.code}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Survey / Data Source (Optional)</label>
                <input
                  type="text"
                  value={sourceLabel}
                  onChange={(e) => setSourceLabel(e.target.value)}
                  placeholder="e.g. DGPS Survey Team / Drone Lidar Export"
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                />
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  GeoTIFF (.tif/.tiff), KML/KMZ, Shapefile (.zip), GeoJSON, PDF, PNG/JPG
                </label>
                <input
                  type="file"
                  required
                  accept=".tif,.tiff,.kml,.kmz,.zip,.pdf,.png,.jpg,.jpeg,.geojson,.json"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  className="w-full text-[11px] text-slate-300 file:mr-2 file:rounded file:border-0 file:bg-[#19202B] file:px-2.5 py-1 file:text-xs file:text-amber-300"
                />
              </div>

              <button
                type="submit"
                disabled={uploading || !selectedFile}
                className="w-full rounded-md bg-amber-500 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                {uploading ? 'Validating CRS & Processing...' : 'Upload & Register Layer'}
              </button>
            </form>
          )}

          {/* Uploaded Layers Stack */}
          <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#263040] pb-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-amber-400" />
                <h3 className="font-display text-sm font-semibold text-white">Layer Stack (z-Order)</h3>
              </div>
              <span className="font-mono text-[11px] text-slate-400">{sortedLayers.length}</span>
            </div>

            {sortedLayers.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                No GIS or survey layers uploaded for {activeMine.name} yet. Upload an Elevation GeoTIFF, Bench Contours, KML/Shapefile, or mine plan PDF/PNG above.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-0.5">
                {sortedLayers.map((l, idx) => {
                  const elevRule = canReconstructElevation(l);
                  const isPlanImage = ['PNG', 'JPG', 'JPEG', 'PDF'].includes(l.format);
                  const isBusy = busyLayerId === l.id;
                  const isVerified = l.verificationStatus === 'Verified Survey Data';

                  return (
                    <div
                      key={l.id}
                      className="rounded border border-[#263040] bg-[#0A0D12] p-2.5 text-xs space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 rounded-full shrink-0"
                              style={{ backgroundColor: getCategoryColor(l.layerCategory) }}
                            />
                            <span className="font-medium text-white truncate">{l.name}</span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-slate-400 flex flex-wrap items-center gap-x-2">
                            <span>{l.layerCategory}</span>
                            <span className="font-mono text-amber-300">{l.format}</span>
                            <span className="font-mono">{formatBytes(l.fileSizeBytes ?? 0)}</span>
                            <span className="font-mono text-sky-300">
                              {l.crsCode ?? 'EPSG:4326'} ({l.crsUnits ?? 'degrees'})
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => void handleMoveLayer(idx, -1)}
                                title="Move layer down"
                                className="rounded p-1 text-slate-500 hover:bg-[#19202B] hover:text-white disabled:opacity-30"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === sortedLayers.length - 1}
                                onClick={() => void handleMoveLayer(idx, 1)}
                                title="Move layer up"
                                className="rounded p-1 text-slate-500 hover:bg-[#19202B] hover:text-white disabled:opacity-30"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleToggleLayer(l)}
                            title="Toggle visibility"
                            className="rounded p-1 text-slate-400 hover:bg-[#19202B] hover:text-white"
                          >
                            {l.visible ? (
                              <Eye className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5" />
                            )}
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteLayer(l.id)}
                              title="Delete layer"
                              className="rounded p-1 text-slate-500 hover:bg-[#19202B] hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Verification & Provenance Metadata */}
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                        <span
                          className={`font-mono font-medium ${
                            isVerified
                              ? 'text-emerald-400'
                              : (l.verificationStatus ?? '').includes('Pending')
                              ? 'text-amber-300'
                              : 'text-slate-400'
                          }`}
                        >
                          {l.verificationStatus ?? 'Uploaded – Not Verified'}
                        </span>
                        <span className="text-slate-500">
                          {l.sourceLabel || 'Uploaded File'} · {new Date(l.createdAt).toLocaleDateString()}
                        </span>
                      </div>

                      {l.rmsErrorM != null && (
                        <div className="text-[10px] font-mono text-sky-300">
                          GCP Calibration: {(l.gcps ?? []).length} pts · RMS Error {l.rmsErrorM.toFixed(2)} m
                        </div>
                      )}

                      {l.crsWarning && (
                        <div className="flex items-start gap-1.5 rounded border border-amber-500/35 bg-amber-950/35 px-2 py-1 text-[10px] text-amber-200">
                          <FileWarning className="h-3 w-3 shrink-0 mt-0.5 text-amber-400" />
                          <span>{l.crsWarning}</span>
                        </div>
                      )}

                      {/* Opacity Slider */}
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-slate-500">Opacity</span>
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={l.opacity}
                          onChange={(e) => void handleOpacityChange(l, Number(e.target.value))}
                          className="flex-1 accent-amber-500"
                        />
                        <span className="font-mono text-[10px] text-slate-400 w-8 text-right">
                          {Math.round(l.opacity * 100)}%
                        </span>
                      </div>

                      {/* Engineering Action Row */}
                      {canEdit && (
                        <div className="pt-1.5 border-t border-[#1E2633] flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!elevRule.allowed || isBusy}
                            title={elevRule.reason}
                            onClick={() => void handleReconstructDem(l)}
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-medium ${
                              elevRule.allowed
                                ? 'border border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                                : 'border border-[#263040] bg-[#12171F] text-slate-600 cursor-not-allowed'
                            }`}
                          >
                            <Mountain className="h-3 w-3" />
                            Reconstruct 3D Terrain
                          </button>

                          {isPlanImage && (
                            <button
                              type="button"
                              onClick={() => setGcpLayer(l)}
                              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-medium text-amber-300 hover:bg-amber-500/25"
                            >
                              <Crosshair className="h-3 w-3" />
                              Georeference (GCP)
                            </button>
                          )}

                          {!isVerified && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleVerifyLayer(l)}
                              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                            >
                              <ShieldCheck className="h-3 w-3" />
                              Verify Survey Data
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Interactive GCP Affine Georeferencing Modal */}
      {gcpLayer && (
        <GcpGeoreferenceModal
          mine={activeMine}
          layer={gcpLayer}
          onClose={() => setGcpLayer(null)}
          onSaved={async () => {
            await onRefreshSpatial();
            setStatusMsg({
              kind: 'info',
              text: `Saved least-squares GCP calibration for "${gcpLayer.name}" (User Georeferenced – Pending Verification).`,
            });
          }}
        />
      )}
    </div>
  );
};
