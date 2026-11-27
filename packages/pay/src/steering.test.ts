// agent-payments task 4.1 (Requirements 1.1 to 1.7): the steering files state the payment, theme and
// supply-chain rules, so every later spec and agent session follows them.
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readRepoFile, REPO_ROOT } from './testing/repo-root.js';

const NETWORK = 'eip155:84532';
const ASSET = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

const product = readRepoFile('.kiro/steering/product.md');
const tech = readRepoFile('.kiro/steering/tech.md');
const structure = readRepoFile('.kiro/steering/structure.md');

function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  if (start < 0) return '';
  const rest = text.slice(start + heading.length);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('steering files', () => {
  it('exist as product.md, structure.md and tech.md', () => {
    const files = readdirSync(`${REPO_ROOT}.kiro/steering`).filter((name) => name.endsWith('.md'));
    expect(files).toEqual(expect.arrayContaining(['product.md', 'structure.md', 'tech.md']));
  });
});

describe('product.md (Requirements 1.1 to 1.5)', () => {
  it('does not list payments as a non-goal', () => {
    const nonGoals = section(product, '## Non-goals');
    expect(nonGoals).not.toBe('');
    expect(nonGoals).not.toMatch(/no payments?\b/i);
    expect(nonGoals).not.toMatch(/payments?[^.\n]*(out of scope|not in scope|not supported)/i);
    expect(nonGoals).toMatch(/payments exist only on a testnet/i);
  });

  it('states testnet only, Base Sepolia, test USDC, never mainnet and never real money', () => {
    expect(product).toContain(NETWORK);
    expect(product).toContain(ASSET);
    expect(product).toMatch(/testnet only/i);
    expect(product).toMatch(/never mainnet/i);
    expect(product).toMatch(/never real (money|funds)/i);
  });

  it('describes the Gatekeeper as the verifier in front of an x402 shop, details in the gatekeeper spec', () => {
    expect(product).toMatch(/\| Gatekeeper \| Verifier placed in front of a third party's x402 shop/);
    expect(product).toMatch(/gatekeeper spec/i);
  });

  it('sets the Frankenstein lab theme with stitched and signed pieces and an own ghost guide', () => {
    expect(product).toMatch(/Frankenstein lab/);
    expect(product).toContain('"stitched and signed"');
    expect(product).toMatch(/our own friendly ghost/i);
  });

  it('forbids Kiro\'s ghost mascot and the Universal Frankenstein monster look', () => {
    expect(product).toMatch(/Never Kiro's ghost mascot/);
    expect(product).toMatch(/never a lookalike/i);
    expect(product).toMatch(/Never the Universal Frankenstein monster look/);
    expect(product).toContain('green skin, flat head, neck bolts');
  });

  it('forbids demonic or occult imagery', () => {
    expect(product).toMatch(/No demonic or occult imagery/i);
  });

  it('keeps money limits as deterministic code', () => {
    expect(product).toMatch(/Money limits are deterministic code too/);
  });
});

describe('tech.md (Requirements 1.6, 1.7)', () => {
  const payments = section(tech, '## Payments (x402, testnet only)');

  it('allow-lists exactly Base Sepolia and its test USDC and fails closed', () => {
    expect(payments).toContain(NETWORK);
    expect(payments).toContain(ASSET);
    expect(payments).toMatch(/scheme `exact`/);
    expect(payments).toMatch(/fail closed/i);
    expect(payments).toMatch(/Never mainnet, never real money/);
  });

  it('pins the x402 stack, viem and hono to exact versions', () => {
    expect(payments).toMatch(/`@x402\/core`, `@x402\/evm`, `@x402\/fetch` and `@x402\/hono` \*\*2\.31\.0\*\*/);
    expect(payments).toMatch(/`viem` \*\*2\.58\.0\*\*/);
    expect(payments).toMatch(/`hono` \*\*4\.13\.19\*\*/);
  });

  it('pays through onBeforePaymentCreation, with integer amounts and a protected key', () => {
    expect(payments).toContain('onBeforePaymentCreation');
    expect(payments).toMatch(/Amounts are integers in USDC base units\. No floats\./);
    expect(payments).toMatch(/protected agent store/);
    expect(payments).toMatch(/Never print it, log it or put it in a test/);
  });

  it('treats the seller response body as untrusted data', () => {
    expect(payments).toMatch(/seller's response body is untrusted data/i);
  });

  it('states the supply-chain rule: exact pins, 7 days, a written reason, no npx', () => {
    const supply = section(tech, '## Supply chain');
    expect(supply).toMatch(/Pin \*\*exact\*\* versions/);
    expect(supply).toMatch(/no `\^`, no `~`, no ranges, no `latest`/);
    expect(supply).toMatch(/at least 7 days ago/);
    expect(supply).toContain('minimumReleaseAgeExclude');
    expect(tech).toMatch(/\*\*Never use `npx`\*\*/);
  });

  it('names the payment tool as an MCP server in packages/pay', () => {
    expect(tech).toMatch(/Payment tool:\*\* an MCP server in `packages\/pay`/);
  });
});

describe('structure.md (Requirement 7.11 direction of dependencies)', () => {
  it('lists packages/pay with the ttt-pay server and CLI', () => {
    expect(structure).toMatch(/^\s+pay\/\s+Payment tool for the agent: MCP server \(ttt-pay\)/m);
    expect(structure).toContain('testnet only');
  });

  it('says pay depends on seal and reuses guard, and nothing depends on pay', () => {
    expect(structure).toContain(
      '`packages/pay` depends on `packages/seal` and reuses exports of `packages/guard`; neither of them depends on `packages/pay`.',
    );
  });

  it('keeps the Seal free of network and UI code', () => {
    expect(structure).toMatch(/`packages\/seal` has no network or UI code/);
  });

  it('puts tests next to the code', () => {
    expect(structure).toMatch(/Tests live next to the code \(`\*\.test\.ts`\)/);
    expect(structure).toMatch(/property-based tests in `\*\.property\.test\.ts`/);
  });
});

describe('dependency direction in the packages', () => {
  const dependsOn = (manifest: string, name: string): boolean => {
    const parsed = JSON.parse(readRepoFile(manifest)) as Record<string, Record<string, string> | undefined>;
    return ['dependencies', 'devDependencies', 'peerDependencies'].some((s) => parsed[s]?.[name] !== undefined);
  };

  it('neither the Seal nor the Guard depends on the pay package', () => {
    expect(dependsOn('packages/seal/package.json', '@trick-or-trust/pay')).toBe(false);
    expect(dependsOn('packages/guard/package.json', '@trick-or-trust/pay')).toBe(false);
  });

  it('the pay package depends on the Seal and the Guard', () => {
    expect(dependsOn('packages/pay/package.json', '@trick-or-trust/seal')).toBe(true);
    expect(dependsOn('packages/pay/package.json', '@trick-or-trust/guard')).toBe(true);
  });
});
