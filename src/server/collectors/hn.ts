import { cleanText } from "../enrich/normalize.ts";
import type { Collector, RawItem } from "./types.ts";

type HnHit = {
  objectID?: string;
  title?: string;
  url?: string | null;
  author?: string;
  points?: number | null;
  num_comments?: number | null;
  created_at_i?: number;
  created_at?: string;
  story_text?: string | null;
};

type HnResponse = { hits?: HnHit[] };

function hnUrl(objectID: string): string {
  return `https://news.ycombinator.com/item?id=${encodeURIComponent(objectID)}`;
}

function isoTime(hit: HnHit): string | null {
  if (typeof hit.created_at_i === "number" && Number.isFinite(hit.created_at_i)) {
    return new Date(hit.created_at_i * 1000).toISOString();
  }
  return typeof hit.created_at === "string" ? hit.created_at : null;
}

/** Hacker News 官方 Algolia 开放 API：带真实点赞/评论数的高热讨论帖。 */
export const hnCollector: Collector = {
  kind: "hn",
  label: "Hacker News 讨论",
  defaults: { config: { queries: ["AI", "LLM"], minPoints: 30, limitPerQuery: 25 } },
  async collect(ctx) {
    const queries = Array.isArray(ctx.config.queries)
      ? (ctx.config.queries as unknown[]).filter((q): q is string => typeof q === "string" && q.trim().length > 0).map((q) => q.trim())
      : [];
    const frontpage = Boolean(ctx.config.frontpage);
    if (!queries.length && !frontpage) throw new Error("未配置 queries 或 frontpage");

    const minPoints = Math.max(0, Number(ctx.config.minPoints ?? 30) || 0);
    const maxAgeHours = Math.max(1, Number(ctx.config.maxAgeHours ?? 72) || 72);
    const limitPerQuery = Math.min(50, Math.max(1, Number(ctx.config.limitPerQuery ?? 25) || 25));
    const sinceSec = Math.floor(Date.now() / 1000) - maxAgeHours * 3600;
    const jobs: Array<{ label: string; url: string }> = [];
    if (frontpage) {
      jobs.push({ label: "front_page", url: "https://hn.algolia.com/api/v1/search?tags=front_page" });
    }
    for (const q of queries) {
      const params = new URLSearchParams({
        query: q,
        tags: "story",
        hitsPerPage: String(limitPerQuery),
        numericFilters: `created_at_i>${sinceSec},points>=${minPoints}`,
      });
      jobs.push({ label: q, url: `https://hn.algolia.com/api/v1/search?${params.toString()}` });
    }

    const items: RawItem[] = [];
    const seen = new Set<string>();
    const problems: string[] = [];
    let ok = 0;
    for (const job of jobs) {
      try {
        const res = await ctx.http.json<HnResponse>(job.url);
        if (res.status !== 200) {
          problems.push(`${job.label} HTTP ${res.status}`);
          continue;
        }
        ok += 1;
        const hits = res.data?.hits ?? [];
        ctx.log(`${job.label} ok:${hits.length}`);
        for (const h of hits) {
          const oid = typeof h.objectID === "string" ? h.objectID : "";
          const title = cleanText(h.title ?? "", 200);
          if (!oid || !title) continue;
          const extId = `hn-${oid}`;
          if (seen.has(extId)) continue;
          seen.add(extId);
          const points = Math.max(0, Number(h.points ?? 0) || 0);
          const numComments = Math.max(0, Number(h.num_comments ?? 0) || 0);
          const targetUrl = typeof h.url === "string" && /^https?:\/\//i.test(h.url) ? h.url : null;
          const discussionUrl = hnUrl(oid);
          const detail = h.story_text ? cleanText(h.story_text, 200) : "";
          items.push({
            externalId: extId,
            url: discussionUrl,
            title,
            summary: detail,
            author: h.author || null,
            publishedAt: isoTime(h),
            kindHint: "info",
            categoryHint: "tech",
            tags: ["hn"],
            raw: { hn: true, objectID: oid, points, num_comments: numComments, author: h.author || null, targetUrl, hnUrl: discussionUrl },
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        problems.push(`${job.label}: ${msg}`);
        ctx.log(`${job.label} FAILED ${msg}`);
      }
    }
    if (!ok && problems.length) throw new Error("全部 Hacker News 查询失败: " + problems.join("; "));
    return {
      items: items.slice(0, ctx.maxItems),
      cursor: null,
      degraded: problems.length ? problems.join("; ") : null,
    };
  },
};
