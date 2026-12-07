import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Hono } from "hono";

/**
 * B6：正则屏蔽命中持久化（blocked_items）。
 *
 * 旧行为：列表请求里拉 status='active' 全表跑 JS 正则，缓存键 = 规则签名 + active 条数 + maxId，
 * 所以插入任意一条条目就让缓存失效，下一次请求重算 5-6 秒。
 * 新行为：命中落表，查询只做 `id NOT IN (SELECT item_id FROM blocked_items)`；
 * 新条目由 persist() 增量匹配，规则变动后异步全量重建。
 */
process.env.DATABASE_PATH = ":memory:";
process.env.SITE_MODE = "selfhost";
process.env.NODE_ENV = "test";
process.env.ADMIN_TOKEN = "";
process.env.AI_BASE_URL = "";
process.env.PUSH_CHANNEL = "none";
process.env.ENABLE_SCHEDULER = "false";

const db = await import("../src/server/db.ts");
const { registerApi } = await import("../src/server/routes.ts");
const { ensureSources, ingestItems } = await import("../src/server/collectors/index.ts");
const { matchBlockRules, loadActiveBlockRules } = await import("../src/server/enrich/blocklist.ts");
const {
  blockRebuildStats,
  ensureBlockedItemsBackfill,
  rebuildRegexBlocked,
} = await import("../src/server/enrich/blocked-store.ts");

const app = new Hono();
const stamp = new Date().toISOString();
const REGEX_MARKER = "patreon-拼车-slot";

const insertItem = (id: number, title: string, summary = "", status = "active", category = "other") =>
  db.run(
    `INSERT INTO items(id, source_id, external_id, url, url_key, title, title_key, category, kind, score, is_free, obtain, status, summary, first_seen_at, last_seen_at, published_at)
     VALUES(?, 'rss-nodeseek', ?, ?, ?, ?, ?, ?, 'freebie', 60, 1, 'free', ?, ?, ?, ?, ?)`,
    id,
    `blk-${id}`,
    `https://example.com/blk/${id}`,
    `example.com/blk/${id}`,
    title,
    `blk-title-${id}`,
    category,
    status,
    summary,
    stamp,
    stamp,
    stamp,
  );

const blockedIds = () =>
  db.all<{ item_id: number }>("SELECT item_id FROM blocked_items ORDER BY item_id").map((r) => r.item_id);

const listIds = async (query = "limit=200&status=active") => {
  const body = (await (await app.request("/api/items?" + query)).json()) as { items: Array<{ id: number }> };
  return body.items.map((item) => item.id).sort((a, b) => a - b);
};

/** 对拍用的参考实现：完全按「实时全量匹配」算一遍应当被屏蔽的集合。 */
const expectedBlocked = (): number[] => {
  const allRules = loadActiveBlockRules();
  const regexRules = allRules.filter((r) => r.mode === "regex");
  if (!regexRules.length) return [];
  const rows = db.all<{ id: number; source_id: string; title: string; summary: string | null }>(
    "SELECT id, source_id, title, summary FROM items WHERE status = 'active' ORDER BY id",
  );
  return rows.filter((row) => matchBlockRules(row, regexRules) !== null).map((row) => row.id);
};

before(() => {
  db.migrate();
  ensureSources();
  registerApi(app);
});

test("插入新条目不会触发全表重算，且新条目立刻被屏蔽", async () => {
  db.run("DELETE FROM blocked_items");
  db.run("DELETE FROM block_rules");
  db.run("DELETE FROM items");
  // 一条正则规则（正是「不能下推 SQL」的那类）+ 四条已存在条目
  db.run(
    "INSERT INTO block_rules(id, pattern, mode, scope, enabled, created_at) VALUES(1, ?, 'regex', 'all', 1, ?)",
    REGEX_MARKER,
    stamp,
  );
  insertItem(1, "正常福利 A");
  insertItem(2, "正常福利 B");
  insertItem(3, `违规 ${REGEX_MARKER} 名额`, "拼车");
  insertItem(4, "正常福利 C");

  const before = blockRebuildStats();
  await ensureBlockedItemsBackfill();
  const afterBackfill = blockRebuildStats();
  assert.equal(afterBackfill.rebuilds, before.rebuilds + 1, "回填应当跑一次全量重建");
  assert.deepEqual(blockedIds(), [3], "全量重建后只有 3 命中");
  assert.equal(afterBackfill.lastScanned, 4, "老库回填扫描全部 active 条目");

  // 插入一条新的违规条目：走 persist() 里的增量匹配，不该触发任何全量重建
  ingestItems("rss-nodeseek", [
    { externalId: "blk-new-1", title: `新到的 ${REGEX_MARKER} 团`, summary: "拼车信息", url: "https://example.com/blk/new-1" },
  ]);
  const afterIngest = blockRebuildStats();
  assert.equal(afterIngest.rebuilds, afterBackfill.rebuilds, "插入条目绝不能触发全表重算");
  assert.deepEqual(blockedIds(), [3, 5], "新插入的命中条目必须在同一次采集里写进 blocked_items");

  // 列表立刻看不到它（不需要等重建、更不能等「maxId 涨到阈值」）
  const ids = await listIds();
  assert.ok(ids.includes(1) && ids.includes(2), "正常条目照常显示");
  assert.equal(ids.includes(3), false, "已存在的违规条目被屏蔽");
  assert.equal(ids.includes(5), false, "新插入的违规条目立刻被屏蔽");
});

test("规则新增 / 停用 / 删除后，持久化集合与实时全量匹配完全一致", async () => {
  // 再加一条普通条目，作为新规则可能命中的候选
  insertItem(6, "第二条 patreon-拼车-slot 名额");
  insertItem(7, "完全不相关的内容");

  // 新增一条正则规则（命中 6）
  await app.request("/api/block-rules", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pattern: "第二条\\s*patreon", mode: "regex", scope: "all" }),
  });
  // 路由里的重建是后台跑的：await 一次确保它完成（已在跑则直接复用同一个 Promise）
  await rebuildRegexBlocked();
  assert.deepEqual(blockedIds(), expectedBlocked(), "新增规则后对拍一致");

  // 停用第一条规则（3、5 应当解禁）
  const firstRule = db.get<{ id: number }>("SELECT id FROM block_rules WHERE pattern = ?", REGEX_MARKER)!;
  await app.request(`/api/block-rules/${firstRule.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  await rebuildRegexBlocked();
  assert.deepEqual(blockedIds(), expectedBlocked(), "停用规则后对拍一致");
  assert.deepEqual(blockedIds(), [6]);

  // 删除第二条规则后全部解禁
  const secondRule = db.get<{ id: number }>("SELECT id FROM block_rules WHERE pattern = ?", "第二条\\s*patreon")!;
  await app.request(`/api/block-rules/${secondRule.id}`, { method: "DELETE" });
  await rebuildRegexBlocked();
  assert.deepEqual(blockedIds(), expectedBlocked(), "删除规则后对拍一致");
  assert.deepEqual(blockedIds(), []);
  const ids = await listIds();
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7], "全部解禁后所有条目都能看到");
});

test("老库回填只跑一次：重复调用不重复处理，命中内容不变", async () => {
  db.run("DELETE FROM blocked_items");
  db.run("UPDATE block_rules SET enabled = 1");
  db.run("DELETE FROM settings WHERE key = 'blocklist_regex_backfill'");
  // 先确保规则存在
  if (!db.get("SELECT id FROM block_rules WHERE pattern = ?", REGEX_MARKER)) {
    db.run(
      "INSERT INTO block_rules(pattern, mode, scope, enabled, created_at) VALUES(?, 'regex', 'all', 1, ?)",
      REGEX_MARKER,
      stamp,
    );
  }
  const first = await ensureBlockedItemsBackfill();
  assert.ok(first, "第一次必须真的回填");
  assert.deepEqual(blockedIds(), expectedBlocked());
  const matchedAt = db.all<{ item_id: number; matched_at: string }>(
    "SELECT item_id, matched_at FROM blocked_items ORDER BY item_id",
  );
  const rebuildsAfterFirst = blockRebuildStats().rebuilds;

  // 再调两次：指纹没变 → 直接返回 null，不重建
  assert.equal(await ensureBlockedItemsBackfill(), null);
  assert.equal(await ensureBlockedItemsBackfill(), null);
  assert.equal(blockRebuildStats().rebuilds, rebuildsAfterFirst, "重复运行不重复处理");
  assert.deepEqual(
    db.all<{ item_id: number; matched_at: string }>("SELECT item_id, matched_at FROM blocked_items ORDER BY item_id"),
    matchedAt,
    "命中行连时间戳都没被重写",
  );
});

test("重建期间旧集合一直可用：先算完再整体替换，不先 DELETE", async () => {
  // 造 600 条（> BLOCK_SCAN_BATCH 500），让扫描至少分两批、中间真正让出事件循环
  db.run("DELETE FROM blocked_items");
  db.run("DELETE FROM block_rules");
  db.run("DELETE FROM items");
  const insert = db.getDb().prepare(
    `INSERT INTO items(id, source_id, external_id, url, url_key, title, title_key, category, kind, score, is_free, obtain, status, summary, first_seen_at, last_seen_at, published_at)
     VALUES(?, 'rss-nodeseek', ?, ?, ?, ?, ?, 'other', 'freebie', 60, 1, 'free', 'active', '', ?, ?, ?)`,
  );
  db.tx(() => {
    for (let i = 1; i <= 600; i += 1) {
      insert.run(i, `bulk-${i}`, `https://example.com/bulk/${i}`, `example.com/bulk/${i}`, `批量 ${i}`, `bulk-title-${i}`, stamp, stamp, stamp);
    }
  });
  await rebuildRegexBlocked();
  assert.deepEqual(blockedIds(), [], "没有规则时命中集合为空");

  db.run("INSERT INTO block_rules(pattern, mode, scope, enabled, created_at) VALUES('批量', 'keyword', 'all', 1, ?)", stamp);
  // keyword 规则不进正则集合，先确认它不影响本次判定
  await rebuildRegexBlocked();
  assert.deepEqual(blockedIds(), []);
  db.run("DELETE FROM block_rules");

  db.run("INSERT INTO block_rules(pattern, mode, scope, enabled, created_at) VALUES('批量', 'regex', 'all', 1, ?)", stamp);
  const pending = rebuildRegexBlocked(); // 不 await：让它停在批间让出点
  // 第一批 500 行跑完就 await setImmediate，此时还没有开始写表 → 旧集合（空）原样在
  assert.deepEqual(blockedIds(), [], "扫描阶段不能先清空写入");
  const result = await pending;
  assert.equal(result.blocked, 600, "600 条全部命中");
  assert.equal(blockedIds().length, 600, "替换是整体完成的");
});

test("重建失败时旧集合原样保留（不会变成「空集合＝全放行」）", async () => {
  await rebuildRegexBlocked();
  const before = blockedIds();
  assert.ok(before.length > 0, "前置条件：当前有命中项");

  // 用触发器让「替换」这一步失败：DELETE 与 INSERT 在同一个事务里，必须整体回滚
  db.run("CREATE TRIGGER test_fail_block_insert BEFORE INSERT ON blocked_items BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
  try {
    await assert.rejects(() => rebuildRegexBlocked(), "写入失败必须让重建抛错");
    assert.deepEqual(blockedIds(), before, "失败后旧集合必须逐行保留");
  } finally {
    db.run("DROP TRIGGER IF EXISTS test_fail_block_insert");
  }
});

test("blocked_items 随条目删除自动清理（外键 ON DELETE CASCADE）", async () => {
  await rebuildRegexBlocked();
  const target = blockedIds()[0] ?? 0;
  assert.ok(target > 0, "前置条件：有一个被屏蔽的条目");
  // getDb() 每个连接都开 PRAGMA foreign_keys=ON，所以删条目时这里的行会被级联删掉，
  // 不需要额外的孤儿清理任务（retention 删条目同样适用）
  db.run("DELETE FROM items WHERE id = ?", target);
  assert.equal(
    db.get<{ n: number }>("SELECT COUNT(*) AS n FROM blocked_items WHERE item_id = ?", target)?.n,
    0,
    "条目删除后 blocked_items 不能留孤儿",
  );
});
