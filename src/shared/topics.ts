/**
 * 「主题阅读」配置的唯一定义源，前端与服务端共用。
 *
 * 主题规则 = 包含来源（sourceIds）+ 标题关键词（keywords）的 OR 并集，
 * 再按 kindMode 限定内容形态、按 excludeKeywords 从标题/摘要剔除。
 */

export type TopicKindMode = "news" | "opensource" | "deals" | "all";
export type DefaultHome = "feed" | "topics";

export interface TopicDef {
  id: string;
  name: string;
  sourceIds?: string[];
  keywords?: string[];
  excludeKeywords?: string[];
  kindMode: TopicKindMode;
  defaultSort?: "hot" | "latest";
  order: number;
}

export interface TopicsConfig {
  defaultHome: DefaultHome;
  defaultTopicId?: string;
  items: TopicDef[];
}

export const TOPIC_KIND_MODES: readonly TopicKindMode[] = ["news", "opensource", "deals", "all"];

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
      sourceIds: ["rss-qbitai", "rss-huggingface-blog"],
      keywords: ["AI", "人工智能", "大模型", "LLM", "Agent", "智能体"],
      kindMode: "news",
      order: 0,
    },
    {
      id: "llm",
      name: "大模型追踪",
      sourceIds: ["rss-openai-blog"],
      keywords: ["OpenAI", "GPT", "Claude", "Anthropic", "Gemini", "DeepSeek", "Qwen", "千问", "Kimi", "月之暗面", "Grok", "GLM", "智谱", "豆包"],
      kindMode: "news",
      order: 1,
    },
    {
      id: "free-ai",
      name: "免费额度",
      sourceIds: [],
      keywords: ["免费额度", "免费API", "白嫖", "限免", "赠送", "试用", "free tier", "credits"],
      kindMode: "all",
      order: 2,
    },
    {
      id: "oss",
      name: "开源工具",
      sourceIds: ["rss-github-changelog"],
      keywords: ["开源", "GitHub", "开源框架", "开源模型"],
      kindMode: "all",
      order: 3,
    },
    {
      id: "digital",
      name: "数码硬件",
      sourceIds: ["rss-ifanr"],
      keywords: ["显卡", "GPU", "芯片", "英伟达", "NVIDIA", "AMD", "手机", "iPhone"],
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

type ValidationResult = { ok: true; config: TopicsConfig } | { ok: false; error: string };

function readStringList(
  value: unknown,
  field: string,
  label: string,
  maxCount: number,
  maxLength: number,
): { ok: true; list?: string[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true };
  if (!Array.isArray(value)) return { ok: false, error: `主题「${label}」的${field}必须是字符串数组` };
  if (value.length > maxCount) return { ok: false, error: `主题「${label}」的${field}最多 ${maxCount} 项` };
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
    const sourceIds = readStringList(item.sourceIds, "包含来源", name, MAX_SOURCE_IDS, MAX_SOURCE_ID_LENGTH);
    if (!sourceIds.ok) return sourceIds;
    const keywords = readStringList(item.keywords, "关键词", name, MAX_KEYWORDS, MAX_KEYWORD_LENGTH);
    if (!keywords.ok) return keywords;
    const excludeKeywords = readStringList(item.excludeKeywords, "排除关键词", name, MAX_KEYWORDS, MAX_KEYWORD_LENGTH);
    if (!excludeKeywords.ok) return excludeKeywords;

    if (!sourceIds.list?.length && !keywords.list?.length) {
      return { ok: false, error: `主题「${name}」请至少选择一个来源或添加一个关键词` };
    }

    items.push({
      id,
      name,
      kindMode: kindMode as TopicKindMode,
      ...(item.defaultSort === "hot" || item.defaultSort === "latest" ? { defaultSort: item.defaultSort } : {}),
      order: index,
      ...(sourceIds.list ? { sourceIds: sourceIds.list } : {}),
      ...(keywords.list ? { keywords: keywords.list } : {}),
      ...(excludeKeywords.list ? { excludeKeywords: excludeKeywords.list } : {}),
    });
  }

  const defaultTopicId = typeof raw.defaultTopicId === "string" && seen.has(raw.defaultTopicId)
    ? raw.defaultTopicId
    : undefined;
  return { ok: true, config: { defaultHome, items, ...(defaultTopicId ? { defaultTopicId } : {}) } };
}
