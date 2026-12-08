import React, { useEffect, useState } from 'react';
import { Layers, MapPin, Plus, Save, Sliders, Trash2, Truck } from 'lucide-react';
import { apiClient } from '../../api/client';
import type {
  ConfiguredEquipment,
  ConfiguredZone,
  EquipmentCategory,
  MineConfig,
  UserRole,
} from '../../engine/types';

interface FleetConfigurationViewProps {
  mines: MineConfig[];
  activeMine: MineConfig;
  equipment: ConfiguredEquipment[];
  zones: ConfiguredZone[];
  userRole: UserRole;
  onSelectMine: (mineId: string) => void;
  onRefreshAll: () => Promise<void>;
}

const CAN_EDIT_ROLES: UserRole[] = ['Super Admin', 'Mine Manager', 'Mining Engineer'];

export const FleetConfigurationView: React.FC<FleetConfigurationViewProps> = ({
  mines,
  activeMine,
  equipment,
  zones,
  userRole,
  onSelectMine,
  onRefreshAll,
}) => {
  const canEdit = CAN_EDIT_ROLES.includes(userRole);
  const canCreateMine = userRole === 'Super Admin' || userRole === 'Mine Manager';

  // Bulk fleet scale counters
  const [truckCount, setTruckCount] = useState(0);
  const [excavatorCount, setExcavatorCount] = useState(0);
  const [loaderCount, setLoaderCount] = useState(0);
  const [dozerCount, setDozerCount] = useState(0);
  const [crusherCount, setCrusherCount] = useState(1);
  const [materialsText, setMaterialsText] = useState('');

  // Mine metadata edit
  const [mineName, setMineName] = useState(activeMine.name);
  const [mineLocation, setMineLocation] = useState(activeMine.location);

  // Add individual equipment form
  const [eqCode, setEqCode] = useState('');
  const [eqCategory, setEqCategory] = useState<EquipmentCategory>('Dump Truck');
  const [eqModel, setEqModel] = useState('CAT 772G (45t)');
  const [eqMaterial, setEqMaterial] = useState('Limestone');
  const [eqCap, setEqCap] = useState(45);
  const [eqRfid, setEqRfid] = useState('');

  // Add zone form
  const [zCode, setZCode] = useState('');
  const [zName, setZName] = useState('');
  const [zType, setZType] = useState<ConfiguredZone['zoneType']>('Loading');
  const [zBench, setZBench] = useState('Bench B2');
  const [zMat, setZMat] = useState('Limestone');

  // Create new mine modal/inline
  const [showNewMine, setShowNewMine] = useState(false);
  const [newMineName, setNewMineName] = useState('');
  const [newMineLoc, setNewMineLoc] = useState('');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  useEffect(() => {
    setMineName(activeMine.name);
    setMineLocation(activeMine.location);
    setMaterialsText(activeMine.materials.join(', '));
  }, [activeMine]);

  useEffect(() => {
    setTruckCount(equipment.filter((e) => e.category === 'Dump Truck').length);
    setExcavatorCount(equipment.filter((e) => e.category === 'Excavator').length);
    setLoaderCount(equipment.filter((e) => e.category === 'Loader').length);
    setDozerCount(equipment.filter((e) => e.category === 'Dozer').length);
    setCrusherCount(Math.max(1, equipment.filter((e) => e.category === 'Crusher').length));
  }, [equipment]);

  const handleBulkSync = async () => {
    if (!canEdit) return;
    setBusy(true);
    setFeedback(null);
    try {
      const materials = materialsText
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
      await apiClient.updateMine(activeMine.id, { name: mineName, location: mineLocation, materials });
      await apiClient.bulkConfigureFleet(activeMine.id, {
        dumpTrucks: truckCount,
        excavators: excavatorCount,
        loaders: loaderCount,
        dozers: dozerCount,
        crushers: crusherCount,
        materials,
      });
      await onRefreshAll();
      setFeedback({
        kind: 'ok',
        msg: `Fleet synchronized: ${truckCount} Trucks, ${excavatorCount} Excavators, ${loaderCount} Loaders, ${dozerCount} Dozers, ${crusherCount} Crusher(s). Dashboard KPIs & 3D pit updated.`,
      });
    } catch (err) {
      setFeedback({ kind: 'err', msg: err instanceof Error ? err.message : 'Failed to apply configuration.' });
    } finally {
      setBusy(false);
    }
  };

  const handleAddEquipment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !eqCode.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiClient.addEquipment(activeMine.id, {
        code: eqCode.trim().toUpperCase(),
        category: eqCategory,
        model: eqModel.trim(),
        materialType: eqMaterial,
        capacityTonnes: Number(eqCap),
        rfidTagUid: eqRfid.trim() || null,
      });
      setEqCode('');
      setEqRfid('');
      await onRefreshAll();
      setFeedback({ kind: 'ok', msg: `Added ${eqCategory} ${eqCode.toUpperCase()} to ${activeMine.name}.` });
    } catch (err) {
      setFeedback({ kind: 'err', msg: err instanceof Error ? err.message : 'Could not add equipment.' });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEquipment = async (eq: ConfiguredEquipment) => {
    if (!canEdit) return;
    await apiClient.updateEquipment(activeMine.id, eq.id, {
      active: !eq.active,
      operationalStatus: eq.active ? 'Maintenance' : 'Active',
    });
    await onRefreshAll();
  };

  const handleDeleteEquipment = async (eq: ConfiguredEquipment) => {
    if (!canCreateMine) return;
    await apiClient.deleteEquipment(activeMine.id, eq.id);
    await onRefreshAll();
  };

  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !zCode.trim() || !zName.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      await apiClient.addZone(activeMine.id, {
        code: zCode.trim().toUpperCase(),
        name: zName.trim(),
        zoneType: zType,
        benchLevel: zBench,
        materialType: zMat,
        position: { x: 4.5, y: 0.2, z: 11.5 },
        lat: activeMine.lat + 0.0015,
        lng: activeMine.lng + 0.0012,
        radiusM: 95,
      });
      setZCode('');
      setZName('');
      await onRefreshAll();
      setFeedback({ kind: 'ok', msg: `Created ${zType} zone ${zCode.toUpperCase()}.` });
    } catch (err) {
      setFeedback({ kind: 'err', msg: err instanceof Error ? err.message : 'Could not create zone.' });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleZone = async (z: ConfiguredZone) => {
    if (!canEdit) return;
    await apiClient.updateZone(activeMine.id, z.id, {
      active: !z.active,
      zoneStatus: z.active ? 'Blasting Hold' : 'Active',
    });
    await onRefreshAll();
  };

  const handleCreateMine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMineName.trim() || !newMineLoc.trim()) return;
    setBusy(true);
    try {
      const created = await apiClient.createMine({
        name: newMineName.trim(),
        location: newMineLoc.trim(),
        materials: ['Limestone', 'Overburden', 'Iron Ore', 'Coal'],
      });
      setNewMineName('');
      setNewMineLoc('');
      setShowNewMine(false);
      await onRefreshAll();
      onSelectMine(created.id);
    } catch (err) {
      setFeedback({ kind: 'err', msg: err instanceof Error ? err.message : 'Failed to create mine.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Mine Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-white">
            Dynamic Mine &amp; Fleet Configuration
          </h2>
          <p className="text-xs text-slate-400">
            Configure mine identity, materials, equipment counts, loading/dumping points, and restricted geofence zones. Changes synchronize live with KPIs and the 3D open-pit visualization.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={activeMine.id}
            onChange={(e) => onSelectMine(e.target.value)}
            className="rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
          >
            {mines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} — {m.name}
              </option>
            ))}
          </select>
          {canCreateMine && (
            <button
              onClick={() => setShowNewMine((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
            >
              <Plus className="h-3.5 w-3.5" /> New Mine
            </button>
          )}
        </div>
      </div>

      {!canEdit && (
        <div className="rounded-md border border-[#263040] bg-[#12171F] px-3.5 py-2.5 text-xs text-slate-400">
          Signed in as <span className="text-slate-200 font-medium">{userRole}</span> — Read-only fleet view. Super Admin, Mine Manager, or Mining Engineer permissions are required to modify fleet configurations.
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-md border px-3.5 py-2.5 text-xs ${
            feedback.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {showNewMine && canCreateMine && (
        <form
          onSubmit={handleCreateMine}
          className="rounded-lg border border-amber-500/35 bg-[#12171F] p-4 grid grid-cols-1 md:grid-cols-3 gap-3 items-end"
        >
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">New Mine Name</label>
            <input
              type="text"
              required
              value={newMineName}
              onChange={(e) => setNewMineName(e.target.value)}
              placeholder="e.g. Korba Open-Cast Coal Block B"
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-xs text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">Location / Belt</label>
            <input
              type="text"
              required
              value={newMineLoc}
              onChange={(e) => setNewMineLoc(e.target.value)}
              placeholder="e.g. Chhattisgarh, India"
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            Create Mine Site
          </button>
        </form>
      )}

      {/* Bulk Fleet Scale & Mine Identity Card */}
      <div className="rounded-lg border border-[#263040] bg-[#12171F] p-5">
        <div className="flex items-center justify-between border-b border-[#263040] pb-3 mb-4">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-amber-400" />
            <h3 className="font-display text-sm font-semibold text-white">
              Mine Profile &amp; Dynamic Fleet Scale
            </h3>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            Active Total: {equipment.length} Units · {zones.length} Zones
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">Mine Name</label>
            <input
              type="text"
              disabled={!canEdit}
              value={mineName}
              onChange={(e) => setMineName(e.target.value)}
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-xs text-white disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">Mine Location</label>
            <input
              type="text"
              disabled={!canEdit}
              value={mineLocation}
              onChange={(e) => setMineLocation(e.target.value)}
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-xs text-white disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-400 mb-1">
              Active Material Streams (Comma-Separated)
            </label>
            <input
              type="text"
              disabled={!canEdit}
              value={materialsText}
              onChange={(e) => setMaterialsText(e.target.value)}
              placeholder="Limestone, Overburden, Iron Ore, Coal"
              className="w-full rounded border border-[#263040] bg-[#0A0D12] px-3 py-1.5 text-xs text-white disabled:opacity-60"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            { label: 'Dump Trucks', val: truckCount, set: setTruckCount, min: 0, max: 35 },
            { label: 'Excavators', val: excavatorCount, set: setExcavatorCount, min: 0, max: 10 },
            { label: 'Wheel Loaders', val: loaderCount, set: setLoaderCount, min: 0, max: 8 },
            { label: 'Track Dozers', val: dozerCount, set: setDozerCount, min: 0, max: 8 },
            { label: 'Crushers', val: crusherCount, set: setCrusherCount, min: 1, max: 4 },
          ].map((item) => (
            <div key={item.label} className="rounded-md border border-[#263040] bg-[#0A0D12] p-3">
              <div className="text-[11px] text-slate-400">{item.label}</div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <input
                  type="number"
                  min={item.min}
                  max={item.max}
                  disabled={!canEdit}
                  value={item.val}
                  onChange={(e) => item.set(Math.max(item.min, Math.min(item.max, Number(e.target.value) || 0)))}
                  className="w-20 rounded border border-[#263040] bg-[#12171F] px-2 py-1 font-mono text-sm font-semibold text-amber-400 tabular-nums focus:border-amber-500 focus:outline-none disabled:opacity-60"
                />
                <span className="font-mono text-[10px] text-slate-500">
                  {item.min}–{item.max}
                </span>
              </div>
            </div>
          ))}
        </div>

        {canEdit && (
          <div className="mt-4 flex justify-end">
            <button
              onClick={handleBulkSync}
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {busy ? 'Synchronizing Fleet...' : 'Apply & Synchronize Fleet'}
            </button>
          </div>
        )}
      </div>

      {/* Equipment Registry & Add Unit */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#263040] px-4 py-3">
            <div className="flex items-center gap-2">
              <Truck className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">Configured Fleet Equipment</h3>
            </div>
            <span className="font-mono text-[11px] text-slate-400">{equipment.length} registered</span>
          </div>
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#19202B] text-[11px] uppercase tracking-wider text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-3.5 py-2.5">Code</th>
                  <th className="px-3.5 py-2.5">Category</th>
                  <th className="px-3.5 py-2.5">Model</th>
                  <th className="px-3.5 py-2.5">Material</th>
                  <th className="px-3.5 py-2.5">Capacity</th>
                  <th className="px-3.5 py-2.5">RFID UID</th>
                  <th className="px-3.5 py-2.5">State</th>
                  {canEdit && <th className="px-3.5 py-2.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {equipment.map((eq) => (
                  <tr key={eq.id} className="hover:bg-[#19202B]/60">
                    <td className="px-3.5 py-2 font-mono font-semibold text-white">{eq.code}</td>
                    <td className="px-3.5 py-2 text-slate-300">{eq.category}</td>
                    <td className="px-3.5 py-2 text-slate-400">{eq.model}</td>
                    <td className="px-3.5 py-2 text-slate-300">{eq.materialType}</td>
                    <td className="px-3.5 py-2 font-mono tabular-nums text-slate-300">
                      {eq.capacityTonnes > 0 ? `${eq.capacityTonnes} ${eq.category === 'Crusher' ? 't/hr' : 't'}` : '—'}
                    </td>
                    <td className="px-3.5 py-2 font-mono text-[11px] text-slate-400">{eq.rfidTagUid || '—'}</td>
                    <td className="px-3.5 py-2">
                      <span className={eq.active ? 'text-emerald-400 font-medium' : 'text-amber-400'}>
                        {eq.active ? 'Active' : eq.operationalStatus}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="px-3.5 py-2 text-right space-x-2 whitespace-nowrap">
                        <button
                          onClick={() => handleToggleEquipment(eq)}
                          className="text-[11px] text-amber-400 hover:underline"
                        >
                          {eq.active ? 'Hold' : 'Activate'}
                        </button>
                        {canCreateMine && (
                          <button
                            onClick={() => handleDeleteEquipment(eq)}
                            title="Delete equipment"
                            className="inline-flex text-slate-500 hover:text-red-400 align-middle"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Add Individual Equipment Form */}
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <h3 className="font-display text-sm font-semibold text-white border-b border-[#263040] pb-2.5 mb-3">
            Add Individual Equipment
          </h3>
          <form onSubmit={handleAddEquipment} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Unit Code</label>
                <input
                  type="text"
                  required
                  disabled={!canEdit}
                  value={eqCode}
                  onChange={(e) => setEqCode(e.target.value)}
                  placeholder="DT-115"
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Category</label>
                <select
                  disabled={!canEdit}
                  value={eqCategory}
                  onChange={(e) => setEqCategory(e.target.value as EquipmentCategory)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                >
                  <option value="Dump Truck">Dump Truck</option>
                  <option value="Excavator">Excavator</option>
                  <option value="Loader">Loader</option>
                  <option value="Dozer">Dozer</option>
                  <option value="Crusher">Crusher</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Model Specification</label>
              <input
                type="text"
                disabled={!canEdit}
                value={eqModel}
                onChange={(e) => setEqModel(e.target.value)}
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Material</label>
                <select
                  disabled={!canEdit}
                  value={eqMaterial}
                  onChange={(e) => setEqMaterial(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                >
                  {activeMine.materials.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Capacity (t or t/hr)</label>
                <input
                  type="number"
                  disabled={!canEdit}
                  value={eqCap}
                  onChange={(e) => setEqCap(Number(e.target.value))}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">RFID Tag UID (Optional)</label>
              <input
                type="text"
                disabled={!canEdit}
                value={eqRfid}
                onChange={(e) => setEqRfid(e.target.value)}
                placeholder="E2:80:11:60:01:15"
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
              />
            </div>
            <button
              type="submit"
              disabled={!canEdit || busy}
              className="w-full rounded-md border border-amber-500/40 bg-amber-500/15 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
            >
              Add Unit to Fleet
            </button>
          </form>
        </div>
      </div>

      {/* Zones Configuration (Loading, Dumping, Crusher, Restricted Geofences) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#263040] px-4 py-3">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">
                Software-Defined Loading, Dumping, Crusher &amp; Restricted Zones
              </h3>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase tracking-wider text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-3.5 py-2.5">Code</th>
                  <th className="px-3.5 py-2.5">Name</th>
                  <th className="px-3.5 py-2.5">Type</th>
                  <th className="px-3.5 py-2.5">Bench</th>
                  <th className="px-3.5 py-2.5">Material</th>
                  <th className="px-3.5 py-2.5">Geofence</th>
                  <th className="px-3.5 py-2.5">Status</th>
                  {canEdit && <th className="px-3.5 py-2.5 text-right">Control</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {zones.map((z) => (
                  <tr key={z.id} className="hover:bg-[#19202B]/60">
                    <td className="px-3.5 py-2 font-mono font-semibold text-white">{z.code}</td>
                    <td className="px-3.5 py-2 text-slate-300">{z.name}</td>
                    <td className="px-3.5 py-2">
                      <span
                        className={
                          z.zoneType === 'Restricted'
                            ? 'text-red-400 font-medium'
                            : z.zoneType === 'Crusher'
                            ? 'text-sky-400 font-medium'
                            : 'text-slate-300'
                        }
                      >
                        {z.zoneType}
                      </span>
                    </td>
                    <td className="px-3.5 py-2 text-slate-400">{z.benchLevel}</td>
                    <td className="px-3.5 py-2 text-slate-300">{z.materialType}</td>
                    <td className="px-3.5 py-2 font-mono tabular-nums text-slate-400">{z.radiusM} m</td>
                    <td className="px-3.5 py-2">
                      <span className={z.active ? 'text-emerald-400' : 'text-red-400'}>{z.zoneStatus}</span>
                    </td>
                    {canEdit && (
                      <td className="px-3.5 py-2 text-right">
                        <button
                          onClick={() => handleToggleZone(z)}
                          className="text-[11px] text-amber-400 hover:underline"
                        >
                          {z.active ? 'Blasting Hold' : 'Set Active'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
          <div className="flex items-center gap-2 border-b border-[#263040] pb-2.5 mb-3">
            <Layers className="h-4 w-4 text-amber-400" />
            <h3 className="font-display text-sm font-semibold text-white">Add Operational Zone</h3>
          </div>
          <form onSubmit={handleAddZone} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Zone Code</label>
                <input
                  type="text"
                  required
                  disabled={!canEdit}
                  value={zCode}
                  onChange={(e) => setZCode(e.target.value)}
                  placeholder="LZ-05"
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Zone Type</label>
                <select
                  disabled={!canEdit}
                  value={zType}
                  onChange={(e) => setZType(e.target.value as ConfiguredZone['zoneType'])}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                >
                  <option value="Loading">Loading</option>
                  <option value="Dumping">Dumping</option>
                  <option value="Crusher">Crusher</option>
                  <option value="Restricted">Restricted</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Zone Name</label>
              <input
                type="text"
                required
                disabled={!canEdit}
                value={zName}
                onChange={(e) => setZName(e.target.value)}
                placeholder="North Coal Seam Face B2"
                className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Bench Level</label>
                <select
                  disabled={!canEdit}
                  value={zBench}
                  onChange={(e) => setZBench(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                >
                  <option value="Surface">Surface</option>
                  <option value="Bench B1">Bench B1</option>
                  <option value="Bench B2">Bench B2</option>
                  <option value="Bench B3">Bench B3</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Material</label>
                <select
                  disabled={!canEdit}
                  value={zMat}
                  onChange={(e) => setZMat(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                >
                  {activeMine.materials.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button
              type="submit"
              disabled={!canEdit || busy}
              className="w-full rounded-md border border-amber-500/40 bg-amber-500/15 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
            >
              Register Zone &amp; Geofence
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
