import React, { useEffect, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  CheckCircle2,
  Copy,
  HardHat,
  KeyRound,
  Lock,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { apiClient, setAuthToken } from '../../api/client';
import type { PublicUser, UserRole } from '../../engine/types';
import { auth, googleProvider } from '../../lib/firebase';

interface AuthScreenProps {
  onAuthenticated: (user: PublicUser) => void;
}

const SELF_REG_ROLES: UserRole[] = [
  'Mine Manager',
  'Assistant Manager',
  'Mining Engineer',
  'Supervisor',
  'Operator',
  'Viewer',
];

type AuthTab = 'login' | 'register' | 'forgot' | 'owner-recovery';

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [requiresBootstrap, setRequiresBootstrap] = useState(false);
  const [hasSetupSecret, setHasSetupSecret] = useState(false);
  const [hasSmtp, setHasSmtp] = useState(false);
  const [tab, setTab] = useState<AuthTab>('login');

  // Form fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [fullName, setFullName] = useState('');
  const [designation, setDesignation] = useState('');
  const [department, setDepartment] = useState('Mine Operations');
  const [role, setRole] = useState<UserRole>('Mining Engineer');
  const [setupSecret, setSetupSecret] = useState('');

  // Forgot Password / Owner Recovery fields
  const [resetRequested, setResetRequested] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [ownerVerificationKey, setOwnerVerificationKey] = useState('');

  // One-time Primary Owner Recovery Key handoff screen
  const [issuedRecoveryKey, setIssuedRecoveryKey] = useState<string | null>(null);
  const [pendingOwnerUser, setPendingOwnerUser] = useState<PublicUser | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .getBootstrapStatus()
      .then((res) => {
        if (!active) return;
        setRequiresBootstrap(res.requiresBootstrap);
        setHasSetupSecret(res.hasSetupSecret);
        setHasSmtp(res.hasSmtp);
        if (res.requiresBootstrap) {
          setFullName('Primary Mine Owner');
          setDesignation('Primary Super Admin');
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to reach StrataOps server.');
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCopyRecoveryKey = async () => {
    if (!issuedRecoveryKey) return;
    try {
      await navigator.clipboard.writeText(issuedRecoveryKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const idToken = await cred.user.getIdToken();
      const res = await apiClient.firebaseLogin(idToken, rememberMe);
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    setSubmitting(true);

    try {
      if (requiresBootstrap) {
        const res = await apiClient.bootstrapAdmin({
          email,
          password,
          fullName,
          designation,
          department,
          setupSecret: hasSetupSecret ? setupSecret : undefined,
        });
        setAuthToken(res.token);
        setIssuedRecoveryKey(res.ownerRecoveryKey);
        setPendingOwnerUser(res.user);
        return;
      }

      if (tab === 'login') {
        const res = await apiClient.login(email, password, rememberMe);
        setAuthToken(res.token);
        onAuthenticated(res.user);
        return;
      }

      if (tab === 'register') {
        const res = await apiClient.register({
          email,
          password,
          fullName,
          designation: designation || role,
          department,
          role,
          rememberMe,
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
        return;
      }

      if (tab === 'forgot') {
        if (!resetRequested && !resetCode.trim()) {
          const res = await apiClient.forgotPassword(email);
          setResetRequested(true);
          setInfoMsg(res.message);
        } else {
          const res = await apiClient.resetPassword({
            email,
            resetCode,
            newPassword,
          });
          setInfoMsg(res.message);
          setResetCode('');
          setNewPassword('');
          setResetRequested(false);
          setTab('login');
        }
        return;
      }

      if (tab === 'owner-recovery') {
        const res = await apiClient.primaryOwnerRecovery({
          email,
          verificationKey: ownerVerificationKey,
          newPassword,
        });
        setIssuedRecoveryKey(res.nextOwnerRecoveryKey);
        setPendingOwnerUser(null);
        setInfoMsg(res.message);
        setOwnerVerificationKey('');
        setNewPassword('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  // Show mandatory one-time Owner Recovery Key handoff after bootstrap or recovery
  if (issuedRecoveryKey) {
    return (
      <div className="min-h-screen bg-[#0A0D12] text-[#EEF2F6] flex flex-col justify-center items-center px-4 py-10">
        <div className="w-full max-w-lg rounded-lg border border-amber-500/40 bg-[#12171F] p-6 space-y-5">
          <div className="flex items-center gap-3 border-b border-[#263040] pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-500/15 text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-base font-semibold text-white">
                {pendingOwnerUser
                  ? 'Primary Super Admin Permanently Locked'
                  : 'Primary Owner Password Restored'}
              </h1>
              <p className="text-xs text-slate-400">
                Save this one-time Owner Recovery Key now — it is stored hashed and will not be shown again.
              </p>
            </div>
          </div>

          <div className="rounded-md border border-amber-500/40 bg-[#0A0D12] p-4 space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-amber-400">
              One-Time Primary Owner Recovery Key
            </div>
            <div className="flex items-center justify-between gap-2">
              <code className="font-mono text-base font-bold tracking-wider text-white break-all">
                {issuedRecoveryKey}
              </code>
              <button
                type="button"
                onClick={handleCopyRecoveryKey}
                className="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 shrink-0"
              >
                <Copy className="h-3.5 w-3.5" />
                {copiedKey ? 'Copied' : 'Copy Key'}
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed">
            No subsequent user or secondary administrator can alter, delete, or claim Primary Super Admin ownership. Keep this key offline for Owner Verification Recovery.
          </p>

          <button
            type="button"
            onClick={() => {
              const owner = pendingOwnerUser;
              setIssuedRecoveryKey(null);
              setPendingOwnerUser(null);
              if (owner) {
                onAuthenticated(owner);
              } else {
                setTab('login');
              }
            }}
            className="w-full rounded-md bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400"
          >
            {pendingOwnerUser ? 'I Have Saved My Key — Enter StrataOps' : 'Return to Sign In'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0D12] text-[#EEF2F6] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md rounded-lg border border-[#263040] bg-[#12171F] p-6 sm:p-7">
        {/* Brand Header */}
        <div className="flex items-center gap-3 border-b border-[#263040] pb-5">
          <div className="flex h-10 w-10 items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/15 text-amber-400">
            <HardHat className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-semibold tracking-tight text-white">
              StrataOps Fleet Intelligence
            </h1>
            <p className="text-xs text-slate-400">
              Open-Cast Mine Topography, Geospatial &amp; Live ESP32 Telemetry
            </p>
          </div>
        </div>

        {loadingStatus ? (
          <div className="py-12 text-center text-xs text-slate-400">
            Loading workspace security status...
          </div>
        ) : (
          <>
            {requiresBootstrap ? (
              <div className="mt-5 rounded-md border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                <div className="flex items-center gap-2 font-semibold text-amber-300">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  Protected First-Time Primary Super Admin Setup
                </div>
                <p className="mt-1 text-slate-300 leading-relaxed">
                  Establish the project owner&apos;s <span className="font-semibold text-white">Primary Super Admin</span> account. Once created, ownership is permanently locked and cannot be transferred or claimed by public sign-ups.
                </p>
              </div>
            ) : (
              <div className="mt-5 grid grid-cols-2 gap-1 rounded-md border border-[#263040] bg-[#0A0D12] p-1">
                <button
                  type="button"
                  onClick={() => {
                    setTab('login');
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded py-2 text-xs font-medium transition-colors ${
                    tab === 'login'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('register');
                    setError(null);
                    setInfoMsg(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded py-2 text-xs font-medium transition-colors ${
                    tab === 'register'
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Create Account
                </button>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
              {tab === 'forgot' && !requiresBootstrap && (
                <div className="rounded-md border border-sky-500/35 bg-sky-500/10 p-3 text-xs text-sky-200">
                  <div className="font-semibold text-sky-300">Account Password Recovery</div>
                  <p className="mt-1 text-slate-300">
                    {hasSmtp
                      ? 'Enter your registered email to receive a one-time reset code via email, or enter a reset code issued by your Primary Super Admin.'
                      : 'Request a one-time fallback reset code from your Primary Super Admin, then enter it below to set a new password.'}
                  </p>
                </div>
              )}

              {tab === 'owner-recovery' && !requiresBootstrap && (
                <div className="rounded-md border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                    <ShieldAlert className="h-4 w-4" />
                    Primary Super Admin Owner Verification Recovery
                  </div>
                  <p className="mt-1 text-slate-300">
                    Verify project ownership using your one-time Owner Recovery Key or deployment recovery secret.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                  Work Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="engineer@bharathicement.com"
                  className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                />
              </div>

              {(requiresBootstrap || tab === 'login' || tab === 'register') && (
                <div>
                  <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                    Password {requiresBootstrap || tab === 'register' ? '(Min. 8 chars)' : ''}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                  />
                </div>
              )}

              {(requiresBootstrap || tab === 'register') && (
                <>
                  <div>
                    <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="R. Sharma"
                      className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                        Designation
                      </label>
                      <input
                        type="text"
                        required
                        value={designation}
                        onChange={(e) => setDesignation(e.target.value)}
                        placeholder="Shift Supervisor"
                        className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                        Department
                      </label>
                      <input
                        type="text"
                        required
                        value={department}
                        onChange={(e) => setDepartment(e.target.value)}
                        placeholder="Mine Operations"
                        className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              {!requiresBootstrap && tab === 'register' && (
                <div>
                  <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                    Operational Role
                  </label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as UserRole)}
                    className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                  >
                    {SELF_REG_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {requiresBootstrap && hasSetupSecret && (
                <div>
                  <label className="block text-[11px] font-medium uppercase tracking-wider text-amber-400 mb-1">
                    Primary Setup Secret
                  </label>
                  <input
                    type="password"
                    required
                    value={setupSecret}
                    onChange={(e) => setSetupSecret(e.target.value)}
                    placeholder="Enter deployment setup secret"
                    className="w-full rounded-md border border-amber-500/40 bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-400 focus:outline-none"
                  />
                </div>
              )}

              {!requiresBootstrap && tab === 'forgot' && (
                <>
                  <div>
                    <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                      One-Time Reset Code {resetRequested ? '(Required)' : '(Leave blank to request code)'}
                    </label>
                    <input
                      type="text"
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value)}
                      placeholder="RST-XXXX-XXXX-XXXX"
                      className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  {(resetRequested || resetCode.trim().length > 0) && (
                    <div>
                      <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                        New Password (Min. 8 chars)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="••••••••••••"
                        className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  )}
                </>
              )}

              {!requiresBootstrap && tab === 'owner-recovery' && (
                <>
                  <div>
                    <label className="block text-[11px] font-medium uppercase tracking-wider text-amber-400 mb-1">
                      Owner Recovery Key or Deployment Recovery Secret
                    </label>
                    <input
                      type="password"
                      required
                      value={ownerVerificationKey}
                      onChange={(e) => setOwnerVerificationKey(e.target.value)}
                      placeholder="SOPS-OWNER-XXXX-XXXX-XXXX"
                      className="w-full rounded-md border border-amber-500/40 bg-[#0A0D12] px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium uppercase tracking-wider text-slate-400 mb-1">
                      New Primary Owner Password (Min. 8 chars)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="••••••••••••"
                      className="w-full rounded-md border border-[#263040] bg-[#0A0D12] px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </>
              )}

              {!requiresBootstrap && (tab === 'login' || tab === 'register') && (
                <div className="flex items-center justify-between pt-0.5 text-xs">
                  <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="rounded border-[#263040] bg-[#0A0D12] accent-amber-500"
                    />
                    Remember me (30 days)
                  </label>
                  {tab === 'login' && (
                    <button
                      type="button"
                      onClick={() => {
                        setTab('forgot');
                        setError(null);
                        setInfoMsg(null);
                      }}
                      className="text-amber-400 hover:text-amber-300 hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
              )}

              {infoMsg && (
                <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                  {infoMsg}
                </div>
              )}

              {error && (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-60"
              >
                <Lock className="h-4 w-4" />
                {submitting
                  ? 'Processing...'
                  : requiresBootstrap
                  ? 'Establish Primary Super Admin'
                  : tab === 'login'
                  ? 'Sign In to StrataOps'
                  : tab === 'register'
                  ? 'Create Account & Sign In'
                  : tab === 'forgot'
                  ? resetRequested || resetCode.trim()
                    ? 'Update Password'
                    : 'Request Reset Code'
                  : 'Verify Owner & Reset Password'}
              </button>

              {!requiresBootstrap && tab === 'login' && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleGoogleSignIn()}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-[#263040] bg-[#19202B] px-4 py-2 text-xs font-medium text-slate-200 hover:bg-[#222B3A] disabled:opacity-60"
                >
                  Continue with Google Sign-In
                </button>
              )}
            </form>

            {!requiresBootstrap && (
              <div className="mt-4 pt-3.5 border-t border-[#263040] flex items-center justify-between text-[11px] text-slate-400">
                {tab === 'forgot' || tab === 'owner-recovery' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('login');
                      setError(null);
                      setInfoMsg(null);
                    }}
                    className="text-amber-400 hover:underline"
                  >
                    &larr; Back to Sign In
                  </button>
                ) : (
                  <span>Role-Based Access Control</span>
                )}
                {tab !== 'owner-recovery' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('owner-recovery');
                      setError(null);
                      setInfoMsg(null);
                    }}
                    className="text-slate-400 hover:text-amber-300 hover:underline"
                  >
                    Primary Owner Recovery
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
