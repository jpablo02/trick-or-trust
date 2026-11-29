/** Raw Connect_Payload text handed from the scan or paste handler to the Connect screen. */
let pending: string | undefined;
export function setPendingConnect(raw: string): void {
  pending = raw;
}
export function peekPendingConnect(): string | undefined {
  return pending;
}
export function clearPendingConnect(): void {
  pending = undefined;
}
