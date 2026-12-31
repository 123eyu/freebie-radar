import { all } from "./db.ts";
import { TitleDeduper, extractMergeKeys, getTitleAliasMap, type DedupeEntry } from "./enrich/dedup.ts";
import { refreshTitleAliasMap } from "./enrich/alias.ts";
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
  engagement: number;
  commentCount: number;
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
  raw?: string | null;
};

export function cleanPulseSummary(summary: string | null | undefined, title: string): string {
  const s = cleanText(summary ?? "", 600)
    .replace(/\*\*/g, "")
    .replace(/(?:<a\b|<img\b|<p\b|<span\b|<div\b)[^>]*$/i, " ")
    .replace(/\s*(?:<[^>]*|https?:\/\/\S*)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  // 纯链接/镜像地址串（HN 自帖常见）不作为正文摘要展示
  if (s.replace(/https?:\/\/\S+/gi, "").replace(/[\s,，、·|/:-]+/g, "").length < 8) return "";
  const c = s.replace(/\s+/g, "");
  const t = title.replace(/\s+/g, "");
  if (!c || c === t || c.includes(t) || (t.length >= 6 && t.includes(c))) return "";
  const clean = s
    .replace(/^\s*(?:https?:\/\/\S+\s*[,，、]?\s*)+/, "")
    .replace(/^free_models\s*[:：]\s*/i, "")
    .replace(/\s*原帖链接\s*[:：]\s*$/i, "")
    .replace(/^HN\s*热议(?:\s*·\s*\d+\s*分)?(?:\s*·\s*\d+\s*评论)?(?:\s*·\s*|$)/i, "")
    .replace(/^HN\s*热议[^·]*·\s*/i, "")
    .replace(/\s*·\s*$/, "")
    .replace(/\s+→\s*\S+$/g, "")
    .trim();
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
/** 安全解析 items.raw 中的社区互动数（HN 点赞/评论 + 微博转发/评论/点赞），单条封顶 100000 防异常值。 */
export function parseItemEngagement(rawJson: string | null | undefined): { points: number; comments: number; engagement: number } {
  const empty = { points: 0, comments: 0, engagement: 0 };
  if (!rawJson) return empty;
  let obj: unknown;
  try { obj = JSON.parse(rawJson); } catch { return empty; }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return empty;
  const r = obj as Record<string, unknown>;
  const num = (v: unknown): number => typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(100000, Math.floor(v)) : 0;
  const points = num(r.points) + num(r.attitudes);
  const comments = num(r.num_comments) + num(r.comments) + num(r.reposts);
  return { points, comments, engagement: Math.min(100000, points + comments) };
}

const CROSS_LANGUAGE_WINDOW_MS = 36 * 3_600_000;

const CROSS_LANG_STOP = new Set([
  "the", "and", "for", "with", "from", "new", "now", "this", "that", "has", "have", "said", "says", "report",
  "reportedly", "according", "after", "over", "into", "about", "their", "they", "will", "would", "could",
  "what", "why", "how", "who", "when", "where", "but", "not", "all", "one", "two", "via", "its", "his", "her",
  "our", "your", "you", "are", "was", "were", "been", "more", "most", "than", "then", "also", "just", "like",
  "still", "back", "next", "last", "week", "year", "days", "hours", "month", "time", "free", "deal", "sale",
  "offer", "giveaway", "claim", "get", "grab", "discount", "limit", "official", "latest", "update", "beta",
  "test", "mode", "tool", "tools", "model", "models", "app", "apps", "api", "ai", "llm", "news", "info",
  "blog", "post", "story", "stories", "thread", "comments", "comment", "people", "users", "user", "company",
  "million", "billion", "percent", "used", "uses", "using", "train", "training", "answers", "access",
  "rights", "permanently", "cut", "covertly", "secretly", "leak", "sparks", "community", "debate", "behind",
  "work", "job", "jobs", "employees", "employee", "related", "through", "using", "answer", "through",
]);

const CROSS_LANG_ENTITY_ALIAS: Record<string, string> = {
  spacexsi: "spacex", spacex: "spacex", anthropic: "anthropic", claude: "claude", grok: "grok",
  openai: "openai", chatgpt: "chatgpt", gpt: "gpt", musk: "musk", elon: "elon", tesla: "tesla",
  google: "google", gemini: "gemini", deepmind: "deepmind", microsoft: "microsoft", apple: "apple",
  iphone: "iphone", nvidia: "nvidia", meta: "meta", llama: "llama", amazon: "amazon", xai: "xai",
  deepseek: "deepseek", qwen: "qwen", kimi: "kimi", minimax: "minimax", mistral: "mistral",
  openrouter: "openrouter", github: "github", codex: "codex", opus: "opus", sonnet: "sonnet",
  haiku: "haiku", sora: "sora", cursor: "cursor", linux: "linux", windows: "windows", android: "android",
  "马斯克": "musk", "埃隆": "elon", "特斯拉": "tesla", "谷歌": "google", "微软": "microsoft",
  "苹果": "apple", "英伟达": "nvidia", "亚马逊": "amazon", "蚂蚁": "ant", "阿里": "alibaba",
  "腾讯": "tencent", "字节": "bytedance", "百度": "baidu", "华为": "huawei", "小米": "xiaomi",
};

interface EntityProfile {
  entities: Set<string>;
  versions: Map<string, string>;
  mergeKeys: Set<string>;
}

function extractEntityProfile(title: string): EntityProfile {
  const lower = title.toLowerCase();
  const entities = new Set<string>();
  const versions = new Map<string, string>();
  const add = (raw: string) => {
    const key = CROSS_LANG_ENTITY_ALIAS[raw] ?? raw;
    if (key.length >= 3 && !CROSS_LANG_STOP.has(key)) entities.add(key);
  };

  // 带版本号的产品名（GPT-5 / Claude 4.5 / GPT6.3 / iPhone 16）先抽出版本，供冲突保护比对
  const rest = lower.replace(/([a-z][a-z0-9]{1,})[-\s]?(\d+(?:\.\d+)+|\d+)/g, (_, name: string, ver: string) => {
    const key = CROSS_LANG_ENTITY_ALIAS[name] ?? name;
    if (key.length >= 3 && !CROSS_LANG_STOP.has(key)) {
      entities.add(key);
      versions.set(key, ver);
    }
    return " ";
  });
  for (const m of rest.matchAll(/[a-z][a-z0-9+#.-]{2,}/g)) add(m[0].replace(/[.+-]+$/, ""));
  for (const [cn, en] of Object.entries(CROSS_LANG_ENTITY_ALIAS)) {
    if (/[\u4e00-\u9fff]/.test(cn) && lower.includes(cn)) entities.add(en);
  }
  const issue = /第\s*(\d+)\s*[款期]/.exec(lower);
  if (issue) versions.set("issue", issue[1]!);

  const aliasMap = getTitleAliasMap();
  const mergeKeys = new Set(extractMergeKeys(title).map((k) => aliasMap?.get(k) ?? k));
  return { entities, versions, mergeKeys };
}

/**
 * 跨语言同事件补并：标题去重的原始簇里，中文报道保留中文主体而英文报道抽出英文实体，
 * 常导致同一事件（如「SpaceX 用 Claude 训练 Grok」中英文报道）被拆成多簇。
 * 以实体交集做 complete-linkage（簇间任意两条都必须满足 36h 窗口、无版本冲突、至少有共同实体），
 * 且至少一对共享 ≥2 个实体（或共享去重指纹）才合并，避免「Claude」单实体把无关报道串成一团。
 */
export function mergeCrossLanguageGroups<T extends PulseRow>(groups: T[][]): T[][] {
  const profiles = new Map<number, EntityProfile>();
  for (const g of groups) for (const r of g) if (!profiles.has(r.id)) profiles.set(r.id, extractEntityProfile(r.title));

  const sharedEntities = (a: EntityProfile, b: EntityProfile): number => {
    let n = 0;
    for (const e of a.entities) if (b.entities.has(e)) n += 1;
    return n;
  };
  const sharedMergeKey = (a: EntityProfile, b: EntityProfile): boolean => {
    for (const k of a.mergeKeys) if (b.mergeKeys.has(k)) return true;
    return false;
  };
  const pairCompatible = (a: T, b: T): boolean => {
    if (Math.abs(a.tsMs - b.tsMs) > CROSS_LANGUAGE_WINDOW_MS) return false;
    const pa = profiles.get(a.id)!;
    const pb = profiles.get(b.id)!;
    for (const [k, v] of pa.versions) {
      const vb = pb.versions.get(k);
      if (vb && vb !== v) return false;
    }
    return sharedEntities(pa, pb) >= 2 || sharedMergeKey(pa, pb);
  };
  const canMerge = (a: T[], b: T[]): boolean => {
    for (const x of a) for (const y of b) if (!pairCompatible(x, y)) return false;
    for (const x of a) for (const y of b) {
      const pa = profiles.get(x.id)!;
      const pb = profiles.get(y.id)!;
      if (sharedEntities(pa, pb) >= 3 || (sharedEntities(pa, pb) >= 1 && sharedMergeKey(pa, pb))) return true;
    }
    return false;
  };

  const clusters = groups.filter((g) => g.length > 0);
  let changed = true;
  while (changed) {
    changed = false;
    // 候选短路：先按实体共现筛出可能合并的簇对，避免全量 O(N²) 两两比对
    const byEntity = new Map<string, Set<number>>();
    clusters.forEach((g, i) => {
      for (const r of g) for (const e of profiles.get(r.id)!.entities) {
        let set = byEntity.get(e);
        if (!set) byEntity.set(e, (set = new Set()));
        set.add(i);
      }
    });
    const candidates = new Set<string>();
    for (const indices of byEntity.values()) {
      const list = [...indices];
      for (let x = 0; x < list.length; x += 1) for (let y = x + 1; y < list.length; y += 1) {
        candidates.add(`${Math.min(list[x]!, list[y]!)}-${Math.max(list[x]!, list[y]!)}`);
      }
    }
    outer: for (const key of candidates) {
      const [i, j] = key.split("-").map(Number) as [number, number];
      if (!clusters[i] || !clusters[j]) continue;
      if (canMerge(clusters[i]!, clusters[j]!)) {
        clusters[i] = [...clusters[i]!, ...clusters[j]!];
        clusters.splice(j, 1);
        changed = true;
        break outer;
      }
    }
  }
  return clusters;
}
export function computePulseClusters(rows: PulseRow[], hours: number, nowMs: number, options?: { preferZhTitle?: boolean }): TopicPulseItem[] {
  if (!rows.length) return [];
  const windowMs = hours * 3_600_000;
  const currStart = nowMs - windowMs;
  const deduper = new TitleDeduper<PulseRow>(rows);
  const rawGroups = new Map<number, PulseRow[]>();
  for (const r of rows) {
    const root = deduper.rootOf(r);
    const key = root >= 0 ? root : r.id;
    const g = rawGroups.get(key);
    if (g) g.push(r);
    else rawGroups.set(key, [r]);
  }
  const groups = mergeCrossLanguageGroups([...rawGroups.values()]);

  const out: TopicPulseItem[] = [];
  for (const [key, members] of groups.entries()) {
    const curr = members.filter((m) => m.tsMs >= currStart);
    if (!curr.length) continue;
    const prev = members.filter((m) => m.tsMs < currStart);
    curr.sort((a, b) => b.tsMs - a.tsMs);
    const preferZhTitle = options?.preferZhTitle === true;
    const zhPool = preferZhTitle
      ? (curr.some((r) => /[\u4e00-\u9fff]/.test(r.title)) ? curr : members)
      : [];
    const zhLeads = zhPool.filter((r) => /[\u4e00-\u9fff]/.test(r.title));
    const byScore = [...(zhLeads.length ? zhLeads : curr)].sort((a, b) => (b.score - a.score) || (b.tsMs - a.tsMs));
    const lead = byScore[0]!;
    const heatScore = Math.max(...curr.map((r) => r.score));

    const sourceSet = new Set(curr.map((r) => r.source_id));
    const sourceCount = sourceSet.size;
    const itemCount = curr.length;
    const latestMs = curr[0]!.tsMs;
    const freshBoost = nowMs - latestMs < 2 * 3_600_000 ? 15 : nowMs - latestMs < 6 * 3_600_000 ? 8 : 0;
    let engagement = 0;
    let commentCount = 0;
    for (const r of curr) {
      const e = parseItemEngagement(r.raw);
      engagement += e.engagement;
      commentCount += e.comments;
    }
    const engagementBoost = engagement >= 10 ? Math.min(36, Math.round(Math.log10(engagement) * 16)) : 0;
    const heatRaw = Math.round(Math.min(999, sourceCount * 38 + Math.min(itemCount, 20) * 8 + Math.min(heatScore, 95) * 0.9 + engagementBoost + freshBoost));
    const heat = preferZhTitle && !/[\u4e00-\u9fff]/.test(lead.title) ? Math.round(heatRaw * 0.72) : heatRaw;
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
      engagement,
      commentCount,
    });
  }

  out.sort((a, b) => b.heat - a.heat || Date.parse(b.latestAt) - Date.parse(a.latestAt));
  return out;
}

const PULSE_TTL_MS = 60_000;
let aliasMapLoaded = false;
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
  if (!aliasMapLoaded) { refreshTitleAliasMap(); aliasMapLoaded = true; }
  const rawRows = all<{
    id: number; title: string; summary: string | null; image_url: string | null; url: string; url_key: string | null; raw: string | null;
    source_id: string; category: string | null; kind: string | null; score: number; ai_quality: number | null; canonical_id: number | null;
    published_at: string | null; first_seen_at: string;
  }>(
    `SELECT id, title, summary, image_url, url, url_key, raw, source_id, category, kind, score, ai_quality, canonical_id, published_at, first_seen_at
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
      canonicalId: r.canonical_id,
      ts: r.published_at || r.first_seen_at,
      publishedAt: r.published_at || r.first_seen_at,
      tsMs: ms,
    };
  });

  const clusters = computePulseClusters(rows, hours, nowMs, { preferZhTitle: topic.preferZhTitle === true }).slice(0, 60);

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
