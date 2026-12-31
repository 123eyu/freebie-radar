import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { all, dbPath, get } from "./db.ts";

const execFileAsync = promisify(execFile);

export const MAX_HTML_BYTES = 512 * 1024;
export const MAX_ICON_BYTES = 256 * 1024;
export const GOOGLE_FAVICON_HOST = "www.google.com";
export const DUCKDUCKGO_ICON_HOST = "icons.duckduckgo.com";
const POSITIVE_TTL_MS = 7 * 86_400_000;
const NEGATIVE_TTL_MS = 30 * 60_000;
const MAX_CONCURRENT_FETCH = 8;
const CURL_UA = "Mozilla/5.0 (compatible; RadarIcon/1.0)";
const CURL_META = "\n__RADAR_META__";

export type IconResult = { bytes: Buffer; contentType: string; ext: string } | null;
export type IconTransportResult = { bytes: Buffer; contentType: string; finalUrl: string };
export type IconTransport = (url: string, proxy?: string) => Promise<IconTransportResult>;

const memoryCache = new Map<string, { bytes: Buffer; contentType: string; ext: string; expiresAt: number }>();
const negativeCache = new Map<string, number>();
const inflight = new Map<string, Promise<IconResult>>();
let activeFetches = 0;
let cacheDirOverride: string | null = null;

/** 测试可指定独立缓存目录；默认落在数据库旁的 source-icons（生产 /data/source-icons）。 */
export function setSourceIconCacheDir(dir: string | null): void {
  cacheDirOverride = dir;
}

function cacheDir(): string {
  if (cacheDirOverride) return cacheDirOverride;
  const p = dbPath();
  return path.join(p === ":memory:" ? tmpdir() : path.dirname(p), "source-icons");
}

function hashSourceId(sourceId: string): string {
  return createHash("sha256").update(sourceId).digest("hex").slice(0, 32);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v === "::1" || v === "::") return true;
  if (v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80")) return true;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
  if (mapped) return isPrivateIpv4(mapped[1]!);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return false;
}

/** 仅放行公网 http/https URL：拒绝内网 IPv4/IPv6、localhost、环回与元数据地址。 */
export function isSafePublicHttpUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host) return false;
  if (host === "localhost" || host === ".localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return !isPrivateIpv4(host);
  if (host.includes(":")) return !isPrivateIpv6(host);
  return true;
}

function parseLinkAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of tag.matchAll(/(?:^|\s)(rel|href|type)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    attrs[m[1]!.toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? "").trim();
  }
  return attrs;
}

/** 从首页 HTML 提取真实图标 URL，按优先级排序并附带 /favicon.ico 兜底。 */
export function extractFaviconUrls(html: string, pageUrl: string): string[] {
  const candidates: Array<{ url: string; score: number; order: number }> = [];
  let order = 0;
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseLinkAttrs(m[0]);
    if (!attrs.href) continue;
    const rels = (attrs.rel ?? "").toLowerCase().split(/\s+/);
    const isApple = rels.includes("apple-touch-icon");
    const isIcon = rels.includes("icon");
    const isMask = rels.includes("mask-icon");
    if (!isIcon && !isApple && !isMask) continue;
    let resolved: string;
    try { resolved = new URL(attrs.href, pageUrl).toString(); } catch { continue; }
    if (!isSafePublicHttpUrl(resolved)) continue;
    const type = (attrs.type ?? "").toLowerCase();
    const relStr = rels.join(" ");
    let score = 3;
    if (isMask) score = 4;
    else if (isApple) score = 2;
    else if (relStr === "icon" || relStr === "shortcut icon") score = 1;
    if (type === "image/png" || /\.(png|svg|ico)(?:\?|$)/i.test(resolved)) score = Math.max(0, score - 1);
    candidates.push({ url: resolved, score, order: order++ });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of candidates.sort((a, b) => a.score - b.score || a.order - b.order)) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    out.push(c.url);
  }
  try {
    const fallback = new URL("/favicon.ico", pageUrl).toString();
    if (isSafePublicHttpUrl(fallback) && !seen.has(fallback)) out.push(fallback);
  } catch { /* pageUrl 不合法时忽略兜底 */ }
  return out;
}

/** 二级图标回退源：固定可信域名，动态参数只有经白名单校验的 host 且做 URL 编码。 */
export function buildFallbackIconUrls(host: string): string[] {
  const safeHost = host.toLowerCase().replace(/^\[|\]$/g, "");
  return [
    `https://${GOOGLE_FAVICON_HOST}/s2/favicons?domain=${encodeURIComponent(safeHost)}&sz=64`,
    `https://${DUCKDUCKGO_ICON_HOST}/ip3/${encodeURIComponent(safeHost)}.ico`,
  ];
}

/** 三级候选顺序：原站 <link> 候选 → Google s2 → DuckDuckGo。 */
export function buildIconCandidateUrls(pageUrl: string, html: string): string[] {
  const out = extractFaviconUrls(html, pageUrl);
  try {
    if (isSafePublicHttpUrl(pageUrl)) out.push(...buildFallbackIconUrls(new URL(pageUrl).hostname));
  } catch { /* ignore */ }
  return out;
}

/** 通过 curl 子进程取二进制；SSRF 防线在发起前、重定向落地后各校验一次。 */
export const curlIconTransport: IconTransport = async (url, proxy = "") => {
  if (!isSafePublicHttpUrl(url)) throw new Error("unsafe icon URL");
  const args = [
    "-sSL", "--ssl-no-revoke", "--max-time", "6", "--max-redirs", "2", "--max-filesize", "524288",
    "--proto", "=http,https", "--proto-redir", "=http,https",
    "-A", CURL_UA,
    ...(proxy ? ["-x", proxy] : []),
    "-w", `${CURL_META}%{http_code}\t%{content_type}\t%{url_effective}`,
    url,
  ];
  const { stdout } = await execFileAsync("curl", args, { encoding: "buffer", timeout: 7000, maxBuffer: 512 * 1024 });
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  const idx = buf.lastIndexOf(Buffer.from(CURL_META));
  if (idx < 0) throw new Error("curl output missing meta");
  const bytes = buf.subarray(0, idx);
  const [status, contentType, finalUrl] = buf.subarray(idx + Buffer.byteLength(CURL_META)).toString("utf8").split("\t");
  if (status !== "200") throw new Error(`HTTP ${status}`);
  if (!isSafePublicHttpUrl(finalUrl || url)) throw new Error("unsafe redirect target");
  return { bytes, contentType: contentType || "", finalUrl: finalUrl || url };
};

function resolveFallbackProxy(): string {
  return process.env.HTTPS_PROXY || process.env.https_proxy || "http://127.0.0.1:31181";
}

function sniffIcon(bytes: Buffer, contentType: string): { contentType: string; ext: string } | null {
  const ct = contentType.split(";")[0]!.trim().toLowerCase();
  if (ct === "text/html" || ct === "application/xhtml+xml" || ct.startsWith("text/") && !ct.includes("svg")) return null;
  if (ct.startsWith("image/") && !ct.includes("svg")) {
    const extMap: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/avif": ".avif", "image/x-icon": ".ico", "image/vnd.microsoft.icon": ".ico" };
    if (extMap[ct]) return { contentType: ct, ext: extMap[ct]! };
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { contentType: "image/png", ext: ".png" };
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return { contentType: "image/x-icon", ext: ".ico" };
  if (bytes.subarray(0, 3).toString("ascii") === "GIF") return { contentType: "image/gif", ext: ".gif" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: "image/jpeg", ext: ".jpg" };
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return { contentType: "image/webp", ext: ".webp" };
  const head = bytes.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<svg") || head.startsWith("<?xml") && head.includes("<svg")) return { contentType: "image/svg+xml", ext: ".svg" };
  return null;
}

function diskPath(sourceId: string, suffix: string): string {
  return path.join(cacheDir(), hashSourceId(sourceId) + suffix);
}

function readDiskIcon(sourceId: string): IconResult {
  const dir = cacheDir();
  if (!existsSync(dir)) return null;
  for (const ext of [".png", ".svg", ".ico", ".jpg", ".webp", ".gif", ".avif"]) {
    const file = diskPath(sourceId, ext);
    if (!existsSync(file)) continue;
    const metaFile = `${file}.meta.json`;
    if (!existsSync(metaFile)) continue;
    try {
      const meta = JSON.parse(readFileSync(metaFile, "utf8")) as { contentType?: string; cachedAt?: number };
      if (typeof meta.cachedAt !== "number" || Date.now() - meta.cachedAt > POSITIVE_TTL_MS) continue;
      const bytes = readFileSync(file);
      if (!bytes.length || bytes.length > MAX_ICON_BYTES) continue;
      memoryCache.set(sourceId, { bytes, contentType: meta.contentType || "image/png", ext, expiresAt: meta.cachedAt + POSITIVE_TTL_MS });
      return { bytes, contentType: meta.contentType || "image/png", ext };
    } catch { continue; }
  }
  return null;
}

function writeDiskIcon(sourceId: string, result: NonNullable<IconResult>): void {
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true });
  const file = diskPath(sourceId, result.ext);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, result.bytes);
  renameSync(tmp, file);
  writeFileSync(`${file}.meta.json`, JSON.stringify({ contentType: result.contentType, cachedAt: Date.now() }));
}

async function fetchIconForSource(sourceId: string, transport: IconTransport): Promise<IconResult> {
  const rows = all<{ url: string }>(
    "SELECT url FROM items WHERE source_id = ? AND status = 'active' ORDER BY id DESC LIMIT 20",
    sourceId,
  );
  let origin = "";
  let host = "";
  for (const r of rows) {
    try {
      const u = new URL(r.url);
      if (isSafePublicHttpUrl(u.toString())) { origin = u.origin; host = u.hostname; break; }
    } catch { continue; }
  }
  if (!origin || !host) return null;
  const pageUrl = `${origin}/`;
  let html = "";
  try {
    const page = await transport(pageUrl);
    if (page.bytes.length > 0 && page.bytes.length <= MAX_HTML_BYTES) html = page.bytes.toString("utf8");
  } catch { html = ""; }

  const urls = buildIconCandidateUrls(pageUrl, html);
  const fallbackSet = new Set(buildFallbackIconUrls(host));
  for (const url of urls.slice(0, 8)) {
    const isFallback = fallbackSet.has(url);
    let res: IconTransportResult | null = null;
    try { res = await transport(url); } catch { res = null; }
    if (!res && isFallback) {
      try { res = await transport(url, resolveFallbackProxy()); } catch { res = null; }
    }
    if (!res) continue;
    if (!res.bytes.length || res.bytes.length > MAX_ICON_BYTES) continue;
    const parsed = sniffIcon(res.bytes, res.contentType);
    if (!parsed) continue;
    return { bytes: res.bytes, contentType: parsed.contentType, ext: parsed.ext };
  }
  return null;
}

/** 获取来源站点真实图标；未知源、三级候选全失败或并发超限时返回 null（路由转 204）。 */
export async function getSourceIcon(sourceId: unknown, transport: IconTransport = curlIconTransport): Promise<IconResult> {
  if (typeof sourceId !== "string" || !sourceId || sourceId.length > 80) return null;
  const now = Date.now();
  const cached = memoryCache.get(sourceId);
  if (cached) {
    if (cached.expiresAt > now) return { bytes: cached.bytes, contentType: cached.contentType, ext: cached.ext };
    memoryCache.delete(sourceId);
  } else {
    const disk = readDiskIcon(sourceId);
    if (disk) return disk;
  }
  const negUntil = negativeCache.get(sourceId);
  if (negUntil && negUntil > now) return null;
  if (negUntil) negativeCache.delete(sourceId);

  // sourceId 必须在 sources 表真实存在；只接受 ID，绝不外发任意用户 URL
  if (!get("SELECT id FROM sources WHERE id = ?", sourceId)) return null;

  const running = inflight.get(sourceId);
  if (running) return running;
  if (activeFetches >= MAX_CONCURRENT_FETCH) return null;

  activeFetches += 1;
  const task = (async () => {
    try {
      const result = await fetchIconForSource(sourceId, transport);
      if (result) {
        memoryCache.set(sourceId, { ...result, expiresAt: Date.now() + POSITIVE_TTL_MS });
        try { writeDiskIcon(sourceId, result); } catch { /* 磁盘不可写时仍用内存缓存 */ }
        return result;
      }
      negativeCache.set(sourceId, Date.now() + NEGATIVE_TTL_MS);
      return null;
    } finally {
      activeFetches -= 1;
      inflight.delete(sourceId);
    }
  })();
  inflight.set(sourceId, task);
  return task;
}
