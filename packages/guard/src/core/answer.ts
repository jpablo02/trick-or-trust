/** Header `typ` of a signed decline. Same value as the Seal's `CHALLENGE_DECLINE_JWS_TYP`. */
export const DECLINE_TYP = 'ttt-challenge-decline+jws';

export type AnswerKind = 'decline' | 'approval';

function decodeBase64Url(segment: string): string {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Chooses which Seal verifier to use for a Relay answer. Never throws. Anything that is not clearly
 * a decline follows the approval path. The decision itself always comes from the verifier.
 */
export function answerKind(jws: string): AnswerKind {
  try {
    const header: unknown = JSON.parse(decodeBase64Url(String(jws).split('.')[0] ?? ''));
    const typ = header !== null && typeof header === 'object' ? (header as { typ?: unknown }).typ : undefined;
    return typ === DECLINE_TYP ? 'decline' : 'approval';
  } catch {
    return 'approval';
  }
}
