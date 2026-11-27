import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createProbeServer, parseName } from "./server.js";

async function connect(name?: string): Promise<Client> {
  const server = name === undefined ? createProbeServer() : createProbeServer(name);
  const client = new Client({ name: "test", version: "0.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

function text(result: unknown): string {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return content[0]?.text ?? "";
}

describe("probe server", () => {
  it("uses the name ttt-pay by default", async () => {
    const client = await connect();
    expect(client.getServerVersion()?.name).toBe("ttt-pay");
  });

  it("--name changes the server name", async () => {
    expect(parseName(["--name", "other"])).toBe("other");
    expect(parseName(["--name=other"])).toBe("other");
    expect(parseName([])).toBe("ttt-pay");
    const client = await connect(parseName(["--name", "other"]));
    expect(client.getServerVersion()?.name).toBe("other");
  });

  it("probe_sleep returns slept <n>", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "probe_sleep", arguments: { seconds: 0 } });
    expect(text(result)).toBe("slept 0");
  });

  it("probe_url echoes only the length", async () => {
    const client = await connect();
    const url = "https://example.test/trick-or-trust?x=1";
    const result = await client.callTool({ name: "probe_url", arguments: { url } });
    expect(text(result)).toBe(`url length ${url.length}`);
    expect(text(result)).not.toContain("trick-or-trust");
  });

  it.each([-1, 401, 1.5, "3"])("rejects invalid seconds %s", async (seconds) => {
    const client = await connect();
    let rejected = false;
    try {
      const result = await client.callTool({ name: "probe_sleep", arguments: { seconds } });
      rejected = (result as { isError?: boolean }).isError === true;
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
  });
});
