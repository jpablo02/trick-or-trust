import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dumpHook } from "./hook-dump.js";

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), "hookdump-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("dumpHook", () => {
  it("writes exactly one line per call", () => {
    const tempDir = temp();
    const base = { label: "star", stdinText: '{"a":1}', event: "PreToolUse", tempDir, now: () => 0 };
    expect(dumpHook(base)).toBe(true);
    const file = join(tempDir, "ttt-probe", "hook-star.jsonl");
    let lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({
      at: "1970-01-01T00:00:00.000Z",
      event: "PreToolUse",
      stdin: '{"a":1}',
    });
    dumpHook(base);
    lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(2);
  });

  it("rejects labels with other characters and writes nothing", () => {
    const tempDir = temp();
    for (const label of ["../x", "a b", "a;b", "", "a.b", undefined]) {
      expect(dumpHook({ label, stdinText: "x", event: undefined, tempDir, now: () => 0 })).toBe(false);
    }
    expect(existsSync(join(tempDir, "ttt-probe"))).toBe(false);
  });

  it("never throws on empty or invalid input and cuts stdin at 64 KiB", () => {
    const tempDir = temp();
    expect(() => dumpHook({ label: "e", stdinText: "", event: undefined, tempDir, now: () => 0 })).not.toThrow();
    expect(() => dumpHook({ label: "e", stdinText: "{not json", event: "x", tempDir, now: () => NaN })).not.toThrow();
    expect(() =>
      dumpHook({ label: "e", stdinText: undefined as unknown as string, event: "x", tempDir: "\0bad", now: () => 0 }),
    ).not.toThrow();
    dumpHook({ label: "big", stdinText: "x".repeat(70000), event: "x", tempDir, now: () => 0 });
    const line = readFileSync(join(tempDir, "ttt-probe", "hook-big.jsonl"), "utf8").trim();
    expect(JSON.parse(line).stdin).toHaveLength(65536);
  });
});
