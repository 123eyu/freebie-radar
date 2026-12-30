import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { t } from "../../lib/i18n.ts";
import { filterSources } from "../../lib/topics.ts";

export { filterSources };

export interface SourceOption {
  id: string;
  name: string;
}

interface Props {
  sources: SourceOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  placeholder?: string;
}

/** 中文源名多选：已选 chips + 带搜索的勾选下拉；ChannelsPanel 与主题编辑器共用。 */
export function SourceMultiSelect({ sources, value, onChange, placeholder }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const nameById = useMemo(() => new Map(sources.map((s) => [s.id, s.name])), [sources]);
  const filtered = useMemo(() => filterSources(sources, query), [sources, query]);
  const selected = new Set(value);

  const toggle = (id: string) => {
    onChange(selected.has(id) ? value.filter((item) => item !== id) : [...value, id]);
  };

  return (
    <div ref={rootRef} className="relative">
      <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-ink-200 bg-surface px-2 py-1.5">
        {value.map((id) => {
          const name = nameById.get(id) ?? id;
          return (
            <span key={id} className="inline-flex max-w-full items-center gap-1 rounded bg-canvas-subtle px-2 py-0.5 text-[12px] text-ink-800">
              <span className="truncate">{name}</span>
              <button
                type="button"
                className="inline-flex h-4 w-4 items-center justify-center rounded text-ink-400 hover:text-ink-900"
                aria-label={t("移除 {name}", { name })}
                onClick={() => toggle(id)}
              >
                <X size={11} />
              </button>
            </span>
          );
        })}
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="inline-flex min-h-[28px] items-center gap-1 rounded border border-dashed border-ink-300 px-2 text-[12px] text-ink-600 transition-colors hover:border-accent hover:text-accent"
        >
          <Plus size={12} aria-hidden="true" />
          <span>{placeholder ?? t("+ 勾选源")}</span>
        </button>
      </div>

      {open && (
        <div className="mt-1 rounded-md border border-ink-200 bg-surface">
          <div className="flex items-center gap-2 border-b border-ink-200 px-2.5 py-2">
            <Search size={13} className="shrink-0 text-ink-400" aria-hidden="true" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索中文源名或源 ID")}
              aria-label={t("搜索中文源名或源 ID")}
              className="w-full bg-transparent text-[12px] text-ink-900 outline-none placeholder:text-ink-400"
            />
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-3 text-center text-[12px] text-ink-400">{t("没有匹配的源")}</p>
            ) : (
              filtered.map((source) => {
                const checked = selected.has(source.id);
                return (
                  <label
                    key={source.id}
                    className="flex min-h-[36px] cursor-pointer items-center gap-2 px-3 text-[12px] text-ink-800 hover:bg-surface-muted"
                  >
                    <input type="checkbox" checked={checked} onChange={() => toggle(source.id)} className="accent-accent" />
                    <span className="min-w-0 flex-1 truncate font-medium">{source.name}</span>
                    <span className="shrink-0 font-mono text-[10px] text-ink-400">{source.id}</span>
                    {checked && <Check size={12} className="shrink-0 text-accent" aria-hidden="true" />}
                  </label>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-between border-t border-ink-200 px-3 py-2 text-[11px] text-ink-500">
            <span>{t("已选 {n} 个", { n: value.length })}</span>
            <button
              type="button"
              disabled={value.length === 0}
              className="font-medium text-ink-600 hover:text-accent disabled:opacity-40"
              onClick={() => onChange([])}
            >
              {t("清空")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
