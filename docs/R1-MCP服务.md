# R1 · AI 调用基座（MCP Server + 分级授权 + 审计落盘）

> 落实《产品定位裁决-2026-12-02》**支柱 4：AI 可直接调用**。
> 上一期是 R0（产品改名），本期是 R1。

## 一、这一期解决什么

产品已经能管机器人和机器人背后的 QQ，但**AI 看不到、也碰不到**这些能力。
R1 把 SnowCatQQ Desktop 的既有能力包成 **MCP 工具**，让 Claude Desktop、Cursor 等
AI 客户端能直接查询状态、读日志、甚至启停实例。

关键在于**不能只做「能调通」**：AI 能操控本机是强能力，必须同时有
**分级授权**（管得住）和 **审计落盘**（查得到）。

## 二、协议事实（核实过，不凭印象）

| 项 | 事实 |
|---|---|
| 传输 | stdio / SSE（老） / **Streamable HTTP**（统一 `/mcp` 端点） |
| 协议 | JSON-RPC 2.0 |
| 版本 | **协商制**，不是固定值。已知 `2024-11-05` / `2025-06-18` / `2025-11-25` |
| 版本不匹配 | 服务端回自己支持的版本 + `supportedVersions`，由客户端决定 |
| 握手 | `initialize` → 客户端发 `notifications/initialized`（**通知，无 id，不回响应**） |
| 保活 | `ping` → result 为空对象 |
| 工具清单 | `tools/list` → `{ tools: [{ name, description, inputSchema }] }`，inputSchema 是标准 JSON Schema |
| 工具调用 | `tools/call` → `{ content: [{ type:'text', text }], isError?, structuredContent? }` |
| **失败表达** | **业务失败用 `result.isError = true`；顶层 `error` 是协议层失败**（方法不存在 / 参数非法） |
| 错误码 | -32700 解析错 / -32600 无效请求 / -32601 方法不存在 / -32602 参数非法 / -32603 内部错 / -32000~-32099 自定义 |

> 「业务失败 vs 协议失败」这个区分在排障时很关键：
> AI 拿到 `isError=true` 说明「工具跑了但失败了」（该重试 / 该改参数）；
> 拿到顶层 `error` 说明「请求本身没被理解」（该改协议用法）。

**为什么自己写而不用官方 SDK**：`@modelcontextprotocol/sdk` 会带一条 npm 依赖链进产物，
而客户端真正需要的只是一层很薄的 JSON-RPC 路由 + 工具表。自己写约 300 行，
换来**零依赖、可审计、行为完全可控**。

## 三、分级授权

裁决的硬要求，落地成两个独立开关：

| 级别 | 工具范围 | 默认 | 开关语义 |
|---|---|---|---|
| `readonly` 只读 | 状态 / 日志 / 体检 / 接入点查询 / 会话列表 | **开** | 无需配置 |
| `mutating` 实例操作 | 启停实例 / 发消息 | **关** | 加入 `allowed` 才放行 |
| `config` 改配置 | 增删改接入点 | **关** | 加入 `allowed` 才放行 |

再加一个 `allowWithConfirm`：
- `false` = 授权了就直接执行
- `true` = 授权了，但每次调用都标记 `needsConfirm`，由上层做二次确认

**MCP 服务本身默认关闭**。这是「AI 能操控本机机器人」的入口，
即便有 token + 回环，也不该随产品附送就开。

拒绝时的表达：用 `result.isError = true` + 中文原因（告诉 AI 该让用户去开哪个权限），
**不是**协议层 error。

## 四、安全设计

| 风险 | 处理 |
|---|---|
| 局域网被连 | **只监听 127.0.0.1**，不绑 0.0.0.0 |
| 同机其他进程 | **Bearer token**（32 字节随机，64 位十六进制），常量时间比较防时序侧信道 |
| 跨站 / DNS rebinding | **Origin 白名单**：非 loopback 主机名的 Origin 一律 403 |
| 凭据泄漏 | 审计落盘前**二次脱敏**（`token` / `password` / `secret` / `*key` → `***`） |
| 审计丢失 | 同步写（`appendFileSync`），进程被杀也不丢最后一条 |

## 五、审计落盘

- 路径：`<userData>/mcp-audit/mcp-audit-YYYY-MM-DD.jsonl`
- 格式：一行一条 JSONL，追加写，按天切分
- 内容：工具名 / 授权级别 / 参数（已脱敏）/ 是否放行 / 是否需确认 / 结果摘要 / 耗时 / 来源（stdio|http）
- 滚动：单文件超 8MB 自动换序号文件
- 失败策略：**审计写失败不能把业务操作带崩**，吞掉异常

## 六、两种传输形态

### 6.1 HTTP（推荐）

```
POST http://127.0.0.1:17570/mcp
Authorization: Bearer <token>
Content-Type: application/json
Accept: application/json, text/event-stream
```

### 6.2 stdio

客户端拉起子进程，stdin/stdout 走 JSON-RPC。

**Windows 上的坑（实测踩过）**：打包后的 exe 是 **GUI 子系统**（PE Subsystem = 2），
这种程序**没有可用的 stdout**。直接 `exe --mcp-stdio` 能起进程、stderr 有日志，
但 stdout 永远没响应。

可行解：让 exe 退回 **Electron 的 node 模式** —— `ELECTRON_RUN_AS_NODE=1`
+ 指向 asar 内的 `dist/main/mcp-stdio.js`。这样 stdout 恢复，
而且用户**不需要另外装 Node**：

```json
{
  "command": "C:\\...\\SnowCatQQ Desktop.exe",
  "args": ["C:\\...\\resources\\app.asar\\dist\\main\\mcp-stdio.js"],
  "env": { "ELECTRON_RUN_AS_NODE": "1" }
}
```

为支持这一点，`config.ts` / `chat.ts` 把 electron 的依赖改成了**惰性 require**，
这样业务模块在纯 node 环境下也能加载（`initConfig` 新增可选 `userDataDir` 参数）。

## 七、工具集（R1 基座 12 个）

| 工具 | 级别 | 说明 |
|---|---|---|
| `list_bots` | 只读 | 列出实例（QQ 号、状态、端口） |
| `bot_status` | 只读 | 单实例详情（进程、目录、日志尾部） |
| `bot_log` | 只读 | 日志尾部（1~500 行） |
| `runtime_health` | 只读 | 运行时健康体检 |
| `list_endpoints` | 只读 | OneBot 接入点及启用状态 |
| `quick_login_list` | 只读 | 可用的快速登录账号 |
| `list_conversations` | 只读 | 会话列表 |
| `start_bot` | 操作 | 启动实例 |
| `stop_bot` | 操作 | 停止实例 |
| `send_message` | 操作 | 发消息 |
| `toggle_endpoint` | 配置 | 启停接入点 |
| `delete_endpoint` | 配置 | 删除接入点 |

**设计原则：复用，不重写**。每个工具都只是把已有的主进程能力包一层 MCP schema
（`start_bot` → 直接调 `bots.startBot(id)`），保证行为与 UI 完全一致。

## 八、验证

| 脚本 | 项数 | 内容 |
|---|---|---|
| `scripts/audit-p2-16-mcp.mjs` | 86 | 协议内核：握手 / 版本协商 / 错误码 / 授权判定 / 脱敏 / 审计落盘 / HTTP 鉴权与 Origin / 工具集结构 |
| `scripts/real-p2-16-mcp-check.mjs` | 24 | **真机**：启动打包应用 → 真实 MCP 客户端流程 → 审计落盘 → 鉴权边界 |
| `scripts/real-p2-16-mcp-stdio-check.mjs` | 11 | **真机**：Electron node 模式拉起 → 握手 → 工具调用 → 退出 |

自动化断言总数：**1521 PASS / 0 FAIL**。

## 九、设置页

新增「设置 → AI 调用」页：
- 启用开关 / 服务状态 / 端点地址
- 授权级别三个开关 + 「每次操作需确认」
- Bearer token 显示 / 复制 / 重新生成
- 导出客户端配置（http 与 stdio 两种形态）
- 调用审计列表 + 清空

## 十、遗留与下一步

- **R2 工具集覆盖全功能**：补齐 SnowCat 独门动作（**前置：裁决 C1 的 56 项权威清单仍缺**）
- **R3 体验对标审计**
- stdio 形态目前只验证了「协议可用」，未在真实 Claude Desktop 里点一次
- `runtime_health` 等工具在 stdio 形态下依赖各模块的初始化路径，已在 `mcp-stdio.ts` 里
  显式 `initConfig` / `initBots` / `initChat`，但**没有 UI 那种完整环境**，
  个别诊断结果可能与 UI 面板有出入
