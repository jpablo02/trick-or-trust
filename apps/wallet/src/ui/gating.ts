import type { ConfigResult } from '../config.js';
import { errors } from './messages.js';

export type IssuanceGate = { readonly enabled: true } | { readonly enabled: false; readonly reason: string };

/**
 * Decides whether credential issuance is available. A bad config disables only issuance and
 * the message names the bad value (Requirement 18.8). Offline also disables it (15.4); it
 * is enabled again as soon as `online` is true (15.5).
 */
export function issuanceGate(config: ConfigResult, online: boolean): IssuanceGate {
  if (!config.ok) return { enabled: false, reason: errors.config[config.error] };
  if (!online) return { enabled: false, reason: errors.offer.offline };
  return { enabled: true };
}
