/** Raw Mandate_Text handed from the scan or paste handler to the mandate screen. */
let pending: string | undefined;
export function setPendingMandate(raw: string): void {
  pending = raw;
}
export function peekPendingMandate(): string | undefined {
  return pending;
}
export function clearPendingMandate(): void {
  pending = undefined;
}
