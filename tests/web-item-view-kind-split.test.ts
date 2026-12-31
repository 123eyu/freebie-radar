import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanDisplaySummary } from "../src/web/src/lib/displaySummary.ts";
import type { Item } from "../src/web/src/types.ts";
const { CompactRow, ItemDetailDrawer } = (await tsImport("../src/web/src/components/ItemView.tsx", import.meta.url)) as typeof import("../src/web/src/components/ItemView.tsx");

const noop = () => {};
const asyncNoop = async () => {};
const sourceName = (id: string) => (id === "rss-gnews-cn" ? "谷歌新闻中文" : id === "v2ex-free" ? "V2EX 福利" : id);
const baseProps = {
  sourceName,
  onPatch: noop,
  onOpen: noop,
  onQuickBlock: noop,
  onCopyCode: noop,
};

function makeItem(overrides: Partial<Item> = {}): Item {
  const now = new Date().toISOString();
  return {
    id: 1,
    source_id: "rss-gnews-cn",
    external_id: "e1",
    url: "https://example.com/news/1",
    title: "目标2028或2029全面建成算力网络",
    summary: '白宫官员表示<a href="https://news.google.com/rss/articles/xxx">新一轮政策将于本月公布</a>，相关细则待定。',
    author: null,
    category: "tech",
    kind: "news",
    tags: [],
    codes: [],
    friction: [],
    content: "正文快照长文本。".repeat(40),
    price: null,
    is_free: 0,
    obtain: null,
    matched: [],
    score: 72,
    expires_at: new Date(Date.now() + 1096 * 86_400_000).toISOString(),
    published_at: now,
    pushed_at: null,
    read: false,
    status: "active",
    starred: false,
    liked: false,
    ai: { keep: true, reason: "白宫官员称该消息属时政报道，不是可领取福利" },
    first_seen_at: now,
    last_seen_at: now,
    dupCount: 192,
    manualClassification: null,
    ...overrides,
  };
}

function compactHtml(item: Item, showSummary = false): string {
  return renderToStaticMarkup(createElement(CompactRow, { ...baseProps, item, showSummary }));
}

function drawerHtml(item: Item, isAdmin = false): string {
  return renderToStaticMarkup(createElement(ItemDetailDrawer, {
    ...baseProps,
    item,
    hasPrev: false,
    hasNext: false,
    onPrev: noop,
    onNext: noop,
    onClose: noop,
    onClassificationSave: isAdmin ? asyncNoop : undefined,
  }));
}

test("cleanDisplaySummary：存量脏串清洗与重复判定", () => {
  const title = "白宫发布新一轮政策措施";
  assert.equal(
    cleanDisplaySummary('&lt;a href=&quot;https://news.google.com/rss/articles/xxx&quot;&gt;正文要点&lt;/a&gt;', title),
    "正文要点",
  );
  assert.equal(cleanDisplaySummary('<a href="https://example.com">中文摘要，含标点！</a>', title), "中文摘要，含标点！");
  assert.equal(cleanDisplaySummary(title, title), "", "与标题相同不渲染");
  assert.equal(cleanDisplaySummary(`  ${title}  `, title), "");
  assert.equal(cleanDisplaySummary(`${title} - 央视网`, title), "", "仅多出尾部媒体名视为重复");
  assert.equal(cleanDisplaySummary("正文是该标题的一部分", "该标题"), "", "标题子串不渲染");
  assert.equal(cleanDisplaySummary("https://example.com/only-url", title), "", "纯 URL 不渲染");
  assert.equal(cleanDisplaySummary("", title), "");
  assert.equal(cleanDisplaySummary(null, title), "");
  assert.equal(cleanDisplaySummary("&amp;lt;b&amp;gt;", title), "&lt;b&gt;", "不二次解码");
});

test("CompactRow 资讯：默认干净摘要行、无倒计时、中性相关数", () => {
  const html = compactHtml(makeItem());
  assert.ok(!html.includes("&lt;a href") && !html.includes("news.google.com/rss/articles"), "不渲染裸标签或脏链接");
  assert.ok(html.includes("新一轮政策将于本月公布"), "显示正文摘要而非 AI 判词");
  assert.ok(!html.includes("白宫官员称该消息属时政报道"), "默认不把 ai.reason 当摘要");
  assert.ok(html.includes("192 篇相关"), "非福利显示中性相关数");
  assert.ok(!html.includes("192 个来源"), "非福利不显示来源数");
  assert.ok(!html.includes("天后截止") && !html.includes("小时后结束") && !html.includes("分钟后结束"), "非福利无倒计时");
});

test("CompactRow 存量 info（目标2028或2029）：不渲染 1096 天后截止", () => {
  const info = makeItem({
    kind: "info",
    title: "目标2028或2029实现算力网络全覆盖",
    summary: "行业报告提出分阶段建设目标，目标2028或2029。",
    expires_at: new Date(Date.now() + 1096 * 86_400_000).toISOString(),
    dupCount: 9,
  });
  const html = compactHtml(info);
  assert.ok(!html.includes("天后截止") && !html.includes("小时后结束"));
  assert.ok(html.includes("9 篇相关"));
  assert.ok(html.includes("分阶段建设目标"));
});


test("FeedToolbar 开关文案按频道区分：福利叫显示/隐藏摘要，资讯叫显示/隐藏 AI 判词", async () => {
  const { FeedToolbar } = (await tsImport("../src/web/src/components/FeedToolbar.tsx", import.meta.url)) as typeof import("../src/web/src/components/FeedToolbar.tsx");
  const renderToolbar = (editorial: boolean, showSummary: boolean) => renderToStaticMarkup(createElement(FeedToolbar, {
    policyLabels: [], loading: false, total: 0, view: "compact", onView: noop,
    showSummary, canToggleSummary: true, summaryToggleEditorial: editorial, onToggleSummary: noop,
    canMarkRead: false, onMarkRead: noop, personal: false, canPersonalize: false,
    personalAvailable: false, onTogglePersonal: noop,
  }));
  assert.ok(renderToolbar(false, false).includes("显示摘要") && !renderToolbar(false, false).includes("AI 判词"));
  assert.ok(renderToolbar(false, true).includes("隐藏摘要"));
  assert.ok(renderToolbar(true, false).includes("显示 AI 判词"));
  assert.ok(renderToolbar(true, true).includes("隐藏 AI 判词"));
});
test("CompactRow 开关：摘要为空才回退 AI 判词，福利行仍保留倒计时与来源数", () => {
  const emptySummaryNews = makeItem({ summary: null });
  assert.ok(!compactHtml(emptySummaryNews).includes("白宫官员称该消息属时政报道"), "未开开关不显示 ai.reason");
  assert.ok(compactHtml(emptySummaryNews, true).includes("白宫官员称该消息属时政报道"), "手动开开关才回退 ai.reason");

  const freebie = makeItem({
    kind: "freebie",
    source_id: "v2ex-free",
    title: "免费领取 7 天会员，3 天后截止",
    summary: '<a href="https://example.com">限时领取会员权益</a>',
    expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    dupCount: 4,
  });
  const html = compactHtml(freebie, true);
  assert.ok(html.includes("限时领取会员权益") && !html.includes("&lt;a href") && !html.includes('href="https://example.com"'), "福利摘要清洗成功");
  assert.ok(html.includes("天后截止"), "福利保留倒计时");
  assert.ok(html.includes("4 个来源"), "福利保留原来源数文案");
});

test("ItemDetailDrawer 非福利：无白嫖四宫格、无来源 ID、无倒计时、无max-h滚动框", () => {
  const html = drawerHtml(makeItem());
  assert.ok(!html.includes("&lt;a href") && !html.includes("news.google.com/rss/articles"), "不渲染裸标签或脏链接");
  assert.ok(!html.includes("获取门槛") && !html.includes("直接白嫖"), "非福利不渲染领取门槛卡");
  assert.ok(!html.includes("价格与评分") && !html.includes("截止时间"), "非福利不渲染价格/截止卡");
  assert.ok(!html.includes("来源 ID") && !html.includes("rss-"), "非福利不渲染来源 ID 卡");
  assert.ok(!html.includes("天后截止") && !html.includes("小时后结束") && !html.includes("分钟后结束"));
  assert.ok(!html.includes("AI 判定："), "普通用户看不到 AI 判定大框");
  assert.ok(!html.includes("max-h-[260px]"), "非福利正文快照使用自然流式高度");
  assert.ok(html.includes("阅读原文"), "非福利 CTA 为阅读原文");
  assert.ok(html.includes("192 篇相关") && !html.includes("192 个来源"));
  assert.ok(html.includes("新一轮政策将于本月公布"), "摘要区显示清洗后的纯文本");
});

test("ItemDetailDrawer 管理员可见 AI 判定，福利保留四宫格与紧凑快照", () => {
  const news = makeItem();
  assert.ok(drawerHtml(news, true).includes("AI 判定："), "管理员仍可查看 AI 判定");

  const freebie = makeItem({
    kind: "freebie",
    source_id: "v2ex-free",
    title: "免费领取 7 天会员，3 天后截止",
    summary: "限时领取会员权益",
    expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    dupCount: 4,
    obtain: "free",
    is_free: 1,
  });
  const html = drawerHtml(freebie);
  assert.ok(html.includes("获取门槛") && html.includes("来源 ID") && html.includes("v2ex-free"));
  assert.ok(html.includes("4 个来源"));
  assert.ok(html.includes("打开原帖领取"));
  assert.ok(html.includes("max-h-[260px]"), "福利仍保留紧凑滚动快照");
  assert.ok(html.includes("天后截止"));
});

test("cleanDisplaySummary 剥掉存量截断未闭合标签尾巴与 Markdown 粗体星号", () => {
  const s1 = cleanDisplaySummary('人工智能法草案提请初审 <a href="https://news.google.com/rss/articles/xxx', "别的标题");
  assert.ok(!s1.includes("<a") && !s1.includes("href") && s1.includes("人工智能法草案"), s1);
  const s2 = cleanDisplaySummary('正文摘要内容 **重点加粗** 末尾 <img src="https://img.ithome.com/newsuploadfiles/2026/', "标题");
  assert.ok(!s2.includes("<img") && !s2.includes("**") && s2.includes("重点加粗"), s2);
});