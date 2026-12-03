# SnowCatQQ Desktop 对标 NapCatQQ-Desktop 功能补齐计划书

> 🔴 **最高裁决（2026-12-02）**：产品正式定位为 **SnowCatQQ Desktop**，SnowCat 主打 + NapCat/SnowLuma 兼容补充；目标是对标 NapCatQQ Desktop 的操作体验，并允许 AI 全功能调用操作。**此前"只做通用底座、不绑定 SnowCat"的定位作废**（该表述仅保留"去硬编码绑定"的工程约束）。
> 完整裁决与四支柱见 **`docs/产品定位裁决-2026-12-02.md`**（动手前必读）。R0~R3 为新一轮节点。

> 本文件是**唯一权威的进度追踪文档**。任何一期做完，都必须更新本文的「进度标记」小节，并新增/更新对应的分期详细文档。
> 接手原则：**只看「产品定位裁决」+ 本文件进度标记 + 对应分期的 `<期号>-*.md` 详细文档**，就能知道做到哪、下一步做什么、关键文件在哪。

- 创建时间：2026-11-26 ｜ 定位裁决更新：2026-12-02
- 项目源码根：`C:/Users/zp/WorkBuddy/2026-11-24-20-01-20/snowcat-shell`
- 交付产物：`Q:\机器人\NapCat-Base-win-x64\resources\app.asar`（打包产物，源码改动后需重新打包；R0 改名后产物路径待定）

---

## 一、目标（为什么做这件事）

NapCatQQ-Desktop 已是一个完整的「QQ 机器人桌面工作台」，我们的 SnowCatQQ Desktop 已在这条路上走了很远，
但在四大差异化能力上有缺口。目标：**补齐这些能力，使本项目功能覆盖 NapCatQQ-Desktop 全部功能**。

## 二、差距总览（对标结论）

| 能力域 | NapCatQQ-Desktop 有 | 我们现状 | 补齐分期 |
|---|---|---|---|
| Bot 部署管理（本机/远端/Docker） | ✅ 完整 | ✅ 已强（含"停止不误杀QQ"） | 无需 |
| 组件安装/更新（断流换源） | ✅ | ✅ 已强（含回滚、三级来源） | 无需 |
| 运行监控/掉线通知 | ✅ | ✅ 已有 | 无需 |
| OneBot 接入点配置 | ✅ | ✅ 已强（直读配置文件） | 无需 |
| WebUI 内嵌 + 2FA | ✅ | ✅ 已有 | 无需 |
| **内嵌终端**（本机/远端/Bot） | ✅ | ✅ 已有（P0 交付，纯 Node spawn 管道） | P0 ✅ |
| **OneBot 调试台**（查接口/填参/看回包/事件流） | ✅ | ✅ 已有（P0 交付，16 Action + 统一 SSE 层） | P0 ✅ |
| **聊天工作台**（收发/群文件/撤回/合并转发/搜索） | ✅ | ✅ 已有（P1 交付，JSONL 存储 + SSE 实时） | P1 ✅ |
| 应用端框架实例管理 + 一键对接 | ✅ | ⚠️ 仅注册表 | P2-1 |
| 原生截图（区域/标注/长截图） | ✅ | ❌ 无 | P2-2 |
| 应用内更新 | ✅ | ⚠️ 手动 | P2-3 |
| **组件安装 + QQ 版本兼容矩阵** | ✅（NapCat 有 GitHub 源；SnowCat/SnowLuma 无自动源） | ⚠️ 仅本地包目录 | **P2-0** |

## 三、分期与节点清单

### P0 —— 调试运维补齐（内嵌终端 + OneBot 调试台）

| 节点 | 内容 | 状态 |
|---|---|---|
| P0-1 | 计划书 + 依赖接入（@xterm/xterm + addon-fit，放弃 node-pty） | ✅ 完成 |
| P0-2 | 主进程终端模块 `terminal.ts`（spawn 管道 + 多会话管理） | ✅ 完成 |
| P0-3 | IPC + preload + types 三件套（terminal:*/onebot:* 通道） | ✅ 完成 |
| P0-4 | 渲染层 `TerminalPage`（xterm.js 挂载 + 多标签） | ✅ 完成 |
| P0-5 | OneBot 调试台：`debug-console.ts`（HTTP 转发 + SSE 事件流） | ✅ 完成 |
| P0-6 | 渲染层 `DebugConsolePage`（选接口→填参→看回包 + 事件流） | ✅ 完成 |
| P0-7 | 侧栏导航接入 + 审计脚本 + 三绿验证 + asar 打包 | ✅ 完成 |

### P1 —— 聊天工作台（✅ 已交付）

| 节点 | 内容 | 状态 |
|---|---|---|
| P1-A | 计划书节点细化 + `types.ts` 聊天类型契约（ShellApi） | ✅ 完成 |
| P1-B | 纯逻辑层 `chat-normalize.ts` + `chat-store.ts`（零 electron 依赖，可审计） | ✅ 完成 |
| P1-C | 编排层 `chat.ts` + IPC/preload 接通（复用 P0 的 onebotCall / 统一 SSE 层） | ✅ 完成 |
| P1-D | 聊天 UI `ChatPage.tsx` + 导航/图标/样式 | ✅ 完成 |
| P1-E | 审计脚本 `audit-chat.mjs` + 三绿验证 + 三轮 QA 复验 | ✅ 完成 |
| P1-F | asar 打包 + 计划书/交接文档/工作日志 | ✅ 完成 |

**关键技术决策（记录，防止接手者踩坑）**：
- **消息存储放弃 SQLite**：`better-sqlite3` / `sqlite3` 都是原生模块，会重演 P0 里 `node-pty` 的 `reg.exe` 编译拦截（沙箱黑名单）与 Electron ABI rebuild 双重坑。改用**零依赖 JSON Lines 追加日志**：`<userData>/chat/<botDir>/<convKey>.jsonl`，按 `id` 去重，纯 Node fs，可审计、易备份、易迁移。`recalled` 为粘性字段，撤回不会被重复事件/历史补拉复活。
- **action 与 event 彻底解耦**（最重要）：action（`get_group_list`/`get_friend_list`/`get_*_msg_history`/`send_msg`/`delete_msg`/`get_forward_msg`）走 `onebotCall` → `network.httpServers`；实时事件走 `onebot-sse.subscribeSse` → `network.httpSseServers`（**独立 host/port/token**）。`callData()` 委托纯函数 `parseActionResponse()`，返回**已剥层的 data 段**（标准形态是裸数组），业务失败透传内核 `wording`。绝不能用 action 端口 `/events` 收事件。
- **实时消息**：统一 SSE 层多路径探测（`/_events`、`/events`、`/api/_events`、`/`）、generation 竞态防护、带退避重连、`StringDecoder` 防中文截断、多 `data:` 行按 SSE 规范空行 flush + 40ms 兜底。
- **图片/语音等富媒体**：先做 CQ 码文本化展示（`[图片]` `[语音]`），不做真实资源下载/渲染，作为 P1 已知限制，留待后续。

### P1.5 —— 配置页重构（✅ 已落地并补齐审计，2026-11-28 校正）

P1 交付后追加的 4 轮迭代，**已在源码与 Q 盘产物中落地**，此前未进文档、未进审计。

| 轮次 | 时间 | 内容 | 状态 |
|---|---|---|---|
| P1.5-1 | 11-27 17:30 | 侧栏收敛（4+2）+ 整页 Bot 配置（`bot-config` 路由）+ 实例工具菜单 | ✅ |
| P1.5-2 | 11-27 18:13 | 对齐 NapCatQQ-Desktop 配置页（连接 tab 接入点 CRUD / 弹窗两列 / 高级分组） | ✅ |
| P1.5-3 | 11-27 19:27 | 去重复 + QQ 号「登录读取·已锁定」（新增 `botLoginInfo` 主进程能力） | ✅ |
| P1.5-4 | 11-27 21:42 | 删除侧栏底部横向滚动条（noscroll） | ✅ |
| P1.5-5 | 11-28 | **补审计**：`scripts/audit-p15-botconfig.mjs`（A~E 段 49 项断言）+ 接入 `npm test` | ✅ |

> 详见 `docs/P1.5-配置页重构.md`。

### P2 —— 组件安装 + 应用端对接 + 截图 + 应用内更新

| 节点 | 内容 | 状态 |
|---|---|---|
| **P2-0** | **组件安装 + QQ 版本兼容矩阵**（SnowCat/SnowLuma 自动源、QQ 版本锁定与兼容表、一键解包部署、启动健康检查） | ✅ 已交付（兼容矩阵 + 运行时健康诊断 + 一键补齐接入点 + SnowCat 源码包源 + QQ 便携化，全节点落地并真机验证，见 `docs/P2.0-组件安装与版本兼容矩阵.md`） |
| **P2-1** | 应用端框架实例管理 + 一键对接 | ✅ 已交付（框架注册表 + 检测 + 一键对接 + **实例新建/导入/启停/日志**，真机用真实 NoneBot2 验证，见 `docs/P2.1-应用端框架对接.md`） |
| P2-2 | 原生截图（desktopCapturer + 区域标注 + 长截图） | ✅ 已交付（整张 / 区域框选 + 8 种标注 + 长截图自动去重拼接 + 撤销重做，真机端到端验证，见 `docs/P2.2-原生截图.md`） |
| **P2-4** | **聊天附件通道 + 截图并入聊天**（发图 / 发文件 / 拖拽粘贴 / 全局快捷键截图进聊天） | ✅ 已交付（真实内核验证发图与发文件，见 `docs/P2.4-聊天附件与截图并入聊天.md`） |
| P2-3 | 应用内更新 | ✅ 已交付（检查 → 下载 → sha256 校验 → 备份 → 替换 app.asar → 重启，见 docs/P2.3-应用内更新.md） |
| **P2-5** | **聊天媒体（图片/语音）+ 发送失败重试** | ✅ 已交付（真实内核验证，见 docs/P2.5-聊天媒体与发送重试.md） |
| **P2-6** | **群文件**（浏览 / 上传 / 下载 / 新建目录 / 重命名 / 删除） | ✅ 已交付（真实内核读到 33 项，见 `docs/P2.6-群文件.md`） |
| **P2-7** | **未读计数 + 后台接收**（关掉窗口也能收消息；标题栏/托盘/会话列表显示未读） | ✅ 已交付（mock SSE 全链路验证，见 `docs/P2.7-未读与后台接收.md`） |
| **P2-8** | **防撤回**（撤回后保留本地已收到的原文） | ✅ 已交付（mock SSE 行为验证，见 `docs/P2.8-防撤回.md`） |
| **P2-9** | **远端 Docker 部署 + 跨机端口转发**（compose 部署 / SSH 隧道把远端口映射到本机） | ✅ 已交付（真实 docker compose 解析校验，见 `docs/P2.9-远端Docker与端口转发.md`） |
| **P2-10** | **远端常驻监控（简化版 ncd-watch）**（远端脚本常驻探活 + 掉线 webhook 告警 + 桌面端在场抑制） | ✅ 已交付（真实 bash 跑通脚本，见 `docs/P2.10-远端常驻监控.md`） |
| **P2-11** | **远端 Bot 实时状态并入状态面板**（概览页本机 + 远端统一列表 + 新鲜度标注 + 一键重采） | ✅ 已交付（真实 SSH 服务器端到端验证，见 `docs/P2.11-远端状态并入状态面板.md`） |
| **P2-12** | **配置包导出 / 导入**（Bot 档案 / 远端档案 / OneBot 接入点 / 框架实例 打包成 ZIP，导入前预览冲突） | ✅ 已交付（真实 7-Zip 校验包格式，见 `docs/P2.12-配置包导出导入.md`） |
| **P2-13** | **远端 WebUI 账号态探活**（进程活着 ≠ QQ 在线；额外探内核登录态，账号被踢下线能发现） | ✅ 已交付（真实 bash + 真实 HTTP 服务全链路验证，见 `docs/P2.13-远端WebUI账号态探活.md`） |
| **P2-14** | **远端 Bot 逐个操作入口**（概览页直接启停远端 Bot，不用再跑到远端页） | ✅ 已交付（真实 SSH 服务器上真启停验证，见 `docs/P2.14-远端Bot逐个操作入口.md`） |
| **P2-15** | **配置包补两项**（前端偏好 localStorage + 框架侧连接配置） | ✅ 已交付（真实 NoneBot2 / AstrBot 项目往返验证，见 `docs/P2.15-配置包补两项.md`） |

### R —— 新一轮（产品定位裁决 2026-12-02）

> 完整裁决与四支柱见 **docs/产品定位裁决-2026-12-02.md**（最高优先级，动手前必读）。

| 节点 | 内容 | 状态 |
|---|---|---|
| **R0** | **产品改名 SnowCatQQ Desktop**（品牌 / 包名 / 产物目录 / Release 资产名 / User-Agent / 文档标题）+ 用户数据目录迁移 + 裁决固化 | ✅ 已交付（见 docs/R0-产品改名.md） |
| **R1** | **AI 调用基座**：MCP Server + 分级授权（只读默认开 / 实例操作需确认 / 改配置显式授权）+ 操作审计落盘 | ✅ 已 |
| **R2** | **AI 工具集覆盖全功能**：状态 / 日志 / 体检 / 接入点 + 启停 / 切端 / 登录入口 + OneBot 动作（扩 SnowCat 独门动作集）+ 配置读写 | ⬜ 待做 |
| **R3** | **体验对标审计**：按 docs/reference/napcat-desktop-features.md / ux-spec-v2.md / isual-spec-v2.md 逐项对比，产出差距清单并修 | ⬜ 待做 |



#### R3 子节点清单

- [x] R3-1 A 类：WebUI 14 路由白名单逐项比对 —— 完全一致，无缺无多
- [x] R3-2 B 类：20 项桌面壳原生能力逐项核对（✅ 13 / ⚠️ 3 / ❌ 4）
- [x] R3-3 交互规范核对（状态簇 4 格 / 自动发现非全屏 loading / 凭据不进界面 / 工具条顺序等）
- [x] R3-4 视觉规范机械核对脚本 `scripts/audit-p2-17-visual-spec.mjs`（门禁 9 项 + 已知差距 14 项）
- [x] R3-5 产出差距清单 G-1 ~ G-11（见 `docs/R3-体验对标审计.md`）
- [x] G-9 **MSI 安装包**：干净生产目录 + WiX v3 打包链（heat→candle→light）；开始菜单 / 桌面快捷方式、HKLM 注册表项、Program Files 安装、卸载器；卸载前用「关应用」自定义动作释放文件；用户数据保留；`InstalledByMsi` 标记隔离应用内自更新。含版本号治理（package.json 1.5.0 → 1.14.0）。见 `docs/G9-MSI安装包.md`
- [x] G-7 **原生应用菜单**：编辑 / 视图 / 窗口 / 帮助四组，features 证据里的 role 逐项对上（Maximize 用 role window —— Electron 无 maximize role；HideOthers / ShowAll / Services 是 macOS 专属不做）；无边框窗口下用 menu.popup() 弹出，accelerator 仍全局生效。顺带修掉四处用户可见旧品牌名。见 `docs/G7-原生菜单.md`
- [x] R3-6 **已裁决**：**A1 维持现状**（visual-spec-v2 逐条剥离，不整份归档）+ **B1 保留侧栏并在 WebUI 工具条补 14 页快捷入口**。裁决文档 `docs/R3-方向冲突裁决-建议方.md`，落地见 `docs/R3-裁决落地.md`
- [x] R2 **AI 工具集覆盖全功能**：OneBot 动作五工具（actions / action_schema / query / call / coverage），工具总数 12 → 17；**动作基线已从真实内核取到**（`/api/Debug/schemas` 实测 198 个：v11 86 / 独门 112），**动作层面缺口闭合**；剩余缺口只有「参数说明」。见 `docs/R2-工具集覆盖.md` / `docs/R2-独门动作接入.md`
- [x] G-4 **首次启动引导 + 协议同意**：协议（许可与免责 / 下游禁商用声明）与引导（5 步）分开；协议版本变化要重新同意；设置页可查同意状态与重新打开引导。见 `docs/G4-首次启动引导.md`
- [x] G-3 **离线自动重启计划**：掉线后按延迟自动拉起实例，连续次数达上限则停止并通知；含宽限期、成功清零、绝对兜底上限。见 `docs/G3-离线自动重启.md`
- [x] G-2 **本地掉线通知**：双层边沿（账号态主信号 + 进程层回退）+ 冷启动不告警 + 防抖；桌面通知与 webhook 双出口；设置页新增「掉线监控」页。见 `docs/G2-本地掉线通知.md`
- [x] G-1 **凭据加密存储**（P0 安全缺口）：WebUI token / 接入点 token / MCP token 改用 Electron safeStorage（Windows DPAPI）加密落盘；含老配置明文迁移、幂等、备份链、降级与坏密文处理；设置页新增「凭据」页。见 `docs/G1-凭据加密.md`

#### R1 子节点清单

- [x] R1-1 MCP 协议内核（JSON-RPC 2.0 / initialize / notifications/initialized / ping / tools/list / tools/call / 版本协商 2024-11-05 · 2025-06-18 · 2025-11-25）
- [x] R1-2 分级授权（readonly 默认开 / mutating 需确认 / config 需显式授权 / MCP 服务默认关）
- [x] R1-3 操作审计落盘（JSONL 按天切分 / 参数二次脱敏 / 同步写不丢 / 滚动上限 8MB）
- [x] R1-4 HTTP 传输（POST /mcp / 仅回环 / Bearer + 常量时间比较 / Origin 白名单挡跨站）
- [x] R1-5 stdio 传输（Electron node 模式绕开 GUI 子系统无 stdout 的限制；config.ts / chat.ts 的 electron 依赖改惰性）
- [x] R1-6 工具集基座 12 个（复用既有主进程能力，不重写）
- [x] R1-7 设置页「AI 调用」（开关 / 授权级别 / token / 导出配置 / 审计列表）
- [x] R1-8 验证（审计 86 项 + HTTP 真机 24 项 + stdio 真机 11 项；自动化总数 1521 PASS）
#### R0 子节点清单

- [x] R0-1 package.json 
ame / description → snowcatqq-desktop / SnowCatQQ Desktop
- [x] R0-2 UI 品牌名（标题栏 / 侧栏 / 托盘 tooltip / 关于页 / 终端 banner / 窗口标题）
- [x] R0-3 User-Agent → SnowCatQQ-Desktop（组件源 / 更新源 / QQ 镜像 / 群文件下载）
- [x] R0-4 产物目录搬移 Q:\机器人\NapCat-Base-win-x64 → Q:\机器人\SnowCatQQ-Desktop-win-x64（含 exe 改名）
- [x] R0-5 Release 资产名 → snowcatqq-desktop-win-x64.asar；GitHub 仓库改名 → SupaBase-023/snowcatqq-desktop
- [x] R0-6 **用户数据目录迁移** %APPDATA%\napcat-base → %APPDATA%\snowcatqq-desktop（复制式，旧目录保留作备份）
- [x] R0-7 清理 updates/ 更新测试残留（其中一个被系统进程占用无法删除，已移出 git 索引并忽略）
- [x] R0-8 裁决固化（README 头部改写 / roadmap 补 R 系列节点表 / 本文件）

> **保持不变的标识（故意的）**：
apcat-base.pid（远端运行时契约，改了会让已部署的远端全失效）、
> utostart.ts 的注册表项名 NapCatBase（改了会留下重复的开机自启项）、
> pp-frameworks.ts 的平台 id 
apcat-base（改了会在框架里新建重复平台）。

#### P2-15 子节点清单

- [x] P2-15-1 前端偏好白名单与脱敏（`nb.` 前缀 + 凭据类键排除 + url 里 access_token 遮蔽）
- [x] P2-15-2 框架侧连接配置的收集与导入（复用 `readCurrentConnection` / `applyConnectionToFramework`）
- [x] P2-15-3 localStorage 读写独立成 `src/main/frontend-prefs.ts`（`config-transfer.ts` 保持零 electron 依赖）
- [x] P2-15-4 冲突检测扩展（框架连接进主冲突列表；前端偏好冲突只提示不阻止）
- [x] P2-15-5 契约接线（types / ipc / 设置页 UI 显示新内容）
- [x] P2-15-6 审计 `scripts/audit-p215-bundle-extra.mjs`（A~F 段 56 项）+ 接入 `npm test`
- [x] P2-15-7 真机验证 `scripts/real-p215-bundle-extra-check.mjs`（真实 NoneBot2 / AstrBot 项目完整往返 43 项）

#### P2-14 子节点清单

- [x] P2-14-1 行模型带操作标识 `profileId` / `dir`（`src/shared/bot-status-view.ts`）
- [x] P2-14-2 概览页远端行加启动 / 停止 / 重启按钮 + busy 态 + 操作后重采状态
- [x] P2-14-3 密码认证的远端弹窗问密码（不落盘，只用于本次调用）
- [x] P2-14-4 修底座缺陷：`runStart` 执行 start.sh 时关 stdin（否则后台进程持有 SSH 通道卡到超时）
- [x] P2-14-5 审计 `scripts/audit-p214-remote-ops.mjs`（A~D 段 42 项）+ 接入 `npm test`
- [x] P2-14-6 真机验证 `scripts/real-p214-remote-ops-check.mjs`（真实 SSH 服务器上真启停，23 项）

#### P2-13 子节点清单

- [x] P2-13-1 脚本加账号层 `webui_probe()`（auth/login → CheckLoginStatus → GetQQLoginInfo，判定顺序对齐上游）
- [x] P2-13-2 凭据跨轮复用（50 分钟窗口 + 65 秒登录退避 + 401 丢凭据）—— 避免撞上游登录限流
- [x] P2-13-3 双层边沿（有凭据时账号态为主信号；进程层不冒充在线；冷启动不误报）
- [x] P2-13-4 契约接线（types / ipc / preload）+ 远端页安装弹窗与状态芯片
- [x] P2-13-5 审计 `scripts/audit-p213-webui-login.mjs`（A~E 段 63 项）+ 接入 `npm test`
- [x] P2-13-6 真机验证 `scripts/real-p213-webui-login-check.mjs`（真实 bash 跑真脚本 + 真实 HTTP 模拟 WebUI，37 项）

#### P2-12 子节点清单

- [x] P2-12-1 ZIP 读写扩展 `src/main/zip.ts`（`buildZip` / `readZipEntries` / `crc32` / Zip-Slip 防护；原有的解包接口不变）
- [x] P2-12-2 纯逻辑层 `src/main/config-bundle.ts`（脱敏 / 收集 / 冲突检测四类 / 策略决策 / 接入点合并算法）
- [x] P2-12-3 编排层 `src/main/config-transfer.ts`（导出写盘 / 只读预览 / 执行导入 + 备份）
- [x] P2-12-4 三个存储模块加按记录导入（`importBots` / `importRemotes` / `importAppFrameworkInstances`，保留原 id、清 pid、保留主机指纹）
- [x] P2-12-5 契约接线（types / ipc / preload / main 注入 userData）
- [x] P2-12-6 设置页「数据」页 UI：导出 / 选择并预览 / 冲突策略（跳过·覆盖·改名）/ 执行导入 + 逐条结果说明
- [x] P2-12-7 审计 `scripts/audit-p212-config-bundle.mjs`（A~E 段 81 项，含「不造残缺内核配置」边界）+ 接入 `npm test`
- [x] P2-12-8 真机验证 `scripts/real-p212-config-bundle-check.mjs`（真实 7-Zip 解包 + CRC 校验 + 字节级搜 token + 完整往返 52 项）

#### P2-11 子节点清单

- [x] P2-11-1 采集模块 `src/main/remote-status.ts`（15s 慢轮询 + 缓存 + 串行采集，只轮询密钥认证的档案）
- [x] P2-11-2 统一行模型 `src/shared/bot-status-view.ts`（本机 + 远端 → 行列表 / 年龄格式化 / 汇总计数 / 过期阈值单一来源）
- [x] P2-11-3 契约接线（types / status 快照 / ipc / preload / main 启动停止）
- [x] P2-11-4 概览页「Bot 运行状态」卡片（统一列表 + 未读计数 + 刷新按钮 + 过期标注）
- [x] P2-11-5 审计 `scripts/audit-p211-remote-status.mjs`（A~C 段 61 项，含「不谎报停止」边界）+ 接入 `npm test`
- [x] P2-11-6 真机验证 `scripts/real-p211-remote-status.mjs`（真实 ssh2 Server：握手 / 认证 / exec / 解析 / 掉线后不谎报）

#### P2-1 子节点清单

- [x] P2-1-1 框架注册表 + 实例检测 `src/main/app-frameworks.ts`（7 个框架 + 环境体检）
- [x] P2-1-2 一键对接编排 `src/main/app-framework-connect.ts`（内核侧接入点 + 框架侧配置一次做完）
- [x] P2-1-3 真实 NoneBot2 验证对接（假内核 WS server → nonebot 真的连上了）
- [x] P2-1-4 **实例管理** `src/main/app-framework-instances.ts`（新建 / 导入 / 启停 / 日志 / 移除）
- [x] P2-1-5 实例管理 UI（组件页「框架实例管理」卡片）
- [x] P2-1-6 审计 `scripts/audit-p21-instances.mjs`（A~F 段 51 项，含真起真停真进程）+ 接入 `npm test`
- [x] P2-1-7 真机验证 `scripts/real-afw-instance-check.mjs`（真实 NoneBot2 导入→启动→看日志→停止→移除）

#### P2-2 子节点清单

- [x] P2-2-1 主进程模块 `src/main/screenshot.ts`（源列表 / 原始像素抓取 / 保存 / 覆盖层与工具条窗口 / 指令路由）
- [x] P2-2-2 纯逻辑层 `src/shared/capture-stitch.ts`（行签名 / 重叠检测 / 拼接高度）
- [x] P2-2-3 覆盖层 UI（框选 + 矩形/箭头/文字标注）+ 工具条
- [x] P2-2-4 截图页（源卡片 + 已保存列表）+ 路由/侧栏/图标接线
- [x] P2-2-5 审计 `scripts/audit-p22-capture.mjs`（A~E 段 45 项）+ 接入 `npm test`
- [x] P2-2-6 真机验证 `scripts/real-capture-check.cjs`（真抓屏、真拖框、真保存、真拼接）

#### P2-0 子节点清单

- [x] P2-0-1 兼容矩阵数据层 `src/main/compat-matrix.ts`（QQ 版本探测 + 三档判定 + 可执行动作）
- [x] P2-0-2 运行时健康诊断 `src/main/runtime-health.ts`（10 项检查，含依赖自解析与真实端口探测）
- [x] P2-0-3 编排层 + IPC/契约（`diagnostics.ts`、`types.ts`、`ipc.ts`、`preload/index.ts`）
- [x] P2-0-4 组件页 UI（兼容矩阵卡片 + 体检结果展开）
- [x] P2-0-5 审计 `scripts/audit-p20-compat.mjs`（A~H 段，含真机体检段）+ 接入 `npm test`
- [x] P2-0-6 一键补齐 HTTP action / SSE 接入点 + 重启/启动该 Bot（**已在真机验证：action 三个接口全 200、SSE 收到真实事件帧**）
- [x] P2-0-7 SnowCat 源码包源（GitHub zipball / 按文件取 + 自动降级；真机端到端字节一致，见 `docs/P2.0-…#十一`）
- [x] P2-0-8 QQ 便携化一键脚本（解包官方安装包 → 便携目录；真机：winget 下官方包 → 7z 解包 → 1975 文件 / 1186 MB，版本 9.9.37-54395）
- [x] P2-0-9 应用内 `download()` 断点续传 + 6 次重试 + 下载缓存（`userData/component-cache/`）
- [x] P2-0-10 便携目录收编：`Q:\机器人\bot\SnowCat.Portable\SnowCat.9.9.37-54395-portable`（同分区 rename，不重拷）

> 真机已确认的问题：`onebot11_2129440169.json` 里**没有 HTTP action 接入点**（聊天工作台与调试台不可用）、
> **没有 SSE 接入点**（实时消息收不到）——P2-0-6 就是修这个。

---

## 四、进度标记（接手必读）

**当前进度：P0 ✅ 已交付；P1 ✅ 已交付；P1.5 ✅ 四轮配置页重构已落地并补齐审计（2026-11-28 校正）；P2-0 ✅ 已交付（8 个子节点全部落地并真机验证）；P2-1 ✅ 已交付（框架注册表 + 检测 + 一键对接 + 实例新建/导入/启停/日志，真实 NoneBot2 全链路验证通过）；P2-2 ✅ 已交付（原生截图：整张 / 区域框选 + 8 种标注 + 长截图自动去重拼接 + 撤销重做，真实 Electron 端到端验证通过）；P2-3 ✅ 已交付（应用内更新：检查 → 下载 → sha256 校验 → 备份 → 替换 → 重启，对真实 GitHub Release 全链路跑通）；P2-4 ✅ 已交付（聊天附件通道：发图 / 发文件 / 拖拽粘贴 / 收到图片渲染 + `Ctrl+Alt+S` 全局截图并入聊天，真实内核验证发图与发文件通过）；P2-5 ✅ 已交付（聊天媒体 + 发送失败重试）；P2-6 ✅ 已交付（群文件）；P2-7 ✅ 已交付（未读 + 后台接收）；P2-8 ✅ 已交付（防撤回）；P2-9 ✅ 已交付（远端 Docker 部署 + 跨机端口转发）；P2-10 ✅ 已交付（远端常驻监控 ncd-watch 简化版）；P2-11 ✅ 已交付（远端 Bot 实时状态并入状态面板：概览页本机 + 远端统一列表 + 新鲜度标注，真实 SSH 服务器端到端验证通过）；P2-12 ✅ 已交付（配置包导出 / 导入：四类配置打包成 ZIP、机密清空并如实标注、导入前预览冲突 + 三种策略，真实 7-Zip 校验包格式通过）；P2-13 ✅ 已交付（远端 WebUI 账号态探活：进程活着不再冒充 QQ 在线，账号被踢下线能发现，真实 bash + 真实 HTTP 服务全链路验证）；P2-14 ✅ 已交付（远端 Bot 逐个操作入口：概览页直接启停远端 Bot，真实 SSH 服务器上真启停验证）；P2-15 ✅ 已交付（配置包补两项：前端偏好 localStorage + 框架侧连接配置，真实 NoneBot2 / AstrBot 项目往返验证）。**
>
> **P2 主线至此全部完成。**
>
> **R 系列（新一轮，由 docs/产品定位裁决-2026-12-02.md 裁决）**：
> R0 产品改名 SnowCatQQ Desktop ✅ → R1 MCP 基座 + 分级授权 ✅ → R2 工具集全覆盖 ⬜ → R3 体验对标审计 ✅（差距清单已出，两处方向冲突待裁决）

> ⚠️ **许可变更（2026-11-30）**：本项目 `LICENSE` 已由 MIT 改为 **GPL-3.0**。
> 原因：对标对象 NapCatQQ-Desktop 的真实许可证就是 GPL-3.0（此前「无 LICENSE / 保留所有权利」的记录是误判，
> 源于 GitHub 仓库被清空；源码可从 `gitcode.com/gh_mirrors/na/NapCatQQ-Desktop` 获取）。
> SnowCat / NapCat 产物是「Limited Redistribution License」（**禁商用**）——继续只做「下载到用户自己的机器」，
> 绝不打进本项目安装包。
> 若在此处看到某期「进行中」但下方勾选未推进，说明会话中断：直接看「三、分期与节点清单」对应分期的表，从第一个 🔄/⬜ 节点继续，不必重读源码。

### ⚠️ 2026-11-28 文档现实校正（重要）

接手时实测发现：本文此前记录的「P1 已交付」产物元数据**已被后续 4 轮迭代覆盖**，属于过时数据。现役交付物为：

| 项 | 现役值（2026-12-02 实测，R1 打包后） | 旧文档值（已作废） |
|---|---|---|
| 路径 | `Q:\机器人\SnowCatQQ-Desktop-win-x64\resources\app.asar` | 同 |
| 大小 | **11,550,664 B**（R1 打包后） | 7,361,555 B |
| SHA256 | `D19787BD2EF0A568066BA639CF07CE6588159A6BA206BDAAC7E7AC3B277F8900` | `c63e6cf3…b9874` |
| 渲染入口 | `index-rivM-m5n.js` | `index-CVYB7LV5.js` |

> 历史：R1 打包前的现役产物是 11,438,660 B / sha `BF3205F3…ED6E9`，
> 已备份为 `app.asar.bak-R1-20261202`（旧目录 `Q:\机器人\SnowCatQQ-Desktop-win-x64`）。
> 历史：R0 打包前的现役产物是 11,431,351 B / sha `B623B7F3…304C0`，
> 已备份为 `app.asar.bak-P2.15-20261201`（旧目录 `Q:\机器人\NapCat-Base-win-x64`）。
> 历史：P2.15 打包前的现役产物是 11,403,284 B / sha `A0B71740…8C15`，
> 已备份为 `app.asar.bak-P2.15-20261201`。备份链未覆盖任何历史备份。
> 历史：P2.14 打包前的现役产物是 11,400,861 B / sha `C7652D9C…83A6`，
> 已备份为 `app.asar.bak-P2.14-20261201`。备份链未覆盖任何历史备份。
> 历史：P2.13 打包前的现役产物是 11,384,114 B / sha `FD2BCECE…F5F1`，
> 已备份为 `app.asar.bak-P2.13-20261201`。备份链未覆盖任何历史备份。
> 历史：P2.12 打包前的现役产物是 11,307,518 B / sha `0FBDABAC…DF0AF1D`，
> 已备份为 `app.asar.bak-P2.12-20261201`。备份链未覆盖任何历史备份。
> 历史：P2.11 打包前的现役产物是 11,278,515 B / sha `B6C0B586…F58FB0F`，
> 已备份为 `app.asar.bak-P2.11-20261201`。备份链未覆盖任何历史备份。
> 历史：P2.9b 打包前的现役产物是 11,184,207 B / sha `5AF7E0A2…FAA0`，
> 已备份为 `app.asar.bak-P2.9b-20261130`。备份链未覆盖任何历史备份。
> 已备份为 `app.asar.bak-v1.0.2-20261130`。备份链未覆盖任何历史备份。
> 历史：v1.0.1 打包前的现役产物是 11,157,720 B / sha `8894480D…BE00`，
> 已备份为 `app.asar.bak-v1.0.1-20261130`。备份链未覆盖任何历史备份。
> 历史：P2.6 打包前的现役产物是 11,107,228 B / sha `717E2DE0…642A`，
> 已备份为 `app.asar.bak-P2.6-20261130`。备份链未覆盖任何历史备份。
> 历史：P2.5 打包前的现役产物是 11,002,143 B / sha `EC79002B…ECCC`，
> 已备份为 `app.asar.bak-P2.5-20261130`。备份链未覆盖任何历史备份。
> 历史：P2.4 打包前的现役产物是 10,934,327 B / sha `C580D0DE…A97C33`，
> 已备份为 `app.asar.bak-P2.4-20261130`。备份链未覆盖任何历史备份。
> 历史：P2.2 打包前的现役产物是 10,879,774 B / sha `2C5E1DBF…D398B`，
> 已备份为 `app.asar.bak-P2.2-20261130`。备份链未覆盖任何历史备份。
> 历史：P2.1c 打包前的现役产物是 10,836,155 B / sha `5CC9A598…82BFE8`，
> 已备份为 `app.asar.bak-P2.1c-20261130`。备份链未覆盖任何历史备份。
> 历史：P2.0 打包前的现役产物是 9,919,989 B / sha `1A47FA69…84E53` / 入口 `index-DCIfpUvV.js`，
> 已备份为 `app.asar.bak-P2.0-20261127`。备份链未覆盖任何历史备份。

旧值对应 2026-11-27 15:21 那一版 P1 产物，`release/app.asar` 至今仍是它（**不是现役交付物**）。
现役产物与现场 `npm run build` 产出的资源 hash 一致 → 源码与交付物同步。

### 版本控制状态（2026-11-28 新增）

项目此前**无任何版本控制**（723 KB 源码零历史）。现已 `git init`（分支 `main`）：
- `d15d43c` 建立版本控制基线（P1 交付态 + 4 轮配置页重构）
- `b120e50` 补 P1.5 回归审计（`audit-p15-botconfig.mjs`，426 项断言全绿）

改动前先看 `git status`；每完成一个节点提交一次，便于回滚。

### P1 节点清单（✅ 全部完成，历史留痕，防中断回溯）
- [x] P1-A 计划书细化 + types 类型契约
- [x] P1-B chat-normalize.ts + chat-store.ts
- [x] P1-C chat.ts + IPC/preload
- [x] P1-D ChatPage + 导航/图标/样式
- [x] P1-E 审计脚本（85 断言全绿）+ typecheck/build/test 三绿 + **QA 独立复验**
- [x] P1-E′ QA 首轮问题修复（协议层/存储/编排/UI/快捷键/审计）
- [x] P1-E″ 首轮修复后回归三绿 + QA 二次复验
- [x] P1-E‴ QA 二次复验问题修复（7 项全部落地，详见下方「本轮修复明细」）
- [x] P1-E⁗ 二次修复后三绿 ✅（374 断言全绿）+ **QA 三次独立复验判定「可交付」**（见下方结论）
- [x] P1-E⁗′ 打包前 P2 定点打磨 5 项（P2-1/2/3/4/6）+ 连带断言同步 + 回归三绿 ✅（**377 断言全绿**）
- [x] P1-F **asar 打包 + 交接文档/工作日志**（见下方「本期已交付」）

> ✅ **P1 已全部完成并交付。当前无进行中节点；下一期从 P2-1 开始。**

### ✅ QA 三次独立复验结论（2026-11-27，交付放行）
QA 工程师严过关全程只读、逐行读码 + 打桩真调生产函数 + 本地 mock SSE 行为级实测，判定 **「可交付」**：
- 二次复验 7 项（P0-A + P1-A~F）**全部修到位**，其中 P0-A 全链路（打桩 onebotCall 返回裸数组原始 body → `chatConversations` 产出 2 个会话）、P1-B/C（mock SSE 实测探测失败重连、多 data 行拼帧、中文跨 chunk）、P1-F（业务失败 wording 透传）均为**行为级真测**，不是「看代码存在性」。
- 契约一致：10 个 `chat*` 方法 ↔ preload 10 个 `invoke('chat:*')` ↔ ipc 10 个 handler 一一对应；退出清理 `stopChatEvents()` + `stopEventStreamPublic()` 完整。
- 剩余发现均为 **P2 边角 / 已知限制**，不阻塞交付。

**P2 处置决策（打包前顺手收掉，避免真机冒烟才暴露）**：
| 编号 | 问题 | 处置 |
|---|---|---|
| P2-1 | `send`/`runSearch` 的 `finally` 复位 loading 无 epoch 快照，理论可重复发送 | ✅ 修（加 `if (epoch === epochRef.current)`） |
| P2-2 | 切 Bot 的 stop/start 两次未串行化 IPC，理论上可能停掉刚建好的新订阅 | ✅ 修（改为 `await stop` 后再 `start`） |
| P2-3 | `toggleEvents` 关闭分支状态更新无 seq 校验，快速双击会覆盖新状态灯 | ✅ 修（加 seq 校验） |
| P2-4 | 审计 D 段 4 条断言用跨函数 `[\s\S]*?` 宽松匹配，未来回归可能漏报 | ✅ 修（改为按函数体 `fnBody()` 切片断言，并补 P2-1/P2-2 回归断言） |
| P2-6 | 状态灯守卫只拦 `on:true`，残留 `on:false` 文案会串台 | ✅ 修（守卫收紧为 `if (!eventsWantedRef.current) return;`） |
| P2-5 | `parseActionResponse` 对非标准内核回包（字符串 retcode / `data:null`）边界 | ⬜ **有意保留为已知限制**：OneBot 11 规定 retcode 为 number 且带 status；实测 8 组边界均不抛异常、结构完整，改动收益低且易引入复杂度 |

> 修改范围严格限定：`src/renderer/pages/ChatPage.tsx` + `scripts/audit-chat.mjs`。主进程 / 契约 / 文档由主理人负责，不重叠。

### 本轮（P1-E‴）修复明细 —— 接手者按此核对，勿重复修
| 原问题 | 修复文件 | 具体改动 |
|---|---|---|
| P0-A 会话列表恒为空 | `src/main/chat-normalize.ts` | `extractList()` 加 `Array.isArray(payload)` 直接返回；`extractHistoryMessages` / `normalizeForward` 同步兼容裸数组 |
| P1-F wording 死代码 | `src/main/chat.ts` + `chat-normalize.ts` | 抽出纯函数 `parseActionResponse(body, transportOk, fallback, action)`，无论传输层 ok 与否都读 body 的 `wording/message/msg`；`callData()` 改为薄封装并删掉自带 bizFailed 判定 |
| P1-A 审计失真 | `scripts/audit-chat.mjs` | A4 全部样本改为 `callData` 已剥层形态（裸数组）+ 补「裸数组会话列表非空」P0-A 回归断言；新增 A7 行为级真测 `parseActionResponse`；B 段改为委托关系断言；新增 D 段 ChatPage 契约断言 |
| P1-B 探测失败僵死 | `src/main/onebot-sse.ts` | `probePath` 登记在途 req、`detectSsePath` 支持 `shouldAbort`、`connectWithProbe` 探测失败纳入 `scheduleReconnect` 退避重连 |
| P1-C 多 data 行误切 | `src/main/onebot-sse.ts` | 改为「空行 flush 主策略 + 40ms 寂静定时器兜底」，不再单行能 parse 就 flush；`StringDecoder` 防中文跨 chunk 截断 |
| P1-D 切 Bot 不重订阅 | `src/renderer/pages/ChatPage.tsx` | 新增 `eventsWanted` state/ref + `setWanted()` + `eventsSeqRef`，按钮与重订阅以「用户意图」为准而非状态灯；`startEventsFor` 处理 `ok:false`；`switchBot` 无条件停旧订阅后按意图重订阅；状态灯忽略已关闭后的残留 on:true |
| P1-E 回包串台 | `src/renderer/pages/ChatPage.tsx` | `send`/`runSearch`/`openForward`/`recall`/`doClear` 全部加 epoch/botId/convKey 快照；切 Bot/切会话复位全部在途 loading 与弹层 |

**P1-E‴ 阶段三绿结果（2026-11-27）**：`npm run typecheck` ✅ / `npm run build` ✅（49 模块）/ `npm test` ✅ exit 0，**374 项 PASS、0 FAIL**（含 A4/A7/B/C/D 全段）。`npm test` 链含 `tsc -p tsconfig.main.json`，dist 为最新。
**最终交付三绿（P2 打磨后，主理人亲自复跑）**：typecheck ✅ / build ✅ / test ✅ exit 0，**377 项 PASS、0 FAIL**。

> ✅ **打包已完成**：Q 盘 `app.asar` 现为 P1 版本（sha256 `c63e6cf3…b9874`，7,361,555 B），旧 P0 版备份 `app.asar.bak-P1-20261127`。详见下方「P1 已交付」交接语。

### QA 二次复验结论（2026-11-26，历史留痕；7 项已全部修完，见 P1-E‴）
二次复验确认首轮 11 项约 7 项已修到位，但发现：
| 级别 | 问题 |
|---|---|
| **P0-A** | `extractList` 未兼容「payload 本身就是数组」；`callData` 传给 `normalizeGroupList/FriendList` 的是已剥层 data（标准形态=裸数组）→ **会话列表恒为空**，核心不可用。审计样本用未剥层回包掩盖了它 |
| P1-A | 审计 A4 样本形态错（用完整回包而非 callData 输出），B 段业务失败断言仍是宽松字符串 |
| P1-B | SSE 路径探测全失败后不重连（先开实时后启 Bot 会永久僵死） |
| P1-C | SSE 多 data 行拼帧被「单行能 parse 就 flush」误切 |
| P1-D | 切 Bot 时 `eventStatus.on` 被探测阶段的 false 覆盖 → 不重订阅；`ok:false` 无提示、状态说谎 |
| P1-E | send 回包 upsert 无 epoch/conv 快照，可串台 |
| P1-F | `callData` 业务失败 wording 是死代码（onebotCall 已判 ok:false 并丢了 body） |

### QA 首轮复验结论（2026-11-26，历史留痕；已修完，见 P1-E′）
QA 只读复验判定初版「不可交付」，核心是**协议层错误**而非编译问题：

| 级别 | 问题 | 影响 |
|---|---|---|
| **P0 致命** | 事件流接错接入点：`httpServers`（POST action 用）被当成 SSE 事件源；真实事件源是独立的 `httpSseServers`（默认 3002、独立 token），路径也非 `/events` | 「实时接收」100% 收不到，状态灯还会说谎 |
| P1 严重 | SSE 连接单例竞态（旧回调清掉新连接）、无断线重连/心跳 | 幽灵连接、状态谎报、内核重启后永久失联 |
| P1 严重 | 切 Bot/会话异步回包串台 | 旧会话数据灌进新会话 |
| P1 严重 | 撤回标记被重复事件/历史补拉覆盖（消息复活）；被动撤回 notice 未处理 | 撤回不可信 |
| P1 严重 | `messageId` 为 null / 负整数字符串时去重失效（NapCat message_id 常为负） | 重复气泡、无法撤回 |
| P1 严重 | 「清空」无确认即删整 Bot 全部记录 | 数据误删风险 |
| P1 严重 | 全局快捷键吞输入框按键、主进程快捷键表缺 ctrl+3..7 | 输入丢失、WebUI 层快捷键失效 |
| P1 严重 | `npm test` 未 build 导致审计测旧 dist、契约断言形同虚设 | 「全绿」失真 |
| P2 | `message_sent` 私聊会话键错、自己发消息 text 带前缀、好友分组结构未展开、UTF-8 跨 chunk 截断、坏行类型校验、`get_forward_msg` 参数/回包结构等 | 数据错乱/中文乱码/进阶功能不可用 |

修复方向（本期）：SSE 改用 `httpSseServers`（独立 token）+ 多路径探测；action 与事件通道彻底解耦；generation 竞态防护 + 带退避重连；请求快照防串台；撤回粘性字段；负 ID 与 pending 归并；清空二次确认；快捷键同步 + 输入框豁免；`test` 补 build + 审计真实回包样本。详见 `docs/P1-聊天工作台.md`「QA 复验与修复」章节。

### P0 已完成节点
- [x] P0-1 依赖接入（@xterm/xterm@5.5.0 + addon-fit@0.10.0；**放弃 node-pty**，理由见 P0 详细文档）
- [x] P0-2 终端主进程模块 `src/main/terminal.ts`（纯 Node spawn 管道，多会话，cwd 白名单）
- [x] P0-3 IPC 三件套（types.ts / ipc.ts / preload 同步）
- [x] P0-4 终端页 `src/renderer/pages/TerminalPage.tsx`
- [x] P0-5 调试台后端 `src/main/debug-console.ts`（16 个 Action + HTTP 调用 + SSE 事件流）
- [x] P0-6 调试台页 `src/renderer/pages/DebugConsolePage.tsx`
- [x] P0-7 导航接入 + 审计脚本 `scripts/audit-terminal-debug.mjs` + 三绿 + asar 打包

### P0 已交付（历史交接语，保留备查）
- **功能**：内嵌终端（本机/Bot 运行时/日志目录三个 cwd，多标签）+ OneBot 调试台（16 个常用接口、参数表单、回包展示、SSE 实时事件流）。
- **产物**：当时的 `app.asar`（sha256 `1ae1c85e…dba27c1`，7,224,527 B），已备份为 `app.asar.bak-P0-20261126`。
- **验证**：typecheck ✅ / build ✅（48 模块）/ test ✅（exit 0，含 P0 契约审计 34 项断言）。

### ✅ P1 已交付（2026-11-27 15:21，本期交接语）
> ⚠️ 下述产物元数据为 **P1 当时的快照**，已被 P1.5 四轮迭代覆盖；**现役交付物见上方「2026-11-28 文档现实校正」**。

- **功能**：完整聊天工作台 —— 群/好友会话列表、本地 JSONL 消息存储、历史补拉、收发文字、回复、@、撤回（含被动 notice）、合并转发查看、本地搜索、清空二次确认、SSE 实时接收（独立 httpSseServers + 多路径探测 + 断线重连）、Bot 切换防串台。
- **产物（当时）**：`Q:\机器人\NapCat-Base-win-x64\resources\app.asar`
  - sha256 `c63e6cf3c2e6defa37a8e2d0888faf189c498c5d1b90a3dbb961bfe1501b9874`，**7,361,555 B**
  - 旧 asar（P0 版）备份为 `app.asar.bak-P1-20261127`
  - 解包校验：6 个主进程模块（terminal / debug-console / onebot-sse / chat-normalize / chat-store / chat）+ 渲染层 assets 齐全；渲染入口 `index-CVYB7LV5.js`（含 P2 打磨后的实时开关）。
- **验证**：三轮 QA 独立复验判定「可交付」；最终 `npm run typecheck` ✅ / `npm run build` ✅（49 模块）/ `npm test` ✅ exit 0、**377 项 PASS / 0 FAIL**；打包脚本零删除方案 `--dry-run` 与正式执行均通过。
- **文档**：`docs/P1-聊天工作台.md`（完整计划书 + 交接文档 + 真机冒烟 9 步清单）。
- **已知限制**：富媒体仅文本化、非真 PTY、未接真机内核验证、parseActionResponse 非标准内核边界（详见 P1 文档第七节）。
- **后续**：P1.5 四轮配置页重构已在其之上落地（见 `docs/P1.5-配置页重构.md`）。

### ✅ P1.5 已交付（2026-11-28 接手时补记）
- **功能**：侧栏收敛 + 整页 Bot 配置（身份/连接/高级三段、dirty 守卫、实例工具菜单）+ 接入点 CRUD 内嵌连接页 + QQ 号「登录读取·已锁定」（新增主进程 `botLoginInfo`）+ 侧栏横向滚动条修复。
- **产物**：现役 `app.asar` 9,919,989 B，sha256 `1A47FA69…84E53`，渲染入口 `index-DCIfpUvV.js`；源码与产物一致。
- **验证**：`npm test` exit 0，**426 项 PASS / 0 FAIL**（新增 `audit-p15-botconfig.mjs` 49 项）。
- **下一期**：**P2-0** —— 组件安装 + QQ 版本兼容矩阵。

### 关键文件索引（接手时优先看）

| 用途 | 路径 |
|---|---|
| **项目总纲（计划书 + 完成节点 + 后续计划）** | `docs/计划书.md` |
| 总计划书（节点勾选 / 产物元数据） | `docs/roadmap-对标NapCatDesktop.md`（本文件） |
| P0 详细文档 | `docs/P0-内嵌终端与调试台.md` |
| **P1 详细文档（含真机冒烟清单）** | `docs/P1-聊天工作台.md` |
| **P1.5 详细文档（4 轮配置页重构）** | `docs/P1.5-配置页重构.md` |
| **P1.5 审计脚本** | `scripts/audit-p15-botconfig.mjs` |
| 设计与参考规格 | `docs/reference/`（ux-spec / visual-spec / napcat-desktop-features） |
| 工作日志 | `.workbuddy/memory/*.md` |
| P1 纯逻辑层 | `src/main/chat-normalize.ts`（归一化 + `parseActionResponse`）、`src/main/chat-store.ts`（JSONL） |
| P1 编排层 / 统一 SSE 层 | `src/main/chat.ts`、`src/main/onebot-sse.ts` |
| P1 聊天 UI | `src/renderer/pages/ChatPage.tsx` |
| P1 审计脚本 | `scripts/audit-chat.mjs` |
| 类型 + ShellApi 定义 | `src/shared/types.ts` |
| IPC 注册 | `src/main/ipc.ts` |
| preload 暴露 | `src/preload/index.ts` |
| 主进程入口 | `src/main/index.ts` |
| 终端主进程模块 | `src/main/terminal.ts` |
| 调试台主进程模块 | `src/main/debug-console.ts` |
| 终端页 | `src/renderer/pages/TerminalPage.tsx` |
| 调试台页 | `src/renderer/pages/DebugConsolePage.tsx` |
| 路由 + 侧栏 | `src/renderer/App.tsx` |
| 审计脚本（P0） | `scripts/audit-terminal-debug.mjs` |
| asar 打包脚本 | `scripts/build-asar.mjs` |
| token 读取 | `src/main/bots.ts` 的 `readTokenFromRuntime` |
| 接入点读取 | `src/main/bot-endpoints.ts` 的 `readBotEndpoints` |
| **P2.0 详细文档** | `docs/P2.0-组件安装与版本兼容矩阵.md` |
| **P2.1 详细文档** | `docs/P2.1-应用端框架对接.md` |
| **P2.2 详细文档** | `docs/P2.2-原生截图.md` |
| **P2.11 详细文档** | `docs/P2.11-远端状态并入状态面板.md` |
| **一页纸现状（先看这个）** | `docs/现状.md` |
| P2-0 兼容矩阵 / 体检 | `src/main/compat-matrix.ts`、`src/main/runtime-health.ts` |
| P2-0 一键补齐接入点 | `src/main/endpoint-doctor.ts` |
| P2-0 SnowCat 源码包源 | `src/main/snowcat-source.ts` |
| P2-0 QQ 便携化 | `src/main/qq-portable.ts` |
| **P2-1 框架注册表** | `src/main/app-frameworks.ts` |
| **P2-1 一键对接编排** | `src/main/app-framework-connect.ts` |
| **P2-1 实例管理** | `src/main/app-framework-instances.ts` |
| P2-1 审计脚本 | `scripts/audit-p21-appframeworks.mjs`、`scripts/audit-p21-instances.mjs` |
| P2-2 截图主进程 | `src/main/screenshot.ts` |
| P2-2 拼接纯逻辑 | `src/shared/capture-stitch.ts` |
| P2-2 截图页 / 覆盖层 | `src/renderer/pages/CapturePage.tsx`、`src/renderer/pages/CaptureOverlay.tsx` |
| P2-2 审计脚本 | `scripts/audit-p22-capture.mjs` |
| P2-4 附件纯逻辑 / 标注模型 | `src/main/chat-attachments.ts`、`src/shared/annotation-model.ts` |
| P2-4 审计脚本 / 真机脚本 | `scripts/audit-p24-attachments.mjs`、`scripts/real-p24-attachments-check.mjs` |
| P2-4 详细文档 | `docs/P2.4-聊天附件与截图并入聊天.md` |
| **P2-11 远端状态采集 / 统一行模型** | `src/main/remote-status.ts`、`src/shared/bot-status-view.ts` |
| **P2-11 审计 / 真机脚本** | `scripts/audit-p211-remote-status.mjs`、`scripts/real-p211-remote-status.mjs` |
| **P2-12 配置包** | `src/main/config-bundle.ts`（纯逻辑）、`src/main/config-transfer.ts`（编排）、`src/main/zip.ts`（ZIP 读写） |
| **P2-12 审计 / 真机脚本** | `scripts/audit-p212-config-bundle.mjs`、`scripts/real-p212-config-bundle-check.mjs` |
| **P2.12 详细文档** | `docs/P2.12-配置包导出导入.md` |
| **P2-13 远端账号态探活** | `src/main/remote-watch.ts`（脚本生成 + 账号层） |
| **P2-13 审计 / 真机脚本** | `scripts/audit-p213-webui-login.mjs`、`scripts/real-p213-webui-login-check.mjs` |
| **P2.13 详细文档** | `docs/P2.13-远端WebUI账号态探活.md` |
| **P2-14 远端操作入口** | `src/renderer/pages/Overview.tsx`（行内启停）+ `src/shared/bot-status-view.ts`（profileId / dir） |
| **P2-14 审计 / 真机脚本** | `scripts/audit-p214-remote-ops.mjs`、`scripts/real-p214-remote-ops-check.mjs` |
| **P2.14 详细文档** | `docs/P2.14-远端Bot逐个操作入口.md` |
| **P2-15 前端偏好 / 框架连接** | `src/main/frontend-prefs.ts`（localStorage 读写）、`src/main/config-bundle.ts`（白名单 / 脱敏 / 冲突检测） |
| **P2-15 审计 / 真机脚本** | `scripts/audit-p215-bundle-extra.mjs`、`scripts/real-p215-bundle-extra-check.mjs` |
| **P2.15 详细文档** | `docs/P2.15-配置包补两项.md` |

---

## 五、接手规则（防止上下文/额度中断）

1. **每完成一个节点**，立即更新本文「进度标记」勾选，并在 `docs/P0-*.md` 记录该节点的实现细节、文件清单、验证结果。
2. **每期完成**，在本文「分期」表格里把该期状态改为 ✅，并写一段「本期已交付 + 下一期做什么」的交接语。
3. **中断恢复**：新会话先读本文，按「当前进度」找到下一个未勾选节点，从该节点继续，不必重读全部源码。
4. **验证口径**：任何代码改动后必须跑 `npm run typecheck`（类型）、`npm run build`（构建），涉及逻辑的加审计脚本并跑 `npm test`。
