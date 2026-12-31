import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, Flame, Loader2, RefreshCw, Sparkles, TrendingUp, X } from "lucide-react";
import { sourceName } from "../../lib/sourceNames.ts";
import { categoryLabelForPreset, timeAgo } from "../../lib/sources.ts";
import { t } from "../../lib/i18n.ts";
import type { Item } from "../../types.ts";

export interface PulseLink {
  id: number;
  title: string;
  url: string;
  source_id: string;
  publishedAt: string;
}

export interface PulseItem {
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
  reports: PulseLink[];
}

function comparePulseHot(a: PulseItem, b: PulseItem): number {
  return Number(b.sourceCount >= 2) - Number(a.sourceCount >= 2) || b.heat - a.heat;
}

interface PulseResponse {
  topicId: string;
  topicName: string;
  hours: number;
  updatedAt: string;
  totalClusters: number;
  items: PulseItem[];
  timeline?: { label: string; count: number; sources: number }[];
  topWords?: { w: string; n: number }[];
  topSources?: { source_id: string; count: number }[];
}

interface Props {
  topicId: string;
  topicName: string;
  localSpec?: string | null;
  onOpenItem: (item: Item) => void;
}

const HOUR_OPTIONS = [24, 48, 168] as const;
// 靛蓝主色固定用于曲线/热度图表：液态玻璃主题把 --color-accent 设为中性灰白，固定靛蓝在黑白玻璃与浅灰底上都有清晰的色彩表现
const CHART = "#6366f1";
const SURFACE = "var(--color-surface)";
const BORDER = "var(--color-ink-200)";

function pillBg(): string {
  return "color-mix(in srgb, currentColor 13%, transparent)";
}

/** Catmull-Rom 平滑三次贝塞尔路径。 */
function smoothLinePath(pts: readonly (readonly [number, number])[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0]![0]},${pts[0]![1]}`;
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function Sparkline({ values, width = 96, height = 30 }: { values: number[]; width?: number; height?: number }) {
  const id = useId().replace(/:/g, "");
  const nums = values.length >= 2 ? values : [0, ...(values.length ? values : [0])];
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pad = 4;
  const pts = nums.map((v, i) => {
    const x = (i / (nums.length - 1)) * (width - pad * 2) + pad;
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const d = smoothLinePath(pts);
  const area = `${d} L${pts[pts.length - 1]![0].toFixed(1)},${height} L${pts[0]![0].toFixed(1)},${height} Z`;
  const last = pts[pts.length - 1]!;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0 overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={`sg-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={CHART} stopOpacity="0.28" />
          <stop offset="100%" stopColor={CHART} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg-${id})`} />
      <path d={d} fill="none" stroke={CHART} strokeWidth="1.7" strokeLinecap="round" />
      <circle cx={last[0]} cy={last[1]} r="2.3" fill={CHART} />
    </svg>
  );
}

/** 侧栏粘性热度走势曲线（带 hover 竖线与浮动提示，固定靛蓝）。 */
function PulseTimelineChart({ points }: { points: { label: string; count: number; sources: number }[] }) {
  const gid = useId().replace(/:/g, "");
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return null;

  const smoothVals = points.map((p, i) => {
    const a = points[Math.max(0, i - 1)]!.count;
    const b = p.count;
    const c = points[Math.min(points.length - 1, i + 1)]!.count;
    return (a + b * 2 + c) / 4;
  });

  const W = 360;
  const H = 96;
  const pad = 6;
  const max = Math.max(1, ...smoothVals);
  const pts = smoothVals.map((v, i) => {
    const x = (i / Math.max(1, points.length - 1)) * (W - pad * 2) + pad;
    const y = H - pad - (v / max) * (H - pad * 2);
    return [x, y] as const;
  });
  const d = smoothLinePath(pts);
  const area = `${d} L${pts[pts.length - 1]![0].toFixed(1)},${H} L${pts[0]![0].toFixed(1)},${H} Z`;
  const peak = points.reduce((a, b) => (b.count > a.count ? b : a), points[0]!);

  const tailN = Math.max(2, Math.floor(points.length / 4));
  const recentAvg = points.slice(-tailN).reduce((s, p) => s + p.count, 0) / tailN;
  const prevAvg = points.slice(-tailN * 2, -tailN).reduce((s, p) => s + p.count, 0) / Math.max(1, points.slice(-tailN * 2, -tailN).length);
  const trendText = recentAvg > prevAvg * 1.2 ? t("讨论升温中") : recentAvg < prevAvg * 0.8 ? t("热度回落") : t("讨论平稳");
  const trendUp = recentAvg > prevAvg * 1.2;

  const tickIdxs = [0, 6, 12, 18, points.length - 1].filter((i, idx, arr) => i < points.length && arr.indexOf(i) === idx);

  return (
    <section className="panel rounded-xl p-4">
      <div className="mb-2 flex items-center justify-between gap-2 text-[12px]">
        <span className="flex items-center gap-1.5 font-semibold text-ink-800">
          <TrendingUp size={13} style={{ color: CHART }} />
          {t("讨论热度走势")}
        </span>
        <span style={{ backgroundColor: pillBg() }} className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${trendUp ? "text-orange-500" : "text-ink-500"}`}>{trendText}</span>
      </div>

      <div
        className="relative cursor-crosshair select-none"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          setHover(Math.min(points.length - 1, Math.round(ratio * (points.length - 1))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="h-[84px] w-full overflow-visible" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={`tg-${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART} stopOpacity="0.34" />
              <stop offset="100%" stopColor={CHART} stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <path d={area} fill={`url(#tg-${gid})`} />
          <path d={d} fill="none" stroke={CHART} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {hover !== null && (
            <circle cx={pts[hover]![0]} cy={pts[hover]![1]} r="3.5" fill={SURFACE} stroke={CHART} strokeWidth="2" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {hover !== null && (
          <div
            className="pointer-events-none absolute -top-1 z-10 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-1 text-[10px] font-medium text-ink-900 shadow-md"
            style={{ left: `${Math.min(82, Math.max(18, ((hover + 0.5) / points.length) * 100))}%`, backgroundColor: SURFACE, border: `1px solid ${BORDER}` }}
          >
            {points[hover]!.label} · {points[hover]!.count} {t("篇")}
          </div>
        )}
        <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-400">
          {tickIdxs.map((i) => <span key={i}>{points[i]!.label}</span>)}
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between text-[11px] text-ink-400">
        <span>{t("峰值")} {peak.label}</span>
        <span className="font-medium text-ink-600">{peak.count} {t("篇")}</span>
      </div>
    </section>
  );
}

const DOT_PALETTE = [
  "bg-indigo-500", "bg-emerald-600", "bg-sky-600", "bg-rose-500",
  "bg-amber-600", "bg-violet-600", "bg-teal-600", "bg-blue-600",
];
const BAR_HEX = ["#6366f1", "#10b981", "#0ea5e9", "#f43f5e", "#f59e0b", "#8b5cf6"];

function dotColor(srcId: string): string {
  let h = 0;
  for (let i = 0; i < srcId.length; i++) h = (h * 31 + srcId.charCodeAt(i)) >>> 0;
  return DOT_PALETTE[h % DOT_PALETTE.length]!;
}

function dotLabel(srcId: string): string {
  const name = sourceName(srcId) || srcId;
  const clean = name.replace(/^(TG|RSS)\s*[·\-]\s*/i, "").trim();
  const ascii = clean.match(/[A-Za-z0-9]+/g);
  if (ascii && ascii[0] && clean.length > 0 && /^[A-Za-z]/.test(clean)) return ascii[0]!.slice(0, 2).toUpperCase();
  return clean.slice(0, 1) || "源";
}

function SourceDots({ sourceIds, compact = false }: { sourceIds: string[]; compact?: boolean }) {
  const shown = sourceIds.slice(0, compact ? 3 : 4);
  const ringStyle = { ["--tw-ring-color" as string]: SURFACE };
  return (
    <span className="inline-flex items-center" aria-hidden="true">
      {shown.map((sid, i) => (
        <span
          key={`${sid}-${i}`}
          title={sourceName(sid)}
          style={ringStyle}
          className={`${compact ? "h-5 w-5 text-[10px]" : "h-6 w-6 text-[11px]"} inline-flex items-center justify-center rounded-full font-semibold text-white ring-2 ${i > 0 ? "-ml-1.5" : ""} ${dotColor(sid)}`}
        >
          {dotLabel(sid)}
        </span>
      ))}
      {sourceIds.length > shown.length && (
        <span className={`${compact ? "ml-1 text-[11px]" : "ml-1.5 text-[12px]"} font-medium text-ink-400`}>+{sourceIds.length - shown.length}</span>
      )}
    </span>
  );
}

function DeltaBadge({ pct }: { pct: number | null }) {
  if (pct === null) return null;
  if (Math.abs(pct) < 3) return <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] text-ink-400">—</span>;
  const up = pct > 0;
  return (
    <span style={{ backgroundColor: pillBg() }} className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${up ? "text-orange-500" : "text-emerald-500"}`}>
      {up ? "↑" : "↓"} {Math.abs(pct)}%
    </span>
  );
}

function TrendTagBadge({ tag }: { tag: PulseItem["trendTag"] }) {
  if (!tag) return null;
  if (tag === "爆") return <span style={{ backgroundColor: pillBg() }} className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold text-rose-500">{t("爆")}</span>;
  if (tag === "热") return <span style={{ backgroundColor: pillBg() }} className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold text-orange-500">{t("热议")}</span>;
  return <span style={{ backgroundColor: pillBg() }} className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold text-sky-500">{t("新")}</span>;
}

export function TopicPulseBoard({ topicId, topicName, localSpec, onOpenItem }: Props) {
  const [hours, setHours] = useState<number>(24);
  const [sort, setSort] = useState<"hot" | "latest">("hot");
  const [wordFilter, setWordFilter] = useState<string | null>(null);
  const manualHoursRef = useRef(false);
  const [autoRelaxed, setAutoRelaxed] = useState<boolean>(false);
  const [data, setData] = useState<PulseResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [openingId, setOpeningId] = useState<number | null>(null);

  useEffect(() => {
    manualHoursRef.current = false;
    setAutoRelaxed(false);
    setHours(24);
  }, [topicId, localSpec]);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setError(null);
    setWordFilter(null);
    const params = new URLSearchParams({ topicId, hours: String(hours) });
    if (localSpec) params.set("spec", localSpec);
    fetch(`/api/topics/pulse?${params.toString()}`, { signal: ac.signal })
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || t("热点数据加载失败"));
        return j as PulseResponse;
      })
      .then((d) => {
        if (ac.signal.aborted) return;
        if (!manualHoursRef.current && hours === 24 && d.items.length < 6) {
          setAutoRelaxed(true);
          setHours(48);
          return;
        }
        if (!manualHoursRef.current && hours === 48 && d.items.length < 4) {
          setAutoRelaxed(true);
          setHours(168);
          return;
        }
        setData(d);
        setLoading(false);
      })
      .catch((e) => {
        if (ac.signal.aborted) return;
        setError(String(e?.message || e));
        setLoading(false);
      });
    return () => ac.abort();
  }, [topicId, hours, localSpec, reloadTick]);

  const sortedItems = useMemo(() => {
    let list = [...(data?.items ?? [])];
    if (wordFilter) {
      const needle = wordFilter.toLowerCase();
      list = list.filter((it) => it.title.toLowerCase().includes(needle) || it.summary.toLowerCase().includes(needle));
    }
    if (sort === "latest") list.sort((a, b) => Date.parse(b.latestAt) - Date.parse(a.latestAt));
    else list.sort(comparePulseHot);
    return list;
  }, [data, sort, wordFilter]);

  const globalMaxHeat = Math.max(1, ...(data?.items ?? []).map((i) => i.heat));
  const top3 = sortedItems.slice(0, 3);
  const rest = sortedItems.slice(3);
  const hoursLabel = hours === 168 ? t("近 7 天") : t("近 {h} 小时", { h: hours });
  const timeline = data?.timeline ?? [];
  const topWords = data?.topWords ?? [];
  const topSources = data?.topSources ?? [];
  const totalSrcCount = Math.max(1, topSources.reduce((s, x) => s + x.count, 0));

  const openDetail = async (leadId: number) => {
    if (openingId === leadId) return;
    setOpeningId(leadId);
    try {
      const res = await fetch(`/api/items/${leadId}`);
      if (res.ok) onOpenItem((await res.json()) as Item);
    } catch {
      /* ignore */
    } finally {
      setOpeningId(null);
    }
  };

  const toggleExpand = (key: string) => setExpandedKeys((m) => ({ ...m, [key]: !m[key] }));
  const sourceIdsOf = (it: PulseItem) => [...new Set(it.reports.map((r) => r.source_id))];

  const renderReportsList = (it: PulseItem, limit?: number) => {
    const rows = typeof limit === "number" ? it.reports.slice(0, limit) : it.reports;
    return (
      <ul className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
        {rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 text-[12px]">
            <a href={r.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-ink-700 hover:text-accent hover:underline" title={r.title}>
              <span className="mr-1.5 text-ink-400">{sourceName(r.source_id)}</span>
              {r.title}
            </a>
          </li>
        ))}
      </ul>
    );
  };

  const renderReportsPanel = (it: PulseItem) => (
    <div className="mt-3 rounded-lg p-3" style={{ backgroundColor: "var(--color-surface-muted)" }} onClick={(e) => e.stopPropagation()}>
      <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-ink-500">
        <span>{t("各方报道")}（{it.reports.length}）</span>
        <button type="button" onClick={() => void openDetail(it.leadId)} className="text-accent hover:underline">
          {openingId === it.leadId ? t("载入中…") : t("查看聚合详情")} →
        </button>
      </div>
      {renderReportsList(it)}
    </div>
  );

  const renderHeroCard = (it: PulseItem, index: number) => {
    const isLead = index === 0;
    const expanded = Boolean(expandedKeys[it.key]);
    return (
      <article
        key={it.key}
        className={`panel flex flex-col justify-between transition-transform hover:-translate-y-0.5 ${isLead ? "p-5 sm:p-6" : "p-5"}`}
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className={`font-mono text-[11px] font-bold tracking-widest ${isLead ? "text-accent" : "text-ink-400"}`}>NO.{String(index + 1).padStart(2, "0")}</span>
            <div className="flex items-center gap-1.5">
              <TrendTagBadge tag={it.trendTag} />
              <DeltaBadge pct={it.deltaPct} />
            </div>
          </div>

          <div className={`mt-2.5 ${isLead && it.imageUrl ? "flex flex-col gap-5 sm:flex-row sm:items-center" : ""}`}>
            <div className="min-w-0 flex-1">
              <h3
                onClick={() => void openDetail(it.leadId)}
                className={`cursor-pointer font-bold tracking-tight text-ink-950 hover:text-accent ${isLead ? "text-[21px] leading-snug sm:text-[23px]" : "text-[15px] leading-snug line-clamp-2"}`}
              >
                {it.title}
              </h3>
              {it.summary && (
                <p className={`mt-2 leading-relaxed text-ink-600 ${isLead ? "text-[13px] line-clamp-2" : "text-[12px] line-clamp-2"}`}>{it.summary}</p>
              )}
            </div>
            {isLead && it.imageUrl && (
              <img
                src={it.imageUrl}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                className="hidden h-36 w-56 shrink-0 rounded-lg bg-surface-muted object-cover sm:block"
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
              />
            )}
          </div>

          {isLead && it.reports[0] && (
            <div className="mt-3 flex items-center gap-2 text-[12px]">
              <span className="shrink-0 font-semibold text-accent">{t("最新进展")}</span>
              <span className="truncate text-ink-700" title={it.reports[0].title}>{it.reports[0].title}</span>
            </div>
          )}
        </div>

        <div className="mt-4 border-t border-ink-100 pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <SourceDots sourceIds={sourceIdsOf(it)} compact={!isLead} />
                {isLead && <span className="truncate text-[11px] text-ink-500">{sourceName(it.reports[0]?.source_id ?? "")} {t("等")}</span>}
              </div>
              <div className="mt-1 text-[11px] text-ink-500">
                <strong className="font-semibold text-ink-700">{it.sourceCount}</strong> {t("个独立来源")} · {it.itemCount} {t("篇报道")}
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <Sparkline values={it.spark} width={isLead ? 110 : 76} height={isLead ? 34 : 26} />
              <div className="text-right">
                <div className={`font-extrabold leading-none tabular-nums text-ink-950 ${isLead ? "text-[32px]" : "text-[24px]"}`}>{it.heat}</div>
                <div className="mt-0.5 text-[10px] text-ink-400">{t("热度指数")}</div>
              </div>
            </div>
          </div>

          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-surface-muted">
            <div className="h-full rounded-full transition-all" style={{ width: `${Math.max(5, Math.round((it.heat / globalMaxHeat) * 100))}%`, backgroundColor: CHART, opacity: 0.8 }} />
          </div>

          <div className="mt-2.5 flex items-center justify-between text-[11px]">
            <button type="button" onClick={() => toggleExpand(it.key)} className="inline-flex items-center gap-1 text-ink-500 hover:text-accent">
              <ChevronDown size={12} className={`transition-transform ${expanded ? "rotate-180" : ""}`} />
              {expanded ? t("收起报道") : t("查看报道明细")}
            </button>
            <a href={it.reports[0]?.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 text-ink-500 hover:text-accent">
              {t("阅读原文")} <ArrowUpRight size={12} />
            </a>
          </div>
          {expanded && renderReportsPanel(it)}
        </div>
      </article>
    );
  };

  const renderLatestView = () => {
    const hotTop5 = [...(data?.items ?? [])].sort(comparePulseHot).slice(0, 5);
    const groups = new Map<string, PulseItem[]>();
    for (const it of sortedItems) {
      const d = new Date(it.latestAt);
      const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      const g = groups.get(key);
      if (g) g.push(it);
      else groups.set(key, [it]);
    }
    const weekdays = [t("星期日"), t("星期一"), t("星期二"), t("星期三"), t("星期四"), t("星期五"), t("星期六")];

    return (
      <div className="space-y-5">
        {hotTop5.length > 0 && !wordFilter && (
          <section className="panel p-4 sm:p-5">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-ink-900">
                <Flame size={14} style={{ color: CHART }} /> {t("当前热点")}
              </div>
              <button type="button" onClick={() => setSort("hot")} className="text-[12px] font-medium text-accent hover:underline">{t("完整热度榜")} →</button>
            </div>
            <ol className="divide-y divide-ink-100">
              {hotTop5.map((it, i) => (
                <li key={it.key} className="flex items-center justify-between gap-3 py-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-4 font-mono text-[13px] font-bold text-ink-400">{i + 1}</span>
                    <button type="button" onClick={() => toggleExpand(it.key)} className="truncate text-left text-[13px] font-semibold text-ink-900 hover:text-accent">{it.title}</button>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-[12px] text-ink-500">
                    <span className="font-semibold text-ink-800">{it.heat}</span> {t("热度")}
                  </div>
                </li>
              ))}
            </ol>
            {hotTop5.filter((it) => expandedKeys[it.key]).map((it) => <div key={`ex-${it.key}`} className="mt-2">{renderReportsPanel(it)}</div>)}
          </section>
        )}

        {[...groups.entries()].map(([key, list]) => {
          const d = new Date(list[0]!.latestAt);
          return (
            <section key={key}>
              <div className="mb-2 flex items-baseline gap-2.5 px-1">
                <h3 className="text-[17px] font-bold tracking-tight text-ink-950">{d.getMonth() + 1}{t("月")}{d.getDate()}{t("日")}</h3>
                <span className="text-[12px] text-ink-400">{weekdays[d.getDay()]} · {list.length} {t("件")}</span>
              </div>
              <div className="space-y-2.5">
                {list.map((it) => (
                  <article key={it.key} className="panel p-4 transition-colors hover:border-ink-300">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-ink-500">
                      <span>{sourceName(it.reports[0]?.source_id ?? "")}{it.category ? ` · ${t(categoryLabelForPreset(it.category, "info"))}` : ""}</span>
                      <span className="text-ink-400">{timeAgo(it.latestAt)}</span>
                    </div>
                    <h4 onClick={() => void openDetail(it.leadId)} className="mt-1.5 cursor-pointer text-[15px] font-bold leading-snug text-ink-950 hover:text-accent">{it.title}</h4>
                    {it.summary && <p className="mt-1.5 text-[12px] leading-relaxed text-ink-600 line-clamp-2">{it.summary}</p>}
                    <div className="mt-2.5 flex items-center justify-between text-[11px]">
                      <button type="button" onClick={() => toggleExpand(it.key)} className="text-ink-500 hover:text-accent">
                        {it.sourceCount} {t("个独立来源")} · {t("展开")}
                      </button>
                      <a href={it.reports[0]?.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">{t("阅读原文")} <ArrowUpRight size={11} /></a>
                    </div>
                    {expandedKeys[it.key] && renderReportsPanel(it)}
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    );
  };

  return (
    <div className="mx-auto w-full max-w-[1060px] px-3.5 pb-12 pt-4 sm:px-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: CHART }} aria-hidden="true" />
            {t("实时热度")}
          </div>
          <h1 className="mt-1 text-[23px] font-extrabold tracking-tight text-ink-950">{topicName} · {t("热点榜")}</h1>
          <p className="mt-0.5 text-[12px] text-ink-500">
            {hoursLabel} · {t("讨论最多的")} {data?.totalClusters ?? sortedItems.length} {t("件事")}
            {autoRelaxed && <span className="ml-2 text-ink-400">（{t("原窗口讨论较少，已自动放宽时间范围")}）</span>}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg bg-surface-muted p-0.5">
            {HOUR_OPTIONS.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => { manualHoursRef.current = true; setAutoRelaxed(false); setHours(h); }}
                aria-pressed={hours === h}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${hours === h ? "bg-brand-subtle text-accent" : "text-ink-500 hover:text-ink-900"}`}
              >
                {h === 168 ? t("近 7 天") : t("近 {h} 小时", { h })}
              </button>
            ))}
          </div>
          <div className="inline-flex items-center rounded-lg bg-surface-muted p-0.5">
            <button
              type="button"
              onClick={() => setSort("hot")}
              className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${sort === "hot" ? "bg-brand-subtle text-accent" : "text-ink-500 hover:text-ink-900"}`}
            >
              {t("热点热度")}
            </button>
            <button
              type="button"
              onClick={() => setSort("latest")}
              className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${sort === "latest" ? "bg-brand-subtle text-accent" : "text-ink-500 hover:text-ink-900"}`}
            >
              {t("最新发布")}
            </button>
          </div>
          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-ink-200 bg-surface text-ink-500 hover:text-accent"
            title={t("刷新数据")}
            aria-label={t("刷新热点榜")}
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </header>

      {error && (
        <div role="alert" className="panel mb-4 flex items-center justify-between px-4 py-3 text-[13px] text-rose-500">
          <span>{error}</span>
          <button type="button" onClick={() => setReloadTick((n) => n + 1)} className="font-medium underline">{t("重试")}</button>
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="panel h-64 animate-pulse rounded-xl lg:col-span-2 lg:row-span-2" />
            <div className="panel h-28 animate-pulse rounded-xl" />
            <div className="panel h-28 animate-pulse rounded-xl" />
          </div>
          <div className="flex items-center justify-center gap-2 py-3 text-[12px] text-ink-400"><Loader2 size={14} className="animate-spin" /> {t("正在计算话题热度…")}</div>
        </div>
      ) : !data || (data.items.length === 0 && !wordFilter) ? (
        <div className="panel rounded-xl border-dashed px-6 py-14 text-center">
          <Sparkles size={22} className="mx-auto mb-2 text-ink-300" />
          <p className="text-[14px] font-medium text-ink-700">{t("这个时间窗口里暂时没有足够热度的讨论")}</p>
          <p className="mt-1 text-[12px] text-ink-400">{t("试试切换到 48 小时或 7 天，或在主题设置里放宽关键词")}</p>
        </div>
      ) : (
        <div className={loading ? "opacity-75 transition-opacity" : "transition-opacity"}>
          {/* 第一屏黄金位置直接给 Bento Top 3 头条 */}
          {sort === "latest" ? (
            renderLatestView()
          ) : sortedItems.length === 0 ? (
            <div className="panel rounded-xl border-dashed px-6 py-12 text-center text-[13px] text-ink-500">{t("没有命中该焦点词的条目")}</div>
          ) : (
            <>
              {top3.length > 0 && (
                <div className="space-y-4">
                  {top3[0] && renderHeroCard(top3[0], 0)}
                  {top3.length > 1 && (
                    <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2">
                      {top3.slice(1).map((it, i) => renderHeroCard(it, i + 1))}
                    </div>
                  )}
                </div>
              )}

              {/* 下方左：继续看榜单（8列）；右：粘性可视化小卡组（4列） */}
              <div className="mt-6 grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
                <section className="lg:col-span-8">
                  <div className="mb-2.5 flex items-center justify-between px-0.5 text-[12px]">
                    <h2 className="font-semibold text-ink-800">
                      {t("继续看")} <span className="ml-1 font-mono text-ink-900">{sortedItems.length > 3 ? "No.04" : "No.01"}–{String(sortedItems.length).padStart(2, "0")}</span>
                    </h2>
                    <span className="hidden text-[11px] text-ink-400 sm:inline">{t("走势 · 热度指数")}</span>
                  </div>
                  {rest.length === 0 ? (
                    <div className="panel rounded-xl px-4 py-8 text-center text-[12px] text-ink-400">{t("当前焦点下已展示全部话题")}</div>
                  ) : (
                    <div className="panel divide-y divide-ink-100 overflow-hidden">
                      {rest.map((it, idx) => {
                        const expanded = Boolean(expandedKeys[it.key]);
                        return (
                          <div key={it.key} className="px-4 py-3 transition-colors hover:bg-surface-muted/30">
                            <div className="flex items-center gap-3">
                              <span className="w-6 shrink-0 font-mono text-[12px] font-bold text-ink-400">{String(top3.length + idx + 1).padStart(2, "0")}</span>
                              <div className="min-w-0 flex-1 cursor-pointer" onClick={() => toggleExpand(it.key)}>
                                <div className="flex items-center gap-1.5">
                                  {it.trendTag && <TrendTagBadge tag={it.trendTag} />}
                                  <h3 className="truncate text-[13px] font-semibold text-ink-950 hover:text-accent">{it.title}</h3>
                                </div>
                                {it.summary && <p className="mt-0.5 truncate text-[11px] text-ink-500">{it.summary}</p>}
                              </div>
                              <div className="hidden shrink-0 sm:block">
                                <Sparkline values={it.spark} width={66} height={22} />
                              </div>
                              <div className="w-12 shrink-0 text-right">
                                <div className="text-[17px] font-extrabold leading-tight tabular-nums text-ink-950">{it.heat}</div>
                                <div className={`text-[10px] font-medium tabular-nums ${it.deltaPct === null ? "text-sky-500" : it.deltaPct > 0 ? "text-orange-500" : it.deltaPct < 0 ? "text-emerald-500" : "text-ink-400"}`}>
                                  {it.deltaPct === null ? t("新") : it.deltaPct > 0 ? `↑${it.deltaPct}%` : it.deltaPct < 0 ? `↓${Math.abs(it.deltaPct)}%` : "—"}
                                </div>
                              </div>
                              <button type="button" onClick={() => toggleExpand(it.key)} aria-label={t("展开报道")} className="shrink-0 rounded p-0.5 text-ink-400 hover:text-accent">
                                <ChevronDown size={14} className={`transition-transform ${expanded ? "rotate-180" : ""}`} />
                              </button>
                            </div>
                            {expanded && renderReportsPanel(it)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* 右侧粘性可视化栏 */}
                <aside className="space-y-4 lg:sticky lg:top-4 lg:col-span-4">
                  {timeline.length > 0 && <PulseTimelineChart points={timeline} />}

                  {topWords.length > 0 && (
                    <section className="panel rounded-xl p-4">
                      <div className="mb-2.5 flex items-center justify-between text-[12px]">
                        <span className="font-semibold text-ink-800">{t("热议焦点 · 点击聚焦")}</span>
                        {wordFilter && (
                          <button type="button" onClick={() => setWordFilter(null)} className="inline-flex items-center gap-1 text-accent hover:underline">{t("清除")} <X size={11} /></button>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {topWords.map((item) => {
                          const active = wordFilter === item.w;
                          return (
                            <button
                              key={item.w}
                              type="button"
                              onClick={() => setWordFilter(active ? null : item.w)}
                              className={`rounded-full px-2.5 py-1 text-[12px] transition-all ${active ? "bg-[var(--color-accent)] font-semibold text-white" : "bg-surface-muted text-ink-700 hover:text-accent"}`}
                            >
                              {item.w}
                              <span className={`ml-1 text-[10px] ${active ? "text-white/80" : "text-ink-400"}`}>{item.n}</span>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {topSources.length > 0 && (
                    <section className="panel rounded-xl p-4">
                      <div className="mb-2 flex items-center justify-between text-[12px] font-semibold text-ink-800">
                        <span>{t("主要讨论来源")}</span>
                      </div>
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                        {topSources.map((s, i) => (
                          <div key={s.source_id} style={{ width: `${(s.count / totalSrcCount) * 100}%`, backgroundColor: BAR_HEX[i % BAR_HEX.length] }} />
                        ))}
                      </div>
                      <ul className="mt-2.5 space-y-1.5">
                        {topSources.slice(0, 5).map((s, i) => (
                          <li key={s.source_id} className="flex items-center gap-2 text-[11px]">
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: BAR_HEX[i % BAR_HEX.length] }} />
                            <span className="min-w-0 flex-1 truncate text-ink-600">{sourceName(s.source_id)}</span>
                            <span className="font-mono text-ink-500">{s.count}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </aside>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
