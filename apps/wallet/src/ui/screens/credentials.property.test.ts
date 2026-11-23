import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ConfigError, ConfigResult } from '../../config.js';
import { text } from '../messages.js';
import { issuerLabel } from './Credentials.js';

const errorArb = fc.constantFrom<ConfigError>(
  'registry_origin_missing',
  'registry_origin_invalid',
  'registry_did_missing',
  'registry_did_invalid',
);

const didArb = fc.string({ minLength: 1, maxLength: 40 }).map((s) => `did:jwk:${s}`);

const okConfigArb = (did: string): ConfigResult =>
  ({ ok: true, value: { registryOrigin: 'https://registry.example', registryDid: did } }) as ConfigResult;

describe('issuerLabel properties', () => {
  // Feature: wallet-approval-flow-ux, Property 18: The issuer label depends only on equality with the Registry
  it('Property 18: Registry label iff config is valid and issuer equals registryDid', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }),
        fc.oneof(
          didArb.map(okConfigArb),
          errorArb.map((error): ConfigResult => ({ ok: false, error }) as ConfigResult),
        ),
        fc.boolean(),
        (issuer, config, useRegistryDid) => {
          // Half of the time, force an equal issuer so the positive branch is exercised.
          const subject = useRegistryDid && config.ok ? config.value.registryDid : issuer;
          const expectedRegistry = config.ok && subject === config.value.registryDid;
          expect(issuerLabel(subject, config)).toBe(
            expectedRegistry ? text.credentials.issuedByRegistry : text.credentials.issuedByUnknown,
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('Property 18: an invalid config never yields the Registry label', () => {
    fc.assert(
      fc.property(fc.string(), errorArb, (issuer, error) => {
        expect(issuerLabel(issuer, { ok: false, error } as ConfigResult)).toBe(text.credentials.issuedByUnknown);
      }),
      { numRuns: 100 },
    );
  });
});
