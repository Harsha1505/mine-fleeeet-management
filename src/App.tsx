import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Cpu,
  ExternalLink,
  FileBarChart2,
  Gauge,
  Layers,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Menu,
  MessageSquare,
  Mountain,
  Radio,
  Scale,
  Settings2,
  ShieldCheck,
  Truck,
  Users,
  X,
} from 'lucide-react';
import { apiClient, setAuthToken } from './api/client';
import { AuthScreen } from './components/auth/AuthScreen';
import { DecisionSupportView } from './components/views/DecisionSupportView';
import { EquipmentMonitoringView } from './components/views/EquipmentMonitoringView';
import { FeedbackView } from './components/views/FeedbackView';
import { FleetAnalyticsView } from './components/views/FleetAnalyticsView';
import { FleetConfigurationView } from './components/views/FleetConfigurationView';
import { GeologicalMapsView } from './components/views/GeologicalMapsView';
import { GpsTrackingView } from './components/views/GpsTrackingView';
import { IotConnectivityView } from './components/views/IotConnectivityView';
import { LiveOperationView } from './components/views/LiveOperationView';
import { OverviewDashboardView } from './components/views/OverviewDashboardView';
import { PayloadMonitoringView } from './components/views/PayloadMonitoringView';
import { ReportsSettingsView } from './components/views/ReportsSettingsView';
import { RfidTripsView } from './components/views/RfidTripsView';
import { UserManagementView } from './components/views/UserManagementView';
import { evaluateDecisionSupport, type TelemetryExtras } from './engine/decisionEngine';
import { computeKpiSnapshot } from './engine/kpiCalculator';
import {
  createInitialFleetState,
  reassignTruckToZone,
  stepFleetSimulation,
  syncFleetWithConfig,
} from './engine/simulationEngine';
import {
  buildDemTerrainSurface,
  buildProvisionalTerrainSurface,
  type TerrainSurface,
} from './engine/terrainEngine';
import type {
  ConfiguredEquipment,
  ConfiguredZone,
  DataSourceMode,
  DecisionRecommendation,
  FleetStateSnapshot,
  GeologicalLayer,
  HaulRoadConfig,
  MineConfig,
  MineSpatialData,
  NavSection,
  PublicUser,
  SupervisorActionLog,
  Vec3,
} from './engine/types';

const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();

interface NavGroup {
  label: string;
  items: Array<{
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Operations',
    items: [
      { id: 'overview', label: 'Overview Dashboard', icon: LayoutDashboard },
      { id: 'live-operation', label: 'Live Mine Operations', icon: Mountain },
      { id: 'equipment', label: 'Equipment Monitoring', icon: Truck },
    ],
  },
  {
    label: 'Telemetry & Spatial',
    items: [
      { id: 'rfid-trips', label: 'RFID & Trip Management', icon: Radio },
      { id: 'payload', label: 'Payload Monitoring', icon: Scale },
      { id: 'gps-tracking', label: 'GPS Tracking & Mine Map', icon: MapIcon },
      { id: 'geological-maps', label: 'Geological Map Management', icon: Layers },
    ],
  },
  {
    label: 'Intelligence & Analytics',
    items: [
      { id: 'analytics', label: 'Fleet Analytics', icon: BarChart3 },
      { id: 'decision-support', label: 'Decision Support', icon: ShieldCheck },
    ],
  },
  {
    label: 'Configuration & Admin',
    items: [
      { id: 'fleet-config', label: 'Fleet Configuration', icon: Settings2 },
      { id: 'iot-connectivity', label: 'IoT Device Management', icon: Cpu },
      { id: 'user-management', label: 'User Management', icon: Users },
      { id: 'feedback', label: 'Feedback', icon: MessageSquare },
      { id: 'reports-settings', label: 'Reports & Settings', icon: FileBarChart2 },
    ],
  },
];

const FALLBACK_MINE: MineConfig = {
  id: 'MINE-BCCPL',
  name: 'Bharathi Cement Limestone Mine',
  location: 'Kadapa District, Andhra Pradesh (Regional Reference – Awaiting Verified Survey)',
  lat: 14.5869,
  lng: 78.5798,
  materials: ['Limestone', 'High-Grade Limestone', 'Overburden'],
  plannedMineralT: 6200,
  plannedObT: 2400,
  crusherCapTph: 1200,
  idleThresholdSec: 300,
  crusherQueueAlert: 2,
  loadingQueueAlert: 2,
  rfidDedupSec: 120,
  gpsTimeoutSec: 180,
  boundary: [],
  crs: 'EPSG:32644',
  isDefault: true,
  terrainMode: 'provisional',
  terrainSourceLabel: 'Provisional Multi-Bench Limestone Model (Not Verified Survey Data)',
  demManifest: null,
};

interface LoadedDemLodGrid {
  mineId: string;
  layerId: string | null;
  level: 0 | 1 | 2;
  width: number;
  height: number;
  minElevationM: number;
  maxElevationM: number;
  elevations: Float32Array;
}

export default function App() {
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Google Maps Platform demo key quota state
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  // Persisted Cloud SQL PostgreSQL multi-mine & fleet config state (primary default: Bharathi Cement)
  const [mines, setMines] = useState<MineConfig[]>([]);
  const [activeMineId, setActiveMineId] = useState<string>('MINE-BCCPL');
  const [configuredEquipment, setConfiguredEquipment] = useState<ConfiguredEquipment[]>([]);
  const [configuredZones, setConfiguredZones] = useState<ConfiguredZone[]>([]);
  const [spatialData, setSpatialData] = useState<MineSpatialData | null>(null);
  const [geologicalLayers, setGeologicalLayers] = useState<GeologicalLayer[]>([]);
  const [layerGeoJsonMap, setLayerGeoJsonMap] = useState<Record<string, any>>({});
  const [requestedLodLevel, setRequestedLodLevel] = useState<0 | 1 | 2>(1);
  const [demLodGrid, setDemLodGrid] = useState<LoadedDemLodGrid | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [telemetryVersion, setTelemetryVersion] = useState(0);

  // Runtime fleet simulation & hardware telemetry snapshot
  const [fleetState, setFleetState] = useState<FleetStateSnapshot>(() =>
    createInitialFleetState('demonstration')
  );
  const [hardwareExtras, setHardwareExtras] = useState<TelemetryExtras>({});

  // Restore persistent HttpOnly cookie session on initial load / page refresh
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiClient.me();
        if (!cancelled && res.user) {
          setCurrentUser(res.user);
        }
      } catch {
        // No active session cookie — render AuthScreen cleanly
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Listen for Google Maps Tier 1 quota exceeded custom event emitted from src/main.tsx
  useEffect(() => {
    const onQuotaExceeded = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  const activeMine = useMemo(
    () =>
      mines.find((m) => m.id === activeMineId) ??
      mines.find((m) => m.isDefault) ??
      mines[0] ??
      FALLBACK_MINE,
    [mines, activeMineId]
  );

  const activeHaulRoads = useMemo<HaulRoadConfig[]>(
    () => (spatialData && spatialData.mineId === activeMine.id ? spatialData.haulRoads : []),
    [spatialData, activeMine.id]
  );

  // Progressive multi-LOD DEM streaming: load LOD0 immediately, then upgrade to LOD1/LOD2 on Live Mine Operations
  useEffect(() => {
    const manifest = spatialData && spatialData.mineId === activeMine.id ? spatialData.demManifest : null;
    if (!currentUser || !manifest) {
      setDemLodGrid(null);
      return;
    }

    let cancelled = false;
    const targetLevel: 0 | 1 | 2 =
      activeSection === 'live-operation' ? requestedLodLevel : 0;

    const loadProgressive = async () => {
      try {
        // Step 1: Always stream fast LOD0 first if we don't already have this mine/layer DEM loaded
        if (
          !demLodGrid ||
          demLodGrid.mineId !== activeMine.id ||
          demLodGrid.layerId !== manifest.layerId
        ) {
          const lod0 = await apiClient.fetchDemLod(activeMine.id, 0);
          if (!cancelled) {
            setDemLodGrid({
              mineId: activeMine.id,
              layerId: manifest.layerId,
              ...lod0,
            });
          }
        }

        // Step 2: Stream higher LOD detail when requested / in Live Operations
        if (targetLevel > 0) {
          const higher = await apiClient.fetchDemLod(activeMine.id, targetLevel);
          if (!cancelled) {
            setDemLodGrid({
              mineId: activeMine.id,
              layerId: manifest.layerId,
              ...higher,
            });
          }
        }
      } catch {
        // Retain provisional terrain fallback if DEM tile fetch fails
      }
    };

    void loadProgressive();
    return () => {
      cancelled = true;
    };
  }, [currentUser, activeMine.id, spatialData, activeSection, requestedLodLevel]);

  // Single shared TerrainSurface driving 3D viewport, 2D contour map, truck grounding, and GPS projection
  const terrainSurface = useMemo<TerrainSurface>(() => {
    const manifest = spatialData && spatialData.mineId === activeMine.id ? spatialData.demManifest : null;
    if (
      manifest &&
      demLodGrid &&
      demLodGrid.mineId === activeMine.id &&
      demLodGrid.layerId === manifest.layerId
    ) {
      return buildDemTerrainSurface(activeMine, manifest, demLodGrid);
    }
    const provisionalLod: 0 | 1 | 2 =
      activeSection === 'live-operation' ? requestedLodLevel : 0;
    return buildProvisionalTerrainSurface(activeMine, activeHaulRoads, provisionalLod);
  }, [activeMine, spatialData, demLodGrid, activeHaulRoads, activeSection, requestedLodLevel]);

  // Resolve active mine's OB Dump world coordinate from its configured Dumping zone
  const activeObDumpPos = useMemo<Vec3 | undefined>(() => {
    const dumpZone = configuredZones.find((z) => z.zoneType === 'Dumping');
    if (!dumpZone) return undefined;
    return dumpZone.position;
  }, [configuredZones]);

  // Keep refs to shared spatial objects for the 120ms fleet simulation interval
  const simSpatialRef = useRef<{
    haulRoads: HaulRoadConfig[];
    terrainSurface: TerrainSurface;
    obDumpPos?: Vec3;
  }>({ haulRoads: activeHaulRoads, terrainSurface, obDumpPos: activeObDumpPos });

  useEffect(() => {
    simSpatialRef.current = {
      haulRoads: activeHaulRoads,
      terrainSurface,
      obDumpPos: activeObDumpPos,
    };
  }, [activeHaulRoads, terrainSurface, activeObDumpPos]);

  // Refresh spatial metadata, haul roads, DEM manifest, and visible vector GeoJSON layers
  const refreshSpatialForMine = useCallback(
    async (mineId: string) => {
      const [spatialRes, layersRes] = await Promise.all([
        apiClient.getMineSpatial(mineId),
        apiClient.listGeologicalLayers(mineId),
      ]);
      setSpatialData(spatialRes);
      setGeologicalLayers(layersRes.layers);

      // Lazily fetch GeoJSON payloads only for visible vector layers (metadata-only SQLite pattern)
      const visibleVectorLayers = layersRes.layers.filter((l) => l.visible && l.hasVectorData);
      if (visibleVectorLayers.length === 0) {
        setLayerGeoJsonMap({});
        return spatialRes;
      }

      const entries = await Promise.all(
        visibleVectorLayers.map(async (layer) => {
          try {
            const gj = await apiClient.fetchLayerGeoJson(mineId, layer.id);
            return [layer.id, gj] as const;
          } catch {
            return null;
          }
        })
      );
      const nextMap: Record<string, any> = {};
      entries.forEach((e) => {
        if (e) nextMap[e[0]] = e[1];
      });
      setLayerGeoJsonMap(nextMap);
      return spatialRes;
    },
    []
  );

  // Refresh mines + active mine's fleet, zones & spatial datum from SQLite and synchronize 3D/runtime engine
  const refreshAllMineData = useCallback(
    async (preferredMineId?: string) => {
      if (!currentUser) return;
      try {
        setSyncError(null);
        const { mines: fetchedMines } = await apiClient.listMines();
        setMines(fetchedMines);
        if (fetchedMines.length === 0) return;

        const defaultMine = fetchedMines.find((m) => m.isDefault) ?? fetchedMines[0];
        const targetId =
          preferredMineId && fetchedMines.some((m) => m.id === preferredMineId)
            ? preferredMineId
            : fetchedMines.some((m) => m.id === activeMineId)
            ? activeMineId
            : defaultMine.id;

        setActiveMineId(targetId);
        const targetMine = fetchedMines.find((m) => m.id === targetId) ?? defaultMine;
        const [{ equipment, zones }, spatialRes] = await Promise.all([
          apiClient.getMineFleet(targetId),
          refreshSpatialForMine(targetId),
        ]);
        setConfiguredEquipment(equipment);
        setConfiguredZones(zones);
        const provisionalSurface = buildProvisionalTerrainSurface(
          targetMine,
          spatialRes.haulRoads,
          0
        );
        setFleetState((prev) =>
          syncFleetWithConfig(
            prev,
            targetMine,
            equipment,
            zones,
            spatialRes.haulRoads,
            provisionalSurface
          )
        );
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : 'Unable to synchronize mine database');
      }
    },
    [currentUser, activeMineId, refreshSpatialForMine]
  );

  useEffect(() => {
    if (currentUser) {
      void refreshAllMineData();
    }
  }, [currentUser, refreshAllMineData]);

  // Record mine project access for Primary Super Admin monitoring audit
  const lastLoggedMineRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentUser || !activeMineId || mines.length === 0) return;
    if (lastLoggedMineRef.current === `${currentUser.id}:${activeMineId}`) return;
    lastLoggedMineRef.current = `${currentUser.id}:${activeMineId}`;
    void apiClient.recordMineAccess(activeMineId, activeSection).catch(() => {});
  }, [currentUser, activeMineId, mines.length, activeSection]);

  const handleSelectMine = useCallback(
    async (mineId: string) => {
      setActiveMineId(mineId);
      setDemLodGrid(null);
      setLayerGeoJsonMap({});
      void apiClient.recordMineAccess(mineId, activeSection).catch(() => {});
      await refreshAllMineData(mineId);
    },
    [refreshAllMineData, activeSection]
  );

  // Continuous 120ms fleet simulation tick in Demonstration Mode grounded to active terrain & haul roads
  const lastTickRef = useRef<number>(performance.now());
  useEffect(() => {
    if (!currentUser) return;
    lastTickRef.current = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dtSec = (now - lastTickRef.current) / 1000;
      lastTickRef.current = now;
      const spatial = simSpatialRef.current;
      setFleetState((prev) =>
        stepFleetSimulation(prev, dtSec, {
          haulRoads: spatial.haulRoads,
          terrainSurface: spatial.terrainSurface,
          obDumpPos: spatial.obDumpPos,
        })
      );
    }, 120);
    return () => window.clearInterval(timer);
  }, [currentUser]);

  // Real-time SSE push from backend when ESP32 posts packets over Wi-Fi HTTPS
  useEffect(() => {
    if (!currentUser || fleetState.mode !== 'live_sensor' || !activeMine.id) return;
    let es: EventSource | null = null;
    try {
      es = new EventSource(
        `/api/iot/stream?mineId=${encodeURIComponent(activeMine.id)}`,
        { withCredentials: true }
      );
      es.addEventListener('telemetry', () => {
        setTelemetryVersion((v) => v + 1);
      });
    } catch {
      // Periodic polling below remains active as fallback
    }
    return () => {
      es?.close();
    };
  }, [currentUser, fleetState.mode, activeMine.id]);

  // Sync authentic hardware telemetry for Decision Support & live modules (instant via SSE + 8s fallback)
  useEffect(() => {
    if (!currentUser || fleetState.mode !== 'live_sensor' || !activeMine.id) {
      setHardwareExtras({});
      return;
    }

    let cancelled = false;
    const pollHardware = async () => {
      try {
        const [payloadRes, gpsRes, rfidRes] = await Promise.all([
          apiClient.getPayloads(activeMine.id),
          apiClient.getGpsData(activeMine.id),
          apiClient.getRfidData(activeMine.id),
        ]);
        if (!cancelled) {
          setHardwareExtras({
            payloadRecords: payloadRes.records,
            gpsLatest: gpsRes.latest,
            rfidEvents: rfidRes.events,
          });
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    void pollHardware();
    const interval = window.setInterval(() => {
      void pollHardware();
    }, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [currentUser, fleetState.mode, activeMine.id, telemetryVersion]);

  // Derived KPIs & Decision Support recommendations
  const kpis = useMemo(() => computeKpiSnapshot(fleetState), [fleetState]);
  const recommendations = useMemo(
    () => evaluateDecisionSupport(fleetState, hardwareExtras),
    [fleetState, hardwareExtras]
  );

  // Mode, Simulation & Operational Handlers
  const handleModeChange = useCallback((mode: DataSourceMode) => {
    setFleetState((prev) => ({
      ...prev,
      mode,
      lastUpdated: new Date().toISOString(),
    }));
  }, []);

  const handleTogglePause = useCallback(() => {
    setFleetState((prev) => ({ ...prev, isPaused: !prev.isPaused }));
  }, []);

  const handleChangeSpeed = useCallback((speed: number) => {
    setFleetState((prev) => ({ ...prev, speedMultiplier: speed }));
  }, []);

  const handleReassignTruck = useCallback((truckId: string, zoneId: string) => {
    setFleetState((prev) => reassignTruckToZone(prev, truckId, zoneId));
  }, []);

  const handleToggleTruckIdle = useCallback((truckId: string) => {
    setFleetState((prev) => {
      const nowIso = new Date().toISOString();
      const trucks = prev.trucks.map((t) => {
        if (t.id !== truckId) return t;
        const goingIdle = t.phase !== 'idle';
        return {
          ...t,
          phase: goingIdle ? ('idle' as const) : ('to_loading' as const),
          status: goingIdle ? ('Idle' as const) : ('Travelling' as const),
          speedKmh: goingIdle ? 0 : 30,
          idleDurationSec: 0,
          queueIndex: -1,
          currentActivity: goingIdle
            ? 'Parked at Pit Rim Staging Bay (Supervisor Hold)'
            : `Returning to ${t.assignedLoadingPointId}`,
          lastUpdated: nowIso,
        };
      });
      return { ...prev, trucks, lastUpdated: nowIso };
    });
  }, []);

  const handleSetCrusherStatus = useCallback((status: FleetStateSnapshot['crusher']['status']) => {
    setFleetState((prev) => ({
      ...prev,
      crusher: { ...prev.crusher, status },
      lastUpdated: new Date().toISOString(),
    }));
  }, []);

  const handleApproveAction = useCallback((rec: DecisionRecommendation) => {
    setFleetState((prev) => {
      const nowIso = new Date().toISOString();
      let next = prev;
      if (rec.suggestedAction?.type === 'reassign_truck' && rec.suggestedAction.truckId && rec.suggestedAction.targetZoneId) {
        next = reassignTruckToZone(
          prev,
          rec.suggestedAction.truckId,
          rec.suggestedAction.targetZoneId,
          `${rec.suggestedAction.label} (Approved Advisory ${rec.id})`
        );
        return next;
      }
      if (rec.suggestedAction?.type === 'restore_crusher') {
        next = {
          ...prev,
          crusher: { ...prev.crusher, status: 'Operational' },
        };
      }
      const entry: SupervisorActionLog = {
        id: `ACT-${Date.now()}`,
        timestamp: nowIso,
        recommendationId: rec.id,
        category: rec.category,
        actionTaken: rec.suggestedAction?.label ?? rec.recommendedAction,
        targetEntity: rec.targetEntity,
        status: 'Executed by Supervisor' as const,
      };
      return {
        ...next,
        supervisorLog: [entry, ...next.supervisorLog].slice(0, 80),
        lastUpdated: nowIso,
      };
    });
  }, []);

  const handleAcknowledgeAlert = useCallback((rec: DecisionRecommendation) => {
    setFleetState((prev) => {
      const nowIso = new Date().toISOString();
      const entry: SupervisorActionLog = {
        id: `ACK-${Date.now()}`,
        timestamp: nowIso,
        recommendationId: rec.id,
        category: rec.category,
        actionTaken: `Acknowledged: ${rec.observation}`,
        targetEntity: rec.targetEntity,
        status: 'Acknowledged' as const,
      };
      return {
        ...prev,
        supervisorLog: [entry, ...prev.supervisorLog].slice(0, 80),
        lastUpdated: nowIso,
      };
    });
  }, []);

  const handleSaveThresholds = useCallback(
    async (patch: Partial<MineConfig>) => {
      await apiClient.updateMine(activeMine.id, patch);
      await refreshAllMineData(activeMine.id);
    },
    [activeMine.id, refreshAllMineData]
  );

  const handleUpdateDedupSec = useCallback(
    async (sec: number) => {
      await handleSaveThresholds({ rfidDedupSec: sec });
    },
    [handleSaveThresholds]
  );

  const handleLogout = useCallback(async () => {
    try {
      await apiClient.logout();
    } catch {
      // Ignore network errors on sign-out
    }
    setAuthToken(null);
    setCurrentUser(null);
    setActiveSection('overview');
  }, []);

  const visibleNavGroups = useMemo(() => {
    const isPrimary = currentUser?.isPrimarySuperAdmin === true;
    return NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => item.id !== 'user-management' || isPrimary
      ),
    })).filter((g) => g.items.length > 0);
  }, [currentUser?.isPrimarySuperAdmin]);

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#0A0D12] text-slate-200 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3">
          <div className="h-11 w-11 rounded-md bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
            <Mountain className="h-6 w-6 text-amber-400 animate-pulse" />
          </div>
          <div className="font-display text-sm font-semibold tracking-wide text-white">
            STRATAOPS
          </div>
          <div className="text-xs font-mono text-slate-400">
            Restoring authenticated workspace...
          </div>
        </div>
      </div>
    );
  }

  // Unauthenticated view
  if (!currentUser) {
    return (
      <AuthScreen
        onAuthenticated={(user) => {
          setCurrentUser(user);
          if (!user.isPrimarySuperAdmin && activeSection === 'user-management') {
            setActiveSection('overview');
          }
        }}
      />
    );
  }

  const hasGoogleMapsKey = GOOGLE_MAPS_API_KEY.length > 0;
  const highPriorityCount = recommendations.filter((r) => r.priority === 'High').length;

  const activeNavMeta =
    visibleNavGroups.flatMap((g) => g.items).find((i) => i.id === activeSection) ??
    visibleNavGroups[0].items[0];

  const renderActiveView = () => {
    switch (activeSection) {
      case 'overview':
        return (
          <OverviewDashboardView
            fleetState={fleetState}
            terrainSurface={terrainSurface}
            haulRoads={activeHaulRoads}
            kpis={kpis}
            recommendations={recommendations}
            onNavigate={setActiveSection}
            onTogglePause={handleTogglePause}
            onChangeSpeed={handleChangeSpeed}
            onReassignTruck={handleReassignTruck}
          />
        );
      case 'live-operation':
        return (
          <LiveOperationView
            activeMine={activeMine}
            fleetState={fleetState}
            terrainSurface={terrainSurface}
            haulRoads={activeHaulRoads}
            onTogglePause={handleTogglePause}
            onChangeSpeed={handleChangeSpeed}
            onReassignTruck={handleReassignTruck}
            onRequestLodUpgrade={(lvl) => setRequestedLodLevel(lvl)}
            onNavigate={setActiveSection}
          />
        );
      case 'fleet-config':
        return (
          <FleetConfigurationView
            mines={mines}
            activeMine={activeMine}
            equipment={configuredEquipment}
            zones={configuredZones}
            userRole={currentUser.role}
            onSelectMine={(id) => void handleSelectMine(id)}
            onRefreshAll={() => refreshAllMineData(activeMine.id)}
          />
        );
      case 'equipment':
        return (
          <EquipmentMonitoringView
            fleetState={fleetState}
            onReassignTruck={handleReassignTruck}
            onToggleTruckIdle={handleToggleTruckIdle}
            onSetCrusherStatus={handleSetCrusherStatus}
          />
        );
      case 'rfid-trips':
        return (
          <RfidTripsView
            activeMine={activeMine}
            fleetState={fleetState}
            userRole={currentUser.role}
            onUpdateDedupSec={handleUpdateDedupSec}
            telemetryVersion={telemetryVersion}
          />
        );
      case 'payload':
        return (
          <PayloadMonitoringView
            activeMine={activeMine}
            fleetState={fleetState}
            telemetryVersion={telemetryVersion}
          />
        );
      case 'gps-tracking':
        return (
          <GpsTrackingView
            activeMine={activeMine}
            fleetState={fleetState}
            terrainSurface={terrainSurface}
            haulRoads={activeHaulRoads}
            zones={configuredZones}
            geologicalLayers={geologicalLayers}
            layerGeoJsonMap={layerGeoJsonMap}
            hasGoogleMapsKey={hasGoogleMapsKey}
            googleMapsQuotaExceeded={quotaExceeded}
            telemetryVersion={telemetryVersion}
          />
        );
      case 'geological-maps':
        return (
          <GeologicalMapsView
            activeMine={activeMine}
            spatialData={spatialData}
            layers={geologicalLayers}
            layerGeoJsonMap={layerGeoJsonMap}
            userRole={currentUser.role}
            hasGoogleMapsKey={hasGoogleMapsKey}
            googleMapsQuotaExceeded={quotaExceeded}
            onRefreshMine={() => refreshAllMineData(activeMine.id)}
            onRefreshSpatial={async () => {
              await refreshSpatialForMine(activeMine.id);
              const { mines: refreshedMines } = await apiClient.listMines();
              setMines(refreshedMines);
            }}
          />
        );
      case 'analytics':
        return <FleetAnalyticsView fleetState={fleetState} />;
      case 'decision-support':
        return (
          <DecisionSupportView
            fleetState={fleetState}
            recommendations={recommendations}
            supervisorLog={fleetState.supervisorLog}
            onApproveAction={handleApproveAction}
            onAcknowledgeAlert={handleAcknowledgeAlert}
          />
        );
      case 'iot-connectivity':
        return (
          <IotConnectivityView
            activeMine={activeMine}
            mode={fleetState.mode}
            equipment={configuredEquipment}
            zones={configuredZones}
            userRole={currentUser.role}
            onModeChange={handleModeChange}
          />
        );
      case 'user-management':
        return <UserManagementView currentUser={currentUser} mines={mines} />;
      case 'feedback':
        return <FeedbackView activeMine={activeMine} currentUser={currentUser} />;
      case 'reports-settings':
        return (
          <ReportsSettingsView
            activeMine={activeMine}
            fleetState={fleetState}
            kpis={kpis}
            userRole={currentUser.role}
            onModeChange={handleModeChange}
            onSaveThresholds={handleSaveThresholds}
          />
        );
      default:
        return null;
    }
  };

  const shellContent = (
    <div className="min-h-screen bg-[#0A0D12] text-slate-100 flex flex-col">
      {/* Mandatory Google Maps Platform Demo Key Quota Exhausted Banner */}
      {quotaExceeded && (
        <div className="sticky top-0 z-50 border-b border-amber-500/40 bg-amber-950/95 px-4 py-2.5 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2 backdrop-blur-sm">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              Google Maps Platform demo key quota has been reached; maps have switched to open
              satellite tiles.
            </span>
          </div>
          <a
            href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-amber-300 hover:text-amber-200 underline underline-offset-2"
          >
            Learn how to upgrade to your own API key
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      <div className="flex flex-1 min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-[#263040] bg-[#0D1117] shrink-0">
          <div className="px-4 py-4 border-b border-[#263040] flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-md bg-amber-500/15 border border-amber-500/40 flex items-center justify-center shrink-0">
              <Mountain className="h-5 w-5 text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="font-display text-sm font-bold tracking-wide text-white truncate">
                STRATAOPS
              </div>
              <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 truncate">
                Mining Fleet Intelligence
              </div>
            </div>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
            {visibleNavGroups.map((group) => (
              <div key={group.label}>
                <div className="px-2.5 mb-1.5 text-[10px] font-mono uppercase tracking-widest text-slate-500">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveSection(item.id)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-xs font-medium transition-colors text-left ${
                          active
                            ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35'
                            : 'text-slate-300 hover:bg-[#19202B] hover:text-white border border-transparent'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              active ? 'text-amber-400' : 'text-slate-400'
                            }`}
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.id === 'decision-support' && recommendations.length > 0 && (
                          <span
                            className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                              highPriorityCount > 0
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            {recommendations.length}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          {/* Operator Identity Footer */}
          <div className="p-3 border-t border-[#263040] bg-[#12171F]">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {currentUser.fullName}
                </div>
                <div className="text-[11px] font-mono text-amber-400 truncate">
                  {currentUser.isPrimarySuperAdmin ? 'Primary Super Admin' : currentUser.role}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                title="Sign Out"
                className="p-2 rounded-md border border-[#263040] bg-[#19202B] text-slate-300 hover:text-white hover:border-slate-500 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-40 lg:hidden flex">
            <div
              className="fixed inset-0 bg-black/70"
              onClick={() => setMobileMenuOpen(false)}
            />
            <aside className="relative z-50 w-72 max-w-[85vw] bg-[#0D1117] border-r border-[#263040] flex flex-col h-full">
              <div className="px-4 py-3.5 border-b border-[#263040] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Mountain className="h-5 w-5 text-amber-400" />
                  <span className="font-display text-sm font-bold text-white">STRATAOPS</span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 rounded text-slate-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
                {visibleNavGroups.map((group) => (
                  <div key={group.label}>
                    <div className="px-2 mb-1 text-[10px] font-mono uppercase tracking-widest text-slate-500">
                      {group.label}
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const active = activeSection === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setActiveSection(item.id);
                              setMobileMenuOpen(false);
                            }}
                            className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium text-left ${
                              active
                                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35'
                                : 'text-slate-300 hover:bg-[#19202B]'
                            }`}
                          >
                            <Icon className="h-4 w-4 shrink-0" />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </nav>
            </aside>
          </div>
        )}

        {/* Main Workspace */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Top Operations Command Bar */}
          <header className="sticky top-0 z-30 border-b border-[#263040] bg-[#12171F]/95 backdrop-blur-sm px-4 lg:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 rounded-md border border-[#263040] bg-[#19202B] text-slate-300 hover:text-white"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="font-display text-sm sm:text-base font-semibold text-white truncate">
                    {activeNavMeta.label}
                  </h1>
                  <span className="hidden sm:inline-block text-xs text-slate-600">/</span>
                  <span className="hidden sm:inline-block text-xs font-mono text-slate-400 truncate">
                    {activeMine.id}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {/* Active Mine Switcher */}
              {mines.length > 0 && (
                <select
                  aria-label="Select Active Mine"
                  value={activeMine.id}
                  onChange={(e) => void handleSelectMine(e.target.value)}
                  className="bg-[#19202B] border border-[#263040] rounded-md px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-amber-500 max-w-[220px] truncate"
                >
                  {mines.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id} — {m.name}
                    </option>
                  ))}
                </select>
              )}

              {/* Demonstration vs Actual Hardware Data Source Switch */}
              <div className="inline-flex rounded-md border border-[#263040] bg-[#0A0D12] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => handleModeChange('demonstration')}
                  className={`px-2.5 py-1 rounded font-medium transition-colors flex items-center gap-1.5 ${
                    fleetState.mode === 'demonstration'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Gauge className="h-3.5 w-3.5" />
                  <span>Demo Pit</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('live_sensor')}
                  className={`px-2.5 py-1 rounded font-medium transition-colors flex items-center gap-1.5 ${
                    fleetState.mode === 'live_sensor'
                      ? 'bg-emerald-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" />
                  <span>Hardware IoT</span>
                </button>
              </div>
            </div>
          </header>

          {/* Main Scrollable Viewport */}
          <main className="flex-1 overflow-y-auto p-4 lg:p-6">
            {syncError && (
              <div className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-2">
                <span>Database Sync Notice: {syncError}</span>
                <button
                  type="button"
                  onClick={() => void refreshAllMineData(activeMine.id)}
                  className="font-semibold text-rose-300 underline"
                >
                  Retry
                </button>
              </div>
            )}

            {fleetState.mode === 'live_sensor' && (
              <div className="mb-4 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-emerald-300">Live ESP32 Hardware Mode Active:</strong> Simulation
                  ticks are paused. RFID trips, HX711 payloads, IR detections, and GPS coordinates stream
                  in real time from direct ESP32 Wi-Fi HTTPS packets (<span className="font-mono">/api/iot/ingest</span>).
                </span>
                <button
                  type="button"
                  onClick={() => setActiveSection('iot-connectivity')}
                  className="font-mono text-[11px] text-emerald-300 hover:text-emerald-200 underline"
                >
                  Open ESP32 Wi-Fi Setup
                </button>
              </div>
            )}

            {renderActiveView()}
          </main>
        </div>
      </div>
    </div>
  );

  if (hasGoogleMapsKey && !quotaExceeded) {
    return <APIProvider apiKey={GOOGLE_MAPS_API_KEY}>{shellContent}</APIProvider>;
  }

  return shellContent;
}
