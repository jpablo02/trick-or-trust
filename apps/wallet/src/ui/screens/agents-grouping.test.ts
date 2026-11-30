import { describe, expect, it } from 'vitest';
import type { Did } from '@trick-or-trust/seal';
import { groupBindingsByAgent } from './agents-grouping.js';

const A = 'did:jwk:agent-a' as Did;
const B = 'did:jwk:agent-b' as Did;

describe('groupBindingsByAgent', () => {
  it('returns an empty map for empty input', () => {
    expect(groupBindingsByAgent([]).size).toBe(0);
  });

  it('makes a single binding the newest with no older ones', () => {
    const only = { id: 'b1', agentDid: A, createdAt: 100 };
    const grouped = groupBindingsByAgent([only]);
    expect(grouped.size).toBe(1);
    expect(grouped.get(A)).toEqual({ newest: only, older: [] });
  });

  it('keeps two agents as independent entries', () => {
    const a1 = { id: 'a1', agentDid: A, createdAt: 100 };
    const a2 = { id: 'a2', agentDid: A, createdAt: 200 };
    const b1 = { id: 'b1', agentDid: B, createdAt: 50 };
    const grouped = groupBindingsByAgent([a1, b1, a2]);
    expect(grouped.size).toBe(2);
    expect(grouped.get(A)).toEqual({ newest: a2, older: [a1] });
    expect(grouped.get(B)).toEqual({ newest: b1, older: [] });
  });

  it('breaks createdAt ties by id ascending', () => {
    const x = { id: 'x', agentDid: A, createdAt: 10 };
    const y = { id: 'y', agentDid: A, createdAt: 10 };
    expect(groupBindingsByAgent([y, x]).get(A)).toEqual({ newest: x, older: [y] });
  });
});
