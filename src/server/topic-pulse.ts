import { all } from "./db.ts";
import { TitleDeduper, type DedupeEntry } from "./enrich/dedup.ts";
import { cleanText, stripMediaTitleSuffix } from "./enrich/normalize.ts";
import { tokenize } from "./hot.ts";
import { getTopicsConfig } from "./topics.ts";
import { TOPIC_KIND_MODE_KINDS, resolveTopicExcludeSourceIds, topicIncludeSql, validateTopicsConfig, type TopicDef } from "../shared/topics.ts";

/**
 * 主题热点脉冲榜：近 N 小时（默认 24h）内该主题下被最多来源/条目讨论的事件簇。
 * 与纯关键词列表不同，先用 TitleDeduper 把多源同事件聚成一簇，再按「独立来源数 + 报道密度 + 质量分 + 新鲜度」算热度，
 * 同时给出前一窗口对比涨跌、12 桶热度走势与簇内报道列表（供前端展开多源追溯）。
 */

export interface TopicPulseLink {
  id: number;
  title: string;
  url: string;
  source_id: string;
  publishedAt: string;
}

export interface TopicPulseItem {
  key: string;
  leadId: number;
  title: string;
  summary: string;
  imageUrl: string | null;
  category: string | null;
  heat: number;
  deltaPct: number | null;
  trendTag: "爆" | "新" | "热" | null;
  sourceCount: number;
  itemCount: number;
  latestAt: string;
  spark: number[];
  reports: TopicPulseLink[];
}

export interface TopicPulseTimelinePoint {
  label: string;
  count: number;
  sources: number;
}

export interface TopicPulseResponse {
  topicId: string;
  topicName: string;
  hours: number;
  updatedAt: string;
  totalClusters: number;
  items: TopicPulseItem[];
  timeline: TopicPulseTimelinePoint[];
  topWords: { w: string; n: number }[];
  topSources: { source_id: string; count: number }[];
}

type PulseRow = DedupeEntry & {
  id: number;
  url: string;
  summary: string | null;
  image_url: string | null;
  source_id: string;
  score: number;
  ai_quality: number | null;
  ts: string;
  tsMs: number;
};

export function cleanPulseSummary(summary: string | null | undefined, title: string): string {
  const s = cleanText(summary ?? "", 600)
    .replace(/\*\*/g, "")
    .replace(/(?:<a\b|<img\b|<p\b|<span\b|<div\b)[^>]*$/i, " ")
    .replace(/\s*(?:<[^>]*|https?:\/\/\S*)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  const c = s.replace(/\s+/g, "");
  const t = title.replace(/\s+/g, "");
  if (!c || c === t || c.includes(t) || (t.length >= 6 && t.includes(c))) return "";
  const clean = s.replace(/^free_models\s*[:：]\s*/i, "").replace(/\s+→\s*\S+$/g, "").trim();
  return clean.length > 180 ? clean.slice(0, 180).trimEnd() + "…" : clean;
}

/** 构建主题过滤 SQL（与 /api/items 的 topic 规则一致：sources OR keywords 粗筛+精筛、排除词、形态、质量门槛、过期福利剔除）。 */
export function buildTopicPulseWhere(topic: TopicDef, sinceMs: number, minScore: number): { clause: string; params: (string | number)[] } {
  const kinds = TOPIC_KIND_MODE_KINDS[topic.kindMode];
  const parts: string[] = [
    "status = 'active'",
    "deleted_at IS NULL",
    "ai_keep IS NOT 0",
    `kind IN (${kinds.map(() => "?").join(",")})`,
    "datetime(REPLACE(COALESCE(published_at, first_seen_at), '/', '-')) >= datetime(?)",
    "COALESCE(score, 0) >= ?",
  ];
  const effectiveMinScore = typeof topic.minScore === "number" ? topic.minScore : minScore;
  const params: (string | number)[] = [...kinds, new Date(sinceMs).toISOString(), effectiveMinScore];

  if (topic.kindMode === "deals" || topic.kindMode === "all") {
    parts.push("(kind NOT IN ('freebie','deal') OR expires_at IS NULL OR expires_at > ?)");
    params.push(new Date().toISOString());
  }

  parts.push(topicIncludeSql(topic, (value) => params.push(value)));

  for (const kw of topic.excludeKeywords ?? []) {
    parts.push("instr(lower(COALESCE(title,'') || char(10) || COALESCE(summary,'')), lower(?)) = 0");
    params.push(kw);
  }
  const excludeSourceIds = resolveTopicExcludeSourceIds(topic);
  if (excludeSourceIds.length) {
    parts.push(`source_id NOT IN (${excludeSourceIds.map(() => "?").join(",")})`);
    params.push(...excludeSourceIds);
  }
  return { clause: parts.join(" AND "), params };
}

/** 纯函数：把候选行聚簇成事件并计算热度/趋势/走势（nowMs 注入便于测试与复现）。 */
export function computePulseClusters(rows: PulseRow[], hours: number, nowMs: number): TopicPulseItem[] {
  if (!rows.length) return [];
  const windowMs = hours * 3_600_000;
  const currStart = nowMs - windowMs;
  const deduper = new TitleDeduper<PulseRow>(rows);
  const groups = new Map<number, PulseRow[]>();
  for (const r of rows) {
    const root = deduper.rootOf(r);
    const key = root >= 0 ? root : r.id;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }

  const out: TopicPulseItem[] = [];
  for (const [key, members] of groups) {
    const curr = members.filter((m) => m.tsMs >= currStart);
    if (!curr.length) continue;
    const prev = members.filter((m) => m.tsMs < currStart);
    curr.sort((a, b) => b.tsMs - a.tsMs);
    const byScore = [...curr].sort((a, b) => (b.score - a.score) || (b.tsMs - a.tsMs));
    const lead = byScore[0]!;

    const sourceSet = new Set(curr.map((r) => r.source_id));
    const sourceCount = sourceSet.size;
    const itemCount = curr.length;
    const latestMs = curr[0]!.tsMs;
    const freshBoost = nowMs - latestMs < 2 * 3_600_000 ? 15 : nowMs - latestMs < 6 * 3_600_000 ? 8 : 0;
    const heat = Math.round(Math.min(999, (sourceCount - 1) * 22 + itemCount * 7 + lead.score * 1.3 + freshBoost));
    const prevSrcCount = new Set(prev.map((p) => p.source_id)).size;
    const deltaPct = prevSrcCount >= 2 && sourceCount > prevSrcCount
      ? Math.min(99, Math.round(((sourceCount - prevSrcCount) / prevSrcCount) * 100))
      : null;
    const trendTag: TopicPulseItem["trendTag"] =
      sourceCount >= 5 && itemCount >= 5 ? "爆"
        : prevSrcCount === 0 && sourceCount >= 3 ? "新"
          : deltaPct !== null && deltaPct >= 50 && sourceCount >= 3 ? "热"
            : null;

    const buckets = new Array<number>(12).fill(0);
    const bucketSize = windowMs / 12;
    for (const r of curr) {
      const idx = Math.min(11, Math.max(0, Math.floor((r.tsMs - currStart) / bucketSize)));
      buckets[idx] = (buckets[idx] ?? 0) + 1;
    }

    out.push({
      key: `c${key}`,
      leadId: lead.id,
      title: stripMediaTitleSuffix(lead.title),
      summary: cleanPulseSummary(lead.summary, lead.title),
      imageUrl: lead.image_url || null,
      category: lead.category ?? null,
      heat,
      deltaPct,
      trendTag,
      sourceCount,
      itemCount,
      latestAt: new Date(latestMs).toISOString(),
      spark: buckets,
      reports: curr.slice(0, 10).map((r) => ({
        id: r.id,
        title: r.title,
        url: r.url,
        source_id: r.source_id,
        publishedAt: new Date(r.tsMs).toISOString(),
      })),
    });
  }

  out.sort((a, b) => Number(b.sourceCount >= 2) - Number(a.sourceCount >= 2) || b.heat - a.heat || Date.parse(b.latestAt) - Date.parse(a.latestAt));
  return out;
}

const PULSE_TTL_MS = 60_000;
const pulseCache = new Map<string, { at: number; data: TopicPulseResponse }>();

export function resolveTopicDef(topicId: string, specRaw?: string): TopicDef | null {
  if (specRaw) {
    try {
      const parsed = JSON.parse(specRaw) as Record<string, unknown>;
      const res = validateTopicsConfig({ defaultHome: "topics", items: [{ ...parsed, id: "custom-tmp", order: 0 }] });
      if (res.ok && res.config.items[0]) return { ...res.config.items[0], id: topicId || res.config.items[0].id };
    } catch {
      /* ignore invalid spec */
    }
    return null;
  }
  return getTopicsConfig().items.find((t) => t.id === topicId) ?? null;
}

export function buildTopicPulse(topic: TopicDef, hoursRaw?: unknown): TopicPulseResponse {
  const hours = Math.min(168, Math.max(1, Math.round(Number(hoursRaw) || 24)));
  const cacheKey = JSON.stringify([hours, topic]);
  const nowMs = Date.now();
  const hit = pulseCache.get(cacheKey);
  if (hit && nowMs - hit.at < PULSE_TTL_MS) return hit.data;

  // 拉两倍窗口：前一半用于对比涨跌；限 1200 行保证内存聚簇毫秒级完成；最低 score 55 过滤灌水低质内容。
  const sinceMs = nowMs - hours * 2 * 3_600_000;
  const { clause, params } = buildTopicPulseWhere(topic, sinceMs, 55);
  const rawRows = all<{
    id: number; title: string; summary: string | null; image_url: string | null; url: string; url_key: string | null;
    source_id: string; category: string | null; kind: string | null; score: number; ai_quality: number | null;
    published_at: string | null; first_seen_at: string;
  }>(
    `SELECT id, title, summary, image_url, url, url_key, source_id, category, kind, score, ai_quality, published_at, first_seen_at
       FROM items WHERE ${clause}
       ORDER BY datetime(REPLACE(COALESCE(published_at, first_seen_at), '/', '-')) DESC
       LIMIT 1200`,
    ...params,
  );

  const rows: PulseRow[] = rawRows.map((r) => {
    const rawTs = r.published_at || r.first_seen_at || "";
    const iso = rawTs.includes("T") ? rawTs : rawTs.replace(/\//g, "-").replace(" ", "T") + (rawTs.endsWith("Z") ? "" : "Z");
    const ms = Date.parse(iso) || Date.parse(rawTs) || nowMs;
    return {
      ...r,
      ts: r.published_at || r.first_seen_at,
      publishedAt: r.published_at || r.first_seen_at,
      tsMs: ms,
    };
  });

  const clusters = computePulseClusters(rows, hours, nowMs).slice(0, 60);

  // 24 个等宽时间桶的真实热度时间轴（含独立来源数）
  const windowMs = hours * 3_600_000;
  const currStart = nowMs - windowMs;
  const bucketSize = windowMs / 24;
  const buckets: { label: string; count: number; sources: Set<string> }[] = Array.from({ length: 24 }, (_, i) => ({
    label: new Date(currStart + i * bucketSize).toTimeString().slice(0, 5),
    count: 0,
    sources: new Set<string>(),
  }));
  for (const r of rows) {
    if (r.tsMs < currStart || r.tsMs > nowMs + 60_000) continue;
    const idx = Math.min(23, Math.max(0, Math.floor((r.tsMs - currStart) / bucketSize)));
    const b = buckets[idx]!;
    b.count += 1;
    b.sources.add(r.source_id);
  }
  const timeline = buckets.map((b) => ({ label: b.label, count: b.count, sources: b.sources.size }));

  // 热议焦点：按「出现在多少个不同事件簇标题里」计频，过滤停用词
  const WORD_STOP = new Set(["中国", "美国", "明年", "今天", "公司", "报道", "记者", "表示", "最新", "相关", "人工", "智能", "市场", "科技", "行业", "方案"]);
  const DISPLAY_CASE: Record<string, string> = {
    anthropic: "Anthropic", claude: "Claude", gemini: "Gemini", openai: "OpenAI", qwen: "Qwen", deepseek: "DeepSeek",
    spacex: "SpaceX", grok: "Grok", kimi: "Kimi", gpt: "GPT", llm: "LLM", agent: "Agent", agents: "Agent", google: "Google", meta: "Meta",
  };
  const wordClusterFreq = new Map<string, Set<string>>();
  for (const c of clusters) {
    for (const w of new Set(tokenize(stripMediaTitleSuffix(c.title)))) {
      if (!w || w.length < 2 || WORD_STOP.has(w)) continue;
      const s = wordClusterFreq.get(w) ?? new Set<string>();
      s.add(c.key);
      wordClusterFreq.set(w, s);
    }
  }
  const topWords = [...wordClusterFreq.entries()]
    .map(([w, set]) => ({ w: DISPLAY_CASE[w] ?? w, n: set.size }))
    .filter((x) => x.n >= 1)
    .sort((a, b) => (b.n - a.n) || a.w.localeCompare(b.w))
    .slice(0, 12);

  // 报道来源分布
  const srcFreq = new Map<string, number>();
  for (const r of rows) {
    if (r.tsMs < currStart) continue;
    srcFreq.set(r.source_id, (srcFreq.get(r.source_id) ?? 0) + 1);
  }
  const topSources = [...srcFreq.entries()]
    .map(([source_id, count]) => ({ source_id, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const data: TopicPulseResponse = {
    topicId: topic.id,
    topicName: topic.name,
    hours,
    updatedAt: new Date(nowMs).toISOString(),
    totalClusters: clusters.length,
    items: clusters,
    timeline,
    topWords,
    topSources,
  };
  if (pulseCache.size >= 32) {
    const oldest = pulseCache.keys().next().value;
    if (oldest !== undefined) pulseCache.delete(oldest);
  }
  pulseCache.set(cacheKey, { at: nowMs, data });
  return data;
}
