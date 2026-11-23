/** Raw Bind_Text handed from the scan or paste handler to the Bind screen. */
let pending: string | undefined;

export function setPendingBind(raw: string): void {
  pending = raw;
}

export function peekPendingBind(): string | undefined {
  return pending;
}

export function clearPendingBind(): void {
  pending = undefined;
}
