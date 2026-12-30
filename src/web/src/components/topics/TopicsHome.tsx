import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Compass, LayoutList, Loader2, Plus, Settings2, Sparkles } from "lucide-react";
import { DEFAULT_TOPICS_CONFIG, type DefaultHome, type TopicDef, type TopicsConfig } from "../../../../shared/topics.ts";
import { adminAuthHeaders } from "../../lib/auth.ts";
import { categoryLabelForPreset, timeAgo } from "../../lib/sources.ts";
import { sourceName } from "../../lib/sourceNames.ts";
import { cleanDisplaySummary } from "../../lib/displaySummary.ts";
import { t } from "../../lib/i18n.ts";
import { readLastTopicId, readLocalTopics, readTopicView, writeLastTopicId, writeLocalTopics, writeTopicView, type TopicView } from "../../lib/topics.ts";
import type { Item } from "../../types.ts";
import { TopicEditorModal } from "./TopicEditorModal.tsx";
import type { SourceOption } from "./SourceMultiSelect.tsx";

interface TopicsSnapshot extends TopicsConfig {
  version: number;
}

interface Props {
  sources: SourceOption[];
  adminReady: boolean;
  onOpenItem: (item: Item) => void;
  onRequireAuth: () => void;
  notify: (msg: string) => void;
}

const PAGE_SIZE = 20;

/** 独立第二主页：主题栏 + 杂志摘要流 / 紧凑视图。数据走 /api/topics 与 /api/items?topic=。 */
export function TopicsHome({ sources, adminReady, onOpenItem, onRequireAuth, notify }: Props) {
  const [serverConfig, setServerConfig] = useState<TopicsSnapshot | null>(null);
  const [localTopics, setLocalTopics] = useState<TopicDef[]>(() => readLocalTopics());
  const [activeId, setActiveId] = useState<string | null>(() => readLastTopicId());
  const [sort, setSort] = useState<"hot" | "latest">("hot");
  const [view, setView] = useState<TopicView>(() => readTopicView());
  const [editorMode, setEditorMode] = useState<"editor" | "manage" | null>(null);
  const [editing, setEditing] = useState<{ topic: TopicDef | null; isLocal: boolean }>({ topic: null, isLocal: false });

  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [configNonce, setConfigNonce] = useState(0);
  const [relatedOpenId, setRelatedOpenId] = useState<number | null>(null);
  const [relatedMap, setRelatedMap] = useState<Record<number, (Item & { sourceName?: string })[]>>({});
  const [relatedLoading, setRelatedLoading] = useState<number | null>(null);

  const reloadConfig = useCallback(() => setConfigNonce((n) => n + 1), []);
  useEffect(() => {
    const openManager = () => setEditorMode("manage");
    window.addEventListener("radar:open-topic-manager", openManager);
    return () => window.removeEventListener("radar:open-topic-manager", openManager);
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/topics", { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(t("主题配置加载失败"));
        return (await res.json()) as TopicsSnapshot;
      })
      .then((data) => { if (!ac.signal.aborted) setServerConfig(data); })
      .catch(() => { if (!ac.signal.aborted) setListError(t("主题配置加载失败")); });
    return () => ac.abort();
  }, [configNonce]);

  const allTopics = useMemo(() => [
    ...(serverConfig?.items ?? []).map((topic) => ({ topic, local: false })),
    ...localTopics.map((topic) => ({ topic, local: true })),
  ], [serverConfig, localTopics]);

  useEffect(() => {
    if (!allTopics.length) return;
    const exists = allTopics.some((entry) => entry.topic.id === activeId);
    if (exists) return;
    const preferred = serverConfig?.defaultTopicId;
    const next = preferred && allTopics.some((entry) => entry.topic.id === preferred)
      ? preferred
      : allTopics[0]!.topic.id;
    setActiveId(next);
    writeLastTopicId(next);
  }, [allTopics, activeId, serverConfig?.defaultTopicId]);

  const activeTopic = allTopics.find((entry) => entry.topic.id === activeId)?.topic ?? null;

  useEffect(() => {
    if (activeTopic) setSort(activeTopic.defaultSort ?? "hot");
    setRelatedOpenId(null);
  }, [activeTopic?.id, activeTopic?.defaultSort]);

  useEffect(() => {
    if (!activeId) return;
    const ac = new AbortController();
    setLoading(true);
    setListError(null);
    setRelatedOpenId(null);
    fetch(`/api/items?topic=${encodeURIComponent(activeId)}&sort=${sort}&limit=${PAGE_SIZE}&offset=0`, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(t("主题内容加载失败"));
        return (await res.json()) as { items: Item[]; total: number };
      })
      .then((data) => {
        if (ac.signal.aborted) return;
        setItems(data.items ?? []);
        setTotal(data.total ?? 0);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        setListError(err instanceof Error ? err.message : t("主题内容加载失败"));
        setLoading(false);
      });
    return () => ac.abort();
  }, [activeId, sort]);

  const loadMore = async () => {
    if (!activeId || loadingMore || items.length >= total) return;
    setLoadingMore(true);
    try {
      const res = await fetch(`/api/items?topic=${encodeURIComponent(activeId)}&sort=${sort}&limit=${PAGE_SIZE}&offset=${items.length}`);
      if (!res.ok) throw new Error(t("加载更多失败"));
      const data = (await res.json()) as { items: Item[]; total: number };
      setItems((current) => [...current, ...(data.items ?? [])]);
      setTotal(data.total ?? total);
    } catch {
      notify(t("加载更多失败，请稍后重试"));
    } finally {
      setLoadingMore(false);
    }
  };

  const toggleRelated = async (item: Item) => {
    if (relatedOpenId === item.id) { setRelatedOpenId(null); return; }
    setRelatedOpenId(item.id);
    if (relatedMap[item.id]) return;
    setRelatedLoading(item.id);
    try {
      const res = await fetch(`/api/items/${item.id}/related`);
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { items?: (Item & { sourceName?: string })[] };
      setRelatedMap((prev) => ({ ...prev, [item.id]: data.items ?? [] }));
    } catch {
      notify(t("关联报道加载失败"));
      setRelatedOpenId(null);
    } finally {
      setRelatedLoading(null);
    }
  };

  const saveServerConfig = async (next: TopicsConfig, extra?: { defaultTopicId?: string | null; defaultHome?: DefaultHome }): Promise<boolean> => {
    if (!serverConfig) return false;
    const body = {
      items: next.items,
      defaultHome: extra?.defaultHome ?? next.defaultHome,
      ...(extra?.defaultTopicId === null ? {} : { defaultTopicId: extra?.defaultTopicId ?? next.defaultTopicId }),
      expectedVersion: serverConfig.version,
    };
    const res = await fetch("/api/admin/topics", {
      method: "PUT",
      headers: { "content-type": "application/json", ...adminAuthHeaders() },
      body: JSON.stringify(body),
    });
    if (res.status === 401 || res.status === 403) {
      notify(t("保存全站主题需要管理密码"));
      onRequireAuth();
      return false;
    }
    const data = (await res.json().catch(() => ({}))) as TopicsSnapshot & { error?: string };
    if (!res.ok) { notify(data.error ?? t("保存失败")); return false; }
    setServerConfig(data);
    notify(t("全站主题已保存"));
    return true;
  };

  const persistLocal = (next: TopicDef[]) => {
    if (!writeLocalTopics(next)) { notify(t("主题配置不合法，请检查来源与关键词")); return false; }
    setLocalTopics(next);
    return true;
  };

  const handleSaveLocal = (topic: TopicDef) => {
    const index = localTopics.findIndex((entry) => entry.id === topic.id);
    const next = index >= 0 ? localTopics.map((entry, i) => i === index ? topic : entry) : [...localTopics, topic];
    if (!persistLocal(next)) return;
    setActiveId(topic.id);
    writeLastTopicId(topic.id);
    setEditorMode(null);
    notify(t("已保存到我的浏览器"));
  };

  const handleSaveServer = async (topic: TopicDef, setAsDefaultTopic: boolean): Promise<boolean> => {
    if (!serverConfig) return false;
    const index = serverConfig.items.findIndex((entry) => entry.id === topic.id);
    const nextItems = index >= 0 ? serverConfig.items.map((entry, i) => i === index ? topic : entry) : [...serverConfig.items, topic];
    const ok = await saveServerConfig({ ...serverConfig, items: nextItems }, setAsDefaultTopic ? { defaultTopicId: topic.id } : {});
    if (ok) {
      setActiveId(topic.id);
      writeLastTopicId(topic.id);
      setEditorMode(null);
    }
    return ok;
  };

  const handleDelete = (topic: TopicDef, isLocal: boolean) => {
    if (isLocal) {
      if (persistLocal(localTopics.filter((entry) => entry.id !== topic.id))) notify(t("个人主题已删除"));
      return;
    }
    if (!serverConfig) return;
    const nextItems = serverConfig.items.filter((entry) => entry.id !== topic.id);
    void saveServerConfig({ ...serverConfig, items: nextItems }, serverConfig.defaultTopicId === topic.id ? { defaultTopicId: null } : {});
  };

  const handleMove = (topic: TopicDef, isLocal: boolean, direction: -1 | 1) => {
    if (isLocal) {
      const list = [...localTopics];
      const index = list.findIndex((entry) => entry.id === topic.id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= list.length) return;
      [list[index], list[target]] = [list[target]!, list[index]!];
      persistLocal(list.map((entry, i) => ({ ...entry, order: i })));
      return;
    }
    if (!serverConfig) return;
    const list = [...serverConfig.items];
    const index = list.findIndex((entry) => entry.id === topic.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target]!, list[index]!];
    void saveServerConfig({ ...serverConfig, items: list.map((entry, i) => ({ ...entry, order: i })) });
  };

  const selectTopic = (id: string) => {
    setActiveId(id);
    writeLastTopicId(id);
  };

  const switchView = (next: TopicView) => {
    setView(next);
    writeTopicView(next);
  };

  return (
    <div className="w-full">
      {/* 主题栏 */}
      {/* 主题栏：与工作台频道栏同处首行通栏，切换时骨架不动 */}
      <div className="flex items-center gap-2 border-b border-ink-200 bg-surface px-3.5 py-2.5 sm:px-6">
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {allTopics.map(({ topic, local }) => (
            <button
              key={`${local ? "local" : "site"}:${topic.id}`}
              type="button"
              aria-current={topic.id === activeId ? "page" : undefined}
              onClick={() => selectTopic(topic.id)}
              className={`inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full border px-3.5 text-[13px] transition-colors ${topic.id === activeId ? "border-brand-border bg-brand-subtle font-medium text-accent" : "border-ink-200 bg-surface text-ink-600 hover:border-ink-300 hover:text-ink-900"}`}
            >
              <span>{topic.name}</span>
              {local && <span className={`rounded px-1 text-[10px] ${topic.id === activeId ? "bg-white/70 text-accent" : "bg-canvas-subtle text-accent"}`}>{t("个人")}</span>}
            </button>
          ))}
          <button
            type="button"
            aria-label={t("新建主题")}
            title={t("新建主题")}
            onClick={() => { setEditing({ topic: null, isLocal: false }); setEditorMode("editor"); }}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed border-ink-300 text-ink-500 hover:border-accent hover:text-accent"
          >
            <Plus size={15} />
          </button>
        </div>
        <button
          type="button"
          onClick={() => setEditorMode("manage")}
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-md border border-ink-200 bg-surface px-3 text-[12px] font-medium text-ink-700 hover:border-accent hover:text-accent"
        >
          <Settings2 size={13} aria-hidden="true" /> {t("主题管理")}
        </button>
      </div>
      <div className="mx-auto w-full max-w-[880px] px-3.5 pt-4 sm:px-6 sm:pt-5">

      {/* 排序与视图 */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-2">
          <span className="text-ink-400">{t("排序")}</span>
          <div className="inline-flex rounded-md border border-ink-200 bg-surface p-0.5">
            {(["hot", "latest"] as const).map((key) => (
              <button key={key} type="button" onClick={() => setSort(key)} className={`rounded px-2.5 py-1 ${sort === key ? "bg-surface-muted font-medium text-ink-900" : "text-ink-500"}`}>
                {key === "hot" ? t("推荐") : t("最新")}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-ink-400">{t("视图")}</span>
          <div className="inline-flex rounded-md border border-ink-200 bg-surface p-0.5">
            <button type="button" onClick={() => switchView("magazine")} className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${view === "magazine" ? "bg-surface-muted font-medium text-ink-900" : "text-ink-500"}`}>
              <Sparkles size={12} /> {t("杂志摘要流")}
            </button>
            <button type="button" onClick={() => switchView("compact")} className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${view === "compact" ? "bg-surface-muted font-medium text-ink-900" : "text-ink-500"}`}>
              <LayoutList size={12} /> {t("紧凑")}
            </button>
          </div>
        </div>
      </div>

      {listError && <div role="alert" className="mb-4 rounded-md bg-alert-subtle p-3 text-[12px] text-alert">{listError}</div>}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-400"><Loader2 size={15} className="animate-spin" /> {t("载入中…")}</div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-ink-200 bg-surface-muted/40 px-6 py-16 text-center">
          <Compass size={24} className="mx-auto mb-3 text-ink-300" />
          <p className="text-[14px] font-medium text-ink-700">{t("这个主题暂时没有内容")}</p>
          <p className="mt-1 text-[12px] text-ink-400">{t("可调整包含来源、关键词或时间范围后再看")}</p>
        </div>
      ) : view === "magazine" ? (
        <div className="space-y-4">
          {items.map((item) => {
            const summary = cleanDisplaySummary(item.summary, item.title);
            const cat = item.category ? categoryLabelForPreset(item.category, "info") : "";
            const related = relatedMap[item.id];
            return (
              <article key={item.id} className="rounded-lg border border-ink-200 bg-surface p-5 transition-colors hover:border-ink-300 sm:p-6">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-500">
                  <span className="font-medium text-ink-700">{sourceName(item.source_id)}</span>
                  {cat && <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[11px] text-ink-600">{cat}</span>}
                  <span className="ml-auto shrink-0 text-ink-400">{timeAgo(item.published_at ?? item.first_seen_at)}</span>
                </div>
                <button type="button" onClick={() => onOpenItem(item)} className="block w-full text-left">
                  <h2 className="text-[18px] font-semibold leading-snug text-ink-950 hover:text-accent">{item.title}</h2>
                </button>
                {summary && <p className="mt-2.5 line-clamp-3 text-[14px] leading-relaxed text-ink-600">{summary}</p>}
                <div className="mt-3.5 flex flex-wrap items-center gap-3 text-[12px] text-ink-400">
                  {(item.dupCount ?? 1) > 1 && (
                    <button type="button" onClick={() => void toggleRelated(item)} className="font-medium text-accent hover:underline">
                      {relatedOpenId === item.id ? t("收起相关") : t("{n} 篇相关", { n: item.dupCount ?? 1 })}
                    </button>
                  )}
                  <div className="ml-auto flex items-center gap-3">
                    <button type="button" onClick={() => onOpenItem(item)} className="text-ink-600 hover:text-accent">{t("详情")}</button>
                    <a href={item.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-0.5 text-ink-600 hover:text-accent">
                      {t("阅读原文")} <ArrowUpRight size={12} aria-hidden="true" />
                    </a>
                  </div>
                </div>
                {relatedOpenId === item.id && (
                  <div className="mt-3 border-t border-ink-200 pt-3">
                    {relatedLoading === item.id ? (
                      <p className="flex items-center gap-1.5 text-[12px] text-ink-400"><Loader2 size={12} className="animate-spin" /> {t("加载中…")}</p>
                    ) : (
                      <ul className="space-y-1.5 text-[12px]">
                        {(related ?? []).map((rel) => (
                          <li key={rel.id} className="flex items-center gap-2">
                            <span className="shrink-0 text-ink-400">{rel.sourceName ?? sourceName(rel.source_id)}</span>
                            <a href={rel.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-ink-700 hover:text-accent">{rel.title}</a>
                          </li>
                        ))}
                        {related?.length === 0 && <li className="text-ink-400">{t("暂无可展开的关联报道")}</li>}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <div className="divide-y divide-ink-200 overflow-hidden rounded-lg border border-ink-200 bg-surface">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-3 px-4 py-3.5">
              <button type="button" onClick={() => onOpenItem(item)} className="min-w-0 flex-1 text-left">
                <p className="text-[15px] font-medium leading-snug text-ink-900 hover:text-accent">{item.title}</p>
                <p className="mt-1 truncate text-[11px] text-ink-400">{sourceName(item.source_id)} · {timeAgo(item.published_at ?? item.first_seen_at)}</p>
              </button>
              <a href={item.url} target="_blank" rel="noreferrer" aria-label={t("阅读原文")} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-ink-400 hover:text-accent">
                <ArrowUpRight size={14} />
              </a>
            </div>
          ))}
        </div>
      )}

      {items.length < total && (
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadMore()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md border border-ink-200 bg-surface px-4 text-[12px] font-medium text-ink-700 hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {loadingMore && <Loader2 size={13} className="animate-spin" />}
            {t("加载更多")}
          </button>
        </div>
      )}

      <TopicEditorModal
        mode={editorMode}
        topic={editing.topic}
        isLocal={editing.isLocal}
        sources={sources}
        serverConfig={serverConfig ?? { ...DEFAULT_TOPICS_CONFIG, version: 0 }}
        localTopics={localTopics}
        onClose={() => setEditorMode(null)}
        onEdit={(topic, isLocal) => { setEditing({ topic, isLocal }); setEditorMode("editor"); }}
        onNew={() => { setEditing({ topic: null, isLocal: false }); setEditorMode("editor"); }}
        onSaveLocal={handleSaveLocal}
        onSaveServer={handleSaveServer}
        onDelete={handleDelete}
        onMove={handleMove}
        onResetFactory={() => {
          void saveServerConfig({ ...DEFAULT_TOPICS_CONFIG, defaultHome: serverConfig?.defaultHome ?? "feed" });
          setEditorMode(null);
        }}
        onDefaultHome={(home) => { if (serverConfig) void saveServerConfig(serverConfig, { defaultHome: home }); }}
        adminReady={adminReady}
      />
      </div>
    </div>
  );
}

