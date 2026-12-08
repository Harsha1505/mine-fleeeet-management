import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import L from 'leaflet';
import {
  AlertTriangle,
  Compass,
  Filter,
  Layers,
  MapPin,
  Navigation,
  RefreshCw,
  Route,
  Satellite,
  Search,
  WifiOff,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import {
  distanceToNearestHaulRoadM,
  haversineMeters,
  localXZToLatLng,
  sampleTerrainAtXZ,
  type TerrainSurface,
} from '../../engine/terrainEngine';
import type {
  ConfiguredZone,
  FleetStateSnapshot,
  GeologicalLayer,
  GpsRecord,
  HaulRoadConfig,
  MineConfig,
} from '../../engine/types';

interface GpsTrackingViewProps {
  activeMine: MineConfig;
  fleetState: FleetStateSnapshot;
  terrainSurface: TerrainSurface;
  haulRoads: HaulRoadConfig[];
  zones: ConfiguredZone[];
  geologicalLayers: GeologicalLayer[];
  layerGeoJsonMap: Record<string, any>;
  hasGoogleMapsKey: boolean;
  googleMapsQuotaExceeded: boolean;
  telemetryVersion?: number;
}

type BaseMapMode = 'satellite' | 'roadmap' | 'terrain';
type EquipmentFilter = 'All' | 'Dump Truck' | 'Excavator' | 'Loader' | 'Dozer';

interface MappedUnit {
  code: string;
  category: Exclude<EquipmentFilter, 'All'>;
  status: string;
  lat: number | null;
  lng: number | null;
  elevationM: number | null;
  headingDeg: number;
  headingCardinal: string;
  speedKmh: number;
  assignedRoute: string;
  geofenceZone: string | null;
  geofenceAlert: string | null;
  routeDeviationAlert: string | null;
  deviationDistanceM: number | null;
  lastUpdated: string | null;
  connected: boolean;
  trail: Array<{ lat: number; lng: number }>;
}

const GEOLOGICAL_CATEGORIES = new Set([
  'Geological Formations',
  'Mineral Zones',
  'Overburden Zones',
]);

const SURVEY_CATEGORIES = new Set([
  'Mine Boundary',
  'Bench Contours',
  'Elevation',
  'Haul Roads',
  'Loading Zones',
  'Dumping Zones',
  'Crusher Locations',
  'Restricted Areas',
  'Safety & Restricted Zones',
]);

function radToHeadingDeg(rad: number): number {
  const deg = ((rad * 180) / Math.PI) % 360;
  return Math.round((deg + 360) % 360);
}

function degToCardinal(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

function getLayerStrokeColor(category: string): string {
  if (category.includes('Restricted')) return '#EF4444';
  if (category.includes('Boundary')) return '#F59E0B';
  if (category.includes('Contour') || category === 'Elevation') return '#38BDF8';
  if (category.includes('Haul')) return '#FB923C';
  if (category.includes('Loading')) return '#22C55E';
  if (category.includes('Dumping') || category.includes('Overburden')) return '#D97706';
  if (category.includes('Crusher')) return '#06B6D4';
  return '#A78BFA';
}

/**
 * Imperative Google Maps overlays (mine boundary, haul road corridors, geofence circles,
 * independent geological & survey GIS overlays, and equipment movement trails)
 */
const GoogleMapOverlays: React.FC<{
  mine: MineConfig;
  zones: ConfiguredZone[];
  haulRoads: HaulRoadConfig[];
  selectedUnit: MappedUnit | null;
  units: MappedUnit[];
  showHaulRoads: boolean;
  showTrails: boolean;
  activeOverlayLayers: GeologicalLayer[];
  layerGeoJsonMap: Record<string, any>;
}> = ({
  mine,
  zones,
  haulRoads,
  selectedUnit,
  units,
  showHaulRoads,
  showTrails,
  activeOverlayLayers,
  layerGeoJsonMap,
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib) return;
    const cleanup: Array<() => void> = [];

    if (mine.boundary && mine.boundary.length >= 3) {
      const poly = new mapsLib.Polygon({
        paths: mine.boundary,
        strokeColor: '#F59E0B',
        strokeOpacity: 0.9,
        strokeWeight: 2,
        fillColor: '#F59E0B',
        fillOpacity: 0.06,
        map,
      });
      cleanup.push(() => poly.setMap(null));
    }

    // Active Geological / Survey GIS overlays sorted by zOrder
    [...activeOverlayLayers]
      .sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0))
      .forEach((layer) => {
        const geojson = layerGeoJsonMap[layer.id] ?? layer.geojsonData;
        if (geojson) {
          const dataLayer = new mapsLib.Data({ map });
          try {
            dataLayer.addGeoJson(geojson);
            const color = getLayerStrokeColor(layer.layerCategory);
            dataLayer.setStyle({
              strokeColor: color,
              strokeWeight: 2,
              strokeOpacity: Math.min(1, layer.opacity + 0.15),
              fillColor: color,
              fillOpacity: Math.min(0.45, layer.opacity * 0.4),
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

    // Shared haul road corridors
    if (showHaulRoads) {
      haulRoads
        .filter((r) => r.active && r.waypoints.length >= 2)
        .forEach((road) => {
          const line = new mapsLib.Polyline({
            path: road.waypoints.map((w) => ({ lat: w.lat, lng: w.lng })),
            strokeColor: road.materialStream === 'Overburden' ? '#D97706' : '#F59E0B',
            strokeOpacity: 0.85,
            strokeWeight: 3,
            map,
          });
          cleanup.push(() => line.setMap(null));
        });
    }

    // Geofences (Loading, Dumping, Crusher, Restricted)
    zones.forEach((z) => {
      if (z.lat == null || z.lng == null) return;
      const color =
        z.zoneType === 'Restricted'
          ? '#EF4444'
          : z.zoneType === 'Crusher'
          ? '#38BDF8'
          : z.zoneType === 'Dumping'
          ? '#F59E0B'
          : '#22C55E';
      const circle = new mapsLib.Circle({
        center: { lat: z.lat, lng: z.lng },
        radius: z.radiusM || 85,
        strokeColor: color,
        strokeOpacity: 0.85,
        strokeWeight: 1.5,
        fillColor: color,
        fillOpacity: z.zoneType === 'Restricted' ? 0.24 : 0.12,
        map,
      });
      cleanup.push(() => circle.setMap(null));
    });

    // Movement trails
    if (showTrails) {
      const trailUnits = selectedUnit ? [selectedUnit] : units.filter((u) => u.category === 'Dump Truck');
      trailUnits.forEach((u) => {
        if (u.trail.length < 2) return;
        const isSel = selectedUnit?.code === u.code;
        const line = new mapsLib.Polyline({
          path: u.trail,
          strokeColor: u.routeDeviationAlert || u.geofenceAlert ? '#EF4444' : isSel ? '#F59E0B' : '#38BDF8',
          strokeOpacity: isSel ? 0.95 : 0.55,
          strokeWeight: isSel ? 3.5 : 2,
          map,
        });
        cleanup.push(() => line.setMap(null));
      });
    }

    return () => {
      cleanup.forEach((fn) => fn());
    };
  }, [
    map,
    mapsLib,
    mine.id,
    mine.boundary,
    zones,
    haulRoads,
    selectedUnit,
    units,
    showHaulRoads,
    showTrails,
    activeOverlayLayers,
    layerGeoJsonMap,
  ]);

  return null;
};

/**
 * Fallback Open Tile Map (Leaflet) supporting Satellite, Standard Map, and Terrain tiles
 */
const LeafletFallbackMap: React.FC<{
  mine: MineConfig;
  baseMapMode: BaseMapMode;
  zones: ConfiguredZone[];
  haulRoads: HaulRoadConfig[];
  units: MappedUnit[];
  selectedCode: string | null;
  showHaulRoads: boolean;
  showTrails: boolean;
  activeOverlayLayers: GeologicalLayer[];
  layerGeoJsonMap: Record<string, any>;
  onSelectUnit: (code: string) => void;
}> = ({
  mine,
  baseMapMode,
  zones,
  haulRoads,
  units,
  selectedCode,
  showHaulRoads,
  showTrails,
  activeOverlayLayers,
  layerGeoJsonMap,
  onSelectUnit,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const map = L.map(hostRef.current, {
      center: [mine.lat, mine.lng],
      zoom: 15,
      zoomControl: true,
    });
    const lg = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = lg;

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      layerGroupRef.current = null;
    };
  }, [mine.id, mine.lat, mine.lng]);

  // Swap open base tile layer when baseMapMode changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    const tileCfg =
      baseMapMode === 'roadmap'
        ? {
            url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
            attribution: 'OpenStreetMap Contributors',
            maxZoom: 19,
          }
        : baseMapMode === 'terrain'
        ? {
            url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
            attribution: 'OpenTopoMap (SRTM)',
            maxZoom: 17,
          }
        : {
            url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            attribution: 'Esri World Imagery',
            maxZoom: 19,
          };
    tileLayerRef.current = L.tileLayer(tileCfg.url, {
      attribution: tileCfg.attribution,
      maxZoom: tileCfg.maxZoom,
    }).addTo(map);
  }, [baseMapMode, mine.id]);

  // Render overlays, haul roads, geofences, and equipment markers
  useEffect(() => {
    const lg = layerGroupRef.current;
    if (!lg) return;
    lg.clearLayers();

    if (mine.boundary && mine.boundary.length >= 3) {
      L.polygon(
        mine.boundary.map((p) => [p.lat, p.lng] as [number, number]),
        { color: '#F59E0B', weight: 2, fillOpacity: 0.06 }
      ).addTo(lg);
    }

    // Geological & Survey GIS overlays
    [...activeOverlayLayers]
      .sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0))
      .forEach((layer) => {
        const geojson = layerGeoJsonMap[layer.id] ?? layer.geojsonData;
        const color = getLayerStrokeColor(layer.layerCategory);
        if (geojson) {
          try {
            L.geoJSON(geojson, {
              style: {
                color,
                weight: 2,
                opacity: Math.min(1, layer.opacity + 0.15),
                fillColor: color,
                fillOpacity: Math.min(0.45, layer.opacity * 0.4),
              },
            }).addTo(lg);
          } catch {
            // ignore malformed feature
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
          ).addTo(lg);
        }
      });

    // Shared haul road corridors
    if (showHaulRoads) {
      haulRoads
        .filter((r) => r.active && r.waypoints.length >= 2)
        .forEach((road) => {
          L.polyline(
            road.waypoints.map((w) => [w.lat, w.lng] as [number, number]),
            {
              color: road.materialStream === 'Overburden' ? '#D97706' : '#F59E0B',
              weight: 3,
              opacity: 0.85,
              dashArray: road.materialStream === 'Overburden' ? '6 4' : undefined,
            }
          )
            .bindTooltip(`${road.code}: ${road.name} (${road.materialStream})`)
            .addTo(lg);
        });
    }

    // Geofence circles
    zones.forEach((z) => {
      if (z.lat == null || z.lng == null) return;
      const color =
        z.zoneType === 'Restricted'
          ? '#EF4444'
          : z.zoneType === 'Crusher'
          ? '#38BDF8'
          : z.zoneType === 'Dumping'
          ? '#F59E0B'
          : '#22C55E';
      L.circle([z.lat, z.lng], {
        radius: z.radiusM || 85,
        color,
        weight: 1.5,
        fillOpacity: z.zoneType === 'Restricted' ? 0.24 : 0.12,
      })
        .bindTooltip(`${z.code} (${z.zoneType})`)
        .addTo(lg);
    });

    // Equipment markers & trails
    units.forEach((u) => {
      if (u.lat == null || u.lng == null) return;
      const isSel = u.code === selectedCode;
      const hasAlert = Boolean(u.geofenceAlert || u.routeDeviationAlert);
      const fillColor = hasAlert
        ? '#EF4444'
        : isSel
        ? '#F59E0B'
        : u.category === 'Excavator'
        ? '#22C55E'
        : u.category === 'Loader'
        ? '#A78BFA'
        : u.category === 'Dozer'
        ? '#FB923C'
        : '#38BDF8';

      const marker = L.circleMarker([u.lat, u.lng], {
        radius: isSel ? 9 : 6,
        color: isSel ? '#FFFFFF' : '#0A0D12',
        weight: 2,
        fillColor,
        fillOpacity: 1,
      })
        .bindTooltip(
          `${u.code} (${u.category}) · ${u.status} · ${u.speedKmh} km/h · Hdg ${u.headingDeg}° ${u.headingCardinal}`
        )
        .on('click', () => onSelectUnit(u.code));
      marker.addTo(lg);

      if (showTrails && u.trail.length >= 2 && (isSel || (!selectedCode && u.category === 'Dump Truck'))) {
        L.polyline(
          u.trail.map((p) => [p.lat, p.lng] as [number, number]),
          {
            color: hasAlert ? '#EF4444' : isSel ? '#F59E0B' : '#38BDF8',
            weight: isSel ? 3.5 : 2,
            opacity: isSel ? 0.9 : 0.55,
          }
        ).addTo(lg);
      }
    });
  }, [
    mine.boundary,
    zones,
    haulRoads,
    units,
    selectedCode,
    showHaulRoads,
    showTrails,
    activeOverlayLayers,
    layerGeoJsonMap,
    onSelectUnit,
  ]);

  return <div ref={hostRef} className="h-full w-full" />;
};

export const GpsTrackingView: React.FC<GpsTrackingViewProps> = ({
  activeMine,
  fleetState,
  terrainSurface,
  haulRoads,
  zones,
  geologicalLayers,
  layerGeoJsonMap,
  hasGoogleMapsKey,
  googleMapsQuotaExceeded,
  telemetryVersion = 0,
}) => {
  const isDemo = fleetState.mode === 'demonstration';
  const canUseGoogle = hasGoogleMapsKey && !googleMapsQuotaExceeded;
  const [provider, setProvider] = useState<'google' | 'open'>(canUseGoogle ? 'google' : 'open');
  const [baseMapMode, setBaseMapMode] = useState<BaseMapMode>('satellite');
  const [showGeologicalOverlay, setShowGeologicalOverlay] = useState(true);
  const [showSurveyOverlay, setShowSurveyOverlay] = useState(true);
  const [showHaulRoads, setShowHaulRoads] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<EquipmentFilter>('All');
  const [searchQuery, setSearchQuery] = useState('');

  const [hwLatest, setHwLatest] = useState<GpsRecord[]>([]);
  const [hwHistory, setHwHistory] = useState<GpsRecord[]>([]);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Rolling demo-mode trail buffer keyed by equipment code (cleared when mine switches)
  const demoTrailsRef = useRef<Map<string, Array<{ lat: number; lng: number }>>>(new Map());
  useEffect(() => {
    demoTrailsRef.current.clear();
    setSelectedCode(null);
  }, [activeMine.id]);

  useEffect(() => {
    if (!canUseGoogle && provider === 'google') {
      setProvider('open');
    }
  }, [canUseGoogle, provider]);

  const loadGps = async () => {
    setLoading(true);
    try {
      const res = await apiClient.getGpsData(activeMine.id);
      setHwLatest(res.latest);
      setHwHistory(res.history);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadGps();
  }, [activeMine.id, telemetryVersion]);

  const activeOverlayLayers = useMemo(() => {
    return geologicalLayers.filter((l) => {
      if (!l.visible) return false;
      const isGeo = GEOLOGICAL_CATEGORIES.has(l.layerCategory);
      const isSurvey = SURVEY_CATEGORIES.has(l.layerCategory) || !isGeo;
      return (isGeo && showGeologicalOverlay) || (isSurvey && showSurveyOverlay);
    });
  }, [geologicalLayers, showGeologicalOverlay, showSurveyOverlay]);

  const restrictedZones = useMemo(
    () => zones.filter((z) => z.zoneType === 'Restricted' && z.lat != null && z.lng != null),
    [zones]
  );

  // Build equipment GPS list using the exact shared TerrainSurface coordinate datum
  const allUnits = useMemo<MappedUnit[]>(() => {
    const checkZoneAndRoute = (
      lat: number,
      lng: number,
      isTruckMoving: boolean
    ): {
      geofenceAlert: string | null;
      routeDeviationAlert: string | null;
      deviationDistanceM: number | null;
      nearestRoadName: string | null;
    } => {
      let geofenceAlert: string | null = null;
      for (const rz of restrictedZones) {
        if (rz.lat == null || rz.lng == null) continue;
        const d = haversineMeters(lat, lng, rz.lat, rz.lng);
        if (d <= (rz.radiusM || 85)) {
          geofenceAlert = `Restricted Zone Breach: ${rz.code} (${Math.round(d)}m from center)`;
          break;
        }
      }

      if (!isTruckMoving || haulRoads.length === 0) {
        return {
          geofenceAlert,
          routeDeviationAlert: null,
          deviationDistanceM: null,
          nearestRoadName: null,
        };
      }

      const dev = distanceToNearestHaulRoadM(lat, lng, haulRoads);
      return {
        geofenceAlert,
        routeDeviationAlert: dev.isDeviated
          ? `Route Deviation: ${dev.distanceM}m off ${dev.nearestRoad?.code ?? 'corridor'}`
          : null,
        deviationDistanceM: dev.distanceM,
        nearestRoadName: dev.nearestRoad ? `${dev.nearestRoad.code} (${dev.nearestRoad.name})` : null,
      };
    };

    if (!isDemo) {
      // Actual Hardware Mode: strictly report real ESP32 GPS records; unconnected equipment is explicitly "GPS Not Connected"
      const equipmentList: Array<{ code: string; category: Exclude<EquipmentFilter, 'All'>; route: string }> = [
        ...fleetState.trucks.map((t) => ({
          code: t.id,
          category: 'Dump Truck' as const,
          route: `${t.assignedLoadingPointId} → ${t.destinationId}`,
        })),
        ...fleetState.excavators.map((e) => ({
          code: e.id,
          category: 'Excavator' as const,
          route: e.assignedLoadingPointId,
        })),
        ...fleetState.loaders.map((l) => ({
          code: l.id,
          category: 'Loader' as const,
          route: l.assignedZoneId,
        })),
        ...fleetState.dozers.map((d) => ({
          code: d.id,
          category: 'Dozer' as const,
          route: d.assignedZoneId,
        })),
      ];

      return equipmentList.map((eq) => {
        const latest = hwLatest.find((g) => g.equipment_code === eq.code);
        const trail = hwHistory
          .filter((g) => g.equipment_code === eq.code)
          .slice(0, 35)
          .reverse()
          .map((g) => ({ lat: g.lat, lng: g.lng }));

        let headingDeg = 0;
        if (trail.length >= 2) {
          const prev = trail[trail.length - 2];
          const curr = trail[trail.length - 1];
          headingDeg = radToHeadingDeg(Math.atan2(curr.lng - prev.lng, curr.lat - prev.lat));
        }

        const check =
          latest != null
            ? checkZoneAndRoute(latest.lat, latest.lng, eq.category === 'Dump Truck' && latest.speed_kmh > 2)
            : { geofenceAlert: null, routeDeviationAlert: null, deviationDistanceM: null, nearestRoadName: null };

        return {
          code: eq.code,
          category: eq.category,
          status: latest ? latest.movement_status : 'GPS Not Connected',
          lat: latest ? latest.lat : null,
          lng: latest ? latest.lng : null,
          elevationM: null,
          headingDeg,
          headingCardinal: degToCardinal(headingDeg),
          speedKmh: latest ? latest.speed_kmh : 0,
          assignedRoute: check.nearestRoadName || eq.route,
          geofenceZone: latest?.geofence_zone ?? null,
          geofenceAlert: latest?.geofence_alert ?? check.geofenceAlert,
          routeDeviationAlert: check.routeDeviationAlert,
          deviationDistanceM: check.deviationDistanceM,
          lastUpdated: latest?.recorded_at ?? null,
          connected: Boolean(latest),
          trail,
        };
      });
    }

    // Demonstration Mode: project live simulated equipment via shared TerrainSurface datum
    const list: MappedUnit[] = [];
    const appendTrail = (code: string, pt: { lat: number; lng: number }) => {
      const existing = demoTrailsRef.current.get(code) ?? [];
      const last = existing[existing.length - 1];
      if (!last || haversineMeters(last.lat, last.lng, pt.lat, pt.lng) > 4) {
        const next = [...existing, pt].slice(-28);
        demoTrailsRef.current.set(code, next);
        return next;
      }
      return existing;
    };

    fleetState.trucks.forEach((t) => {
      const ll = localXZToLatLng(t.worldPos.x, t.worldPos.z, terrainSurface);
      const elev = Math.round(sampleTerrainAtXZ(terrainSurface, t.worldPos.x, t.worldPos.z).elevationM);
      const headingDeg = radToHeadingDeg(t.headingRad);
      const trail = appendTrail(t.id, ll);
      const isTravelling = t.phase === 'to_destination' || t.phase === 'to_loading';
      const check = checkZoneAndRoute(ll.lat, ll.lng, isTravelling);

      list.push({
        code: t.id,
        category: 'Dump Truck',
        status: t.status,
        lat: ll.lat,
        lng: ll.lng,
        elevationM: elev,
        headingDeg,
        headingCardinal: degToCardinal(headingDeg),
        speedKmh: t.speedKmh,
        assignedRoute: check.nearestRoadName || `${t.assignedLoadingPointId} → ${t.destinationId}`,
        geofenceZone: t.assignedLoadingPointId,
        geofenceAlert: check.geofenceAlert,
        routeDeviationAlert: check.routeDeviationAlert,
        deviationDistanceM: check.deviationDistanceM,
        lastUpdated: t.lastUpdated,
        connected: true,
        trail,
      });
    });

    fleetState.excavators.forEach((e) => {
      const ll = localXZToLatLng(e.worldPos.x, e.worldPos.z, terrainSurface);
      const elev = Math.round(sampleTerrainAtXZ(terrainSurface, e.worldPos.x, e.worldPos.z).elevationM);
      const headingDeg = radToHeadingDeg(e.swingAngleRad);
      list.push({
        code: e.id,
        category: 'Excavator',
        status: e.status,
        lat: ll.lat,
        lng: ll.lng,
        elevationM: elev,
        headingDeg,
        headingCardinal: degToCardinal(headingDeg),
        speedKmh: 0,
        assignedRoute: `${e.assignedLoadingPointId} Face`,
        geofenceZone: e.assignedLoadingPointId,
        geofenceAlert: null,
        routeDeviationAlert: null,
        deviationDistanceM: null,
        lastUpdated: e.lastUpdated,
        connected: true,
        trail: [ll],
      });
    });

    fleetState.loaders.forEach((l) => {
      const ll = localXZToLatLng(l.worldPos.x, l.worldPos.z, terrainSurface);
      const elev = Math.round(sampleTerrainAtXZ(terrainSurface, l.worldPos.x, l.worldPos.z).elevationM);
      const headingDeg = radToHeadingDeg(l.headingRad);
      list.push({
        code: l.id,
        category: 'Loader',
        status: l.status,
        lat: ll.lat,
        lng: ll.lng,
        elevationM: elev,
        headingDeg,
        headingCardinal: degToCardinal(headingDeg),
        speedKmh: l.status === 'Offline' ? 0 : 9,
        assignedRoute: `${l.assignedZoneId} Stockpile`,
        geofenceZone: l.assignedZoneId,
        geofenceAlert: null,
        routeDeviationAlert: null,
        deviationDistanceM: null,
        lastUpdated: l.lastUpdated,
        connected: true,
        trail: [ll],
      });
    });

    fleetState.dozers.forEach((d) => {
      const ll = localXZToLatLng(d.worldPos.x, d.worldPos.z, terrainSurface);
      const elev = Math.round(sampleTerrainAtXZ(terrainSurface, d.worldPos.x, d.worldPos.z).elevationM);
      const headingDeg = radToHeadingDeg(d.headingRad);
      list.push({
        code: d.id,
        category: 'Dozer',
        status: d.status,
        lat: ll.lat,
        lng: ll.lng,
        elevationM: elev,
        headingDeg,
        headingCardinal: degToCardinal(headingDeg),
        speedKmh: d.status === 'Offline' ? 0 : 6,
        assignedRoute: `${d.assignedZoneId} Pad`,
        geofenceZone: d.assignedZoneId,
        geofenceAlert: null,
        routeDeviationAlert: null,
        deviationDistanceM: null,
        lastUpdated: d.lastUpdated,
        connected: true,
        trail: [ll],
      });
    });

    return list;
  }, [isDemo, fleetState, terrainSurface, haulRoads, restrictedZones, hwLatest, hwHistory]);

  const filteredUnits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allUnits.filter((u) => {
      if (categoryFilter !== 'All' && u.category !== categoryFilter) return false;
      if (q && !u.code.toLowerCase().includes(q) && !u.assignedRoute.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allUnits, categoryFilter, searchQuery]);

  const selectedUnit = useMemo(
    () => allUnits.find((u) => u.code === selectedCode) ?? null,
    [allUnits, selectedCode]
  );

  const connectedCount = allUnits.filter((u) => u.connected).length;
  const activeAlertsCount = allUnits.filter((u) => u.geofenceAlert || u.routeDeviationAlert).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            GPS Equipment Tracking &amp; Mine Base Map
          </h2>
          <p className="text-xs text-slate-400">
            Synchronized with {activeMine.name} ({terrainSurface.crsCode}) — geofence monitoring, haul-road corridor deviation detection, and independent geological/survey overlays.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Base Map Mode Selector */}
          <div className="inline-flex rounded-md border border-[#263040] bg-[#12171F] p-0.5 text-xs">
            {(
              [
                { id: 'satellite', label: 'Satellite' },
                { id: 'roadmap', label: 'Standard Map' },
                { id: 'terrain', label: 'Terrain' },
              ] as Array<{ id: BaseMapMode; label: string }>
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setBaseMapMode(mode.id)}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  baseMapMode === mode.id
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {/* Tile Provider Selector */}
          <div className="inline-flex rounded-md border border-[#263040] bg-[#12171F] p-0.5 text-xs">
            <button
              type="button"
              disabled={!canUseGoogle}
              onClick={() => setProvider('google')}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${
                provider === 'google'
                  ? 'bg-slate-700 text-white font-semibold'
                  : 'text-slate-400 hover:text-white disabled:opacity-40'
              }`}
            >
              Google
            </button>
            <button
              type="button"
              onClick={() => setProvider('open')}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${
                provider === 'open'
                  ? 'bg-slate-700 text-white font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Open Tiles
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadGps()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Sync GPS
          </button>
        </div>
      </div>

      {/* Mode, Imagery Disclaimer & Independent Overlay Toggles */}
      <div className="rounded-md border border-[#263040] bg-[#12171F] px-4 py-2.5 text-xs space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Satellite className="h-4 w-4 text-amber-400 shrink-0" />
            <span className="text-slate-200">
              {isDemo
                ? 'Demonstration Data: Live simulated equipment projected onto the shared mine coordinate datum.'
                : connectedCount > 0
                ? `Hardware Data: ${connectedCount} equipment GPS receiver(s) reporting authentic ESP32 coordinates.`
                : 'Hardware Data: GPS Not Connected / Location Unavailable — awaiting authentic ESP32 NEO-6M / U-Blox packets.'}
            </span>
          </div>
          <div className="flex items-center gap-3 font-mono text-[11px] text-slate-400 tabular-nums">
            <span>
              Datum: {activeMine.lat.toFixed(5)}, {activeMine.lng.toFixed(5)}
            </span>
            <span>Roads: {haulRoads.length}</span>
            <span className={activeAlertsCount > 0 ? 'text-red-400 font-semibold' : 'text-emerald-400'}>
              Alerts: {activeAlertsCount}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1E2633] pt-2">
          <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1 font-mono uppercase text-slate-500">
              <Layers className="h-3.5 w-3.5" /> Overlays:
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showHaulRoads}
                onChange={(e) => setShowHaulRoads(e.target.checked)}
                className="accent-amber-500"
              />
              Haul Road Corridors
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showGeologicalOverlay}
                onChange={(e) => setShowGeologicalOverlay(e.target.checked)}
                className="accent-amber-500"
              />
              Geological Layers
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showSurveyOverlay}
                onChange={(e) => setShowSurveyOverlay(e.target.checked)}
                className="accent-amber-500"
              />
              Mine Survey Layers ({activeOverlayLayers.length} active)
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showTrails}
                onChange={(e) => setShowTrails(e.target.checked)}
                className="accent-amber-500"
              />
              Movement Trails
            </label>
          </div>
          <span className="text-[11px] text-slate-500">
            Satellite/base tiles provide visual context only; 3D terrain elevation uses verified DEM or survey contours.
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        {/* Base Map Viewport */}
        <div className="xl:col-span-3 h-[560px] rounded-lg border border-[#263040] bg-[#0A0D12] overflow-hidden relative">
          {provider === 'google' && canUseGoogle ? (
            <GoogleMap
              defaultCenter={{ lat: activeMine.lat, lng: activeMine.lng }}
              center={{ lat: activeMine.lat, lng: activeMine.lng }}
              defaultZoom={15}
              mapId="DEMO_MAP_ID"
              mapTypeId={baseMapMode}
              gestureHandling="greedy"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              className="h-full w-full"
            >
              <GoogleMapOverlays
                mine={activeMine}
                zones={zones}
                haulRoads={haulRoads}
                selectedUnit={selectedUnit}
                units={filteredUnits}
                showHaulRoads={showHaulRoads}
                showTrails={showTrails}
                activeOverlayLayers={activeOverlayLayers}
                layerGeoJsonMap={layerGeoJsonMap}
              />
              {filteredUnits.map((u) =>
                u.lat != null && u.lng != null ? (
                  <AdvancedMarker
                    key={u.code}
                    position={{ lat: u.lat, lng: u.lng }}
                    onClick={() => setSelectedCode(u.code)}
                  >
                    <div
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold shadow-md transition-transform ${
                        selectedCode === u.code
                          ? 'scale-110 border-white bg-amber-500 text-slate-950'
                          : u.geofenceAlert || u.routeDeviationAlert
                          ? 'border-red-300 bg-red-600 text-white'
                          : u.category === 'Excavator'
                          ? 'border-emerald-300/70 bg-[#0A0D12]/95 text-emerald-300'
                          : u.category === 'Loader'
                          ? 'border-violet-300/70 bg-[#0A0D12]/95 text-violet-300'
                          : u.category === 'Dozer'
                          ? 'border-orange-300/70 bg-[#0A0D12]/95 text-orange-300'
                          : 'border-sky-300/70 bg-[#0A0D12]/95 text-white'
                      }`}
                    >
                      {u.code}
                    </div>
                  </AdvancedMarker>
                ) : null
              )}
            </GoogleMap>
          ) : (
            <LeafletFallbackMap
              mine={activeMine}
              baseMapMode={baseMapMode}
              zones={zones}
              haulRoads={haulRoads}
              units={filteredUnits}
              selectedCode={selectedCode}
              showHaulRoads={showHaulRoads}
              showTrails={showTrails}
              activeOverlayLayers={activeOverlayLayers}
              layerGeoJsonMap={layerGeoJsonMap}
              onSelectUnit={(c) => setSelectedCode(c)}
            />
          )}

          {/* Legend Strip */}
          <div className="pointer-events-none absolute bottom-3 left-3 z-[400] flex flex-wrap items-center gap-3 rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Loading
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-sky-400" /> Crusher / Trucks
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> OB Dump / Haul Corridor
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Restricted / Deviation Alert
            </span>
          </div>
        </div>

        {/* Equipment GPS List, Filter & Detailed Inspector */}
        <div className="rounded-lg border border-[#263040] bg-[#12171F] flex flex-col h-[560px] overflow-hidden">
          <div className="border-b border-[#263040] px-3.5 py-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Navigation className="h-4 w-4 text-amber-400" />
                <h3 className="font-display text-sm font-semibold text-white">Tracked Fleet</h3>
              </div>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {filteredUnits.filter((u) => u.connected).length}/{filteredUnits.length}
              </span>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter unit ID or route..."
                className="w-full rounded border border-[#263040] bg-[#0A0D12] pl-8 pr-2.5 py-1 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              <Filter className="h-3 w-3 text-slate-500 shrink-0 mr-0.5" />
              {(['All', 'Dump Truck', 'Excavator', 'Loader', 'Dozer'] as EquipmentFilter[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`rounded px-2 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                    categoryFilter === cat
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'bg-[#19202B] text-slate-400 hover:text-white'
                  }`}
                >
                  {cat === 'Dump Truck' ? 'Trucks' : cat}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#1E2633]">
            {filteredUnits.map((u) => {
              const isSel = selectedCode === u.code;
              const alertText = u.geofenceAlert || u.routeDeviationAlert;
              return (
                <button
                  key={u.code}
                  type="button"
                  onClick={() => setSelectedCode(u.code)}
                  className={`w-full text-left px-3.5 py-2.5 text-xs transition-colors ${
                    isSel ? 'bg-amber-500/12' : 'hover:bg-[#19202B]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono font-semibold text-white">{u.code}</span>
                      <span className="text-[10px] text-slate-500 truncate">{u.category}</span>
                    </div>
                    <span
                      className={`text-[11px] shrink-0 ${
                        !u.connected
                          ? 'text-slate-500'
                          : alertText
                          ? 'text-red-400 font-semibold'
                          : 'text-emerald-400'
                      }`}
                    >
                      {u.connected ? u.status : 'GPS Not Connected'}
                    </span>
                  </div>

                  {u.connected && u.lat != null && u.lng != null ? (
                    <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
                      <span>
                        {u.lat.toFixed(5)}, {u.lng.toFixed(5)}
                      </span>
                      <span>
                        {u.speedKmh} km/h · {u.headingDeg}° {u.headingCardinal}
                      </span>
                    </div>
                  ) : (
                    <div className="mt-1 flex items-center gap-1 text-[10px] text-slate-500">
                      <WifiOff className="h-3 w-3" /> Location Unavailable
                    </div>
                  )}

                  {alertText && (
                    <div className="mt-1 flex items-center gap-1 text-[10px] text-red-400">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span className="truncate">{alertText}</span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {selectedUnit && (
            <div className="border-t border-[#263040] bg-[#0A0D12] p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-amber-400">{selectedUnit.code}</span>
                <span className="text-[11px] text-slate-400">
                  {selectedUnit.category} · {isDemo ? 'Demo' : 'Hardware'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-200 tabular-nums">
                <MapPin className="h-3 w-3 text-slate-500 shrink-0" />
                {selectedUnit.connected && selectedUnit.lat != null && selectedUnit.lng != null
                  ? `${selectedUnit.lat.toFixed(6)}, ${selectedUnit.lng.toFixed(6)}${
                      selectedUnit.elevationM != null ? ` · ${selectedUnit.elevationM} mRL` : ''
                    }`
                  : 'GPS Not Connected / Location Unavailable'}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Compass className="h-3 w-3 text-slate-500" />
                  Heading: <span className="font-mono text-slate-200">{selectedUnit.headingDeg}° ({selectedUnit.headingCardinal})</span>
                </span>
                <span className="font-mono text-slate-200">{selectedUnit.speedKmh} km/h</span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400 truncate">
                <Route className="h-3 w-3 text-slate-500 shrink-0" />
                Route: <span className="font-mono text-slate-200 truncate">{selectedUnit.assignedRoute}</span>
              </div>
              {(selectedUnit.geofenceAlert || selectedUnit.routeDeviationAlert) && (
                <div className="rounded border border-red-500/40 bg-red-950/50 px-2 py-1 text-[10px] text-red-300">
                  {selectedUnit.geofenceAlert || selectedUnit.routeDeviationAlert}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
