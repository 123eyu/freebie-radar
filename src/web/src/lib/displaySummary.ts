/** 前端展示层的存量摘要清洗与重复判定（DOM-free，可在 node 测试环境运行）。 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};

/** 只解码一次常见实体与数字实体；解码后再剥标签，避免存量 RSS 脏串渲染出裸 `<a href`。 */
export function decodeDisplayEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&([a-z]+|#39);/gi, (m, name: string) => {
      const key = name.toLowerCase();
      if (key === "#39") return "'";
      return Object.hasOwn(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key]! : m;
    });
}

const MEDIA_TAIL_RE = /\s+[-–—]\s+([^\s\-–—]{2,12})$/;
const MEDIA_TAIL_WORD_RE = /(?:网|报|社|新闻|客户端|电视台|TV)$/i;
const compact = (s: string): string => s.replace(/\s+/g, "").toLowerCase();

/** 清洗存量摘要；空、纯 URL、与标题重复/互为子串、或仅多出媒体名后缀时返回空串。 */
export function cleanDisplaySummary(summary: string | null | undefined, title: string): string {
  if (!summary) return "";
  const cleaned = decodeDisplayEntities(String(summary))
    .replace(/<[^>]+>/g, " ")
    .replace(/(?:<a\b|<img\b|<p\b|<span\b|<div\b|<br\b)[^>]*$/i, " ")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*(?:<[^>]*|https?:\/\/\S*)$/i, "")
    .trim();
  if (!cleaned || /^https?:\/\/\S+$/i.test(cleaned)) return "";
  const c = compact(cleaned);
  const t = compact(title ?? "");
  if (!c || !t) return cleaned;
  if (c === t || c.includes(t) || (t.length >= 6 && t.includes(c))) return "";
  const m = MEDIA_TAIL_RE.exec(cleaned);
  if (m && MEDIA_TAIL_WORD_RE.test(m[1]!)) {
    const stripped = compact(cleaned.slice(0, m.index));
    if (stripped === t || (t.length >= 6 && (stripped.includes(t) || t.includes(stripped)))) return "";
  }
  return cleaned;
}
