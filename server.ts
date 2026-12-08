import crypto from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  authenticateIotDevice,
  clearSessionCookie,
  constantTimeStringEqual,
  createSession,
  enforceCsrfGuard,
  extractSessionToken,
  generateDeviceApiToken,
  generateHumanCode,
  getClientIp,
  hashPassword,
  hashToken,
  requireAuth,
  requirePrimarySuperAdmin,
  requireRoles,
  revokeAllUserSessions,
  revokeSessionByToken,
  setSessionCookie,
  toPublicUser,
  USER_ROLES,
  verifyFirebaseIdToken,
  verifyPassword,
  type AuthenticatedRequest,
  type UserRole,
} from './server/auth.ts';
import { getFirmwareTemplate, type FirmwareTemplateType } from './server/esp32Firmware.ts';
import {
  ALLOWED_GEOLOGICAL_CATEGORIES,
  buildDemPyramidFromContours,
  ELEVATION_ELIGIBLE_CATEGORIES,
  ingestAndProcessGeoLayer,
  processGeoTiffDemToLodPyramid,
  solveAffineGcpCalibration,
  SUPPORTED_CRS_CODES,
  type DemManifest,
} from './server/geospatial.ts';
import { computeDeviceStatus, processTelemetryPacket } from './server/iotIngest.ts';
import { isSmtpConfigured, sendPasswordResetEmail } from './server/mailer.ts';
import { getActiveSseClientCount, registerSseClient, removeSseClient } from './server/sse.ts';
import {
  buildMineRawKey,
  deleteStorageKey,
  moveUploadedFileToStorage,
  readBuffer,
  readJson,
  resolveSafeStoragePath,
} from './server/storage.ts';
import {
  activityLogs,
  db,
  equipment,
  failedLoginAttempts,
  feedback,
  geologicalLayers,
  gpsRecords,
  haulRoads,
  iotDevices,
  irDetections,
  mineAccessLogs,
  mines,
  passwordResets,
  payloadRecords,
  rfidEvents,
  rfidTags,
  sensorPackets,
  sessions,
  systemOwnership,
  trips,
  users,
  zones,
} from './src/db/index.ts';
import { ensureDatabaseInitialized, logActivity, UPLOADS_DIR } from './src/db/seed.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_GEO_EXTS = new Set([
  '.tif',
  '.tiff',
  '.kml',
  '.kmz',
  '.zip',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.geojson',
  '.json',
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      const safeExt = ALLOWED_GEO_EXTS.has(ext) ? ext : '.bin';
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: 60 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_GEO_EXTS.has(ext)) {
      cb(new Error(`Unsupported map format: ${ext}`));
      return;
    }
    cb(null, true);
  },
});

function getPublicOrigin(req: express.Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured.startsWith('http')) {
    return configured.replace(/\/$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000');
  return `${proto}://${host}`;
}

async function getPrimaryOwnershipRow() {
  const rows = await db
    .select()
    .from(systemOwnership)
    .where(eq(systemOwnership.id, 'PRIMARY_OWNER'))
    .limit(1);
  return rows[0] ?? null;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Lazy idempotent Cloud SQL mine seeding on API calls (zero startup probes)
  app.use('/api', async (req, res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    try {
      await ensureDatabaseInitialized();
      next();
    } catch (err) {
      console.error('[DB] Initialization error:', err);
      res.status(503).json({ error: 'Database service temporarily unavailable. Please retry.' });
    }
  });

  // CSRF Origin / Custom-Header defense for cookie-authenticated mutations
  app.use('/api', enforceCsrfGuard);

  // ===========================================================================
  // HEALTH
  // ===========================================================================
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'strataops-enterprise',
    });
  });

  // ===========================================================================
  // AUTHENTICATION, HARDENED FIRST-TIME PRIMARY SUPER ADMIN SETUP & RECOVERY
  // ===========================================================================
  app.get('/api/auth/bootstrap-status', async (_req, res) => {
    const ownership = await getPrimaryOwnershipRow();
    const userCountRows = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
    const totalUsers = userCountRows[0]?.cnt ?? 0;

    res.json({
      requiresBootstrap: !ownership && totalUsers === 0,
      ownershipLocked: Boolean(ownership?.bootstrapLocked),
      hasSetupSecret: Boolean(
        process.env.STRATAOPS_PRIMARY_SETUP_SECRET?.trim() ||
          process.env.STRATAOPS_ADMIN_PASSCODE?.trim()
      ),
      hasSmtp: isSmtpConfigured(),
      roles: USER_ROLES,
    });
  });

  app.post('/api/auth/bootstrap-admin', async (req, res) => {
    const existingOwner = await getPrimaryOwnershipRow();
    const existingUsers = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
    if (existingOwner || (existingUsers[0]?.cnt ?? 0) > 0) {
      res.status(409).json({
        error:
          'Primary Super Admin ownership is permanently locked. Subsequent users cannot claim Primary Super Admin.',
      });
      return;
    }

    const { email, password, fullName, designation, department, setupSecret, bootstrapPasscode } =
      req.body ?? {};

    const requiredSecret =
      process.env.STRATAOPS_PRIMARY_SETUP_SECRET?.trim() ||
      process.env.STRATAOPS_ADMIN_PASSCODE?.trim();
    const providedSecret = String(setupSecret ?? bootstrapPasscode ?? '').trim();

    if (requiredSecret && !constantTimeStringEqual(providedSecret, requiredSecret)) {
      await db.insert(failedLoginAttempts).values({
        id: `FAIL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        attemptedEmail: String(email ?? 'unknown').trim().toLowerCase().slice(0, 120),
        reason: 'Invalid Primary Super Admin initial setup secret',
        ipAddress: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || 'Unknown').slice(0, 180),
        attemptedAt: new Date().toISOString(),
      });
      res.status(403).json({ error: 'Invalid Primary Super Admin setup secret.' });
      return;
    }

    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPass = String(password ?? '');
    if (!cleanEmail || !cleanEmail.includes('@') || cleanPass.length < 8) {
      res.status(400).json({ error: 'Valid email and password (minimum 8 characters) are required.' });
      return;
    }

    const id = `USR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();
    const ownerRecoveryKey = generateHumanCode('SOPS-OWNER');
    const recoveryKeyHash = hashToken(ownerRecoveryKey);

    try {
      await db.transaction(async (tx) => {
        const recheck = await tx
          .select()
          .from(systemOwnership)
          .where(eq(systemOwnership.id, 'PRIMARY_OWNER'))
          .limit(1);
        if (recheck.length > 0) {
          throw new Error('OWNERSHIP_ALREADY_LOCKED');
        }

        await tx.insert(users).values({
          id,
          email: cleanEmail,
          passwordHash: hashPassword(cleanPass),
          fullName: String(fullName || 'Primary Mine Owner').trim().slice(0, 80),
          designation: String(designation || 'Primary Super Admin').trim().slice(0, 80),
          department: String(department || 'Executive Mine Governance').trim().slice(0, 80),
          role: 'Super Admin',
          isPrimarySuperAdmin: true,
          assignedMinesJson: JSON.stringify(['MINE-BCCPL', 'MINE-01']),
          active: true,
          lastLoginAt: now,
          createdAt: now,
        });

        await tx.insert(systemOwnership).values({
          id: 'PRIMARY_OWNER',
          primaryUserId: id,
          establishedAt: now,
          recoveryKeyHash,
          bootstrapLocked: true,
          lastRecoveredAt: null,
        });
      });
    } catch (err: any) {
      if (err?.message === 'OWNERSHIP_ALREADY_LOCKED' || err?.code === '23505') {
        res.status(409).json({
          error: 'Primary Super Admin ownership has already been established and permanently locked.',
        });
        return;
      }
      throw err;
    }

    const session = await createSession({
      userId: id,
      rememberMe: true,
      userAgent: String(req.headers['user-agent'] || 'Unknown'),
      ipAddress: getClientIp(req),
    });

    const createdRows = await db.select().from(users).where(eq(users.id, id)).limit(1);
    const publicUser = toPublicUser(createdRows[0]);

    await logActivity({
      mineId: 'MINE-BCCPL',
      userId: id,
      userEmail: publicUser.email,
      designation: publicUser.designation,
      action: 'Primary Super Admin Established & Locked',
      details: 'First-time Primary Super Admin ownership permanently locked in Cloud SQL.',
    });

    setSessionCookie(req, res, session.token, true);
    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: publicUser,
      ownerRecoveryKey,
    });
  });

  // Public registration can NEVER grant Primary Super Admin or Super Admin privileges
  app.post('/api/auth/register', async (req, res) => {
    const ownership = await getPrimaryOwnershipRow();
    if (!ownership) {
      res.status(403).json({
        error:
          'System initialization pending. The project owner must first establish the Primary Super Admin account.',
      });
      return;
    }

    const { email, password, fullName, designation, department, role, mineId, rememberMe } =
      req.body ?? {};
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPass = String(password ?? '');
    if (!cleanEmail || !cleanEmail.includes('@') || cleanPass.length < 8) {
      res.status(400).json({ error: 'Valid email and password (at least 8 characters) required.' });
      return;
    }

    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, cleanEmail)).limit(1);
    if (existing.length > 0) {
      res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      return;
    }

    const requestedRole = String(role ?? 'Viewer') as UserRole;
    const safeRole: UserRole =
      USER_ROLES.includes(requestedRole) && requestedRole !== 'Super Admin'
        ? requestedRole
        : 'Viewer';

    const id = `USR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();
    const assignedMines = mineId ? [String(mineId)] : ['MINE-BCCPL', 'MINE-01'];

    await db.insert(users).values({
      id,
      email: cleanEmail,
      passwordHash: hashPassword(cleanPass),
      fullName: String(fullName || cleanEmail.split('@')[0]).trim().slice(0, 80),
      designation: String(designation || safeRole).trim().slice(0, 80),
      department: String(department || 'Operations').trim().slice(0, 80),
      role: safeRole,
      isPrimarySuperAdmin: false,
      assignedMinesJson: JSON.stringify(assignedMines),
      active: true,
      lastLoginAt: now,
      createdAt: now,
    });

    const keepSignedIn = Boolean(rememberMe);
    const session = await createSession({
      userId: id,
      rememberMe: keepSignedIn,
      userAgent: String(req.headers['user-agent'] || 'Unknown'),
      ipAddress: getClientIp(req),
    });

    const createdRows = await db.select().from(users).where(eq(users.id, id)).limit(1);
    const publicUser = toPublicUser(createdRows[0]);

    await logActivity({
      mineId: assignedMines[0],
      userId: id,
      userEmail: publicUser.email,
      designation: publicUser.designation,
      action: 'Account Registered & Logged In',
      details: `Registered standard account with role ${safeRole} in ${publicUser.department}.`,
    });

    setSessionCookie(req, res, session.token, keepSignedIn);
    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      rememberMe: keepSignedIn,
      user: publicUser,
    });
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password, rememberMe } = req.body ?? {};
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPass = String(password ?? '');

    if (!cleanEmail || !cleanPass) {
      res.status(400).json({ error: 'Please enter both email and password.' });
      return;
    }

    const rows = await db.select().from(users).where(eq(users.email, cleanEmail)).limit(1);
    const rawUser = rows[0];

    if (!rawUser || !verifyPassword(cleanPass, rawUser.passwordHash)) {
      await db.insert(failedLoginAttempts).values({
        id: `FAIL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        attemptedEmail: cleanEmail.slice(0, 120),
        reason: rawUser ? 'Incorrect password' : 'Unknown account email',
        ipAddress: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || 'Unknown').slice(0, 180),
        attemptedAt: new Date().toISOString(),
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (!rawUser.active) {
      await db.insert(failedLoginAttempts).values({
        id: `FAIL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        attemptedEmail: cleanEmail.slice(0, 120),
        reason: 'Account deactivated',
        ipAddress: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || 'Unknown').slice(0, 180),
        attemptedAt: new Date().toISOString(),
      });
      res.status(403).json({ error: 'This account has been deactivated by the Primary Super Admin.' });
      return;
    }

    const now = new Date().toISOString();
    await db.update(users).set({ lastLoginAt: now }).where(eq(users.id, rawUser.id));

    const keepSignedIn = Boolean(rememberMe);
    const session = await createSession({
      userId: rawUser.id,
      rememberMe: keepSignedIn,
      userAgent: String(req.headers['user-agent'] || 'Unknown'),
      ipAddress: getClientIp(req),
    });

    const updatedUser = toPublicUser({ ...rawUser, lastLoginAt: now });

    await logActivity({
      mineId: updatedUser.assignedMines[0] ?? 'MINE-BCCPL',
      userId: updatedUser.id,
      userEmail: updatedUser.email,
      designation: updatedUser.designation,
      action: 'User Login',
      details: `Authenticated as ${updatedUser.isPrimarySuperAdmin ? 'Primary Super Admin' : updatedUser.role} (Remember Me: ${keepSignedIn ? 'Yes' : 'No'}).`,
    });

    setSessionCookie(req, res, session.token, keepSignedIn);
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      rememberMe: keepSignedIn,
      user: updatedUser,
    });
  });

  // Google Sign-In via Firebase ID Token (matches existing registered email; never elevates to Primary Super Admin)
  app.post('/api/auth/firebase-login', async (req, res) => {
    const { idToken, rememberMe } = req.body ?? {};
    if (!idToken || typeof idToken !== 'string') {
      res.status(400).json({ error: 'Firebase ID token is required.' });
      return;
    }
    try {
      const decoded = await verifyFirebaseIdToken(idToken);
      const email = String(decoded.email || '').trim().toLowerCase();
      if (!email) {
        res.status(400).json({ error: 'Google account has no verified email address.' });
        return;
      }

      const existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
      let userRow = existing[0];
      const now = new Date().toISOString();

      if (!userRow) {
        const ownership = await getPrimaryOwnershipRow();
        if (!ownership) {
          res.status(403).json({
            error: 'Primary Super Admin must complete initial setup before Google Sign-In can register users.',
          });
          return;
        }
        const id = `USR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        await db.insert(users).values({
          id,
          email,
          passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
          fullName: String(decoded.name || email.split('@')[0]).slice(0, 80),
          designation: 'Mining Viewer',
          department: 'Operations',
          role: 'Viewer',
          isPrimarySuperAdmin: false,
          firebaseUid: decoded.uid,
          assignedMinesJson: JSON.stringify(['MINE-BCCPL', 'MINE-01']),
          active: true,
          lastLoginAt: now,
          createdAt: now,
        });
        userRow = (await db.select().from(users).where(eq(users.id, id)).limit(1))[0];
      } else {
        if (!userRow.active) {
          res.status(403).json({ error: 'This account has been deactivated.' });
          return;
        }
        await db
          .update(users)
          .set({ lastLoginAt: now, firebaseUid: decoded.uid })
          .where(eq(users.id, userRow.id));
        userRow = { ...userRow, lastLoginAt: now, firebaseUid: decoded.uid };
      }

      const keepSignedIn = Boolean(rememberMe);
      const session = await createSession({
        userId: userRow.id,
        rememberMe: keepSignedIn,
        userAgent: String(req.headers['user-agent'] || 'Unknown'),
        ipAddress: getClientIp(req),
      });

      const publicUser = toPublicUser(userRow);
      await logActivity({
        mineId: publicUser.assignedMines[0] ?? 'MINE-BCCPL',
        userId: publicUser.id,
        userEmail: publicUser.email,
        designation: publicUser.designation,
        action: 'User Login (Google Sign-In)',
        details: `Authenticated via Firebase Auth as ${publicUser.role}.`,
      });

      setSessionCookie(req, res, session.token, keepSignedIn);
      res.json({
        token: session.token,
        expiresAt: session.expiresAt,
        rememberMe: keepSignedIn,
        user: publicUser,
      });
    } catch (err) {
      console.error('[Auth] Firebase login failed:', err);
      res.status(401).json({ error: 'Invalid or expired Google Sign-In credential.' });
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
    const token = extractSessionToken(req);
    if (token) await revokeSessionByToken(token);
    if (req.user) {
      const now = new Date().toISOString();
      await db.update(users).set({ lastLogoutAt: now }).where(eq(users.id, req.user.id));
      await logActivity({
        mineId: req.user.assignedMines[0] ?? 'MINE-BCCPL',
        userId: req.user.id,
        userEmail: req.user.email,
        designation: req.user.designation,
        action: 'User Logout',
        details: 'Session closed and cookie cleared.',
      });
    }
    clearSessionCookie(req, res);
    res.json({ loggedOut: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // Forgot Password: SMTP email reset if configured, otherwise instructs user to request a one-time reset code from Primary Super Admin
  app.post('/api/auth/forgot-password', async (req, res) => {
    const cleanEmail = String(req.body?.email ?? '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const found = await db.select().from(users).where(eq(users.email, cleanEmail)).limit(1);
    const userRow = found[0];

    if (userRow && userRow.active && !userRow.isPrimarySuperAdmin) {
      if (isSmtpConfigured()) {
        const resetCode = generateHumanCode('RST');
        const now = Date.now();
        const expiresAt = new Date(now + 1000 * 60 * 30).toISOString();

        await db.insert(passwordResets).values({
          id: `PWR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          userId: userRow.id,
          codeHash: hashToken(resetCode),
          deliveryMode: 'smtp',
          expiresAt,
          usedAt: null,
          createdBy: 'self_service_smtp',
          createdAt: new Date(now).toISOString(),
        });

        try {
          await sendPasswordResetEmail({
            toEmail: userRow.email,
            fullName: userRow.fullName,
            resetCode,
            expiresMinutes: 30,
          });
          await logActivity({
            userId: userRow.id,
            userEmail: userRow.email,
            designation: userRow.designation,
            action: 'Password Reset Requested (SMTP)',
            details: 'One-time reset code emailed via SMTP.',
          });
        } catch (err) {
          console.error('[Mailer] SMTP send error:', err);
          res.status(502).json({
            error:
              'Email server could not send the reset code. Ask the Primary Super Admin to generate a one-time fallback reset code.',
          });
          return;
        }
      } else {
        await logActivity({
          userId: userRow.id,
          userEmail: userRow.email,
          designation: userRow.designation,
          action: 'Password Reset Requested (Admin Fallback)',
          details: 'User requested password recovery while SMTP is unconfigured.',
        });
      }
    }

    res.json({
      deliveryMode: isSmtpConfigured() ? 'smtp' : 'admin_fallback',
      message: isSmtpConfigured()
        ? 'If an active account matches that email, a one-time reset code has been sent via email.'
        : 'SMTP email delivery is not configured on this server. Request a one-time reset code from your Primary Super Admin, then enter it below to set a new password.',
    });
  });

  app.post('/api/auth/reset-password', async (req, res) => {
    const cleanEmail = String(req.body?.email ?? '').trim().toLowerCase();
    const resetCode = String(req.body?.resetCode ?? '').trim().toUpperCase();
    const newPassword = String(req.body?.newPassword ?? '');

    if (!cleanEmail || !resetCode || newPassword.length < 8) {
      res.status(400).json({
        error: 'Email, one-time reset code, and new password (minimum 8 characters) are required.',
      });
      return;
    }

    const found = await db.select().from(users).where(eq(users.email, cleanEmail)).limit(1);
    const userRow = found[0];
    if (!userRow || !userRow.active) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }
    if (userRow.isPrimarySuperAdmin) {
      res.status(403).json({
        error: 'Primary Super Admin accounts must use Owner Verification Recovery.',
      });
      return;
    }

    const codeHash = hashToken(resetCode);
    const resetRows = await db
      .select()
      .from(passwordResets)
      .where(and(eq(passwordResets.userId, userRow.id), eq(passwordResets.codeHash, codeHash)))
      .orderBy(desc(passwordResets.createdAt))
      .limit(1);

    const resetRow = resetRows[0];
    if (!resetRow || resetRow.usedAt || new Date(resetRow.expiresAt).getTime() < Date.now()) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    const now = new Date().toISOString();
    await db
      .update(users)
      .set({ passwordHash: hashPassword(newPassword) })
      .where(eq(users.id, userRow.id));
    await db.update(passwordResets).set({ usedAt: now }).where(eq(passwordResets.id, resetRow.id));
    await revokeAllUserSessions(userRow.id);

    await logActivity({
      userId: userRow.id,
      userEmail: userRow.email,
      designation: userRow.designation,
      action: 'Password Reset Completed',
      details: 'Password updated via one-time reset code and prior sessions revoked.',
    });

    res.json({ reset: true, message: 'Password updated. You can now sign in with your new password.' });
  });

  // Primary Super Admin Owner Verification Recovery (never transfers ownership)
  app.post('/api/auth/primary-recovery', async (req, res) => {
    const cleanEmail = String(req.body?.email ?? '').trim().toLowerCase();
    const verificationProof = String(req.body?.verificationKey ?? '').trim();
    const newPassword = String(req.body?.newPassword ?? '');

    if (!cleanEmail || !verificationProof || newPassword.length < 8) {
      res.status(400).json({
        error: 'Owner email, recovery key (or deployment recovery secret), and new password (min 8 chars) are required.',
      });
      return;
    }

    const ownership = await getPrimaryOwnershipRow();
    if (!ownership) {
      res.status(404).json({ error: 'Primary Super Admin has not been initialized yet.' });
      return;
    }

    const ownerRows = await db
      .select()
      .from(users)
      .where(eq(users.id, ownership.primaryUserId))
      .limit(1);
    const owner = ownerRows[0];

    if (!owner || owner.email !== cleanEmail) {
      await db.insert(failedLoginAttempts).values({
        id: `FAIL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        attemptedEmail: cleanEmail.slice(0, 120),
        reason: 'Primary Owner recovery email mismatch',
        ipAddress: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || 'Unknown').slice(0, 180),
        attemptedAt: new Date().toISOString(),
      });
      res.status(403).json({ error: 'Owner verification failed.' });
      return;
    }

    const envRecoverySecret =
      process.env.STRATAOPS_PRIMARY_RECOVERY_SECRET?.trim() ||
      process.env.STRATAOPS_PRIMARY_SETUP_SECRET?.trim() ||
      '';
    const matchesEnvSecret =
      Boolean(envRecoverySecret) && constantTimeStringEqual(verificationProof, envRecoverySecret);
    const matchesHashedKey = constantTimeStringEqual(
      hashToken(verificationProof.toUpperCase()),
      ownership.recoveryKeyHash
    );

    if (!matchesEnvSecret && !matchesHashedKey) {
      await db.insert(failedLoginAttempts).values({
        id: `FAIL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        attemptedEmail: cleanEmail.slice(0, 120),
        reason: 'Invalid Primary Owner recovery key/secret',
        ipAddress: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || 'Unknown').slice(0, 180),
        attemptedAt: new Date().toISOString(),
      });
      res.status(403).json({ error: 'Invalid Primary Owner recovery key or deployment secret.' });
      return;
    }

    const now = new Date().toISOString();
    const nextRecoveryKey = generateHumanCode('SOPS-OWNER');

    await db
      .update(users)
      .set({ passwordHash: hashPassword(newPassword), active: true })
      .where(eq(users.id, owner.id));

    await db
      .update(systemOwnership)
      .set({ recoveryKeyHash: hashToken(nextRecoveryKey), lastRecoveredAt: now })
      .where(eq(systemOwnership.id, 'PRIMARY_OWNER'));

    await revokeAllUserSessions(owner.id);

    await logActivity({
      userId: owner.id,
      userEmail: owner.email,
      designation: owner.designation,
      action: 'Primary Super Admin Owner Recovery',
      details: 'Owner password recovered via verified proof; previous sessions revoked and recovery key rotated.',
    });

    res.json({
      recovered: true,
      nextOwnerRecoveryKey: nextRecoveryKey,
      message: 'Primary Super Admin password restored. Save the newly rotated Owner Recovery Key.',
    });
  });

  // ===========================================================================
  // EXCLUSIVE PRIMARY SUPER ADMIN MONITORING & GOVERNANCE APIs
  // Strictly forbidden (403) to secondary Super Admins, Mine Managers, Engineers,
  // Supervisors, Operators, and Viewers.
  // ===========================================================================
  app.get('/api/users', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const rows = await db.select().from(users).orderBy(desc(users.createdAt));
    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Accessed User Directory (Primary Monitor)',
      details: `Viewed ${rows.length} registered accounts.`,
    });
    res.json({ users: rows.map(toPublicUser) });
  });

  app.post('/api/users', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const { email, password, fullName, designation, department, role, assignedMines } = req.body ?? {};
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPass = String(password ?? '');
    if (!cleanEmail || !cleanEmail.includes('@') || cleanPass.length < 8) {
      res.status(400).json({ error: 'Valid email and password (min 8 chars) required.' });
      return;
    }
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, cleanEmail)).limit(1);
    if (existing.length > 0) {
      res.status(409).json({ error: 'Email already registered.' });
      return;
    }

    const safeRole: UserRole = USER_ROLES.includes(role) ? role : 'Viewer';
    const minesArr =
      Array.isArray(assignedMines) && assignedMines.length > 0
        ? assignedMines.map(String)
        : ['MINE-BCCPL', 'MINE-01'];
    const id = `USR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();

    await db.insert(users).values({
      id,
      email: cleanEmail,
      passwordHash: hashPassword(cleanPass),
      fullName: String(fullName || cleanEmail.split('@')[0]).trim().slice(0, 80),
      designation: String(designation || safeRole).trim().slice(0, 80),
      department: String(department || 'Operations').trim().slice(0, 80),
      role: safeRole,
      isPrimarySuperAdmin: false, // NEVER assignable to any subsequent account
      assignedMinesJson: JSON.stringify(minesArr),
      active: true,
      createdAt: now,
    });

    const created = toPublicUser((await db.select().from(users).where(eq(users.id, id)).limit(1))[0]);
    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Created User Account',
      details: `Provisioned ${created.email} with role ${created.role}.`,
    });
    res.status(201).json({ user: created });
  });

  app.patch('/api/users/:id', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const targetId = req.params.id;
    const rows = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const { role, active, designation, department, assignedMines, isPrimarySuperAdmin } = req.body ?? {};

    // Hard immutability protections for Primary Super Admin ownership
    if (isPrimarySuperAdmin !== undefined) {
      res.status(403).json({ error: 'Primary Super Admin ownership is permanently locked and cannot be transferred.' });
      return;
    }
    if (existing.isPrimarySuperAdmin) {
      if (role && role !== 'Super Admin') {
        res.status(403).json({ error: 'Primary Super Admin role cannot be downgraded or altered.' });
        return;
      }
      if (active === false) {
        res.status(403).json({ error: 'Primary Super Admin account cannot be deactivated.' });
        return;
      }
    }

    const nextRole = role && USER_ROLES.includes(role) ? role : existing.role;
    const nextActive = typeof active === 'boolean' ? active : existing.active;
    const nextDesignation = designation ? String(designation).trim().slice(0, 80) : existing.designation;
    const nextDepartment = department ? String(department).trim().slice(0, 80) : existing.department;
    const nextMines = Array.isArray(assignedMines)
      ? JSON.stringify(assignedMines.map(String))
      : existing.assignedMinesJson;

    await db
      .update(users)
      .set({
        role: nextRole,
        active: nextActive,
        designation: nextDesignation,
        department: nextDepartment,
        assignedMinesJson: nextMines,
      })
      .where(eq(users.id, targetId));

    if (!nextActive) {
      await revokeAllUserSessions(targetId);
    }

    const updated = toPublicUser((await db.select().from(users).where(eq(users.id, targetId)).limit(1))[0]);
    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Updated User Account',
      details: `Updated ${updated.email}: role=${updated.role}, active=${updated.active}.`,
    });
    res.json({ user: updated });
  });

  app.delete('/api/users/:id', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const targetId = req.params.id;
    const rows = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (existing.isPrimarySuperAdmin) {
      res.status(403).json({ error: 'Primary Super Admin account is permanently protected against deletion.' });
      return;
    }

    await revokeAllUserSessions(targetId);
    await db.delete(users).where(eq(users.id, targetId));

    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Deleted User Account',
      details: `Removed non-primary user ${existing.email} (${existing.role}).`,
    });
    res.json({ deleted: true });
  });

  // One-time fallback password reset token generated exclusively by Primary Super Admin
  app.post('/api/users/:id/reset-code', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const targetId = req.params.id;
    const rows = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    const target = rows[0];
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (target.isPrimarySuperAdmin) {
      res.status(403).json({ error: 'Use Owner Verification Recovery for the Primary Super Admin account.' });
      return;
    }

    const resetCode = generateHumanCode('RST');
    const now = Date.now();
    const expiresAt = new Date(now + 1000 * 60 * 30).toISOString();

    await db.insert(passwordResets).values({
      id: `PWR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      userId: target.id,
      codeHash: hashToken(resetCode),
      deliveryMode: 'admin_fallback',
      expiresAt,
      usedAt: null,
      createdBy: req.user!.email,
      createdAt: new Date(now).toISOString(),
    });

    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Issued Password Reset Code',
      details: `Generated 30-minute one-time fallback reset code for ${target.email}.`,
    });

    res.status(201).json({
      userEmail: target.email,
      resetCode,
      expiresAt,
    });
  });

  app.get('/api/admin/sessions', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const rows = await db
      .select({
        id: sessions.id,
        userId: sessions.userId,
        userEmail: users.email,
        fullName: users.fullName,
        role: users.role,
        isPrimarySuperAdmin: users.isPrimarySuperAdmin,
        rememberMe: sessions.rememberMe,
        status: sessions.status,
        userAgent: sessions.userAgent,
        ipAddress: sessions.ipAddress,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        revokedAt: sessions.revokedAt,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .orderBy(desc(sessions.createdAt))
      .limit(150);

    const nowMs = Date.now();
    const normalized = rows.map((r) => ({
      ...r,
      effectiveStatus:
        r.status === 'Active' && new Date(r.expiresAt).getTime() < nowMs ? 'Expired' : r.status,
    }));

    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Accessed Session Monitor (Primary Monitor)',
      details: `Inspected ${normalized.length} user sessions.`,
    });

    res.json({ sessions: normalized });
  });

  app.post('/api/admin/sessions/:id/revoke', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const sessionId = req.params.id;
    const now = new Date().toISOString();
    await db
      .update(sessions)
      .set({ status: 'Revoked', revokedAt: now })
      .where(eq(sessions.id, sessionId));

    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Force-Revoked User Session',
      details: `Revoked session ${sessionId}.`,
    });
    res.json({ revoked: true });
  });

  app.get('/api/admin/failed-logins', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const rows = await db
      .select()
      .from(failedLoginAttempts)
      .orderBy(desc(failedLoginAttempts.attemptedAt))
      .limit(150);

    await logActivity({
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Accessed Failed Login Log (Primary Monitor)',
      details: `Reviewed ${rows.length} failed login attempt records.`,
    });

    res.json({ attempts: rows });
  });

  app.get('/api/admin/mine-access', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const rows = await db
      .select()
      .from(mineAccessLogs)
      .orderBy(desc(mineAccessLogs.accessedAt))
      .limit(150);

    res.json({ accesses: rows });
  });

  app.get('/api/activity-logs', requireAuth, requirePrimarySuperAdmin, async (req: AuthenticatedRequest, res) => {
    const limit = Math.min(250, Math.max(10, Number(req.query.limit ?? 120)));
    const rows = await db
      .select()
      .from(activityLogs)
      .orderBy(desc(activityLogs.createdAt))
      .limit(limit);

    // Map to snake_case fields expected by existing UI + include camelCase safely
    res.json({
      logs: rows.map((r) => ({
        id: r.id,
        mine_id: r.mineId,
        user_id: r.userId,
        user_email: r.userEmail,
        designation: r.designation,
        action: r.action,
        details: r.details,
        created_at: r.createdAt,
      })),
    });
  });

  // Track mine/project access history for authenticated users
  app.post('/api/mines/:mineId/access', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { mineId } = req.params;
    const section = String(req.body?.section || 'overview').slice(0, 60);
    const mineRows = await db.select({ name: mines.name }).from(mines).where(eq(mines.id, mineId)).limit(1);
    const mineName = mineRows[0]?.name || mineId;

    await db.insert(mineAccessLogs).values({
      id: `MAC-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      userId: req.user!.id,
      userEmail: req.user!.email,
      mineId,
      mineName,
      section,
      accessedAt: new Date().toISOString(),
    });
    res.status(201).json({ recorded: true });
  });

  // ===========================================================================
  // MINES & DYNAMIC FLEET CONFIGURATION (100% Preserved on Cloud SQL)
  // ===========================================================================
  app.get('/api/mines', requireAuth, async (_req, res) => {
    const rows = await db.select().from(mines).orderBy(desc(mines.isDefault), mines.createdAt);
    const list = rows.map((r) => {
      const demManifest = r.demManifestKey ? readJson<DemManifest>(r.demManifestKey) : null;
      return {
        id: r.id,
        name: r.name,
        location: r.location,
        lat: r.lat,
        lng: r.lng,
        crs: r.crs || 'EPSG:4326',
        boundary: JSON.parse(r.boundaryJson || '[]'),
        materials: JSON.parse(r.materialsJson || '["Limestone","Overburden"]'),
        plannedMineralT: r.plannedMineralT,
        plannedObT: r.plannedObT,
        crusherCapTph: r.crusherCapTph,
        rfidDedupSec: r.rfidDedupSec,
        idleThresholdSec: r.idleThresholdSec,
        crusherQueueAlert: r.crusherQueueAlert,
        loadingQueueAlert: r.loadingQueueAlert,
        gpsTimeoutSec: r.gpsTimeoutSec,
        terrainMode: r.terrainMode || 'provisional',
        terrainStatus: r.terrainStatus || 'Provisional Model',
        terrainSourceLabel:
          r.terrainSourceLabel || 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA',
        terrainUploadedAt: r.terrainUploadedAt || null,
        demManifest,
        isDefault: Boolean(r.isDefault),
        updatedAt: r.updatedAt,
      };
    });
    res.json({ mines: list });
  });

  app.post('/api/mines', requireAuth, requireRoles(['Super Admin', 'Mine Manager']), async (req: AuthenticatedRequest, res) => {
    const { name, location, lat, lng, crs, materials, plannedMineralT, plannedObT, crusherCapTph } = req.body ?? {};
    if (!name || !location) {
      res.status(400).json({ error: 'Mine name and location are required.' });
      return;
    }
    const id = `MINE-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const now = new Date().toISOString();
    const safeLat = Number.isFinite(Number(lat)) ? Number(lat) : 14.5869;
    const safeLng = Number.isFinite(Number(lng)) ? Number(lng) : 78.5798;
    const safeCrs = String(crs || 'EPSG:4326').trim();
    const mats = Array.isArray(materials) && materials.length > 0 ? materials : ['Limestone', 'Overburden'];

    await db.insert(mines).values({
      id,
      name: String(name).trim(),
      location: String(location).trim(),
      lat: safeLat,
      lng: safeLng,
      crs: safeCrs,
      boundaryJson: '[]',
      materialsJson: JSON.stringify(mats),
      plannedMineralT: Number(plannedMineralT) || 4500,
      plannedObT: Number(plannedObT) || 1800,
      crusherCapTph: Number(crusherCapTph) || 950,
      terrainMode: 'provisional',
      terrainStatus: 'Provisional Model',
      terrainSourceLabel: `PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (${String(name).trim()})`,
      isDefault: false,
      createdAt: now,
      updatedAt: now,
    });

    const toLat = (z: number) => Number((safeLat - (z * 12) / 111320).toFixed(6));
    const toLng = (x: number) =>
      Number((safeLng + (x * 12) / (111320 * Math.cos((safeLat * Math.PI) / 180))).toFixed(6));

    await db.insert(zones).values([
      {
        id: `${id}-LZ01`,
        mineId: id,
        code: 'LZ-01',
        name: 'Primary Mineral Bench B2 (Provisional)',
        zoneType: 'Loading',
        benchLevel: 'Bench B2',
        materialType: mats[0],
        assignedExcavatorCode: 'EX-01',
        posX: 8.0,
        posY: 0.0,
        posZ: 12.0,
        lat: toLat(12.0),
        lng: toLng(8.0),
        radiusM: 90,
        polygonJson: '[]',
        active: true,
        zoneStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: `${id}-LZ02`,
        mineId: id,
        code: 'LZ-02',
        name: 'Overburden Cut B1 (Provisional)',
        zoneType: 'Loading',
        benchLevel: 'Bench B1',
        materialType: 'Overburden',
        assignedExcavatorCode: 'EX-02',
        posX: -22.0,
        posY: 3.0,
        posZ: 7.0,
        lat: toLat(7.0),
        lng: toLng(-22.0),
        radiusM: 95,
        polygonJson: '[]',
        active: true,
        zoneStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: `${id}-CR01`,
        mineId: id,
        code: 'CR-01',
        name: 'Primary Crusher Station (Provisional)',
        zoneType: 'Crusher',
        benchLevel: 'Surface',
        materialType: mats[0],
        assignedExcavatorCode: null,
        posX: 26.0,
        posY: 6.0,
        posZ: -14.0,
        lat: toLat(-14.0),
        lng: toLng(26.0),
        radiusM: 110,
        polygonJson: '[]',
        active: true,
        zoneStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: `${id}-OB01`,
        mineId: id,
        code: 'OB-DUMP-01',
        name: 'Overburden Spoil Dump (Provisional)',
        zoneType: 'Dumping',
        benchLevel: 'Surface',
        materialType: 'Overburden',
        assignedExcavatorCode: null,
        posX: -26.0,
        posY: 6.4,
        posZ: -18.0,
        lat: toLat(-18.0),
        lng: toLng(-26.0),
        radiusM: 120,
        polygonJson: '[]',
        active: true,
        zoneStatus: 'Active',
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const minWaypoints = [
      { x: 8.0, z: 12.0 },
      { x: 16.0, z: 7.0 },
      { x: 22.0, z: -4.0 },
      { x: 26.0, z: -14.0 },
    ].map((p) => ({ x: p.x, z: p.z, lat: toLat(p.z), lng: toLng(p.x) }));
    const obWaypoints = [
      { x: -22.0, z: 7.0 },
      { x: -25.5, z: -4.5 },
      { x: -26.0, z: -18.0 },
    ].map((p) => ({ x: p.x, z: p.z, lat: toLat(p.z), lng: toLng(p.x) }));

    await db.insert(haulRoads).values([
      {
        id: `${id}-HR01`,
        mineId: id,
        code: 'HR-MIN-01',
        name: 'Primary Mineral Ramp (Provisional)',
        materialStream: 'Mineral',
        waypointsJson: JSON.stringify(minWaypoints),
        corridorWidthM: 26,
        sourceStatus: 'Provisional Model',
        active: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: `${id}-HR02`,
        mineId: id,
        code: 'HR-OB-01',
        name: 'Overburden Corridor (Provisional)',
        materialStream: 'Overburden',
        waypointsJson: JSON.stringify(obWaypoints),
        corridorWidthM: 28,
        sourceStatus: 'Provisional Model',
        active: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await logActivity({
      mineId: id,
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Created Mine',
      details: `Added independent mine ${name} (${location}, CRS=${safeCrs})`,
    });

    res.status(201).json({ id });
  });

  app.patch('/api/mines/:mineId', requireAuth, requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']), async (req: AuthenticatedRequest, res) => {
    const { mineId } = req.params;
    const rows = await db.select().from(mines).where(eq(mines.id, mineId)).limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'Mine not found' });
      return;
    }

    const body = req.body ?? {};
    const now = new Date().toISOString();
    await db
      .update(mines)
      .set({
        name: body.name ?? existing.name,
        location: body.location ?? existing.location,
        lat: body.lat !== undefined ? Number(body.lat) : existing.lat,
        lng: body.lng !== undefined ? Number(body.lng) : existing.lng,
        crs: body.crs ?? existing.crs ?? 'EPSG:4326',
        boundaryJson: body.boundary !== undefined ? JSON.stringify(body.boundary) : existing.boundaryJson,
        materialsJson: body.materials !== undefined ? JSON.stringify(body.materials) : existing.materialsJson,
        plannedMineralT: body.plannedMineralT !== undefined ? Number(body.plannedMineralT) : existing.plannedMineralT,
        plannedObT: body.plannedObT !== undefined ? Number(body.plannedObT) : existing.plannedObT,
        crusherCapTph: body.crusherCapTph !== undefined ? Number(body.crusherCapTph) : existing.crusherCapTph,
        rfidDedupSec: body.rfidDedupSec !== undefined ? Number(body.rfidDedupSec) : existing.rfidDedupSec,
        idleThresholdSec: body.idleThresholdSec !== undefined ? Number(body.idleThresholdSec) : existing.idleThresholdSec,
        crusherQueueAlert: body.crusherQueueAlert !== undefined ? Number(body.crusherQueueAlert) : existing.crusherQueueAlert,
        loadingQueueAlert: body.loadingQueueAlert !== undefined ? Number(body.loadingQueueAlert) : existing.loadingQueueAlert,
        gpsTimeoutSec: body.gpsTimeoutSec !== undefined ? Number(body.gpsTimeoutSec) : existing.gpsTimeoutSec,
        updatedAt: now,
      })
      .where(eq(mines.id, mineId));

    await logActivity({
      mineId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Updated Mine Configuration',
      details: `Updated mine settings / spatial metadata for ${body.name ?? existing.name}.`,
    });

    res.json({ updated: true });
  });

  app.get('/api/mines/:mineId/spatial', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const rows = await db.select().from(mines).where(eq(mines.id, mineId)).limit(1);
    const mine = rows[0];
    if (!mine) {
      res.status(404).json({ error: 'Mine not found' });
      return;
    }

    const haulRoadRows = await db
      .select()
      .from(haulRoads)
      .where(and(eq(haulRoads.mineId, mineId), eq(haulRoads.active, true)))
      .orderBy(haulRoads.code);

    const demManifest = mine.demManifestKey ? readJson<DemManifest>(mine.demManifestKey) : null;

    res.json({
      mineId,
      crs: mine.crs || 'EPSG:4326',
      terrainMode: mine.terrainMode || 'provisional',
      terrainStatus: mine.terrainStatus || 'Provisional Model',
      terrainSourceLabel: mine.terrainSourceLabel || 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA',
      terrainUploadedAt: mine.terrainUploadedAt || null,
      demManifest,
      haulRoads: haulRoadRows.map((r) => ({
        id: r.id,
        mineId: r.mineId,
        code: r.code,
        name: r.name,
        materialStream: r.materialStream,
        waypoints: JSON.parse(r.waypointsJson || '[]'),
        corridorWidthM: r.corridorWidthM,
        sourceStatus: r.sourceStatus,
        active: Boolean(r.active),
      })),
      supportedCrs: SUPPORTED_CRS_CODES,
      layerCategories: ALLOWED_GEOLOGICAL_CATEGORIES,
    });
  });

  app.get('/api/mines/:mineId/dem/lod/:level', requireAuth, async (req, res) => {
    const { mineId, level } = req.params;
    const requestedLevel = Math.min(2, Math.max(0, Number(level) || 0));
    const rows = await db.select({ demManifestKey: mines.demManifestKey }).from(mines).where(eq(mines.id, mineId)).limit(1);
    const mine = rows[0];
    if (!mine?.demManifestKey) {
      res.status(404).json({ error: 'No uploaded DEM pyramid active for this mine.' });
      return;
    }

    const manifest = readJson<DemManifest>(mine.demManifestKey);
    if (!manifest || !Array.isArray(manifest.lods) || manifest.lods.length === 0) {
      res.status(404).json({ error: 'DEM manifest not found in file storage.' });
      return;
    }

    const lodEntry = manifest.lods.find((l) => l.level === requestedLevel) ?? manifest.lods[0];
    const buf = readBuffer(lodEntry.storageKey);
    if (!buf) {
      res.status(404).json({ error: 'DEM LOD elevation grid missing from storage.' });
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Dem-Level', String(lodEntry.level));
    res.setHeader('X-Dem-Width', String(lodEntry.width));
    res.setHeader('X-Dem-Height', String(lodEntry.height));
    res.setHeader('X-Dem-Min', String(manifest.minElevationM));
    res.setHeader('X-Dem-Max', String(manifest.maxElevationM));
    res.send(buf);
  });

  app.post(
    '/api/mines/:mineId/terrain/reset-provisional',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId } = req.params;
      const rows = await db.select({ name: mines.name }).from(mines).where(eq(mines.id, mineId)).limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Mine not found' });
        return;
      }
      const now = new Date().toISOString();
      await db
        .update(mines)
        .set({
          terrainMode: 'provisional',
          terrainStatus: 'Provisional Model',
          terrainSourceLabel: 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Awaiting DEM / Survey Upload)',
          terrainUploadedAt: null,
          demManifestKey: null,
          updatedAt: now,
        })
        .where(eq(mines.id, mineId));

      await logActivity({
        mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Reset Terrain to Provisional Model',
        details: `Reverted ${rows[0].name} to provisional multi-bench terrain.`,
      });
      res.json({ reset: true });
    }
  );

  app.get('/api/mines/:mineId/fleet', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const eqRows = await db
      .select()
      .from(equipment)
      .where(eq(equipment.mineId, mineId))
      .orderBy(equipment.category, equipment.code);
    const zoneRows = await db
      .select()
      .from(zones)
      .where(eq(zones.mineId, mineId))
      .orderBy(zones.zoneType, zones.code);

    res.json({
      equipment: eqRows.map((e) => ({
        id: e.id,
        mineId: e.mineId,
        code: e.code,
        category: e.category,
        model: e.model,
        materialType: e.materialType,
        capacityTonnes: e.capacityTonnes,
        minPayloadTonnes: e.minPayloadTonnes,
        maxPayloadTonnes: e.maxPayloadTonnes,
        assignedLoadingZoneCode: e.assignedLoadingZoneCode,
        assignedDumpZoneCode: e.assignedDumpZoneCode,
        rfidTagUid: e.rfidTagUid,
        active: Boolean(e.active),
        operationalStatus: e.operationalStatus,
        updatedAt: e.updatedAt,
      })),
      zones: zoneRows.map((z) => ({
        id: z.id,
        mineId: z.mineId,
        code: z.code,
        name: z.name,
        zoneType: z.zoneType,
        benchLevel: z.benchLevel,
        materialType: z.materialType,
        assignedExcavatorCode: z.assignedExcavatorCode,
        position: { x: z.posX, y: z.posY, z: z.posZ },
        lat: z.lat,
        lng: z.lng,
        radiusM: z.radiusM,
        polygon: JSON.parse(z.polygonJson || '[]'),
        active: Boolean(z.active),
        zoneStatus: z.zoneStatus,
        updatedAt: z.updatedAt,
      })),
    });
  });

  app.post(
    '/api/mines/:mineId/fleet/bulk-configure',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId } = req.params;
      const { dumpTrucks, excavators, loaders, dozers, crushers, materials } = req.body ?? {};
      const now = new Date().toISOString();

      const counts: Record<string, { target: number; prefix: string; defaultModel: string; cap: number }> = {
        'Dump Truck': { target: Math.min(35, Math.max(0, Number(dumpTrucks ?? 10))), prefix: 'DT', defaultModel: 'CAT 772G (45t)', cap: 45 },
        Excavator: { target: Math.min(10, Math.max(0, Number(excavators ?? 3))), prefix: 'EX', defaultModel: 'Komatsu PC850-8', cap: 5.5 },
        Loader: { target: Math.min(8, Math.max(0, Number(loaders ?? 2))), prefix: 'LD', defaultModel: 'CAT 988K Wheel Loader', cap: 6.4 },
        Dozer: { target: Math.min(8, Math.max(0, Number(dozers ?? 2))), prefix: 'DZ', defaultModel: 'CAT D9T Track Dozer', cap: 0 },
        Crusher: { target: Math.min(4, Math.max(1, Number(crushers ?? 1))), prefix: 'CR', defaultModel: 'Metso C160 Jaw Crusher', cap: 1050 },
      };

      const mineZones = await db
        .select()
        .from(zones)
        .where(and(eq(zones.mineId, mineId), eq(zones.active, true)));
      const loadZones = mineZones.filter((z) => z.zoneType === 'Loading');
      const crusherZones = mineZones.filter((z) => z.zoneType === 'Crusher');
      const dumpZones = mineZones.filter((z) => z.zoneType === 'Dumping');
      const matList: string[] = Array.isArray(materials) && materials.length > 0 ? materials : ['Limestone', 'Overburden'];

      await db.transaction(async (tx) => {
        if (Array.isArray(materials) && materials.length > 0) {
          await tx
            .update(mines)
            .set({ materialsJson: JSON.stringify(materials), updatedAt: now })
            .where(eq(mines.id, mineId));
        }

        for (const [category, cfg] of Object.entries(counts)) {
          const existing = await tx
            .select()
            .from(equipment)
            .where(and(eq(equipment.mineId, mineId), eq(equipment.category, category)))
            .orderBy(equipment.code);

          if (existing.length > cfg.target) {
            const toRemove = existing.slice(cfg.target);
            for (const rem of toRemove) {
              await tx.delete(equipment).where(eq(equipment.id, rem.id));
            }
            for (const keep of existing.slice(0, cfg.target)) {
              await tx.update(equipment).set({ active: true, updatedAt: now }).where(eq(equipment.id, keep.id));
            }
          } else {
            for (const keep of existing) {
              await tx.update(equipment).set({ active: true, updatedAt: now }).where(eq(equipment.id, keep.id));
            }
            const usedCodes = new Set(existing.map((e) => e.code));
            let num = category === 'Dump Truck' ? (mineId === 'MINE-BCCPL' ? 201 : 101) : 1;
            for (let i = existing.length; i < cfg.target; i++) {
              let code = '';
              do {
                code =
                  category === 'Dump Truck'
                    ? `${cfg.prefix}-${num}`
                    : `${cfg.prefix}-${String(num).padStart(2, '0')}`;
                num += 1;
              } while (usedCodes.has(code));
              usedCodes.add(code);

              const zPick = loadZones.length > 0 ? loadZones[i % loadZones.length] : null;
              const mat = zPick?.materialType ?? matList[i % matList.length];
              const isOb = mat.toLowerCase().includes('overburden') || mat === 'OB';
              const dumpCode = isOb ? dumpZones[0]?.code ?? 'OB-DUMP-01' : crusherZones[0]?.code ?? 'CR-01';
              const uid = `E2:80:11:${crypto.randomBytes(3).toString('hex').toUpperCase().match(/.{2}/g)?.join(':')}`;

              await tx.insert(equipment).values({
                id: `EQ-${mineId}-${code}`,
                mineId,
                code,
                category,
                model: cfg.defaultModel,
                materialType: mat,
                capacityTonnes: cfg.cap,
                minPayloadTonnes: category === 'Dump Truck' ? Math.round(cfg.cap * 0.78) : 0,
                maxPayloadTonnes: category === 'Dump Truck' ? Math.round(cfg.cap * 1.05) : cfg.cap,
                assignedLoadingZoneCode: zPick?.code ?? 'LZ-01',
                assignedDumpZoneCode: dumpCode,
                rfidTagUid: category === 'Crusher' ? null : uid,
                active: true,
                operationalStatus: 'Active',
                createdAt: now,
                updatedAt: now,
              });

              if (category !== 'Crusher') {
                await tx
                  .insert(rfidTags)
                  .values({
                    uid,
                    mineId,
                    equipmentCode: code,
                    assignedAt: now,
                    notes: `Auto-provisioned for ${code}`,
                  })
                  .onConflictDoUpdate({
                    target: rfidTags.uid,
                    set: { mineId, equipmentCode: code, assignedAt: now },
                  });
              }
            }
          }
        }
      });

      await logActivity({
        mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Fleet Bulk Configured',
        details: `Trucks=${counts['Dump Truck'].target}, Excavators=${counts.Excavator.target}, Loaders=${counts.Loader.target}, Dozers=${counts.Dozer.target}, Crushers=${counts.Crusher.target}`,
      });

      res.json({ updated: true });
    }
  );

  app.post(
    '/api/mines/:mineId/equipment',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId } = req.params;
      const b = req.body ?? {};
      const code = String(b.code ?? '').trim().toUpperCase();
      if (!code || !b.category) {
        res.status(400).json({ error: 'Equipment code and category are required.' });
        return;
      }
      const now = new Date().toISOString();
      const id = `EQ-${mineId}-${code}-${Date.now().toString().slice(-4)}`;
      const cap = Number(b.capacityTonnes ?? 45);
      const rfidUid = b.rfidTagUid ? String(b.rfidTagUid).trim().toUpperCase() : null;

      try {
        await db.insert(equipment).values({
          id,
          mineId,
          code,
          category: String(b.category),
          model: String(b.model || 'Standard Industrial Unit'),
          materialType: String(b.materialType || 'Limestone'),
          capacityTonnes: cap,
          minPayloadTonnes: Number(b.minPayloadTonnes ?? Math.round(cap * 0.78)),
          maxPayloadTonnes: Number(b.maxPayloadTonnes ?? Math.round(cap * 1.05)),
          assignedLoadingZoneCode: b.assignedLoadingZoneCode || 'LZ-01',
          assignedDumpZoneCode: b.assignedDumpZoneCode || 'CR-01',
          rfidTagUid: rfidUid,
          active: true,
          operationalStatus: 'Active',
          createdAt: now,
          updatedAt: now,
        });

        if (rfidUid) {
          await db
            .insert(rfidTags)
            .values({
              uid: rfidUid,
              mineId,
              equipmentCode: code,
              assignedAt: now,
              notes: 'Assigned during equipment creation',
            })
            .onConflictDoUpdate({
              target: rfidTags.uid,
              set: { mineId, equipmentCode: code, assignedAt: now },
            });
        }

        await logActivity({
          mineId,
          userId: req.user!.id,
          userEmail: req.user!.email,
          designation: req.user!.designation,
          action: 'Added Equipment',
          details: `Added ${b.category} ${code} (${b.model || 'Standard'}).`,
        });

        res.status(201).json({ id, code });
      } catch (err: any) {
        res.status(409).json({ error: err?.message || 'Equipment code already exists in this mine.' });
      }
    }
  );

  app.patch(
    '/api/mines/:mineId/equipment/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer', 'Supervisor']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(equipment)
        .where(and(eq(equipment.id, id), eq(equipment.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Equipment not found' });
        return;
      }
      const b = req.body ?? {};
      const now = new Date().toISOString();
      const rfidUid = b.rfidTagUid !== undefined ? (b.rfidTagUid ? String(b.rfidTagUid).trim().toUpperCase() : null) : existing.rfidTagUid;

      await db
        .update(equipment)
        .set({
          model: b.model ?? existing.model,
          materialType: b.materialType ?? existing.materialType,
          capacityTonnes: b.capacityTonnes !== undefined ? Number(b.capacityTonnes) : existing.capacityTonnes,
          minPayloadTonnes: b.minPayloadTonnes !== undefined ? Number(b.minPayloadTonnes) : existing.minPayloadTonnes,
          maxPayloadTonnes: b.maxPayloadTonnes !== undefined ? Number(b.maxPayloadTonnes) : existing.maxPayloadTonnes,
          assignedLoadingZoneCode:
            b.assignedLoadingZoneCode !== undefined ? b.assignedLoadingZoneCode : existing.assignedLoadingZoneCode,
          assignedDumpZoneCode:
            b.assignedDumpZoneCode !== undefined ? b.assignedDumpZoneCode : existing.assignedDumpZoneCode,
          rfidTagUid: rfidUid,
          active: typeof b.active === 'boolean' ? b.active : existing.active,
          operationalStatus: b.operationalStatus ?? existing.operationalStatus,
          updatedAt: now,
        })
        .where(eq(equipment.id, id));

      if (rfidUid) {
        await db
          .insert(rfidTags)
          .values({
            uid: rfidUid,
            mineId,
            equipmentCode: existing.code,
            assignedAt: now,
            notes: 'Updated equipment RFID tag',
          })
          .onConflictDoUpdate({
            target: rfidTags.uid,
            set: { mineId, equipmentCode: existing.code, assignedAt: now },
          });
      }

      res.json({ updated: true });
    }
  );

  app.delete(
    '/api/mines/:mineId/equipment/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(equipment)
        .where(and(eq(equipment.id, id), eq(equipment.mineId, mineId)))
        .limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Equipment not found' });
        return;
      }
      await db.delete(equipment).where(eq(equipment.id, id));
      await logActivity({
        mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Removed Equipment',
        details: `Deleted equipment ${rows[0].code}.`,
      });
      res.json({ deleted: true });
    }
  );

  app.post(
    '/api/mines/:mineId/zones',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId } = req.params;
      const b = req.body ?? {};
      const code = String(b.code ?? '').trim().toUpperCase();
      if (!code || !b.name || !b.zoneType) {
        res.status(400).json({ error: 'Zone code, name, and type are required.' });
        return;
      }
      const now = new Date().toISOString();
      const id = `Z-${mineId}-${code}-${Date.now().toString().slice(-4)}`;
      try {
        await db.insert(zones).values({
          id,
          mineId,
          code,
          name: String(b.name).trim(),
          zoneType: String(b.zoneType),
          benchLevel: String(b.benchLevel || 'Bench B2'),
          materialType: String(b.materialType || 'Limestone'),
          assignedExcavatorCode: b.assignedExcavatorCode || null,
          posX: Number(b.position?.x ?? 0),
          posY: Number(b.position?.y ?? 0.2),
          posZ: Number(b.position?.z ?? 0),
          lat: b.lat !== undefined ? Number(b.lat) : null,
          lng: b.lng !== undefined ? Number(b.lng) : null,
          radiusM: Number(b.radiusM ?? 90),
          polygonJson: JSON.stringify(b.polygon ?? []),
          active: true,
          zoneStatus: 'Active',
          createdAt: now,
          updatedAt: now,
        });
        res.status(201).json({ id, code });
      } catch (err: any) {
        res.status(409).json({ error: err?.message || 'Zone code already exists.' });
      }
    }
  );

  app.patch(
    '/api/mines/:mineId/zones/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer', 'Supervisor']),
    async (req, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(zones)
        .where(and(eq(zones.id, id), eq(zones.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Zone not found' });
        return;
      }
      const b = req.body ?? {};
      const now = new Date().toISOString();
      await db
        .update(zones)
        .set({
          name: b.name ?? existing.name,
          benchLevel: b.benchLevel ?? existing.benchLevel,
          materialType: b.materialType ?? existing.materialType,
          assignedExcavatorCode:
            b.assignedExcavatorCode !== undefined ? b.assignedExcavatorCode : existing.assignedExcavatorCode,
          posX: b.position?.x !== undefined ? Number(b.position.x) : existing.posX,
          posY: b.position?.y !== undefined ? Number(b.position.y) : existing.posY,
          posZ: b.position?.z !== undefined ? Number(b.position.z) : existing.posZ,
          lat: b.lat !== undefined ? Number(b.lat) : existing.lat,
          lng: b.lng !== undefined ? Number(b.lng) : existing.lng,
          radiusM: b.radiusM !== undefined ? Number(b.radiusM) : existing.radiusM,
          polygonJson: b.polygon !== undefined ? JSON.stringify(b.polygon) : existing.polygonJson,
          active: typeof b.active === 'boolean' ? b.active : existing.active,
          zoneStatus: b.zoneStatus ?? existing.zoneStatus,
          updatedAt: now,
        })
        .where(eq(zones.id, id));
      res.json({ updated: true });
    }
  );

  // ===========================================================================
  // RFID, VERIFIED TRIPS, PAYLOAD, GPS & IR TELEMETRY QUERIES
  // ===========================================================================
  app.get('/api/mines/:mineId/rfid/events', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const evRows = await db
      .select()
      .from(rfidEvents)
      .where(eq(rfidEvents.mineId, mineId))
      .orderBy(desc(rfidEvents.recordedAt))
      .limit(200);
    const tripRows = await db
      .select()
      .from(trips)
      .where(eq(trips.mineId, mineId))
      .orderBy(desc(trips.completedAt))
      .limit(200);
    const tagRows = await db
      .select()
      .from(rfidTags)
      .where(eq(rfidTags.mineId, mineId))
      .orderBy(rfidTags.equipmentCode);

    res.json({
      events: evRows.map((e) => ({
        id: e.id,
        mine_id: e.mineId,
        equipment_code: e.equipmentCode,
        rfid_uid: e.rfidUid,
        reader_id: e.readerId,
        zone_code: e.zoneCode,
        event_type: e.eventType,
        material_type: e.materialType,
        is_duplicate: e.isDuplicate ? 1 : 0,
        is_corrected: e.isCorrected ? 1 : 0,
        correction_note: e.correctionNote,
        corrected_by: e.correctedBy,
        source: e.source,
        recorded_at: e.recordedAt,
      })),
      trips: tripRows.map((t) => ({
        id: t.id,
        mine_id: t.mineId,
        equipment_code: t.equipmentCode,
        loading_zone_code: t.loadingZoneCode,
        dumping_zone_code: t.dumpingZoneCode,
        material_type: t.materialType,
        payload_tonnes: t.payloadTonnes,
        shift_name: t.shiftName,
        source: t.source,
        started_at: t.startedAt,
        completed_at: t.completedAt,
      })),
      tags: tagRows.map((tg) => ({
        uid: tg.uid,
        mine_id: tg.mineId,
        equipment_code: tg.equipmentCode,
        assigned_at: tg.assignedAt,
        notes: tg.notes,
      })),
    });
  });

  app.patch(
    '/api/mines/:mineId/rfid/events/:id/correct',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer', 'Supervisor']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(rfidEvents)
        .where(and(eq(rfidEvents.id, id), eq(rfidEvents.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'RFID event not found' });
        return;
      }
      const { zoneCode, materialType, isDuplicate, correctionNote } = req.body ?? {};
      await db
        .update(rfidEvents)
        .set({
          zoneCode: zoneCode ?? existing.zoneCode,
          materialType: materialType ?? existing.materialType,
          isDuplicate: typeof isDuplicate === 'boolean' ? isDuplicate : existing.isDuplicate,
          isCorrected: true,
          correctionNote: String(correctionNote || 'Supervisor review correction').slice(0, 240),
          correctedBy: req.user!.email,
        })
        .where(eq(rfidEvents.id, id));

      await logActivity({
        mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Corrected RFID Event',
        details: `Event ${id} (${existing.equipmentCode}): ${correctionNote || 'Adjusted zone/duplicate flag'}`,
      });
      res.json({ corrected: true });
    }
  );

  app.get('/api/mines/:mineId/payloads', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const equipmentCode = req.query.equipmentCode ? String(req.query.equipmentCode) : null;
    const rows = equipmentCode
      ? await db
          .select()
          .from(payloadRecords)
          .where(and(eq(payloadRecords.mineId, mineId), eq(payloadRecords.equipmentCode, equipmentCode)))
          .orderBy(desc(payloadRecords.recordedAt))
          .limit(200)
      : await db
          .select()
          .from(payloadRecords)
          .where(eq(payloadRecords.mineId, mineId))
          .orderBy(desc(payloadRecords.recordedAt))
          .limit(250);

    res.json({
      records: rows.map((p) => ({
        id: p.id,
        mine_id: p.mineId,
        equipment_code: p.equipmentCode,
        rfid_uid: p.rfidUid,
        device_id: p.deviceId,
        raw_reading: p.rawReading,
        payload_kg: p.payloadKg,
        payload_tonnes: p.payloadTonnes,
        rated_capacity_tonnes: p.ratedCapacityTonnes,
        status_flag: p.statusFlag,
        trip_id: p.tripId,
        source: p.source,
        recorded_at: p.recordedAt,
      })),
    });
  });

  app.get('/api/mines/:mineId/gps', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const historyRows = await db
      .select()
      .from(gpsRecords)
      .where(eq(gpsRecords.mineId, mineId))
      .orderBy(desc(gpsRecords.recordedAt))
      .limit(300);

    const latestByEquip = new Map<string, (typeof historyRows)[number]>();
    for (const row of historyRows) {
      if (!latestByEquip.has(row.equipmentCode)) {
        latestByEquip.set(row.equipmentCode, row);
      }
    }

    const mapGps = (g: (typeof historyRows)[number]) => ({
      id: g.id,
      mine_id: g.mineId,
      equipment_code: g.equipmentCode,
      device_id: g.deviceId,
      lat: g.lat,
      lng: g.lng,
      speed_kmh: g.speedKmh,
      heading_deg: g.headingDeg,
      satellites: g.satellites,
      movement_status: g.movementStatus,
      geofence_zone: g.geofenceZone,
      geofence_alert: g.geofenceAlert,
      source: g.source,
      recorded_at: g.recordedAt,
    });

    res.json({
      latest: Array.from(latestByEquip.values()).map(mapGps),
      history: historyRows.map(mapGps),
    });
  });

  app.get('/api/mines/:mineId/ir-detections', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const rows = await db
      .select()
      .from(irDetections)
      .where(eq(irDetections.mineId, mineId))
      .orderBy(desc(irDetections.recordedAt))
      .limit(120);

    const latestByLocation = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      if (!latestByLocation.has(r.locationId)) {
        latestByLocation.set(r.locationId, r);
      }
    }

    res.json({
      latest: Array.from(latestByLocation.values()),
      history: rows,
    });
  });

  // ===========================================================================
  // GEOLOGICAL LAYERS, CRS VALIDATION & GCP CALIBRATION
  // ===========================================================================
  app.get('/api/mines/:mineId/geological-layers', requireAuth, async (req, res) => {
    const { mineId } = req.params;
    const rows = await db
      .select()
      .from(geologicalLayers)
      .where(eq(geologicalLayers.mineId, mineId))
      .orderBy(desc(geologicalLayers.zOrder), desc(geologicalLayers.createdAt));

    res.json({
      layers: rows.map((r) => ({
        id: r.id,
        mineId: r.mineId,
        name: r.name,
        layerCategory: r.layerCategory,
        fileName: r.fileName,
        fileUrl: r.rawStorageKey
          ? `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(r.id)}/raw`
          : `/api/uploads/${encodeURIComponent(r.storedFile)}`,
        vectorUrl: r.processedStorageKey
          ? `/api/mines/${encodeURIComponent(mineId)}/geological-layers/${encodeURIComponent(r.id)}/geojson`
          : null,
        hasVectorData: Boolean(r.processedStorageKey || r.geojsonData),
        fileSizeBytes: r.fileSizeBytes || 0,
        format: r.format,
        visible: Boolean(r.visible),
        opacity: r.opacity,
        zOrder: r.zOrder || 0,
        processingStatus: r.processingStatus || 'Ready',
        crsCode: r.crsCode || 'Unknown',
        crsUnits: r.crsUnits || 'unknown',
        crsWarning: r.crsWarning || null,
        sourceLabel: r.sourceLabel || 'User Upload',
        verificationStatus: r.verificationStatus || 'Uploaded – Not Verified',
        verifiedBy: r.verifiedBy || null,
        verifiedAt: r.verifiedAt || null,
        bounds: JSON.parse(r.boundsJson || '{}'),
        gcps: JSON.parse(r.gcpsJson || '[]'),
        affineMatrix: r.affineMatrixJson ? JSON.parse(r.affineMatrixJson) : null,
        rmsErrorM: r.rmsErrorM ?? null,
        alignmentNotes: r.alignmentNotes || '',
        featureCount: r.featureCount || 0,
        uploadedBy: r.uploadedBy,
        createdAt: r.createdAt,
      })),
    });
  });

  app.get('/api/mines/:mineId/geological-layers/:id/geojson', requireAuth, async (req, res) => {
    const { mineId, id } = req.params;
    const rows = await db
      .select()
      .from(geologicalLayers)
      .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Layer not found' });
      return;
    }
    if (row.processedStorageKey) {
      const buf = readBuffer(row.processedStorageKey);
      if (!buf) {
        res.status(404).json({ error: 'Processed vector cache not found in file storage.' });
        return;
      }
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.send(buf);
      return;
    }
    if (row.geojsonData) {
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      res.send(row.geojsonData);
      return;
    }
    res.status(404).json({ error: 'This layer has no vector GeoJSON representation.' });
  });

  app.get('/api/mines/:mineId/geological-layers/:id/raw', async (req, res) => {
    const { mineId, id } = req.params;
    const rows = await db
      .select()
      .from(geologicalLayers)
      .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Layer not found' });
      return;
    }
    if (row.rawStorageKey) {
      try {
        const safePath = resolveSafeStoragePath(row.rawStorageKey);
        if (!fs.existsSync(safePath)) {
          res.status(404).json({ error: 'Raw file missing from storage.' });
          return;
        }
        res.sendFile(safePath);
        return;
      } catch {
        res.status(400).json({ error: 'Invalid storage key.' });
        return;
      }
    }
    const fallback = path.resolve(UPLOADS_DIR, path.basename(row.storedFile));
    if (!fallback.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(fallback)) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    res.sendFile(fallback);
  });

  app.post(
    '/api/mines/:mineId/geological-layers',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    upload.single('file'),
    async (req: AuthenticatedRequest, res) => {
      const { mineId } = req.params;
      const file = req.file;
      if (!file) {
        res.status(400).json({
          error: 'Please select a valid geospatial file (GeoTIFF, KML/KMZ, Shapefile ZIP, GeoJSON, PDF, PNG, or JPG).',
        });
        return;
      }

      const mineRows = await db.select().from(mines).where(eq(mines.id, mineId)).limit(1);
      const mineRow = mineRows[0];
      if (!mineRow) {
        try { fs.unlinkSync(file.path); } catch { /* ignore */ }
        res.status(404).json({ error: 'Mine not found' });
        return;
      }

      const name = String(req.body.name || file.originalname).trim().slice(0, 120);
      const rawCat = String(req.body.layerCategory || 'Geological Formations').trim();
      const layerCategory = (ALLOWED_GEOLOGICAL_CATEGORIES as readonly string[]).includes(rawCat)
        ? rawCat
        : 'Geological Formations';
      const sourceLabel = String(req.body.sourceLabel || 'Uploaded GIS / Mine Plan').trim().slice(0, 120);
      const requestedCrs = req.body.crsCode ? String(req.body.crsCode).trim() : undefined;

      const id = `GEO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const now = new Date().toISOString();
      const rawStorageKey = buildMineRawKey(mineId, file.filename);

      try {
        const stored = moveUploadedFileToStorage(file.path, rawStorageKey);
        const processed = await ingestAndProcessGeoLayer({
          mineId,
          layerId: id,
          layerCategory,
          originalName: file.originalname,
          rawStorageKey: stored.key,
          requestedCrs,
          mineCenter: { lat: mineRow.lat, lng: mineRow.lng },
        });

        const existingLayers = await db
          .select({ zOrder: geologicalLayers.zOrder })
          .from(geologicalLayers)
          .where(eq(geologicalLayers.mineId, mineId));
        const nextOrder = existingLayers.reduce((m, r) => Math.max(m, r.zOrder), 0) + 1;

        await db.insert(geologicalLayers).values({
          id,
          mineId,
          name,
          layerCategory,
          fileName: file.originalname,
          storedFile: file.filename,
          rawStorageKey: stored.key,
          processedStorageKey: processed.processedStorageKey,
          fileSizeBytes: stored.bytes,
          format: processed.format,
          visible: true,
          opacity: 0.72,
          zOrder: nextOrder,
          processingStatus: processed.processingStatus,
          crsCode: processed.crsCode,
          crsUnits: processed.crsUnits,
          crsWarning: processed.crsWarning,
          sourceLabel,
          verificationStatus: processed.verificationStatus,
          boundsJson: JSON.stringify(processed.bounds),
          gcpsJson: '[]',
          alignmentNotes: processed.alignmentNotes,
          featureCount: processed.featureCount,
          geojsonData: null,
          uploadedBy: req.user!.email,
          createdAt: now,
        });

        if (processed.demManifestKey && processed.demManifest) {
          await db
            .update(mines)
            .set({
              terrainMode: 'dem_raster',
              terrainStatus: 'Uploaded – Not Verified',
              terrainSourceLabel: `DEM Raster: ${name} (${processed.crsCode})`,
              terrainUploadedAt: now,
              demManifestKey: processed.demManifestKey,
              updatedAt: now,
            })
            .where(eq(mines.id, mineId));
        }

        await logActivity({
          mineId,
          userId: req.user!.id,
          userEmail: req.user!.email,
          designation: req.user!.designation,
          action: 'Uploaded Geospatial Layer',
          details: `Uploaded ${name} (${processed.format}, ${layerCategory}, CRS=${processed.crsCode}, status=${processed.processingStatus}).`,
        });

        res.status(201).json({
          id,
          format: processed.format,
          crsCode: processed.crsCode,
          crsUnits: processed.crsUnits,
          crsWarning: processed.crsWarning,
          processingStatus: processed.processingStatus,
          verificationStatus: processed.verificationStatus,
          demActivated: Boolean(processed.demManifestKey),
          demManifest: processed.demManifest,
        });
      } catch (err: any) {
        deleteStorageKey(rawStorageKey);
        try { if (fs.existsSync(file.path)) fs.unlinkSync(file.path); } catch { /* ignore */ }
        res.status(400).json({ error: err?.message || 'Failed to parse geospatial file.' });
      }
    }
  );

  app.post(
    '/api/mines/:mineId/geological-layers/:id/reconstruct-dem',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(geologicalLayers)
        .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
        .limit(1);
      const layer = rows[0];
      if (!layer) {
        res.status(404).json({ error: 'Layer not found' });
        return;
      }

      if (!ELEVATION_ELIGIBLE_CATEGORIES.has(layer.layerCategory)) {
        res.status(400).json({
          error: `Elevation accuracy guardrail: Terrain elevation cannot be derived from "${layer.layerCategory}". Upload an "Elevation" GeoTIFF DEM or surveyed "Bench Contours" dataset with numeric elevation values.`,
        });
        return;
      }

      const mineRows = await db.select().from(mines).where(eq(mines.id, mineId)).limit(1);
      const mineRow = mineRows[0];
      const now = new Date().toISOString();

      try {
        if (layer.layerCategory === 'Elevation') {
          if (layer.format !== 'GEOTIFF' || !layer.rawStorageKey) {
            res.status(400).json({ error: 'Elevation terrain reconstruction requires a valid GeoTIFF DEM raster file.' });
            return;
          }
          const demRes = await processGeoTiffDemToLodPyramid({
            mineId,
            layerId: id,
            rawStorageKey: layer.rawStorageKey,
            sourceLabel: layer.name,
            requestedCrs: req.body?.crsCode || (layer.crsCode !== 'Unknown' ? layer.crsCode : undefined),
            mineCenter: { lat: mineRow.lat, lng: mineRow.lng },
            isElevationLayer: true,
          });
          if (!demRes.demManifestKey || !demRes.demManifest) {
            res.status(400).json({ error: demRes.crsWarning || 'Could not build DEM pyramid from GeoTIFF.' });
            return;
          }
          await db
            .update(mines)
            .set({
              terrainMode: 'dem_raster',
              terrainStatus:
                layer.verificationStatus === 'Verified Survey Data'
                  ? 'Verified Survey Data'
                  : 'Uploaded – Not Verified',
              terrainSourceLabel: `DEM Raster: ${layer.name} (${demRes.crsCode})`,
              terrainUploadedAt: now,
              demManifestKey: demRes.demManifestKey,
              updatedAt: now,
            })
            .where(eq(mines.id, mineId));

          res.json({ reconstructed: true, demManifest: demRes.demManifest });
          return;
        }

        if (!layer.processedStorageKey) {
          res.status(400).json({ error: 'Contour layer has no parsed vector features with elevation attributes.' });
          return;
        }

        const { manifestKey, manifest } = buildDemPyramidFromContours({
          mineId,
          layerId: id,
          processedStorageKey: layer.processedStorageKey,
          crsCode: layer.crsCode || 'EPSG:4326',
          sourceLabel: layer.name,
        });

        await db
          .update(mines)
          .set({
            terrainMode: 'contour_interpolated',
            terrainStatus: 'Uploaded – Not Verified',
            terrainSourceLabel: manifest.sourceLabel,
            terrainUploadedAt: now,
            demManifestKey: manifestKey,
            updatedAt: now,
          })
          .where(eq(mines.id, mineId));

        await logActivity({
          mineId,
          userId: req.user!.id,
          userEmail: req.user!.email,
          designation: req.user!.designation,
          action: 'Reconstructed Derived Contour Terrain',
          details: `Built multi-LOD interpolated terrain from ${layer.name} (${manifest.contourFeatureCount} contour features).`,
        });

        res.json({ reconstructed: true, demManifest: manifest });
      } catch (err: any) {
        res.status(400).json({ error: err?.message || 'Terrain reconstruction failed.' });
      }
    }
  );

  app.post(
    '/api/mines/:mineId/geological-layers/:id/gcp-preview',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    (req, res) => {
      const { gcps, imageWidth, imageHeight, crsCode } = req.body ?? {};
      const result = solveAffineGcpCalibration({
        gcps: Array.isArray(gcps) ? gcps : [],
        imageWidth: Number(imageWidth) || 1000,
        imageHeight: Number(imageHeight) || 1000,
        crsCode: String(crsCode || 'EPSG:4326'),
      });
      if (!result.valid) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/mines/:mineId/geological-layers/:id/gcp-save',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(geologicalLayers)
        .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Layer not found' });
        return;
      }

      const { gcps, imageWidth, imageHeight, crsCode } = req.body ?? {};
      const result = solveAffineGcpCalibration({
        gcps: Array.isArray(gcps) ? gcps : [],
        imageWidth: Number(imageWidth) || 1000,
        imageHeight: Number(imageHeight) || 1000,
        crsCode: String(crsCode || 'EPSG:4326'),
      });

      if (!result.valid) {
        res.status(400).json(result);
        return;
      }

      const alignmentSummary = `${result.pointCount} GCPs · RMS ${result.rmsErrorMeters.toFixed(2)} m · Max ${result.maxResidualMeters.toFixed(2)} m${
        result.warning ? ` · ${result.warning}` : ''
      }`;

      await db
        .update(geologicalLayers)
        .set({
          crsCode: result.crsCode,
          crsUnits: result.crsCode === 'EPSG:4326' ? 'degrees' : 'meters',
          crsWarning: result.warning || null,
          processingStatus: 'Ready',
          verificationStatus: 'User Georeferenced – Pending Verification',
          verifiedBy: null,
          verifiedAt: null,
          boundsJson: JSON.stringify(result.bounds),
          gcpsJson: JSON.stringify(result.residuals),
          affineMatrixJson: JSON.stringify(result.affineMatrix),
          rmsErrorM: result.rmsErrorMeters,
          alignmentNotes: alignmentSummary,
        })
        .where(eq(geologicalLayers.id, id));

      await logActivity({
        mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Georeferenced Mine Plan (GCP Affine)',
        details: `Calibrated ${existing.name} with ${result.pointCount} GCPs (RMS=${result.rmsErrorMeters} m, CRS=${result.crsCode}). Marked Pending Verification.`,
      });

      res.json({ saved: true, calibration: result });
    }
  );

  app.post(
    '/api/mines/:mineId/geological-layers/:id/verify',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(geologicalLayers)
        .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Layer not found' });
        return;
      }
      const now = new Date().toISOString();
      await db
        .update(geologicalLayers)
        .set({
          verificationStatus: 'Verified Survey Data',
          verifiedBy: req.user!.email,
          verifiedAt: now,
        })
        .where(eq(geologicalLayers.id, id));

      const mineRows = await db.select({ demManifestKey: mines.demManifestKey }).from(mines).where(eq(mines.id, mineId)).limit(1);
      if (mineRows[0]?.demManifestKey) {
        const manifest = readJson<DemManifest>(mineRows[0].demManifestKey);
        if (manifest && manifest.layerId === id) {
          await db
            .update(mines)
            .set({ terrainStatus: 'Verified Survey Data', updatedAt: now })
            .where(eq(mines.id, mineId));
        }
      }

      await logActivity({
        mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Verified Survey Layer',
        details: `Verified ${existing.name} (${existing.layerCategory}) as Verified Survey Data.`,
      });

      res.json({ verified: true, verifiedBy: req.user!.email, verifiedAt: now });
    }
  );

  app.post(
    '/api/mines/:mineId/geological-layers/reorder',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req, res) => {
      const { mineId } = req.params;
      const orderedIds: string[] = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds : [];
      await db.transaction(async (tx) => {
        const total = orderedIds.length;
        for (let idx = 0; idx < orderedIds.length; idx++) {
          await tx
            .update(geologicalLayers)
            .set({ zOrder: total - idx })
            .where(and(eq(geologicalLayers.id, orderedIds[idx]), eq(geologicalLayers.mineId, mineId)));
        }
      });
      res.json({ reordered: true });
    }
  );

  app.patch(
    '/api/mines/:mineId/geological-layers/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(geologicalLayers)
        .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Layer not found' });
        return;
      }
      const b = req.body ?? {};
      await db
        .update(geologicalLayers)
        .set({
          visible: typeof b.visible === 'boolean' ? b.visible : existing.visible,
          opacity: b.opacity !== undefined ? Math.min(1, Math.max(0.05, Number(b.opacity))) : existing.opacity,
          zOrder: b.zOrder !== undefined ? Number(b.zOrder) : existing.zOrder,
          boundsJson: b.bounds !== undefined ? JSON.stringify(b.bounds) : existing.boundsJson,
        })
        .where(eq(geologicalLayers.id, id));
      res.json({ updated: true });
    }
  );

  app.delete(
    '/api/mines/:mineId/geological-layers/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req, res) => {
      const { mineId, id } = req.params;
      const rows = await db
        .select()
        .from(geologicalLayers)
        .where(and(eq(geologicalLayers.id, id), eq(geologicalLayers.mineId, mineId)))
        .limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Layer not found' });
        return;
      }

      deleteStorageKey(existing.rawStorageKey);
      deleteStorageKey(existing.processedStorageKey);
      const legacy = path.resolve(UPLOADS_DIR, path.basename(existing.storedFile));
      if (legacy.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(legacy)) {
        fs.unlinkSync(legacy);
      }

      const mineRows = await db.select({ demManifestKey: mines.demManifestKey }).from(mines).where(eq(mines.id, mineId)).limit(1);
      if (mineRows[0]?.demManifestKey) {
        const manifest = readJson<DemManifest>(mineRows[0].demManifestKey);
        if (manifest && manifest.layerId === id) {
          deleteStorageKey(path.posix.dirname(mineRows[0].demManifestKey));
          await db
            .update(mines)
            .set({
              terrainMode: 'provisional',
              terrainStatus: 'Provisional Model',
              terrainSourceLabel: 'PROVISIONAL MODEL – NOT VERIFIED SURVEY DATA (Awaiting DEM / Survey Upload)',
              terrainUploadedAt: null,
              demManifestKey: null,
            })
            .where(eq(mines.id, mineId));
        }
      }

      await db.delete(geologicalLayers).where(eq(geologicalLayers.id, id));
      res.json({ deleted: true });
    }
  );

  app.get('/api/uploads/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const resolved = path.resolve(UPLOADS_DIR, safeName);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    res.sendFile(resolved);
  });

  // ===========================================================================
  // FEEDBACK & ISSUE REPORTING
  // ===========================================================================
  app.get('/api/feedback', requireAuth, async (req: AuthenticatedRequest, res) => {
    const isAdmin = ['Super Admin', 'Mine Manager', 'Assistant Manager'].includes(req.user!.role);
    const rows = isAdmin
      ? await db.select().from(feedback).orderBy(desc(feedback.createdAt)).limit(150)
      : await db
          .select()
          .from(feedback)
          .where(eq(feedback.userId, req.user!.id))
          .orderBy(desc(feedback.createdAt))
          .limit(100);

    res.json({
      items: rows.map((r) => ({
        id: r.id,
        mine_id: r.mineId,
        mine_name: r.mineName,
        user_id: r.userId,
        user_email: r.userEmail,
        designation: r.designation,
        category: r.category,
        description: r.description,
        status: r.status,
        admin_response: r.adminResponse,
        created_at: r.createdAt,
        updated_at: r.updatedAt,
      })),
    });
  });

  app.post('/api/feedback', requireAuth, async (req: AuthenticatedRequest, res) => {
    const { mineId, mineName, category, description } = req.body ?? {};
    const cleanDesc = String(description ?? '').trim();
    if (cleanDesc.length < 5) {
      res.status(400).json({ error: 'Please provide a clear description (at least 5 characters).' });
      return;
    }
    const id = `FB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();
    await db.insert(feedback).values({
      id,
      mineId: String(mineId || 'MINE-BCCPL'),
      mineName: String(mineName || 'Bharathi Cement Limestone Mine'),
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      category: String(category || 'Feedback').slice(0, 60),
      description: cleanDesc.slice(0, 2000),
      status: 'Pending',
      adminResponse: '',
      createdAt: now,
      updatedAt: now,
    });

    await logActivity({
      mineId: String(mineId || 'MINE-BCCPL'),
      userId: req.user!.id,
      userEmail: req.user!.email,
      designation: req.user!.designation,
      action: 'Submitted Feedback',
      details: `${category}: ${cleanDesc.slice(0, 90)}`,
    });

    res.status(201).json({ id });
  });

  app.patch(
    '/api/feedback/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Assistant Manager']),
    async (req: AuthenticatedRequest, res) => {
      const { id } = req.params;
      const rows = await db.select().from(feedback).where(eq(feedback.id, id)).limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Feedback entry not found' });
        return;
      }
      const { status, adminResponse } = req.body ?? {};
      const allowed = ['Pending', 'Under Review', 'Resolved'];
      const nextStatus = allowed.includes(status) ? status : existing.status;
      const now = new Date().toISOString();
      await db
        .update(feedback)
        .set({
          status: nextStatus,
          adminResponse:
            adminResponse !== undefined ? String(adminResponse).slice(0, 1000) : existing.adminResponse,
          updatedAt: now,
        })
        .where(eq(feedback.id, id));

      await logActivity({
        mineId: existing.mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Updated Feedback Status',
        details: `Marked ${id} as ${nextStatus}.`,
      });
      res.json({ updated: true });
    }
  );

  // ===========================================================================
  // DIRECT ESP32 WI-FI IOT DEVICES, PER-DEVICE TOKENS, SSE STREAM & FIRMWARE
  // ===========================================================================
  app.get('/api/iot/stream', requireAuth, (req: AuthenticatedRequest, res) => {
    const mineId = String(req.query.mineId || 'MINE-BCCPL').trim();
    const clientId = `SSE-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    registerSseClient(clientId, mineId, res);
    req.on('close', () => {
      removeSseClient(clientId);
    });
  });

  app.get('/api/iot/devices', requireAuth, async (req, res) => {
    const mineId = String(req.query.mineId || 'MINE-BCCPL');
    const rows = await db
      .select()
      .from(iotDevices)
      .where(eq(iotDevices.mineId, mineId))
      .orderBy(iotDevices.deviceCode);

    const devices = rows.map((r) => ({
      id: r.id,
      mineId: r.mineId,
      deviceCode: r.deviceCode,
      name: r.name,
      deviceType: r.deviceType,
      protocol: r.protocol,
      transport: r.transport,
      assignedEquipmentCode: r.assignedEquipmentCode,
      assignedZoneCode: r.assignedZoneCode,
      tokenPrefix: r.tokenPrefix,
      hasToken: Boolean(r.apiTokenHash),
      revoked: Boolean(r.revoked),
      calibrationFactor: r.calibrationFactor,
      tareOffset: r.tareOffset,
      calibrationRequired: Boolean(r.calibrationRequired),
      sensorCapabilities: JSON.parse(r.sensorCapabilitiesJson || '{}'),
      lastSensorStatus: JSON.parse(r.lastSensorStatusJson || '{}'),
      status: computeDeviceStatus(r),
      lastHeartbeatAt: r.lastHeartbeatAt,
      lastError: r.lastError ?? r.faultMessage,
      packetCount: r.packetCount,
    }));
    res.json({ devices, apiEndpoint: `${getPublicOrigin(req)}/api/iot/ingest` });
  });

  app.post(
    '/api/iot/devices',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const b = req.body ?? {};
      const deviceCode = String(b.deviceCode ?? '').trim().toUpperCase();
      if (!deviceCode || !b.name || !b.deviceType) {
        res.status(400).json({ error: 'Device code, name, and sensor type are required.' });
        return;
      }
      const id = `DEV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const now = new Date().toISOString();
      const { rawToken, tokenHash, tokenPrefix } = generateDeviceApiToken();

      const caps = b.sensorCapabilities || {
        gps: b.deviceType === 'esp32_wifi_node' || b.deviceType === 'gps_module',
        rfid: b.deviceType === 'esp32_wifi_node' || b.deviceType === 'rfid_reader',
        ir: b.deviceType === 'esp32_wifi_node' || b.deviceType === 'ir_sensor' || b.deviceType === 'proximity_sensor',
        loadCell: b.deviceType === 'esp32_wifi_node' || b.deviceType === 'load_cell_hx711',
      };

      try {
        await db.insert(iotDevices).values({
          id,
          mineId: String(b.mineId || 'MINE-BCCPL'),
          deviceCode,
          name: String(b.name).trim(),
          deviceType: String(b.deviceType),
          protocol: String(b.protocol || 'Direct Wi-Fi HTTPS POST (JSON)'),
          transport: String(b.transport || 'wifi_https'),
          assignedEquipmentCode: b.assignedEquipmentCode || null,
          assignedZoneCode: b.assignedZoneCode || null,
          apiTokenHash: tokenHash,
          tokenPrefix,
          revoked: false,
          calibrationFactor: Number(b.calibrationFactor ?? 2280.0),
          tareOffset: Number(b.tareOffset ?? 0.0),
          calibrationRequired: b.deviceType === 'load_cell_hx711',
          sensorCapabilitiesJson: JSON.stringify(caps),
          lastSensorStatusJson: '{}',
          packetCount: 0,
          createdAt: now,
        });

        await logActivity({
          mineId: String(b.mineId || 'MINE-BCCPL'),
          userId: req.user!.id,
          userEmail: req.user!.email,
          designation: req.user!.designation,
          action: 'Provisioned ESP32 IoT Device',
          details: `Registered ${deviceCode} (${b.deviceType}) with unique hashed API token (${tokenPrefix}).`,
        });

        res.status(201).json({
          id,
          deviceCode,
          tokenPrefix,
          deviceToken: rawToken, // Shown once so engineer can paste into Arduino IDE sketch
        });
      } catch (err: any) {
        res.status(409).json({ error: err?.message || 'Device code already exists.' });
      }
    }
  );

  app.post(
    '/api/iot/devices/:id/rotate-token',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { id } = req.params;
      const rows = await db.select().from(iotDevices).where(eq(iotDevices.id, id)).limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      const { rawToken, tokenHash, tokenPrefix } = generateDeviceApiToken();
      await db
        .update(iotDevices)
        .set({ apiTokenHash: tokenHash, tokenPrefix, revoked: false })
        .where(eq(iotDevices.id, id));

      await logActivity({
        mineId: rows[0].mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: 'Rotated ESP32 Device Token',
        details: `Issued new device credential for ${rows[0].deviceCode} (${tokenPrefix}).`,
      });

      res.json({ id, deviceCode: rows[0].deviceCode, tokenPrefix, deviceToken: rawToken });
    }
  );

  app.post(
    '/api/iot/devices/:id/revoke',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const { id } = req.params;
      const rows = await db.select().from(iotDevices).where(eq(iotDevices.id, id)).limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      const nextRevoked = req.body?.revoked !== undefined ? Boolean(req.body.revoked) : true;
      await db.update(iotDevices).set({ revoked: nextRevoked }).where(eq(iotDevices.id, id));

      await logActivity({
        mineId: rows[0].mineId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        designation: req.user!.designation,
        action: nextRevoked ? 'Revoked ESP32 Device Token' : 'Restored ESP32 Device Access',
        details: `Set revoked=${nextRevoked} for ${rows[0].deviceCode}.`,
      });

      res.json({ id, revoked: nextRevoked });
    }
  );

  app.patch(
    '/api/iot/devices/:id',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req, res) => {
      const { id } = req.params;
      const rows = await db.select().from(iotDevices).where(eq(iotDevices.id, id)).limit(1);
      const existing = rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Device not found' });
        return;
      }
      const b = req.body ?? {};
      await db
        .update(iotDevices)
        .set({
          assignedEquipmentCode:
            b.assignedEquipmentCode !== undefined ? b.assignedEquipmentCode : existing.assignedEquipmentCode,
          assignedZoneCode: b.assignedZoneCode !== undefined ? b.assignedZoneCode : existing.assignedZoneCode,
          calibrationFactor:
            b.calibrationFactor !== undefined ? Number(b.calibrationFactor) : existing.calibrationFactor,
          tareOffset: b.tareOffset !== undefined ? Number(b.tareOffset) : existing.tareOffset,
          calibrationRequired:
            typeof b.calibrationRequired === 'boolean' ? b.calibrationRequired : existing.calibrationRequired,
          faultMessage: b.clearErrors ? null : existing.faultMessage,
          lastError: b.clearErrors ? null : existing.lastError,
        })
        .where(eq(iotDevices.id, id));
      res.json({ updated: true });
    }
  );

  app.get('/api/iot/status', requireAuth, async (req, res) => {
    const mineId = req.query.mineId ? String(req.query.mineId) : null;
    const rows = mineId
      ? await db.select().from(iotDevices).where(eq(iotDevices.mineId, mineId)).orderBy(iotDevices.deviceCode)
      : await db.select().from(iotDevices).orderBy(iotDevices.deviceCode);

    const latestPkts = await db
      .select({ receivedAt: sensorPackets.receivedAt })
      .from(sensorPackets)
      .where(eq(sensorPackets.valid, true))
      .orderBy(desc(sensorPackets.receivedAt))
      .limit(1);

    const validCountRows = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(sensorPackets)
      .where(eq(sensorPackets.valid, true));
    const invalidCountRows = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(sensorPackets)
      .where(eq(sensorPackets.valid, false));

    res.json({
      devices: rows.map((r) => ({
        id: r.id,
        mineId: r.mineId,
        deviceCode: r.deviceCode,
        name: r.name,
        deviceType: r.deviceType,
        protocol: r.protocol,
        transport: r.transport,
        assignedEquipmentCode: r.assignedEquipmentCode,
        assignedZoneCode: r.assignedZoneCode,
        tokenPrefix: r.tokenPrefix,
        hasToken: Boolean(r.apiTokenHash),
        revoked: Boolean(r.revoked),
        calibrationFactor: r.calibrationFactor,
        tareOffset: r.tareOffset,
        calibrationRequired: Boolean(r.calibrationRequired),
        sensorCapabilities: JSON.parse(r.sensorCapabilitiesJson || '{}'),
        lastSensorStatus: JSON.parse(r.lastSensorStatusJson || '{}'),
        status: computeDeviceStatus(r),
        lastHeartbeatAt: r.lastHeartbeatAt,
        lastError: r.lastError ?? r.faultMessage,
        packetCount: r.packetCount,
      })),
      latestReceivedAt: latestPkts[0]?.receivedAt ?? null,
      totalValidPackets: validCountRows[0]?.cnt ?? 0,
      totalRejectedPackets: invalidCountRows[0]?.cnt ?? 0,
      sseSubscribers: getActiveSseClientCount(mineId ?? undefined),
      apiEndpoint: `${getPublicOrigin(req)}/api/iot/ingest`,
    });
  });

  app.get('/api/iot/events', requireAuth, async (req, res) => {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit ?? 60)));
    const mineId = req.query.mineId ? String(req.query.mineId) : null;
    const rows = mineId
      ? await db
          .select()
          .from(sensorPackets)
          .where(eq(sensorPackets.mineId, mineId))
          .orderBy(desc(sensorPackets.receivedAt))
          .limit(limit)
      : await db.select().from(sensorPackets).orderBy(desc(sensorPackets.receivedAt)).limit(limit);

    res.json({
      events: rows.map((r) => ({
        id: r.id,
        mineId: r.mineId,
        deviceId: r.deviceCode,
        sensorType: r.sensorType,
        transport: r.transport,
        source: r.source,
        payload: JSON.parse(r.payloadJson || '{}'),
        valid: Boolean(r.valid),
        validationMessage: r.validationMessage,
        receivedAt: r.receivedAt,
      })),
    });
  });

  // Arduino IDE Direct Wi-Fi Firmware Templates (Combined + Modular GPS / RFID / IR / HX711)
  app.get('/api/iot/firmware/:type', requireAuth, (req, res) => {
    const rawType = String(req.params.type || 'combined').toLowerCase();
    const allowed: FirmwareTemplateType[] = ['combined', 'gps', 'rfid', 'ir', 'hx711'];
    const type: FirmwareTemplateType = allowed.includes(rawType as FirmwareTemplateType)
      ? (rawType as FirmwareTemplateType)
      : 'combined';

    const template = getFirmwareTemplate(type, {
      originUrl: getPublicOrigin(req),
      mineId: req.query.mineId ? String(req.query.mineId) : undefined,
      deviceId: req.query.deviceId ? String(req.query.deviceId) : undefined,
      equipmentId: req.query.equipmentId ? String(req.query.equipmentId) : undefined,
      locationId: req.query.locationId ? String(req.query.locationId) : undefined,
    });

    if (req.query.download === '1') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
      res.send(template.code);
      return;
    }

    res.json(template);
  });

  app.get('/api/iot/download/esp32-firmware', (req, res) => {
    const template = getFirmwareTemplate('combined', {
      originUrl: getPublicOrigin(req),
      mineId: req.query.mineId ? String(req.query.mineId) : 'MINE-BCCPL',
    });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
    res.send(template.code);
  });

  // DIRECT STANDALONE ESP32 WI-FI HTTPS TELEMETRY ENDPOINT (No laptop / Python bridge needed)
  app.post('/api/iot/ingest', async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ accepted: false, error: 'Request body must be a JSON object.' });
      return;
    }

    const deviceCode = String(body.deviceId || '').trim().toUpperCase();
    const authResult = await authenticateIotDevice(req, deviceCode);
    if (!authResult.ok) {
      res.status(authResult.status).json({ accepted: false, error: authResult.error });
      return;
    }

    const result = await processTelemetryPacket({
      body,
      device: authResult.device,
      source: 'hardware',
    });

    res.status(result.status).json(result);
  });

  // ISOLATED SIMULATED ESP32 API TESTER (Authenticated Engineers/Admins only; tagged source='simulator_test')
  app.post(
    '/api/iot/simulate',
    requireAuth,
    requireRoles(['Super Admin', 'Mine Manager', 'Mining Engineer']),
    async (req: AuthenticatedRequest, res) => {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        res.status(400).json({ accepted: false, error: 'Simulator payload must be a JSON object.' });
        return;
      }
      const deviceCode = String(body.deviceId || '').trim().toUpperCase();
      const matched = deviceCode
        ? (await db.select().from(iotDevices).where(eq(iotDevices.deviceCode, deviceCode)).limit(1))[0] ?? null
        : null;

      const result = await processTelemetryPacket({
        body,
        device: matched,
        source: 'simulator_test',
      });

      res.status(result.status).json(result);
    }
  );

  // ===========================================================================
  // VITE MIDDLEWARE (DEV) OR STATIC DIST (PROD)
  // ===========================================================================
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StrataOps Enterprise Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
