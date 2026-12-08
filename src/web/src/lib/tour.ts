import { t } from "./i18n.ts";

/**
 * 首次部署的聚光灯导览（issue #30 PR-C）。
 *
 * 这里只放**纯逻辑**：步骤表、缺失元素跳过、是否自动开始的判定、localStorage 键。
 * DOM 测量与绘制在 components/TourOverlay.tsx，两者分开是为了能在 node:test 里
 * 直接断言「哪些步骤会被跳过」，不用引入 jsdom。
 */

export type TourStep = {
  /** 稳定 id：aria 播报与测试用，不展示 */
  id: string;
  /** `[data-tour="<target>"]` 的值；null = 不指向具体元素（居中卡片） */
  target: string | null;
  title: string;
  body: string;
};

export type TourContext = {
  /** 已登录：推送那一步讲「怎么配」，未登录改成「登录后可用」 */
  loggedIn: boolean;
};

/** 六步，顺序即产品希望新用户建立的认知顺序：在哪 → 怎么排 → 怎么筛 → 怎么找 → 怎么订阅 → 怎么收推送 */
export function tourSteps(ctx: TourContext): TourStep[] {
  return [
    {
      id: "channels",
      target: "channels",
      title: t("频道切换"),
      body: t("顶部这排是频道：真福利、实物福利、要闻、开源、好价……点一下只看该频道，再点「全部收录」回到全量。"),
    },
    {
      id: "toolbar",
      target: "toolbar",
      title: t("排序与视图"),
      body: t("这里切列表 / 双列 / 三列和排序。分数视图下还能打开「个性化排序」，按你自己的收藏与关闭记录重排（只影响你）。"),
    },
    {
      id: "filters",
      target: "filters",
      title: t("筛选条"),
      body: t("分类、时间、价格、获取方式都在这一行，「高级筛选」里还有最低分、形态与语言。"),
    },
    {
      id: "search",
      target: "search",
      title: t("搜索"),
      body: t("按 / 聚焦搜索框，回车把关键词带进资源流；右边的按钮是去第三方来源检索。"),
    },
    {
      id: "rss",
      target: "rss",
      title: t("RSS 订阅"),
      body: t("点这里能拿到当前筛选的订阅链接；登录后还有套用个人屏蔽规则的专属地址。"),
    },
    {
      id: "push",
      target: "account",
      title: t("推送与 Bot"),
      body: ctx.loggedIn
        ? t("在「我的」里绑定自己的 Telegram Bot 或 Webhook，按个人规则收推送，不会打扰别人。")
        : t("登录后可用：绑定自己的 Telegram Bot 或 Webhook，按个人规则收推送。"),
    },
  ];
}

/**
 * 目标是 `data-tour="<target>"` 的元素是否存在。元素缺失（或当前布局下不渲染，
 * 比如桌面端的移动端筛选面板）就**跳过这一步**，而不是让导览卡死。
 */
export function planTour(steps: readonly TourStep[], exists: (target: string) => boolean): TourStep[] {
  return steps.filter((step) => step.target === null || exists(step.target));
}

export function tourSeenKey(version: number): string {
  return `radar_tour_seen_v${version}`;
}

export const ONBOARDING_SEEN_PREFIX = "radar_onboarding_seen_v";

/**
 * 是否在进站时自动开始导览。
 * 首次部署 = 自建站，或公开站但没开登录墙（开了登录墙的话访客只看得到登录页，
 * 不会有频道/筛选这些目标，导览只留给站长在后台手动「查看导览」）。
 */
export function shouldAutoStartTour(input: {
  tourEnabled: boolean;
  siteMode: "selfhost" | "public";
  loginRequired: boolean;
  seen: boolean;
}): boolean {
  if (!input.tourEnabled) return false;
  if (input.seen) return false;
  if (input.siteMode === "public" && input.loginRequired) return false;
  return true;
}
