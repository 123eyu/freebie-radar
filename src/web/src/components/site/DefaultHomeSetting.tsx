import { useEffect, useState } from "react";
import { Check, Loader2, Save } from "lucide-react";
import { adminFetch, adminJsonHeaders } from "../../lib/api.ts";
import { t } from "../../lib/i18n.ts";
import type { DefaultHome, TopicDef } from "../../../../shared/topics.ts";

interface TopicsSnapshot {
  defaultHome: DefaultHome;
  defaultTopicId?: string | null;
  items: TopicDef[];
  version: number;
}

/** 管理后台「站点 → 访问控制」顶部的全站新访客默认主页设置。 */
export function DefaultHomeSetting({ onNotify }: { onNotify: (msg: string) => void }) {
  const [config, setConfig] = useState<TopicsSnapshot | null>(null);
  const [selected, setSelected] = useState<DefaultHome>("feed");
  const [saving, setSaving] = useState(false);

  const load = async (signal?: AbortSignal) => {
    const res = await adminFetch("/api/topics", { signal });
    if (!res.ok) return;
    const data = (await res.json()) as TopicsSnapshot;
    setConfig(data);
    setSelected(data.defaultHome);
  };

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal).catch(() => {});
    return () => ac.abort();
  }, []);

  const dirty = Boolean(config && config.defaultHome !== selected);

  const save = async () => {
    if (!config || !dirty || saving) return;
    setSaving(true);
    try {
      const res = await adminFetch("/api/admin/topics", {
        method: "PUT",
        headers: adminJsonHeaders(),
        body: JSON.stringify({ ...config, defaultHome: selected, expectedVersion: config.version }),
      });
      if (res.status === 409) {
        onNotify(t("配置已被其他页面修改，请刷新后重试"));
        void load().catch(() => {});
        return;
      }
      const data = (await res.json().catch(() => ({}))) as TopicsSnapshot & { error?: string };
      if (!res.ok) { onNotify(data.error ?? t("保存失败")); return; }
      setConfig(data);
      setSelected(data.defaultHome);
      onNotify(t("新访客默认主页已保存"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel space-y-3 p-5">
      <div className="flex items-center justify-between gap-2 text-[14px] font-semibold text-ink-950">
        <span>{t("新访客默认主页")}</span>
        {saving ? <Loader2 size={14} className="animate-spin text-ink-500" /> : null}
      </div>
      <p className="text-[12px] leading-relaxed text-ink-500">
        {t("首次访问且未指定频道的新访客默认打开哪个页面；访客手动切换后仍记住其上次停留页面。")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {(["feed", "topics"] as const).map((home) => (
          <button
            key={home}
            type="button"
            disabled={saving}
            onClick={() => setSelected(home)}
            aria-pressed={selected === home}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md border px-3.5 text-[12px] transition-colors sm:min-h-[34px] ${
              selected === home
                ? "border-transparent bg-ink-950 font-semibold text-surface"
                : "border-ink-200 bg-surface text-ink-600 hover:border-ink-300"
            }`}
          >
            {selected === home ? <Check size={13} aria-hidden="true" /> : null}
            {home === "feed" ? t("资源流") : t("主题阅读")}
          </button>
        ))}
        <button
          type="button"
          disabled={!dirty || saving}
          onClick={() => void save()}
          className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-solid px-3.5 text-[12px] font-medium text-on-solid hover:bg-solid-hover disabled:opacity-40 sm:min-h-[34px]"
        >
          {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
          {t("保存默认主页")}
        </button>
      </div>
    </section>
  );
}
