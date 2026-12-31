import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Settings2 } from "lucide-react";
import { DEFAULT_TOPICS_CONFIG, type DefaultHome, type TopicDef, type TopicsConfig } from "../../../../shared/topics.ts";
import { adminAuthHeaders } from "../../lib/auth.ts";
import { t } from "../../lib/i18n.ts";
import { readLastTopicId, readLocalTopics, writeLastTopicId, writeLocalTopics } from "../../lib/topics.ts";
import { TopicEditorModal } from "./TopicEditorModal.tsx";
import { TopicPulseBoard } from "./TopicPulseBoard.tsx";
import type { SourceOption } from "./SourceMultiSelect.tsx";
import type { Item } from "../../types.ts";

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

/** 独立第二主页：主题胶囊栏（与工作台频道栏同位）+ 主题热点榜（默认 24h、按热度排序）。 */
export function TopicsHome({ sources, adminReady, onOpenItem, onRequireAuth, notify }: Props) {
  const [serverConfig, setServerConfig] = useState<TopicsSnapshot | null>(null);
  const [localTopics, setLocalTopics] = useState<TopicDef[]>(() => readLocalTopics());
  const [activeId, setActiveId] = useState<string | null>(() => readLastTopicId());
  const [editorMode, setEditorMode] = useState<"editor" | "manage" | null>(null);
  const [editing, setEditing] = useState<{ topic: TopicDef | null; isLocal: boolean }>({ topic: null, isLocal: false });
  const [configError, setConfigError] = useState<string | null>(null);
  const [configNonce, setConfigNonce] = useState(0);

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
      .then((data) => { if (!ac.signal.aborted) { setServerConfig(data); setConfigError(null); } })
      .catch(() => { if (!ac.signal.aborted) setConfigError(t("主题配置加载失败")); });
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

  const activeEntry = allTopics.find((entry) => entry.topic.id === activeId) ?? null;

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
      reloadConfig();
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

  const activeLocalSpec = activeEntry?.local
    ? JSON.stringify({
        name: activeEntry.topic.name,
        sourceIds: activeEntry.topic.sourceIds ?? [],
        keywords: activeEntry.topic.keywords ?? [],
        excludeKeywords: activeEntry.topic.excludeKeywords ?? [],
        kindMode: activeEntry.topic.kindMode,
      })
    : null;

  return (
    <div className="w-full">
      {/* 主题栏：与下方 1060px 画布严格左右对齐，透明底融入液态玻璃，底部细线分隔 */}
      <div className="mx-auto w-full max-w-[1060px] px-3.5 pt-3 sm:px-6">
      <div className="flex items-center gap-2 border-b border-ink-200/70 pb-2.5">
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          {allTopics.map(({ topic, local }) => (
            <button
              key={`${local ? "local" : "site"}:${topic.id}`}
              type="button"
              aria-current={topic.id === activeId ? "page" : undefined}
              onClick={() => selectTopic(topic.id)}
              className={`inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full border px-3.5 text-[13px] transition-colors ${topic.id === activeId ? "border-brand-border bg-brand-subtle font-medium text-accent" : "border-ink-200 text-ink-600 hover:border-accent/60 hover:text-accent"}`}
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
      </div>

      {configError && (
        <div role="alert" className="mx-auto mt-4 flex max-w-[1100px] items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-700">
          <span>{configError}</span>
          <button type="button" onClick={reloadConfig} className="font-medium underline">{t("重试")}</button>
        </div>
      )}

      {activeEntry ? (
        <TopicPulseBoard
          key={`${activeEntry.local ? "local" : "site"}:${activeEntry.topic.id}:${activeLocalSpec ? activeLocalSpec.length : 0}`}
          topicId={activeEntry.topic.id}
          topicName={activeEntry.topic.name}
          localSpec={activeLocalSpec}
          onOpenItem={onOpenItem}
        />
      ) : (
        <div className="mx-auto max-w-[1100px] px-6 py-16 text-center text-[13px] text-ink-400">{t("载入中…")}</div>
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
  );
}
