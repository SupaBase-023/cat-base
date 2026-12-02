# SnowCatQQ Desktop

> **产品定位以 [`docs/产品定位裁决-2026-12-02.md`](docs/产品定位裁决-2026-12-02.md) 为准（最高优先级）。**
> **只想知道「现在能干什么、去哪点」→ 看 [`docs/现状.md`](docs/现状.md)（一页纸）。**
> 本文件是技术说明；进度看 `docs/roadmap-对标NapCatDesktop.md`。

**SnowCatQQ Desktop** 是给 SnowCat 做的桌面控制台，对标 [NapCatQQ-Desktop](https://gitcode.com/gh_mirrors/na/NapCatQQ-Desktop) 的操作体验。

**四条支柱**（裁决，不可删、不可降格）：

| # | 支柱 | 含义 |
|---|---|---|
| 1 | **产品身份 = SnowCatQQ Desktop** | 品牌 / 产物 / 文档 / User-Agent 统一；包名 `snowcatqq-desktop` |
| 2 | **SnowCat 主打 + NapCat / SnowLuma 兼容补充** | 三种运行端可切；SnowCat 为推荐默认，另两个作为兼容选项，不删不弱化 |
| 3 | **与 NapCatQQ-Desktop 一样的操作体验** | 验收基准 = `docs/reference/napcat-desktop-features.md` + `ux-spec-v2.md` + `visual-spec-v2.md` |
| 4 | **AI 可直接调用操作它** | 桌面端自身暴露 MCP 工具集：只读诊断 / 实例操作 / OneBot 动作调试 / 改配置，全功能与调试 |

Electron + React + TypeScript + Vite。它负责「外壳」能力——多实例管理、自动发现、运行时选号、动态端口、内嵌完整 WebUI、托盘常驻；内核功能一律交给 WebUI。

> **许可**：本项目采用 **GPL-3.0**（见 [`LICENSE`](LICENSE)）。
> 对标对象 [NapCatQQ-Desktop](https://gitcode.com/gh_mirrors/na/NapCatQQ-Desktop) 同样是 GPL-3.0 —— 本项目只参考其**架构与行为约束**，不复制其源码。
> 下游协议端（NapCatQQ / SnowCat / SnowLuma）采用各自的「Limited Redistribution License」或类似条款，**禁止商用**；本应用只做「把它们的官方成品下载到用户自己的机器」，不把任何协议端产物打进本项目的安装包。

## 0.5 AI 直接调用（MCP）

桌面端自身就是一个 **MCP Server**，AI 客户端（Claude Desktop / Cursor 等）可以直接查状态、
读日志、启停实例。**默认关闭**，在「设置 → AI 调用」里开启。

**分级授权**——不是「开了就能随便调」：

| 级别 | 工具范围 | 默认 |
|---|---|---|
| 只读 | 状态 / 日志 / 体检 / 接入点 / 会话列表 | **开** |
| 实例操作 | 启动 / 停止实例、发送消息 | 需授权 |
| 改配置 | 增删改 OneBot 接入点 | 需显式授权 |

**每一次 AI 调用都落审计**（`mcp-audit/mcp-audit-YYYY-MM-DD.jsonl`）：
工具名、参数（凭据已遮蔽）、是否放行、结果、耗时。

**两种接入形态**：

- **HTTP（推荐）** — `POST http://127.0.0.1:17570/mcp`，仅监听回环 + Bearer token。
  设置页可一键导出客户端配置。
- **stdio** — 客户端拉起子进程。Windows 上打包后的 exe 是 GUI 子系统（没有可用 stdout），
  需要带 `ELECTRON_RUN_AS_NODE=1` 让它退回 Electron 的 node 模式。
  导出的配置里已经写好了这个参数。

详见 [`docs/R1-MCP服务.md`](docs/R1-MCP服务.md)。

## 1. 核心概念

| 概念 | 说明 |
|---|---|
| **Instance（实例）** | 一个可管理的 NapCat 运行时。`id` 与 `uin` 解耦；含 `launchType`、`qqPath`、`shellDir`、可选 `uin`、可选 `webuiPort`、可选 `token` 来源与探活状态。 |
| **launchType** | `onekey`（注入版）/ `shell-node`（Node 包）/ `framework`（框架注入）/ `external`（外部已运行，只做探活管理）。启动时按类型分派不同策略。 |
| **Profile（配置集合）** | `{ name, instanceIds[], description }`，只决定实例列表的顺序与分组。内置 `SnowCat` 预设作为可选起点，用户可新增/切换/编辑/删除任意 Profile。 |
| **动态端口** | 外壳不写死端口。以设置中的「端口起点提示」为起点，按「实例显式端口 → `config/webui.json` → 连续 100 个端口 WebUI 特征探测」的顺序解析，结果回填 `Instance.webuiPort`。 |
| **运行时选号** | 外壳不预填账号。实例 WebUI 就绪后，从快速登录列表读取或跳转 Web 登录，选择结果写入**可选**字段 `Instance.uin`。 |
| **状态簇** | 进程 / WebUI / 接入点 / 选号四格，每格用「形状 + 颜色 + 中文文字」三重编码；状态基于探活（进程 + 端口 + 链路），1.5s 轮询。 |

## 2. 环境与安装

- Windows x64；Node.js v22 / npm 10（开发构建用）
- WebView2 / Chromium 环境（内嵌 WebUI 需要；缺失时可降级独立窗口）
- 本工程**不包含** QQ / NapCat 运行时（约 1.19 GB）。请先自行部署 NapCat，或使用内置 SnowCat 预设指向的本机便携包目录作为起点。

```bash
npm install
npm run dev          # 构建 + 启动 Electron
npm run typecheck    # 类型检查
npm run build        # 生成托盘图标 + 编译主进程 + 构建渲染进程
npm run package      # electron-builder --win --dir
npm run package:cn   # 国内镜像，自动产出 release/NapCat-Base-win-x64.zip
```

`npm run icons` 可单独重新生成三态托盘图标（16/32/48 逐尺寸绘制，纯 Node 无原生模块）。

## 3. 常用操作

### 3.1 新增实例

1. 控制台左栏点 **＋**，填写名称并选择 `launchType`。
2. 按类型填写路径：
   - `onekey`：Shell 目录 / QQ.exe / 引导程序（可选，引导程序优先）
   - `shell-node`：Shell 目录 + `napcat.mjs` + Node 运行时（可选）
   - `framework`：框架目录 + 入口文件 + 配置（可选）
   - `external`：只需主机地址；外壳不启动进程，只探活与管理
3. 端口留空即自动发现；也可显式填写（保存后即成为该实例的固定端口）。
4. **UIN 不在这里填**——启动后走「选号」。

### 3.2 自动发现

- 左栏点 **+ 自动发现**，后台分三步扫描：**路径 → 配置 → 进程**，不阻塞已配置实例操作。
- 搜索范围 = 设置中的「搜索根目录」+ 若干通用位置（Program Files / 用户目录等）；有限深度与超时，不遍历整盘。
- 状态：发现中（进度刻度）→ 已发现 / 需人工指定 / 多候选冲突。冲突时候选行会标注并提供「添加」按钮；发现为 0 时提示手动指定。
- 所有候选可一键转成实例；已匹配的候选不会重复创建。

### 3.3 运行时选号

1. 启动实例，等待状态簇「WebUI」变为在线。
2. 操作区点 **选号**，弹层从 WebUI 快速登录列表读取账号（脱敏显示），也可手动输入 UIN。
3. 确认后写入 `Instance.uin`；可随时重新选号或点「跳过」保持为空。
4. 未选号不影响探活，状态会显示「待选号」。

### 3.4 切换 Profile

- 顶条左侧 `PROFILE: xxx ▾` 芯片打开下拉，选择任意 Profile 即切换实例列表。
- 下拉底部「管理 Profile」可新增、重命名、复制、删除、切换，以及勾选该 Profile 包含的实例。
- 内置 `SnowCat` 只是最初的一组起点值，不改变配色、图标或任何业务逻辑。

### 3.5 修改端口 / 搜索路径

- **单实例端口**：编辑实例时填写；留空 = 自动发现。探活结果会动态回填并在运行时信息条显示。
- **端口起点提示**：设置 → 通用 → 「WebUI 端口起点提示」。它只是发现起点，不是断言；真实端口始终来自探活。
- **搜索根目录**：设置 → 通用 → 「搜索根目录」，每行一个，也可点「添加目录…」浏览。

## 4. 内嵌 WebUI 与鉴权

进入 WebUI 视图时：

1. 动态读取当前实例 `shellDir/config/webui.json` 的 `token`（**不硬编码、不落外壳配置、不写日志**）；
2. 计算 `SHA256(token + ".napcat")` 小写 hex；
3. `POST <动态端口>/api/auth/login` 取得 `Credential`；
4. 通过 `session.webRequest.onBeforeSendHeaders` 对当前实例端口的请求（含 SSE / WS）注入 `Authorization: Bearer <Credential>`；
5. 凭据只保存在内存。

- **双视图共存**：切换控制台 / WebUI 只切 CSS 显隐与窗口尺寸，不销毁 WebView，终端会话与长连接保持。
- **401**：一个鉴权周期内只自动重登录一次，再失败进入错误态并提供「重试鉴权 / 前往 Web 登录 / 浏览器中打开」。
- **2FA / Passkey**：不自动绕过，弹验证码输入框或跳转 Web 登录。
- **URL 白名单**：仅当前实例动态端口的 `127.0.0.1` / `localhost`；外链一律交系统浏览器。
- **白屏三级兜底**：静态资源检查 → `did-fail-load` → `#root` 为空或 3s 无 API 成功响应；提供「重试 / 检查配置目录 / 查看日志」。
- **软刷新**：WebUI 工具条刷新默认 `location.reload()`，不重建 WebView；终端页需二次确认。
- **焦点避让**：外壳模态打开时 WebView 主动失焦，背景 `inert`。
- 外壳**不向 WebUI DOM 注入任何样式**；WebUI 是内核资产，升级即变。

## 5. 快捷键

`Ctrl+Tab` 切换视图 · `Ctrl+1/2` 直达控制台/WebUI · `Ctrl+,` 设置 · `Ctrl+W` 关窗进托盘 · `Ctrl+S` 启动 · `Ctrl+Shift+Q` 停止 · `Ctrl+R` 重启（控制台，二次确认）· `F5` 控制台刷新状态 · `Alt+←/→` WebUI 前进后退 · `Ctrl+L` 聚焦只读地址栏。WebView 获得焦点时 `F5` / `Ctrl+R` 放行给内核页面。

## 6. 视觉与托盘

- Mecha HUD：深金属灰阶 + 切角面板 + 网格纹理 + 铆钉 + HUD 状态灯；橙红仅用于警示与主操作。
- 托盘三态：未启动（横杠）/ 运行中（竖条 + 状态点）/ 异常（感叹号），16/32/48 逐尺寸绘制，橙红与红色为机甲描边，无猫头图形。
- `SnowCat` 只作为 Profile 名称文字存在，不作为品牌图形或配色。

## 7. FAQ

| 问题 | 处理 |
|---|---|
| 启动按钮禁用 | 实例的启动入口缺失或路径失效；编辑实例检查 Shell 目录 / 入口文件 |
| 提示端口冲突 | 两个实例用了同一端口；编辑其中一个留空自动发现或指定其它端口 |
| WebUI 一直「未就绪」 | 检查内核是否真正启动、端口是否被占用、静态资源目录是否完整；点「探测端口」重试 |
| 鉴权失败 | 检查 `config/webui.json` 的 token；开启 2FA 时走 Web 登录；可点「重试鉴权」 |
| 中文路径乱码 | 全程 UTF-8；配置文件 UTF-8 无 BOM，勿用旧版 PowerShell 读文本 |
| token 变化 | 每次进入 WebUI 动态读取，历史值不要写死；复制 token 需用户主动点击 |
| 进程残留 | 停止超时后外壳会对残留进程执行强制结束兜底；仍失败请手动处理 |
| WebView2 缺失 | 可安装 WebView2，或用「外开」在 Edge / 默认浏览器打开（需重新登录） |
| 想完全不用内置预设 | 顶条 Profile 下拉 → 管理 Profile → 删除 `SnowCat`，再新增自己的 Profile 与实例 |
| 换机器后预设路径失效 | 内置 `SnowCat` 预设写死了本机 `Q:\机器人\bot` 路径作为**可编辑起点**，换机后请编辑该实例的 `qqPath`/`shellDir`，或用「自动发现」重建，不必依赖该预设 |
| 自动发现找不到 Q 盘运行时 | 发现范围仅限「搜索根目录」+ 通用位置（有限深度、不遍历整盘）；若运行时在非系统盘，请在 设置 → 通用 → 搜索根目录 添加该盘符根目录后重试 |

## 8. 数据流速览

```
自动发现 / 手动指定 → Instance(id, launchType, paths, port?)
        ↓ 启动器策略分派（onekey / shell-node / framework / external）
        ↓ 动态端口解析 + WebUI 特征探活（1.5s 轮询）
        ↓ 状态簇：进程 / WebUI / 接入点 / 选号
        ↓ 运行时选号 → Instance.uin（可选）
        ↓ 内嵌 WebUI（动态 origin + 请求头注入 + 双视图共存）
```

工作目录与配置：`%APPDATA%/napcat-base/config.json`（UTF-8 无 BOM）。
