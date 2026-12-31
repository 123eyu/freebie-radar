import assert from "node:assert/strict";
import { test } from "node:test";

const now = Date.now();
const nowSec = Math.floor(now / 1000);

const hits = [
  {
    objectID: "41000001",
    title: "Anthropic ships Claude 4.5 with longer context",
    url: "https://www.anthropic.com/news/claude-4-5",
    author: "pg",
    points: 1000,
    num_comments: 813,
    created_at_i: nowSec - 3600,
  },
  {
    objectID: "41000002",
    title: "Ask HN: What are you building with local LLMs?",
    url: null,
    author: "someone",
    points: 120,
    num_comments: 215,
    created_at_i: nowSec - 7200,
  },
  {
    objectID: "41000001",
    title: "Anthropic ships Claude 4.5 with longer context",
    url: "https://www.anthropic.com/news/claude-4-5",
    author: "pg",
    points: 1000,
    num_comments: 813,
    created_at_i: nowSec - 3600,
  },
];

function makeCtx(responses: Record<string, unknown>) {
  const urls: string[] = [];
  return {
    urls,
    ctx: {
      sourceId: "hn-ai-discuss",
      config: { queries: ["AI", "Claude"], minPoints: 50, maxAgeHours: 72, limitPerQuery: 20 },
      cursor: null,
      maxItems: 50,
      http: {
        async json(url: string) {
          urls.push(url);
          return { status: 200, data: responses[url] ?? { hits: [] } };
        },
      },
      log: () => {},
    },
  };
}

test("hnCollector：生成 HN 讨论页链接、保留真实点赞/评论数并按 objectID 去重", async () => {
  const { hnCollector } = await import("../src/server/collectors/hn.ts");
  const { urls, ctx } = makeCtx({});
  // 按实际请求 URL 注入数据（两条查询都返回同一批 hits 测试去重）
  ctx.http.json = async (url: string) => {
    urls.push(url);
    return { status: 200, data: { hits } };
  };
  const res = await hnCollector.collect(ctx as never);
  assert.equal(res.items.length, 2, "重复 objectID 去重");
  assert.equal(urls.length, 2);
  assert.match(decodeURIComponent(urls[0]!), /numericFilters=created_at_i>\d+,points>=50/, "带时间窗口与最低分过滤");
  const first = res.items[0]!;
  assert.equal(first.externalId, "hn-41000001");
  assert.equal(first.url, "https://news.ycombinator.com/item?id=41000001", "讨论帖 URL 不与新闻原文撞 UNIQUE(url_key)");
  assert.equal(first.kindHint, "info");
  assert.equal(first.categoryHint, "tech");
  assert.deepEqual(first.tags, ["hn"]);
  assert.equal((first.raw as Record<string, unknown>).points, 1000);
  assert.equal((first.raw as Record<string, unknown>).num_comments, 813);
  assert.equal((first.raw as Record<string, unknown>).targetUrl, "https://www.anthropic.com/news/claude-4-5");
  const selfPost = res.items[1]!;
  assert.equal(selfPost.url, "https://news.ycombinator.com/item?id=41000002");
  assert.equal((selfPost.raw as Record<string, unknown>).targetUrl, null);
});

test("hnCollector：全部查询失败才抛出，单查询失败记录 degraded", async () => {
  const { hnCollector } = await import("../src/server/collectors/hn.ts");
  const { ctx } = makeCtx({});
  let n = 0;
  ctx.http.json = async () => {
    n += 1;
    if (n === 1) throw new Error("boom");
    return { status: 200, data: { hits: [hits[0]] } };
  };
  const ok = await hnCollector.collect(ctx as never);
  assert.equal(ok.items.length, 1);
  assert.match(ok.degraded ?? "", /boom/);
  ctx.http.json = async () => { throw new Error("down"); };
  await assert.rejects(() => hnCollector.collect(ctx as never), /全部 Hacker News 查询失败/);
});

test("enrichItem：HN 高分帖基础分 ≥55、随 points 单调不爆表", async () => {
  const { enrichItem } = await import("../src/server/enrich/index.ts");
  const makeRaw = (points: number) => ({
    externalId: `hn-${points}`,
    url: `https://news.ycombinator.com/item?id=${points}`,
    title: `OpenAI releases a new reasoning model ${points}`,
    summary: `HN 热议 · ${points} 分 · 10 评论`,
    kindHint: "info" as const,
    categoryHint: "tech" as const,
    tags: ["hn"],
    raw: { hn: true, objectID: String(points), points, num_comments: 10 },
  });
  const e100 = await enrichItem(makeRaw(100), "hn-ai-discuss");
  const e1000 = await enrichItem(makeRaw(1000), "hn-ai-discuss");
  const e100000 = await enrichItem(makeRaw(100000), "hn-ai-discuss");
  assert.ok(e100 && e1000 && e100000);
  assert.ok(e100.baseScore >= 55, `points=100 基础分应 >=55，实际 ${e100.baseScore}`);
  assert.ok(e100.baseScore <= e1000.baseScore && e1000.baseScore <= e100000.baseScore, "随点赞数单调不减");
  assert.ok(e100000.baseScore <= 90, "不超过 90 分上限");
});

test("parseItemEngagement：合法/损坏/空 raw JSON 均安全，微博与 HN 合计正确", async () => {
  const { parseItemEngagement } = await import("../src/server/topic-pulse.ts");
  assert.deepEqual(parseItemEngagement(null), { points: 0, comments: 0, engagement: 0 });
  assert.deepEqual(parseItemEngagement(""), { points: 0, comments: 0, engagement: 0 });
  assert.deepEqual(parseItemEngagement("{not json"), { points: 0, comments: 0, engagement: 0 });
  assert.deepEqual(parseItemEngagement("[]"), { points: 0, comments: 0, engagement: 0 });
  assert.deepEqual(parseItemEngagement(JSON.stringify({ points: 300, num_comments: 120, attitudes: 0 })), {
    points: 300, comments: 120, engagement: 420,
  });
  assert.deepEqual(parseItemEngagement(JSON.stringify({ attitudes: 50, reposts: 20, comments: 30 })), {
    points: 50, comments: 50, engagement: 100,
  });
  assert.deepEqual(parseItemEngagement(JSON.stringify({ points: -5, num_comments: "999", attitudes: 1e9 })), {
    points: 100000, comments: 0, engagement: 100000,
  });
});

test("computePulseClusters：社区互动抬升 heat 且封顶不爆表，SEEDS 含默认关闭的 HN 源", async () => {
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  const { SEEDS } = await import("../src/server/collectors/index.ts");
  const seed = SEEDS.find((s) => s.id === "hn-ai-discuss");
  assert.ok(seed, "SEEDS 应包含 hn-ai-discuss");
  assert.equal(seed.kind, "hn");
  assert.equal(seed.enabled, false, "默认关闭");

  const row = (id: number, raw: string | null) => ({
    id, title: "Anthropic Claude 4.5 发布并引发社区热议", summary: null, image_url: null,
    url: `https://news.ycombinator.com/item?id=${id}`, url_key: `hn-${id}`, source_id: "hn-ai-discuss",
    category: "tech", kind: "info", score: 80, ai_quality: null, ts: new Date(now - 3_600_000).toISOString(),
    tsMs: now - 3_600_000, publishedAt: null, raw,
  });
  const plain = computePulseClusters([row(1, null)], 24, now);
  const medium = computePulseClusters([row(2, JSON.stringify({ hn: true, points: 300, num_comments: 120 }))], 24, now);
  const huge = computePulseClusters([row(3, JSON.stringify({ hn: true, points: 100000, num_comments: 100000 }))], 24, now);
  assert.equal(plain.length, 1);
  assert.equal(medium[0]!.engagement, 420);
  assert.equal(medium[0]!.commentCount, 120);
  assert.ok(medium[0]!.heat > plain[0]!.heat, "真实社区互动应提升热度");
  assert.ok(huge[0]!.heat <= 999 && huge[0]!.heat <= 400, `互动封顶后热度不应爆表，实际 ${huge[0]!.heat}`);
});
