#!/usr/bin/env node
/**
 * 一次性把近 14 天被压在 kind=info 的高分科技要闻回填为 kind=news。
 *
 * 默认只读（--dry-run）；显式 --apply 才在事务内写备份表并回填；
 * --revert 从备份表恢复原 kind。备份表保留最早的 old_kind，重复 --apply 幂等。
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BACKUP_TABLE = "kind_backfill_backup";
const EDITORIAL_SOURCES = [
  "rss-ithome", "rss-tmtpost", "rss-qbitai", "rss-sspai", "rss-ifanr", "rss-solidot",
  "rss-wallstreetcn", "rss-gnews-tech", "rss-ruanyifeng", "cctv-tech",
  "rss-huggingface-blog", "rss-github-changelog", "rss-google-dev-blog",
  "rss-vercel-changelog", "rss-supabase-blog", "rss-tldr-tech",
];
const NEWS_CATEGORIES = ["tech", "ai", "dev", "software", "hardware", "security"];
const PROMO_LIKE = ["%促销%", "%优惠%", "%史低%", "%好价%", "%券%", "%秒杀%"];

export function resolveDbPath(env = process.env) {
  const raw = env.DB_PATH || env.DATABASE_PATH || "./data/radar.db";
  return raw === ":memory:" ? raw : resolve(process.cwd(), raw);
}

export function openDatabase(path = resolveDbPath()) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return new DatabaseSync(path);
}

/** 条件与参数绑定集中一处：dry-run / apply 共用，口径不会漂移。 */
export function backfillCondition() {
  const params = [...NEWS_CATEGORIES, ...EDITORIAL_SOURCES, ...PROMO_LIKE];
  const clause = [
    "kind = 'info'",
    "status = 'active'",
    "deleted_at IS NULL",
    "ai_keep IS NOT 0",
    "COALESCE(ai_quality, 0) >= 4",
    "COALESCE(score, 0) >= 76",
    // 库内历史时间可能含 '/'，先归一成 ISO 再与 datetime('now','-14 days') 比较
    "datetime(REPLACE(COALESCE(published_at, first_seen_at), '/', '-')) >= datetime('now', '-14 days')",
    `category IN (${NEWS_CATEGORIES.map(() => "?").join(",")})`,
    `source_id IN (${EDITORIAL_SOURCES.map(() => "?").join(",")})`,
    ...PROMO_LIKE.map(() => "title NOT LIKE ? ESCAPE '\\'"),
  ].join("\n        AND ");
  return { clause, params };
}

export function selectCandidates(db) {
  const { clause, params } = backfillCondition();
  return db.prepare(
    `SELECT id, title, score, source_id, category, ai_quality, published_at, first_seen_at
       FROM items
      WHERE ${clause}
      ORDER BY COALESCE(ai_quality, 0) DESC, score DESC, id ASC`,
  ).all(...params);
}

function ensureBackupTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (id INTEGER PRIMARY KEY, old_kind TEXT NOT NULL)`);
}

export function dryRun(db) {
  const rows = selectCandidates(db);
  return { affected: rows.length, samples: rows.slice(0, 20) };
}

export function applyBackfill(db) {
  const { clause, params } = backfillCondition();
  const samples = selectCandidates(db).slice(0, 20);
  db.exec("BEGIN IMMEDIATE");
  try {
    ensureBackupTable(db);
    db.prepare(
      `INSERT OR IGNORE INTO ${BACKUP_TABLE}(id, old_kind)
       SELECT id, kind FROM items WHERE ${clause}`,
    ).run(...params);
    const info = db.prepare(`UPDATE items SET kind = 'news' WHERE ${clause}`).run(...params);
    db.exec("COMMIT");
    return { affected: Number(info.changes), samples };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function revertBackfill(db) {
  const backupExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(BACKUP_TABLE);
  if (!backupExists) return { reverted: 0 };
  db.exec("BEGIN IMMEDIATE");
  try {
    const info = db.prepare(
      `UPDATE items
          SET kind = (SELECT old_kind FROM ${BACKUP_TABLE} WHERE id = items.id)
        WHERE id IN (SELECT id FROM ${BACKUP_TABLE})`,
    ).run();
    db.prepare(`DELETE FROM ${BACKUP_TABLE}`).run();
    db.exec("COMMIT");
    return { reverted: Number(info.changes) };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function printResult(mode, result) {
  console.log(`${mode}：影响 ${result.affected ?? result.reverted} 条`);
  for (const row of result.samples ?? []) {
    console.log(`  #${row.id}\t${row.source_id}\t${row.score}\t${row.title}`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  const apply = args.has("--apply");
  const revert = args.has("--revert");
  if (apply && revert) {
    console.error("只能二选一：--apply 或 --revert（默认 --dry-run）");
    process.exitCode = 2;
    return;
  }
  const path = resolveDbPath();
  const db = openDatabase(path);
  try {
    if (revert) {
      printResult("--revert", revertBackfill(db));
    } else if (apply) {
      const result = applyBackfill(db);
      printResult("--apply", result);
    } else {
      printResult("--dry-run", dryRun(db));
    }
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
