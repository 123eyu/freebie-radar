import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, RotateCcw, Save, Trash2, X } from "lucide-react";
import { DEFAULT_NEWS_EXCLUDE_SOURCE_IDS, TOPIC_KIND_MODES, type DefaultHome, type TopicDef, type TopicKindMode, type TopicsConfig } from "../../../../shared/topics.ts";
import { t } from "../../lib/i18n.ts";
import { SourceMultiSelect, type SourceOption } from "./SourceMultiSelect.tsx";

function kindLabel(mode: TopicKindMode): string {
  switch (mode) {
    case "news": return t("只要新闻与资讯");
    case "opensource": return t("只看开源项目");
    case "deals": return t("福利与好价");
    case "all": return t("全部混合");
  }
}

function KeywordChips({ label, value, onChange, placeholder }: { label: string; value: string[]; onChange: (next: string[]) => void; placeholder: string }) {
  const [input, setInput] = useState("");
  const add = (raw: string) => {
    for (const part of raw.split(/[,，]+/)) {
      const word = part.trim();
      if (word && !value.includes(word)) onChange([...value, word]);
    }
    setInput("");
  };
  return (
    <div>
      <label className="mb-1 block text-[12px] font-medium text-ink-700">{label}</label>
      <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-ink-200 bg-surface px-2 py-1.5">
        {value.map((word) => (
          <span key={word} className="inline-flex items-center gap-1 rounded bg-canvas-subtle px-2 py-0.5 text-[12px] text-ink-800">
            <span className="max-w-[180px] truncate">{word}</span>
            <button
              type="button"
              aria-label={t("删除 {word}", { word })}
              className="inline-flex h-4 w-4 items-center justify-center rounded text-ink-400 hover:text-ink-900"
              onClick={() => onChange(value.filter((w) => w !== word))}
            >
              <X size={11} />
            </button>
          </span>
        ))}
        <input
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === "," || event.key === "，") {
              event.preventDefault();
              add(input);
            }
          }}
          onBlur={() => { if (input.trim()) add(input); }}
          placeholder={placeholder}
          className="min-w-[200px] flex-1 bg-transparent text-[12px] text-ink-900 outline-none placeholder:text-ink-400"
        />
      </div>
    </div>
  );
}

export interface TopicEditorModalProps {
  mode: "editor" | "manage" | null;
  topic: TopicDef | null;
  isLocal: boolean;
  sources: SourceOption[];
  serverConfig: TopicsConfig;
  localTopics: TopicDef[];
  onClose: () => void;
  onEdit: (topic: TopicDef, isLocal: boolean) => void;
  onNew: () => void;
  onSaveLocal: (topic: TopicDef) => void;
  onSaveServer: (topic: TopicDef, setAsDefaultTopic: boolean, defaultHome?: DefaultHome) => Promise<boolean>;
  onDelete: (topic: TopicDef, isLocal: boolean) => void;
  onMove: (topic: TopicDef, isLocal: boolean, direction: -1 | 1) => void;
  onResetFactory: () => void;
  onDefaultHome: (home: DefaultHome) => void;
  adminReady: boolean;
}

/** 主题编辑弹窗 + 主题管理视图（新建/编辑/排序/删除/恢复出厂/默认主页）。 */
export function TopicEditorModal(props: TopicEditorModalProps) {
  const { mode, topic, isLocal, sources, serverConfig, localTopics, onClose } = props;
  const [name, setName] = useState("");
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [excludeSourceIds, setExcludeSourceIds] = useState<string[]>([]);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [excludeKeywords, setExcludeKeywords] = useState<string[]>([]);
  const [kindMode, setKindMode] = useState<TopicKindMode>("news");
  const [defaultSort, setDefaultSort] = useState<"hot" | "latest">("hot");
  const [minScore, setMinScore] = useState<number>(55);
  const [setAsDefaultTopic, setSetAsDefaultTopic] = useState(false);
  const [sourceKeywordOnly, setSourceKeywordOnly] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (mode !== "editor") return;
    setName(topic?.name ?? "");
    setSourceIds(topic?.sourceIds ? [...topic.sourceIds] : []);
    setExcludeSourceIds(topic?.excludeSourceIds ? [...topic.excludeSourceIds] : (topic?.kindMode === "news" ? [...DEFAULT_NEWS_EXCLUDE_SOURCE_IDS] : []));
    setKeywords(topic?.keywords ? [...topic.keywords] : []);
    setExcludeKeywords(topic?.excludeKeywords ? [...topic.excludeKeywords] : []);
    setKindMode(topic?.kindMode ?? "news");
    setDefaultSort(topic?.defaultSort ?? "hot");
    setMinScore(typeof topic?.minScore === "number" ? topic.minScore : 55);
    setSourceKeywordOnly(Boolean(topic?.sourceKeywordOnly));
    setSetAsDefaultTopic(false);
    setError("");
  }, [mode, topic]);

  useEffect(() => {
    if (!mode) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mode, onClose]);

  if (!mode) return null;

  const draft = (): TopicDef | null => {
    const trimmed = name.trim();
    if (!trimmed) { setError(t("请填写主题名称")); return null; }
    if (trimmed.length > 16) { setError(t("主题名称最多 16 个字")); return null; }
    if (!sourceIds.length && !keywords.length) {
      setError(t("请至少选择一个来源或添加一个关键词"));
      return null;
    }
    setError("");
    return {
      id: topic?.id ?? `topic-${Date.now().toString(36)}`,
      name: trimmed,
      ...(sourceIds.length ? { sourceIds } : {}),
      excludeSourceIds,
      ...(keywords.length ? { keywords } : {}),
      ...(excludeKeywords.length ? { excludeKeywords } : {}),
      kindMode,
      defaultSort,
      minScore,
      sourceKeywordOnly,
      order: topic?.order ?? 0,
    };
  };

  const allTopics = [
    ...serverConfig.items.map((item) => ({ item, local: false })),
    ...localTopics.map((item) => ({ item, local: true })),
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/40 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={mode === "editor" ? t("编辑主题") : t("主题管理")}>
      <div className="flex max-h-[calc(100vh-24px)] w-full max-w-[620px] flex-col rounded-lg border border-ink-200 bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-ink-200 px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-ink-900">{mode === "editor" ? (topic ? t("编辑主题") : t("新建主题")) : t("主题管理")}</h2>
          <button type="button" aria-label={t("关闭")} onClick={onClose} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-500 hover:bg-surface-muted hover:text-ink-900">
            <X size={16} />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {mode === "manage" ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] text-ink-500">{t("全站主题对所有访客生效；个人主题只保存在当前浏览器。")}</p>
                <button type="button" onClick={props.onNew} className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90">
                  <Plus size={13} /> {t("新建主题")}
                </button>
              </div>
              <div className="divide-y divide-ink-200 rounded-md border border-ink-200">
                {allTopics.map(({ item, local }, index) => (
                  <div key={`${local ? "local" : "site"}:${item.id}`} className="flex items-center gap-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-ink-900">{item.name}</span>
                        {local ? <span className="shrink-0 rounded border border-accent/30 px-1.5 py-0.5 text-[10px] text-accent">{t("个人")}</span> : null}
                        {serverConfig.defaultTopicId === item.id && !local ? <span className="shrink-0 rounded bg-canvas-subtle px-1.5 py-0.5 text-[10px] text-ink-500">{t("默认主题")}</span> : null}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-ink-400">
                        {t("来源 {n} · 关键词 {m} · {mode}", { n: item.sourceIds?.length ?? 0, m: item.keywords?.length ?? 0, mode: kindLabel(item.kindMode) })}
                      </p>
                    </div>
                    <button type="button" title={t("上移")} aria-label={t("上移")} disabled={index === 0} onClick={() => props.onMove(item, local, -1)} className="inline-flex h-8 w-8 items-center justify-center rounded text-ink-500 hover:bg-surface-muted disabled:opacity-30"><ArrowUp size={13} /></button>
                    <button type="button" title={t("下移")} aria-label={t("下移")} disabled={index === allTopics.length - 1} onClick={() => props.onMove(item, local, 1)} className="inline-flex h-8 w-8 items-center justify-center rounded text-ink-500 hover:bg-surface-muted disabled:opacity-30"><ArrowDown size={13} /></button>
                    <button type="button" title={t("编辑")} aria-label={t("编辑")} onClick={() => props.onEdit(item, local)} className="inline-flex h-8 w-8 items-center justify-center rounded text-ink-500 hover:bg-surface-muted"><Pencil size={13} /></button>
                    <button type="button" title={t("删除")} aria-label={t("删除")} onClick={() => props.onDelete(item, local)} className="inline-flex h-8 w-8 items-center justify-center rounded text-ink-500 hover:bg-alert-subtle hover:text-alert"><Trash2 size={13} /></button>
                  </div>
                ))}
                {allTopics.length === 0 && <p className="px-3 py-6 text-center text-[12px] text-ink-400">{t("还没有主题，点右上角新建")}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ink-200 bg-surface-muted/60 px-3 py-2.5 text-[12px]">
                <span className="text-ink-600">{t("新访客默认打开")}</span>
                <div className="inline-flex rounded-md border border-ink-200 bg-surface p-0.5">
                  {(["feed", "topics"] as const).map((home) => (
                    <button key={home} type="button" onClick={() => props.onDefaultHome(home)} className={`rounded px-2.5 py-1 ${serverConfig.defaultHome === home ? "bg-accent font-medium text-white" : "text-ink-600"}`}>
                      {home === "feed" ? t("资源流") : t("主题阅读")}
                    </button>
                  ))}
                </div>
              </div>
              <button type="button" onClick={props.onResetFactory} className="inline-flex items-center gap-1 text-[12px] text-ink-500 hover:text-accent">
                <RotateCcw size={12} /> {t("恢复出厂全站主题（不删除浏览器个人主题）")}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <label htmlFor="topic-name" className="mb-1 block text-[12px] font-medium text-ink-700">{t("主题名称")}</label>
                <input
                  id="topic-name"
                  type="text"
                  maxLength={16}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("例如：AI 综合")}
                  className="w-full rounded-md border border-ink-200 bg-surface px-2.5 py-2 text-[13px] text-ink-900 outline-none focus:border-accent"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-ink-700">{t("包含来源")}</label>
                <SourceMultiSelect sources={sources} value={sourceIds} onChange={setSourceIds} />
                <p className="mt-1 text-[11px] text-ink-400">{t("选中来源的全部报道都会进入主题，与下方关键词取并集。")}</p>
              </div>
              <div>
                <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-700">
                  <input type="checkbox" checked={sourceKeywordOnly} onChange={(event) => setSourceKeywordOnly(event.target.checked)} className="accent-accent" />
                  {t("仅在勾选来源内按下方关键词筛选")}
                </label>
                <p className="mt-1 text-[11px] text-ink-400">{t("勾选后：只在上方勾选的来源里挑标题命中关键词的报道，避免综合站的其他新闻混入；不勾则为「来源全收 + 关键词补充」。")}</p>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-ink-700">{t("排除来源（可选）")}</label>
                <SourceMultiSelect sources={sources} value={excludeSourceIds} onChange={setExcludeSourceIds} />
                <p className="mt-1 text-[11px] text-ink-400">{t("选中来源的报道不会进入主题；资讯主题出厂默认排除什么值得买和 TG 中文优惠频道，可自行增删或清空。")}</p>
              </div>

              <KeywordChips
                label={t("关键词（可选，跨源补充匹配标题含这些词的报道）")}
                value={keywords}
                onChange={setKeywords}
                placeholder={t("输入关键词后按回车或逗号")}
              />
              <KeywordChips
                label={t("排除关键词")}
                value={excludeKeywords}
                onChange={setExcludeKeywords}
                placeholder={t("标题或摘要命中即排除")}
              />

              <div>
                <label className="mb-1 block text-[12px] font-medium text-ink-700">{t("是否包含福利/额度")}</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {TOPIC_KIND_MODES.map((modeKey) => (
                    <label key={modeKey} className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-2 text-[12px] ${kindMode === modeKey ? "border-accent bg-accent/5 font-medium text-ink-900" : "border-ink-200 text-ink-600"}`}>
                      <input type="radio" name="topic-kind-mode" checked={kindMode === modeKey} onChange={() => setKindMode(modeKey)} className="accent-accent" />
                      {kindLabel(modeKey)}
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-ink-700">{t("主题默认排序（可选，默认推荐）")}</label>
                <div className="inline-flex rounded-md border border-ink-200 p-0.5">
                  {(["hot", "latest"] as const).map((sortKey) => (
                    <button key={sortKey} type="button" onClick={() => setDefaultSort(sortKey)} className={`rounded px-3 py-1 text-[12px] ${defaultSort === sortKey ? "bg-accent font-medium text-white" : "text-ink-600"}`}>
                      {sortKey === "hot" ? t("推荐") : t("最新")}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-ink-700">{t("最低质量分（过滤低分灌水，0-100，默认 55）")}</label>
                <div className="flex items-center gap-3">
                  <input type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} className="h-9 w-24 rounded-md border border-ink-200 bg-surface px-2.5 text-[13px] text-ink-900" />
                  <input type="range" min={0} max={95} step={5} value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} className="flex-1 accent-accent" />
                </div>
                <p className="mt-1 text-[11px] text-ink-400">{t("分数越高越严格，只保留高分大新闻；想内容更多就调低一些。")}</p>
              </div>

              {!isLocal && (
                <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-700">
                  <input type="checkbox" checked={setAsDefaultTopic} onChange={(event) => setSetAsDefaultTopic(event.target.checked)} className="accent-accent" />
                  {t("设为新访客默认主题（保存为全站主题时生效）")}
                </label>
              )}

              {error && <p role="alert" className="text-[12px] text-alert">{error}</p>}
            </div>
          )}
        </div>

        {mode === "editor" && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-200 px-5 py-3">
            <button type="button" onClick={onClose} className="min-h-[34px] rounded-md border border-ink-200 px-3 text-[12px] text-ink-600 hover:bg-surface-muted">{t("取消")}</button>
            <button type="button" onClick={() => { const value = draft(); if (value) props.onSaveLocal(value); }} className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-ink-200 px-3 text-[12px] font-medium text-ink-800 hover:bg-surface-muted">
              <Save size={13} /> {t("保存到我的浏览器")}
            </button>
            <button type="button" onClick={() => { const value = draft(); if (value) void props.onSaveServer(value, setAsDefaultTopic); }} className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90">
              <Save size={13} /> {t("保存为全站主题")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
