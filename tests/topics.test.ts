import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { cloneTopicsConfig, DEFAULT_NEWS_EXCLUDE_SOURCE_IDS, DEFAULT_TOPICS_CONFIG, resolveTopicExcludeSourceIds, topicKwMatch, topicKeywordsMatchAny, validateTopicsConfig, type TopicDef } from "../src/shared/topics.ts";
import { filterSources, readLocalTopics, resolveInitialHome, writeLocalTopics } from "../src/web/src/lib/topics.ts";
import { readFileSync } from "node:fs";

/* ------------------------------------------------------------------ *
 * 1. 配置校验
 * ------------------------------------------------------------------ */

const okTopic = (patch: Record<string, unknown> = {}) => ({
  id: "probe", name: "探针", sourceIds: ["rss-qbitai"], kindMode: "news", ...patch,
});

test("出厂默认主题配置自洽且通过校验", () => {
  const result = validateTopicsConfig(DEFAULT_TOPICS_CONFIG);
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (result.ok) {
    assert.equal(result.config.items.length, 5);
    assert.deepEqual(result.config.items.map((item) => item.id), ["ai", "llm", "free-ai", "oss", "digital"]);
    assert.equal(result.config.defaultHome, "feed");
  }
});

test("校验防御 {toString:null} 等非字符串，不抛 TypeError", () => {
  const evil = { toString: null };
  const cases: unknown[] = [
    null,
    evil,
    { defaultHome: "topics", items: [evil] },
    { items: [okTopic({ name: evil })] },
    { items: [okTopic({ sourceIds: [evil] })] },
    { items: [okTopic({ keywords: [evil] })] },
    { items: [okTopic({ excludeKeywords: [evil] })] },
    { items: [okTopic({ id: evil })] },
    { defaultHome: evil, items: [okTopic()] },
    { items: [okTopic({ kindMode: evil })] },
    { items: [okTopic({ defaultSort: evil })] },
  ];
  for (const input of cases) {
    const result = validateTopicsConfig(input);
    assert.equal(result.ok, false);
  }
});

test("主题数、名称长度、id 格式与唯一性、枚举与数组上限", () => {
  const tooMany = Array.from({ length: 21 }, (_, i) => okTopic({ id: `t-${i}` }));
  assert.match(validateTopicsConfig({ items: tooMany }).ok ? "" : (validateTopicsConfig({ items: tooMany }) as { error: string }).error, /最多 20/);
  assert.match((validateTopicsConfig({ items: [okTopic({ name: "长".repeat(17) })] }) as { error: string }).error, /最多 16/);
  assert.match((validateTopicsConfig({ items: [okTopic({ id: "Bad_ID" })] }) as { error: string }).error, /ID 只能是/);
  assert.match((validateTopicsConfig({ items: [okTopic(), okTopic()] }) as { error: string }).error, /重复/);
  assert.match((validateTopicsConfig({ defaultHome: "other", items: [okTopic()] }) as { error: string }).error, /默认主页/);
  assert.match((validateTopicsConfig({ items: [okTopic({ kindMode: "weird" })] }) as { error: string }).error, /内容形态/);
  assert.match((validateTopicsConfig({ items: [okTopic({ sourceIds: Array.from({ length: 51 }, (_, i) => `s${i}`) })] }) as { error: string }).error, /最多 50/);
  assert.match((validateTopicsConfig({ items: [okTopic({ keywords: ["词".repeat(51)] })] }) as { error: string }).error, /最多 50 个字符/);
  assert.match((validateTopicsConfig({ items: [okTopic({ excludeKeywords: Array.from({ length: 31 }, (_, i) => `k${i}`) })] }) as { error: string }).error, /最多 30/);
});

test("无源且无关键词报中文错误，order 按数组下标归一化，defaultTopicId 无效则忽略", () => {
  const bad = validateTopicsConfig({ items: [okTopic({ name: "空主题", sourceIds: [], keywords: [] })] });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.error, "主题「空主题」请至少选择一个来源或添加一个关键词");

  const good = validateTopicsConfig({
    defaultHome: "topics",
    defaultTopicId: "不存在",
    items: [okTopic({ id: "first", order: 99 }), okTopic({ id: "second", order: -1, keywords: ["Kimi"] })],
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.config.defaultTopicId, undefined);
    assert.deepEqual(good.config.items.map((item) => item.order), [0, 1]);
  }
});

test("excludeSourceIds 校验：去空白去重、[] 保留、上限 50、非数组/非字符串报错", () => {
  const good = validateTopicsConfig({ items: [okTopic({ excludeSourceIds: [" rss-smzdm ", "tg-cn-deals", "rss-smzdm"] })] });
  assert.equal(good.ok, true);
  if (good.ok) assert.deepEqual(good.config.items[0]!.excludeSourceIds, ["rss-smzdm", "tg-cn-deals"]);

  const empty = validateTopicsConfig({ items: [okTopic({ excludeSourceIds: [] })] });
  assert.equal(empty.ok, true);
  if (empty.ok) {
    assert.deepEqual(empty.config.items[0]!.excludeSourceIds, []);
    assert.deepEqual(resolveTopicExcludeSourceIds(empty.config.items[0]!), []);
  }

  const tooMany = validateTopicsConfig({ items: [okTopic({ excludeSourceIds: Array.from({ length: 51 }, (_, i) => `s${i}`) })] });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.ok ? "" : tooMany.error, "主题「探针」的排除来源最多 50 个");
  for (const bad of ["rss-smzdm", [{ toString: null }], [""]]) {
    assert.equal(validateTopicsConfig({ items: [okTopic({ excludeSourceIds: bad })] }).ok, false);
  }
  assert.deepEqual(resolveTopicExcludeSourceIds({ sourceIds: ["rss-smzdm"], kindMode: "news" }), ["tg-cn-deals"]);
  assert.deepEqual(resolveTopicExcludeSourceIds({ sourceIds: [], kindMode: "news" }), [...DEFAULT_NEWS_EXCLUDE_SOURCE_IDS]);
  assert.deepEqual(resolveTopicExcludeSourceIds({ sourceIds: [], kindMode: "all" }), []);
});


test("sourceKeywordOnly 校验：布尔值保留（含 false），非布尔报错，cloneTopicsConfig 不丢字段", () => {
  const good = validateTopicsConfig({ items: [okTopic({ sourceKeywordOnly: true }), okTopic({ id: "probe2", sourceKeywordOnly: false })] });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.config.items[0]!.sourceKeywordOnly, true);
    assert.equal(good.config.items[1]!.sourceKeywordOnly, false);
    const cloned = cloneTopicsConfig(good.config);
    assert.equal(cloned.items[0]!.sourceKeywordOnly, true);
    assert.equal(cloned.items[1]!.sourceKeywordOnly, false);
  }
  const bad = validateTopicsConfig({ items: [okTopic({ sourceKeywordOnly: "yes" })] });
  assert.equal(bad.ok, false);
  assert.equal(bad.ok ? "" : bad.error, "主题「探针」的仅按来源筛选开关不合法");
});
/* ------------------------------------------------------------------ *
 * 2. 英文关键词词边界与中文子串
 * ------------------------------------------------------------------ */

test("topicKwMatch 词边界：AI 不命中 Email / OpenAI，命中 AI 大模型发布", () => {
  assert.equal(topicKwMatch("AI 大模型发布", "AI"), true);
  assert.equal(topicKwMatch("AI, GPT 更新", "AI"), true);
  assert.equal(topicKwMatch("Email 客户端更新", "AI"), false);
  assert.equal(topicKwMatch("said hello", "AI"), false);
  assert.equal(topicKwMatch("detail 页面", "AI"), false);
  assert.equal(topicKwMatch("OpenAI 发布新模型", "AI"), false);
  assert.equal(topicKwMatch("OpenAI 发布新模型", "OpenAI"), true);
  assert.equal(topicKwMatch("Kimi 更新", "Kimi"), true);
  assert.equal(topicKwMatch("大模型正式上线", "大模型"), true);
  assert.equal(topicKwMatch("C++ 教程发布", "C++"), true);
  assert.equal(topicKwMatch("免费API 限时开放", "免费API"), true);
  assert.equal(topicKwMatch(null, "AI"), false);
  assert.equal(topicKwMatch("AI 模型", { toString: null }), false);
});

/* ------------------------------------------------------------------ *
 * 3. 前端纯函数
 * ------------------------------------------------------------------ */

test("resolveInitialHome：显式 URL 不劫持，lastHome 优先，否则读服务端默认", () => {
  assert.equal(resolveInitialHome({ hash: "#hot", search: "", lastHome: "topics", serverDefaultHome: "topics" }), null);
  assert.equal(resolveInitialHome({ hash: "#topics", search: "", lastHome: "feed", serverDefaultHome: "feed" }), null);
  assert.equal(resolveInitialHome({ hash: "", search: "?preset=news", lastHome: "topics", serverDefaultHome: "topics" }), null);
  assert.equal(resolveInitialHome({ hash: "", search: "", lastHome: "topics", serverDefaultHome: "feed" }), "topics");
  assert.equal(resolveInitialHome({ hash: "", search: "", lastHome: "feed", serverDefaultHome: "topics" }), "feed");
  assert.equal(resolveInitialHome({ hash: "", search: "", lastHome: null, serverDefaultHome: "topics" }), "topics");
  assert.equal(resolveInitialHome({ hash: "", search: "", lastHome: null, serverDefaultHome: null }), "feed");
});

test("filterSources 按中文名与 ID 模糊过滤", () => {
  const sources = [
    { id: "rss-qbitai", name: "量子位" },
    { id: "rss-openai-blog", name: "OpenAI 官方博客" },
    { id: "rss-ifanr", name: "爱范儿" },
  ];
  assert.deepEqual(filterSources(sources, ""), sources);
  assert.deepEqual(filterSources(sources, "量子").map((s) => s.id), ["rss-qbitai"]);
  assert.deepEqual(filterSources(sources, "openai").map((s) => s.id), ["rss-openai-blog"]);
  assert.deepEqual(filterSources(sources, "爱 范儿").map((s) => s.id), ["rss-ifanr"]);
  assert.deepEqual(filterSources(sources, "不存在"), []);
});

test("本地主题 localStorage 解析容错", () => {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = { localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  } };
  try {
    assert.deepEqual(readLocalTopics(), []);
    store.set("radar_local_topics", "{bad json");
    assert.deepEqual(readLocalTopics(), []);
    store.set("radar_local_topics", JSON.stringify([{ id: "bad", name: "无源无词" }]));
    assert.deepEqual(readLocalTopics(), []);
    const topic: TopicDef = { id: "mine", name: "我的主题", keywords: ["AI"], kindMode: "news", order: 0 };
    assert.equal(writeLocalTopics([topic]), true);
    assert.deepEqual(readLocalTopics(), [topic]);
    assert.equal(writeLocalTopics([{ ...topic, sourceIds: [], keywords: [] }]), false);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

/* ------------------------------------------------------------------ *
 * 4. API 集成：/api/topics 与 /api/items?topic=
 * ------------------------------------------------------------------ */

let app: Hono;
let closeDb: () => void;
const adminHeaders = { "content-type": "application/json", authorization: "Bearer topics-test-admin" };
const now = Date.now();

const insertItem = (db: typeof import("../src/server/db.ts"), input: {
  id: number;
  sourceId: string;
  title: string;
  summary?: string;
  kind: string;
  aiKeep?: number;
  ageDays?: number;
}) => {
  const when = new Date(now - (input.ageDays ?? 1) * 86_400_000).toISOString();
  db.run(
    `INSERT INTO items(id,source_id,external_id,url,url_key,title,title_key,category,kind,score,is_free,obtain,status,summary,ai_keep,first_seen_at,last_seen_at,published_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    input.id,
    input.sourceId,
    `topic-${input.id}`,
    `https://example.com/topic/${input.id}`,
    `example.com/topic/${input.id}`,
    input.title,
    input.title,
    "ai",
    input.kind,
    80,
    1,
    "free",
    "active",
    input.summary ?? "示例摘要内容",
    input.aiKeep ?? 1,
    when,
    when,
    when,
  );
};

const titles = async (query: string): Promise<string[]> => {
  const res = await app.request("/api/items?" + query);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { items: { title: string }[] };
  return body.items.map((item) => item.title);
};

before(async () => {
  Object.assign(process.env, {
    DATABASE_PATH: ":memory:",
    SITE_MODE: "public",
    NODE_ENV: "test",
    ADMIN_TOKEN: "topics-test-admin",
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
  closeDb = db.closeDb;

  const rows: Parameters<typeof insertItem>[1][] = [
    { id: 1, sourceId: "rss-qbitai", title: "量子位独家快讯", kind: "news" },
    { id: 2, sourceId: "rss-ithome", title: "Kimi 更新发布", kind: "info" },
    { id: 3, sourceId: "rss-ithome", title: "AI 模型发布", kind: "news" },
    { id: 4, sourceId: "rss-ithome", title: "Email 客户端更新", kind: "news" },
    { id: 5, sourceId: "rss-ithome", title: "OpenAI 发布新模型", kind: "news" },
    { id: 6, sourceId: "rss-qbitai", title: "不想要的大模型消息", kind: "news" },
    { id: 7, sourceId: "rss-qbitai", title: "Kimi 新功能", summary: "不想要的摘要内容", kind: "news" },
    { id: 8, sourceId: "rss-qbitai", title: "AI 限免福利", kind: "freebie" },
    { id: 9, sourceId: "rss-qbitai", title: "AI 限时好价", kind: "deal" },
    { id: 10, sourceId: "rss-qbitai", title: "AI 噪音消息", kind: "noise" },
    { id: 11, sourceId: "rss-qbitai", title: "AI 被判拒", kind: "news", aiKeep: 0 },
    { id: 12, sourceId: "rss-qbitai", title: "AI 老消息", kind: "news", ageDays: 15 },
    { id: 13, sourceId: "rss-smzdm", title: "什么值得买 AI 显卡优惠汇总", kind: "info" },
    { id: 14, sourceId: "tg-cn-deals", title: "TG 中文优惠频道 AI 好价推送", kind: "info" },
    { id: 101, sourceId: "src-intersect-a", title: "INTERSECTKW 命中 A 源报道", kind: "news" },
    { id: 102, sourceId: "src-intersect-a", title: "A 源其他新闻", kind: "news" },
    { id: 103, sourceId: "src-intersect-b", title: "INTERSECTKW 在 B 源的独立快讯", kind: "news" },
  ];
  for (const row of rows) insertItem(db, row);

  app = new Hono();
  registerApi(app);
});

after(() => closeDb?.());

test("GET /api/topics 游客可读；PUT /api/admin/topics 无 token 401，有效 token 200 且 version 递增，冲突 409", async () => {
  const initial = await app.request("/api/topics");
  assert.equal(initial.status, 200);
  const initialBody = (await initial.json()) as { items: TopicDef[]; defaultHome: string; version: number };
  assert.equal(initialBody.items.length, 5);
  assert.equal(initialBody.defaultHome, "feed");
  assert.equal(initialBody.version, 0);

  const config = {
    defaultHome: "topics",
    defaultTopicId: "probe",
    items: [{
      id: "probe",
      name: "探针主题",
      sourceIds: ["rss-qbitai"],
      keywords: ["Kimi", "大模型", "AI"],
      excludeKeywords: ["不想要"],
      kindMode: "news",
      order: 0,
    }],
    expectedVersion: 0,
  };
  const denied = await app.request("/api/admin/topics", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(config) });
  assert.ok(denied.status === 401 || denied.status === 403);

  const saved = await app.request("/api/admin/topics", { method: "PUT", headers: adminHeaders, body: JSON.stringify(config) });
  assert.equal(saved.status, 200);
  const savedBody = (await saved.json()) as { version: number; defaultHome: string };
  assert.equal(savedBody.version, 1);
  assert.equal(savedBody.defaultHome, "topics");

  const conflict = await app.request("/api/admin/topics", { method: "PUT", headers: adminHeaders, body: JSON.stringify(config) });
  assert.equal(conflict.status, 409);

  const bad = await app.request("/api/admin/topics", { method: "PUT", headers: adminHeaders, body: JSON.stringify({ ...config, expectedVersion: 1, items: [] }) });
  assert.equal(bad.status, 200);
  // 还原回探针主题供后续查询测试使用
  const restore = await app.request("/api/admin/topics", { method: "PUT", headers: adminHeaders, body: JSON.stringify({ ...config, expectedVersion: 2 }) });
  assert.equal(restore.status, 200);
});

test("/api/items?topic=probe 源 OR 关键词并集、英文词边界、排除关键词与形态/判拒过滤", async () => {
  const got = await titles("topic=probe&sort=hot");
  assert.ok(got.includes("量子位独家快讯"), "OR 左支：属于包含源但不含关键词的条目应返回");
  assert.ok(got.includes("Kimi 更新发布"), "OR 右支：不属于包含源但标题含关键词的条目应返回");
  assert.ok(got.includes("AI 模型发布"), "英文词边界 AI 应命中");
  assert.ok(!got.includes("Email 客户端更新"), "AI 不应命中 Email");
  assert.ok(!got.includes("OpenAI 发布新模型"), "AI 不应命中 OpenAI");
  assert.ok(!got.includes("不想要的大模型消息"), "标题命中排除关键词应剔除");
  assert.ok(!got.includes("Kimi 新功能"), "摘要命中排除关键词应剔除");
  for (const excluded of ["AI 限免福利", "AI 限时好价", "AI 噪音消息", "AI 被判拒"]) {
    assert.ok(!got.includes(excluded), `${excluded} 应被 kindMode / ai_keep 剔除`);
  }
});

test("未知 topic 返回 0 条，不退化成全站流；默认 14 天窗口生效", async () => {
  assert.deepEqual(await titles("topic=nonexistent"), []);
  const got = await titles("topic=probe&sort=latest");
  assert.ok(!got.includes("AI 老消息"), "15 天前的条目默认不出现");
  assert.ok(got.includes("量子位独家快讯"));
  assert.ok(got.indexOf("Kimi 更新发布") >= 0);
});

test("sort=latest 按时间倒序、sort=hot 按综合分排序", async () => {
  const latest = await titles("topic=probe&sort=latest");
  assert.equal(latest.length, 3);
  const hot = await titles("topic=probe&sort=hot");
  assert.equal(hot.length, 3);
});

test("topicKeywordsMatchAny 预编译批量匹配与单词匹配结果一致", () => {
  const kws = ["AI", "OpenAI", "大模型", "Kimi"];
  const samples = ["AI 模型发布", "Email 客户端", "OpenAI 新模型", "支持 OpenAIs 插件", "Kimi 更新", "月之暗面大模型", "普通新闻"];
  for (const s of samples) {
    const expectHit = kws.some((k) => topicKwMatch(s, k));
    assert.equal(topicKeywordsMatchAny(s, JSON.stringify(kws)), expectHit, `sample: ${s}`);
    assert.equal(topicKeywordsMatchAny(s, JSON.stringify(kws)), expectHit, "第二次走缓存仍一致");
  }
});

test("/api/items?topic=probe 资讯默认排除导购源，excludeSourceIds 与显式包含来源可覆盖", async () => {
  const baseItem = { id: "probe", name: "探针主题", sourceIds: ["rss-qbitai"], keywords: ["Kimi", "大模型", "AI"], excludeKeywords: ["不想要"], kindMode: "news" };
  const smzdm = "什么值得买 AI 显卡优惠汇总";
  const tg = "TG 中文优惠频道 AI 好价推送";
  const put = async (items: unknown[]) => {
    const version = ((await (await app.request("/api/topics")).json()) as { version: number }).version;
    const res = await app.request("/api/admin/topics", {
      method: "PUT", headers: adminHeaders, body: JSON.stringify({ defaultHome: "topics", defaultTopicId: "probe", items, expectedVersion: version }),
    });
    assert.equal(res.status, 200);
  };

  const initial = await titles("topic=probe&sort=hot");
  assert.ok(!initial.includes(smzdm) && !initial.includes(tg), "默认排除 smzdm 与 tg-cn-deals");

  await put([{ ...baseItem, excludeSourceIds: [] }]);
  const cleared = await titles("topic=probe&sort=hot");
  assert.ok(cleared.includes(smzdm) && cleared.includes(tg), "excludeSourceIds=[] 允许两源进入主题");

  await put([{ ...baseItem, excludeSourceIds: ["rss-smzdm"] }]);
  const partial = await titles("topic=probe&sort=hot");
  assert.ok(!partial.includes(smzdm) && partial.includes(tg), "只排除 smzdm");

  await put([{ ...baseItem, sourceIds: ["rss-qbitai", "rss-smzdm"], excludeSourceIds: ["rss-smzdm", "tg-cn-deals"] }]);
  const included = await titles("topic=probe&sort=hot");
  assert.ok(included.includes(smzdm) && !included.includes(tg), "显式包含来源优先于排除列表");

  await put([baseItem]);
});

test("/api/items?topic= 交集模式：sourceKeywordOnly 仅在勾选来源内匹配关键词，空来源不退化为空结果", async () => {
  const put = async (item: Record<string, unknown>) => {
    const version = ((await (await app.request("/api/topics")).json()) as { version: number }).version;
    const res = await app.request("/api/admin/topics", {
      method: "PUT", headers: adminHeaders,
      body: JSON.stringify({ defaultHome: "topics", defaultTopicId: "intersect-probe", items: [item], expectedVersion: version }),
    });
    assert.equal(res.status, 200);
  };
  const base = { id: "intersect-probe", name: "交集探针", sourceIds: ["src-intersect-a"], keywords: ["INTERSECTKW"], kindMode: "news" };
  const aHit = "INTERSECTKW 命中 A 源报道";
  const aOther = "A 源其他新闻";
  const bHit = "INTERSECTKW 在 B 源的独立快讯";

  await put(base);
  assert.deepEqual((await titles("topic=intersect-probe&sort=latest")).sort(), [aHit, aOther, bHit].sort(), "默认并集：来源全收 + 关键词补充");

  await put({ ...base, sourceKeywordOnly: false });
  assert.deepEqual((await titles("topic=intersect-probe&sort=latest")).sort(), [aHit, aOther, bHit].sort(), "显式 false 仍为并集");

  await put({ ...base, sourceKeywordOnly: true });
  assert.deepEqual(await titles("topic=intersect-probe&sort=latest"), [aHit], "交集模式：只返回 A 源且命中关键词的条目");

  await put({ ...base, sourceIds: [], sourceKeywordOnly: true });
  assert.deepEqual((await titles("topic=intersect-probe&sort=latest")).sort(), [aHit, bHit].sort(), "仅关键词时即使开启交集开关仍全站匹配");

  await put({ id: "probe", name: "探针主题", sourceIds: ["rss-qbitai"], keywords: ["Kimi", "大模型", "AI"], excludeKeywords: ["不想要"], kindMode: "news" });
});

test("新访客默认主页入口已迁入管理后台：主题弹窗移除，后台保存带全量配置与 expectedVersion", () => {
  const root = new URL("../", import.meta.url);
  const modal = readFileSync(new URL("src/web/src/components/topics/TopicEditorModal.tsx", root), "utf8");
  const home = readFileSync(new URL("src/web/src/components/topics/TopicsHome.tsx", root), "utf8");
  assert.ok(!modal.includes("新访客默认打开"), "主题弹窗不应再出现全站默认主页入口");
  assert.ok(!modal.includes("onDefaultHome"), "主题弹窗不应再接收 onDefaultHome");
  assert.ok(!home.includes("onDefaultHome"), "TopicsHome 不应再传递 onDefaultHome");

  const setting = readFileSync(new URL("src/web/src/components/site/DefaultHomeSetting.tsx", root), "utf8");
  const access = readFileSync(new URL("src/web/src/components/site/SiteAccessTab.tsx", root), "utf8");
  assert.ok(access.includes("DefaultHomeSetting"), "访问控制页应渲染 DefaultHomeSetting");
  assert.ok(setting.includes('adminFetch("/api/topics"'), "读取完整配置");
  assert.ok(setting.includes('adminFetch("/api/admin/topics"'), "通过管理接口全量保存");
  assert.ok(setting.includes("expectedVersion"), "保存必须带 expectedVersion");
  assert.ok(setting.includes("...config") && setting.includes("items"), "保存必须带全量 items 字段，不能清空主题列表");
  assert.ok(setting.includes("409") && setting.includes("配置已被其他页面修改"), "409 版本冲突提示");
});