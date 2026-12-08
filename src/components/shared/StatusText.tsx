import React from 'react';
import type { EquipmentStatus, IotDeviceState, MaterialType } from '../../engine/types';

export const EquipmentStatusText: React.FC<{ status: EquipmentStatus }> = ({ status }) => {
  const colorMap: Record<EquipmentStatus, string> = {
    Active: 'text-emerald-400',
    Loading: 'text-amber-400',
    Travelling: 'text-sky-400',
    Waiting: 'text-yellow-400',
    Unloading: 'text-cyan-400',
    Idle: 'text-slate-400',
    Offline: 'text-red-400',
  };

  return (
    <span className={`font-mono text-xs font-medium ${colorMap[status] ?? 'text-slate-300'}`}>
      {status}
    </span>
  );
};

export const StatusText = EquipmentStatusText;

export const MaterialTypeText: React.FC<{ material: MaterialType; label?: string }> = ({
  material,
  label,
}) => (
  <span
    className={`font-mono text-xs font-medium ${
      material === 'Mineral' ? 'text-sky-300' : 'text-amber-300'
    }`}
  >
    {label ?? (material === 'Mineral' ? 'Mineral' : 'Overburden (OB)')}
  </span>
);

export const PriorityText: React.FC<{ priority: 'High' | 'Medium' | 'Low' }> = ({ priority }) => {
  const styles = {
    High: 'text-red-400',
    Medium: 'text-amber-400',
    Low: 'text-slate-300',
  };
  return <span className={`font-mono text-xs font-semibold ${styles[priority]}`}>{priority} Priority</span>;
};

export const HardwareStatusText: React.FC<{ status: IotDeviceState }> = ({ status }) => {
  const styles: Record<IotDeviceState, string> = {
    Connected: 'text-emerald-400',
    'Data Not Received': 'text-amber-300',
    'Calibration Required': 'text-amber-400',
    'Device Offline': 'text-slate-400',
    Disconnected: 'text-slate-400',
    'Fault Detected': 'text-red-400',
    Revoked: 'text-rose-400',
  };
  return <span className={`font-mono text-xs font-medium ${styles[status] ?? 'text-slate-300'}`}>{status}</span>;
};

export function formatDurationMinSec(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMin = mins % 60;
    return `${hrs}h ${remMin}m`;
  }
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function formatTimestampTime(iso: string | null): string {
  if (!iso) return 'No data received';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Invalid timestamp';
  return d.toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
