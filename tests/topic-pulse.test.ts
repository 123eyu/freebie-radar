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

test("cleanPulseSummary 清理 HN 元数据尾巴；热点榜默认按 heat 单调降序", async () => {
  const { cleanPulseSummary } = await import("../src/server/topic-pulse.ts");
  assert.equal(cleanPulseSummary("HN 热议 · 3090 分 · 813 评论 · 原文讨论 Claude 新特性 · 原帖链接：", "另一条标题"), "原文讨论 Claude 新特性");
  assert.equal(cleanPulseSummary("HN 热议 · 1240 分 · 428 评论 · 原帖链接：", "Show HN: Local LLM"), "");
  const res = await app.request("/api/topics/pulse?topicId=llm&hours=24");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { items: { heat: number }[] };
  assert.ok(body.items.length >= 1);
  for (let i = 1; i < body.items.length; i++) {
    assert.ok(body.items[i - 1]!.heat >= body.items[i]!.heat, "热点榜按展示热度单调降序");
  }
});

test("cleanPulseSummary 剥除纯镜像 URL 串与开头裸链接前缀", async () => {
  const { cleanPulseSummary } = await import("../src/server/topic-pulse.ts");
  assert.equal(cleanPulseSummary("https://archive.ph/G6gAj , https://unwall.app/www.nytimes.com/2026/12/30/a", "SpaceX used Anthropic AI to train Grok"), "");
  assert.equal(cleanPulseSummary("https://example.com/a 员工改用个人账号继续训练报道", "SpaceX used"), "员工改用个人账号继续训练报道");
});

const pulseRow = (id: number, title: string, sourceId: string, hoursAgo: number, extra: Record<string, unknown> = {}) => {
  const tsMs = Date.now() - hoursAgo * 3_600_000;
  return {
    id,
    title,
    summary: null,
    url: `https://example.com/p/${id}`,
    url_key: `example.com/p/${id}`,
    image_url: null,
    source_id: sourceId,
    category: "ai",
    kind: "info",
    score: 85,
    ai_quality: null,
    canonicalId: null,
    ts: new Date(tsMs).toISOString(),
    tsMs,
    ...extra,
  };
};

test("canonicalId 跨语言强制聚簇并让多源热度与指标重算", async () => {
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  const rows = [
    pulseRow(801, "马斯克被曝利用 Anthropic 模型训练 Grok 遭封禁", "rss-ithome", 2, { canonicalId: 777 }),
    pulseRow(802, "SpaceX covertly used Anthropic AI to train Grok", "rss-hnrss", 3, { canonicalId: 777 }),
    pulseRow(803, "OpenAI 公布全新推理模型路线图", "rss-qbitai", 2),
  ];
  const clusters = computePulseClusters(rows, 24, Date.now());
  assert.equal(clusters.length, 2, "canonical_id 相同的中英文报道聚为一簇");
  const merged = clusters.find((c) => c.reports.some((r) => r.id === 801))!;
  assert.equal(merged.sourceCount, 2);
  assert.equal(merged.itemCount, 2);
  assert.equal(merged.engagement, 0);
  assert.ok(merged.heat > clusters.find((c) => c.sourceCount === 1)!.heat, "多源簇热度高于单源簇");
});

test("mergeCrossLanguageGroups：实体桥接跨语言合并，但拦截版本冲突与泛实体误合并", async () => {
  const { mergeCrossLanguageGroups } = await import("../src/server/topic-pulse.ts");
  const groups = [
    [
      pulseRow(810, "纽约时报报道 SpaceX 用 Claude 回答训练 Grok，Anthropic 封禁后双方仍保持算力合作", "rss-deepflood", 2),
      pulseRow(811, "SpaceX covertly used Anthropic AI to train Grok", "rss-hnrss", 2),
    ],
    [pulseRow(812, "Claude 4.5 发布 1M 上下文与新工具", "rss-ithome", 2)],
    [pulseRow(813, "Claude 4.6 发布 2M 上下文与新工具", "rss-qbitai", 2)],
    [pulseRow(814, "Claude 偷偷采集电脑指纹，Anthropic 遭用户起诉", "rss-geekpark", 2)],
  ];
  const merged = mergeCrossLanguageGroups(groups);
  assert.equal(merged.length, 4, "仅同一 SpaceX/Grok 事件的中英文报道合并，其余三簇保持独立");
  assert.equal(merged.find((g) => g.some((r) => r.id === 810))?.length, 2);
  assert.equal(merged.find((g) => g.some((r) => r.id === 812))?.length, 1, "不同版本不合并");
  assert.equal(merged.find((g) => g.some((r) => r.id === 814))?.length, 1, "仅共享泛实体 Anthropic/Claude 不合并");
});

test("标题别名表在热点榜聚簇时生效", async () => {
  const db = await import("../src/server/db.ts");
  const { refreshTitleAliasMap } = await import("../src/server/enrich/alias.ts");
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  db.run(
    `INSERT OR REPLACE INTO title_aliases(alias, canonical) VALUES(?, ?)`,
    "somethingsomething训练风波", "spacex grok anthropic训练风波",
  );
  refreshTitleAliasMap();
  const rows = [
    pulseRow(820, "SpaceX Grok Anthropic 训练风波", "rss-ithome", 2),
    pulseRow(821, "SomethingSomething 训练风波", "rss-nodeseek", 2),
  ];
  const clusters = computePulseClusters(rows, 24, Date.now());
  assert.equal(clusters.length, 1, "别名映射到同一主键后合并");
  assert.equal(clusters[0]!.sourceCount, 2);
});

test("preferZhTitle 开关：纯英文未合并簇按 0.72 折算热度并让中文簇排在前面", async () => {
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  const nowMs = Date.now();
  const rows = [
    pulseRow(830, "Anthropic ships Claude 4.5 with 1M context and new agent tooling", "hn-ai-discuss", 2, {
      score: 90,
      raw: JSON.stringify({ hn: true, points: 900, num_comments: 400 }),
    }),
    pulseRow(831, "玉渊潭天：智谱等国产大模型企业正推进国产芯片适配工作", "rss-qbitai", 2, { score: 82 }),
  ];
  const zh = computePulseClusters(rows, 24, nowMs, { preferZhTitle: true });
  assert.equal(zh.length, 2);
  assert.match(zh[0]!.title, /[\u4e00-\u9fff]/, "中文簇排在前面");
  assert.ok(zh[0]!.heat > zh[1]!.heat, "折算后中文热度高于英文簇");
  for (let i = 1; i < zh.length; i += 1) assert.ok(zh[i - 1]!.heat >= zh[i]!.heat, "展示热度严格单调降序");

  const raw = computePulseClusters(rows, 24, nowMs, { preferZhTitle: false });
  assert.equal(raw[0]!.leadId, 830, "关闭开关时英文高分帖仍排第一");
  assert.ok(raw[0]!.heat > zh[1]!.heat, "开关生效于折算而非写死分数");
});

test("preferZhTitle 同簇优先取中文标题作为代表卡片，且 heat 质量分输入仍用组内最高分", async () => {
  const { computePulseClusters } = await import("../src/server/topic-pulse.ts");
  const nowMs = Date.now();
  const rows = [
    pulseRow(840, "SpaceX covertly used Anthropic AI to train Grok", "rss-hnrss", 2, { score: 92 }),
    pulseRow(841, "纽约时报报道 SpaceX 用 Claude 回答训练 Grok，Anthropic 封禁后双方仍保持算力合作", "rss-deepflood", 3, { score: 78 }),
  ];
  const withZh = computePulseClusters(rows, 24, nowMs, { preferZhTitle: true });
  const withoutZh = computePulseClusters(rows, 24, nowMs, { preferZhTitle: false });
  assert.equal(withZh.length, 1, "中英文同事件合并为一簇");
  assert.equal(withZh[0]!.leadId, 841);
  assert.match(withZh[0]!.title, /[\u4e00-\u9fff]/, "代表标题为中文报道");
  assert.equal(withZh[0]!.heat, withoutZh[0]!.heat, "换中文 lead 不改变组内最高质量分输入");
});
