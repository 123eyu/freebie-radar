/**
 * 「主题阅读」配置的唯一定义源，前端与服务端共用。
 *
 * 主题规则 = 包含来源（sourceIds）+ 标题关键词（keywords）的 OR 并集（sourceKeywordOnly=true 时取交集），
 * 再按 kindMode 限定内容形态、按 excludeKeywords 从标题/摘要剔除。
 */

export type TopicKindMode = "news" | "opensource" | "deals" | "all";
export type DefaultHome = "feed" | "topics";

export interface TopicDef {
  id: string;
  name: string;
  sourceIds?: string[];
  keywords?: string[];
  /** 排除的数据源 ID；undefined=未配置（news 走默认排除），[]=显式不排除 */
  excludeSourceIds?: string[];
  excludeKeywords?: string[];
  kindMode: TopicKindMode;
  defaultSort?: "hot" | "latest";
  minScore?: number;
  /** true = 仅在 sourceIds 内匹配 keywords（两者都非空时取交集而非并集）；默认 false 保持来源全收+关键词补充。 */
  sourceKeywordOnly?: boolean;
  /** true = 中文阅读优先：簇内优先取中文标题作为代表卡片标题；若簇代表标题仍为纯英文（未合并进中文报道），其最终展示热度 heat 按 0.72 折算后再参与排序（保证排序与展示数字严格一致、绝不倒挂）。 */
  preferZhTitle?: boolean;
  order: number;
}

export interface TopicsConfig {
  defaultHome: DefaultHome;
  defaultTopicId?: string;
  items: TopicDef[];
}

export const TOPIC_KIND_MODES: readonly TopicKindMode[] = ["news", "opensource", "deals", "all"];

/** 资讯主题出厂默认排除的数据源：导购站与 TG 优惠聚合大量文章 kind=info，不属于行业资讯。 */
export const DEFAULT_NEWS_EXCLUDE_SOURCE_IDS: readonly string[] = ["rss-smzdm", "tg-cn-deals"];

/** 三态语义：undefined=未配置走 news 出厂默认，[]=显式不排除，非空=自定义排除；用户显式包含的来源优先，永不被排除。 */
export function resolveTopicExcludeSourceIds(topic: Pick<TopicDef, "sourceIds" | "excludeSourceIds" | "kindMode">): string[] {
  const base = topic.excludeSourceIds !== undefined
    ? topic.excludeSourceIds
    : (topic.kindMode === "news" ? [...DEFAULT_NEWS_EXCLUDE_SOURCE_IDS] : []);
  const included = new Set(topic.sourceIds ?? []);
  const out: string[] = [];
  for (const id of base) {
    if (!included.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 构造主题「包含条件」SQL 片段并同步追加参数；sourceKeywordOnly=true 时来源与关键词取交集，否则并集。 */
export function topicIncludeSql(
  topic: Pick<TopicDef, "sourceIds" | "keywords" | "sourceKeywordOnly">,
  pushParam: (value: string) => void,
): string {
  const sourceIds = topic.sourceIds ?? [];
  const kws = (topic.keywords ?? []).map((k) => k.trim()).filter(Boolean);
  const hasSrc = sourceIds.length > 0;
  const hasKw = kws.length > 0;
  if (!hasSrc && !hasKw) return "1 = 0";
  const srcCond = hasSrc ? `source_id IN (${sourceIds.map(() => "?").join(",")})` : "";
  const kwCond = hasKw
    ? `((${kws.map(() => "instr(lower(COALESCE(title,'')), ?) > 0").join(" OR ")}) AND topic_kw_match_any(COALESCE(title,''), ?) = 1)`
    : "";
  if (hasSrc) for (const id of sourceIds) pushParam(id);
  if (hasKw) {
    // 先用 SQLite 内建 C 函数 instr 粗筛候选，再单次 JS 精筛词边界，避免几十万次 JS 调用慢查询
    for (const kw of kws) pushParam(kw.toLowerCase());
    pushParam(JSON.stringify(kws));
  }
  if (hasSrc && hasKw) return `(${srcCond} ${topic.sourceKeywordOnly === true ? "AND" : "OR"} ${kwCond})`;
  return srcCond || kwCond;
}

/** 各形态对应的 items.kind 集合（与服务端 taxonomy 的 kind 词表一致，不含 noise）。 */
export const TOPIC_KIND_MODE_KINDS: Record<TopicKindMode, readonly string[]> = {
  news: ["news", "info"],
  opensource: ["opensource"],
  deals: ["freebie", "deal"],
  all: ["news", "info", "opensource", "freebie", "deal"],
};

export const DEFAULT_TOPICS_CONFIG: TopicsConfig = {
  defaultHome: "feed",
  items: [
    {
      id: "ai",
      name: "AI 综合",
      sourceIds: ["rss-qbitai", "rss-ithome", "rss-landian", "rss-geekpark", "rss-thedecoder", "rss-tmtpost", "linuxdo-news", "rss-hnrss", "rss-deepflood", "rss-nodeseek", "hn-ai-discuss"],
      keywords: ["AI", "人工智能", "大模型", "LLM", "Agent", "智能体", "OpenAI", "Claude", "GPT", "Gemini", "DeepSeek", "Qwen", "Grok", "Anthropic", "AIGC"],
      preferZhTitle: true,
      sourceKeywordOnly: true,
      kindMode: "news",
      order: 0,
    },
    {
      id: "llm",
      name: "大模型追踪",
      sourceIds: ["rss-qbitai", "rss-thedecoder", "rss-landian", "rss-ithome", "rss-tmtpost", "rss-geekpark", "linuxdo-news", "rss-deepflood", "rss-nodeseek", "hn-ai-discuss"],
      keywords: ["OpenAI", "GPT", "Claude", "Anthropic", "Gemini", "DeepSeek", "Qwen", "千问", "Kimi", "月之暗面", "Grok", "GLM", "智谱", "豆包", "Llama", "Sora", "Mistral"],
      preferZhTitle: true,
      sourceKeywordOnly: true,
      kindMode: "news",
      order: 1,
    },
    {
      id: "free-ai",
      name: "免费额度",
      sourceIds: [],
      keywords: ["免费额度", "免费API", "免费 API", "API额度", "免费调用", "免费试用", "credits", "赠送"],
      excludeKeywords: ["喜加一", "Epic限免", "Steam限免", "限免游戏"],
      kindMode: "all",
      order: 2,
    },
    {
      id: "oss",
      name: "开源工具",
      sourceIds: ["rss-github-changelog", "rss-openalternative"],
      keywords: ["开源", "GitHub", "开源框架", "开源模型", "开源项目"],
      kindMode: "all",
      order: 3,
    },
    {
      id: "digital",
      name: "数码硬件",
      sourceIds: ["rss-ithome", "rss-ifanr", "rss-landian", "rss-geekpark", "rss-9to5mac"],
      keywords: ["显卡", "GPU", "芯片", "英伟达", "NVIDIA", "AMD", "手机", "iPhone", "iOS", "华为", "小米", "骁龙", "联发科", "折叠屏", "笔记本", "平板", "耳机", "相机", "Apple", "iPad", "Mac"],
      preferZhTitle: true,
      sourceKeywordOnly: true,
      kindMode: "news",
      order: 4,
    },
  ],
};

const TOPIC_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CJK_PATTERN = /[\u2e80-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const MAX_TOPICS = 20;
const MAX_NAME_LENGTH = 16;
const MAX_SOURCE_IDS = 50;
const MAX_SOURCE_ID_LENGTH = 64;
const MAX_KEYWORDS = 30;
const MAX_KEYWORD_LENGTH = 50;

export function cloneTopicsConfig(config: TopicsConfig): TopicsConfig {
  return {
    defaultHome: config.defaultHome,
    ...(config.defaultTopicId ? { defaultTopicId: config.defaultTopicId } : {}),
    items: config.items.map((item) => ({
      ...item,
      ...(item.sourceIds ? { sourceIds: [...item.sourceIds] } : {}),
      ...(item.keywords ? { keywords: [...item.keywords] } : {}),
      ...(item.excludeKeywords ? { excludeKeywords: [...item.excludeKeywords] } : {}),
      ...(item.excludeSourceIds ? { excludeSourceIds: [...item.excludeSourceIds] } : {}),
    })),
  };
}

/**
 * 关键词匹配：含 CJK 用大小写不敏感子串；纯英文/数字用词边界断言，
 * 避免 `AI` 误命中 `Email` / `said` / `OpenAI`，而 `C++` 这类以符号结尾的词不强制尾边界。
 */
export function topicKwMatch(text: unknown, keyword: unknown): boolean {
  if (typeof text !== "string" || typeof keyword !== "string") return false;
  const kw = keyword.trim();
  if (!kw) return false;
  try {
    if (CJK_PATTERN.test(kw)) return text.toLowerCase().includes(kw.toLowerCase());
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefix = /^[A-Za-z0-9]/.test(kw) ? "(?<![A-Za-z0-9])" : "";
    const suffix = /[A-Za-z0-9]$/.test(kw) ? "(?![A-Za-z0-9])" : "";
    return new RegExp(prefix + escaped + suffix, "i").test(text);
  } catch {
    return false;
  }
}

const REGEX_CACHE = new Map<string, Array<{ re?: RegExp; lower: string }>>();
const MAX_REGEX_CACHE = 128;

/** 批量关键词一次调用匹配：预编译正则缓存避免逐行 new RegExp，供 SQL 函数单次调用。 */
export function topicKeywordsMatchAny(text: unknown, keywordsJson: unknown): boolean {
  if (typeof text !== "string" || typeof keywordsJson !== "string" || !text) return false;
  try {
    let rules = REGEX_CACHE.get(keywordsJson);
    if (!rules) {
      const arr = JSON.parse(keywordsJson);
      if (!Array.isArray(arr)) return false;
      rules = [];
      for (const raw of arr) {
        if (typeof raw !== "string") continue;
        const kw = raw.trim();
        if (!kw) continue;
        if (CJK_PATTERN.test(kw)) {
          rules.push({ lower: kw.toLowerCase() });
        } else {
          const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const prefix = /^[A-Za-z0-9]/.test(kw) ? "(?<![A-Za-z0-9])" : "";
          const suffix = /[A-Za-z0-9]$/.test(kw) ? "(?![A-Za-z0-9])" : "";
          rules.push({ re: new RegExp(prefix + escaped + suffix, "i"), lower: kw.toLowerCase() });
        }
      }
      if (REGEX_CACHE.size >= MAX_REGEX_CACHE) {
        const oldest = REGEX_CACHE.keys().next().value;
        if (oldest !== undefined) REGEX_CACHE.delete(oldest);
      }
      REGEX_CACHE.set(keywordsJson, rules);
    }
    const lowerText = text.toLowerCase();
    for (const r of rules) {
      if (r.re ? r.re.test(text) : lowerText.includes(r.lower)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

type ValidationResult = { ok: true; config: TopicsConfig } | { ok: false; error: string };

function readStringList(
  value: unknown,
  field: string,
  label: string,
  maxCount: number,
  maxLength: number,
  unit = "项",
): { ok: true; list?: string[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  if (!Array.isArray(value)) return { ok: false, error: `主题「${label}」的${field}必须是字符串数组` };
  if (value.length > maxCount) return { ok: false, error: `主题「${label}」的${field}最多 ${maxCount} ${unit}` };
  const list: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return { ok: false, error: `主题「${label}」的${field}必须是字符串数组` };
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > maxLength) {
      return { ok: false, error: `主题「${label}」的${field}每项不能为空且最多 ${maxLength} 个字符` };
    }
    if (!list.includes(trimmed)) list.push(trimmed);
  }
  return { ok: true, list };
}

/** 整份校验并归一化；任何一项不合法都整份拒绝，绝不对非字符串调 String()。 */
export function validateTopicsConfig(input: unknown): ValidationResult {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "主题配置格式不对" };
  }
  const raw = input as Record<string, unknown>;
  if (!Array.isArray(raw.items)) return { ok: false, error: "主题列表必须是数组" };
  if (raw.items.length > MAX_TOPICS) return { ok: false, error: `主题数量最多 ${MAX_TOPICS} 个` };

  const defaultHome = raw.defaultHome === undefined ? "feed" : raw.defaultHome;
  if (defaultHome !== "feed" && defaultHome !== "topics") {
    return { ok: false, error: "默认主页只能是 feed 或 topics" };
  }

  const items: TopicDef[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.items.entries()) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: `第 ${index + 1} 个主题：格式不对` };
    }
    const item = entry as Record<string, unknown>;
    const id = item.id;
    if (typeof id !== "string" || !TOPIC_ID_PATTERN.test(id)) {
      return { ok: false, error: `第 ${index + 1} 个主题：ID 只能是小写字母、数字和连字符（1-32 位）` };
    }
    if (seen.has(id)) return { ok: false, error: `主题 ID 重复：${id}` };
    seen.add(id);

    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!name) return { ok: false, error: `第 ${index + 1} 个主题：名称不能为空` };
    if (name.length > MAX_NAME_LENGTH) return { ok: false, error: `主题「${name}」名称最多 ${MAX_NAME_LENGTH} 个字` };

    const kindMode = item.kindMode === undefined ? "news" : item.kindMode;
    if (!TOPIC_KIND_MODES.includes(kindMode as TopicKindMode)) {
      return { ok: false, error: `主题「${name}」的内容形态不合法` };
    }

    if (item.defaultSort !== undefined && item.defaultSort !== "hot" && item.defaultSort !== "latest") {
      return { ok: false, error: `主题「${name}」的默认排序不合法` };
    }
    if (item.minScore !== undefined && (typeof item.minScore !== "number" || !Number.isInteger(item.minScore) || item.minScore < 0 || item.minScore > 100)) {
      return { ok: false, error: `主题「${name}」的最低质量分需为 0-100 整数` };
    }
    if (item.sourceKeywordOnly !== undefined && typeof item.sourceKeywordOnly !== "boolean") {
      return { ok: false, error: `主题「${name}」的仅按来源筛选开关不合法` };
    }
    if (item.preferZhTitle !== undefined && typeof item.preferZhTitle !== "boolean") {
      return { ok: false, error: `主题「${name}」的中文阅读优先开关不合法` };
    }
    const sourceIds = readStringList(item.sourceIds, "包含来源", name, MAX_SOURCE_IDS, MAX_SOURCE_ID_LENGTH);
    if (!sourceIds.ok) return sourceIds;
    const keywords = readStringList(item.keywords, "关键词", name, MAX_KEYWORDS, MAX_KEYWORD_LENGTH);
    if (!keywords.ok) return keywords;
    const excludeKeywords = readStringList(item.excludeKeywords, "排除关键词", name, MAX_KEYWORDS, MAX_KEYWORD_LENGTH);
    if (!excludeKeywords.ok) return excludeKeywords;
    const excludeSourceIds = readStringList(item.excludeSourceIds, "排除来源", name, MAX_SOURCE_IDS, MAX_SOURCE_ID_LENGTH, "个");
    if (!excludeSourceIds.ok) return excludeSourceIds;

    if (!sourceIds.list?.length && !keywords.list?.length) {
      return { ok: false, error: `主题「${name}」请至少选择一个来源或添加一个关键词` };
    }

    items.push({
      id,
      name,
      kindMode: kindMode as TopicKindMode,
      ...(item.defaultSort === "hot" || item.defaultSort === "latest" ? { defaultSort: item.defaultSort } : {}),
      ...(typeof item.minScore === "number" ? { minScore: item.minScore } : {}),
      ...(typeof item.sourceKeywordOnly === "boolean" ? { sourceKeywordOnly: item.sourceKeywordOnly } : {}),
      ...(typeof item.preferZhTitle === "boolean" ? { preferZhTitle: item.preferZhTitle } : {}),
      order: index,
      ...(sourceIds.list ? { sourceIds: sourceIds.list } : {}),
      ...(keywords.list ? { keywords: keywords.list } : {}),
      ...(excludeKeywords.list ? { excludeKeywords: excludeKeywords.list } : {}),
      ...(excludeSourceIds.list ? { excludeSourceIds: excludeSourceIds.list } : {}),
    });
  }

  const defaultTopicId = typeof raw.defaultTopicId === "string" && seen.has(raw.defaultTopicId)
    ? raw.defaultTopicId
    : undefined;
  return { ok: true, config: { defaultHome, items, ...(defaultTopicId ? { defaultTopicId } : {}) } };
}
