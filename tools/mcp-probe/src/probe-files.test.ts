import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..", "..");

interface Hook {
  [key: string]: unknown;
  id: string;
  matcher: string;
  command: string;
}

function readHooks(path: string): Hook[] {
  return (JSON.parse(readFileSync(path, "utf8")) as { hooks: Hook[] }).hooks;
}

const template = readHooks(join(root, "probe-hooks.template.json"));
const guard = readHooks(join(repo, "packages", "guard", "hooks", "crew-hooks.json"));
const probeMd = readFileSync(join(root, "PROBE.md"), "utf8");

describe("probe-hooks.template.json", () => {
  it("has exactly the five probe matchers and ttt-probe- ids", () => {
    expect(template).toHaveLength(5);
    expect(template.map((h) => h.matcher)).toEqual(["*", "ttt-pay", "@ttt-pay", "ttt-pay*", "*trick-or-trust*"]);
    for (const h of template) expect(h.id.startsWith("ttt-probe-")).toBe(true);
  });

  it("uses the Guard hook field set and PreToolUse", () => {
    const fields = Object.keys(guard[0]!).sort();
    for (const h of template) {
      expect(Object.keys(h).sort()).toEqual(fields);
      expect(h["event"]).toBe("PreToolUse");
    }
  });

  it("has plain commands with the PROBE_ROOT placeholder and a label", () => {
    const labels = ["p-star", "p-exact", "p-at", "p-prefix", "p-guardglob"];
    template.forEach((h, i) => {
      expect(h.command).not.toMatch(/[&|;<>^%`]|\$\(/);
      expect(h.command).not.toMatch(/^\s*\w+=/);
      expect(h.command).toContain("{{PROBE_ROOT}}");
      expect(h.command.endsWith(` ${labels[i]}`)).toBe(true);
    });
  });
});

describe("PROBE.md", () => {
  it("mentions the key terms of every step", () => {
    const terms = [
      "pnpm --filter @trick-or-trust/mcp-probe build",
      "dist\\server.js",
      "dist\\hook-dump.js",
      "{{PROBE_ROOT}}",
      "Quit",
      "ttt-probe-",
      "Customize",
      "probe_url",
      "probe_sleep",
      "305",
      "%TEMP%\\ttt-probe",
      "*trick-or-trust*",
      "tool_name",
      "auto",
      "Telegram",
      "--name trick-or-trust-probe",
      ".kiro/settings/mcp.json",
      "acp_backend",
      "probe recorded",
      "Troubleshooting",
    ];
    for (const t of terms) expect(probeMd, t).toContain(t);
    for (let n = 0; n <= 10; n++) expect(probeMd).toMatch(new RegExp(`^## ${n}\\. `, "m"));
  });
});
