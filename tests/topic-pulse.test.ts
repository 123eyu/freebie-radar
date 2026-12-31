import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { Hono } from "hono";

let app: Hono;
let closeDb: () => void;

const insert = (db: typeof import("../src/server/db.ts"), id: number, sourceId: string, title: string, hoursAgo: number, score = 85, kind = "info") => {
  const ts = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  db.run(
    `INSERT INTO items(id,source_id,external_id,url,url_key,title,title_key,category,kind,score,is_free,obtain,status,summary,ai_keep,first_seen_at,last_seen_at,published_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, sourceId, `p-${id}`, `https://example.com/p/${id}`, `example.com/p/${id}`, title, title, "ai", kind, score, 0, "paid", "active", `${title} 的详细报道内容`, 1, ts, ts, ts,
  );
};

before(async () => {
  Object.assign(process.env, {
    DATABASE_PATH: ":memory:",
    SITE_MODE: "public",
    NODE_ENV: "test",
    ADMIN_TOKEN: "pulse-test-admin",
    ADMIN_HOSTS: "localhost,admin.example",
    AI_BASE_URL: "",
    AI_MODEL: "",
    PUSH_CHANNEL: "none",
    ENABLE_SCHEDULER: "false",
    RATE_LIMIT_ENABLED: "false",
  });
  const db = await import("../src/server/db.ts");
  const { registerApi } = await import("../src/server/routes.ts");
  db.migrate();
  app = new Hono();
  registerApi(app);
  closeDb = db.closeDb;

  insert(db, 1, "rss-qbitai", "Anthropic 发布新一代 Claude 模型", 2, 90, "news");
  insert(db, 2, "rss-ithome", "Anthropic 发布新一代 Claude 模型 正式推出", 3, 86, "news");
  insert(db, 3, "rss-openai-blog", "OpenAI 公布全新推理模型路线图", 5, 88, "info");
  insert(db, 4, "rss-qbitai", "低分灌水标题广告推广", 1, 20, "info");
  // 资讯默认排除源样本（llm 出厂 kindMode=news、keywords 含 OpenAI）
  insert(db, 21, "rss-smzdm", "OpenAI LLM 优惠汇总", 1, 95, "info");
  insert(db, 22, "tg-cn-deals", "OpenAI LLM 优惠汇总", 2, 95, "info");
  // 缓存键隔离样本：同关键词但形态不同
  insert(db, 23, "rss-qbitai", "Claude 免费额度上线", 1, 90, "freebie");
  insert(db, 31, "pulse-a", "PULSEKW 命中 A 源", 2, 90, "news");
  insert(db, 32, "pulse-a", "A 源其他新闻", 2, 85, "news");
  insert(db, 33, "pulse-b", "PULSEKW 命中 B 源", 3, 85, "news");
});

after(() => { closeDb?.(); });

test("GET /api/topics/pulse 公开可读，返回聚簇事件、时间轴、热议词与来源分布", async () => {
  const res = await app.request("/api/topics/pulse?topicId=llm&hours=24");
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    hours: number;
    items: { title: string; heat: number; sourceCount: number; reports: unknown[] }[];
    timeline: { label: string; count: number; sources: number }[];
    topWords: { w: string; n: number }[];
    topSources: { source_id: string; count: number }[];
  };
  assert.equal(body.hours, 24);
  assert.equal(body.timeline.length, 24, "24 小时时间轴桶应为 24 个");
  assert.ok(Array.isArray(body.topWords) && Array.isArray(body.topSources));
  // 低分 score=20 的内容不应进入热点榜
  assert.ok(!body.items.some((it) => it.title.includes("低分灌水")), "低分内容被过滤");
  assert.ok(body.items.length >= 1, "应有热点事件");
  for (const it of body.items) {
    assert.ok(it.heat > 0 && it.sourceCount >= 1 && it.reports.length >= 1);
  }
});

test("未知 topic 返回 404；本地自定义主题通过 spec 参数也能出热度榜", async () => {
  const r404 = await app.request("/api/topics/pulse?topicId=not-a-topic");
  assert.equal(r404.status, 404);

  const spec = encodeURIComponent(JSON.stringify({
    name: "Claude 专属",
    keywords: ["Claude"],
    kindMode: "news",
  }));
  const res = await app.request(`/api/topics/pulse?topicId=custom-1&hours=24&spec=${spec}`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { items: { title: string }[] };
  assert.ok(body.items.length >= 1);
  assert.ok(body.items.every((it) => it.title.includes("Claude") || it.title.includes("Anthropic")));
});

test("computePulseClusters 聚合同事不同来源、按热度降序并统计独立来源数", async () => {
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const mk = (id: number, source_id: string, title: string, hAgo: number, score: number) => ({
    id, source_id, title, url: `https://ex.com/${id}`, summary: "摘要", image_url: null, category: "ai", kind: "info",
    score, ai_quality: 4, ts: new Date(now - hAgo * 3600e3).toISOString(), tsMs: now - hAgo * 3600e3, publishedAt: null, urlKey: null,
  });
  const rows = [
    mk(1, "s1", "Gemini 4 发布", 1, 90),
    mk(2, "s2", "Gemini 4 发布", 2, 85),
    mk(3, "s3", "Gemini 4 发布", 3, 85),
    mk(4, "s1", "其他小新闻", 1, 60),
  ];
  const clusters = computePulseClusters(rows, 24, now);
  assert.equal(clusters.length, 2, "同一事件三个来源合成一簇");
  assert.equal(clusters[0]!.title, "Gemini 4 发布");
  assert.equal(clusters[0]!.sourceCount, 3, "真实独立来源数为 3 而不是合并条数");
  assert.equal(clusters[0]!.itemCount, 3);
  assert.equal(clusters[0]!.spark.length, 12);
  assert.ok(clusters[0]!.heat > clusters[1]!.heat, "多源热议热度高于单源消息");
});

test("buildTopicPulseWhere 尊重主题自定义 minScore", async () => {
  const { buildTopicPulseWhere } = await import("../src/server/topic-pulse.ts");
  const { clause, params } = buildTopicPulseWhere({
    id: "x", name: "测试", keywords: ["AI"], kindMode: "news", minScore: 80, order: 0,
  }, Date.now() - 86400e3, 55);
  assert.ok(clause.includes("COALESCE(score, 0) >= ?"));
  assert.ok(params.includes(80), "使用主题配置的 minScore=80 而非默认 55");
});

test("computePulseClusters 收紧涨跌口径，并让多源簇排在单源高分簇前面", async () => {
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const mk = (id: number, source_id: string, title: string, hAgo: number, score: number) => ({
    id, source_id, title, url: `https://ex.com/${id}`, summary: "摘要", image_url: null, category: "ai", kind: "info",
    score, ai_quality: 4, ts: new Date(now - hAgo * 3600e3).toISOString(), tsMs: now - hAgo * 3600e3, publishedAt: null, urlKey: null,
  });

  // 前窗口只有 1 个来源，当前 3 个来源：不产虚高涨幅，也不标「热」
  const rising = computePulseClusters([
    mk(1, "s1", "Gemini 4 发布", 30, 90),
    mk(2, "s1", "Gemini 4 发布", 1, 90),
    mk(3, "s2", "Gemini 4 发布", 2, 85),
    mk(4, "s3", "Gemini 4 发布", 3, 85),
  ], 24, now);
  assert.equal(rising.length, 1);
  assert.equal(rising[0]!.deltaPct, null, "prevSrcCount=1 不计算 deltaPct");
  assert.notEqual(rising[0]!.trendTag, "热", "单源前窗口不标「热」");

  // 前窗口 2 源、当前 1 源：不产负跌幅
  const falling = computePulseClusters([
    mk(10, "s1", "Solo 消息发布", 30, 90),
    mk(11, "s2", "Solo 消息发布", 31, 90),
    mk(12, "s1", "Solo 消息发布", 1, 90),
  ], 24, now);
  assert.equal(falling.length, 1);
  assert.equal(falling[0]!.deltaPct, null, "来源回落不产生负 deltaPct");

  // 单源高分（98）单篇 vs 双源普通分（70/70）：多源簇在前
  const mixed = computePulseClusters([
    mk(20, "s1", "独家高分报道", 1, 98),
    mk(21, "s2", "双源联合报道", 2, 70),
    mk(22, "s3", "双源联合报道", 3, 70),
  ], 24, now);
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0]!.sourceCount, 2, "多源簇排在单源高分簇前面");
  assert.equal(mixed[1]!.sourceCount, 1);
});

test("/api/topics/pulse 缓存键包含完整 topic 规则：同 topicId/关键词不同形态与排除规则不串缓存", async () => {
  const fetchPulse = async (spec: Record<string, unknown>) => {
    const res = await app.request(`/api/topics/pulse?topicId=cache-probe&hours=36&spec=${encodeURIComponent(JSON.stringify(spec))}`);
    assert.equal(res.status, 200);
    return (await res.json()) as { items: { title: string; reports: { source_id: string }[] }[]; topSources: { source_id: string; count: number }[] };
  };
  const news = await fetchPulse({ name: "缓存探针", keywords: ["Claude"], kindMode: "news" });
  assert.ok(news.items.some((it) => it.title.includes("Anthropic 发布新一代 Claude 模型")), "news 包含资讯报道");
  assert.ok(!news.items.some((it) => it.title.includes("Claude 免费额度上线")), "news 不含 freebie 报道");

  const deals = await fetchPulse({ name: "缓存探针", keywords: ["Claude"], kindMode: "deals" });
  assert.ok(deals.items.some((it) => it.title.includes("Claude 免费额度上线")), "deals 命中 freebie 报道，未串 news 缓存");
  assert.ok(!deals.items.some((it) => it.title.includes("Anthropic 发布新一代 Claude 模型")), "deals 不含 news 报道");

  const excluding = await fetchPulse({ name: "缓存探针", keywords: ["Claude"], kindMode: "news", excludeSourceIds: ["rss-ithome"] });
  assert.ok(!excluding.items.some((it) => it.reports.some((r) => r.source_id === "rss-ithome")), "excludeSourceIds 生效，未串缓存");
  assert.ok(!excluding.topSources.some((s) => s.source_id === "rss-ithome"));
});

test("资讯主题默认排除 rss-smzdm 与 tg-cn-deals，可由 excludeSourceIds 覆盖", async () => {
  const pulse = async (spec?: Record<string, unknown>) => {
    const q = spec ? `&spec=${encodeURIComponent(JSON.stringify(spec))}` : "";
    const res = await app.request(`/api/topics/pulse?topicId=llm&hours=24${q}`);
    assert.equal(res.status, 200);
    return (await res.json()) as { items: { reports: { source_id: string }[] }[]; topSources: { source_id: string; count: number }[] };
  };
  const sourcesOf = (body: Awaited<ReturnType<typeof pulse>>) => new Set(body.items.flatMap((it) => it.reports.map((r) => r.source_id)));

  const def = await pulse();
  assert.ok(!sourcesOf(def).has("rss-smzdm"), "默认排除 rss-smzdm");
  assert.ok(!sourcesOf(def).has("tg-cn-deals"), "默认排除 tg-cn-deals");

  const cleared = await pulse({ name: "大模型追踪", keywords: ["OpenAI"], kindMode: "news", excludeSourceIds: [] });
  assert.ok(sourcesOf(cleared).has("rss-smzdm"), "显式 [] 允许 smzdm");
  assert.ok(sourcesOf(cleared).has("tg-cn-deals"), "显式 [] 允许 tg-cn-deals");

  const partial = await pulse({ name: "大模型追踪", keywords: ["OpenAI"], kindMode: "news", excludeSourceIds: ["rss-smzdm"] });
  assert.ok(!sourcesOf(partial).has("rss-smzdm"), "显式排除 smzdm");
  assert.ok(sourcesOf(partial).has("tg-cn-deals"), "仅排除 smzdm，不误伤 tg-cn-deals");
});

test("sourceKeywordOnly 交集模式：热点榜只在勾选来源内匹配关键词", async () => {
  const fetchPulse = async (spec: Record<string, unknown>) => {
    const res = await app.request(`/api/topics/pulse?topicId=intersect-pulse&hours=24&spec=${encodeURIComponent(JSON.stringify(spec))}`);
    assert.equal(res.status, 200);
    return (await res.json()) as { items: { reports: { source_id: string; title: string }[] }[] };
  };
  const base = { name: "脉冲交集探针", sourceIds: ["pulse-a"], keywords: ["PULSEKW"], kindMode: "news" };
  const titlesOf = (body: Awaited<ReturnType<typeof fetchPulse>>) => body.items.flatMap((it) => it.reports.map((r) => r.title)).sort();

  const union = titlesOf(await fetchPulse(base));
  assert.deepEqual(union, ["A 源其他新闻", "PULSEKW 命中 A 源", "PULSEKW 命中 B 源"].sort(), "并集：来源全收 + 关键词补充");

  const inter = titlesOf(await fetchPulse({ ...base, sourceKeywordOnly: true }));
  assert.deepEqual(inter, ["PULSEKW 命中 A 源"], "交集：只保留 A 源且命中关键词的行");

  const { buildTopicPulseWhere } = await import("../src/server/topic-pulse.ts");
  const { clause, params } = buildTopicPulseWhere({
    id: "x", name: "交集", sourceIds: ["pulse-a"], keywords: ["PULSEKW"], sourceKeywordOnly: true, kindMode: "news", order: 0,
  }, Date.now() - 86400e3, 55);
  assert.ok(clause.includes("source_id IN (?) AND ((instr(lower(COALESCE(title,'')), ?) > 0) AND topic_kw_match_any"), "交集条件用 AND 连接来源与关键词");
  const srcIdx = params.indexOf("pulse-a");
  assert.deepEqual(params.slice(srcIdx, srcIdx + 3), ["pulse-a", "pulsekw", JSON.stringify(["PULSEKW"])], "参数顺序先来源后关键词");
});
