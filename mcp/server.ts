import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RadarClient, type RadarClientOptions } from "./client.ts";
import { registerReadOnlyTools } from "./tools.ts";

let cachedVersion: string | null = null;

/**
 * Dynamically reads the version string from root package.json so the MCP server
 * never drifts out of sync with repository releases.
 */
export function getPackageVersion(): string {
  if (cachedVersion) return cachedVersion;
  try {
    const pkgPath = new URL("../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      cachedVersion = parsed.version.trim();
      return cachedVersion;
    }
  } catch {
    // Fallback if package.json is unavailable in a bundled environment
  }
  return "0.0.0";
}

export type CreateRadarMcpServerOptions<TClient extends RadarClient = RadarClient> = {
  client?: TClient;
  clientOptions?: RadarClientOptions;
  name?: string;
  version?: string;
  /** Optional hook for downstream/local extensions to register additional tools cleanly */
  registerExtraTools?: (server: McpServer, client: TClient) => void;
};

/**
 * Creates a configured Resource Radar MCP server (strictly read-only by default).
 */
export function createRadarMcpServer<TClient extends RadarClient = RadarClient>(
  opts: CreateRadarMcpServerOptions<TClient> = {},
): { server: McpServer; client: TClient; version: string } {
  const version = opts.version ?? getPackageVersion();
  const client = (opts.client ?? new RadarClient(opts.clientOptions)) as TClient;
  const server = new McpServer({
    name: opts.name ?? "resource-radar",
    version,
  });

  registerReadOnlyTools(server, client);
  opts.registerExtraTools?.(server, client);

  return { server, client, version };
}

export async function runStdioServer(): Promise<void> {
  const { server } = createRadarMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runStdioServer().catch((err) => {
    console.error("[resource-radar-mcp] fatal:", err);
    process.exit(1);
  });
}
