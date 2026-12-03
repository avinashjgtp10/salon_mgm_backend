// Assigns many complimentary memberships in one request (Catalog → Memberships → Assign to client → Bulk import).
// Each row goes through the same clientMembershipsService.purchase() as a single assignment and succeeds or fails on
// its own.
import pool from '../../config/database';
import logger from '../../config/logger';
import { AppError } from '../../middleware/error.middleware';
import { clientMembershipsService } from './client-memberships.service';

export const MAX_BULK_ROWS = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BulkAssignResult {
  index: number;
  ok: boolean;
  error?: string;
}

/** The ids from `wanted` that belong to this salon. */
async function ownedIds(table: 'clients' | 'memberships', salonId: string, wanted: string[]): Promise<Set<string>> {
  if (wanted.length === 0) return new Set();
  const { rows } = await pool.query(`SELECT id FROM ${table} WHERE salon_id = $1 AND id = ANY($2::uuid[])`, [salonId, wanted]);
  return new Set(rows.map((r) => String(r.id).toLowerCase()));
}

export async function bulkAssignMemberships(salonId: string, items: unknown): Promise<{ results: BulkAssignResult[] }> {
  if (!Array.isArray(items) || items.length === 0) throw new AppError(400, 'items must be a non-empty list', 'VALIDATION_ERROR');
  if (items.length > MAX_BULK_ROWS) throw new AppError(400, `Send at most ${MAX_BULK_ROWS} rows at a time`, 'VALIDATION_ERROR');

  const rows = items.map((item: any) => ({
    clientId: String(item?.clientId ?? '').toLowerCase(),
    membershipId: String(item?.membershipId ?? '').toLowerCase(),
    membershipName: String(item?.membershipName ?? '').trim(),
    colour: typeof item?.colour === 'string' ? item.colour : undefined,
    expiresAt: String(item?.expiresAt ?? '').trim(),
    purchasedAt: typeof item?.purchasedAt === 'string' ? item.purchasedAt : undefined,
  }));

  const validIds = (pick: (r: (typeof rows)[number]) => string) => Array.from(new Set(rows.map(pick).filter((id) => UUID.test(id))));
  const [clients, plans] = await Promise.all([
    ownedIds('clients', salonId, validIds((r) => r.clientId)),
    ownedIds('memberships', salonId, validIds((r) => r.membershipId)),
  ]);

  const results: BulkAssignResult[] = [];
  // One at a time: a large file must not take every database connection.
  for (const [index, row] of rows.entries()) {
    const problem = !clients.has(row.clientId) ? 'Client not found'
      : !plans.has(row.membershipId) ? 'Membership not found'
      : !row.membershipName ? 'Membership name is required'
      : Number.isNaN(Date.parse(row.expiresAt)) ? 'Expiry date is required'
      : null;
    if (problem) { results.push({ index, ok: false, error: problem }); continue; }

    try {
      // Fixed here, not taken from the request: a bulk assignment is never a sale, so it records no payment or
      // invoice and sends the client no purchase message.
      await clientMembershipsService.purchase(salonId, {
        ...row,
        totalSessions: 0,
        pricePaid: 0,
        paymentMethod: 'complimentary',
        silent: true,
      });
      results.push({ index, ok: true });
    } catch (err: any) {
      logger.error('[clientMemberships.bulkAssign] row failed', { salonId, index, error: err?.message });
      // Only messages written for users are passed on; database errors are not.
      results.push({ index, ok: false, error: err instanceof AppError ? err.message : 'Assign failed' });
    }
  }
  return { results };
}
