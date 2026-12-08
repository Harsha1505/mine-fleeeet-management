import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Copy,
  KeyRound,
  Lock,
  MonitorCheck,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiClient } from '../../api/client';
import type {
  ActivityLogRecord,
  FailedLoginRecord,
  MineAccessRecord,
  MineConfig,
  PublicUser,
  SessionMonitorRecord,
  UserRole,
} from '../../engine/types';

interface UserManagementViewProps {
  currentUser: PublicUser;
  mines: MineConfig[];
}

const ALL_ROLES: UserRole[] = [
  'Super Admin',
  'Mine Manager',
  'Assistant Manager',
  'Mining Engineer',
  'Supervisor',
  'Operator',
  'Viewer',
];

type MonitorTab = 'users' | 'sessions' | 'security' | 'audit';

export const UserManagementView: React.FC<UserManagementViewProps> = ({ currentUser, mines }) => {
  const isPrimaryOwner = Boolean(currentUser.isPrimarySuperAdmin);

  const [activeTab, setActiveTab] = useState<MonitorTab>('users');
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [sessions, setSessions] = useState<SessionMonitorRecord[]>([]);
  const [failedLogins, setFailedLogins] = useState<FailedLoginRecord[]>([]);
  const [mineAccesses, setMineAccesses] = useState<MineAccessRecord[]>([]);
  const [logs, setLogs] = useState<ActivityLogRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Issued one-time password reset token banner
  const [issuedReset, setIssuedReset] = useState<{
    userEmail: string;
    resetCode: string;
    expiresAt: string;
  } | null>(null);

  // Create user form
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [designation, setDesignation] = useState('');
  const [department, setDepartment] = useState('Mine Operations');
  const [role, setRole] = useState<UserRole>('Supervisor');

  const loadData = useCallback(async () => {
    if (!isPrimaryOwner) return;
    setLoading(true);
    setError(null);
    try {
      const [uRes, sRes, fRes, mRes, lRes] = await Promise.all([
        apiClient.listUsers(),
        apiClient.listAdminSessions(),
        apiClient.listFailedLogins(),
        apiClient.listMineAccessLogs(),
        apiClient.listActivityLogs(150),
      ]);
      setUsers(uRes.users);
      setSessions(sRes.sessions);
      setFailedLogins(fRes.attempts);
      setMineAccesses(mRes.accesses);
      setLogs(lRes.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load monitoring data.');
    } finally {
      setLoading(false);
    }
  }, [isPrimaryOwner]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPrimaryOwner) return;
    setError(null);
    setMsg(null);
    try {
      await apiClient.createUser({
        email,
        password,
        fullName,
        designation: designation || role,
        department,
        role,
        assignedMines: mines.map((m) => m.id),
      });
      setEmail('');
      setPassword('');
      setFullName('');
      setDesignation('');
      setMsg('Account provisioned cleanly. Primary Super Admin ownership remains exclusively locked.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create user.');
    }
  };

  const handleRoleChange = async (userId: string, nextRole: UserRole) => {
    setError(null);
    try {
      await apiClient.updateUser(userId, { role: nextRole });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed.');
    }
  };

  const handleToggleActive = async (user: PublicUser) => {
    setError(null);
    try {
      await apiClient.updateUser(user.id, { active: !user.active });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update account status.');
    }
  };

  const handleDeleteUser = async (user: PublicUser) => {
    setError(null);
    try {
      await apiClient.deleteUser(user.id);
      setMsg(`Deleted user account ${user.email}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user.');
    }
  };

  const handleIssueResetCode = async (user: PublicUser) => {
    setError(null);
    try {
      const res = await apiClient.generateUserResetCode(user.id);
      setIssuedReset(res);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate reset code.');
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setError(null);
    try {
      await apiClient.revokeAdminSession(sessionId);
      setMsg(`Session ${sessionId} revoked.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke session.');
    }
  };

  // Hard Frontend Access Gate (Backend also strictly enforces HTTP 403)
  if (!isPrimaryOwner) {
    return (
      <div className="rounded-lg border border-rose-500/35 bg-[#12171F] p-8 text-center max-w-xl mx-auto mt-6">
        <Lock className="h-8 w-8 text-rose-400 mx-auto mb-3" />
        <h2 className="font-display text-base font-semibold text-white">
          Exclusive Primary Super Admin Access Only
        </h2>
        <p className="mt-2 text-xs text-slate-400 leading-relaxed">
          User Management, Session Monitoring, Failed Login Records, and Activity Logs are strictly restricted to the single{' '}
          <span className="text-amber-300 font-semibold">Primary Super Admin</span> account. Your account (
          <span className="text-slate-200">{currentUser.role}</span>) cannot view other users&apos; login history or activity trails.
        </p>
      </div>
    );
  }

  const activeSessionCount = sessions.filter((s) => s.effectiveStatus === 'Active').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-amber-400" />
            <h2 className="font-display text-lg font-semibold text-white">
              Primary Super Admin Monitoring &amp; Governance Console
            </h2>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Exclusive project owner visibility over registered personnel, active sessions, failed logins, mine access history, and immutable audit logs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#263040] bg-[#12171F] px-3 py-1.5 text-xs text-slate-300 hover:text-white"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Audit Data
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Registered Users</div>
          <div className="mt-1 font-mono text-2xl font-bold text-white tabular-nums">{users.length}</div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Active Sessions</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-400 tabular-nums">
            {activeSessionCount}
          </div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Failed Logins</div>
          <div className="mt-1 font-mono text-2xl font-bold text-rose-400 tabular-nums">
            {failedLogins.length}
          </div>
        </div>
        <div className="rounded-lg border border-[#263040] bg-[#12171F] p-3.5">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Audit Events</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-400 tabular-nums">{logs.length}</div>
        </div>
      </div>

      {/* Tab Navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-[#263040] pb-2">
        {(
          [
            { id: 'users', label: 'Registered Users & Access', icon: Users },
            { id: 'sessions', label: `Active & Past Sessions (${sessions.length})`, icon: MonitorCheck },
            { id: 'security', label: `Failed Logins & Mine Access`, icon: AlertTriangle },
            { id: 'audit', label: `Immutable Activity Logs (${logs.length})`, icon: Activity },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'border border-[#263040] bg-[#12171F] text-slate-300 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      {msg && (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-300">
          {msg}
        </div>
      )}
      {issuedReset && (
        <div className="rounded-md border border-amber-500/45 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-amber-300">
              One-Time Fallback Password Reset Code for {issuedReset.userEmail}
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-white">{issuedReset.resetCode}</div>
            <div className="text-[11px] text-slate-400">
              Expires at {new Date(issuedReset.expiresAt).toLocaleTimeString()} · Single-use only.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(issuedReset.resetCode)}
            className="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-[#0A0D12] px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
          >
            <Copy className="h-3.5 w-3.5" /> Copy Reset Code
          </button>
        </div>
      )}

      {/* TAB 1: REGISTERED USERS & PROVISIONING */}
      {activeTab === 'users' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <div className="xl:col-span-2 rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
            <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-amber-400" />
                <h3 className="font-display text-sm font-semibold text-white">Registered Personnel</h3>
              </div>
              <span className="font-mono text-[11px] text-slate-400">{users.length} accounts</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                  <tr>
                    <th className="px-4 py-2.5">User &amp; Created</th>
                    <th className="px-4 py-2.5">Designation</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Login / Logout</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2633]">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-[#19202B]/50">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-white">{u.fullName}</span>
                          {u.isPrimarySuperAdmin && (
                            <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 font-mono text-[9px] uppercase text-amber-300">
                              Primary Owner
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-400">{u.email}</div>
                        <div className="text-[10px] text-slate-500">
                          Created: {new Date(u.createdAt).toLocaleDateString()}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="text-slate-200">{u.designation}</div>
                        <div className="text-[11px] text-slate-500">{u.department}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        {u.isPrimarySuperAdmin ? (
                          <span className="font-mono text-[11px] text-amber-300 flex items-center gap-1">
                            <Lock className="h-3 w-3" /> Primary Super Admin
                          </span>
                        ) : (
                          <select
                            value={u.role}
                            onChange={(e) => void handleRoleChange(u.id, e.target.value as UserRole)}
                            className="rounded border border-[#263040] bg-[#0A0D12] px-2 py-1 text-xs text-amber-300"
                          >
                            {ALL_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[10px] text-slate-400">
                        <div>In: {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—'}</div>
                        <div>Out: {u.lastLogoutAt ? new Date(u.lastLogoutAt).toLocaleString() : '—'}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={u.active ? 'text-emerald-400' : 'text-red-400'}>
                          {u.active ? 'Active' : 'Deactivated'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                        {u.isPrimarySuperAdmin ? (
                          <span className="text-[10px] font-mono text-slate-500">Protected</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleIssueResetCode(u)}
                              title="Generate 30-min Fallback Reset Code"
                              className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:underline"
                            >
                              <KeyRound className="h-3 w-3" /> Reset Code
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleActive(u)}
                              className="text-[11px] text-amber-400 hover:underline"
                            >
                              {u.active ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteUser(u)}
                              title="Delete Account"
                              className="text-rose-400 hover:text-rose-300 align-middle"
                            >
                              <Trash2 className="h-3.5 w-3.5 inline" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-lg border border-[#263040] bg-[#12171F] p-4">
            <div className="flex items-center gap-2 border-b border-[#263040] pb-2.5 mb-3">
              <UserPlus className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">Provision Personnel Account</h3>
            </div>
            <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Work Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Initial Password (Min. 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Designation</label>
                  <input
                    type="text"
                    required
                    value={designation}
                    onChange={(e) => setDesignation(e.target.value)}
                    placeholder="Pit Supervisor"
                    className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Department</label>
                  <input
                    type="text"
                    required
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Assigned Role</label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                  className="w-full rounded border border-[#263040] bg-[#0A0D12] px-2.5 py-1.5 text-white"
                >
                  {ALL_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r === 'Super Admin' ? 'Super Admin (Secondary — No Monitoring Access)' : r}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="w-full rounded-md bg-amber-500 py-2 font-semibold text-slate-950 hover:bg-amber-400"
              >
                Provision Account
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: ACTIVE & INACTIVE SESSIONS */}
      {activeTab === 'sessions' && (
        <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">
              Active &amp; Historical User Sessions
            </h3>
            <span className="font-mono text-[11px] text-slate-400">
              {activeSessionCount} active · {sessions.length - activeSessionCount} inactive
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-4 py-2.5">User</th>
                  <th className="px-4 py-2.5">Persistence</th>
                  <th className="px-4 py-2.5">IP / Client</th>
                  <th className="px-4 py-2.5">Created / Last Seen</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-[#19202B]/50">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-white">{s.fullName}</div>
                      <div className="font-mono text-[11px] text-slate-400">{s.userEmail}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-300">
                      {s.rememberMe ? 'Remember Me (30d)' : 'Standard (12h)'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[10px] text-slate-400 max-w-[220px] truncate">
                      <div>{s.ipAddress}</div>
                      <div className="text-slate-500 truncate">{s.userAgent}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[10px] text-slate-400">
                      <div>Start: {new Date(s.createdAt).toLocaleString()}</div>
                      <div>Seen: {new Date(s.lastSeenAt).toLocaleString()}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={
                          s.effectiveStatus === 'Active'
                            ? 'text-emerald-400 font-medium'
                            : s.effectiveStatus === 'Revoked'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }
                      >
                        {s.effectiveStatus}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {s.effectiveStatus === 'Active' && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeSession(s.id)}
                          className="text-[11px] text-rose-400 hover:underline"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: FAILED LOGINS & MINE ACCESS HISTORY */}
      {activeTab === 'security' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
            <div className="border-b border-[#263040] px-4 py-3 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              <h3 className="font-display text-sm font-semibold text-white">Failed Login Attempts</h3>
            </div>
            <div className="max-h-[380px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                  <tr>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Attempted Email</th>
                    <th className="px-3 py-2">Reason</th>
                    <th className="px-3 py-2">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2633]">
                  {failedLogins.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        No failed login attempts recorded.
                      </td>
                    </tr>
                  ) : (
                    failedLogins.map((f) => (
                      <tr key={f.id}>
                        <td className="px-3 py-2 font-mono text-[10px] text-slate-400 whitespace-nowrap">
                          {new Date(f.attemptedAt).toLocaleString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-200">{f.attemptedEmail}</td>
                        <td className="px-3 py-2 text-rose-300">{f.reason}</td>
                        <td className="px-3 py-2 font-mono text-[10px] text-slate-500">{f.ipAddress}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
            <div className="border-b border-[#263040] px-4 py-3 flex items-center gap-2">
              <MonitorCheck className="h-4 w-4 text-sky-400" />
              <h3 className="font-display text-sm font-semibold text-white">Mine &amp; Project Access History</h3>
            </div>
            <div className="max-h-[380px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                  <tr>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">User</th>
                    <th className="px-3 py-2">Mine</th>
                    <th className="px-3 py-2">Module</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2633]">
                  {mineAccesses.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        No mine switch events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    mineAccesses.map((m) => (
                      <tr key={m.id}>
                        <td className="px-3 py-2 font-mono text-[10px] text-slate-400 whitespace-nowrap">
                          {new Date(m.accessedAt).toLocaleString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-200">{m.userEmail}</td>
                        <td className="px-3 py-2 text-amber-300">{m.mineName}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-400">{m.section}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: APPEND-ONLY ACTIVITY AUDIT TRAIL */}
      {activeTab === 'audit' && (
        <div className="rounded-lg border border-[#263040] bg-[#12171F] overflow-hidden">
          <div className="border-b border-[#263040] px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-amber-400" />
              <h3 className="font-display text-sm font-semibold text-white">
                Immutable System Activity &amp; Governance Audit Log
              </h3>
            </div>
            <span className="font-mono text-[10px] uppercase text-slate-400">Append-Only · Read-Only</span>
          </div>
          <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#19202B] text-[11px] uppercase text-slate-400 border-b border-[#263040]">
                <tr>
                  <th className="px-4 py-2">Timestamp</th>
                  <th className="px-4 py-2">User</th>
                  <th className="px-4 py-2">Action</th>
                  <th className="px-4 py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2633]">
                {logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[#19202B]/50">
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(l.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-2">
                      <span className="font-mono text-slate-200">{l.user_email}</span>
                      <span className="ml-1.5 text-[10px] text-slate-500">({l.designation})</span>
                    </td>
                    <td className="px-4 py-2 font-medium text-amber-300 whitespace-nowrap">{l.action}</td>
                    <td className="px-4 py-2 text-slate-400">{l.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
