# MCP 客户端接入（只读）

Resource Radar 内置了基于官方 `@modelcontextprotocol/sdk` 的 **stdio** 只读 MCP 服务端（`mcp/server.ts`），适合直接在 Claude Desktop、Cherry Studio、Cursor、Claude Code、Codex 等桌面/CLI 客户端中检索福利、热点与日报。

## 为什么默认收敛为只读

MCP 工具由模型根据对话上下文自主触发，而雷达返回的条目标题与摘要来自第三方公开站点。如果把管理写接口暴露在同一个工具集里，第三方内容中的指令注入可能诱导模型误改站点配置或推送规则。因此官方内置 MCP 严格收敛为**纯只读**：

- 仅复用现有公开只读 GET 路由及个人 Bot 只读拉取路由，不绕过服务端可见性、屏蔽词与限流规则；
- 不接受也不暴露 `ADMIN_TOKEN` 与后台管理写操作；
- `RADAR_BOT_TOKEN`（`frbot_...`）严格隔离，仅发往 `/api/bot/*`；
- 包含外源标题/摘要的结果附带 `_untrustedDataNotice` 数据边界标记并过滤控制字符。

## 可用工具（7 项）

- `radar_overview`：站点统计、分类与频道口径（可选包含 `/api/topics`）
- `radar_search_items`：多条件检索条目，支持 `since: "6h" | "24h" | "7d"` 相对时间与默认 `compact: true` 紧凑字段投影
- `radar_get_item`：按数字 ID 查看单条详情与同簇关联报道（`/related`）
- `radar_hot_clusters`：按时间窗口获取跨源热点聚类
- `radar_digests`：列出日报/周报归档，或按 `latest` / `YYYY-MM-DD` / `YYYY-MM-DD~MM-DD` 读取正文
- `radar_sources`：查看数据源列表与可选的质量统计（`/api/source-quality`）
- `radar_bot_pull`：使用 `RADAR_BOT_TOKEN` 只读拉取个人 Bot 推送队列（`/api/bot/items`）

## 本地启动与配置

在仓库根目录安装依赖后，直接通过 stdio 启动：

```bash
RADAR_BASE_URL=http://127.0.0.1:8788 pnpm --silent mcp
```

### Claude Desktop / Cursor / Cherry Studio

```json
{
  "mcpServers": {
    "resource-radar": {
      "command": "node",
      "args": ["--import", "tsx", "/path/to/freebie-radar/mcp/server.ts"],
      "env": {
        "RADAR_BASE_URL": "http://127.0.0.1:8788",
        "RADAR_BOT_TOKEN": "frbot_optional_token"
      }
    }
  }
}
```

> 推荐直接用 `node --import tsx` 启动，避免包管理器在 `stdout` 打印横幅破坏 stdio JSON-RPC 帧（如用 pnpm，请加 `--silent`）。

### 环境变量说明

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `RADAR_BASE_URL` | `http://127.0.0.1:8788` | 雷达站地址（支持本地自建站或远程站点） |
| `RADAR_BOT_TOKEN` | 空 | 可选，个人 Bot 凭据（`frbot_...`），仅用于 `radar_bot_pull` |
| `RADAR_MCP_TIMEOUT_MS` | `30000` | 单次 API 请求超时（毫秒） |
