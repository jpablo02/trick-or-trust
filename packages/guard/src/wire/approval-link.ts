import { isChallengeId, isRelayOrigin, type ChallengeId } from './relay-shapes.js';

export interface ApprovalTarget {
  relay: string;
  id: ChallengeId;
}

export type ApprovalLinkError = 'unparsable' | 'missing_field' | 'bad_relay' | 'bad_id';

export type ApprovalLinkResult =
  | { ok: true; value: ApprovalTarget }
  | { ok: false; error: ApprovalLinkError };

/** `<walletBase>/#/approve?relay=<encoded origin>&id=<id>`. The data sits in the fragment. */
export function buildApprovalLink(walletBase: string, target: ApprovalTarget): string {
  const base = walletBase.split('#')[0] ?? '';
  const sep = base.endsWith('/') ? '' : '/';
  return `${base}${sep}#/approve?relay=${encodeURIComponent(target.relay)}&id=${encodeURIComponent(target.id)}`;
}

const FRAGMENT_PREFIX = '/approve?';

/** Accepts a location hash (`#/approve?...`) or a full link. Never throws. */
export function parseApprovalLink(input: string): ApprovalLinkResult {
  if (typeof input !== 'string' || input.length > 4096) return { ok: false, error: 'unparsable' };
  const hashIndex = input.indexOf('#');
  if (hashIndex < 0) return { ok: false, error: 'unparsable' };
  const fragment = input.slice(hashIndex + 1);
  if (!fragment.startsWith(FRAGMENT_PREFIX)) return { ok: false, error: 'unparsable' };

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(fragment.slice(FRAGMENT_PREFIX.length));
  } catch {
    return { ok: false, error: 'unparsable' };
  }
  if (params.getAll('relay').length > 1 || params.getAll('id').length > 1) {
    return { ok: false, error: 'unparsable' };
  }
  const relay = params.get('relay');
  const id = params.get('id');
  if (relay === null || relay === '' || id === null || id === '') {
    return { ok: false, error: 'missing_field' };
  }
  if (!isChallengeId(id)) return { ok: false, error: 'bad_id' };
  if (!isRelayOrigin(relay)) return { ok: false, error: 'bad_relay' };
  return { ok: true, value: { relay, id } };
}
