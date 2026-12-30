import type { Schema } from 'mongoose';

/**
 * Short-lived per-process cache for PermissionService.getUserPermissions.
 * Do not import models or PermissionService here (models import this file).
 */

const TTL_MS = 30_000;

// Disabled in Jest by default; cache tests opt in via setPermissionCacheEnabled(true).
let enabled = process.env.NODE_ENV !== 'test';

type Entry = { expiresAt: number; value: Promise<unknown> };

// Stored on globalThis so Next.js dev HMR shares one cache with compiled models.
const globalStore = globalThis as unknown as { __kanvaroPermissionCache?: Map<string, Entry> };
const cache: Map<string, Entry> = (globalStore.__kanvaroPermissionCache ??= new Map());

export function getCachedPermissions<T>(userId: string, load: () => Promise<T>): Promise<T> {
  if (!enabled) return load();

  const now = Date.now();
  const hit = cache.get(userId);
  if (hit && hit.expiresAt > now) return hit.value as Promise<T>;

  const value = load();
  const entry: Entry = { expiresAt: now + TTL_MS, value };
  cache.set(userId, entry);
  // Never cache a failure: drop the entry (unless something replaced it).
  value.catch(() => {
    if (cache.get(userId) === entry) cache.delete(userId);
  });
  return value;
}

/** Forget one user's permissions, or everyone's when no id is given. */
export function clearPermissionCache(userId?: string): void {
  if (userId) cache.delete(userId);
  else cache.clear();
}

export function setPermissionCacheEnabled(on: boolean): void {
  enabled = on;
  cache.clear();
}

const WRITE_QUERY_OPS = [
  'updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne',
  'deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace',
] as const;

/** Clears the cache after any write through the given schema. */
export function clearPermissionCacheOnWrite(schema: Schema): void {
  const clear = () => clearPermissionCache();
  schema.post('save', clear);
  schema.post('insertMany', clear);
  schema.post([...WRITE_QUERY_OPS], { document: false, query: true }, clear);
  schema.post('deleteOne', { document: true, query: false }, clear);
  schema.post('bulkWrite', clear);
}
