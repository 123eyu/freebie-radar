import { useEffect, useState } from "react";
import { sourceName } from "../../lib/sourceNames.ts";

const FALLBACK_TONES = [
  { bg: "rgba(234, 88, 12, 0.14)", fg: "#c2410c" },
  { bg: "rgba(2, 132, 199, 0.14)", fg: "#0369a1" },
  { bg: "rgba(217, 119, 6, 0.14)", fg: "#b45309" },
  { bg: "rgba(13, 148, 136, 0.14)", fg: "#0f766e" },
];
const DARK_FALLBACK_TONES = [
  { bg: "rgba(251, 146, 60, 0.18)", fg: "#fdba74" },
  { bg: "rgba(56, 189, 248, 0.18)", fg: "#7dd3fc" },
  { bg: "rgba(251, 191, 36, 0.18)", fg: "#fcd34d" },
  { bg: "rgba(45, 212, 191, 0.18)", fg: "#5eead4" },
];

function fallbackLabel(srcId: string): string {
  const name = sourceName(srcId) || srcId;
  const clean = name.replace(/^(TG|RSS)\s*[·\-]\s*/i, "").trim();
  const ascii = clean.match(/[A-Za-z0-9]+/g);
  if (ascii && /^[A-Za-z]/.test(clean)) return ascii[0]!.slice(0, 2).toUpperCase();
  return clean.slice(0, 1) || "源";
}

function toneFor(srcId: string): { bg: string; fg: string } {
  const dark = typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";
  let h = 0;
  for (let i = 0; i < srcId.length; i += 1) h = (h * 31 + srcId.charCodeAt(i)) >>> 0;
  const tones = dark ? DARK_FALLBACK_TONES : FALLBACK_TONES;
  return tones[h % tones.length]!;
}

/** 来源站点真实图标（同源缓存代理）；失败时优雅退回柔和字母标。 */
export function SourceIcon({ sourceId, size = 20 }: { sourceId: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [sourceId]);
  const outer = size + 4;
  if (failed) {
    const tone = toneFor(sourceId);
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-[6px] font-semibold"
        style={{ width: outer, height: outer, fontSize: Math.max(9, Math.round(size * 0.48)), backgroundColor: tone.bg, color: tone.fg }}
        title={sourceName(sourceId)}
        aria-hidden="true"
      >
        {fallbackLabel(sourceId)}
      </span>
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-[6px] bg-white p-[2px] shadow-sm ring-1 ring-black/10"
      style={{ width: outer, height: outer }}
      title={sourceName(sourceId)}
    >
      <img
        src={`/api/source-icon?sourceId=${encodeURIComponent(sourceId)}`}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="block h-full w-full rounded-[4px] object-contain"
      />
    </span>
  );
}
