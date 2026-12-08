import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { t } from "../lib/i18n.ts";
import { planTour, type TourStep } from "../lib/tour.ts";

/**
 * 聚光灯导览的绘制层。
 *
 * 定位靠 `data-tour="..."` 属性而不是给每个组件传 ref：目标组件（频道条、筛选条、
 * 搜索框……）分布在不同文件里，加一个属性比把 ref 一层层传下来便宜得多，
 * 也不会把「导览」这个概念渗进业务组件。
 *
 * 遮罩用 4 块面板围出一个洞（不是 box-shadow 假洞）：box-shadow 的暗区不接收指针事件，
 * 点一下就会漏到页面上；4 块面板既给出真实的洞，又能挡住洞外的误触。
 */

type Rect = { top: number; left: number; width: number; height: number };

const HOLE_PADDING = 8;
const CARD_WIDTH = 320;
const GAP = 12;

/**
 * 同一个 data-tour 可能出现多个（桌面/移动两套壳）：取第一个**可见**的。
 * 元素存在但被 display:none 或尺寸为 0 也算「不在场」，该步跳过而不是画个空洞。
 */
function findTarget(target: string | null): HTMLElement | null {
  if (!target) return null;
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`)) {
    const box = el.getBoundingClientRect();
    if (box.width >= 4 && box.height >= 4) return el;
  }
  return null;
}

function measure(target: string | null): Rect | null {
  const el = findTarget(target);
  if (!el) return null;
  const box = el.getBoundingClientRect();
  return { top: box.top, left: box.left, width: box.width, height: box.height };
}

export function TourOverlay({ open, steps, onClose }: { open: boolean; steps: TourStep[]; onClose: () => void }) {
  const [index, setIndex] = useState(0);

  const [rect, setRect] = useState<Rect | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const finish = useCallback(() => {
    setIndex(0);
    onClose();
  }, [onClose]);

  // 打开时同步解析步骤：元素是否存在取决于当前布局与频道状态。
  // 用 useMemo 而不是 effect，避免「先渲染空计划再补」导致的闪烁与空态误判。
  const plan = useMemo(
    () => (open ? planTour(steps, (target) => measure(target) !== null) : []),
    [open, steps],
  );
  // 每次重新打开都回到第一页
  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  const step = plan[index] ?? null;

  useEffect(() => {
    if (!open) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => setNarrow(window.innerWidth < 640);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  // 目标不在视口里先滚进来，再量位置；滚动/缩放后重新量（元素可能跟着动）
  useEffect(() => {
    if (!open || !step) return;
    const el = findTarget(step.target);
    if (el) el.scrollIntoView({ block: "center", inline: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
    const sync = () => setRect(measure(step.target));
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    const timer = window.setTimeout(sync, reducedMotion ? 0 : 320);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      window.clearTimeout(timer);
    };
  }, [open, step, reducedMotion]);

  // 焦点进气泡：否则 Tab 会跑到背后的工作台上
  useEffect(() => {
    if (!open) return;
    cardRef.current?.focus();
  }, [open, index]);

  const move = useCallback(
    (delta: number) => {
      setIndex((current) => {
        const next = current + delta;
        if (next < 0) return 0;
        if (next >= plan.length) {
          finish();
          return current;
        }
        return next;
      });
    },
    [finish, plan.length],
  );

  // Esc 跳过；Tab 锁在气泡内的可聚焦元素之间
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = cardRef.current?.querySelectorAll<HTMLElement>("button, [href], input, [tabindex]:not([tabindex='-1'])");
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [finish, open]);

  const cardStyle = useMemo<React.CSSProperties>(() => {
    if (!rect || narrow) return {};
    const spaceBelow = window.innerHeight - (rect.top + rect.height) - GAP;
    const below = spaceBelow >= 190 || rect.top < 200;
    const top = below ? rect.top + rect.height + GAP : rect.top - GAP - 190;
    const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - CARD_WIDTH - 12));
    return { position: "fixed", top: Math.round(Math.max(12, top)), left: Math.round(left), width: CARD_WIDTH };
  }, [narrow, rect]);

  if (!open) return null;
  if (plan.length === 0) return null;

  const hole = rect && !narrow
    ? {
        top: Math.max(0, rect.top - HOLE_PADDING),
        left: Math.max(0, rect.left - HOLE_PADDING),
        width: rect.width + HOLE_PADDING * 2,
        height: rect.height + HOLE_PADDING * 2,
      }
    : null;

  return (
    <div className={`fixed inset-0 z-[70] ${reducedMotion ? "" : "tour-fade"}`} role="presentation">
      {/* 遮罩：有洞时用 4 块面板围出来，洞里的页面保持可见（也允许用户点） */}
      {hole ? (
        <>
          <div className="fixed inset-x-0 top-0 bg-ink-950/45" style={{ height: hole.top }} aria-hidden="true" />
          <div className="fixed inset-x-0 bottom-0 bg-ink-950/45" style={{ top: hole.top + hole.height }} aria-hidden="true" />
          <div className="fixed left-0 bg-ink-950/45" style={{ top: hole.top, height: hole.height, width: hole.left }} aria-hidden="true" />
          <div className="fixed right-0 bg-ink-950/45" style={{ top: hole.top, height: hole.height, left: hole.left + hole.width }} aria-hidden="true" />
          <div
            className={`pointer-events-none fixed rounded-lg ring-2 ring-accent ${reducedMotion ? "" : "tour-ring"}`}
            style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}
            aria-hidden="true"
          />
        </>
      ) : (
        <div className="fixed inset-0 bg-ink-950/45" aria-hidden="true" />
      )}

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-step-title"
        tabIndex={-1}
        className="panel fixed z-[71] space-y-2.5 p-4 shadow-xl outline-none"
        style={narrow ? { position: "fixed", left: 16, right: 16, bottom: 16 } : cardStyle}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="font-mono text-[11px] text-ink-400">
              {index + 1}/{plan.length}
            </div>
            <h2 id="tour-step-title" className="text-[14px] font-semibold text-ink-950">
              {step?.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={finish}
            className="rounded p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-900"
            title={t("跳过导览")}
            aria-label={t("跳过导览")}
          >
            <X size={13} />
          </button>
        </div>

        <p className="text-[12px] leading-relaxed text-ink-600">{step?.body}</p>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button type="button" onClick={finish} className="text-[12px] text-ink-500 hover:text-ink-900">
            {t("跳过")}
          </button>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => move(-1)}
              disabled={index === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-ink-200 bg-surface px-2.5 py-1 text-[12px] font-medium text-ink-700 hover:bg-ink-100 disabled:opacity-40"
            >
              <ChevronLeft size={12} /> {t("上一步")}
            </button>
            <button
              type="button"
              onClick={() => move(1)}
              className="inline-flex items-center gap-1 rounded-lg bg-solid px-2.5 py-1 text-[12px] font-medium text-on-solid hover:bg-solid-hover"
            >
              {index + 1 === plan.length ? t("完成") : t("下一步")} <ChevronRight size={12} />
            </button>
          </div>
        </div>

        {/* 屏幕阅读器播报：视觉上隐藏，但每步变化都会念出来 */}
        <p aria-live="polite" className="sr-only">
          {t("第 {n} 步，共 {total} 步：{title}", { n: index + 1, total: plan.length, title: step?.title ?? "" })}
        </p>
      </div>
    </div>
  );
}
