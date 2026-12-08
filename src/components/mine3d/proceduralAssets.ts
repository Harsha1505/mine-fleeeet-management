import * as THREE from 'three';
import {
  CRUSHER_POS,
} from '../../engine/mineTopology';
import {
  extractContourSegments,
  getElevationColorRgb,
  sampleTerrainAtXZ,
  type TerrainSurface,
} from '../../engine/terrainEngine';
import type { EquipmentStatus, MaterialType } from '../../engine/types';

export const STATUS_COLORS: Record<EquipmentStatus, number> = {
  Active: 0x22c55e,
  Loading: 0xf59e0b,
  Travelling: 0x3b82f6,
  Waiting: 0xeab308,
  Unloading: 0x06b6d4,
  Idle: 0x94a3b8,
  Offline: 0xef4444,
};

export interface TruckMeshRig {
  root: THREE.Group;
  bedPivot: THREE.Group;
  loadMesh: THREE.Mesh;
  loadMat: THREE.MeshStandardMaterial;
  statusRingMat: THREE.MeshStandardMaterial;
  wheels: THREE.Mesh[];
  hitbox: THREE.Mesh;
}

export interface ExcavatorMeshRig {
  root: THREE.Group;
  turretPivot: THREE.Group;
  boomPivot: THREE.Group;
  stickPivot: THREE.Group;
  bucketPivot: THREE.Group;
  statusRingMat: THREE.MeshStandardMaterial;
  hitbox: THREE.Mesh;
}

export interface CrusherMeshRig {
  root: THREE.Group;
  hopperFillMesh: THREE.Mesh;
  conveyorBeltTex: THREE.CanvasTexture;
  beaconMat: THREE.MeshStandardMaterial;
  hitbox: THREE.Mesh;
}

/**
 * Procedural striated limestone rock face texture
 */
export function createLimestoneTexture(maxAnisotropy: number, baseHex: string, streakHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 512, 512);

  // Horizontal sedimentary limestone strata bands
  for (let y = 0; y < 512; y += 8) {
    const alpha = 0.06 + (Math.sin(y * 0.14) * 0.5 + 0.5) * 0.14;
    ctx.fillStyle = y % 16 === 0 ? streakHex : '#2a2e33';
    ctx.globalAlpha = alpha;
    ctx.fillRect(0, y, 512, 3 + (y % 5));
  }

  // Fine mineral grain speckles
  ctx.globalAlpha = 0.14;
  for (let i = 0; i < 2400; i++) {
    const x = (i * 197) % 512;
    const y = (i * 311) % 512;
    ctx.fillStyle = i % 3 === 0 ? '#d6d3c8' : '#3a3f46';
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Procedural conveyor belt chevron texture
 */
export function createConveyorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1c222b';
  ctx.fillRect(0, 0, 128, 256);

  ctx.strokeStyle = '#3b4758';
  ctx.lineWidth = 6;
  for (let y = -32; y < 288; y += 32) {
    ctx.beginPath();
    ctx.moveTo(10, y + 18);
    ctx.lineTo(64, y);
    ctx.lineTo(118, y + 18);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 5);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export interface DemTerrainRig {
  root: THREE.Group;
  terrainMesh: THREE.Mesh;
  terrainMat: THREE.MeshStandardMaterial;
  contourMinorLines: THREE.LineSegments;
  contourMajorLines: THREE.LineSegments;
  selectionBeacon: THREE.Group;
}

/**
 * Builds a high-fidelity 3D open-cast mine terrain block model directly from a TerrainSurface
 * (either streamed multi-LOD GeoTIFF DEM, contour-interpolated derived surface, or irregular
 * multi-bench provisional limestone quarry — NEVER a generic circular bowl).
 */
export function buildDemTerrainMeshGroup(
  surface: TerrainSurface,
  options: {
    maxAnisotropy: number;
    verticalExaggeration: number;
    opacity: number;
    colorMode: 'natural' | 'topographic' | 'bench' | 'geological';
    contourIntervalM: number;
    showContours: boolean;
  }
): DemTerrainRig {
  const root = new THREE.Group();
  root.name = `DemTerrain_${surface.mineId}_LOD${surface.lodLevel}`;

  const { width, height, worldWidth, worldDepth, worldYGrid, elevationsM, minElevationM, maxElevationM } = surface;
  const exag = options.verticalExaggeration;

  // 1. Heightfield BufferGeometry with per-vertex hypsometric / bench / geological colors
  const vertexCount = width * height;
  const positions = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  const cellW = worldWidth / (width - 1);
  const cellH = worldDepth / (height - 1);
  let minWorldY = Infinity;

  for (let r = 0; r < height; r++) {
    const v = r / (height - 1);
    const z = (v - 0.5) * worldDepth;
    for (let c = 0; c < width; c++) {
      const u = c / (width - 1);
      const x = (u - 0.5) * worldWidth;
      const idx = r * width + c;
      const wy = worldYGrid[idx] * exag;
      if (wy < minWorldY) minWorldY = wy;

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = wy;
      positions[idx * 3 + 2] = z;

      uvs[idx * 2] = u * 6;
      uvs[idx * 2 + 1] = v * 6;

      const cPrev = Math.max(0, c - 1);
      const cNext = Math.min(width - 1, c + 1);
      const rPrev = Math.max(0, r - 1);
      const rNext = Math.min(height - 1, r + 1);
      const dydx = ((worldYGrid[r * width + cNext] - worldYGrid[r * width + cPrev]) * exag) / ((cNext - cPrev) * cellW || 1);
      const dydz = ((worldYGrid[rNext * width + c] - worldYGrid[rPrev * width + c]) * exag) / ((rNext - rPrev) * cellH || 1);
      const slopeDeg = (Math.atan(Math.hypot(dydx, dydz)) * 180) / Math.PI;

      const [cr, cg, cb] = getElevationColorRgb(
        elevationsM[idx],
        minElevationM,
        maxElevationM,
        slopeDeg,
        options.colorMode
      );
      colors[idx * 3] = cr / 255;
      colors[idx * 3 + 1] = cg / 255;
      colors[idx * 3 + 2] = cb / 255;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < height - 1; r++) {
    for (let c = 0; c < width - 1; c++) {
      const a = r * width + c;
      const b = r * width + (c + 1);
      const d = (r + 1) * width + c;
      const e = (r + 1) * width + (c + 1);
      indices.push(a, d, b);
      indices.push(b, d, e);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const grainTex = createLimestoneTexture(options.maxAnisotropy, '#e8e7e2', '#d2cfc5');
  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: grainTex,
    roughness: 0.9,
    metalness: 0.04,
    transparent: options.opacity < 0.99,
    opacity: options.opacity,
    side: THREE.FrontSide,
  });

  const terrainMesh = new THREE.Mesh(geo, terrainMat);
  terrainMesh.name = 'DemHeightfieldSurface';
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = false;
  root.add(terrainMesh);

  // 2. Geological Cross-Section Bedrock Cut-Away Skirt
  const skirtBottomY = minWorldY - 4.2;
  const skirtPos: number[] = [];
  const pushEdgeQuad = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    skirtPos.push(
      x0, y0, z0,
      x0, skirtBottomY, z0,
      x1, y1, z1,
      x1, y1, z1,
      x0, skirtBottomY, z0,
      x1, skirtBottomY, z1
    );
  };
  for (let c = 0; c < width - 1; c++) {
    const i0 = c;
    const i1 = c + 1;
    pushEdgeQuad(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2], positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
  }
  for (let c = width - 1; c > 0; c--) {
    const i0 = (height - 1) * width + c;
    const i1 = (height - 1) * width + (c - 1);
    pushEdgeQuad(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2], positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
  }
  for (let r = height - 1; r > 0; r--) {
    const i0 = r * width;
    const i1 = (r - 1) * width;
    pushEdgeQuad(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2], positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
  }
  for (let r = 0; r < height - 1; r++) {
    const i0 = r * width + (width - 1);
    const i1 = (r + 1) * width + (width - 1);
    pushEdgeQuad(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2], positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
  }

  const skirtGeo = new THREE.BufferGeometry();
  skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(skirtPos, 3));
  skirtGeo.computeVertexNormals();
  const skirtMat = new THREE.MeshStandardMaterial({
    color: 0x191f28,
    roughness: 0.94,
    metalness: 0.06,
    side: THREE.DoubleSide,
  });
  root.add(new THREE.Mesh(skirtGeo, skirtMat));

  const basePlate = new THREE.Mesh(
    new THREE.PlaneGeometry(worldWidth, worldDepth),
    new THREE.MeshBasicMaterial({ color: 0x11151c, side: THREE.DoubleSide })
  );
  basePlate.rotation.x = -Math.PI / 2;
  basePlate.position.y = skirtBottomY;
  root.add(basePlate);

  // 3. 3D Marching-Squares Topographic Contour Lines draped cleanly (+0.08..+0.12 above mesh)
  const stride = width >= 180 ? 2 : 1;
  const segments = extractContourSegments(surface, options.contourIntervalM, exag, stride);
  const minorPts: number[] = [];
  const majorPts: number[] = [];
  for (const s of segments) {
    const arr = s.isIndex ? majorPts : minorPts;
    const lift = s.isIndex ? 0.12 : 0.08;
    arr.push(s.x1, s.y1 + lift, s.z1, s.x2, s.y2 + lift, s.z2);
  }

  const minorGeo = new THREE.BufferGeometry();
  minorGeo.setAttribute('position', new THREE.Float32BufferAttribute(minorPts, 3));
  const contourMinorLines = new THREE.LineSegments(
    minorGeo,
    new THREE.LineBasicMaterial({
      color: options.colorMode === 'topographic' ? 0x0f172a : 0xdbe4ee,
      transparent: true,
      opacity: options.colorMode === 'topographic' ? 0.42 : 0.24,
    })
  );
  contourMinorLines.visible = options.showContours;
  root.add(contourMinorLines);

  const majorGeo = new THREE.BufferGeometry();
  majorGeo.setAttribute('position', new THREE.Float32BufferAttribute(majorPts, 3));
  const contourMajorLines = new THREE.LineSegments(
    majorGeo,
    new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.75,
    })
  );
  contourMajorLines.visible = options.showContours;
  root.add(contourMajorLines);

  // 4. Bidirectional 2D<->3D Location Highlight Beacon
  const selectionBeacon = new THREE.Group();
  selectionBeacon.visible = false;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(1.1, 1.6, 32),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.22;
  selectionBeacon.add(ring);

  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.08, 5.2, 8),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
  );
  mast.position.y = 2.75;
  selectionBeacon.add(mast);

  const crown = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.55, 0),
    new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.9,
      roughness: 0.25,
    })
  );
  crown.position.y = 5.45;
  selectionBeacon.add(crown);
  root.add(selectionBeacon);

  // 5. Instanced quarry rock fragments grounded along irregular working benches (provisional mode only)
  if (surface.isProvisional && surface.benches.length > 0) {
    const rockGeo = new THREE.DodecahedronGeometry(0.52, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x949186,
      roughness: 0.92,
      metalness: 0.04,
    });
    const rockCount = 54;
    const rockInstanced = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < rockCount; i++) {
      const bench = surface.benches[i % Math.min(3, surface.benches.length)];
      const angle = (i * 2.39996) % (Math.PI * 2);
      const rad = 3.5 + ((i * 19) % 10) * 1.1;
      const rx = Math.max(-worldWidth * 0.44, Math.min(worldWidth * 0.44, bench.worldX + Math.cos(angle) * rad));
      const rz = Math.max(-worldDepth * 0.44, Math.min(worldDepth * 0.44, bench.worldZ + Math.sin(angle) * rad));
      const ground = sampleTerrainAtXZ(surface, rx, rz, exag);
      dummy.position.set(rx, ground.worldY + 0.14, rz);
      const sc = 0.5 + ((i * 13) % 8) * 0.09;
      dummy.scale.set(sc * 1.3, sc * 0.65, sc);
      dummy.rotation.set(i * 0.4, i * 0.9, i * 0.2);
      dummy.updateMatrix();
      rockInstanced.setMatrixAt(i, dummy.matrix);
    }
    rockInstanced.instanceMatrix.needsUpdate = true;
    rockInstanced.computeBoundingSphere();
    root.add(rockInstanced);
  }

  return {
    root,
    terrainMesh,
    terrainMat,
    contourMinorLines,
    contourMajorLines,
    selectionBeacon,
  };
}

export function buildMineTerrain(maxAnisotropy: number): THREE.Group {
  void maxAnisotropy;
  return new THREE.Group();
}

/**
 * Builds a composite 9-part industrial Haul Dump Truck (bottom-center pivot at y=0).
 */
export function buildDumpTruckMesh(truckId: string, materialType: MaterialType): TruckMeshRig {
  const root = new THREE.Group();
  root.name = `Truck_${truckId}`;

  const bodyPaintColor = materialType === 'Mineral' ? 0xd99b1e : 0xc97b36;
  const bodyPaintMat = new THREE.MeshStandardMaterial({
    color: bodyPaintColor,
    roughness: 0.42,
    metalness: 0.38,
  });
  const chassisMat = new THREE.MeshStandardMaterial({
    color: 0x202731,
    roughness: 0.65,
    metalness: 0.55,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x15181d,
    roughness: 0.92,
    metalness: 0.05,
  });
  const hubMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.35,
    metalness: 0.78,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x1b3347,
    roughness: 0.12,
    metalness: 0.7,
  });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfef3c7,
    emissive: 0xfde68a,
    emissiveIntensity: 0.7,
    roughness: 0.2,
  });

  // 1. Heavy steel chassis frame
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.42, 3.15), chassisMat);
  chassis.position.set(0, 0.62, 0);
  chassis.castShadow = true;
  root.add(chassis);

  // 2. Front engine hood & radiator block (+Z is forward)
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.76, 1.05), bodyPaintMat);
  hood.position.set(0, 1.12, 1.15);
  hood.castShadow = true;
  root.add(hood);

  // Radiator grille accent
  const grille = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.52, 0.08), chassisMat);
  grille.position.set(0, 1.06, 1.69);
  root.add(grille);

  // 3. Offset ROPS operator cab
  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.74, 0.88), bodyPaintMat);
  cab.position.set(-0.24, 1.72, 0.98);
  cab.castShadow = true;
  root.add(cab);

  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.44, 0.06), glassMat);
  windshield.position.set(-0.24, 1.76, 1.43);
  root.add(windshield);

  // Headlights
  const leftLight = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.06), headlightMat);
  leftLight.position.set(-0.56, 0.92, 1.69);
  root.add(leftLight);
  const rightLight = leftLight.clone();
  rightLight.position.x = 0.56;
  root.add(rightLight);

  // 4. Articulated Rear Dump Bed (hinged at rear axle so it tilts upward when unloading)
  const bedPivot = new THREE.Group();
  bedPivot.position.set(0, 0.92, -1.25);

  const bedFloor = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.22, 2.35), bodyPaintMat);
  bedFloor.position.set(0, 0.14, 1.05);
  bedFloor.castShadow = true;
  bedPivot.add(bedFloor);

  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.86, 2.38), bodyPaintMat);
  leftWall.position.set(-0.88, 0.62, 1.05);
  leftWall.castShadow = true;
  bedPivot.add(leftWall);

  const rightWall = leftWall.clone();
  rightWall.position.x = 0.88;
  bedPivot.add(rightWall);

  const frontCanopyWall = new THREE.Mesh(new THREE.BoxGeometry(1.88, 1.02, 0.16), bodyPaintMat);
  frontCanopyWall.position.set(0, 0.74, 2.18);
  bedPivot.add(frontCanopyWall);

  // Canopy visor over cab
  const canopyVisor = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.1, 0.72), bodyPaintMat);
  canopyVisor.position.set(0, 1.24, 2.48);
  bedPivot.add(canopyVisor);

  // 5. Dynamic Cargo Heap Mesh (Limestone vs Overburden colored)
  const loadMat = new THREE.MeshStandardMaterial({
    color: materialType === 'Mineral' ? 0xcac6b8 : 0x826245,
    roughness: 0.94,
    metalness: 0.04,
  });
  const loadGeo = new THREE.DodecahedronGeometry(0.84, 1);
  const loadMesh = new THREE.Mesh(loadGeo, loadMat);
  loadMesh.scale.set(1.0, 0.62, 1.25);
  loadMesh.position.set(0, 0.78, 1.02);
  loadMesh.visible = false;
  bedPivot.add(loadMesh);

  root.add(bedPivot);

  // 6. Six Heavy Ribbed Mining Tires
  const tireGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.36, 16);
  tireGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.39, 12);
  hubGeo.rotateZ(Math.PI / 2);

  const wheelPositions: Array<[number, number, number]> = [
    [-0.86, 0.46, 1.08],
    [0.86, 0.46, 1.08],
    [-0.92, 0.46, -0.82],
    [0.92, 0.46, -0.82],
    [-0.92, 0.46, -1.35],
    [0.92, 0.46, -1.35],
  ];
  const wheels: THREE.Mesh[] = [];
  wheelPositions.forEach(([wx, wy, wz]) => {
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.position.set(wx, wy, wz);
    tire.castShadow = true;
    const hub = new THREE.Mesh(hubGeo, hubMat);
    tire.add(hub);
    root.add(tire);
    wheels.push(tire);
  });

  // 7. Ground Status Ring Indicator (clean geometric ring under truck)
  const statusRingMat = new THREE.MeshStandardMaterial({
    color: STATUS_COLORS.Travelling,
    emissive: STATUS_COLORS.Travelling,
    emissiveIntensity: 0.55,
    roughness: 0.35,
  });
  const statusRing = new THREE.Mesh(
    new THREE.RingGeometry(1.55, 1.82, 24),
    statusRingMat
  );
  statusRing.rotation.x = -Math.PI / 2;
  statusRing.position.y = 0.06;
  root.add(statusRing);

  // 8. Invisible Hitbox for crisp Raycasting
  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, 2.8, 4.2),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.set(0, 1.3, 0);
  hitbox.userData = { entityType: 'truck', entityId: truckId };
  root.add(hitbox);

  return { root, bedPivot, loadMesh, loadMat, statusRingMat, wheels, hitbox };
}

/**
 * Builds a composite 8-part Hydraulic Mining Excavator with articulated turret, boom, stick & bucket.
 */
export function buildExcavatorMesh(excavatorId: string): ExcavatorMeshRig {
  const root = new THREE.Group();
  root.name = `Excavator_${excavatorId}`;

  const yellowMat = new THREE.MeshStandardMaterial({
    color: 0xe3a018,
    roughness: 0.4,
    metalness: 0.35,
  });
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: 0x222933,
    roughness: 0.58,
    metalness: 0.65,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.2,
    metalness: 0.9,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x163144,
    roughness: 0.14,
    metalness: 0.72,
  });

  // 1. Twin Crawler Undercarriage Tracks
  const trackGeo = new THREE.BoxGeometry(0.65, 0.56, 3.15);
  const leftTrack = new THREE.Mesh(trackGeo, darkSteelMat);
  leftTrack.position.set(-1.02, 0.28, 0);
  leftTrack.castShadow = true;
  root.add(leftTrack);

  const rightTrack = leftTrack.clone();
  rightTrack.position.x = 1.02;
  root.add(rightTrack);

  const undercarriage = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.36, 1.9), darkSteelMat);
  undercarriage.position.set(0, 0.48, 0);
  root.add(undercarriage);

  // 2. Rotating Turret House
  const turretPivot = new THREE.Group();
  turretPivot.position.set(0, 0.75, 0);

  const mainHouse = new THREE.Mesh(new THREE.BoxGeometry(2.05, 1.08, 2.55), yellowMat);
  mainHouse.position.set(0, 0.58, -0.25);
  mainHouse.castShadow = true;
  turretPivot.add(mainHouse);

  const counterweight = new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.96, 0.68), darkSteelMat);
  counterweight.position.set(0, 0.56, -1.68);
  turretPivot.add(counterweight);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.12, 1.18), yellowMat);
  cab.position.set(-0.66, 0.92, 0.65);
  cab.castShadow = true;
  turretPivot.add(cab);

  const cabGlass = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.72, 0.06), glassMat);
  cabGlass.position.set(-0.66, 1.0, 1.25);
  turretPivot.add(cabGlass);

  // 3. Articulated Boom
  const boomPivot = new THREE.Group();
  boomPivot.position.set(0.32, 0.82, 0.78);

  const boomBeam = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 3.35), yellowMat);
  boomBeam.position.set(0, 0.45, 1.55);
  boomBeam.rotation.x = -0.32;
  boomBeam.castShadow = true;
  boomPivot.add(boomBeam);

  const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.8, 10), chromeMat);
  piston.position.set(0, 0.15, 0.95);
  piston.rotation.x = Math.PI / 2 - 0.55;
  boomPivot.add(piston);

  // 4. Articulated Dipper Stick
  const stickPivot = new THREE.Group();
  stickPivot.position.set(0, 0.98, 3.05);

  const stickBeam = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 2.3), yellowMat);
  stickBeam.position.set(0, -0.78, 0.58);
  stickBeam.rotation.x = 0.88;
  stickBeam.castShadow = true;
  stickPivot.add(stickBeam);

  // 5. Toothed Mining Bucket
  const bucketPivot = new THREE.Group();
  bucketPivot.position.set(0, -1.55, 1.15);

  const bucketBody = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.68, 0.82), darkSteelMat);
  bucketBody.position.set(0, -0.22, 0.2);
  bucketBody.castShadow = true;
  bucketPivot.add(bucketBody);

  stickPivot.add(bucketPivot);
  boomPivot.add(stickPivot);
  turretPivot.add(boomPivot);
  root.add(turretPivot);

  // Ground Status Ring
  const statusRingMat = new THREE.MeshStandardMaterial({
    color: STATUS_COLORS.Loading,
    emissive: STATUS_COLORS.Loading,
    emissiveIntensity: 0.45,
    roughness: 0.35,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(2.05, 2.32, 28), statusRingMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  root.add(ring);

  // Hitbox
  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(3.4, 3.6, 4.6),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.set(0, 1.6, 0.4);
  hitbox.userData = { entityType: 'excavator', entityId: excavatorId };
  root.add(hitbox);

  return { root, turretPivot, boomPivot, stickPivot, bucketPivot, statusRingMat, hitbox };
}

/**
 * Builds the Primary Jaw Crusher Station (CR-01) with steel gantry, feed hopper,
 * dynamic limestone fill, inclined conveyor, and surge stockpile.
 */
export function buildCrusherStationMesh(maxAnisotropy: number): CrusherMeshRig {
  const root = new THREE.Group();
  root.name = 'CrusherStation_CR01';
  root.position.set(CRUSHER_POS.x + 2.8, CRUSHER_POS.y, CRUSHER_POS.z - 2.6);

  const steelBlueMat = new THREE.MeshStandardMaterial({
    color: 0x33475b,
    roughness: 0.45,
    metalness: 0.65,
  });
  const darkIronMat = new THREE.MeshStandardMaterial({
    color: 0x1d242e,
    roughness: 0.55,
    metalness: 0.72,
  });
  const safetyAmberMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.45,
    metalness: 0.3,
  });

  // 1. Structural Steel Portal Legs
  const legGeo = new THREE.BoxGeometry(0.45, 4.2, 0.45);
  const legCoords: Array<[number, number]> = [
    [-2.4, -2.2],
    [2.4, -2.2],
    [-2.4, 2.2],
    [2.4, 2.2],
  ];
  legCoords.forEach(([lx, lz]) => {
    const leg = new THREE.Mesh(legGeo, darkIronMat);
    leg.position.set(lx, 2.1, lz);
    leg.castShadow = true;
    root.add(leg);
  });

  // 2. Main Jaw Crusher Housing
  const housing = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.2, 3.8), steelBlueMat);
  housing.position.set(0, 1.5, 0);
  housing.castShadow = true;
  root.add(housing);

  // 3. Tapered Feed Hopper (inverted frustum)
  const hopper = new THREE.Mesh(
    new THREE.CylinderGeometry(2.75, 1.75, 1.9, 4),
    safetyAmberMat
  );
  hopper.rotation.y = Math.PI / 4;
  hopper.position.set(0, 3.55, 0);
  hopper.castShadow = true;
  root.add(hopper);

  // 4. Dynamic Crushed Limestone Fill inside Hopper
  const hopperFillMesh = new THREE.Mesh(
    new THREE.ConeGeometry(1.75, 1.0, 7),
    new THREE.MeshStandardMaterial({ color: 0xc9c5b8, roughness: 0.94 })
  );
  hopperFillMesh.position.set(0, 3.7, 0);
  root.add(hopperFillMesh);

  // 5. Inclined Discharge Conveyor Truss & Animated Belt
  const conveyorBeltTex = createConveyorTexture(maxAnisotropy);
  const conveyorGroup = new THREE.Group();
  conveyorGroup.position.set(4.8, 2.8, -1.6);
  conveyorGroup.rotation.y = -0.35;
  conveyorGroup.rotation.z = 0.28;

  const truss = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.55, 1.2), darkIronMat);
  truss.castShadow = true;
  conveyorGroup.add(truss);

  const belt = new THREE.Mesh(
    new THREE.BoxGeometry(9.0, 0.14, 0.96),
    new THREE.MeshStandardMaterial({ map: conveyorBeltTex, roughness: 0.8 })
  );
  belt.position.y = 0.34;
  conveyorGroup.add(belt);
  root.add(conveyorGroup);

  // 6. Crushed Limestone Product Surge Stockpile at end of conveyor
  const stockpile = new THREE.Mesh(
    new THREE.ConeGeometry(4.6, 3.4, 14),
    new THREE.MeshStandardMaterial({ color: 0xbcb7a8, roughness: 0.95 })
  );
  stockpile.position.set(9.4, 1.7, -3.4);
  stockpile.castShadow = true;
  stockpile.receiveShadow = true;
  root.add(stockpile);

  // 7. Control Booth + Operational Status Beacon
  const controlRoom = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.8, 2.0), steelBlueMat);
  controlRoom.position.set(-3.8, 3.6, -1.8);
  controlRoom.castShadow = true;
  root.add(controlRoom);

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x22c55e,
    emissiveIntensity: 0.85,
    roughness: 0.2,
  });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.45, 16), beaconMat);
  beacon.position.set(-3.8, 4.75, -1.8);
  root.add(beacon);

  // Hitbox for clicking CR-01
  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(9.5, 6.2, 8.2),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.set(0.5, 2.8, -0.5);
  hitbox.userData = { entityType: 'crusher', entityId: 'CR-01' };
  root.add(hitbox);

  return { root, hopperFillMesh, conveyorBeltTex, beaconMat, hitbox };
}

/**
 * Builds a software-defined loading zone visual frame on the pit bench.
 */
export function buildLoadingZoneMarker(
  zoneId: string,
  materialType: MaterialType,
  active: boolean
): THREE.Group {
  const group = new THREE.Group();
  group.name = `ZoneMarker_${zoneId}`;

  const accentHex = !active ? 0xef4444 : materialType === 'Mineral' ? 0x3b82f6 : 0xd97706;
  const mat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: active ? 0.35 : 0.5,
    roughness: 0.4,
  });

  // Perimeter bars forming a clean loading bay rectangle
  const barLong = new THREE.BoxGeometry(5.6, 0.1, 0.16);
  const barShort = new THREE.BoxGeometry(0.16, 0.1, 4.4);

  const north = new THREE.Mesh(barLong, mat);
  north.position.set(0, 0.08, -2.2);
  const south = north.clone();
  south.position.z = 2.2;
  const east = new THREE.Mesh(barShort, mat);
  east.position.set(2.8, 0.08, 0);
  const west = east.clone();
  west.position.x = -2.8;

  group.add(north, south, east, west);

  // Corner beacons/bollards
  const bollardGeo = new THREE.CylinderGeometry(0.12, 0.15, 0.9, 8);
  [
    [-2.8, -2.2],
    [2.8, -2.2],
    [-2.8, 2.2],
    [2.8, 2.2],
  ].forEach(([bx, bz]) => {
    const b = new THREE.Mesh(bollardGeo, mat);
    b.position.set(bx, 0.45, bz);
    group.add(b);
  });

  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(5.8, 1.2, 4.6),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.set(0, 0.5, 0);
  hitbox.userData = { entityType: 'zone', entityId: zoneId };
  group.add(hitbox);

  return group;
}

export interface LoaderMeshRig {
  root: THREE.Group;
  armPivot: THREE.Group;
  statusRingMat: THREE.MeshStandardMaterial;
  hitbox: THREE.Mesh;
}

export interface DozerMeshRig {
  root: THREE.Group;
  bladePivot: THREE.Group;
  statusRingMat: THREE.MeshStandardMaterial;
  hitbox: THREE.Mesh;
}

/**
 * Builds a composite Wheel Loader (CAT 988K style) with articulated front bucket arm.
 */
export function buildWheelLoaderMesh(loaderId: string): LoaderMeshRig {
  const root = new THREE.Group();
  root.name = `Loader_${loaderId}`;

  const amberMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.42, metalness: 0.35 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.65, metalness: 0.55 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x13161b, roughness: 0.92 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x162d3d, roughness: 0.14, metalness: 0.7 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.95, 2.75), amberMat);
  body.position.set(0, 1.0, -0.2);
  body.castShadow = true;
  root.add(body);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.9, 1.15), darkMat);
  cab.position.set(0, 1.85, 0.15);
  cab.castShadow = true;
  root.add(cab);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.55, 0.06), glassMat);
  glass.position.set(0, 1.9, 0.74);
  root.add(glass);

  const tireGeo = new THREE.CylinderGeometry(0.54, 0.54, 0.42, 16);
  tireGeo.rotateZ(Math.PI / 2);
  [
    [-0.9, 0.54, 0.85],
    [0.9, 0.54, 0.85],
    [-0.9, 0.54, -0.95],
    [0.9, 0.54, -0.95],
  ].forEach(([wx, wy, wz]) => {
    const t = new THREE.Mesh(tireGeo, tireMat);
    t.position.set(wx, wy, wz);
    t.castShadow = true;
    root.add(t);
  });

  // Articulated lift arms & wide loader bucket (+Z forward)
  const armPivot = new THREE.Group();
  armPivot.position.set(0, 1.15, 0.95);

  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.24, 1.65), amberMat);
  armL.position.set(-0.55, -0.1, 0.75);
  const armR = armL.clone();
  armR.position.x = 0.55;
  const bucket = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.78, 0.85), darkMat);
  bucket.position.set(0, -0.28, 1.65);
  bucket.castShadow = true;
  armPivot.add(armL, armR, bucket);
  root.add(armPivot);

  const statusRingMat = new THREE.MeshStandardMaterial({
    color: STATUS_COLORS.Active,
    emissive: STATUS_COLORS.Active,
    emissiveIntensity: 0.45,
    roughness: 0.35,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.85, 24), statusRingMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  root.add(ring);

  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, 2.8, 4.2),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.set(0, 1.3, 0.3);
  hitbox.userData = { entityType: 'loader', entityId: loaderId };
  root.add(hitbox);

  return { root, armPivot, statusRingMat, hitbox };
}

/**
 * Builds a composite Track Dozer (CAT D9T style) with heavy crawler tracks, front grading blade, and rear ripper.
 */
export function buildDozerMesh(dozerId: string): DozerMeshRig {
  const root = new THREE.Group();
  root.name = `Dozer_${dozerId}`;

  const amberMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.32 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x202731, roughness: 0.62, metalness: 0.6 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x162d3d, roughness: 0.14, metalness: 0.7 });

  // Heavy crawler tracks
  const trackGeo = new THREE.BoxGeometry(0.58, 0.62, 2.85);
  const leftTrack = new THREE.Mesh(trackGeo, steelMat);
  leftTrack.position.set(-0.98, 0.31, 0);
  leftTrack.castShadow = true;
  const rightTrack = leftTrack.clone();
  rightTrack.position.x = 0.98;
  root.add(leftTrack, rightTrack);

  // Hood & ROPS cab
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.9, 1.55), amberMat);
  hood.position.set(0, 0.96, 0.48);
  hood.castShadow = true;
  root.add(hood);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.98, 1.05), steelMat);
  cab.position.set(0, 1.55, -0.58);
  cab.castShadow = true;
  root.add(cab);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.6, 0.06), glassMat);
  glass.position.set(0, 1.62, -0.04);
  root.add(glass);

  // Rear ripper shank
  const ripper = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.85, 0.32), steelMat);
  ripper.position.set(0, 0.55, -1.62);
  ripper.rotation.x = 0.25;
  root.add(ripper);

  // Front grading blade pivot (+Z forward)
  const bladePivot = new THREE.Group();
  bladePivot.position.set(0, 0.45, 0.95);
  const pushArmL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.2, 1.15), amberMat);
  pushArmL.position.set(-0.82, -0.05, 0.48);
  const pushArmR = pushArmL.clone();
  pushArmR.position.x = 0.82;
  const blade = new THREE.Mesh(new THREE.BoxGeometry(2.65, 0.96, 0.22), amberMat);
  blade.position.set(0, 0.08, 1.12);
  blade.rotation.x = -0.18;
  blade.castShadow = true;
  bladePivot.add(pushArmL, pushArmR, blade);
  root.add(bladePivot);

  const statusRingMat = new THREE.MeshStandardMaterial({
    color: STATUS_COLORS.Active,
    emissive: STATUS_COLORS.Active,
    emissiveIntensity: 0.45,
    roughness: 0.35,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.65, 1.9, 24), statusRingMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  root.add(ring);

  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(2.9, 2.6, 4.1),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.set(0, 1.2, 0.15);
  hitbox.userData = { entityType: 'dozer', entityId: dozerId };
  root.add(hitbox);

  return { root, bladePivot, statusRingMat, hitbox };
}

/**
 * Safely disposes geometries & materials of a detached 3D rig.
 */
export function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const m = child as THREE.Mesh;
      m.geometry?.dispose();
      if (Array.isArray(m.material)) {
        m.material.forEach((mat) => mat.dispose());
      } else {
        m.material?.dispose();
      }
    }
  });
}

