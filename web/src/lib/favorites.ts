/**
 * Favorite toggles still being saved (job id -> desired value). Poll results that left before
 * the PATCH committed would otherwise overwrite the optimistic star.
 */
export type PendingFavorites = Map<string, boolean>;

export function withPendingFavorite<T extends { id: string; is_favorite: boolean }>(
  job: T,
  pending: ReadonlyMap<string, boolean>
): T {
  const desired = pending.get(job.id);
  return desired === undefined || desired === job.is_favorite ? job : { ...job, is_favorite: desired };
}

/** Clear the pending entry only if no newer toggle replaced it. */
export function settlePendingFavorite(pending: PendingFavorites, jobId: string, value: boolean): void {
  if (pending.get(jobId) === value) pending.delete(jobId);
}
