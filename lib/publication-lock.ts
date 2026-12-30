/**
 * One lock for every road to publication.
 *
 * The publication gate honours NOMOSX_HOLD_PUBLICATION, but code that writes a
 * publication without going through the gate did not. The lock sits on the
 * database client instead, and it is shut by default: only
 * NOMOSX_HOLD_PUBLICATION=0 opens it. Nested and raw SQL writes are not seen.
 */
const WRITES = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert']);

export class PublicationLockedError extends Error {}

export function assertPublicationUnlocked(model: string, operation: string, args: any, env: Record<string, string | undefined> = process.env): void {
  if (model !== 'ThinkTankPublication' || !WRITES.has(operation) || env.NOMOSX_HOLD_PUBLICATION === '0') return;
  const rows = [args?.data, args?.create, args?.update].flat().filter(Boolean);
  if (rows.some((r: any) => (r.status?.set ?? r.status) === 'PUBLISHED')) {
    throw new PublicationLockedError(`publication locked: ${operation} to PUBLISHED refused, NOMOSX_HOLD_PUBLICATION is not 0`);
  }
}
