import type {
  ActivityLogRecord,
  ConfiguredEquipment,
  ConfiguredZone,
  FailedLoginRecord,
  FeedbackRecord,
  FirmwareTemplateResponse,
  GeologicalLayer,
  GpsRecord,
  IotDeviceRecord,
  IrDetectionRecord,
  MineAccessRecord,
  MineConfig,
  PayloadRecord,
  PublicUser,
  RfidEventRecord,
  RfidTagRecord,
  SensorPacketRecord,
  SessionMonitorRecord,
  TripRecord,
  UserRole,
} from '../engine/types';

// Optional in-memory bearer token (HttpOnly session cookie handles persistent sessions across refreshes)
let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'StrataOps');
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const apiClient = {
  // Auth & Persistent Sessions
  getBootstrapStatus: () =>
    apiFetch<{
      requiresBootstrap: boolean;
      ownershipLocked: boolean;
      hasSetupSecret: boolean;
      hasSmtp: boolean;
      roles: UserRole[];
    }>('/api/auth/bootstrap-status'),

  bootstrapAdmin: (payload: {
    email: string;
    password: string;
    fullName: string;
    designation: string;
    department: string;
    setupSecret?: string;
  }) =>
    apiFetch<{
      token: string;
      expiresAt: string;
      user: PublicUser;
      ownerRecoveryKey: string;
    }>('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    designation: string;
    department: string;
    role: UserRole;
    mineId?: string;
    rememberMe?: boolean;
  }) =>
    apiFetch<{ token: string; expiresAt: string; rememberMe: boolean; user: PublicUser }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  login: (email: string, password: string, rememberMe = false) =>
    apiFetch<{ token: string; expiresAt: string; rememberMe: boolean; user: PublicUser }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ email, password, rememberMe }),
      }
    ),

  firebaseLogin: (idToken: string, rememberMe = true) =>
    apiFetch<{ token: string; expiresAt: string; rememberMe: boolean; user: PublicUser }>(
      '/api/auth/firebase-login',
      {
        method: 'POST',
        body: JSON.stringify({ idToken, rememberMe }),
      }
    ),

  me: () => apiFetch<{ user: PublicUser }>('/api/auth/me'),

  logout: () => apiFetch<{ loggedOut: boolean }>('/api/auth/logout', { method: 'POST' }),

  forgotPassword: (email: string) =>
    apiFetch<{ deliveryMode: 'smtp' | 'admin_fallback'; message: string }>(
      '/api/auth/forgot-password',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      }
    ),

  resetPassword: (payload: { email: string; resetCode: string; newPassword: string }) =>
    apiFetch<{ reset: boolean; message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  primaryOwnerRecovery: (payload: {
    email: string;
    verificationKey: string;
    newPassword: string;
  }) =>
    apiFetch<{ recovered: boolean; nextOwnerRecoveryKey: string; message: string }>(
      '/api/auth/primary-recovery',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Exclusive Primary Super Admin Monitoring & Governance
  listUsers: () => apiFetch<{ users: PublicUser[] }>('/api/users'),

  createUser: (payload: {
    email: string;
    password: string;
    fullName: string;
    designation: string;
    department: string;
    role: UserRole;
    assignedMines: string[];
  }) =>
    apiFetch<{ user: PublicUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUser: (
    id: string,
    payload: Partial<{
      role: UserRole;
      active: boolean;
      designation: string;
      department: string;
      assignedMines: string[];
    }>
  ) =>
    apiFetch<{ user: PublicUser }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteUser: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  generateUserResetCode: (id: string) =>
    apiFetch<{ userEmail: string; resetCode: string; expiresAt: string }>(
      `/api/users/${encodeURIComponent(id)}/reset-code`,
      { method: 'POST' }
    ),

  listAdminSessions: () => apiFetch<{ sessions: SessionMonitorRecord[] }>('/api/admin/sessions'),

  revokeAdminSession: (id: string) =>
    apiFetch<{ revoked: boolean }>(`/api/admin/sessions/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    }),

  listFailedLogins: () => apiFetch<{ attempts: FailedLoginRecord[] }>('/api/admin/failed-logins'),

  listMineAccessLogs: () => apiFetch<{ accesses: MineAccessRecord[] }>('/api/admin/mine-access'),

  listActivityLogs: (limit = 120) =>
    apiFetch<{ logs: ActivityLogRecord[] }>(`/api/activity-logs?limit=${limit}`),

  recordMineAccess: (mineId: string, section = 'overview') =>
    apiFetch<{ recorded: boolean }>(`/api/mines/${encodeURIComponent(mineId)}/access`, {
      method: 'POST',
      body: JSON.stringify({ section }),
    }),

  // Mines & Dynamic Fleet
  listMines: () => apiFetch<{ mines: MineConfig[] }>('/api/mines'),

  createMine: (payload: {
    name: string;
    location: string;
    lat?: number;
    lng?: number;
    materials?: string[];
    plannedMineralT?: number;
    plannedObT?: number;
    crusherCapTph?: number;
  }) =>
    apiFetch<{ id: string }>('/api/mines', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMine: (mineId: string, payload: Partial<MineConfig>) =>
    apiFetch<{ updated: boolean }>(`/api/mines/${encodeURIComponent(mineId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getMineFleet: (mineId: string) =>
    apiFetch<{ equipment: ConfiguredEquipment[]; zones: ConfiguredZone[] }>(
      `/api/mines/${encodeURIComponent(mineId)}/fleet`
    ),

  bulkConfigureFleet: (
    mineId: string,
    payload: {
      dumpTrucks: number;
      excavators: number;
      loaders: number;
      dozers: number;
      crushers: number;
      materials?: string[];
    }
  ) =>
    apiFetch<{ updated: boolean }>(`/api/mines/${encodeURIComponent(mineId)}/fleet/bulk-configure`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addEquipment: (mineId: string, payload: Partial<ConfiguredEquipment>) =>
    apiFetch<{ id: string; code: string }>(`/api/mines/${encodeURIComponent(mineId)}/equipment`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateEquipment: (mineId: string, id: string, payload: Partial<ConfiguredEquipment>) =>
    apiFetch<{ updated: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/equipment/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  deleteEquipment: (mineId: string, id: string) =>
    apiFetch<{ deleted: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/equipment/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    ),

  addZone: (mineId: string, payload: Partial<ConfiguredZone>) =>
    apiFetch<{ id: string; code: string }>(`/api/mines/${encodeURIComponent(mineId)}/zones`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateZone: (mineId: string, id: string, payload: Partial<ConfiguredZone>) =>
    apiFetch<{ updated: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/zones/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  // RFID, Payload, GPS, IR
  getRfidData: (mineId: string) =>
    apiFetch<{ events: RfidEventRecord[]; trips: TripRecord[]; tags: RfidTagRecord[] }>(
      `/api/mines/${encodeURIComponent(mineId)}/rfid/events`
    ),

  correctRfidEvent: (
    mineId: string,
    eventId: string,
    payload: { zoneCode?: string; materialType?: string; isDuplicate?: boolean; correctionNote: string }
  ) =>
    apiFetch<{ corrected: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/rfid/events/${encodeURIComponent(eventId)}/correct`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  getPayloads: (mineId: string, equipmentCode?: string) =>
    apiFetch<{ records: PayloadRecord[] }>(
      `/api/mines/${encodeURIComponent(mineId)}/payloads${
        equipmentCode ? `?equipmentCode=${encodeURIComponent(equipmentCode)}` : ''
      }`
    ),

  getGpsData: (mineId: string) =>
    apiFetch<{ latest: GpsRecord[]; history: GpsRecord[] }>(
      `/api/mines/${encodeURIComponent(mineId)}/gps`
    ),

  getIrDetections: (mineId: string) =>
    apiFetch<{ latest: IrDetectionRecord[]; history: IrDetectionRecord[] }>(
      `/api/mines/${encodeURIComponent(mineId)}/ir-detections`
    ),

  // Spatial Datum & Progressive Multi-LOD DEM Streaming
  getMineSpatial: (mineId: string) =>
    apiFetch<import('../engine/types').MineSpatialData>(
      `/api/mines/${encodeURIComponent(mineId)}/spatial`
    ),

  fetchDemLod: async (
    mineId: string,
    level: 0 | 1 | 2
  ): Promise<{
    level: 0 | 1 | 2;
    width: number;
    height: number;
    minElevationM: number;
    maxElevationM: number;
    elevations: Float32Array;
  }> => {
    const headers = new Headers();
    headers.set('X-Requested-With', 'StrataOps');
    if (memoryToken) {
      headers.set('Authorization', `Bearer ${memoryToken}`);
    }
    const res = await fetch(`/api/mines/${encodeURIComponent(mineId)}/dem/lod/${level}`, {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || `Failed to load DEM LOD ${level} (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    const width = Number(res.headers.get('X-Dem-Width') || 65);
    const height = Number(res.headers.get('X-Dem-Height') || 65);
    const minElevationM = Number(res.headers.get('X-Dem-Min') || 0);
    const maxElevationM = Number(res.headers.get('X-Dem-Max') || 100);
    const actualLevel = Number(res.headers.get('X-Dem-Level') ?? level) as 0 | 1 | 2;
    return {
      level: actualLevel,
      width,
      height,
      minElevationM,
      maxElevationM,
      elevations: new Float32Array(buf),
    };
  },

  resetMineTerrainToProvisional: (mineId: string) =>
    apiFetch<{ reset: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/terrain/reset-provisional`,
      { method: 'POST' }
    ),

  // Geological Maps & Survey Layers
  listGeologicalLayers: (mineId: string) =>
    apiFetch<{ layers: GeologicalLayer[] }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers`
    ),

  fetchLayerGeoJson: (mineId: string, layerId: string) =>
    apiFetch<any>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(layerId)}/geojson`
    ),

  uploadGeologicalLayer: (mineId: string, formData: FormData) =>
    apiFetch<{
      id: string;
      format: string;
      crsCode: string;
      crsUnits: string;
      crsWarning: string | null;
      processingStatus: string;
      verificationStatus: string;
      demActivated: boolean;
      demManifest: import('../engine/types').DemManifest | null;
    }>(`/api/mines/${encodeURIComponent(mineId)}/geological-layers`, {
      method: 'POST',
      body: formData,
    }),

  reconstructDemFromLayer: (mineId: string, layerId: string) =>
    apiFetch<{
      reconstructed: boolean;
      demManifest: import('../engine/types').DemManifest;
    }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(layerId)}/reconstruct-dem`,
      { method: 'POST' }
    ),

  previewGcpCalibration: (
    mineId: string,
    layerId: string,
    payload: {
      gcps: import('../engine/types').GcpPointInput[];
      imageWidth: number;
      imageHeight: number;
      crsCode: string;
    }
  ) =>
    apiFetch<import('../engine/types').AffineCalibrationResult>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(layerId)}/gcp-preview`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  saveGcpCalibration: (
    mineId: string,
    layerId: string,
    payload: {
      gcps: import('../engine/types').GcpPointInput[];
      imageWidth: number;
      imageHeight: number;
      crsCode: string;
    }
  ) =>
    apiFetch<{
      saved: boolean;
      calibration: import('../engine/types').AffineCalibrationResult;
    }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(layerId)}/gcp-save`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  verifyGeologicalLayer: (mineId: string, layerId: string) =>
    apiFetch<{ verified: boolean; verifiedBy: string; verifiedAt: string }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(layerId)}/verify`,
      { method: 'POST' }
    ),

  reorderGeologicalLayers: (mineId: string, orderedIds: string[]) =>
    apiFetch<{ reordered: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/reorder`,
      {
        method: 'POST',
        body: JSON.stringify({ orderedIds }),
      }
    ),

  updateGeologicalLayer: (
    mineId: string,
    id: string,
    payload: Partial<{
      visible: boolean;
      opacity: number;
      zOrder: number;
      layerCategory: string;
      sourceLabel: string;
      bounds: GeologicalLayer['bounds'];
    }>
  ) =>
    apiFetch<{ updated: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  deleteGeologicalLayer: (mineId: string, id: string) =>
    apiFetch<{ deleted: boolean }>(
      `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    ),

  // Feedback
  listFeedback: () => apiFetch<{ items: FeedbackRecord[] }>('/api/feedback'),

  submitFeedback: (payload: {
    mineId: string;
    mineName: string;
    category: string;
    description: string;
  }) =>
    apiFetch<{ id: string }>('/api/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateFeedback: (id: string, payload: { status: FeedbackRecord['status']; adminResponse: string }) =>
    apiFetch<{ updated: boolean }>(`/api/feedback/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Direct ESP32 Wi-Fi IoT Devices, Tokens, Firmware & Isolated Simulator
  listIotDevices: (mineId: string) =>
    apiFetch<{ devices: IotDeviceRecord[]; apiEndpoint: string }>(
      `/api/iot/devices?mineId=${encodeURIComponent(mineId)}`
    ),

  createIotDevice: (payload: {
    mineId: string;
    deviceCode: string;
    name: string;
    deviceType: string;
    protocol: string;
    transport: string;
    assignedEquipmentCode?: string | null;
    assignedZoneCode?: string | null;
    calibrationFactor?: number;
    tareOffset?: number;
  }) =>
    apiFetch<{ id: string; deviceCode: string; tokenPrefix: string; deviceToken: string }>(
      '/api/iot/devices',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  rotateDeviceToken: (id: string) =>
    apiFetch<{ id: string; deviceCode: string; tokenPrefix: string; deviceToken: string }>(
      `/api/iot/devices/${encodeURIComponent(id)}/rotate-token`,
      { method: 'POST' }
    ),

  revokeDevice: (id: string, revoked: boolean) =>
    apiFetch<{ id: string; revoked: boolean }>(
      `/api/iot/devices/${encodeURIComponent(id)}/revoke`,
      {
        method: 'POST',
        body: JSON.stringify({ revoked }),
      }
    ),

  updateIotDevice: (
    id: string,
    payload: Partial<{
      assignedEquipmentCode: string | null;
      assignedZoneCode: string | null;
      calibrationFactor: number;
      tareOffset: number;
      calibrationRequired: boolean;
      clearErrors: boolean;
    }>
  ) =>
    apiFetch<{ updated: boolean }>(`/api/iot/devices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getIotStatus: (mineId?: string) =>
    apiFetch<{
      devices: IotDeviceRecord[];
      latestReceivedAt: string | null;
      totalValidPackets: number;
      totalRejectedPackets: number;
      sseSubscribers: number;
      apiEndpoint: string;
    }>(`/api/iot/status${mineId ? `?mineId=${encodeURIComponent(mineId)}` : ''}`),

  getIotEvents: (limit = 60, mineId?: string) =>
    apiFetch<{ events: SensorPacketRecord[] }>(
      `/api/iot/events?limit=${limit}${mineId ? `&mineId=${encodeURIComponent(mineId)}` : ''}`
    ),

  getFirmwareTemplate: (
    type: 'combined' | 'gps' | 'rfid' | 'ir' | 'hx711',
    params?: { mineId?: string; deviceId?: string; equipmentId?: string; locationId?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params?.mineId) qs.set('mineId', params.mineId);
    if (params?.deviceId) qs.set('deviceId', params.deviceId);
    if (params?.equipmentId) qs.set('equipmentId', params.equipmentId);
    if (params?.locationId) qs.set('locationId', params.locationId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<FirmwareTemplateResponse>(`/api/iot/firmware/${type}${suffix}`);
  },

  simulateEsp32Packet: (payload: Record<string, unknown>) =>
    apiFetch<{ accepted: boolean; packetId: string; receivedAt: string; summary?: any }>(
      '/api/iot/simulate',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
};
