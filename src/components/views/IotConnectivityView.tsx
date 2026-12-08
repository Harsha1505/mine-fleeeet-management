import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  Download,
  FlaskConical,
  KeyRound,
  Plus,
  Radio,
  RefreshCw,
  ShieldOff,
  Sliders,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import type {
  ConfiguredEquipment,
  ConfiguredZone,
  DataSourceMode,
  FirmwareTemplateResponse,
  IotDeviceRecord,
  IrDetectionRecord,
  MineConfig,
  SensorPacketRecord,
  UserRole,
} from '../../engine/types';

interface IotConnectivityViewProps {
  activeMine: MineConfig;
  mode: DataSourceMode;
  equipment: ConfiguredEquipment[];
  zones: ConfiguredZone[];
  userRole: UserRole;
  onModeChange: (mode: DataSourceMode) => void;
}

const CAN_MANAGE_IOT: UserRole[] = ['Super Admin', 'Mine Manager', 'Mining Engineer'];

const STATE_STYLES: Record<IotDeviceRecord['status'], string> = {
  Connected: 'text-emerald-400',
  'Device Offline': 'text-slate-400',
  Disconnected: 'text-slate-400',
  'Data Not Received': 'text-amber-300',
  'Calibration Required': 'text-amber-400',
  'Fault Detected': 'text-red-400',
  Revoked: 'text-rose-400',
};

type FirmwareTab = 'combined' | 'gps' | 'rfid' | 'ir' | 'hx711';

export const IotConnectivityView: React.FC<IotConnectivityViewProps> = ({
  activeMine,
  mode,
  equipment,
  zones,
  userRole,
  onModeChange,
}) => {
  const canManage = CAN_MANAGE_IOT.includes(userRole);
  const [devices, setDevices] = useState<IotDeviceRecord[]>([]);
  const [packets, setPackets] = useState<SensorPacketRecord[]>([]);
  const [irLatest, setIrLatest] = useState<IrDetectionRecord[]>([]);
  const [apiEndpoint, setApiEndpoint] = useState<string>(
    `${window.location.origin}/api/iot/ingest`
  );
  const [stats, setStats] = useState({ totalValid: 0, totalRejected: 0 });
  const [loading, setLoading] = useState(false);

  // One-time device token display banner
  const [issuedToken, setIssuedToken] = useState<{
    deviceCode: string;
    token: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Register new ESP32 device form
  const [devCode, setDevCode] = useState('');
  const [devName, setDevName] = useState('');
  const [devType, setDevType] = useState('esp32_wifi_node');
  const [devEq, setDevEq] = useState('');
  const [devZone, setDevZone] = useState('');
  const [devCalFactor, setDevCalFactor] = useState('2280');
  const [formMsg, setFormMsg] = useState<string | null>(null);

  // Inline HX711 Calibration editor
  const [calEditId, setCalEditId] = useState<string | null>(null);
  const [calEditFactor, setCalEditFactor] = useState('2280');
  const [calEditTare, setCalEditTare] = useState('0');

  // Arduino IDE Firmware Studio tabs
  const [fwTab, setFwTab] = useState<FirmwareTab>('combined');
  const [firmware, setFirmware] = useState<FirmwareTemplateResponse | null>(null);
  const [loadingFw, setLoadingFw] = useState(false);

  // Isolated Simulated ESP32 API Tester
  const [simDevice, setSimDevice] = useState('');
  const [simEquip, setSimEquip] = useState('');
  const [simZone, setSimZone] = useState('LZ-01');
  const [simRfid, setSimRfid] = useState('');
  const [simWeightKg, setSimWeightKg] = useState('51200');
  const [simIrDetected, setSimIrDetected] = useState(true);
  const [simResult, setSimResult] = useState<string | null>(null);
  const [simRunning, setSimRunning] = useState(false);

  const loadIot = useCallback(async () => {
    setLoading(true);
    try {
      const [devRes, statusRes, pktRes, irRes] = await Promise.all([
        apiClient.listIotDevices(activeMine.id),
        apiClient.getIotStatus(activeMine.id),
        apiClient.getIotEvents(40, activeMine.id),
        apiClient.getIrDetections(activeMine.id),
      ]);
      setDevices(devRes.devices);
      if (devRes.apiEndpoint) setApiEndpoint(devRes.apiEndpoint);
      setStats({
        totalValid: statusRes.totalValidPackets,
        totalRejected: statusRes.totalRejectedPackets,
      });
      setPackets(pktRes.events);
      setIrLatest(irRes.latest);

      if (!simDevice && devRes.devices[0]) {
        setSimDevice(devRes.devices[0].deviceCode);
      }
    } finally {
      setLoading(false);
    }
  }, [activeMine.id, simDevice]);

  useEffect(() => {
    void loadIot();
    const timer = window.setInterval(() => void loadIot(), 10000);
    return () => window.clearInterval(timer);
  }, [loadIot]);

  // Real-time SSE listener for instant ESP32 packet arrival
  useEffect(() => {
    const es = new EventSource(`/api/iot/stream?mineId=${encodeURIComponent(activeMine.id)}`, {
      withCredentials: true,
    });
    const onTelemetry = () => {
      void loadIot();
    };
    es.addEventListener('telemetry', onTelemetry);
    return () => {
      es.removeEventListener('telemetry', onTelemetry);
      es.close();
    };
  }, [activeMine.id, loadIot]);

  // Default simulator equipment & RFID tag from active mine
  useEffect(() => {
    const firstTruck = equipment.find((e) => e.category === 'Dump Truck') || equipment[0];
    if (firstTruck) {
      setSimEquip(firstTruck.code);
      setSimRfid(firstTruck.rfidTagUid || 'E2:80:22:10:01:01');
    }
  }, [equipment]);

  // Load Arduino IDE sketch template when tab or mine changes
  useEffect(() => {
    let active = true;
    setLoadingFw(true);
    const primaryDev = devices[0]?.deviceCode;
    const firstTruck = equipment.find((e) => e.category === 'Dump Truck')?.code;
    apiClient
      .getFirmwareTemplate(fwTab, {
        mineId: activeMine.id,
        deviceId: primaryDev,
        equipmentId: firstTruck,
        locationId: zones.find((z) => z.zoneType === 'Crusher')?.code || 'CR-01',
      })
      .then((tpl) => {
        if (active) setFirmware(tpl);
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        if (active) setLoadingFw(false);
      });
    return () => {
      active = false;
    };
  }, [fwTab, activeMine.id, devices.length, equipment.length, zones.length]);

  const copyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore
    }
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || !devCode.trim() || !devName.trim()) return;
    setFormMsg(null);
    try {
      const res = await apiClient.createIotDevice({
        mineId: activeMine.id,
        deviceCode: devCode.trim().toUpperCase(),
        name: devName.trim(),
        deviceType: devType,
        protocol: 'Direct Wi-Fi HTTPS POST (JSON)',
        transport: 'wifi_https',
        assignedEquipmentCode: devEq || null,
        assignedZoneCode: devZone || null,
        calibrationFactor: Number(devCalFactor) || 2280,
      });
      setIssuedToken({ deviceCode: res.deviceCode, token: res.deviceToken });
      setDevCode('');
      setDevName('');
      setFormMsg(
        `Registered ${res.deviceCode}. Copy its unique X-Device-Token above and paste it into your ESP32 Arduino sketch.`
      );
      await loadIot();
    } catch (err) {
      setFormMsg(err instanceof Error ? err.message : 'Failed to register device.');
    }
  };

  const handleRotateToken = async (device: IotDeviceRecord) => {
    try {
      const res = await apiClient.rotateDeviceToken(device.id);
      setIssuedToken({ deviceCode: res.deviceCode, token: res.deviceToken });
      await loadIot();
    } catch (err) {
      setFormMsg(err instanceof Error ? err.message : 'Token rotation failed.');
    }
  };

  const handleToggleRevoke = async (device: IotDeviceRecord) => {
    try {
      await apiClient.revokeDevice(device.id, !device.revoked);
      await loadIot();
    } catch (err) {
      setFormMsg(err instanceof Error ? err.message : 'Unable to update device status.');
    }
  };

  const handleSaveCalibration = async (deviceId: string) => {
    try {
      await apiClient.updateIotDevice(deviceId, {
        calibrationFactor: Number(calEditFactor) || 2280,
        tareOffset: Number(calEditTare) || 0,
        calibrationRequired: false,
      });
      setCalEditId(null);
      await loadIot();
    } catch (err) {
      setFormMsg(err instanceof Error ? err.message : 'Calibration update failed.');
    }
  };

  const handleSendSimulatedPacket = async () => {
    if (!canManage) return;
    setSimRunning(true);
    setSimResult(null);
    try {
      const weightKg = Math.max(0, Number(simWeightKg) || 0);
      const res = await apiClient.simulateEsp32Packet({
        deviceId: simDevice || 'SIM-ESP32-TEST',
        mineId: activeMine.id,
        equipmentId: simEquip || undefined,
        locationId: simZone,
        timestamp: new Date().toISOString(),
        sensors: {
          gps: {
            connected: true,
            lat: Number((activeMine.lat + (Math.random() - 0.5) * 0.002).toFixed(6)),
            lng: Number((activeMine.lng + (Math.random() - 0.5) * 0.002).toFixed(6)),
            speedKmh: simZone.startsWith('CR') ? 4.2 : 18.5,
            headingDeg: 142,
            satellites: 8,
          },
          rfid: {
            connected: true,
            tagId: simRfid.trim() || 'E2:80:22:10:01:01',
          },
          ir: {
            connected: true,
            detected: simIrDetected,
            distanceCm: simIrDetected ? 42 : 240,
          },
          loadCell: {
            connected: true,
            raw: Math.round(weightKg * 2280),
            weightKg,
            tonnes: Number((weightKg / 1000).toFixed(3)),
          },
        },
      });
      const sum = res.summary;
      setSimResult(
        `Simulated Packet Accepted (${res.packetId}): GPS=${sum?.gpsRecorded ? 'OK' : '—'}, RFID=${
          sum?.rfidRecorded ? (sum.rfidDuplicate ? 'Duplicate Ignored' : 'Logged') : '—'
        }, Trip=${sum?.tripCompleted ? 'Verified Trip Completed!' : 'Awaiting Load→Dump pair'}, IR=${
          sum?.irRecorded ? 'Logged' : '—'
        }, Load=${sum?.payloadTonnes != null ? `${sum.payloadTonnes} t (${sum.payloadFlag})` : '—'}`
      );
      await loadIot();
    } catch (err) {
      setSimResult(err instanceof Error ? err.message : 'Simulator packet failed.');
    } finally {
      setSimRunning(false);
    }
  };

  const connectedCount = devices.filter((d) => d.status === 'Connected').length;

  const sampleCombinedJson = JSON.stringify(
    {
      deviceId: devices[0]?.deviceCode || 'BCCPL-ESP32-NODE01',
      mineId: activeMine.id,
      equipmentId: equipment.find((e) => e.category === 'Dump Truck')?.code || 'DT-201',
      locationId: 'CR-01',
      sensors: {
        gps: { connected: true, lat: activeMine.lat, lng: activeMine.lng, speedKmh: 21.4, headingDeg: 118, satellites: 9 },
        rfid: { connected: true, tagId: equipment[0]?.rfidTagUid || 'E2:80:22:10:01:01' },
        ir: { connected: true, detected: true },
        loadCell: { connected: true, raw: 118560000, weightKg: 52000, tonnes: 52.0 },
      },
    },
    null,
    2
  );

  return (
    <div className="space-y-5">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Direct ESP32 Wi-Fi Telemetry &amp; Arduino IDE Firmware Studio
          </h2>
          <p className="text-xs text-slate-400">
            Standalone ESP32-to-StrataOps HTTPS ingestion over Wi-Fi (no laptop or Python bridge required) with real-time SSE dashboard push.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-[#263040] bg-[#12171F] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onModeChange('demonstration')}
              className={`rounded px-2.5 py-1 font-medium ${
                mode === 'demonstration'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Demo Mode
            </button>
            <button
              type="button"
              onClick={() => onModeChange('live_sensor')}
              className={`rounded px-2.5 py-1 font-medium ${
                mode === 'live_sensor'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Live IoT Mode
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadIot()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Truthful Hardware Status Banner */}
      <div className="rounded-md border border-[#263040] bg-[#12171F] px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {connectedCount > 0 ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : (
            <WifiOff className="h-4 w-4 text-slate-400 shrink-0" />
          )}
          <span className="text-slate-200">
            {connectedCount > 0
              ? `${connectedCount} of ${devices.length} ESP32 Wi-Fi node(s) online and streaming telemetry over HTTPS.`
              : `No physical ESP32 hardware connected (${devices.length} registered slots offline). Real telemetry stays completely separate from Demo Mode.`}
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-400 tabular-nums">
          Valid Packets: {stats.totalValid} · Rejected: {stats.totalRejected} · Auth: Per-Device Token
        </span>
      </div>

      {/* One-Time Issued Device API Token Banner */}
      {issuedToken && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-xs space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-amber-300">
              <KeyRound className="h-4 w-4" />
              Unique Device API Token Issued for {issuedToken.deviceCode} (Shown Once)
            </div>
            <button
              type="button"
              onClick={() => setIssuedToken(null)}
              className="text-slate-400 hover:text-white text-[11px]"
            >
              Dismiss
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[#0A0D12] border border-amber-500/35 px-3 py-2">
            <code className="font-mono text-sm font-bold text-white break-all">{issuedToken.token}</code>
            <button
              type="button"
              onClick={() => void copyText('issued-token', issuedToken.token)}
              className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 shrink-0"
            >
              <Copy className="h-3.5 w-3.5" />
              {copiedId === 'issued-token' ? 'Copied!' : 'Copy Token'}
            </button>
          </div>
          <p className="text-[11px] text-slate-300">
            Paste this value into <code className="font-mono text-amber-200">DEVICE_API_TOKEN</code> in your Arduino IDE sketch. Never store administrator login credentials in ESP32 firmware.
          </p>
        </div>
      )}

      {/* Direct HTTPS Endpoint & Authentication Reference */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-emerald-500/35 bg-[#12171F] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <Wifi className="h-4 w-4 text-emerald-400" />
              Direct ESP32 Wi-Fi HTTPS API Endpoint
            </div>
            <span className="font-mono text-[10px] uppercase text-emerald-400">POST · JSON · TLS</span>
          </div>
          <div className="flex items-center justify-between gap-2 rounded border border-[#263040] bg-[#0A0D12] px-3 py-2">
            <code className="font-mono text-xs text-emerald-300 break-all">{apiEndpoint}</code>
            <button
              type="button"
              onClick={() => void copyText('endpoint', apiEndpoint)}
              className="inline-flex items-center gap-1 rounded border border-[#263040] px-2 py-1 text-[11px] text-slate-300 hover:text-white shrink-0"
            >
              <Copy className="h-3 w-3" />
              {copiedId === 'endpoint' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
              <div className="text-slate-500 uppercase font-mono text-[10px]">Auth Header</div>
              <div className="mt-0.5 font-mono text-amber-300">X-Device-Token: &lt;token&gt;</div>
            </div>
            <div className="rounded border border-[#263040] bg-[#0A0D12] p-2.5">
              <div className="text-slate-500 uppercase font-mono text-[10px]">Content-Type</div>
              <div className="mt-0.5 font-mono text-sky-300">application/json</div>
            </div>
          </div>
        </div>

        {/* Live IR Loading-Point & Crusher-Point Presence Monitor */}
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <Radio className="h-4 w-4 text-sky-400" />
              IR Presence Detection (Loading &amp; Crusher Points)
            </div>
            <span className="font-mono text-[10px] text-slate-400">{irLatest.length} active point(s)</span>
          </div>
          {irLatest.length === 0 ? (
            <div className="rounded border border-[#263040] bg-[#0A0D12] p-4 text-center text-xs text-slate-500">
              Sensor Not Connected — Awaiting IR presence telemetry from loading faces (LZ-01) or crusher hopper (CR-01).
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {irLatest.map((ir) => (
                <div
                  key={ir.id}
                  className={`rounded border p-2.5 text-xs ${
                    ir.detected
                      ? 'border-emerald-500/40 bg-emerald-500/10'
                      : 'border-[#263040] bg-[#0A0D12]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-white">{ir.locationId}</span>
                    <span className={ir.detected ? 'text-emerald-400 font-semibold' : 'text-slate-400'}>
                      {ir.detected ? 'Truck Present' : 'Clear'}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400 font-mono">
                    <span>{ir.pointRole.toUpperCase()} · {ir.deviceCode}</span>
                    <span>{new Date(ir.recordedAt).toLocaleTimeString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Registered ESP32 Devices + Register New Node */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div className="xl:col-span-2 rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">
              Registered ESP32 Wi-Fi Nodes, Tokens &amp; Sensor Availability
            </h3>
            <span className="font-mono text-[11px] text-slate-400">Offline Timeout: 90s</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-3.5 py-2.5">Device / Token</th>
                  <th className="px-3.5 py-2.5">Assigned</th>
                  <th className="px-3.5 py-2.5">Status &amp; Sensors</th>
                  <th className="px-3.5 py-2.5">HX711 Cal.</th>
                  <th className="px-3.5 py-2.5">Last Seen</th>
                  {canManage && <th className="px-3.5 py-2.5 text-right">Security</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {devices.map((d) => (
                  <React.Fragment key={d.id}>
                    <tr className="hover:bg-[#19202B]/50">
                      <td className="px-3.5 py-2.5">
                        <div className="font-mono font-semibold text-white">{d.deviceCode}</div>
                        <div className="text-[11px] text-slate-400">{d.name}</div>
                        <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                          Token: {d.hasToken ? d.tokenPrefix || 'Provisioned' : 'Not Provisioned — Rotate Token'}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-300">
                        <div>{d.assignedEquipmentCode || '—'}</div>
                        <div className="text-slate-500">{d.assignedZoneCode || '—'}</div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span className={`font-semibold ${STATE_STYLES[d.status]}`}>{d.status}</span>
                        {d.lastSensorStatus && Object.keys(d.lastSensorStatus).length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {Object.entries(d.lastSensorStatus).map(([k, val]) => (
                              <span
                                key={k}
                                className={`rounded px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                                  val === 'Connected'
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {k}: {val === 'Connected' ? 'OK' : 'N/C'}
                              </span>
                            ))}
                          </div>
                        )}
                        {d.lastError && (
                          <div className="text-[10px] text-red-400 mt-0.5 flex items-center gap-1">
                            <AlertCircle className="h-3 w-3 shrink-0" /> {d.lastError}
                          </div>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-300">
                        <div>F: {d.calibrationFactor}</div>
                        <div className="text-[10px] text-slate-500">Tare: {d.tareOffset ?? 0}</div>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => {
                              setCalEditId(calEditId === d.id ? null : d.id);
                              setCalEditFactor(String(d.calibrationFactor));
                              setCalEditTare(String(d.tareOffset ?? 0));
                            }}
                            className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-sky-400 hover:underline"
                          >
                            <Sliders className="h-2.5 w-2.5" /> Calibrate
                          </button>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-400">
                        <div>{d.lastHeartbeatAt ? new Date(d.lastHeartbeatAt).toLocaleTimeString() : 'Never'}</div>
                        <div className="text-[10px] text-slate-500">{d.packetCount} pkts</div>
                      </td>
                      {canManage && (
                        <td className="px-3.5 py-2.5 text-right whitespace-nowrap space-y-1">
                          <div>
                            <button
                              type="button"
                              onClick={() => void handleRotateToken(d)}
                              className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline"
                            >
                              <KeyRound className="h-3 w-3" /> {d.hasToken ? 'Rotate Token' : 'Issue Token'}
                            </button>
                          </div>
                          <div>
                            <button
                              type="button"
                              onClick={() => void handleToggleRevoke(d)}
                              className={`inline-flex items-center gap-1 text-[11px] hover:underline ${
                                d.revoked ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              <ShieldOff className="h-3 w-3" /> {d.revoked ? 'Restore' : 'Revoke'}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                    {calEditId === d.id && (
                      <tr className="bg-[#0A0D12]">
                        <td colSpan={6} className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-3 text-xs">
                            <span className="font-mono text-amber-300">HX711 Calibration ({d.deviceCode}):</span>
                            <label className="flex items-center gap-1.5 text-slate-400">
                              Factor
                              <input
                                type="number"
                                step="0.1"
                                value={calEditFactor}
                                onChange={(e) => setCalEditFactor(e.target.value)}
                                className="w-24 rounded border border-[#263040] bg-[#12171F] px-2 py-1 font-mono text-white"
                              />
                            </label>
                            <label className="flex items-center gap-1.5 text-slate-400">
                              Tare Offset
                              <input
                                type="number"
                                step="1"
                                value={calEditTare}
                                onChange={(e) => setCalEditTare(e.target.value)}
                                className="w-24 rounded border border-[#263040] bg-[#12171F] px-2 py-1 font-mono text-white"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => void handleSaveCalibration(d.id)}
                              className="rounded bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                            >
                              Save Calibration
                            </button>
                            <button
                              type="button"
                              onClick={() => setCalEditId(null)}
                              className="text-slate-400 hover:text-white"
                            >
                              Cancel
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Register New ESP32 Wi-Fi Node */}
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="flex items-center gap-2 border-b border-[#263040] pb-2.5 mb-3">
            <Plus className="h-4 w-4 text-amber-400" />
            <h3 className="font-display text-sm font-semibold text-white">Register ESP32 Wi-Fi Device</h3>
          </div>
          <form onSubmit={handleRegisterDevice} className="space-y-3 text-xs">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Device Code</label>
              <input
                type="text"
                required
                disabled={!canManage}
                value={devCode}
                onChange={(e) => setDevCode(e.target.value)}
                placeholder="BCCPL-ESP32-DT202"
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Node Name</label>
              <input
                type="text"
                required
                disabled={!canManage}
                value={devName}
                onChange={(e) => setDevName(e.target.value)}
                placeholder="DT-202 Direct Wi-Fi Multi-Sensor Kit"
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Sensor Profile</label>
                <select
                  disabled={!canManage}
                  value={devType}
                  onChange={(e) => setDevType(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 text-white"
                >
                  <option value="esp32_wifi_node">Combined Multi-Sensor</option>
                  <option value="gps_module">NEO-6M GPS</option>
                  <option value="rfid_reader">MFRC522 RFID</option>
                  <option value="ir_sensor">IR Presence</option>
                  <option value="load_cell_hx711">HX711 Load Cell</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">HX711 Cal. Factor</label>
                <input
                  type="number"
                  step="0.1"
                  disabled={!canManage}
                  value={devCalFactor}
                  onChange={(e) => setDevCalFactor(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 font-mono text-white"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Assign Equipment</label>
                <select
                  disabled={!canManage}
                  value={devEq}
                  onChange={(e) => setDevEq(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 text-white"
                >
                  <option value="">None</option>
                  {equipment.map((eq) => (
                    <option key={eq.id} value={eq.code}>
                      {eq.code}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Assign Zone</label>
                <select
                  disabled={!canManage}
                  value={devZone}
                  onChange={(e) => setDevZone(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 text-white"
                >
                  <option value="">None</option>
                  {zones.map((z) => (
                    <option key={z.id} value={z.code}>
                      {z.code}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {formMsg && <div className="text-[11px] text-amber-300">{formMsg}</div>}
            <button
              type="submit"
              disabled={!canManage}
              className="w-full rounded-md bg-amber-500 py-2 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              Register &amp; Generate Device Token
            </button>
          </form>
        </div>
      </div>

      {/* Arduino IDE Direct Wi-Fi Firmware Studio */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
        <div className="border-b border-[#263040] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-amber-400" />
            <h3 className="font-display text-sm font-semibold text-white">
              Arduino IDE Direct Wi-Fi Firmware Templates (.ino)
            </h3>
          </div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: 'combined', label: 'Combined All-Sensors' },
                { id: 'gps', label: 'GPS (NEO-6M)' },
                { id: 'rfid', label: 'RFID (MFRC522)' },
                { id: 'ir', label: 'IR Presence' },
                { id: 'hx711', label: 'HX711 Load Cell' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFwTab(tab.id)}
                className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                  fwTab === tab.id
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'bg-[#0A0D12] text-slate-400 hover:text-white border border-[#263040]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 space-y-3">
          {loadingFw || !firmware ? (
            <div className="py-10 text-center text-xs text-slate-400">Loading Arduino IDE sketch...</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-white">{firmware.title}</div>
                  <p className="text-xs text-slate-400">{firmware.description}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500">Required Arduino Libraries:</span>
                    {firmware.libraries.map((lib) => (
                      <span
                        key={lib}
                        className="rounded border border-[#263040] bg-[#0A0D12] px-2 py-0.5 font-mono text-[10px] text-sky-300"
                      >
                        {lib}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void copyText('fw-code', firmware.code)}
                    className="inline-flex items-center gap-1.5 rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-xs text-slate-200 hover:text-white"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedId === 'fw-code' ? 'Copied Sketch' : 'Copy Code'}
                  </button>
                  <a
                    href={`/api/iot/firmware/${firmware.type}?mineId=${encodeURIComponent(
                      activeMine.id
                    )}&download=1`}
                    download={firmware.filename}
                    className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download {firmware.filename}
                  </a>
                </div>
              </div>
              <pre className="max-h-72 overflow-auto rounded-md border border-[#263040] bg-[#0A0D12] p-3 font-mono text-[11px] leading-relaxed text-slate-200">
                {firmware.code}
              </pre>
            </>
          )}
        </div>
      </div>

      {/* Isolated Simulated ESP32 Tester + JSON Schema + Live Packet Stream */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Isolated Simulated ESP32 API Tester */}
        <div className="rounded-lg border border-sky-500/35 bg-[#12171F] p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between border-b border-[#263040] pb-2">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <FlaskConical className="h-4 w-4 text-sky-400" />
              Simulated ESP32 API Tester (Isolated Test Mode)
            </div>
            <span className="font-mono text-[10px] uppercase text-sky-300">source: simulator_test</span>
          </div>
          <p className="text-slate-400 leading-relaxed">
            Test GPS, RFID (send <code className="font-mono text-slate-200">LZ-01</code> then{' '}
            <code className="font-mono text-slate-200">CR-01</code> to verify Load&rarr;Dump trip counting), IR presence, and HX711 payload ingestion without hardware. All simulated records are tagged separately from physical ESP32 packets.
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Device Code</label>
              <input
                type="text"
                value={simDevice}
                onChange={(e) => setSimDevice(e.target.value)}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Equipment</label>
              <select
                value={simEquip}
                onChange={(e) => setSimEquip(e.target.value)}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 font-mono text-white"
              >
                {equipment.map((eq) => (
                  <option key={eq.id} value={eq.code}>
                    {eq.code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Checkpoint / Zone</label>
              <select
                value={simZone}
                onChange={(e) => setSimZone(e.target.value)}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2 py-1.5 font-mono text-white"
              >
                {zones.map((z) => (
                  <option key={z.id} value={z.code}>
                    {z.code} ({z.zoneType})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">HX711 Weight (kg)</label>
              <input
                type="number"
                value={simWeightKg}
                onChange={(e) => setSimWeightKg(e.target.value)}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">RFID Tag UID</label>
              <input
                type="text"
                value={simRfid}
                onChange={(e) => setSimRfid(e.target.value)}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
              />
            </div>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={simIrDetected}
                  onChange={(e) => setSimIrDetected(e.target.checked)}
                  className="accent-sky-400"
                />
                IR Presence Detected
              </label>
            </div>
          </div>
          <button
            type="button"
            disabled={!canManage || simRunning}
            onClick={() => void handleSendSimulatedPacket()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-sky-500/40 bg-sky-500/15 py-2 font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
          >
            <Cpu className="h-3.5 w-3.5" />
            {simRunning ? 'Sending Combined Packet...' : 'Send Simulated Combined ESP32 Packet'}
          </button>
          {simResult && (
            <div className="rounded border border-emerald-500/35 bg-emerald-500/10 p-2.5 font-mono text-[11px] text-emerald-300">
              {simResult}
            </div>
          )}
        </div>

        {/* Combined JSON Schema + Live Packet Stream */}
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between border-b border-[#263040] pb-2">
            <h3 className="font-display text-sm font-semibold text-white">
              Combined JSON Schema &amp; Live Ingestion Stream
            </h3>
            <span className="font-mono text-[10px] text-emerald-400">SSE Real-Time</span>
          </div>
          <pre className="rounded bg-[#0A0D12] border border-[#263040] p-2.5 font-mono text-[10px] text-sky-300 overflow-x-auto max-h-40">
            {sampleCombinedJson}
          </pre>
          <div className="max-h-48 overflow-y-auto divide-y divide-[#1E2633] border border-[#263040] rounded bg-[#0A0D12]">
            {packets.length === 0 ? (
              <div className="p-4 text-center text-slate-500">
                No telemetry packets received yet for {activeMine.id}.
              </div>
            ) : (
              packets.slice(0, 15).map((p) => (
                <div
                  key={p.id}
                  className="px-3 py-2 flex items-center justify-between gap-2 font-mono text-[11px]"
                >
                  <div className="min-w-0 truncate">
                    <span className={p.valid ? 'text-emerald-400' : 'text-red-400'}>
                      {p.valid ? 'OK' : 'ERR'}
                    </span>{' '}
                    <span className="text-white">{p.deviceId}</span>{' '}
                    <span className="text-slate-400">({p.sensorType})</span>
                    {p.source === 'simulator_test' && (
                      <span className="ml-1.5 rounded bg-sky-500/20 px-1 py-0.5 text-[9px] text-sky-300">
                        SIM TEST
                      </span>
                    )}
                  </div>
                  <span className="text-slate-500 shrink-0">
                    {new Date(p.receivedAt).toLocaleTimeString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
