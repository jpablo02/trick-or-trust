export const HARD_LIMIT_SECONDS = 290;
export const SAFETY_MARGIN_SECONDS = 10;
export const MAX_BUDGET_SECONDS = 280;
export const MIN_BUDGET_SECONDS = 10;

/** Time_Budget in seconds: min(280, 290 - elapsed - 10). Times are epoch milliseconds. Never negative. */
export function timeBudgetSeconds(startedAt: number, now: number): number {
  const elapsed = (now - startedAt) / 1000;
  const budget = Math.min(MAX_BUDGET_SECONDS, HARD_LIMIT_SECONDS - elapsed - SAFETY_MARGIN_SECONDS);
  return Math.max(0, budget);
}

/** Instant (epoch ms) at which polling stops: min(expiresAt, startedAt + 280000). */
export function pollDeadline(startedAt: number, expiresAt: number): number {
  return Math.min(expiresAt, startedAt + MAX_BUDGET_SECONDS * 1000);
}
