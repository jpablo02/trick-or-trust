import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export const DEFAULT_SERVER_NAME = "ttt-pay";

export function createProbeServer(name: string = DEFAULT_SERVER_NAME): McpServer {
  const server = new McpServer({ name, version: "0.0.0" });

  server.registerTool(
    "probe_sleep",
    {
      description: "Waits the given number of seconds, then returns. Used to measure the MCP tool timeout.",
      inputSchema: { seconds: z.number().int().min(0).max(400) },
    },
    async ({ seconds }) => {
      await delay(seconds * 1000);
      return { content: [{ type: "text", text: `slept ${seconds}` }] };
    },
  );

  server.registerTool(
    "probe_url",
    {
      description: "Returns at once and echoes only the length of the URL.",
      inputSchema: { url: z.string() },
    },
    async ({ url }) => ({ content: [{ type: "text", text: `url length ${url.length}` }] }),
  );

  return server;
}

/** Reads `--name <value>` or `--name=<value>`; falls back to the default. */
export function parseName(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--name") {
      const value = argv[i + 1];
      if (value === undefined || value === "") throw new Error("--name needs a value");
      return value;
    }
    if (arg !== undefined && arg.startsWith("--name=")) {
      const value = arg.slice("--name=".length);
      if (value === "") throw new Error("--name needs a value");
      return value;
    }
  }
  return DEFAULT_SERVER_NAME;
}

async function main(): Promise<void> {
  const server = createProbeServer(parseName(process.argv.slice(2)));
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error: unknown) => {
    process.stderr.write(`mcp-probe: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
