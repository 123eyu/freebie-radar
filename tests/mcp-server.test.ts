import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RadarClient } from "../mcp/client.ts";
import { compactItem, resolveSince, UNTRUSTED_CONTENT_NOTICE } from "../mcp/projection.ts";
import { createRadarMcpServer, getPackageVersion } from "../mcp/server.ts";
import { READONLY_TOOL_NAMES } from "../mcp/tools.ts";

type RecordedRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  authorization: string | null;
};

function createMockRadarApp() {
  const requests: RecordedRequest[] = [];
  const app = new Hono();

  app.use("/api/*", async (c, next) => {
    requests.push({
      method: c.req.method,
      path: c.req.path,
      query: c.req.query(),
      authorization: c.req.header("authorization") ?? null,
    });
    await next();
  });

  app.get("/api/stats", (c) =>
    c.json({ totals: { total: 42, active: 40, last24h: 12 }, byCategory: [{ category: "ai", n: 15 }] }),
  );
  app.get("/api/taxonomy", (c) =>
    c.json({ categories: [{ key: "ai", label: "AI" }], channels: [{ id: "all", label: "全部" }] }),
  );
  app.get("/api/topics", (c) => c.json({ topics: [{ slug: "ai-deals", title: "AI 羊毛" }] }));

  app.get("/api/items", (c) =>
    c.json({
      total: 1,
      limit: Number(c.req.query("limit") ?? 20),
      offset: Number(c.req.query("offset") ?? 0),
      items: [
        {
          id: 101,
          title: "Free GPU Credits\u0007 for Developers",
          url: "https://example.com/deal/101",
          category: "ai",
          kind: "freebie",
          score: 92,
          is_free: 1,
          codes: ["FREEGPU2026"],
          summary: "A".repeat(320),
          source_id: "linuxdo",
          published_at: "2026-12-30T10:00:00.000Z",
          dupCount: 3,
          raw_html: "<p>very long raw body omitted in compact mode</p>",
        },
      ],
    }),
  );

  app.get("/api/items/101", (c) =>
    c.json({
      id: 101,
      title: "Free GPU Credits\u202E for Developers",
      url: "https://example.com/deal/101",
      category: "ai",
      score: 92,
      body: "Full item\u0007 details\nLine 2",
    }),
  );

  app.get("/api/items/101/related", (c) =>
    c.json({
      items: [
        {
          id: 102,
          title: "Mirror report: Free GPU Credits",
          url: "https://example.org/deal/102",
          category: "ai",
          score: 80,
          source_id: "v2ex",
        },
      ],
    }),
  );

  app.get("/api/hot", (c) =>
    c.json({
      hours: Number(c.req.query("hours") ?? 24),
      clusters: [{ title: "GPU\u0007\u202E Freebie", count: 4 }],
    }),
  );

  app.get("/api/digests", (c) =>
    c.json({
      digests: [
        { key: "2026-12-30", type: "daily", itemCount: 18 },
        { key: "2026-12-22~12-28", type: "weekly", itemCount: 45 },
      ],
    }),
  );

  app.get("/api/digests/2026-12-30", (c) =>
    c.json({ key: "2026-12-30", summary: "Daily digest content", items: [] }),
  );

  app.get("/api/sources", (c) => c.json({ sources: [{ id: "linuxdo", name: "Linux.do", enabled: true }] }));
  app.get("/api/source-quality", (c) =>
    c.json({ days: Number(c.req.query("days") ?? 7), sources: [{ id: "linuxdo", keepRate: 0.88 }] }),
  );

  app.get("/api/bot/items", (c) => {
    if (c.req.header("authorization") !== "Bearer frbot_test_secret") {
      return c.json({ error: "bot token 无效或已撤销" }, 401);
    }
    return c.json({
      items: [
        {
          id: 201,
          title: "Personal Bot Matched Deal",
          url: "https://example.com/bot/201",
          category: "vps",
          kind: "deal",
          score: 88,
        },
      ],
      nextAfter: 201,
    });
  });

  return { app, requests };
}

function parseToolJson(result: { content: Array<{ type: string; text?: string }> }) {
  const first = result.content[0];
  assert.ok(first && first.type === "text" && typeof first.text === "string");
  return JSON.parse(first.text);
}

describe("Resource Radar Read-Only MCP Server", () => {
  it("reads version dynamically from package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    assert.equal(getPackageVersion(), pkg.version);
  });

  it("parses relative since durations without overflow and projects compact items safely", () => {
    const now = Date.parse("2026-12-30T12:00:00.000Z");
    assert.equal(resolveSince("24h", now), "2026-12-29T12:00:00.000Z");
    assert.equal(resolveSince("7d", now), "2026-12-23T12:00:00.000Z");
    assert.equal(resolveSince("2026-12-01", now), "2026-12-01");
    assert.equal(resolveSince("999999999999w", now), "999999999999w");

    const projected = compactItem(
      {
        id: 1,
        title: "Hello\u0007\u202EWorld",
        url: "https://example.com/1",
        summary: "X".repeat(300),
        raw_html: "should_not_exist",
      },
      100,
    ) as Record<string, unknown>;
    assert.equal(projected.title, "HelloWorld");
    assert.equal(typeof projected.summary, "string");
    assert.ok((projected.summary as string).length <= 101);
    assert.equal("raw_html" in projected, false);
  });

  it("exposes strictly the 7 read-only tools and isolates bot credentials", async () => {
    const { app, requests } = createMockRadarApp();
    const radarClient = new RadarClient({
      baseUrl: "http://mock.radar.local",
      botToken: "frbot_test_secret",
      fetchImpl: async (input, init) => app.fetch(new Request(input, init)),
    });

    await assert.rejects(
      () => radarClient.get("/api/stats", { auth: "bot" }),
      /Bot auth scope is restricted to \/api\/bot\/\* routes/,
    );

    const { server, version } = createRadarMcpServer({ client: radarClient });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "mcp-test-client", version: "1.0.0" });

    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);

    try {
      assert.equal(mcpClient.getServerVersion()?.version, version);

      const { tools } = await mcpClient.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [...READONLY_TOOL_NAMES].sort());
      for (const tool of tools) {
        assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be annotated readOnlyHint: true`);
        assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} must be non-destructive`);
      }

      // 1. radar_overview
      const overview = parseToolJson(
        (await mcpClient.callTool({ name: "radar_overview", arguments: { includeTopics: true } })) as never,
      );
      assert.equal(overview.stats.totals.total, 42);
      assert.equal(overview.topics.topics[0].slug, "ai-deals");

      // 2. radar_search_items (compact projection + relative since + untrusted notice)
      const search = parseToolJson(
        (await mcpClient.callTool({
          name: "radar_search_items",
          arguments: { search: "GPU", since: "24h", freeOnly: true, limit: 10 },
        })) as never,
      );
      assert.equal(search._untrustedDataNotice, UNTRUSTED_CONTENT_NOTICE);
      assert.equal(search.items[0].title, "Free GPU Credits for Developers");
      assert.equal("raw_html" in search.items[0], false);
      assert.ok(search.items[0].summary.endsWith("…"));

      // 3. radar_get_item (including recursive control/BiDi char sanitization)
      const detail = parseToolJson(
        (await mcpClient.callTool({ name: "radar_get_item", arguments: { id: 101 } })) as never,
      );
      assert.equal(detail.item.id, 101);
      assert.equal(detail.item.title, "Free GPU Credits for Developers");
      assert.equal(detail.item.body, "Full item details\nLine 2");
      assert.equal(detail.relatedCount, 1);

      // 4. radar_hot_clusters (including recursive control/BiDi char sanitization)
      const hot = parseToolJson(
        (await mcpClient.callTool({ name: "radar_hot_clusters", arguments: { hours: 48 } })) as never,
      );
      assert.equal(hot.hours, 48);
      assert.equal(hot.clusters[0].title, "GPU Freebie");

      // 5. radar_digests ("latest" resolution)
      const digest = parseToolJson(
        (await mcpClient.callTool({ name: "radar_digests", arguments: { key: "latest" } })) as never,
      );
      assert.equal(digest.key, "2026-12-30");

      // 6. radar_sources
      const sources = parseToolJson(
        (await mcpClient.callTool({ name: "radar_sources", arguments: { includeQuality: true, qualityDays: 14 } })) as never,
      );
      assert.equal(sources.sources.sources[0].id, "linuxdo");
      assert.equal(sources.quality.days, 14);

      // 7. radar_bot_pull
      const botPull = parseToolJson(
        (await mcpClient.callTool({ name: "radar_bot_pull", arguments: { limit: 5, sort: "id" } })) as never,
      );
      assert.equal(botPull.items[0].id, 201);

      // Verify strict credential isolation: bot token NEVER sent to non-/api/bot/* routes
      const publicReqs = requests.filter((r) => !r.path.startsWith("/api/bot/"));
      assert.ok(publicReqs.length >= 7);
      for (const req of publicReqs) {
        assert.equal(req.method, "GET", `Expected GET only, got ${req.method} ${req.path}`);
        assert.equal(req.authorization, null, `Bot token leaked to public route ${req.path}`);
      }
      const botReqs = requests.filter((r) => r.path.startsWith("/api/bot/"));
      assert.equal(botReqs.length, 1);
      assert.equal(botReqs[0]?.authorization, "Bearer frbot_test_secret");
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("completes real stdio transport handshake and tool call over subprocess", async () => {
    const httpServer = createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.startsWith("/api/stats")) {
        res.end(JSON.stringify({ totals: { total: 7, active: 7, last24h: 2 } }));
        return;
      }
      if (req.url?.startsWith("/api/taxonomy")) {
        res.end(JSON.stringify({ categories: [{ key: "dev", label: "Dev" }], channels: [] }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = (httpServer.address() as AddressInfo).port;

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "mcp/server.ts"],
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        RADAR_BASE_URL: `http://127.0.0.1:${port}`,
      },
      stderr: "pipe",
    });

    const mcpClient = new Client({ name: "stdio-e2e-client", version: "1.0.0" });
    try {
      await mcpClient.connect(transport);
      const { tools } = await mcpClient.listTools();
      assert.equal(tools.length, 7);
      const res = parseToolJson((await mcpClient.callTool({ name: "radar_overview", arguments: {} })) as never);
      assert.equal(res.stats.totals.total, 7);
    } finally {
      await mcpClient.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});
