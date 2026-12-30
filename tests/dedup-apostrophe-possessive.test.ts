import assert from "node:assert/strict";
import test from "node:test";
import { extractMergeKeys, TitleDeduper, type DedupeEntry } from "../src/server/enrich/dedup.ts";

type Row = DedupeEntry & { id: number };

function clusterRoots(items: Row[]): Map<number, number> {
  const deduper = new TitleDeduper(items, [], { aliasMap: new Map() });
  const roots = new Map<number, number>();
  for (const item of items) roots.set(item.id, deduper.rootOf(item));
  return roots;
}

function rows(titles: string[]): Row[] {
  return titles.map((title, i) => ({ id: i + 1, title, kind: "freebie", category: "game" }));
}

test("extractLatinKey：弯撇号/直撇号归一，去所有格，剥促销尾巴", () => {
  assert.deepEqual(extractMergeKeys("Another Crab’s Treasure is free on Epic Games"), ["another crab treasure"]);
  assert.deepEqual(extractMergeKeys("Another Crab's Treasure - Free - Epic Games Store"), ["another crab treasure"]);
  assert.deepEqual(extractMergeKeys("Free game: Another Crab's Treasure (Steam/Epic)"), ["another crab treasure"]);
  assert.deepEqual(
    extractMergeKeys("[Epic Games] (Game) Another Crab's Treasure 🏷️ ⌛ ⛔ SA/TW｜Ends on 2026-01-05 🎁 View Giveaway"),
    ["another crab treasure"],
  );
  // 无促销标记时，全角 | 后的正常副标题不被新增的促销截断砍掉
  assert.deepEqual(extractMergeKeys("Another Crab's Treasure｜Community Edition"), ["another crab treasure community"]);
  // 有明确促销标记时才截掉 ｜ 之后的尾巴
  assert.deepEqual(extractMergeKeys("Another Crab's Treasure｜Community Edition 🏷️"), ["another crab treasure"]);
});

test("TitleDeduper：Another Crab's Treasure 的 5 个线上标题不再裂成 5 簇", () => {
  const titles = [
    "【Epic】Another Crab's Treasure 蟹蟹寻宝奇遇 限时免费",
    "Another Crab’s Treasure is free on Epic Games",
    "Free game: Another Crab's Treasure (Steam/Epic)",
    "[Epic Games] (Game) Another Crab's Treasure 🏷️ ⌛ ⛔ SA/TW｜Ends on 2026-01-05 🎁 View Giveaway",
    "Another Crab's Treasure - Free - Epic Games Store",
  ];
  const items = rows(titles);
  const roots = clusterRoots(items);
  // 跨语言桥依赖 items.title_aliases 表（如 蟹蟹寻宝奇遇 -> another crab treasure），
  // 本测试以空 aliasMap 隔离该外部学习机制：只验证英文 4 个变体聚成 1 簇 + 混排标题不误并。
  assert.equal(new Set([...roots.values()].slice(1)).size, 1, "英文 4 个变体（2/3/4/5）必须聚为 1 簇");
  assert.equal(new Set(roots.values()).size, 2, "roots 从 5 降到 <=2（混排第 1 条等待 alias 桥）");
  assert.notEqual(roots.get(1), roots.get(2), "混排第 1 条不与纯英文变体错并");
});

test("防过合并护栏：不同游戏与不同中文名绝不误并", () => {
  const crab = rows([
    "Another Crab's Treasure - Free - Epic Games Store",
    "Crab Champions Free on Epic Games",
  ]);
  assert.equal(new Set(clusterRoots(crab).values()).size, 2, "Another Crab's Treasure 与 Crab Champions 不能合并");

  const hollow = rows([
    "Hollow Knight is free on Epic Games",
    "Hollow Body Free on Steam",
  ]);
  assert.equal(new Set(clusterRoots(hollow).values()).size, 2, "Hollow Knight 与 Hollow Body 不能合并");

  const cn = rows([
    "【Epic】Another Crab's Treasure 蟹蟹寻宝奇遇 限时免费",
    "【Epic】空洞骑士丝之歌 限时免费领取",
  ]);
  assert.equal(new Set(clusterRoots(cn).values()).size, 2, "蟹蟹寻宝奇遇不能与无关中文游戏合并");
});
