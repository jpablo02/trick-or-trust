/** Core types of the Doctor. Pure type declarations, no runtime code. */
import type { SharedReads } from './check-context.js';
import type { Ports } from './ports.js';
import type { FixLine, SafeDetail } from './safe.js';

export type Status = 'ok' | 'fail' | 'warn' | 'skip';
export type Severity = 'required' | 'warning';

/**
 * Secret registry used by the output gate. Every value read from a secret-carrying
 * source is added as soon as it is parsed.
 */
export interface SecretRegistry {
  add(value: string): void;
  windows(): ReadonlySet<string>;
}

/**
 * Context handed to every Check. The port bundle (`P`) and the memoized reads (`S`)
 * are generic so this module does not depend on `ports.ts` or `check-context.ts`;
 * those modules fix the parameters (for example `CheckContext<Ports, SharedReads>`).
 */
export interface CheckContext<P = unknown, S = unknown> {
  readonly root: string; // This_Checkout, from the launcher location, never from cwd
  readonly online: boolean;
  readonly ports: P;
  readonly secrets: SecretRegistry;
  readonly shared: S;
}

export interface CheckOutcome {
  readonly status: Status; // required: ok|fail|skip; warning: ok|warn|skip
  readonly detail: SafeDetail;
  readonly fix?: FixLine; // present when status is fail or warn (or skip for online)
  readonly items?: readonly SafeDetail[]; // sub-lines (last decisions, scan findings)
}

export interface Check {
  readonly id: string; // stable, e.g. 'registry.key'
  readonly name: string; // fixed text shown in the Status_Line
  readonly severity: Severity;
  readonly online: boolean; // Online_Check
  run(ctx: CheckContext<Ports, SharedReads>): Promise<CheckOutcome>;
}

export interface CheckResult extends CheckOutcome {
  readonly id: string;
  readonly name: string;
  readonly severity: Severity;
}
