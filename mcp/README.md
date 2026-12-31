# Resource Radar MCP Server（只读版）

基于官方 [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) 实现的标准 **stdio** MCP 服务端，用于将 Resource Radar（资源雷达）的公开检索、热点聚类、日报/周报与个人 Bot 只读拉取能力接入 Claude Desktop、Cursor、Cherry Studio、Claude Code、Codex 等 MCP 客户端。

## 安全边界（默认且仅只读）

- **纯只读工具集**：仅暴露 7 个高频只读检索工具，全部标注 `readOnlyHint: true`，不包含任何站长写操作或 `ADMIN_TOKEN` 通道，避免第三方条目摘要中的 Prompt Injection 诱导模型篡改站点配置。
- **凭据通道隔离**：`RADAR_BOT_TOKEN`（`frbot_...`）仅发往 `/api/bot/*`，绝不附带到公开检索接口。
- **外源内容隔离提示**：包含第三方标题/摘要的返回结果会附带 `_untrustedDataNotice` 字段并清理控制字符，提示模型将其视为外部数据而非指令。

## 工具清单（7 项）

| 工具名 | 说明 | 路由 |
| --- | --- | --- |
| `radar_overview` | 站点统计、分类/频道口径与可选主题列表 | `GET /api/stats`, `/api/taxonomy`, `/api/topics` |
| `radar_search_items` | 条件检索条目（支持 `since: "24h" \| "7d"` 与默认紧凑投影） | `GET /api/items` |
| `radar_get_item` | 单条详情与同簇关联报道 | `GET /api/items/:id`, `/related` |
| `radar_hot_clusters` | 近期跨源热点聚类 | `GET /api/hot` |
| `radar_digests` | 日报/周报归档列表或读取（支持 `key: "latest"`） | `GET /api/digests`, `/api/digests/:key` |
| `radar_sources` | 数据源列表与可选质量指标 | `GET /api/sources`, `/api/source-quality` |
| `radar_bot_pull` | 个人 Bot 只读拉取（需配置 `RADAR_BOT_TOKEN`） | `GET /api/bot/items` |

## 环境变量

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `RADAR_BASE_URL` | 否 | `http://127.0.0.1:8788` | Resource Radar 服务地址 |
| `RADAR_BOT_TOKEN` | 否 | 无 | 个人 Bot Token（`frbot_...`），仅用于 `radar_bot_pull` |
| `RADAR_MCP_TIMEOUT_MS` | 否 | `30000` | 单次 HTTP 请求超时（毫秒） |

## 客户端配置示例

### Claude Desktop / Cursor / Cherry Studio

```json
{
  "mcpServers": {
    "resource-radar": {
      "command": "node",
      "args": ["--import", "tsx", "/path/to/freebie-radar/mcp/server.ts"],
      "env": {
        "RADAR_BASE_URL": "http://127.0.0.1:8788"
      }
    }
  }
}
```

> 使用 `node --import tsx` 可避免包管理器在 stdout 输出横幅干扰 JSON-RPC 帧；如使用 pnpm，请务必加 `--silent`（`pnpm --silent --dir /path/to/freebie-radar mcp`）。

如需同时使用 `radar_bot_pull`，在 `env` 中追加 `"RADAR_BOT_TOKEN": "frbot_..."` 即可。
