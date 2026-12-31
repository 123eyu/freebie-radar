import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";

let app: Hono;
let closeDb: () => void;
let cacheDir: string;

before(async () => {
  cacheDir = mkdtempSync(path.join(tmpdir(), "source-icon-test-"));
  Object.assign(process.env, {
    DATABASE_PATH: ":memory:",
    SITE_MODE: "public",
    NODE_ENV: "test",
    ADMIN_TOKEN: "source-icon-test-admin",
    ADMIN_HOSTS: "localhost,admin.example",
    AI_BASE_URL: "",
    AI_MODEL: "",
    PUSH_CHANNEL: "none",
    ENABLE_SCHEDULER: "false",
    RATE_LIMIT_ENABLED: "false",
  });
  const db = await import("../src/server/db.ts");
  const { setSourceIconCacheDir, extractFaviconUrls } = await import("../src/server/source-icon.ts");
  extract = extractFaviconUrls;
  const { registerApi } = await import("../src/server/routes.ts");
  setSourceIconCacheDir(cacheDir);
  db.migrate();
  db.run("INSERT INTO sources(id,name,kind,enabled,created_at) VALUES(?,?,?,?,?)", "icon-empty", "无文章来源", "rss", 1, new Date().toISOString());
  app = new Hono();
  registerApi(app);
  closeDb = db.closeDb;
});

after(() => {
  closeDb?.();
  try { rmSync(cacheDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

let extract: (html: string, pageUrl: string) => string[] = () => [];

test("extractFaviconUrls：解析属性顺序、单引号、相对路径、优先级与去重", () => {
  const html = `<!doctype html><html><head>
    <link rel='apple-touch-icon' href='/static/apple.png'>
    <link href="/static/icon.png" type="image/png" rel="icon">
    <link rel="shortcut icon" href="/favicon.ico">
    <link rel="stylesheet" href="/app.css">
    <link rel="icon" href="/static/icon.png" sizes="32x32">
    <link rel="mask-icon" href="/safari.svg" color="#000">
  </head></html>`;
  const urls = extract(html, "https://www.ithome.com/");
  assert.equal(urls[0], "https://www.ithome.com/static/icon.png", "icon + image/png 排最前");
  assert.ok(urls.includes("https://www.ithome.com/favicon.ico"));
  assert.ok(urls.includes("https://www.ithome.com/static/apple.png"));
  assert.ok(urls.includes("https://www.ithome.com/safari.svg"));
  assert.equal(new Set(urls).size, urls.length, "去重");
  assert.equal(urls.filter((u) => u === "https://www.ithome.com/favicon.ico").length, 1, "兜底 /favicon.ico 已存在时不重复追加");
  assert.ok(!urls.some((u) => u.endsWith("app.css")));
});

test("extractFaviconUrls：无 link 时兜底 /favicon.ico，并过滤内网图标地址", () => {
  assert.deepEqual(extract("<html><body>hi</body></html>", "https://example.com/a/b"), ["https://example.com/favicon.ico"]);
  const urls = extract(
    `<link rel="icon" href="http://127.0.0.1/secret.png"><link rel="icon" href="https://cdn.example.com/icon.svg">`,
    "https://example.com/",
  );
  assert.deepEqual(urls, ["https://cdn.example.com/icon.svg", "https://example.com/favicon.ico"]);
});

test("isSafePublicHttpUrl：放行公网 http/https，拒绝内网、环回与协议欺骗", async () => {
  const { isSafePublicHttpUrl } = await import("../src/server/source-icon.ts");
  assert.equal(isSafePublicHttpUrl("https://www.ithome.com/2026/12/31/article.htm"), true);
  assert.equal(isSafePublicHttpUrl("http://example.com:8080/icon.png"), true);
  for (const bad of [
    "http://127.0.0.1/",
    "http://localhost/",
    "http://foo.localhost/",
    "http://10.1.2.3/",
    "http://192.168.1.1/",
    "http://172.16.0.1/",
    "http://172.31.255.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0/",
    "http://100.64.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fd00::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://foo.local/",
    "http://foo.internal/",
    "file:///etc/passwd",
    "ftp://example.com/icon.png",
    "gopher://127.0.0.1:6379/",
    "https://user:pass@example.com/",
    "not a url",
  ]) {
    assert.equal(isSafePublicHttpUrl(bad), false, `应拒绝：${bad}`);
  }
});

test("getSourceIcon 不接收外部 URL，未知源/无文章源不会发起外站请求", async () => {
  const { getSourceIcon } = await import("../src/server/source-icon.ts");
  let calls = 0;
  const stub = (async () => { calls += 1; throw new Error("unexpected network call"); }) as never;
  assert.equal(await getSourceIcon("https://169.254.169.254/latest/meta-data/", stub), null);
  assert.equal(await getSourceIcon("unknown-source-id", stub), null);
  assert.equal(await getSourceIcon("icon-empty", stub), null);
  assert.equal(calls, 0);
});

test("GET /api/source-icon 公开可达，未知 sourceId 返回 204 且不带图片体", async () => {
  const res = await app.request("/api/source-icon?sourceId=does-not-exist");
  assert.equal(res.status, 204);
  assert.equal((await res.arrayBuffer()).byteLength, 0);
  assert.match(res.headers.get("cache-control") ?? "", /max-age=600/);
});

test("buildIconCandidateUrls：原站 <link> 优先，其次 Google s2 与 DuckDuckGo 回退", async () => {
  const { buildFallbackIconUrls, buildIconCandidateUrls } = await import("../src/server/source-icon.ts");
  const host = "www.ithome.com";
  assert.deepEqual(buildFallbackIconUrls(host), [
    "https://www.google.com/s2/favicons?domain=www.ithome.com&sz=64",
    "https://icons.duckduckgo.com/ip3/www.ithome.com.ico",
  ]);
  const urls = buildIconCandidateUrls("https://www.ithome.com/", `<link rel="icon" href="/logo.png">`);
  assert.equal(urls[0], "https://www.ithome.com/logo.png");
  assert.equal(urls[1], "https://www.ithome.com/favicon.ico");
  assert.equal(urls[2], "https://www.google.com/s2/favicons?domain=www.ithome.com&sz=64");
  assert.equal(urls[3], "https://icons.duckduckgo.com/ip3/www.ithome.com.ico");
});
