// Feature: doctor-command, Property 12: Scan scope
// **Validates: Requirements 6.4, 6.8, 6.11**
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { scanFiles } from './scan.js';
import { createFakePorts } from './testing/fakes.js';
import { githubSecretAssignmentArb, telegramTokenArb } from './testing/secrets.js';

const ROOT = '/repo';

const secretArb = fc.oneof(telegramTokenArb, githubSecretAssignmentArb);
const baseArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);

const testNameArb = fc
  .tuple(baseArb, fc.constantFrom('', '.property'), fc.constantFrom('.test.ts', '.test.tsx', '.test.js', '.test.mjs'))
  .map(([base, mid, ext]) => `${base}${mid}${ext}`);

const otherNameArb = fc.oneof(
  fc.constant('.env.example'),
  fc.tuple(baseArb, fc.constantFrom('.ts', '.tsx', '.js', '.json', '.md', '.env.example', '.test.ts.bak', '.testing.ts', '.spec.ts')).map(([b, e]) => `${b}${e}`),
);

async function scanOne(name: string, content: string) {
  const ports = createFakePorts({ fsOptions: { files: { [`${ROOT}/${name}`]: content } } });
  return scanFiles(ports, ROOT, [name]);
}

describe('scan scope (Property 12)', () => {
  it('reports nothing for test files and exactly one finding for any other file name', async () => {
    await fc.assert(
      fc.asyncProperty(secretArb, testNameArb, otherNameArb, async (secret, testName, otherName) => {
        const inTest = await scanOne(testName, secret);
        const inOther = await scanOne(otherName, secret);
        return inTest.length === 0 && inOther.length === 1 && inOther[0]?.path === otherName;
      }),
      { numRuns: 100 },
    );
  });
});
