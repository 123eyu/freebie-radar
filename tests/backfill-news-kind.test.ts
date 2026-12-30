import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCRIPT = resolve(import.meta.dirname, "../scripts/backfill-news-kind.mjs");
const daysAgoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const daysAgoSlash = (days: number) => daysAgoIso(days).slice(0, 10).replace(/-/g, "/") + " " + daysAgoIso(days).slice(11, 19);

const dir = mkdtempSync(join(tmpdir(), "radar-a2-backfill-"));
const dbPath = join(dir, "radar.db");
const db = new DatabaseSync(dbPath);

db.exec(`
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    source_id TEXT,
    title TEXT,
    kind TEXT,
    status TEXT,
    deleted_at TEXT,
    ai_keep INTEGER,
    ai_quality INTEGER,
    score REAL,
    category TEXT,
    published_at TEXT,
    first_seen_at TEXT
  );
`);

const insert = (id: number, patch: Record<string, unknown> = {}) => {
  const row: { id?: number; source_id: string; title: string; kind: string; status: string; deleted_at: string | null; ai_keep: number; ai_quality: number; score: number; category: string; published_at: string | null; first_seen_at: string | null } = {
    source_id: "rss-ithome", title: "华为发布昇腾新一代 AI 芯片", kind: "info",
    status: "active", deleted_at: null, ai_keep: 1, ai_quality: 5, score: 95,
    category: "tech", published_at: daysAgoIso(3), first_seen_at: daysAgoIso(3),
    ...patch,
  };
  db.prepare(
    `INSERT INTO items(id, source_id, title, kind, status, deleted_at, ai_keep, ai_quality, score, category, published_at, first_seen_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id ?? id, row.source_id, row.title, row.kind, row.status, row.deleted_at,
    row.ai_keep, row.ai_quality, row.score, row.category, row.published_at, row.first_seen_at,
  );
};

insert(1);
insert(2, { source_id: "rss-qbitai", category: "ai", ai_quality: 4, score: 80, published_at: daysAgoSlash(5), first_seen_at: daysAgoSlash(5), title: "国产大模型发布重大突破" });
insert(3, { source_id: "rss-github-changelog", category: "software", published_at: null, first_seen_at: daysAgoIso(2), title: "开发者工具发布重要更新" });
// 以下均不满足回填条件
insert(4, { title: "显卡史低优惠促销" });
insert(5, { ai_quality: 3 });
insert(6, { score: 75 });
insert(7, { source_id: "rss-smzdm" });
insert(8, { category: "opensource" });
insert(9, { category: "vps" });
insert(10, { deleted_at: daysAgoIso(1) });
insert(11, { ai_keep: 0 });
insert(12, { status: "ignored" });
insert(13, { published_at: daysAgoIso(20), first_seen_at: daysAgoIso(20) });
insert(14, { kind: "news" });

const runCli = (...args: string[]) => spawnSync(process.execPath, ["--no-warnings", SCRIPT, ...args], {
  encoding: "utf8",
  env: { ...process.env, DB_PATH: dbPath, DATABASE_PATH: "" },
});

const kinds = () => Object.fromEntries(db.prepare("SELECT id, kind FROM items ORDER BY id").all().map((r) => [r.id, r.kind]));

test("scripts/backfill-news-kind.mjs：dry-run 只读、apply 事务备份、revert 可逆", () => {
  try {
    const dry = runCli("--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /--dry-run：影响 3 条/);
    assert.ok(dry.stdout.includes("华为发布昇腾新一代 AI 芯片"));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM items WHERE kind='news'").get()?.n, 1);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kind_backfill_backup'").get(), undefined);

    const applied = runCli("--apply");
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(applied.stdout, /--apply：影响 3 条/);
    assert.deepEqual(kinds(), {
      1: "news", 2: "news", 3: "news", 4: "info", 5: "info", 6: "info", 7: "info",
      8: "info", 9: "info", 10: "info", 11: "info", 12: "info", 13: "info", 14: "news",
    });
    assert.deepEqual(db.prepare("SELECT id, old_kind FROM kind_backfill_backup ORDER BY id").all().map((r) => ({ id: r.id, old_kind: r.old_kind })), [
      { id: 1, old_kind: "info" }, { id: 2, old_kind: "info" }, { id: 3, old_kind: "info" },
    ]);

    // 重复 apply 幂等，不覆盖已有备份
    const again = runCli("--apply");
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /--apply：影响 0 条/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM kind_backfill_backup").get()?.n, 3);

    const reverted = runCli("--revert");
    assert.equal(reverted.status, 0, reverted.stderr);
    assert.match(reverted.stdout, /--revert：影响 3 条/);
    assert.ok([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].every((id) => kinds()[id] === "info"));
    assert.equal(kinds()[14], "news");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM kind_backfill_backup").get()?.n, 0);

    const both = runCli("--apply", "--revert");
    assert.equal(both.status, 2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
