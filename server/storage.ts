import fs from 'fs';
import path from 'path';

/**
 * Pluggable File / Object Storage Service
 * Stores large raw GIS uploads (GeoTIFF, Shapefile ZIP, KML/KMZ, PDF, PNG/JPG),
 * processed GeoJSON caches, and multi-LOD Float32 DEM elevation pyramids outside SQLite.
 * Designed with clean key-based semantics so local disk storage can be swapped
 * for cloud object storage (GCS / S3) without altering database schemas or API contracts.
 */

export const STORAGE_ROOT = path.resolve(process.cwd(), 'storage');
if (!fs.existsSync(STORAGE_ROOT)) {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
}

export function sanitizeStorageSegment(segment: string): string {
  const cleaned = String(segment || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Invalid storage path segment');
  }
  return cleaned;
}

/**
 * Resolves a storage key strictly inside STORAGE_ROOT using canonical path.resolve
 * plus a trailing path.sep boundary check to prevent directory traversal.
 */
export function resolveSafeStoragePath(storageKey: string): string {
  const normalizedKey = String(storageKey || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedKey || normalizedKey.includes('..') || normalizedKey.includes('\0')) {
    throw new Error('Invalid storage key');
  }
  const resolved = path.resolve(STORAGE_ROOT, normalizedKey);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Storage path escapes confined root');
  }
  return resolved;
}

export function saveBuffer(storageKey: string, data: Buffer | Uint8Array): { key: string; bytes: number } {
  const fullPath = resolveSafeStoragePath(storageKey);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  fs.writeFileSync(fullPath, buf);
  return { key: storageKey, bytes: buf.byteLength };
}

export function moveUploadedFileToStorage(tempFilePath: string, storageKey: string): { key: string; bytes: number } {
  const fullPath = resolveSafeStoragePath(storageKey);
  const dir = path.dirname(fullPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.copyFileSync(tempFilePath, fullPath);
  try {
    fs.unlinkSync(tempFilePath);
  } catch {
    // Temp file already cleaned up
  }
  const stat = fs.statSync(fullPath);
  return { key: storageKey, bytes: stat.size };
}

export function saveJson(storageKey: string, payload: unknown): { key: string; bytes: number } {
  const buf = Buffer.from(JSON.stringify(payload), 'utf-8');
  return saveBuffer(storageKey, buf);
}

export function readBuffer(storageKey: string): Buffer | null {
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) return null;
    return fs.readFileSync(fullPath);
  } catch {
    return null;
  }
}

export function readJson<T = unknown>(storageKey: string): T | null {
  const buf = readBuffer(storageKey);
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf-8')) as T;
  } catch {
    return null;
  }
}

export function storageExists(storageKey: string): boolean {
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    return fs.existsSync(fullPath);
  } catch {
    return false;
  }
}

export function deleteStorageKey(storageKey: string | null | undefined): void {
  if (!storageKey) return;
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    if (fs.existsSync(fullPath)) {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        fs.rmSync(fullPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // Ignore already removed artifacts
  }
}

export function buildMineRawKey(mineId: string, filename: string): string {
  return `mines/${sanitizeStorageSegment(mineId)}/raw/${sanitizeStorageSegment(filename)}`;
}

export function buildMineProcessedKey(mineId: string, layerId: string): string {
  return `mines/${sanitizeStorageSegment(mineId)}/processed/${sanitizeStorageSegment(layerId)}.geojson`;
}

export function buildMineDemDirKey(mineId: string, demId: string): string {
  return `mines/${sanitizeStorageSegment(mineId)}/dem/${sanitizeStorageSegment(demId)}`;
}
