import { addDays, weekBounds } from './shiftUtils';

/**
 * Shifts are kept from the start (Sunday) of LAST week onward. Anything older
 * is history nobody needs, and the database returns at most 1000 rows per
 * query — left unpruned, old shifts fill that cap (the list is ordered by
 * date) and push the current week and the future off the end.
 */
export function retentionCutoff(today: string): string {
  return weekBounds(addDays(today, -7)).weekStart;
}

/** Minimal shape of the Supabase client used for pruning. */
interface PrunableClient {
  from(table: 'shifts'): {
    delete(opts?: { count: 'exact' }): { lt(col: string, val: string): PromiseLike<{ error: { message: string } | null; count: number | null }> };
  };
}

/** Delete every shift dated before the retention cutoff. Returns rows deleted. */
export async function pruneOldShifts(client: PrunableClient, today: string): Promise<number> {
  // Best-effort: a pruning failure must never break a sync or a shift read.
  try {
    const { error, count } = await client.from('shifts').delete({ count: 'exact' }).lt('date', retentionCutoff(today));
    if (error) { console.error('Shift pruning failed:', error.message); return 0; }
    return count ?? 0;
  } catch (e) {
    console.error('Shift pruning failed:', e);
    return 0;
  }
}
