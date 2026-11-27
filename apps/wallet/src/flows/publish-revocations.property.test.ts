import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseRevocationList, verifyRevocationList } from '@trick-or-trust/seal';
import { RUNS } from '../testing/constants';
import { revocationIdArb } from '../testing/generators';
import { generateTestKey } from '../testing/keys';
import { makeRig, revokeLocally } from '../testing/publish-rig';
import type { Rig } from '../testing/publish-rig';
import { signAndPublish } from './publish-revocations';

// Feature: gatekeeper, Property 12: Wallet publishing
// **Validates: Requirements 13.2, 13.7, 19.1**

type Fault = 'none' | 'deny' | 'spent' | 'put_throw' | 'put_500' | 'put_409' | 'persist_fail';
const faultArb = fc.constantFrom<Fault>('none', 'deny', 'spent', 'put_throw', 'put_500', 'put_409', 'persist_fail');
const stepArb = fc.record({ id: revocationIdArb, fault: faultArb });

function apply(rig: Rig, fault: Fault): () => void {
  rig.behavior.gate = fault === 'deny' ? 'deny' : fault === 'spent' ? 'spent' : 'ok';
  rig.behavior.put =
    fault === 'put_throw' ? 'throw' : fault === 'put_500' ? 'status500' : fault === 'put_409' ? 'status409' : 'ok';
  if (fault !== 'persist_fail') return () => undefined;
  const original = rig.store.setSignedList.bind(rig.store);
  rig.store.setSignedList = async () => {
    throw new Error('disk full');
  };
  return () => {
    rig.store.setSignedList = original;
  };
}

describe('Feature: gatekeeper, Property 12: Wallet publishing', () => {
  it('versions strictly increase for any sequence, and a failure never removes a revoked id', async () => {
    const owner = await generateTestKey();
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 8 }), async (steps) => {
        const rig = await makeRig(owner);
        const revoked = new Set<string>();
        let lastVersion = 0;
        for (const { id, fault } of steps) {
          await revokeLocally(rig, id);
          revoked.add(id);
          const restore = apply(rig, fault);
          const before = rig.puts.length;
          await signAndPublish(rig.deps);
          restore();

          const local = parseRevocationList(await rig.store.getRevocationListText());
          expect(local.ok).toBe(true);
          if (local.ok) for (const r of revoked) expect(local.value.ids).toContain(r);

          for (const put of rig.puts.slice(before)) {
            const v = await verifyRevocationList({ jws: put.jws, expectedOwner: owner.did });
            expect(v.ok).toBe(true);
            if (!v.ok) continue;
            expect(v.value.version).toBeGreaterThan(lastVersion);
            lastVersion = v.value.version;
          }
          const stored = (await rig.store.getPublishedVersion()) ?? 0;
          expect(stored).toBeGreaterThanOrEqual(lastVersion);
          lastVersion = Math.max(lastVersion, stored);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
