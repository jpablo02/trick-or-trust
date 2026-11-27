/**
 * Documentation tests (task 17.5).
 * Validates: Requirements 14.5, 14.11, 14.15, 14.16, 14.17, 14.18, 22.6, 22.7, 24.5, 24.6, 24.7, 24.8
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  VAR_AGENT_STORE,
  VAR_BOT_TOKEN,
  VAR_CHAT_ID,
  VAR_DEV,
  VAR_LOG,
  VAR_POLICY,
  VAR_RELAY_ORIGIN,
  VAR_REVOCATIONS,
  VAR_RETRY_COOLDOWN,
  VAR_DENIAL_BURST,
  VAR_WALLET_URL,
  VAR_WORKSPACE_ROOT,
  ENV_FILE_VAR,
} from './config/types.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DOC_PATHS = [
  'packages/guard/README.md',
  'apps/relay/README.md',
  'docs/threat-model.md',
  'docs/kiro-usage.md',
  'packages/guard/hooks/README.md',
];

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), 'utf8');

/** GitHub heading slug: lowercase, drop punctuation except `-` and `_`, spaces to hyphens. */
function slug(heading: string): string {
  return heading
    .replace(/`/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

function stripFences(md: string): string {
  return md.replace(/^```[\s\S]*?^```/gm, '');
}

function anchorsOf(md: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const m of stripFences(md).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slug(m[1] ?? '');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

function linksOf(md: string): string[] {
  const out: string[] = [];
  for (const m of stripFences(md).replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)) {
    out.push(m[1] ?? '');
  }
  return out;
}

describe('documentation links', () => {
  it('slug follows GitHub rules (underscores kept, backticks and slashes dropped)', () => {
    expect(slug('Calls that reach the Crew_Permission_Gate are covered')).toBe(
      'calls-that-reach-the-crew_permission_gate-are-covered',
    );
    expect(slug('Switching with `/agent` to a broader `allowedTools` bypasses the Guard')).toBe(
      'switching-with-agent-to-a-broader-allowedtools-bypasses-the-guard',
    );
  });

  for (const doc of DOC_PATHS) {
    it(`${doc}: every relative link and anchor resolves`, () => {
      const md = read(doc);
      const failures: string[] = [];
      for (const link of linksOf(md)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
        const [pathPart = '', anchor] = link.split('#');
        const target = pathPart === '' ? resolve(ROOT, doc) : resolve(ROOT, dirname(doc), pathPart);
        if (!existsSync(target)) {
          failures.push(`${link}: missing target`);
          continue;
        }
        if (anchor !== undefined && anchor !== '') {
          if (!statSync(target).isFile() || !target.endsWith('.md')) {
            failures.push(`${link}: anchor on a non-markdown target`);
          } else if (!anchorsOf(readFileSync(target, 'utf8')).has(anchor)) {
            failures.push(`${link}: no heading with this anchor`);
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }
});

describe('packages/guard/README.md', () => {
  const md = read('packages/guard/README.md');

  it('documents every loadGuardConfig variable', () => {
    for (const v of [
      VAR_RELAY_ORIGIN,
      VAR_WALLET_URL,
      VAR_BOT_TOKEN,
      VAR_CHAT_ID,
      VAR_AGENT_STORE,
      VAR_POLICY,
      VAR_REVOCATIONS,
      VAR_LOG,
      VAR_WORKSPACE_ROOT,
      VAR_DEV,
      ENV_FILE_VAR,
    ]) {
      expect(md, v).toMatch(new RegExp(`\\|\\s*\`${v}\`\\s*\\|\\s*(required|optional)\\s*\\|`));
    }
    for (const v of [VAR_RELAY_ORIGIN, VAR_WALLET_URL, VAR_BOT_TOKEN, VAR_CHAT_ID]) {
      expect(md, v).toMatch(new RegExp(`\`${v}\`\\s*\\|\\s*required`));
    }
    expect(md).toContain('Guard_Env_File');
  });

  it('documents the approval fatigue variables in the README and guard.env.example', () => {
    const env = read('packages/guard/guard.env.example');
    for (const v of [VAR_RETRY_COOLDOWN, VAR_DENIAL_BURST]) {
      expect(md, v).toMatch(new RegExp(`\\|\\s*\`${v}\`\\s*\\|\\s*optional\\s*\\|`));
      expect(env, v).toContain(v);
    }
    for (const s of ['retry_cooldown', 'owner_paused', 'owner_declined', 'retry-denials.json', '0600']) {
      expect(md, s).toContain(s);
    }
  });

  it('lists every destination path', () => {
    for (const p of [
      '<project>/.kiro/hooks/trick-or-trust-guard.json',
      '~/.kiro/agents/<agent>.json',
      '~/.kiro/crew/hooks.json',
      'your Crew agents directory',
    ]) {
      expect(md, p).toContain(p);
    }
    for (const f of ['hooks/ide.json', 'hooks/cli-v3.json', 'hooks/cli-agent-snippet.json', 'hooks/crew-hooks.json', 'agents/trick-or-trust.json']) {
      expect(md, f).toContain(f);
      expect(existsSync(resolve(ROOT, 'packages/guard', f)), f).toBe(true);
    }
  });

  it('states the timeout and its reason', () => {
    expect(md).toMatch(/300 seconds/);
    expect(md).toMatch(/290 seconds/);
    expect(md).toMatch(/kills a hook at 300/);
    expect(md).toMatch(/before Crew would kill it/);
  });

  it('states the Crew runtime facts', () => {
    expect(md).toContain('cmd.exe');
    expect(md).toMatch(/working directory is the Crew gateway/);
    expect(md).toMatch(/allow-list/);
    for (const v of ['PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'USERPROFILE', 'KIROCREW_HOME']) {
      expect(md, v).toContain(`\`${v}\``);
    }
  });

  it('states the title-versus-canonical-id rule', () => {
    expect(md).toMatch(/Title versus canonical id/);
    expect(md).toMatch(/title/);
    expect(md).toMatch(/canonical tool id/);
    for (const id of ['execute_bash', 'fs_write', '*trick-or-trust*']) expect(md).toContain(id);
  });

  it('states gate coverage', () => {
    expect(md).toContain('Telegram');
    expect(md).toContain('WhatsApp');
    expect(md).toContain('/yolo');
    expect(md).toMatch(/failing closed/);
  });

  it('recommends approval mode auto with its reason', () => {
    expect(md).toMatch(/approval mode to `auto`/);
    expect(md).toMatch(/hijacked account/);
    expect(md).toMatch(/proves nothing/);
  });

  it('tells the user to run the Crew bot with the Agent_Spec', () => {
    expect(md).toMatch(/Run the Crew bot with the Agent_Spec/);
    expect(md).toContain('agents/trick-or-trust.json');
  });

  it('links to the three Crew coverage headings in the threat model', () => {
    const threat = anchorsOf(read('docs/threat-model.md'));
    const wanted = linksOf(md).filter((l) => l.startsWith('../../docs/threat-model.md#'));
    expect(wanted).toHaveLength(3);
    for (const l of wanted) expect(threat.has(l.split('#')[1] ?? ''), l).toBe(true);
  });

  it('never uses npx', () => {
    expect(md).not.toMatch(/\bnpx\b/);
  });
});

describe('docs/threat-model.md', () => {
  const md = read('docs/threat-model.md');
  it('has the Kiro Crew coverage section with three headed statements', () => {
    expect(md).toMatch(/^## Kiro Crew coverage$/m);
    expect(md).toMatch(/^### Calls that reach the Crew_Permission_Gate are covered$/m);
    expect(md).toMatch(/^### Pre_Approved_Tools are not covered$/m);
    expect(md).toMatch(/^### Switching with `\/agent` to a broader `allowedTools` bypasses the Guard$/m);
  });
  it('names the pre-approved tools, the setting and the Governance_Ceiling', () => {
    for (const s of ['web_fetch', 'web_search', 'send_message', 'mcp.honour_auto_approve', 'Governance_Ceiling', 'administrator']) {
      expect(md, s).toContain(s);
    }
  });
  it('documents the accepted Relay risks', () => {
    expect(md).toMatch(/^### The Relay is untrusted$/m);
    expect(md).toMatch(/leaked id|id leak|knows? (a|the) (challenge )?id/i);
    expect(md).toMatch(/denial/i);
  });
});

describe('docs/kiro-usage.md', () => {
  const md = read('docs/kiro-usage.md');
  const section = md.slice(md.indexOf('## Guard (guard and relay)'));
  const rows = section.split('\n').filter((l) => l.startsWith('|'));
  const row = (kind: string, needle: string): string | undefined =>
    rows.find((r) => r.startsWith(`| ${kind} |`) && r.includes(needle));

  it('has the five entries, each with a description', () => {
    const entries: Array<[string, string]> = [
      ['Spec', '.kiro/specs/guard'],
      ['Hooks', 'PreToolUse'],
      ['Hooks', 'crew-hooks.json'],
      ['Steering', 'product.md'],
      ['Crew', 'trick-or-trust.json'],
      ['Property-based testing', '54'],
    ];
    for (const [kind, needle] of entries) {
      const r = row(kind, needle);
      expect(r, `${kind} ${needle}`).toBeDefined();
      const description = (r ?? '').split('|')[3] ?? '';
      expect(description.trim().split(/\s+/).length, `${kind} description`).toBeGreaterThan(8);
    }
  });
});

describe('apps/relay/README.md', () => {
  const md = read('apps/relay/README.md');
  it('documents routes, configuration, commands and the untrusted design', () => {
    for (const h of ['## Untrusted transport', '## Routes', '## Configuration', '## Run and build']) {
      expect(md, h).toContain(h);
    }
    for (const v of ['RELAY_ALLOWED_ORIGINS', 'RELAY_RATE_LIMIT_PER_MINUTE', 'RELAY_MAX_CHALLENGES', 'RELAY_MAX_POLLS', 'PORT']) {
      expect(md, v).toContain(v);
    }
    expect(md).toContain('pnpm --filter @trick-or-trust/relay');
  });
});

describe('docs added by this spec', () => {
  it('never use npx', () => {
    for (const doc of DOC_PATHS) expect(read(doc), doc).not.toMatch(/\bnpx\b/);
  });
});

describe('docs changed by wallet-approval-flow-ux', () => {
  const CHANGED = [
    'docs/local-e2e.md',
    'docs/kiro-usage.md',
    'docs/threat-model.md',
    'packages/guard/README.md',
    'apps/wallet/README.md',
    'apps/relay/README.md',
  ];

  it('never use npx (Requirements 16.13, 17.7)', () => {
    // The phrase "never `npx`" is a prohibition, not a use.
    for (const doc of CHANGED) expect(read(doc).replace(/never `npx`/gi, ''), doc).not.toMatch(/\bnpx\b/);
  });

  it('local-e2e.md covers the Bind_Text line, the bind entry point and the warnings (17.1 to 17.3)', () => {
    const md = read('docs/local-e2e.md');
    expect(md).toContain('trickortrust://bind?');
    expect(md).toContain('Bind a new agent');
    expect(md).toContain('Long command');
    expect(md).toContain('Hidden characters');
    expect(md).toContain('Trojan Source');
    expect(md).toContain('I understand part of this command is hidden or changed');
  });

  it('guard and wallet READMEs mention the Bind_Text line and "Bind a new agent" (17.4)', () => {
    for (const doc of ['packages/guard/README.md', 'apps/wallet/README.md']) {
      const md = read(doc);
      expect(md, doc).toContain('trickortrust://bind?');
      expect(md, doc).toContain('Bind a new agent');
      expect(md, doc).toContain('Trojan Source');
    }
  });

  it('wallet and relay READMEs state that the 404 stays identical (17.4)', () => {
    expect(read('apps/relay/README.md')).toMatch(/404 stays identical/);
    expect(read('apps/wallet/README.md')).toMatch(/same 404 for every/);
  });

  it('threat-model.md covers Trojan Source and the hidden tail (17.6)', () => {
    const md = read('docs/threat-model.md');
    expect(md).toContain('Trojan Source');
    expect(md).toContain('Hidden tail');
    expect(md).toMatch(/Acknowledgement/);
  });

  it('kiro-usage.md lists this spec (17.5)', () => {
    expect(read('docs/kiro-usage.md')).toContain('.kiro/specs/wallet-approval-flow-ux');
  });
});

describe('docs of agent-key-store-protection (task 15.5)', () => {
  /** Collapse whitespace so a phrase still matches when a line wraps. */
  const flat = (rel: string): string => read(rel).replace(/\s+/g, ' ');

  it('README describes protect, the protection line, key formats and the checks (Req 18.1, 18.9)', () => {
    const md = flat('packages/guard/README.md');
    for (const s of [
      'ttt-agent protect',
      'protection: strong',
      'protection: weak',
      'protection: mode-only',
      'Key file formats',
      '**V1**',
      '**V2**',
      'Path_Check_Mode',
      '--check-paths',
      'Mention_Check',
      'Store_In_Workspace warning',
      'DPAPI time per Guard run',
      'about 0.3 s more',
      'the folder keeps mode 0700',
      'the files keep mode 0600',
    ]) {
      expect(md, s).toContain(s);
    }
  });

  it('threat model holds the Live_Verification_Record facts (Req 1.1 to 1.8)', () => {
    const md = flat('docs/threat-model.md');
    expect(md).toContain('### Live_Verification_Record (2026-11-23)');
    for (const s of [
      'Kiro Crew 0.13.0',
      'Windows 11',
      'default agent `kirocrew`',
      '`acp_backend` empty',
      '`tool_name` is "Read File"',
      '`tool_name` is "Grep Search"',
      'no path field',
      '`glob` | Not observed',
      '`tool_input` fields are unverified',
      'Do not retry on your own',
      'the agent did not retry',
      'A tool listed in `allowedTools` bypassing the gate',
      '`toolsSettings.read.deniedPaths`',
      'Crew documentation',
      'matcher names versus display names',
    ]) {
      expect(md.toLowerCase(), s).toContain(s.toLowerCase());
    }
  });

  it('threat model states layers and residual risks (Req 1.7, 18.3 to 18.7)', () => {
    const md = flat('docs/threat-model.md');
    for (const s of [
      'Other accounts and inherited groups',
      'A copy of the file taken to another user or another machine',
      "The agent's own file tools",
      'whose input names the store path',
      'malware that runs as the same Windows user',
      'The shell is a separate path',
      '`grep` searches only the Crew workspace',
      'inside the Workspace_Root',
      'the Agent_Spec `trick-or-trust.json` lists none of `fs_read`, `grep` and `glob`',
    ]) {
      expect(md, s).toContain(s);
    }
  });

  it('local-e2e.md runs protect after init and before the first Guard run (Req 18.2)', () => {
    const md = flat('docs/local-e2e.md');
    expect(md).toContain('agent.js protect');
    expect(md).toContain('Do this after `init` and before the first Guard run');
    expect(md.indexOf('agent.js init')).toBeGreaterThan(-1);
    expect(md.indexOf('agent.js protect')).toBeGreaterThan(md.indexOf('agent.js init'));
  });

  it('kiro-usage.md documents the Kiro features of this spec (Req 18.8)', () => {
    const md = flat('docs/kiro-usage.md');
    const section = md.slice(md.indexOf('## Agent key store protection'));
    expect(section.length).toBeGreaterThan(0);
    for (const s of [
      '.kiro/specs/agent-key-store-protection',
      '| Hooks |',
      '`--check-paths=',
      '| Property-based testing |',
      '| Check of the Crew docs |',
      '| Live check against Kiro Crew 0.13.0 |',
      '2026-11-23',
    ]) {
      expect(section, s).toContain(s);
    }
  });
});

describe('docs of guard-retry-key-bind-fixes (task 3.10)', () => {
  const flat = (rel: string): string => read(rel).replace(/\s+/g, ' ');
  const FIELDS = ['explanation', 'summary', 'description', 'reason', 'title', 'comment', 'note', 'purpose'];
  const FINGERPRINT_HINT =
    'This looks like a fingerprint. --owner needs your full DID: in the Wallet, open Identity and press Copy.';

  it('local-e2e.md covers bind with a protected key, the fingerprint hint and the 7-day warning', () => {
    const md = flat('docs/local-e2e.md');
    for (const s of [
      'works with the protected key',
      'no extra flag',
      'cannot be decrypted',
      'full Owner DID',
      FINGERPRINT_HINT,
      '7 days or fewer',
      'Run "ttt-agent bind" again.',
    ]) {
      expect(md, s).toContain(s);
    }
  });

  it('guard README covers the action key, the fields log member and the new messages', () => {
    const md = flat('packages/guard/README.md');
    for (const s of [
      'same executed content',
      ...FIELDS.map((f) => `\`${f}\``),
      '`fields` member',
      'names only, never values',
      'reads a protected (V2) key through DPAPI',
      'Undecryptable key',
      'Missing key',
      FINGERPRINT_HINT,
    ]) {
      expect(md, s).toContain(s);
    }
  });

  it('threat model says the hash covers executed content and names the residual risk', () => {
    const md = flat('docs/threat-model.md');
    for (const s of [
      'covers only the executed content',
      'Descriptive text and shell whitespace are ignored',
      'Changing the executed content evades the cooldown',
      'burst limit across all actions is the control',
    ]) {
      expect(md, s).toContain(s);
    }
  });

  it('kiro-usage.md notes the spec, its tests and the caller audit', () => {
    const md = flat('docs/kiro-usage.md');
    expect(md).toContain('.kiro/specs/guard-retry-key-bind-fixes');
    expect(md).toContain('bug condition exploration tests');
    expect(md).toContain('Key reader audit');
  });
});

describe('docs of agent-payments (task 8.2 and 8.3)', () => {
  const flat = (rel: string): string => read(rel).replace(/\s+/g, ' ');
  it('threat-model.md has the Agent payments section with every Requirement 17.1 item and the probe record', () => {
    const raw = read('docs/threat-model.md');
    expect(raw).toMatch(/^## Agent payments$/m);
    expect(raw).toMatch(/^### Live verification record \(probe\)$/m);
    const md = flat('docs/threat-model.md');
    for (const s of [
      'Hijacked chat account spending inside a mandate',
      'Hostile or changing seller',
      'Compromised agent choosing the URL',
      'Race on the daily limit',
      'Tampering with the Spend_Ledger or Mandate_Store',
      'Theft of the Pay_Key by same-user malware',
      'Untrusted Relay',
      'Stale local revocation list',
      'Approval fatigue',
      'The Spend_Window edge',
      'The testnet-only rule',
      'The paid notice',
      'Stale lock reclaim race',
      'Reserved but unsigned amounts',
      "The library's own cap",
      'Probe date: 2026-11-26',
      'Kiro Crew 0.13.1',
      'Kiro IDE 1.5.11',
      'including YOLO',
    ]) {
      expect(md, s).toContain(s);
    }
    // Later specs (gatekeeper) add their own "to confirm after the live run" markers in their own sections.
    const start = raw.search(/^## Agent payments$/m);
    const rest = raw.slice(start + 1);
    const next = rest.search(/^## /m);
    const section = next === -1 ? rest : rest.slice(0, next);
    expect(section).not.toMatch(/to confirm/i);
  });
  it('kiro-usage.md has the Agent payments section', () => {
    const md = flat('docs/kiro-usage.md');
    for (const s of ['## Agent payments', '.kiro/specs/agent-payments', 'BLOCKED Gate P', 'tools/mcp-probe', 'ttt-pay', 'Kiro Power', 'Agent payments properties']) {
      expect(md, s).toContain(s);
    }
  });
});
