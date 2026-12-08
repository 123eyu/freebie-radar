import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * 聚光灯导览的纯逻辑（issue #30 PR-C）。
 *
 * 只测 lib/tour.ts：步骤序列、元素缺失时跳过、自动开始的判定、localStorage 键。
 * DOM 定位/焦点锁/遮罩在 TourOverlay.tsx，用真实渲染验证（不想为一个 overlay 引入 jsdom）。
 */

const { planTour, shouldAutoStartTour, tourSeenKey, tourSteps } = await import("../src/web/src/lib/tour.ts");

test("步骤序列固定为 6 步，顺序即产品希望新用户建立的认知顺序", () => {
  const steps = tourSteps({ loggedIn: false });
  assert.deepEqual(
    steps.map((s) => s.id),
    ["channels", "toolbar", "filters", "search", "rss", "push"],
  );
  assert.deepEqual(
    steps.map((s) => s.target),
    ["channels", "toolbar", "filters", "search", "rss", "account"],
  );
  for (const step of steps) {
    assert.ok(step.title.length > 1, `${step.id} 需要标题`);
    assert.ok(step.body.length > 10, `${step.id} 需要正文`);
  }
});

test("未登录时最后一步改成「登录后可用」，其余步骤文案不变", () => {
  const guest = tourSteps({ loggedIn: false });
  const member = tourSteps({ loggedIn: true });
  assert.equal(guest.length, member.length);
  assert.notEqual(guest[5]!.body, member[5]!.body);
  assert.ok(guest[5]!.body.includes("登录后可用"), "未登录应明说登录后才有");
  for (let i = 0; i < 5; i += 1) {
    assert.equal(guest[i]!.body, member[i]!.body, `第 ${i + 1} 步不该因登录态变化`);
  }
});

test("元素缺失时跳过该步，而不是卡死或打乱顺序", () => {
  const steps = tourSteps({ loggedIn: true });
  const all = planTour(steps, () => true);
  assert.equal(all.length, 6);

  const noFilters = planTour(steps, (target) => target !== "filters");
  assert.deepEqual(
    noFilters.map((s) => s.id),
    ["channels", "toolbar", "search", "rss", "push"],
    "缺筛选条时应跳过 filters，其余顺序不变",
  );

  const onlySearch = planTour(steps, (target) => target === "search");
  assert.deepEqual(onlySearch.map((s) => s.id), ["search"]);

  // 全部缺失（比如登录墙后面根本没有工作台）→ 空计划，调用方据此不渲染
  assert.equal(planTour(steps, () => false).length, 0);
});

test("target 为 null 的步骤永不跳过", () => {
  const steps = [{ id: "fixed", target: null, title: "居中卡片", body: "没有具体目标时也要显示" }];
  assert.equal(planTour(steps, () => false).length, 1);
});

test("seen 键按版本号区分：版本 bump 后老记录不生效", () => {
  assert.equal(tourSeenKey(1), "radar_tour_seen_v1");
  assert.equal(tourSeenKey(2), "radar_tour_seen_v2");
  assert.notEqual(tourSeenKey(1), tourSeenKey(2));
});

test("自动开始：首次部署（自建站 / 未开登录墙的公开站）才自动弹", () => {
  const base = { tourEnabled: true, siteMode: "selfhost" as const, loginRequired: false, seen: false };
  assert.equal(shouldAutoStartTour(base), true);
  assert.equal(shouldAutoStartTour({ ...base, siteMode: "public" }), true);
  // 登录墙后面没有频道/筛选，自动开始只会得到一个空计划
  assert.equal(shouldAutoStartTour({ ...base, siteMode: "public", loginRequired: true }), false);
  // 自建站没有登录墙概念，loginRequired 恒为 false，这里再确认一次不会被误挡
  assert.equal(shouldAutoStartTour({ ...base, loginRequired: true }), true);
  assert.equal(shouldAutoStartTour({ ...base, seen: true }), false);
  assert.equal(shouldAutoStartTour({ ...base, tourEnabled: false }), false);
});
