/**
 * Resource Radar (资源雷达) Read-Only MCP HTTP Client.
 *
 * Aligns strictly with `src/server/routes/manifest.ts`:
 *   - Reuses existing HTTP routes (never bypasses server visibility / block rules / rate limits).
 *   - Enforces strict credential channel isolation: `RADAR_BOT_TOKEN` (`frbot_...`) is sent
 *     ONLY to `/api/bot/*` endpoints and is never attached to public routes.
 *   - Exposes `protected send()` and `protected buildHeaders()` hooks so downstream
 *     extensions can compose additional authenticated scopes without duplicating core HTTP logic.
 */

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type QueryParams = Record<string, string | number | boolean | undefined | null>;

export type ReadAuthScope = "public" | "bot";

export type RadarClientOptions = {
  baseUrl?: string;
  botToken?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
};

export class RadarApiError extends Error {
  readonly status: number;
  readonly details: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "RadarApiError";
    this.status = status;
    this.details = details;
  }
}

export class RadarClient {
  readonly baseUrl: string;
  protected readonly botToken: string;
  protected readonly timeoutMs: number;
  protected readonly fetchImpl: FetchLike;

  constructor(opts: RadarClientOptions = {}) {
    const rawBase = (opts.baseUrl ?? process.env.RADAR_BASE_URL ?? "http://127.0.0.1:8788").trim();
    this.baseUrl = rawBase.replace(/\/+$/, "");
    this.botToken = (opts.botToken ?? process.env.RADAR_BOT_TOKEN ?? "").trim();
    const rawTimeout = opts.timeoutMs ?? Number(process.env.RADAR_MCP_TIMEOUT_MS ?? 30_000);
    this.timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 30_000;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  }

  hasBotToken(): boolean {
    return this.botToken.length > 0;
  }

  /**
   * Executes a read-only GET request against a public or personal Bot route.
   */
  async get<T = unknown>(path: string, opts?: { query?: QueryParams; auth?: ReadAuthScope }): Promise<T> {
    const auth = opts?.auth ?? "public";
    if (auth === "bot" && !path.startsWith("/api/bot/")) {
      throw new RadarApiError(400, `Bot auth scope is restricted to /api/bot/* routes (got ${path})`);
    }
    return this.send<T>("GET", path, { query: opts?.query, auth });
  }

  protected buildUrl(path: string, query?: QueryParams): string {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${normalizedPath}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === "") continue;
        url.searchParams.set(k, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
      }
    }
    return url.toString();
  }

  protected buildHeaders(auth: string, hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }
    if (auth === "bot") {
      if (!this.botToken) {
        throw new RadarApiError(
          401,
          "RADAR_BOT_TOKEN is not configured. Create a personal bot token (frbot_...) in Resource Radar and set RADAR_BOT_TOKEN.",
        );
      }
      headers.Authorization = `Bearer ${this.botToken}`;
    }
    return headers;
  }

  protected async send<T = unknown>(
    method: string,
    path: string,
    opts?: { query?: QueryParams; body?: unknown; auth?: string },
  ): Promise<T> {
    const url = this.buildUrl(path, opts?.query);
    const hasBody = opts?.body !== undefined;
    const headers = this.buildHeaders(opts?.auth ?? "public", hasBody);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers,
        body: hasBody ? JSON.stringify(opts?.body) : undefined,
        signal: controller.signal,
      });

      const contentType = res.headers.get("content-type") ?? "";
      const text = await res.text();
      let parsed: unknown = text;
      if (contentType.includes("application/json") || text.startsWith("{") || text.startsWith("[")) {
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = text;
        }
      }

      if (!res.ok) {
        const errMsg =
          parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error?: unknown }).error === "string"
            ? (parsed as { error: string }).error
            : `HTTP ${res.status} ${res.statusText}`;
        throw new RadarApiError(res.status, errMsg, parsed);
      }
      return parsed as T;
    } catch (err) {
      if (err instanceof RadarApiError) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new RadarApiError(504, `Request timed out after ${this.timeoutMs}ms: ${method} ${path}`);
      }
      throw new RadarApiError(502, err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
    }
  }
}
