import crypto from 'crypto';
import { and, eq } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import { db, iotDevices, sessions, users } from '../src/db/index.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';

export const USER_ROLES = [
  'Super Admin',
  'Mine Manager',
  'Assistant Manager',
  'Mining Engineer',
  'Supervisor',
  'Operator',
  'Viewer',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const SESSION_COOKIE_NAME = 'strataops_session';
export const STANDARD_SESSION_MS = 1000 * 60 * 60 * 12; // 12 hours
export const REMEMBER_ME_SESSION_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  designation: string;
  department: string;
  role: UserRole;
  isPrimarySuperAdmin: boolean;
  assignedMines: string[];
  active: boolean;
  lastLoginAt: string | null;
  lastLogoutAt: string | null;
  createdAt: string;
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  sessionId?: string;
  sessionToken?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, keyHex] = parts;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/**
 * Deterministic SHA-256 hash for high-entropy bearer/cookie/device/recovery tokens.
 * Raw tokens are NEVER stored in PostgreSQL or written to activity logs.
 */
export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateHumanCode(prefix: string): string {
  const raw = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `${prefix}-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function generateDeviceApiToken(): { rawToken: string; tokenHash: string; tokenPrefix: string } {
  const rawToken = `sops_dev_${crypto.randomBytes(24).toString('hex')}`;
  return {
    rawToken,
    tokenHash: hashToken(rawToken),
    tokenPrefix: `${rawToken.slice(0, 14)}...`,
  };
}

export function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  let assignedMines: string[] = ['MINE-BCCPL', 'MINE-01'];
  try {
    const parsed = JSON.parse(row.assignedMinesJson);
    if (Array.isArray(parsed)) assignedMines = parsed.map(String);
  } catch {
    assignedMines = ['MINE-BCCPL', 'MINE-01'];
  }
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    designation: row.designation,
    department: row.department,
    role: (USER_ROLES.includes(row.role as UserRole) ? row.role : 'Viewer') as UserRole,
    isPrimarySuperAdmin: Boolean(row.isPrimarySuperAdmin),
    assignedMines,
    active: Boolean(row.active),
    lastLoginAt: row.lastLoginAt,
    lastLogoutAt: row.lastLogoutAt,
    createdAt: row.createdAt,
  };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket?.remoteAddress || 'Unknown').slice(0, 64);
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return proto.includes('https');
}

export function setSessionCookie(
  req: Request,
  res: Response,
  rawToken: string,
  rememberMe: boolean
): void {
  const secure = isHttpsRequest(req);
  const maxAgeSec = Math.floor((rememberMe ? REMEMBER_ME_SESSION_MS : STANDARD_SESSION_MS) / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export async function createSession(params: {
  userId: string;
  rememberMe: boolean;
  userAgent: string;
  ipAddress: string;
}): Promise<{ id: string; token: string; expiresAt: string; rememberMe: boolean }> {
  const id = `SES-${crypto.randomUUID().slice(0, 10).toUpperCase()}`;
  const token = generateOpaqueToken(32);
  const tokenHash = hashToken(token);
  const now = Date.now();
  const ttl = params.rememberMe ? REMEMBER_ME_SESSION_MS : STANDARD_SESSION_MS;
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + ttl).toISOString();

  await db.insert(sessions).values({
    id,
    tokenHash,
    userId: params.userId,
    rememberMe: params.rememberMe,
    status: 'Active',
    userAgent: params.userAgent.slice(0, 180) || 'Unknown',
    ipAddress: params.ipAddress.slice(0, 64) || 'Unknown',
    lastSeenAt: nowIso,
    expiresAt,
    revokedAt: null,
    createdAt: nowIso,
  });

  return { id, token, expiresAt, rememberMe: params.rememberMe };
}

export async function revokeSessionByToken(rawToken: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .update(sessions)
    .set({ status: 'Revoked', revokedAt: nowIso })
    .where(eq(sessions.tokenHash, hashToken(rawToken)));
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await db
    .update(sessions)
    .set({ status: 'Revoked', revokedAt: nowIso })
    .where(and(eq(sessions.userId, userId), eq(sessions.status, 'Active')));
}

export function extractSessionToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const t = header.slice(7).trim();
    if (t) return t;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  return undefined;
}

export async function resolveSessionUser(
  rawToken: string | undefined
): Promise<{ user: PublicUser; sessionId: string } | null> {
  if (!rawToken || rawToken.length < 20) return null;
  const hashed = hashToken(rawToken);
  const rows = await db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, hashed))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.session.status !== 'Active') return null;

  if (new Date(row.session.expiresAt).getTime() < Date.now()) {
    await db
      .update(sessions)
      .set({ status: 'Expired' })
      .where(eq(sessions.id, row.session.id));
    return null;
  }

  if (!row.user.active) return null;

  // Throttle last_seen_at writes to at most once every 60s
  const lastSeenMs = new Date(row.session.lastSeenAt).getTime();
  if (Date.now() - lastSeenMs > 60_000) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date().toISOString() })
      .where(eq(sessions.id, row.session.id));
  }

  return { user: toPublicUser(row.user), sessionId: row.session.id };
}

/**
 * CSRF defense-in-depth for cookie-authenticated state-changing endpoints.
 * Requires matching Origin/Host OR custom X-Requested-With header (or Authorization Bearer).
 */
export function enforceCsrfGuard(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  // ESP32 ingestion uses per-device API token header, not browser cookies
  if (req.path === '/api/iot/ingest') {
    next();
    return;
  }
  const cookies = parseCookies(req.headers.cookie);
  const hasSessionCookie = Boolean(cookies[SESSION_COOKIE_NAME]);
  if (!hasSessionCookie) {
    next();
    return;
  }
  if (req.headers['x-requested-with'] === 'StrataOps') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // fall through to reject
    }
  }
  res.status(403).json({ error: 'CSRF validation failed for cross-origin request.' });
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractSessionToken(req);
    const resolved = await resolveSessionUser(token);
    if (!resolved) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    req.user = resolved.user;
    req.sessionId = resolved.sessionId;
    req.sessionToken = token;
    next();
  } catch (err) {
    console.error('[Auth] Session validation error:', err);
    res.status(500).json({ error: 'Unable to validate session right now.' });
  }
}

export function requireRoles(allowedRoles: readonly UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
      });
      return;
    }
    next();
  };
}

/**
 * STRICT EXCLUSIVE GUARD:
 * Only the single Primary Super Admin (isPrimarySuperAdmin === true) may pass.
 * Secondary Super Admins, Mine Managers, Mining Engineers, Supervisors, Operators, and Viewers
 * are strictly rejected with HTTP 403 Forbidden.
 */
export function requirePrimarySuperAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!req.user.isPrimarySuperAdmin) {
    res.status(403).json({
      error:
        'Access denied. This monitoring and governance console is exclusively restricted to the Primary Super Admin.',
    });
    return;
  }
  next();
}

export async function verifyFirebaseIdToken(idToken: string) {
  return adminAuth.verifyIdToken(idToken);
}

/**
 * Verifies a direct ESP32 device request using per-device hashed API tokens
 * (`X-Device-Token` or `Authorization: Bearer <token>`).
 * Rejects unauthorized, unknown, or revoked devices with structured status codes.
 */
export async function authenticateIotDevice(
  req: Request,
  deviceCode: string
): Promise<
  | { ok: true; device: typeof iotDevices.$inferSelect | null }
  | { ok: false; status: number; error: string }
> {
  const headerToken = String(req.headers['x-device-token'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const deviceToken = headerToken || bearerToken;

  if (deviceToken) {
    const tokenHash = hashToken(deviceToken);
    const matches = await db
      .select()
      .from(iotDevices)
      .where(eq(iotDevices.apiTokenHash, tokenHash))
      .limit(1);

    const matched = matches[0];
    if (!matched) {
      return {
        ok: false,
        status: 401,
        error: 'Unauthorized ESP32 device token. Provision a valid device token in IoT Connectivity.',
      };
    }
    if (matched.revoked) {
      return {
        ok: false,
        status: 403,
        error: `Device ${matched.deviceCode} token has been revoked by an administrator.`,
      };
    }
    if (deviceCode && matched.deviceCode.toUpperCase() !== deviceCode.toUpperCase()) {
      return {
        ok: false,
        status: 403,
        error: `Token belongs to device ${matched.deviceCode}, not ${deviceCode}.`,
      };
    }
    return { ok: true, device: matched };
  }

  // Legacy shared key fallback ONLY if STRATAOPS_IOT_API_KEY is explicitly set and matches
  const legacyKey = process.env.STRATAOPS_IOT_API_KEY?.trim();
  const providedLegacy = String(req.headers['x-strataops-key'] || '').trim();
  if (legacyKey && providedLegacy && constantTimeStringEqual(providedLegacy, legacyKey)) {
    if (deviceCode) {
      const rows = await db
        .select()
        .from(iotDevices)
        .where(eq(iotDevices.deviceCode, deviceCode))
        .limit(1);
      if (rows[0]?.revoked) {
        return { ok: false, status: 403, error: `Device ${deviceCode} is revoked.` };
      }
      return { ok: true, device: rows[0] ?? null };
    }
    return { ok: true, device: null };
  }

  return {
    ok: false,
    status: 401,
    error: 'Missing X-Device-Token header. Authenticate every ESP32 node with its unique device API token.',
  };
}
