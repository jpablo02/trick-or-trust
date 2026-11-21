import type { Context } from 'hono';
import type { Config } from './config.js';

export type Clock = () => number; // epoch ms, injected
export type Random = (bytes: number) => Uint8Array; // CSPRNG, node:crypto randomBytes in production

export interface Deps {
  config: Config;
  clock: Clock;
  random: Random;
  /** Remote address of the connection; tests inject a fixed or generated value. */
  clientAddress: (c: Context) => string;
}
