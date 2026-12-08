import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  Layers,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Truck,
  X,
} from 'lucide-react';
import { buildHaulWaypoints } from '../../engine/mineTopology';
import {
  formatProjectedCoordinates,
  localXZToLatLng,
  sampleTerrainAtXZ,
  type TerrainSurface,
} from '../../engine/terrainEngine';
import type {
  FleetStateSnapshot,
  HaulRoadConfig,
  LoadingZone,
  SpatialSelectionPoint,
  TerrainViewMode,
} from '../../engine/types';
import {
  buildCrusherStationMesh,
  buildDemTerrainMeshGroup,
  buildDozerMesh,
  buildDumpTruckMesh,
  buildExcavatorMesh,
  buildLoadingZoneMarker,
  buildWheelLoaderMesh,
  disposeObject3D,
  STATUS_COLORS,
  type CrusherMeshRig,
  type DemTerrainRig,
  type DozerMeshRig,
  type ExcavatorMeshRig,
  type LoaderMeshRig,
  type TruckMeshRig,
} from './proceduralAssets';

type CameraPresetId = 'isometric' | 'top' | 'side' | 'working_face' | 'crusher';

interface CameraPreset {
  id: CameraPresetId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
}

const CAMERA_PRESETS: CameraPreset[] = [
  { id: 'isometric', label: 'Isometric', position: [48, 36, 46], target: [0, 1.5, 0] },
  { id: 'top', label: 'Top View', position: [0, 74, 8], target: [0, 1, 0] },
  { id: 'side', label: 'Side View', position: [64, 16, 4], target: [0, 2, 0] },
  { id: 'working_face', label: 'Working Face', position: [18, 16, 28], target: [-2, -0.5, 8] },
  { id: 'crusher', label: 'Crusher Pad', position: [46, 22, 6], target: [26, 6.5, -14] },
];

export interface SelectedEntity {
  type: 'truck' | 'excavator' | 'loader' | 'dozer' | 'crusher' | 'zone';
  id: string;
}

interface ProjectedLabel {
  id: string;
  text: string;
  subtext?: string;
  x: number;
  y: number;
  kind: 'truck' | 'zone' | 'crusher' | 'bench' | 'excavator' | 'loader' | 'dozer';
  accentColor: string;
}

interface IsometricMineViewportProps {
  fleetState: FleetStateSnapshot;
  terrainSurface: TerrainSurface;
  haulRoads: HaulRoadConfig[];
  compact?: boolean;
  viewMode?: TerrainViewMode;
  verticalExaggeration?: number;
  terrainOpacity?: number;
  contourIntervalM?: number;
  showContours?: boolean;
  showBenchLabels?: boolean;
  selectedPoint?: SpatialSelectionPoint | null;
  externalSelectedEntity?: SelectedEntity | null;
  onSelectPoint?: (pt: SpatialSelectionPoint | null) => void;
  onTogglePause?: () => void;
  onChangeSpeed?: (speed: number) => void;
  onReassignTruck?: (truckId: string, zoneId: string) => void;
  onOpenFullView?: () => void;
  onRequestLodUpgrade?: (level: 0 | 1 | 2) => void;
}

const _projVec = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export const IsometricMineViewport: React.FC<IsometricMineViewportProps> = ({
  fleetState,
  terrainSurface,
  haulRoads,
  compact = false,
  viewMode = '3d-terrain',
  verticalExaggeration = 1.0,
  terrainOpacity = 1.0,
  contourIntervalM = 5,
  showContours = true,
  showBenchLabels = true,
  selectedPoint = null,
  externalSelectedEntity = null,
  onSelectPoint,
  onTogglePause,
  onChangeSpeed,
  onReassignTruck,
  onOpenFullView,
  onRequestLodUpgrade,
}) => {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const fleetStateRef = useRef<FleetStateSnapshot>(fleetState);
  fleetStateRef.current = fleetState;

  const surfaceRef = useRef<TerrainSurface>(terrainSurface);
  surfaceRef.current = terrainSurface;

  const haulRoadsRef = useRef<HaulRoadConfig[]>(haulRoads);
  haulRoadsRef.current = haulRoads;

  const exagRef = useRef<number>(verticalExaggeration);
  exagRef.current = verticalExaggeration;

  const viewModeRef = useRef<TerrainViewMode>(viewMode);
  viewModeRef.current = viewMode;

  const showBenchLabelsRef = useRef<boolean>(showBenchLabels);
  showBenchLabelsRef.current = showBenchLabels;

  const onSelectPointRef = useRef(onSelectPoint);
  onSelectPointRef.current = onSelectPoint;

  const onRequestLodUpgradeRef = useRef(onRequestLodUpgrade);
  onRequestLodUpgradeRef.current = onRequestLodUpgrade;

  const [activePreset, setActivePreset] = useState<CameraPresetId>('isometric');
  const [showRoutes, setShowRoutes] = useState(true);
  const [showLabels, setShowLabels] = useState(!compact);
  const [dockCollapsed, setDockCollapsed] = useState(compact);
  const [selected, setSelected] = useState<SelectedEntity | null>(null);
  const [followSelected, setFollowSelected] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [labels, setLabels] = useState<ProjectedLabel[]>([]);
  const [cursorReadout, setCursorReadout] = useState<{
    lat: number;
    lng: number;
    elevM: number;
    slopeDeg: number;
    benchTag: string;
  } | null>(null);

  useEffect(() => {
    if (externalSelectedEntity) {
      setSelected(externalSelectedEntity);
    }
  }, [externalSelectedEntity]);

  const showRoutesRef = useRef(showRoutes);
  showRoutesRef.current = showRoutes;
  const showLabelsRef = useRef(showLabels);
  showLabelsRef.current = showLabels;
  const selectedRef = useRef<SelectedEntity | null>(selected);
  selectedRef.current = selected;
  const followRef = useRef(followSelected);
  followRef.current = followSelected;

  const selectedPointRef = useRef<SpatialSelectionPoint | null>(selectedPoint);
  selectedPointRef.current = selectedPoint;

  const cameraGoalRef = useRef<{
    pos: [number, number, number];
    target: [number, number, number];
  } | null>(null);

  // When a point is selected from the synchronized 2D contour map, focus the 3D camera smoothly onto it
  useEffect(() => {
    if (selectedPoint && selectedPoint.source === '2d') {
      const ground = sampleTerrainAtXZ(terrainSurface, selectedPoint.x, selectedPoint.z, verticalExaggeration);
      cameraGoalRef.current = {
        pos: [selectedPoint.x + 22, ground.worldY + 19, selectedPoint.z + 22],
        target: [selectedPoint.x, ground.worldY + 0.6, selectedPoint.z],
      };
      setFollowSelected(false);
    }
  }, [selectedPoint, terrainSurface, verticalExaggeration]);

  // Ref for rebuilding terrain geometry cleanly when DEM LOD, exaggeration, opacity, contours, or view mode changes
  const rebuildTerrainFnRef = useRef<(() => void) | null>(null);
  const terrainOptionsRef = useRef({
    verticalExaggeration,
    terrainOpacity,
    contourIntervalM,
    showContours,
    viewMode,
  });
  terrainOptionsRef.current = {
    verticalExaggeration,
    terrainOpacity,
    contourIntervalM,
    showContours,
    viewMode,
  };

  useEffect(() => {
    rebuildTerrainFnRef.current?.();
  }, [terrainSurface, verticalExaggeration, terrainOpacity, contourIntervalM, showContours, viewMode]);

  const triggerPreset = (presetId: CameraPresetId) => {
    const found = CAMERA_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setActivePreset(presetId);
    setFollowSelected(false);
    if (presetId === 'crusher') {
      const cp = fleetStateRef.current.crusher.position;
      const cy = sampleTerrainAtXZ(surfaceRef.current, cp.x, cp.z, exagRef.current).worldY;
      cameraGoalRef.current = {
        pos: [cp.x + 18, cy + 16, cp.z + 20],
        target: [cp.x, cy + 1.5, cp.z],
      };
      return;
    }
    cameraGoalRef.current = { pos: [...found.position], target: [...found.target] };
  };

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const isSoftwareGl = detectSoftwareWebGL();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('WebGL2 context could not be initialized in this browser.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const initW = host.clientWidth || 960;
    const initH = host.clientHeight || 540;
    renderer.setSize(initW, initH);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0d12);
    scene.fog = new THREE.FogExp2(0x0a0d12, 0.0045);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(36, initW / initH, 0.5, 340);
    camera.position.set(48, 36, 46);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1.5, 0);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.minDistance = 14;
    controls.maxDistance = 120;
    controls.update();

    const onControlStart = () => {
      cameraGoalRef.current = null;
      setFollowSelected(false);
    };
    controls.addEventListener('start', onControlStart);

    const hemiLight = new THREE.HemisphereLight(0xb2cde8, 0x3b352e, 0.9);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff1d6, 2.0);
    sunLight.position.set(42, 54, 30);
    sunLight.castShadow = !isSoftwareGl;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.left = -52;
    sunLight.shadow.camera.right = 52;
    sunLight.shadow.camera.top = 52;
    sunLight.shadow.camera.bottom = -52;
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 160;
    sunLight.shadow.bias = -0.0005;
    sunLight.shadow.normalBias = 0.03;
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x7aa4d6, 0.65);
    rimLight.position.set(-44, 24, -36);
    scene.add(rimLight);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    // Dynamic Multi-LOD DEM Terrain Container
    const terrainHolder = new THREE.Group();
    scene.add(terrainHolder);
    let currentTerrainRig: DemTerrainRig | null = null;

    const resolveColorMode = (
      mode: TerrainViewMode
    ): 'natural' | 'topographic' | 'bench' | 'geological' => {
      if (mode === 'topographic') return 'topographic';
      if (mode === 'bench') return 'bench';
      if (mode === 'geological') return 'geological';
      return 'natural';
    };

    const rebuildTerrain = () => {
      if (currentTerrainRig) {
        terrainHolder.remove(currentTerrainRig.root);
        disposeObject3D(currentTerrainRig.root);
        currentTerrainRig = null;
      }
      const opts = terrainOptionsRef.current;
      const colorMode = resolveColorMode(opts.viewMode);
      const effectiveOpacity =
        opts.viewMode === 'equipment'
          ? Math.min(opts.terrainOpacity, 0.72)
          : opts.terrainOpacity;

      currentTerrainRig = buildDemTerrainMeshGroup(surfaceRef.current, {
        maxAnisotropy: maxAniso,
        verticalExaggeration: opts.verticalExaggeration,
        opacity: effectiveOpacity,
        colorMode,
        contourIntervalM: opts.contourIntervalM,
        showContours: opts.showContours || opts.viewMode === 'topographic' || opts.viewMode === 'bench',
      });
      terrainHolder.add(currentTerrainRig.root);
    };

    rebuildTerrainFnRef.current = rebuildTerrain;
    rebuildTerrain();

    const crusherRig: CrusherMeshRig = buildCrusherStationMesh(maxAniso);
    scene.add(crusherRig.root);

    const routeLinesGroup = new THREE.Group();
    scene.add(routeLinesGroup);

    const zoneMarkersGroup = new THREE.Group();
    scene.add(zoneMarkersGroup);

    const truckRigs = new Map<string, TruckMeshRig>();
    const excavatorRigs = new Map<string, ExcavatorMeshRig>();
    const loaderRigs = new Map<string, LoaderMeshRig>();
    const dozerRigs = new Map<string, DozerMeshRig>();
    let hitboxes: THREE.Object3D[] = [crusherRig.hitbox];

    const rebuildHitboxes = () => {
      const next: THREE.Object3D[] = [crusherRig.hitbox];
      truckRigs.forEach((r) => next.push(r.hitbox));
      excavatorRigs.forEach((r) => next.push(r.hitbox));
      loaderRigs.forEach((r) => next.push(r.hitbox));
      dozerRigs.forEach((r) => next.push(r.hitbox));
      zoneMarkersGroup.traverse((obj) => {
        if (obj.userData?.entityType === 'zone') next.push(obj);
      });
      hitboxes = next;
    };

    const syncDynamicFleetMeshes = (snap: FleetStateSnapshot) => {
      let dirty = false;
      const activeTruckIds = new Set(snap.trucks.map((t) => t.id));
      for (const [id, rig] of truckRigs.entries()) {
        if (!activeTruckIds.has(id)) {
          scene.remove(rig.root);
          disposeObject3D(rig.root);
          truckRigs.delete(id);
          dirty = true;
        }
      }
      for (const t of snap.trucks) {
        if (!truckRigs.has(t.id)) {
          const rig = buildDumpTruckMesh(t.id, t.materialType);
          const wy = sampleTerrainAtXZ(surfaceRef.current, t.worldPos.x, t.worldPos.z, exagRef.current).worldY;
          rig.root.position.set(t.worldPos.x, wy, t.worldPos.z);
          rig.root.rotation.y = t.headingRad;
          scene.add(rig.root);
          truckRigs.set(t.id, rig);
          dirty = true;
        }
      }

      const activeExIds = new Set(snap.excavators.map((e) => e.id));
      for (const [id, rig] of excavatorRigs.entries()) {
        if (!activeExIds.has(id)) {
          scene.remove(rig.root);
          disposeObject3D(rig.root);
          excavatorRigs.delete(id);
          dirty = true;
        }
      }
      for (const e of snap.excavators) {
        if (!excavatorRigs.has(e.id)) {
          const rig = buildExcavatorMesh(e.id);
          const wy = sampleTerrainAtXZ(surfaceRef.current, e.worldPos.x, e.worldPos.z, exagRef.current).worldY;
          rig.root.position.set(e.worldPos.x, wy, e.worldPos.z);
          scene.add(rig.root);
          excavatorRigs.set(e.id, rig);
          dirty = true;
        }
      }

      const activeLdIds = new Set(snap.loaders.map((l) => l.id));
      for (const [id, rig] of loaderRigs.entries()) {
        if (!activeLdIds.has(id)) {
          scene.remove(rig.root);
          disposeObject3D(rig.root);
          loaderRigs.delete(id);
          dirty = true;
        }
      }
      for (const l of snap.loaders) {
        if (!loaderRigs.has(l.id)) {
          const rig = buildWheelLoaderMesh(l.id);
          const wy = sampleTerrainAtXZ(surfaceRef.current, l.worldPos.x, l.worldPos.z, exagRef.current).worldY;
          rig.root.position.set(l.worldPos.x, wy, l.worldPos.z);
          rig.root.rotation.y = l.headingRad;
          scene.add(rig.root);
          loaderRigs.set(l.id, rig);
          dirty = true;
        }
      }

      const activeDzIds = new Set(snap.dozers.map((d) => d.id));
      for (const [id, rig] of dozerRigs.entries()) {
        if (!activeDzIds.has(id)) {
          scene.remove(rig.root);
          disposeObject3D(rig.root);
          dozerRigs.delete(id);
          dirty = true;
        }
      }
      for (const d of snap.dozers) {
        if (!dozerRigs.has(d.id)) {
          const rig = buildDozerMesh(d.id);
          const wy = sampleTerrainAtXZ(surfaceRef.current, d.worldPos.x, d.worldPos.z, exagRef.current).worldY;
          rig.root.position.set(d.worldPos.x, wy, d.worldPos.z);
          rig.root.rotation.y = d.headingRad;
          scene.add(rig.root);
          dozerRigs.set(d.id, rig);
          dirty = true;
        }
      }

      if (dirty) rebuildHitboxes();
    };

    let lastZonesSignature = '';
    const syncZonesAndRoutes = (zones: LoadingZone[]) => {
      const exag = exagRef.current;
      const vm = viewModeRef.current;
      const surf = surfaceRef.current;
      const roads = haulRoadsRef.current;
      const sig = `${surf.mineId}|${surf.lodLevel}|${exag.toFixed(2)}|${vm}|${roads.length}|` +
        zones
          .map((z) => `${z.id}:${z.active}:${z.materialType}:${z.position.x.toFixed(1)},${z.position.z.toFixed(1)}`)
          .join('|');
      if (sig === lastZonesSignature) return;
      lastZonesSignature = sig;

      while (zoneMarkersGroup.children.length > 0) {
        const child = zoneMarkersGroup.children[0];
        zoneMarkersGroup.remove(child);
        disposeObject3D(child);
      }
      while (routeLinesGroup.children.length > 0) {
        const child = routeLinesGroup.children[0];
        routeLinesGroup.remove(child);
        disposeObject3D(child);
      }

      const routeRadius = vm === 'haul-road' || vm === 'ob-mineral' ? 0.28 : 0.14;
      const routeOpacity = vm === 'haul-road' || vm === 'ob-mineral' ? 0.92 : 0.62;

      zones.forEach((z) => {
        const zGround = sampleTerrainAtXZ(surf, z.position.x, z.position.z, exag);
        const marker = buildLoadingZoneMarker(z.id, z.materialType, z.active);
        marker.position.set(z.position.x, zGround.worldY, z.position.z);
        zoneMarkersGroup.add(marker);

        const rawPts = buildHaulWaypoints(z, true, {
          haulRoads: roads,
          crusherPos: fleetStateRef.current.crusher.position,
          crusherQueueStart: fleetStateRef.current.crusher.queueEntryPoint,
          terrainSurface: surf,
        });
        const liftedPts = rawPts.map((p) => {
          const s = sampleTerrainAtXZ(surf, p.x, p.z, exag);
          return new THREE.Vector3(p.x, s.worldY + 0.18, p.z);
        });
        if (liftedPts.length >= 2) {
          const curve = new THREE.CatmullRomCurve3(liftedPts);
          const tubeGeo = new THREE.TubeGeometry(curve, 44, routeRadius, 6, false);
          const tubeMat = new THREE.MeshBasicMaterial({
            color: z.materialType === 'Mineral' ? 0x38bdf8 : 0xf59e0b,
            transparent: true,
            opacity: z.active ? routeOpacity : 0.18,
          });
          routeLinesGroup.add(new THREE.Mesh(tubeGeo, tubeMat));
        }
      });

      rebuildHitboxes();
    };

    syncDynamicFleetMeshes(fleetStateRef.current);
    syncZonesAndRoutes(fleetStateRef.current.loadingZones);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (ev: PointerEvent) => {
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hits = raycaster.intersectObjects(hitboxes, false);
      if (hits.length > 0) {
        const meta = hits[0].object.userData as { entityType: SelectedEntity['type']; entityId: string };
        if (meta?.entityId) {
          setSelected({ type: meta.entityType, id: meta.entityId });
          return;
        }
      }

      // If no equipment was clicked, raycast onto DEM terrain mesh for bidirectional 3D -> 2D highlight!
      if (currentTerrainRig) {
        const terrainHits = raycaster.intersectObject(currentTerrainRig.terrainMesh, false);
        if (terrainHits.length > 0) {
          const p = terrainHits[0].point;
          const surf = surfaceRef.current;
          const sample = sampleTerrainAtXZ(surf, p.x, p.z, exagRef.current);
          const { lat, lng } = localXZToLatLng(p.x, p.z, surf);
          onSelectPointRef.current?.({
            x: p.x,
            z: p.z,
            worldY: sample.worldY,
            elevationM: sample.elevationM,
            lat,
            lng,
            benchTag: sample.benchTag,
            source: '3d',
          });
          setSelected(null);
          setFollowSelected(false);
          return;
        }
      }

      setSelected(null);
      setFollowSelected(false);
    };

    let lastHoverCheck = 0;
    const onPointerMove = (ev: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 85) return;
      lastHoverCheck = now;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hits = raycaster.intersectObjects(hitboxes, false);
      renderer.domElement.style.cursor = hits.length > 0 ? 'pointer' : 'grab';

      if (currentTerrainRig) {
        const tHits = raycaster.intersectObject(currentTerrainRig.terrainMesh, false);
        if (tHits.length > 0) {
          const p = tHits[0].point;
          const surf = surfaceRef.current;
          const sample = sampleTerrainAtXZ(surf, p.x, p.z, exagRef.current);
          const { lat, lng } = localXZToLatLng(p.x, p.z, surf);
          setCursorReadout({
            lat,
            lng,
            elevM: sample.elevationM,
            slopeDeg: sample.slopeDeg,
            benchTag: sample.benchTag,
          });
        } else {
          setCursorReadout(null);
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('WebGL context lost — refresh to restore 3D mine terrain.');
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(100, entry.contentRect.width);
        const h = Math.max(100, entry.contentRect.height);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(host);

    let disposed = false;
    let frameId = 0;
    let lastTime = performance.now();
    let lastLabelSync = 0;
    let lastLodCheck = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const current = fleetStateRef.current;
      const surf = surfaceRef.current;
      const exag = exagRef.current;

      // Progressive LOD check based on camera zoom distance (non-compact full mine view)
      if (!compact && now - lastLodCheck > 900) {
        lastLodCheck = now;
        const camDist = camera.position.distanceTo(controls.target);
        if (camDist < 42 && surf.lodLevel < 2) {
          onRequestLodUpgradeRef.current?.(2);
        } else if (camDist < 72 && surf.lodLevel < 1) {
          onRequestLodUpgradeRef.current?.(1);
        }
      }

      routeLinesGroup.visible =
        showRoutesRef.current ||
        viewModeRef.current === 'haul-road' ||
        viewModeRef.current === 'ob-mineral';

      syncDynamicFleetMeshes(current);
      syncZonesAndRoutes(current.loadingZones);

      // Update Crusher station world position to sit flush on active terrain
      const crGroundY = sampleTerrainAtXZ(surf, current.crusher.position.x, current.crusher.position.z, exag).worldY;
      crusherRig.root.position.set(current.crusher.position.x + 2.6, crGroundY, current.crusher.position.z - 2.2);

      // Update bidirectional 2D<->3D selection beacon
      if (currentTerrainRig) {
        const sp = selectedPointRef.current;
        if (sp) {
          const bGround = sampleTerrainAtXZ(surf, sp.x, sp.z, exag);
          currentTerrainRig.selectionBeacon.visible = true;
          currentTerrainRig.selectionBeacon.position.set(sp.x, bGround.worldY, sp.z);
          currentTerrainRig.selectionBeacon.rotation.y += dt * 1.1;
        } else {
          currentTerrainRig.selectionBeacon.visible = false;
        }
      }

      const dampLambda = 11;
      for (const t of current.trucks) {
        const rig = truckRigs.get(t.id);
        if (!rig) continue;
        const targetY = sampleTerrainAtXZ(surf, t.worldPos.x, t.worldPos.z, exag).worldY;
        rig.root.position.x = THREE.MathUtils.damp(rig.root.position.x, t.worldPos.x, dampLambda, dt);
        rig.root.position.y = THREE.MathUtils.damp(rig.root.position.y, targetY, dampLambda, dt);
        rig.root.position.z = THREE.MathUtils.damp(rig.root.position.z, t.worldPos.z, dampLambda, dt);

        let diff = t.headingRad - rig.root.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        rig.root.rotation.y += diff * (1 - Math.exp(-10 * dt));

        // Realistic ramp climb/descent pitch
        const targetPitch = -(t.pitchRad ?? 0) * Math.min(1.5, exag);
        rig.root.rotation.x = THREE.MathUtils.damp(rig.root.rotation.x, targetPitch, 8, dt);

        rig.bedPivot.rotation.x = THREE.MathUtils.damp(rig.bedPivot.rotation.x, -t.bedTiltRad, 9, dt);
        rig.loadMesh.visible = t.payloadTonnes > 4;
        if (rig.loadMesh.visible) {
          const fillScale = THREE.MathUtils.clamp(t.payloadTonnes / t.capacityTonnes, 0.35, 1.05);
          rig.loadMesh.scale.set(1.0, 0.58 * fillScale, 1.22);
          rig.loadMat.color.setHex(t.materialType === 'Mineral' ? 0xcac6b8 : 0x826245);
        }
        if (t.speedKmh > 0 && !current.isPaused) {
          const spin = dt * t.speedKmh * 0.25;
          for (const w of rig.wheels) w.rotation.x += spin;
        }
        const statusHex = STATUS_COLORS[t.status] ?? 0x3b82f6;
        const isSel = selectedRef.current?.type === 'truck' && selectedRef.current.id === t.id;
        rig.statusRingMat.color.setHex(isSel ? 0xffffff : statusHex);
        rig.statusRingMat.emissive.setHex(isSel ? 0xf59e0b : statusHex);
        rig.statusRingMat.emissiveIntensity = isSel ? 1.35 : viewModeRef.current === 'equipment' ? 0.95 : 0.5;
      }

      for (const e of current.excavators) {
        const rig = excavatorRigs.get(e.id);
        if (!rig) continue;
        const wy = sampleTerrainAtXZ(surf, e.worldPos.x, e.worldPos.z, exag).worldY;
        rig.root.position.set(e.worldPos.x, wy, e.worldPos.z);
        rig.turretPivot.rotation.y = THREE.MathUtils.damp(rig.turretPivot.rotation.y, e.swingAngleRad, 8, dt);
        rig.boomPivot.rotation.x = THREE.MathUtils.damp(rig.boomPivot.rotation.x, -e.boomAngleRad, 8, dt);
        rig.stickPivot.rotation.x = THREE.MathUtils.damp(rig.stickPivot.rotation.x, -e.stickAngleRad, 8, dt);
        rig.bucketPivot.rotation.x = THREE.MathUtils.damp(rig.bucketPivot.rotation.x, e.bucketAngleRad, 8, dt);
        const exColor = STATUS_COLORS[e.status] ?? 0x22c55e;
        rig.statusRingMat.color.setHex(exColor);
        rig.statusRingMat.emissive.setHex(exColor);
      }

      for (const l of current.loaders) {
        const rig = loaderRigs.get(l.id);
        if (!rig) continue;
        const wy = sampleTerrainAtXZ(surf, l.worldPos.x, l.worldPos.z, exag).worldY;
        rig.root.position.x = THREE.MathUtils.damp(rig.root.position.x, l.worldPos.x, 8, dt);
        rig.root.position.y = THREE.MathUtils.damp(rig.root.position.y, wy, 8, dt);
        rig.root.position.z = THREE.MathUtils.damp(rig.root.position.z, l.worldPos.z, 8, dt);
        rig.root.rotation.y = l.headingRad;
        rig.armPivot.rotation.x = THREE.MathUtils.damp(rig.armPivot.rotation.x, -l.bucketLift, 7, dt);
        const ldColor = STATUS_COLORS[l.status] ?? 0x22c55e;
        rig.statusRingMat.color.setHex(ldColor);
        rig.statusRingMat.emissive.setHex(ldColor);
      }

      for (const d of current.dozers) {
        const rig = dozerRigs.get(d.id);
        if (!rig) continue;
        const wy = sampleTerrainAtXZ(surf, d.worldPos.x, d.worldPos.z, exag).worldY;
        rig.root.position.x = THREE.MathUtils.damp(rig.root.position.x, d.worldPos.x, 8, dt);
        rig.root.position.y = THREE.MathUtils.damp(rig.root.position.y, wy, 8, dt);
        rig.root.position.z = THREE.MathUtils.damp(rig.root.position.z, d.worldPos.z, 8, dt);
        rig.root.rotation.y = d.headingRad;
        rig.bladePivot.rotation.x = THREE.MathUtils.damp(rig.bladePivot.rotation.x, -d.bladeHeight, 7, dt);
        const dzColor = STATUS_COLORS[d.status] ?? 0x22c55e;
        rig.statusRingMat.color.setHex(dzColor);
        rig.statusRingMat.emissive.setHex(dzColor);
      }

      const fillRatio = THREE.MathUtils.clamp(current.crusher.hopperFillPct / 100, 0.15, 1);
      crusherRig.hopperFillMesh.scale.set(0.7 + fillRatio * 0.35, 0.4 + fillRatio * 0.9, 0.7 + fillRatio * 0.35);
      if (current.crusher.status !== 'Maintenance Hold' && !current.isPaused) {
        crusherRig.conveyorBeltTex.offset.y -= dt * 0.85 * current.speedMultiplier;
      }
      const crusherBeaconColor =
        current.crusher.status === 'Maintenance Hold'
          ? 0xef4444
          : current.crusher.status === 'Reduced Capacity'
            ? 0xf59e0b
            : 0x22c55e;
      crusherRig.beaconMat.color.setHex(crusherBeaconColor);
      crusherRig.beaconMat.emissive.setHex(crusherBeaconColor);

      if (followRef.current && selectedRef.current?.type === 'truck') {
        const followRig = truckRigs.get(selectedRef.current.id);
        if (followRig) {
          controls.target.x = THREE.MathUtils.damp(controls.target.x, followRig.root.position.x, 6, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, followRig.root.position.y + 1.2, 6, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, followRig.root.position.z, 6, dt);
        }
      } else if (cameraGoalRef.current) {
        const g = cameraGoalRef.current;
        _targetPos.set(g.pos[0], g.pos[1], g.pos[2]);
        _targetLook.set(g.target[0], g.target[1], g.target[2]);
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetPos.x, 5.5, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetPos.y, 5.5, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetPos.z, 5.5, dt);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetLook.x, 5.5, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetLook.y, 5.5, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetLook.z, 5.5, dt);
        if (camera.position.distanceTo(_targetPos) < 0.35 && controls.target.distanceTo(_targetLook) < 0.35) {
          cameraGoalRef.current = null;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      // Projected crisp non-overlapping labels (collision-culled for zero clutter)
      if (now - lastLabelSync > 110) {
        lastLabelSync = now;
        const w = renderer.domElement.clientWidth;
        const h = renderer.domElement.clientHeight;
        const nextLabels: ProjectedLabel[] = [];
        const occupied: Array<{ x: number; y: number }> = [];

        const tryPushLabel = (wx: number, wy: number, wz: number, item: Omit<ProjectedLabel, 'x' | 'y'>, force = false) => {
          _projVec.set(wx, wy, wz).project(camera);
          if (_projVec.z > 1) return;
          const sx = ((_projVec.x + 1) / 2) * w;
          const sy = ((-_projVec.y + 1) / 2) * h;
          if (sx < 24 || sx > w - 24 || sy < 44 || sy > h - 62) return;
          if (!force) {
            for (const o of occupied) {
              if (Math.abs(o.x - sx) < 76 && Math.abs(o.y - sy) < 24) return;
            }
          }
          occupied.push({ x: sx, y: sy });
          nextLabels.push({ ...item, x: sx, y: sy });
        };

        if (showLabelsRef.current) {
          tryPushLabel(
            current.crusher.position.x + 2.6,
            crGroundY + 5.8,
            current.crusher.position.z - 2.2,
            {
              id: current.crusher.id,
              text: `${current.crusher.id} Crusher`,
              subtext: `${current.crusher.currentThroughputTph} t/hr`,
              kind: 'crusher',
              accentColor: '#38BDF8',
            },
            true
          );

          if (showBenchLabelsRef.current) {
            for (const b of surf.benches) {
              const by = sampleTerrainAtXZ(surf, b.worldX, b.worldZ, exag).worldY;
              tryPushLabel(b.worldX, by + 2.4, b.worldZ, {
                id: `bench-${b.id}`,
                text: `${b.id} · ${b.elevationM} mRL`,
                kind: 'bench',
                accentColor: '#FBBF24',
              });
            }
          }

          // Always show selected truck label + non-colliding active truck tags
          for (const t of current.trucks) {
            const rig = truckRigs.get(t.id);
            if (!rig) continue;
            const isSel = selectedRef.current?.type === 'truck' && selectedRef.current.id === t.id;
            if (isSel || (!compact && viewModeRef.current === 'equipment') || !compact) {
              tryPushLabel(
                rig.root.position.x,
                rig.root.position.y + 2.6,
                rig.root.position.z,
                {
                  id: t.id,
                  text: t.id,
                  subtext: isSel ? t.status : undefined,
                  kind: 'truck',
                  accentColor: t.materialType === 'Mineral' ? '#38BDF8' : '#F59E0B',
                },
                isSel
              );
            }
          }
        }

        setLabels(nextLabels);
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      rebuildTerrainFnRef.current = null;
      if (isSoftwareGl) clearTimeout(frameId);
      else cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      envTex.dispose();
      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
      });
      renderer.dispose();
    };
  }, [compact]);

  const selectedTruck = useMemo(
    () => (selected?.type === 'truck' ? fleetState.trucks.find((t) => t.id === selected.id) : null),
    [selected, fleetState.trucks]
  );
  const selectedExcavator = useMemo(
    () => (selected?.type === 'excavator' ? fleetState.excavators.find((e) => e.id === selected.id) : null),
    [selected, fleetState.excavators]
  );
  const selectedLoader = useMemo(
    () => (selected?.type === 'loader' ? fleetState.loaders.find((l) => l.id === selected.id) : null),
    [selected, fleetState.loaders]
  );
  const selectedDozer = useMemo(
    () => (selected?.type === 'dozer' ? fleetState.dozers.find((d) => d.id === selected.id) : null),
    [selected, fleetState.dozers]
  );
  const selectedZone = useMemo(
    () => (selected?.type === 'zone' ? fleetState.loadingZones.find((z) => z.id === selected.id) : null),
    [selected, fleetState.loadingZones]
  );

  const cursorProjected = cursorReadout
    ? formatProjectedCoordinates(cursorReadout.lat, cursorReadout.lng, terrainSurface.crsCode)
    : null;

  return (
    <div
      className={`relative w-full overflow-hidden rounded-lg border border-[#263040] bg-[#0A0D12] ${
        compact ? 'h-[360px]' : 'h-[580px] xl:h-[630px]'
      }`}
    >
      {/* WebGL Canvas Host */}
      <div ref={canvasHostRef} className="h-full w-full" />

      {webglError && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#0A0D12] p-6 text-center text-sm text-amber-300">
          {webglError}
        </div>
      )}

      {/* Top-Left Mandatory Provenance & Terrain Status Banner (opaque, zero backdrop-filter) */}
      <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex flex-wrap items-center gap-2 max-w-[78%]">
        <div
          className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] font-mono font-semibold tracking-wide ${
            terrainSurface.isProvisional
              ? 'border-amber-500/70 bg-[#1B160D] text-amber-300'
              : terrainSurface.isInterpolated
                ? 'border-sky-500/70 bg-[#0D1A26] text-sky-300'
                : 'border-emerald-500/70 bg-[#0C1D16] text-emerald-300'
          }`}
        >
          {terrainSurface.isProvisional && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />}
          <span>{terrainSurface.statusLabel}</span>
        </div>
        <div className="rounded border border-[#263040] bg-[#12171F] px-2 py-1 font-mono text-[10px] text-slate-300 tabular-nums">
          LOD{terrainSurface.lodLevel} ({terrainSurface.width}×{terrainSurface.height}) · {Math.round(terrainSurface.minElevationM)}–{Math.round(terrainSurface.maxElevationM)} mRL · {terrainSurface.crsCode}
        </div>
      </div>

      {/* Top-Right Compact Full View Action (in Overview Dashboard preview) */}
      {compact && onOpenFullView && (
        <button
          onClick={onOpenFullView}
          className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1.5 rounded border border-amber-500/60 bg-[#12171F] px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-[#1A2230]"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          Full Mine View
        </button>
      )}

      {/* Projected Non-Overlapping Equipment & Bench Labels */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {labels.map((lbl) => (
          <div
            key={lbl.id}
            style={{
              transform: `translate(${Math.round(lbl.x)}px, ${Math.round(lbl.y)}px) translate(-50%, -100%)`,
            }}
            className="absolute left-0 top-0 whitespace-nowrap rounded border border-[#263040] bg-[#0F141C] px-1.5 py-0.5 text-[10px] font-mono text-slate-100"
          >
            <span
              className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle"
              style={{ backgroundColor: lbl.accentColor }}
            />
            <span className="font-semibold">{lbl.text}</span>
            {lbl.subtext && <span className="ml-1 text-slate-400">{lbl.subtext}</span>}
          </div>
        ))}
      </div>

      {/* Live Cursor Coordinate & Elevation Readout (non-blocking bottom-left above dock) */}
      {!compact && cursorReadout && cursorProjected && (
        <div className="pointer-events-none absolute bottom-14 left-2.5 z-10 rounded border border-[#263040] bg-[#10151D] px-2.5 py-1 font-mono text-[10px] text-slate-300 tabular-nums">
          <span className="text-amber-300 font-semibold">{cursorReadout.elevM.toFixed(1)} mRL</span>
          <span className="mx-1.5 text-slate-600">|</span>
          <span>Slope {cursorReadout.slopeDeg.toFixed(1)}°</span>
          <span className="mx-1.5 text-slate-600">|</span>
          <span>{cursorProjected.eastingLabel}, {cursorProjected.northingLabel}</span>
          <span className="mx-1.5 text-slate-600">|</span>
          <span className="text-slate-400">{cursorReadout.lat.toFixed(5)}, {cursorReadout.lng.toFixed(5)}</span>
        </div>
      )}

      {/* Selected Entity Inline Inspector Strip (compact bottom-right, zero large floating panels) */}
      {selected && (
        <div className="absolute bottom-14 right-2.5 z-20 w-[300px] rounded-md border border-amber-500/50 bg-[#12171F] p-3 text-xs text-slate-200 shadow-xl">
          <div className="flex items-center justify-between border-b border-[#263040] pb-1.5">
            <div className="flex items-center gap-1.5 font-mono font-semibold text-amber-300">
              <Truck className="h-3.5 w-3.5" />
              <span>{selected.id}</span>
            </div>
            <div className="flex items-center gap-1">
              {selected.type === 'truck' && (
                <button
                  onClick={() => setFollowSelected((v) => !v)}
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                    followSelected
                      ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                      : 'border-[#263040] text-slate-400 hover:text-white'
                  }`}
                >
                  <Crosshair className="inline h-3 w-3 mr-0.5" />
                  Follow
                </button>
              )}
              <button
                onClick={() => {
                  setSelected(null);
                  setFollowSelected(false);
                }}
                className="text-slate-400 hover:text-white p-0.5"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {selectedTruck && (
            <div className="mt-2 space-y-1.5 text-[11px]">
              <div className="flex justify-between">
                <span className="text-slate-400">Model</span>
                <span className="font-mono text-white">{selectedTruck.model}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Status / Speed</span>
                <span className="font-mono text-amber-300 tabular-nums">
                  {selectedTruck.status} · {selectedTruck.speedKmh} km/h
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Payload</span>
                <span className="font-mono text-white tabular-nums">
                  {selectedTruck.payloadTonnes.toFixed(1)} / {selectedTruck.capacityTonnes} t ({selectedTruck.materialName})
                </span>
              </div>
              <div className="text-slate-400 truncate">{selectedTruck.currentActivity}</div>
              {onReassignTruck && fleetState.loadingZones.length > 0 && (
                <div className="pt-1.5 border-t border-[#263040]">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    Dispatch to Loading Face
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {fleetState.loadingZones.map((z) => (
                      <button
                        key={z.id}
                        onClick={() => onReassignTruck(selectedTruck.id, z.id)}
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                          selectedTruck.assignedLoadingPointId === z.id
                            ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                            : 'border-[#263040] bg-[#0A0D12] text-slate-300 hover:border-amber-400'
                        }`}
                      >
                        {z.id}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {selectedExcavator && (
            <div className="mt-2 space-y-1 text-[11px]">
              <div className="flex justify-between"><span className="text-slate-400">Model</span><span className="font-mono">{selectedExcavator.model}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Assigned Zone</span><span className="font-mono text-amber-300">{selectedExcavator.assignedLoadingPointId}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Status</span><span className="font-mono">{selectedExcavator.status}</span></div>
              <div className="text-slate-400 truncate">{selectedExcavator.currentActivity}</div>
            </div>
          )}

          {selectedLoader && (
            <div className="mt-2 space-y-1 text-[11px]">
              <div className="flex justify-between"><span className="text-slate-400">Model</span><span className="font-mono">{selectedLoader.model}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Zone</span><span className="font-mono text-amber-300">{selectedLoader.assignedZoneId}</span></div>
              <div className="text-slate-400 truncate">{selectedLoader.currentActivity}</div>
            </div>
          )}

          {selectedDozer && (
            <div className="mt-2 space-y-1 text-[11px]">
              <div className="flex justify-between"><span className="text-slate-400">Model</span><span className="font-mono">{selectedDozer.model}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Zone</span><span className="font-mono text-amber-300">{selectedDozer.assignedZoneId}</span></div>
              <div className="text-slate-400 truncate">{selectedDozer.currentActivity}</div>
            </div>
          )}

          {selectedZone && (
            <div className="mt-2 space-y-1 text-[11px]">
              <div className="font-medium text-white">{selectedZone.name}</div>
              <div className="flex justify-between"><span className="text-slate-400">Bench</span><span className="font-mono text-amber-300">{selectedZone.benchLevel}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Material</span><span className="font-mono">{selectedZone.materialName}</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Shift Loaded</span><span className="font-mono tabular-nums">{selectedZone.totalLoadedTonnes.toLocaleString()} t</span></div>
            </div>
          )}

          {selected.type === 'crusher' && (
            <div className="mt-2 space-y-1 text-[11px]">
              <div className="font-medium text-white">{fleetState.crusher.name}</div>
              <div className="flex justify-between"><span className="text-slate-400">Throughput</span><span className="font-mono text-sky-400 tabular-nums">{fleetState.crusher.currentThroughputTph} / {fleetState.crusher.ratedCapacityTph} t/hr</span></div>
              <div className="flex justify-between"><span className="text-slate-400">Hopper Fill</span><span className="font-mono tabular-nums">{Math.round(fleetState.crusher.hopperFillPct)}%</span></div>
            </div>
          )}
        </div>
      )}

      {/* Unified Collapsible Bottom Control Dock (single clean bar, opaque dark graphite) */}
      <div className="absolute bottom-2.5 left-2.5 right-2.5 z-10 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-2 py-1">
          <button
            onClick={() => setDockCollapsed((c) => !c)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
            title="Toggle 3D Camera & Playback Controls"
          >
            {dockCollapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>Controls</span>
          </button>

          {!dockCollapsed && (
            <>
              <span className="h-3.5 w-px bg-[#263040] mx-1" />
              {CAMERA_PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => triggerPreset(p.id)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    activePreset === p.id
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                      : 'text-slate-300 hover:bg-[#1C2430] hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}

              <span className="h-3.5 w-px bg-[#263040] mx-1" />
              <button
                onClick={() => setShowRoutes((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] whitespace-nowrap ${
                  showRoutes ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Layers className="h-3 w-3" />
                Haul Routes
              </button>
              <button
                onClick={() => setShowLabels((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] whitespace-nowrap ${
                  showLabels ? 'bg-amber-500/15 text-amber-300' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Eye className="h-3 w-3" />
                Labels
              </button>
              <button
                onClick={() => {
                  triggerPreset('isometric');
                  onSelectPoint?.(null);
                }}
                className="rounded p-1 text-slate-400 hover:text-white"
                title="Reset Camera"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        {/* Simulation Playback Controls */}
        {onTogglePause && onChangeSpeed && (
          <div className="flex items-center gap-1 rounded-md border border-[#263040] bg-[#12171F] px-2 py-1 text-[11px]">
            <button
              onClick={onTogglePause}
              className="inline-flex items-center gap-1 rounded bg-[#1A2230] px-2 py-0.5 font-medium text-white hover:bg-[#232D3F]"
            >
              {fleetState.isPaused ? <Play className="h-3 w-3 text-emerald-400" /> : <Pause className="h-3 w-3 text-amber-400" />}
              <span>{fleetState.isPaused ? 'Resume' : 'Pause'}</span>
            </button>
            {[1, 2, 4].map((spd) => (
              <button
                key={spd}
                onClick={() => onChangeSpeed(spd)}
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  fleetState.speedMultiplier === spd
                    ? 'bg-amber-500 text-black font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
