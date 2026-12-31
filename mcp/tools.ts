import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { RadarApiError, type RadarClient } from "./client.ts";
import { compactItem, jsonToolResult, resolveSince } from "./projection.ts";

const DIGEST_KEY_RE = /^\d{4}-\d{2}-\d{2}(?:~\d{2}-\d{2})?$/;

const READONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const READONLY_TOOL_NAMES = [
  "radar_overview",
  "radar_search_items",
  "radar_get_item",
  "radar_hot_clusters",
  "radar_digests",
  "radar_sources",
  "radar_bot_pull",
] as const;

function handleToolError(err: unknown) {
  if (err instanceof RadarApiError) {
    return jsonToolResult(
      { error: err.message, status: err.status, details: err.details },
      { isError: true },
    );
  }
  return jsonToolResult(
    { error: err instanceof Error ? err.message : String(err) },
    { isError: true },
  );
}

/**
 * Registers the 7 focused, strictly read-only Resource Radar tools on an official McpServer instance.
 */
export function registerReadOnlyTools(server: McpServer, client: RadarClient): void {
  server.registerTool(
    "radar_overview",
    {
      title: "Site Overview & Taxonomy",
      description:
        "Get Resource Radar site totals, category/kind counts, available channels/presets, and optional topic configs.",
      inputSchema: {
        includeTopics: z.boolean().optional().describe("Include configured reading topics (/api/topics). Default: false."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async ({ includeTopics }) => {
      try {
        const [stats, taxonomy, topics] = await Promise.all([
          client.get("/api/stats"),
          client.get("/api/taxonomy"),
          includeTopics ? client.get("/api/topics").catch(() => null) : Promise.resolve(undefined),
        ]);
        return jsonToolResult({
          baseUrl: client.baseUrl,
          stats,
          taxonomy,
          ...(includeTopics ? { topics } : {}),
        });
      } catch (err) {
        return handleToolError(err);
      }
    },
  );

  server.registerTool(
    "radar_search_items",
    {
      title: "Search Radar Items",
      description:
        "Search and filter Resource Radar items (deals, freebies, open-source releases, news). Supports relative time like since='24h' or '7d' and returns compact items by default.",
      inputSchema: {
        search: z.string().optional().describe("Keyword query matched against title/summary/codes."),
        category: z.string().optional().describe("Category key (e.g. ai, vps, game, pan, tool, dev, news)."),
        kind: z.string().optional().describe("Kind filter (e.g. freebie, deal, project, news)."),
        obtain: z.string().optional().describe("Obtain method filter (e.g. free, promo, trial, open_source)."),
        preset: z.string().optional().describe("Channel preset key from radar_overview taxonomy."),
        topic: z.string().optional().describe("Topic slug from /api/topics."),
        source: z.string().optional().describe("Filter by a specific source_id."),
        since: z.string().optional().describe("Start time: relative ('6h', '24h', '7d') or ISO-8601 timestamp."),
        minScore: z.number().min(0).max(100).optional().describe("Minimum quality score (0-100)."),
        freeOnly: z.boolean().optional().describe("Only return completely free items."),
        maxPrice: z.number().min(0).optional().describe("Maximum price cap."),
        hasCodes: z.boolean().optional().describe("Only return items containing promo/redeem codes."),
        unexpired: z.boolean().optional().describe("Exclude expired items."),
        sort: z
          .enum(["newest", "oldest", "score", "expiring", "price_asc"])
          .optional()
          .describe("Sort order. Default: newest."),
        limit: z.number().int().min(1).max(100).optional().describe("Items per page (1-100). Default: 20."),
        offset: z.number().int().min(0).optional().describe("Pagination offset. Default: 0."),
        merge: z.boolean().optional().describe("Collapse cross-source duplicate clusters. Default: true."),
        compact: z.boolean().optional().describe("Return compact LLM-friendly fields. Default: true."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const res = await client.get<{ total?: number; limit?: number; offset?: number; items?: unknown[] }>("/api/items", {
          query: {
            search: args.search,
            category: args.category,
            kind: args.kind,
            obtain: args.obtain,
            preset: args.preset,
            topic: args.topic,
            source: args.source,
            since: resolveSince(args.since),
            minScore: args.minScore,
            freeOnly: args.freeOnly ? 1 : undefined,
            maxPrice: args.maxPrice,
            hasCodes: args.hasCodes ? 1 : undefined,
            unexpired: args.unexpired ? 1 : undefined,
            sort: args.sort,
            limit: args.limit ?? 20,
            offset: args.offset ?? 0,
            merge: args.merge === undefined ? undefined : args.merge ? 1 : 0,
          },
        });
        const useCompact = args.compact !== false;
        const items = Array.isArray(res.items)
          ? useCompact
            ? res.items.map((item) => compactItem(item))
            : res.items
          : [];
        return jsonToolResult(
          {
            total: res.total ?? items.length,
            limit: res.limit ?? args.limit ?? 20,
            offset: res.offset ?? args.offset ?? 0,
            compact: useCompact,
            items,
          },
          { untrustedExternalContent: true },
        );
      } catch (err) {
        return handleToolError(err);
      }
    },
  );

  server.registerTool(
    "radar_get_item",
    {
      title: "Get Item Details",
      description: "Fetch full details of a single item by numeric ID, optionally including related cross-source reports.",
      inputSchema: {
        id: z.number().int().positive().describe("Numeric item ID."),
        includeRelated: z.boolean().optional().describe("Also fetch related cross-source items (/related). Default: true."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async ({ id, includeRelated }) => {
      try {
        const wantRelated = includeRelated !== false;
        const [item, related] = await Promise.all([
          client.get(`/api/items/${id}`),
          wantRelated ? client.get<{ items?: unknown[] }>(`/api/items/${id}/related`).catch(() => ({ items: [] })) : Promise.resolve(undefined),
        ]);
        return jsonToolResult(
          {
            item,
            ...(wantRelated
              ? {
                  relatedCount: Array.isArray(related?.items) ? related.items.length : 0,
                  related: Array.isArray(related?.items) ? related.items.map((r) => compactItem(r, 160)) : [],
                }
              : {}),
          },
          { untrustedExternalContent: true },
        );
      } catch (err) {
        return handleToolError(err);
      }
    },
  );

  server.registerTool(
    "radar_hot_clusters",
    {
      title: "Hot Event Clusters",
      description: "Get trending multi-source event clusters and hot topics over a recent time window.",
      inputSchema: {
        hours: z.number().int().min(1).max(168).optional().describe("Lookback window in hours (1-168). Default: 24."),
        scope: z.string().optional().describe("Optional scope/channel filter supported by /api/hot."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async ({ hours, scope }) => {
      try {
        const data = await client.get("/api/hot", {
          query: { hours: hours ?? 24, scope },
        });
        return jsonToolResult(data, { untrustedExternalContent: true });
      } catch (err) {
        return handleToolError(err);
      }
    },
  );

  server.registerTool(
    "radar_digests",
    {
      title: "Daily & Weekly Digests",
      description:
        "List available daily/weekly digest archives or read a specific digest by key ('latest', 'YYYY-MM-DD', or 'YYYY-MM-DD~MM-DD').",
      inputSchema: {
        key: z
          .string()
          .optional()
          .describe("Omit to list archives; pass 'latest', 'YYYY-MM-DD' (daily), or 'YYYY-MM-DD~MM-DD' (weekly)."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async ({ key }) => {
      try {
        if (!key) {
          const list = await client.get("/api/digests");
          return jsonToolResult(list);
        }
        let targetKey = key.trim();
        if (targetKey.toLowerCase() === "latest") {
          const list = await client.get<unknown>("/api/digests");
          const entries = Array.isArray(list)
            ? list
            : list && typeof list === "object" && Array.isArray((list as { digests?: unknown[] }).digests)
              ? (list as { digests: unknown[] }).digests
              : [];
          const first = entries[0] as Record<string, unknown> | undefined;
          const resolved =
            typeof first?.key === "string"
              ? first.key
              : typeof first?.date === "string"
                ? first.date
                : undefined;
          if (!resolved) {
            return jsonToolResult({ error: "No archived digests found." }, { isError: true });
          }
          targetKey = resolved;
        }
        if (!DIGEST_KEY_RE.test(targetKey)) {
          return jsonToolResult(
            { error: `Invalid digest key '${targetKey}'. Expected 'latest', 'YYYY-MM-DD', or 'YYYY-MM-DD~MM-DD'.` },
            { isError: true },
          );
        }
        const digest = await client.get(`/api/digests/${targetKey}`);
        return jsonToolResult(digest, { untrustedExternalContent: true });
      } catch (err) {
        return handleToolError(err);
      }
    },
  );

  server.registerTool(
    "radar_sources",
    {
      title: "Data Sources & Quality",
      description: "List configured data sources and optionally include recent source quality metrics.",
      inputSchema: {
        includeQuality: z.boolean().optional().describe("Also fetch /api/source-quality metrics. Default: false."),
        qualityDays: z.number().int().min(1).max(90).optional().describe("Days window for quality metrics (1-90). Default: 7."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async ({ includeQuality, qualityDays }) => {
      try {
        const [sources, quality] = await Promise.all([
          client.get("/api/sources"),
          includeQuality
            ? client.get("/api/source-quality", { query: { days: qualityDays ?? 7 } }).catch(() => null)
            : Promise.resolve(undefined),
        ]);
        return jsonToolResult({
          sources,
          ...(includeQuality ? { quality } : {}),
        });
      } catch (err) {
        return handleToolError(err);
      }
    },
  );

  server.registerTool(
    "radar_bot_pull",
    {
      title: "Pull Personal Bot Feed (Read-Only)",
      description:
        "Read-only pull from /api/bot/items using RADAR_BOT_TOKEN (frbot_...). Supports cursor pagination (sort='id' + after) or score pagination (sort='score' + offset).",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe("Items to pull (1-100). Default: 20."),
        since: z.string().optional().describe("Relative duration ('24h', '7d') or ISO-8601 timestamp."),
        after: z.number().int().min(0).optional().describe("Item ID cursor (only with sort='id')."),
        offset: z.number().int().min(0).optional().describe("Offset pagination (only with sort='score')."),
        sort: z.enum(["id", "score"]).optional().describe("Sort mode: 'id' (default) or 'score'."),
        personal: z.boolean().optional().describe("Enable personal preference reranking. Default: false."),
        compact: z.boolean().optional().describe("Return compact LLM-friendly fields. Default: true."),
      },
      annotations: READONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const res = await client.get<{ items?: unknown[]; [key: string]: unknown }>("/api/bot/items", {
          auth: "bot",
          query: {
            limit: args.limit ?? 20,
            since: resolveSince(args.since),
            after: args.after,
            offset: args.offset,
            sort: args.sort,
            personal: args.personal ? 1 : undefined,
          },
        });
        const useCompact = args.compact !== false;
        const items = Array.isArray(res.items)
          ? useCompact
            ? res.items.map((item) => compactItem(item))
            : res.items
          : [];
        return jsonToolResult(
          {
            ...res,
            compact: useCompact,
            items,
          },
          { untrustedExternalContent: true },
        );
      } catch (err) {
        return handleToolError(err);
      }
    },
  );
}
