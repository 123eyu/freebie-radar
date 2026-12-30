import { get, run } from "./db.ts";
import { DEFAULT_TOPICS_CONFIG, cloneTopicsConfig, validateTopicsConfig, type TopicsConfig } from "../shared/topics.ts";

/**
 * 主题阅读配置的读写：settings 表单行（key = 'topics'），无记录 == 出厂默认主题。
 * 版本号（rev）每次成功写入 +1，与 channels 同理用 expectedVersion 防止并发覆盖。
 */
const SETTINGS_KEY = "topics";

export type TopicsSnapshot = TopicsConfig & { version: number };

export type SaveTopicsResult =
  | { ok: true; config: TopicsConfig; version: number }
  | { ok: false; error: string; conflict?: true; version?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function storedVersion(value: unknown): number {
  const rev = isRecord(value) ? value.rev : undefined;
  return typeof rev === "number" && Number.isInteger(rev) && rev > 0 ? rev : 1;
}

export function getTopicsConfig(): TopicsSnapshot {
  let row: { value: string } | undefined;
  try {
    row = get<{ value: string }>("SELECT value FROM settings WHERE key = ?", SETTINGS_KEY);
  } catch {
    return { ...cloneTopicsConfig(DEFAULT_TOPICS_CONFIG), version: 0 };
  }
  if (!row) return { ...cloneTopicsConfig(DEFAULT_TOPICS_CONFIG), version: 0 };

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value) as unknown;
  } catch {
    return { ...cloneTopicsConfig(DEFAULT_TOPICS_CONFIG), version: 1 };
  }
  const version = storedVersion(parsed);
  const result = validateTopicsConfig(parsed);
  if (result.ok) return { ...result.config, version };
  return { ...cloneTopicsConfig(DEFAULT_TOPICS_CONFIG), version };
}

export function saveTopicsConfig(input: unknown): SaveTopicsResult {
  const body = isRecord(input) ? input : {};
  const rawExpected = body.expectedVersion;
  const expected = typeof rawExpected === "number"
    ? rawExpected
    : typeof rawExpected === "string" && rawExpected.trim() !== "" ? Number(rawExpected) : Number.NaN;
  if (!Number.isInteger(expected) || expected < 0) {
    return { ok: false, error: "缺少版本号 expectedVersion：请先读取 /api/topics 再保存" };
  }

  const current = getTopicsConfig();
  if (expected !== current.version) {
    return {
      ok: false,
      conflict: true,
      version: current.version,
      error: `主题配置已被其他页面修改（当前版本 ${current.version}），请重新加载后再保存`,
    };
  }

  const result = validateTopicsConfig(body);
  if (!result.ok) return result;

  const version = current.version + 1;
  run(
    "INSERT INTO settings(key,value,updated_at) VALUES('topics',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
    JSON.stringify({ ...result.config, rev: version }),
    new Date().toISOString(),
  );
  return { ok: true, config: result.config, version };
}
