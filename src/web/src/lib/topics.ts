/** 主题阅读的首页解析、本地访客主题与源过滤（DOM-free，供单测直接导入）。 */
import { validateTopicsConfig, type DefaultHome, type TopicDef } from "../../../shared/topics.ts";

export const LAST_HOME_KEY = "radar_last_home";
export const LAST_TOPIC_KEY = "radar_last_topic_id";
export const TOPIC_VIEW_KEY = "radar_topic_view";
export const LOCAL_TOPICS_KEY = "radar_local_topics";

export type TopicView = "magazine" | "compact";

/**
 * 裸访问（hash 空且 search 无 preset）时才应用默认主页：
 * 优先访客上次停留的主页，否则读服务端 defaultHome。显式 URL 一律不劫持。
 */
export function resolveInitialHome(input: {
  hash: string;
  search: string;
  lastHome?: string | null;
  serverDefaultHome?: string | null;
}): DefaultHome | null {
  const slug = (input.hash ?? "").replace(/^#/, "").replace(/^\//, "").split("?")[0] ?? "";
  if (slug) return null;
  if (typeof input.search === "string" && new URLSearchParams(input.search).has("preset")) return null;
  if (input.lastHome === "feed" || input.lastHome === "topics") return input.lastHome;
  return input.serverDefaultHome === "topics" ? "topics" : "feed";
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readLastHome(): DefaultHome | null {
  const value = storage()?.getItem(LAST_HOME_KEY);
  return value === "feed" || value === "topics" ? value : null;
}

export function writeLastHome(home: DefaultHome): void {
  try { storage()?.setItem(LAST_HOME_KEY, home); } catch { /* 隐私模式忽略 */ }
}

export function readLastTopicId(): string | null {
  return storage()?.getItem(LAST_TOPIC_KEY) || null;
}

export function writeLastTopicId(id: string): void {
  try { storage()?.setItem(LAST_TOPIC_KEY, id); } catch { /* 隐私模式忽略 */ }
}

export function readTopicView(): TopicView {
  return storage()?.getItem(TOPIC_VIEW_KEY) === "compact" ? "compact" : "magazine";
}

export function writeTopicView(view: TopicView): void {
  try { storage()?.setItem(TOPIC_VIEW_KEY, view); } catch { /* 隐私模式忽略 */ }
}

/** 本地访客主题读取：整套过 validateTopicsConfig，损坏时忽略不炸前端。 */
export function readLocalTopics(): TopicDef[] {
  const raw = storage()?.getItem(LOCAL_TOPICS_KEY);
  if (!raw) return [];
  try {
    const result = validateTopicsConfig({ defaultHome: "feed", items: JSON.parse(raw) as unknown });
    return result.ok ? result.config.items : [];
  } catch {
    return [];
  }
}

export function writeLocalTopics(items: TopicDef[]): boolean {
  const result = validateTopicsConfig({ defaultHome: "feed", items });
  if (!result.ok) return false;
  try {
    storage()?.setItem(LOCAL_TOPICS_KEY, JSON.stringify(result.config.items));
    return true;
  } catch {
    return false;
  }
}

/** 按源中文名或 ID 模糊过滤；query 中的空白忽略，方便连写搜索。 */
export function filterSources<T extends { id: string; name: string }>(sources: readonly T[], query: string): T[] {
  const needle = (query ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!needle) return [...sources];
  return sources.filter((s) =>
    (s.name ?? "").toLowerCase().replace(/\s+/g, "").includes(needle)
    || (s.id ?? "").toLowerCase().includes(needle),
  );
}
