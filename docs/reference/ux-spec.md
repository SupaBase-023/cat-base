# SnowCat 雪猫桌面外壳 B 方案 · Phase 2 体验与交互规范

> 版本 v1.2 · 体验设计产出 · 供 Phase 3（Electron 前端）直接编码
> 依据：`Q:\机器人\bot\SnowCat外壳规格书.md`、`docs/visual-spec.md`（Phase 1 已定稿）、`Q:\机器人\bot\shell\SnowCatShell.cs`（A 方案已验证实现）、`docs/napcat-desktop-features.md`（功能调研，14 路由 / 103 API / B 类能力清单 / §4 内嵌集成要点）
> 目标窗口：控制台视图 720 × 560；WebUI 视图建议 1200 × 800（两者尺寸独立记忆），Windows 桌面常驻 + 托盘
> 消费者：Phase 3 前端工程师。本文所有交互规则均表述为可直接落地的条件判断，视觉令牌沿用 Phase 1 §8，本文不重新定义颜色/字号/尺寸。

> **v1.2 变更摘要**（v1.0/v1.1 全部内容保留）：吸收 `napcat-desktop-features.md` §4 内嵌集成调研结论——① §10.7 鉴权改为「请求头注入（主）+ localStorage 预置（保险）」双保险，标注 `lt.token` 压缩常量陷阱与可配 `credentialKey`，补 2FA 验证码弹窗、失效自动重 login、凭据不落盘；② §10.4 工具条补 `goBack/goForward`（SPA pushState）、刷新二次确认/软刷新（终端会话保护）、外开重新登录提示；③ 新增 §10.12 URL 白名单与导航拦截；④ §10.5 补白屏三级检测；⑤ §10.10/§5.2 补焦点分流规则；⑥ §7.3 补 6 条集成验收。
>
> **v1.1 变更摘要**：① 新增 C8 裁决——「内嵌完整 WebUI」而非逐页原生重做，用户已确认；② 新增 §10「导航模型」；③ 新增 §11「B 类桌面能力映射」；④ 修订 §1、§3.6、§3.9、§3.10、§4、§5.2、§6、§7、§8、§9 的关联条目。

---

## 0. 阅读约定与裁决继承

### 0.1 本文遵守的 Phase 1 硬约束（不得推翻）

| # | 约束 | 落地检查点 |
|---|---|---|
| C1 | 窗口 720×560；七段纵向布局：顶条 48 / 四态灯 104 / 账号摘要 52 / 操作 96 / 配置摘要 56 / 日志 176(flex) / 底栏 28 | §6 响应式矩阵 |
| C2 | 主按钮填充 `--primary:#BF5738`（白字 4.53:1），禁止用规格书 `#D66442` 作白字底 | §3 按钮矩阵、§5.6 无障碍 |
| C3 | 次要正文用 `--text-secondary:#7A706C`（4.54:1），禁止用 `#968C88` 作正文 | §5.6、§4 文案 |
| C4 | 状态灯「颜色 + 形状 + 文字」三重编码；仅启动中/检测中允许 2s 呼吸；异常灯常亮不闪 | §2.2、§7.2 |
| C5 | 日志时间戳 UTC+8 展示并标注 `UTC+8`；等宽 12/18；仅 WARN/ERROR 着色 | §4.4、§7.2 |
| C6 | 托盘三态：未启动灰褐 / 运行品牌橙+绿环 / 异常红+×眼 | §2.1、§3.10 |
| C7 | 状态值文案固定二元组：正常=运行中 N/在线/已连接；异常=未运行/未监听/未连接/未启动；过渡=检测中…/启动中… | §2.2、§4 |
| **C8** | **用户已裁决：外壳须具备本地 NapCatQQ Desktop 3.1.8 的全部功能；采用「内嵌完整 WebUI」而非逐页原生重做。** 控制台视图保留七段 P0/P1 原生体验；A 类 14 路由全部由 WebView 加载 6099 获得；B 类桌面能力按 §11 映射落地 | §10 导航模型、§11 B 类映射、§7.3/§7.4 验收 |

### 0.2 术语

| 术语 | 含义 |
|---|---|
| **应用状态** | 整体编排状态机，5 态：idle / starting / running / stopping / error（§2.1） |
| **四态灯** | 四个独立组件探测结果：QQ 进程 / WebUI 6099 / OneBot 链路 / AstrBot 6185（§2.2） |
| **desiredRunning** | 用户意图布尔值：点启动→true，点停止→false。用于区分「idle（本就没开）」与「error（想开没开成）」 |
| **pending** | 进行中的编排操作：`none` / `starting` / `stopping`。重启期间视为 `starting`（整个序列持锁） |
| **4859 系列** | 指本地端口 6099 / 6199 / 6185 的集合，本文按具体端口书写 |
| **控制台视图** | 主窗口默认视图，七段 720×560 原生布局，承载 P0/P1 与绝大多数 P1/P2 桌面能力 |
| **WebUI 视图** | 内嵌 WebView2 视图，加载 `http://127.0.0.1:6099/webui/`，覆盖调研报告 §1.A 全部 14 个路由 |
| **深链** | 从控制台摘要按钮跳转到 WebUI 具体路由（如 `/network`、`/logs`），格式 `/webui/#<route>` |
| **自动鉴权** | WebView 加载前由主进程完成 `POST /auth/login`（hash=SHA256(token+".napcat")）并把 `Bearer Credential` 注入 WebView 会话 |
| **A 类能力** | WebUI 页面能力（14 路由 / 103 API），由 6099 提供，内嵌即可获得，不逐页重做 |
| **B 类能力** | 桌面壳原生能力（托盘、快捷键、更新、组件管理、SSH/Docker 等），由外壳自研，映射见 §11 |

### 0.3 五个必须先实现的底层能力（否则状态机会失真）

1. **轮询调度器**：单一 1500ms 定时器统一驱动四态灯探测 + 日志尾随；启停等待另用 1000ms 计时器。所有探测异步，超时 300ms（与 A 方案 `PortOpen` 一致），避免 UI 卡顿。
2. **意图持久位**：`desiredRunning` 保存在会话内（可选持久化到配置），不随窗口关闭丢失。
3. **操作锁**：`pending` 即互斥锁。任何启停入口在 `pending !== 'none'` 时一律拒绝（幂等），返回 `noop` 而非排队。
4. **WebView 会话托管**（v1.1 新增）：主进程动态读 `webui.json` token → 计算 hash → `POST /auth/login` → 注入 `Bearer Credential` → 放行 WebView 加载；SSE/WS 长连接随会话透传。失败走 §10.7 文案与重试，不允许页面停在登录态。
5. **视图状态记忆**（v1.1 新增）：控制台视图与 WebUI 视图各自记住窗口尺寸/位置；切换视图时只切内容与尺寸，不销毁 WebView 会话（除非用户显式刷新）。

---

## 1. 信息架构与页面清单

### 1.1 层级总览（v1.1：双视图）

```
主窗口（唯一常驻进程，双视图切换）
├─ 视图导航（顶条内，紧跟标题之后）
│   └─ [控制台] [WebUI]  两个标签；Ctrl+Tab 切换；当前视图高亮
│
├─ 视图 A：控制台（默认，720×560，七段原生布局）
│   ├─ 顶条 48      标题 / 视图标签 / 当前 uin / 版本 / 窗控
│   ├─ 四态灯 104   QQ / WebUI / OneBot / AstrBot
│   ├─ 账号摘要 52  账号 uin + 快速登录 / OneBot 地址 + 复制
│   ├─ 操作 96      启动·停止·重启 / 控制台·AstrBot / 目录·配置·自启·Token
│   ├─ 配置摘要 56  UIN / WS / TOKEN + ✎
│   ├─ 日志 176     时间戳 / 等级 / 正文 + INFO筛选·清空·复制
│   └─ 底栏 28      脚本路径 / UTC+8 / 应用状态
│
├─ 视图 B：WebUI（内嵌 WebView2，建议 1200×800）
│   ├─ 内嵌工具条   返回 / 前进 / 刷新 / 地址栏(只读,显示当前路由) / 外开 / 14 页快捷入口
│   └─ WebView 区   http://127.0.0.1:6099/webui/ 全量 14 路由（详见 §10）
│
└─ 二级：按需弹出的覆盖层（同一窗口内模态，非新窗口）
    ├─ 设置模态        配置编辑 + B 类设置分组（480px，r12）
    ├─ 扫码登录弹层    二维码 + 60s 倒计时（320px，r12）
    ├─ 二次确认框      重启 / 退出中断（轻量 dialog）
    ├─ 账号选择浮层    快速登录多账号选择（锚定在快速登录徽章）
    ├─ 更新中心模态    检查/预检/下载/校验/安装（§11.10）
    ├─ 组件管理模态    QQ/NapCat/SnowLuma 检测与安装（§11.11）
    └─ Toast           操作反馈（底部居中，最多 1 条）
```

> 视图切换的完整规则（深链、未就绪占位、鉴权、窗口尺寸、快捷键避让）见 **§10 导航模型**。控制台七段的内部尺寸与视觉不变，C1 仅约束视图 A。

### 1.2 主界面 vs 二级 vs WebUI：内容归属原则

| 内容 | 归属 | 理由 |
|---|---|---|
| 四盏灯状态值、账号 uin、OneBot 地址 | 控制台视图常显 | 用户核心诉求「一眼读状态」，不允许点击后才见 |
| 启动/停止/重启、控制台、AstrBot 入口 | 控制台视图常显 | 高频、需即时可达；重启带二次确认但不隐藏入口 |
| WebUI token | 控制台视图**掩码**显示 + 复制按钮 | 需要频繁复制，但避免明文泄露；明文仅在设置模态可见 |
| 可编辑的配置字段（WS 地址、token 明文、AstrBot 路径、Root 路径、端口） | 二级（设置模态） | 低频、易误改；主界面只放摘要与 ✎ 入口 |
| 二维码、登录态轮询 | 二级（扫码弹层，原生）；完整登录流程亦在 WebUI `/qq_login` | 控制台保留轻量快登体验；完整设备验证等走 WebUI |
| 多账号列表 | 二级（账号选择浮层） | 仅快登时发现多账号才出现 |
| 版本号、脚本路径 | 控制台视图弱化（顶条/底栏） | 排障时需要，但不占主视觉 |
| 关于 / 排障说明 | 控制台：设置模态「排障」分组；WebUI：`/about` 页 | 双入口并存，WebUI 页含上游致谢/接入说明，设置分组含本机路径与版本约束 |
| **A 类 14 页**（网络/系统配置/日志/调试/文件/终端/插件/商店/扩展/关于/QQ登录/Web登录/总览） | **WebUI 视图，内嵌 6099** | 用户裁决 C8：不逐页原生重做；WebUI 随内核升级自动同步 |
| **B 类高级能力**（更新中心、组件管理、SSH、Docker、资源监控、数据导入导出等） | 二级（设置模态分组 / 独立模态）+ 托盘 | 由外壳自研；每项落地形态见 §11，未实现项显示「入口 + 状态 + 提示」而非隐藏 |

> 裁决项（v1.1 更新）：**排障说明**保留在设置模态底部「排障」分组（含版本号、QQ 版本约束 9.9.37-54395、常见错误链接到本文 §4 文案表）；**关于**改由 WebUI `/about` 页承载，控制台摘要提供深链入口。不在控制台新增第八段。

### 1.3 各分区交互属性

| 分区 | 是否可聚焦 | 是否可点击 | 读屏角色 |
|---|---|---|---|
| **视图导航标签（控制台 / WebUI）** | **是** | **是** | `tab`，`role=tablist`，`aria-selected` 标记当前视图；详见 §10.2 |
| 顶条标题/版本 | 否 | 否（顶条整体为拖拽区） | 静态文本 |
| 顶条窗控（最小化/最大化/关闭） | 是 | 是 | `button`，可访问名「最小化/最大化/关闭窗口」 |
| 四态灯卡片 | 否（只读） | 否 | `role=status`，状态变化经 `aria-live=polite` 播报 |
| 账号摘要「快速登录」徽章 | 是 | 是 | `button`「快速登录账号 …」；可深链 `/qq_login` |
| OneBot 地址复制图标 | 是 | 是 | `button`「复制 OneBot 地址」 |
| 操作区各按钮 | 是 | 是 | `button`，含 `aria-disabled` 语义 |
| 配置摘要 ✎ | 是 | 是 | `button`「编辑配置」 |
| 日志滚动容器 | 是（`tabindex=0`） | 滚动 | `role=log`，键盘可上下滚动 |
| 日志筛选/清空/复制 | 是 | 是 | `combobox` / `button` / `button` |
| 底栏状态 | 否 | 否 | `role=status` |
| **WebUI 视图工具条** | **是** | **是** | `button`×4 + 只读地址栏 `textbox`；详见 §10.4 |
| **WebUI 视图内容区** | **是** | **是** | `role=document`，`aria-label="WebUI 内容"`；内嵌页面自身可访问树 |

---

## 2. 完整状态机

### 2.1 应用状态机（5 态）

状态图：

```mermaid
stateDiagram-v2
    [*] --> idle: 窗口打开 / 无 QQ 进程
    idle --> starting: 点启动（pending=starting, desiredRunning=true）
    starting --> running: 6099 在 45s 内就绪
    starting --> error: 45s 超时 / 脚本异常 / 僵尸
    running --> stopping: 点停止或重启（pending=stopping, desiredRunning=false）
    stopping --> idle: QQ 进程归零（≤20s）
    stopping --> error: 20s 超时（疑似僵尸）
    error --> starting: 点重启/重试（清除错误）
    error --> stopping: QQ>0 时点停止
    error --> idle: 点停止且 QQ=0（手动清除错误）
    running --> starting: 重启序列中的第二阶段
```

**状态推导（优先级从高到低，可直接映射为 `deriveAppState()` 函数）：**

```js
// 输入：pending, desiredRunning, startTimedOut, stopTimedOut, zombie,
//       qqCount, webuiOnline
function deriveAppState(s) {
  if (s.pending === 'starting') return 'starting';
  if (s.pending === 'stopping') return 'stopping';
  if (s.startTimedOut || s.stopTimedOut || s.zombie) return 'error';
  if (s.desiredRunning && !(s.qqCount > 0 && s.webuiOnline)) return 'error';
  if (s.qqCount > 0 && s.webuiOnline) return 'running';
  if (s.qqCount > 0 && !s.webuiOnline) return 'error'; // QQ 在但内核没起来
  return 'idle';
}
```

| 状态 | 进入条件 | 退出条件 | 托盘图标 | 底栏状态文案 |
|---|---|---|---|---|
| idle 未启动 | QQ=0 且 desiredRunning=false 且无错误标志 | 点启动 | 灰褐（未启动） | `就绪 · 未启动` |
| starting 启动中 | 发出启动脚本，pending=starting | 6099 就绪或超时 | 灰褐（保持上一态） | `启动中… 0–45s` |
| running 运行中 | QQ>0 且 6099 在线 | 点停止/重启或核心掉线 | 橙+绿环 | `运行中` |
| stopping 停止中 | 发出停止脚本，pending=stopping | QQ=0 或超时 | 保持橙（过渡） | `停止中…` |
| error 异常 | 超时/脚本异常/僵尸/核心掉线 | 成功重试或手动停止 | 红+×眼 | `异常 · 查看日志` |

> 关键：**OneBot 与 AstrBot 不参与应用主状态判定**。它们只影响各自灯的明暗与警告条；即使二者全红，只要 QQ>0 且 6099 在线，应用仍为 `running`（对应验收 #6「未启动 AstrBot 时灯变红但不崩溃」）。

### 2.2 四态灯判定与刷新

**统一刷新：1500ms 轮询（A 方案 timer.Interval=1500 已验证）。** 探测异步并发，单个探测超时 300ms。

| 灯 | 判定表达式（真=正常） | 探测方法 | 正常文案 | 异常文案 | 过渡文案 |
|---|---|---|---|---|---|
| QQ 进程 | `qqCount > 0` 且 `!zombie` | `tasklist /FI "IMAGENAME eq QQ.exe"` 计数；再查线程数，==1 且 `taskkill` 失败 → zombie | `运行中 N`（N=进程数） | `未运行` / `异常`（僵尸） | `启动中…` / `检测中…` |
| WebUI 6099 | `tcpConnect('127.0.0.1',6099,300ms)` | TCP connect（A 方案 `PortOpen`） | `在线` | `未监听` | `检测中…` |
| OneBot 链路 | `∃ conn: conn.State==='Established' && conn.RemotePort===6199` | `GetActiveTcpConnections()`；**不是** 6199 listening（AstrBot 自己也 listen 6199，会造成假阳性） | `已连接` | `未连接` | `检测中…` |
| AstrBot 6185 | `tcpConnect('127.0.0.1',6185,300ms)` | TCP connect | `在线` | `未启动` | `检测中…` |

**灯的状态映射（视觉令牌见 Phase 1 §2.1.3，本文只定义逻辑）：**

```
灯状态 = 
  if (appState==='starting' && 该灯未就绪)      → 'transitional'  // 空心圆 + 2s 呼吸 + 过渡文案
  else if (判定表达式为真)                       → 'ok'            // 实心圆 + 描边环 + 常亮 + 正常文案
  else if (该灯未配置 / token 缺失)              → 'unavailable'   // 空心圆 + 中心横杠 + 静止 + "未配置"
  else                                           → 'error'         // 实心圆 + 描边环 + 常亮不闪 + 异常文案
```

**呼吸规则（严格）：** 只有 `transitional` 允许 2s 呼吸；`error` 与 `ok` 一律常亮；`prefers-reduced-motion: reduce` 时 `transitional` 也改为常亮（靠形状+文字区分）。**禁止**任何高频闪烁（光敏风险，WCAG 2.3.1）。

**OneBot 假阳性防护（高风险点）：** 判定必须检查 `RemotePort === 6199` 且 `State === Established`，不可用「6199 端口 listening」替代。AstrBot 的 aiocqhttp 适配器作为**客户端**连向 NapCat 的 6199，方向是出站连接。

### 2.3 按钮启用矩阵

图例：`✓` 可用　`✗` 禁用（`disabled` + `aria-disabled=true`）　`✓*` 可用但文案变化　`△` 条件可用（见注）

| 按钮 | idle | starting | running | stopping | error |
|---|---|---|---|---|---|
| 启动（主按钮） | ✓ | ✗* 文案「启动中…」+ spinner | ✗ | ✗ | ✓（重试入口） |
| 停止（危险按钮） | ✗ | ✗ | ✓ | ✗* 文案「停止中…」+ spinner | △ `qqCount>0` 时 ✓，否则 ✗ |
| 重启 | ✗ | ✗ | ✓ | ✗ | △ `qqCount>0` 时 ✓ |
| 雪猫控制台（6099） | ✗ | ✗ | ✓ | ✗ | △ `webuiOnline` 时 ✓ |
| AstrBot（6185） | ✓（可拉起） | ✓ | ✓ | ✓ | ✓ |
| 快速登录徽章 | ✗ | ✗ | △ `webuiOnline` 时 ✓ | ✗ | ✗ |
| 复制 OneBot 地址 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 复制 Token | ✓ | ✓ | ✓ | ✓ | ✓ |
| 打开目录 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 编辑配置（✎/配置文件） | ✓ | ✓ | ✓ | ✓ | ✓ |
| 开机自启勾选 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 扫码登录入口 | ✗ | ✗ | △ `webuiOnline` 时 ✓ | ✗ | ✗ |

**与 A 方案的对齐说明：** A 方案 `btnStart.Enabled = !startPending && qq==0`、`btnStop.Enabled = !stopPending && qq>0`、`btnRestart.Enabled = !startPending && qq>0`。本矩阵在其基础上补充了 error 态的「重试/恢复」语义与 WebUI/AstrBot 入口的条件约束，逻辑同源。

**禁用态必须给原因**：禁用按钮需带 `title`/tooltip 说明，例如禁用「雪猫控制台」tooltip = `WebUI 就绪后可用`；禁用「快速登录」tooltip = `需先启动并等待 WebUI 在线`。禁止只灰掉不解释（Nielsen：帮助用户识别、诊断、恢复错误）。

### 2.4 竞态处理（高风险，必须实现）

| 竞态 | 触发 | 处理规则（代码条件） | 用户反馈 |
|---|---|---|---|
| 连点启动 | 用户在 starting 态再次点启动/托盘启动/Ctrl+S | `if (pending !== 'none') return noop;` 忽略，不排队、不重入 | 主按钮已显示「启动中…」+ spinner；无额外 Toast（避免噪声） |
| 连点停止 | 用户在 stopping 态再次点停止 | 同上，`pending` 锁 | 按钮显示「停止中…」 |
| 启停中关窗 | starting/stopping 时点 ✕ 或 Alt+F4 | 关窗执行**最小化到托盘**，不终止进行中任务；任务后台继续 | 完成/超时后经托盘气泡 + 灯更新反馈；首次最小化 Toast「已最小化到托盘」 |
| 启停中托盘退出 | starting/stopping 时点托盘「退出」 | 弹确认框：`当前正在{启动/停止}，退出将中断操作。是否继续？ [取消][退出]`，焦点默认在「取消」 | 选「退出」才清定时器、置 `desiredRunning=false`、真正退出 |
| 启动 45s 超时 | 启动计时器 `ticks>=45` 且 6099 未就绪 | 清 `pending=none`；置 `startTimedOut=true`；`desiredRunning` 保持 true（表示"想开没开成"）；状态→error | 日志 ERROR；Toast「启动超时，请查看日志」；托盘转异常；提供「重试 / 查看日志」 |
| 停止 20s 超时 | 停止计时器 `ticks>=20` 且 `qqCount>0` | 清 `pending=none`；置 `stopTimedOut=true`、`zombie=true`；进入僵尸兜底流程（§3.2 停止流程） | 日志 ERROR/WARN；Toast「检测到无响应的 QQ，已强制结束」 |
| 重启序列中点其他按钮 | restartSequence=true 期间 | 整个重启序列持 `pending` 锁（停止阶段设 stopping，间隔与启动阶段设 starting），所有其他启停入口被拒 | 按钮维持过渡文案，不响应 |
| 状态抖动 | 6099 在就绪边缘反复通断 | 连续 2 次（3s）探测一致才提交灯状态变更；灯变化经 `aria-live` 播报需节流（同状态 30s 内不重复播报） | 避免灯闪烁与读屏噪声 |

---

## 3. 关键交互流程（逐步 + 成功/失败分支）

> 所有流程的调用参数来自规格书 §2 路径表与 §4 接口表。写文件一律 **UTF-8 无 BOM**（`[IO.File]::WriteAllText(p, s, new UTF8Encoding(false))`），禁止 PowerShell 5.1 `Get-Content -Raw`（默认 GBK，已踩坑）。

### 3.1 启动流程

```mermaid
flowchart TD
    A[点启动 / Ctrl+S / 托盘启动] --> B{pending==none?}
    B -->|否| Z[noop 忽略]
    B -->|是| C{前置校验}
    C --> C1{Shell 目录存在?}
    C1 -->|否| E1[错误: 运行时缺失, 禁用启动]
    C1 -->|是| C2{uin != 3862317498?}
    C2 -->|否| E2[错误: 账号禁止操作]
    C2 -->|是| C3{启停脚本存在?}
    C3 -->|否| E3[错误: 脚本缺失]
    C3 -->|是| D[置 pending=starting, desiredRunning=true]
    D --> D1[清 startTimedOut/zombie 标志; UI 进 starting]
    D1 --> D2[日志 INFO: 启动雪猫（账号 …）…]
    D2 --> F[异步执行 snowcat-run.ps1 -QqUin uin]
    F --> G[1s 计时器检查 6099 + 1.5s 轮询四灯]
    G --> H{45s 内 6099 就绪?}
    H -->|是| I[清 pending; 日志 OK: WebUI 已就绪]
    I --> J[状态→running; Toast 启动完成; 托盘转运行]
    H -->|否/超时| K[清 pending; startTimedOut=true; 状态→error]
    K --> L[日志 ERROR: 启动超时; Toast + 重试/查看日志]
    F -->|脚本抛异常| M[清 pending; 状态→error; 日志 ERROR 含 ex.Message]
```

**实现要点：**
1. 脚本调用（对齐 A 方案 `RunScript`）：`powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "<RunScript>" -QqUin <uin>`，`WorkingDirectory=Root`，`UseShellExecute=false`，`CreateNoWindow=true`，异步不等待。
2. 启动计时器与 6099 检查：`if (ticks>=45 || PortOpen(6099)) { stop; pending=none; log(...); derive(); }`（A 方案 DoStart 同款）。
3. 成功判定以 **6099 就绪**为准，而非「脚本进程退出」（脚本可能提前返回）。
4. 失败分支不清空日志，保留现场供排障；错误 Toast 停留 5s（比普通 3s 长）。

### 3.2 停止流程

```mermaid
flowchart TD
    A[点停止 / Ctrl+Shift+Q / 托盘停止] --> B{pending==none 且 qqCount>0?}
    B -->|否| Z[noop]
    B -->|是| C[置 pending=stopping, desiredRunning=false]
    C --> C1[UI 进 stopping; 日志 INFO: 停止雪猫…]
    C1 --> D[异步执行 snowcat-run.ps1 -Stop]
    D --> E[1s 计时器检查 QQ 进程数]
    E --> F{20s 内 QQ 归零?}
    F -->|是| G[清 pending; 日志 OK: 已停止]
    G --> H[状态→idle; Toast 已停止; 托盘转灰褐]
    F -->|否, qqCount>0| I[置 stopTimedOut=true, zombie=true]
    I --> J[僵尸兜底: 调 repair-qq/kill-final.ps1 的 TerminateProcess 逻辑]
    J --> K{强制结束后 QQ 归零?}
    K -->|是| G
    K -->|否| L[清 pending; 状态→error; 日志 ERROR: 僵尸 QQ 无法结束; Toast 手动处理]
```

**实现要点：** 停止不需要二次确认（可恢复、可逆）。危险按钮仅做视觉区分（`--danger-fill`），不增加点击成本。僵尸兜底是必须项（踩坑 #3：1 线程杀不掉的僵尸会导致下次启动报"文件已损坏"）。

### 3.3 重启流程（高风险，二次确认）

```mermaid
flowchart TD
    A[点重启 / Ctrl+R / 托盘重启] --> B{pending==none 且 qqCount>0?}
    B -->|否| Z[noop]
    B -->|是| C[弹二次确认: 重启将结束 QQ 并重新注入, 约 15 秒]
    C -->|取消| X[关闭确认框, 焦点返回重启按钮]
    C -->|确认| D[restartSequence=true; 置 pending=stopping]
    D --> E[执行停止流程（§3.2），但抑制其 Toast 与状态回 idle]
    E --> F[QQ 归零后等待 1.5s 释放端口]
    F --> G[置 pending=starting; desiredRunning=true; 清错误标志]
    G --> H[执行启动流程（§3.1）]
    H -->|成功| I[restartSequence=false; 日志 OK: 重启完成; Toast]
    H -->|失败| J[restartSequence=false; 状态→error; 走启动失败分支]
```

**实现要点：**
- 确认框文案：`重启将结束当前 QQ 并重新注入，约需 15 秒，期间机器人短暂离线。是否继续？` 按钮 `[取消][确认重启]`，焦点默认在「取消」。
- 重启序列全程持 `pending` 锁（停止阶段 stopping、间隔与启动阶段 starting），期间任何启停入口被拒。
- 停止阶段只复用脚本调用与 QQ 归零等待，**不显示「已停止」Toast、不把状态置 idle**（否则用户会看到短暂的"已停止"误导）。
- 延迟 1.5s 再启动，避免 6099/6199 端口 TIME_WAIT 导致新实例绑定失败（A 方案用 6s，本规范取 1.5s 可在 Phase 3 压测调整，验收 #5 连启停 5 次验证）。

### 3.4 扫码登录流程

前置：`appState==='running' && webuiOnline`。否则入口禁用（tooltip「需先启动并等待 WebUI 在线」）。

**0) 鉴权（所有 WebUI 接口的公共前置）：**
```
token = readJson(config/webui.json).token            // UTF-8 无 BOM
hash  = sha256(token + ".napcat").toLowerCase()      // 小写 hex
POST http://127.0.0.1:6099/api/auth/login
  body { "hash": hash }
  → { code:0, data:{ Credential:"<256字符>" }, message:"success" }
后续请求头：Authorization: Bearer <Credential>
```
Credential 缓存在内存，失效时（接口返回登录态失效）自动重新 login 一次。

**流程：**

```mermaid
flowchart TD
    A[点扫码登录] --> B[打开二维码弹层; 二维码区显示占位+spinner]
    B --> C[POST GetQQLoginQrcode]
    C -->|成功 {qrcode:URL}| D[前端 qrcode 库本地渲染 220x220 二维码]
    D --> E[启动 60s 倒计时 + 2s 轮询 CheckLoginStatus]
    E --> F{qrLoginAccepted && isLogin?}
    F -->|是| G[POST GetQQLoginInfo 取 uin/nick]
    G --> H[关弹层; 刷新账号摘要; Toast 登录成功; 停定时器]
    F -->|否, 倒计时到 0| I[自动重新 GetQQLoginQrcode; 重置 60s]
    I --> J[弹层内轻提示: 二维码已刷新]
    F -->|loginError 非空 / 请求失败| K[弹层内显示错误文案 + 重试按钮; 停倒计时]
    C -->|失败| K
    A -.用户点✕/遮罩/Esc.-> L[停止轮询与倒计时; 关弹层; 焦点返回入口]
```

**实现要点：**
1. `qrcode` 内容是 URL（非二维码图片二进制），必须由前端 `qrcode` 库本地生成；二维码白底静区 12px，**不加圆角、不加品牌色着色**（否则扫不出）。
2. `CheckLoginStatus` 返回字段：`{isLogin, loginPhase, qrLoginAccepted, coreReady, qrcodeurl, loginError}`。`qrLoginAccepted:false + loginPhase:"waiting_qrcode"` = 等扫码（正常态，不算错误）。
3. 60s 倒计时：`--brand-ink` mono 显示；到 0 自动刷新二维码并重置（不要求用户点）。刷新期间显示占位 spinner。
4. 关闭弹层必须**清理定时器**（轮询 + 倒计时），避免泄漏与后台噪声。
5. 无障碍：弹层 `role=dialog; aria-modal=true`，二维码 `role=img` 且 `alt="QQ 登录二维码"`，倒计时 `aria-live=off`（避免每秒播报），刷新/成功/失败用 `aria-live=polite` 播报。

### 3.5 快速登录流程

前置：`appState==='running' && webuiOnline`（鉴权同 §3.4 步骤 0）。

1. 点「快速登录」徽章 → `POST /api/QQLogin/GetQuickLoginList` → `["<uin>", ...]`。
2. 分支列表为空 → Toast `暂无可快速登录的账号，请使用扫码登录`，不弹选择。
3. 分支列表非空 → 弹出锚定浮层列出 uin（当前配置 uin 置顶并标记「当前」）；用户选一个 → `POST /api/QQLogin/SetQuickLogin` body `{uin}`。
   - 成功 → Toast `正在快速登录 …`，转 2s 轮询 `CheckLoginStatus`；`isLogin=true` 后刷新账号摘要、关浮层。
   - 失败（返回 `登录态已失效，请重新登录。`）→ Toast 该原文 + 建议「改用扫码登录」，并主动打开扫码弹层（降低用户操作成本）。
4. 无障碍：浮层用 `role=listbox`，方向键选择、Enter 确认、Esc 关闭、焦点返回徽章。

### 3.6 打开 WebUI（6099，v1.1 三形态）

前置：内嵌视图要求 `webuiOnline && authReady`（见 §10.7）；外开独立窗口/浏览器要求 `webuiOnline`（见 §2.3 禁用矩阵）。

**三种形态与触发入口：**

| 形态 | 触发入口 | 行为 | 窗口尺寸 |
|---|---|---|---|
| **内嵌 WebUI 视图**（默认） | 控制台「雪猫控制台」按钮、视图导航标签 `[WebUI]`、各摘要深链按钮 | 切到 WebUI 视图并完成自动鉴权（§10.7），加载目标路由 | 记住的用户尺寸，默认 1200×800 |
| **外开独立窗口** | WebUI 视图工具条「外开」按钮、托盘「打开 WebUI（独立窗口）」 | `Process.Start(EdgeExe, "--app=" + url + " --window-size=1280,860")`；无地址栏，体验接近原生；不销毁内嵌会话 | 1280×860 |
| **默认浏览器** | 内嵌工具条「在浏览器中打开」、Edge 缺失时自动降级 | `Process.Start(url)` 用系统默认程序打开 | 由浏览器决定 |

1. 日志 INFO `已打开 <url>`；抛异常 → 日志 ERROR `打开失败：<msg>` + Toast `打开失败，请检查浏览器或 WebView 环境`。
2. `static/` 缺失时页面白屏（踩坑 #10）：入口禁用已规避大部分场景；仍白屏时日志补 WARN `WebUI 静态资源可能缺失，检查 <Shell>\static\`，Toast 建议「检查 Shell 目录完整性」。
3. 深链规则（从控制台摘要跳到具体路由）见 **§10.3**；鉴权与失败重试见 **§10.7**；WebView2 缺失兜底见 **§10.8**。

### 3.7 打开 AstrBot（6185）

1. 点「AstrBot」→ 检测 `tcpConnect(6185)`。
2. 在线 → 默认浏览器打开 `http://127.0.0.1:6185`（不用 `--app`，与 A 方案一致）。
3. 未在线 → 检查 `Cfg.AstrBotExe` 是否存在：
   - 存在 → `Process.Start(exe)` 拉起，日志 INFO `正在启动 AstrBot，请稍候…`；轮询 6185 最多 15s：起来后打开面板；超时则仍打开 URL（让用户看到加载页）+ Toast `AstrBot 启动较慢，面板将在就绪后显示`。
   - 不存在 → 日志 ERROR `找不到 AstrBot：<path>` + Toast `未找到 AstrBot，请在设置中检查路径`。
4. AstrBot 灯的 `未启动` 不阻塞本入口（点击即尝试拉起）。

### 3.8 复制 Token

1. 点配置摘要 token 旁复制图标 → 读 `<Shell>\config\webui.json` 的 `token` 字段（UTF-8 无 BOM）。
2. 成功 → 写剪贴板（`navigator.clipboard.writeText` 或 Electron `clipboard.writeText`），Toast `已复制 WebUI token`，3s 消失。
3. 失败（文件缺失/JSON 解析失败/编码错误）→ Toast `读取 token 失败：<原因>` + 日志 ERROR，不清剪贴板。
4. 复制成功后焦点保持在复制按钮，不跳走（便于连续操作）。

### 3.9 配置编辑保存（重启生效）

1. 点配置摘要 ✎ 或「配置文件」→ 打开设置模态（480px，r12，`aria-modal=true`），焦点落在第一个输入框。
2. 字段分组（v1.1 扩展为多分组设置模态）：
   - 账号：UIN（纯数字，禁止 3862317498）
   - 链路：OneBot WS 地址（`ws://` 开头校验）、端口（可选）
   - WebUI：token（明文可编辑，保存后在摘要掩码显示 `••••a1`）、主题（浅色/深色/跟随系统，若实现）
   - 路径：AstrBot 程序路径、Root 路径
   - **B 类设置分组**（v1.1）：关窗行为偏好（托盘/退出）、通知与离线策略、更新源、数据目录、凭据存储状态、SSH/Docker 入口——每项形态见 §11，未实现项显示「入口 + 状态 + 提示」而非隐藏
3. 校验（保存前）：UIN 非数字或命中禁号 → 字段下方 `--danger-ink` 12px 提示，阻断保存；WS 非 `ws://` → 提示；路径为空 → 提示。
4. 保存 → 写配置文件（UTF-8 无 BOM）→ 关闭模态 → Toast `已保存，重启内核后生效`（含"重启生效"是 P1 硬要求）→ 摘要刷新。
5. 失败 → 模态内显示错误，不关闭，焦点移到出错字段。
6. 取消 → 丢弃修改，关闭模态，焦点返回 ✎/配置文件按钮。
7. **高风险提示**：若修改 UIN，检测 `<Shell>\config\onebot11_<新uin>.json` 是否存在，不存在则在保存确认时追加提示 `该 UIN 对应的内核配置文件不存在，重启后可能无法连接 OneBot`。
8. 开机自启（写 `HKCU\...\Run` 键 `SnowCatShell`）是主界面独立勾选框，不放在设置模态，勾选即生效（对齐 A 方案 `ApplyAutoStart`）。

### 3.10 托盘菜单与关窗行为

**关窗（点 ✕ / Alt+F4 / Ctrl+W）：** 一律 `event.preventDefault()` + `window.hide()`，不退出进程。首次最小化 Toast `已最小化到托盘，双击图标可显示`；日志与状态轮询继续。

**托盘图标交互：**
- 左键单击：显示/隐藏切换
- 左键双击：显示并聚焦（`show() + focus()`）
- 右键：弹出菜单

**右键菜单项及启用态（v1.1 扩展，与主窗口矩阵一致）：**

| 菜单项 | 启用条件 | 动作 | 优先级 |
|---|---|---|---|
| 显示控制台 | 总是 | 显示主窗口并切到控制台视图 | P0 |
| 显示 WebUI | `webuiOnline && authReady` | 显示主窗口并切到 WebUI 视图（§10） | P0 |
| —分隔— | — | — | — |
| 启动 | `pending==none && qqCount===0` | 同 §3.1 | P0 |
| 停止 | `pending==none && qqCount>0` | 同 §3.2 | P0 |
| 重启 | `pending==none && qqCount>0` | 同 §3.3 | P0 |
| —分隔— | — | — | — |
| 打开 WebUI（独立窗口） | `webuiOnline` | 同 §3.6 外开形态（Edge `--app`） | P1 |
| 打开 AstrBot | 总是 | 同 §3.7 | P1 |
| 设置 | 总是 | 打开设置模态（含 B 类分组，§11） | P1 |
| —分隔— | — | — | — |
| 退出 | 总是 | 先走退出前安全检查（§11.12）；若 pending 中先弹中断确认（§2.4）；否则清定时器、置 desiredRunning=false、真正退出 | P0 |

> 菜单项数量增多后仍保持「高频在上、低频在下、退出永远最后」分组；只读入口不因功能未实现而隐藏——未实现项以禁用态 + tooltip 说明（对齐 §11 的「入口 + 状态 + 提示」原则）。

**图标三态映射（Phase 1 §5）：** `idle`→灰褐；`running`→橙+绿环；`error`→红+×眼；`starting/stopping`→保持进入前的图标（过渡态不新增图标，避免闪烁）。

### 3.11 单实例冲突提示

1. 启动时创建具名互斥锁 `Mutex("SnowCatShell_SingleInstance", out createdNew)`。
2. `createdNew===false` → 说明已有实例：
   - 尝试 `ShowWindow(hwnd, SW_RESTORE) + SetForegroundWindow(hwnd)` 激活已有窗口；
   - 并弹 Toast/气泡 `控制台已在运行，已为你切换到现有窗口`；
   - 本实例立即退出，不加载 UI、不重复轮询、不重复启停脚本。
3. 若无法激活窗口（权限/句柄失败）→ `MessageBox` `SnowCat 控制台已在运行，请勿重复启动。`。
4. 不可因单实例冲突而杀掉已有实例（避免误中断正在进行的启停）。

---

## 4. 异常、空态、加载态文案表

> 每条含：场景 / 触发条件 / 用户可见文案（简体中文，克制工程化）/ 建议动作 / 日志级别 / 日志文案。日志级别遵循：`INFO` 常规、`OK` 成功、`WARN` 可恢复异常、`ERROR` 需人工介入。

### 4.1 异常态

| # | 场景 | 触发条件 | 用户可见文案 | 建议动作 | 日志级别 | 日志文案 |
|---|---|---|---|---|---|---|
| 1 | QQ 未启动（正常 idle） | `qqCount===0 && !desiredRunning && 无错误` | `QQ 未运行`（灯：未运行）；底栏 `就绪 · 未启动` | 点击「启动」 | INFO | `控制台就绪，雪猫未启动` |
| 2 | WebUI 45s 超时 | `ticks>=45 && !PortOpen(6099)` | `启动超时：WebUI 6099 未在 45 秒内就绪` | 查看日志 / 重试 / 检查 `nc-boot.log` | ERROR | `启动超时：WebUI 6099 未在 45s 内就绪，请查看 nc-boot.log` |
| 3 | OneBot 未连接 | `!(∃ conn: Established && RemotePort===6199)` | `OneBot 链路未连接`（灯：未连接） | 确认 AstrBot 的 aiocqhttp 适配器已启用；检查 6199 出站连接 | WARN | `OneBot 链路未连接（未检测到到 6199 的已建立连接）` |
| 4 | AstrBot 未启动 | `!PortOpen(6185)` | `AstrBot 未启动`（灯：未启动） | 点击「AstrBot」一键拉起 | WARN | `AstrBot 6185 未响应，可点击入口启动` |
| 5 | 内核 config 缺失 | `!exists(config/webui.json) \|\| !exists(config/onebot11_<uin>.json)` | `内核配置缺失：<文件名>`，启动按钮禁用 | 检查便携部署 / 重新运行部署脚本 | ERROR | `内核配置缺失：<path>，无法读取 token 或 OneBot 配置` |
| 6 | Shell 目录缺失 | `!exists(Cfg.ShellDir)` | `未找到 SnowCat 运行时，请先完成便携部署`，启动按钮禁用 | 检查路径 `Q:\机器人\bot\SnowCat.Portable\...\Shell` | ERROR | `运行时目录缺失：<ShellDir>` |
| 7 | 僵尸 QQ | `qqCount>0 && 线程数===1 && taskkill 失败` | `检测到无响应的 QQ 进程（僵尸），已强制结束` | 若反复出现，检查 QQ 版本是否 9.9.37-54395 | ERROR | `僵尸 QQ 进程（PID <pid>），已用 TerminateProcess 结束` |
| 8 | 账号 3862317498 禁止操作 | `uin==='3862317498'` | `账号 3862317498 已被禁止操作，请改用 2129440169`，启动/重启禁用 | 在设置中更改 UIN | WARN | `检测到禁止账号 3862317498，已禁用启停操作` |
| 9 | 文件编码错误 | 读 JSON 出现替换字符 `U+FFFD` / 解析抛异常 | `配置文件编码错误（需 UTF-8 无 BOM）：<文件名>` | 用 UTF-8 重新保存；勿用 PowerShell 5.1 默认读取 | ERROR | `配置读取失败：<path>，疑似非 UTF-8 编码` |
| 10 | 启停脚本缺失 | `!exists(Cfg.RunScript)` | `启停脚本缺失：<path>`，启动/停止/重启禁用 | 检查 `SnowCat.Portable\tools\build\` 目录 | ERROR | `启停脚本不存在：<RunScript>` |
| 11 | 外部启动的 QQ | `!desiredRunning && qqCount>0` | `检测到 QQ 正在运行（非本控制台启动）` | 可用「停止」接管，或直接操作 | INFO | `检测到外部 QQ 进程，当前控制台未发起启动` |
| 12 | WebUI 静态资源缺失 | 6099 在线但页面白屏（用户反馈/可选探测 `static/`） | `WebUI 页面可能无法加载，请检查 Shell 目录` | 检查 `<Shell>\static\`（踩坑 #10） | WARN | `WebUI 静态资源可能缺失：<ShellDir>\static\` |
| 13 | WebUI 未就绪（视图占位） | `!webuiOnline && 用户切到 WebUI 视图` | 占位页主文案 `WebUI 尚未就绪`，副文案 `请先启动雪猫，或等待 6099 端口开放`；按钮 `[去启动] [重试连接]` | 点「去启动」回控制台执行 §3.1；「重试连接」重探 6099 | INFO | `WebUI 视图占位：6099 未就绪` |
| 14 | 自动鉴权失败 | `authReady===false`（login 非 `code:0` / 网络失败 / token 读取失败） | `WebUI 鉴权失败：<原因>`；按钮 `[重试鉴权] [在浏览器中打开]` | 检查 `webui.json` token；若开了 2FA/Passkey 改走 WebUI `/web_login` | ERROR | `WebUI 自动鉴权失败：<reason>，token 来源 <path>` |
| 15 | WebView2 运行时缺失 | `webview2Available===false` | `缺少 WebView2 运行时，无法内嵌 WebUI`；按钮 `[安装 WebView2] [改用独立窗口]` | 打开 `https://developer.microsoft.com/en-us/microsoft-edge/webview2`；或降级 Edge `--app` | ERROR | `WebView2 运行时缺失，已降级外开` |
| 16 | SSE/WS 长连接断开 | WebView 内 `EventSource`/`WebSocket` 异常且 3 次重连失败 | 视图内轻提示 `实时连接已断开，正在重试…`；不遮挡页面 | 自动指数退避重连；仍失败则提示刷新视图 | WARN | `WebUI 实时连接断开：<endpoint>，重试 <n>/3` |
| 17 | 更新/组件操作失败 | 下载校验 sha256 不符 / 断点续传失败 / 组件安装失败 | `更新失败：<阶段>（<原因>）`；按钮 `[重试] [更换镜像] [查看日志]` | 切换镜像源；查看 `update-failures.jsonl` | ERROR | `更新流程失败：<stage>：<reason>` |
| 18 | B 类高级功能未实现 | 用户点 SSH/Docker 等高级入口，`implState==='entry_only'` | `该功能当前版本仅提供入口，尚未启用`；状态标 `规划中` | 不隐藏入口；提示可用替代（如手动 SSH） | INFO | `B 类入口触达：<feature>，当前为入口占位` |

### 4.2 加载态

| 场景 | 用户可见文案 | 视觉 | 无障碍 |
|---|---|---|---|
| 启动中 | 主按钮 `启动中…`；底栏 `启动中… 0–45s`；未就绪灯显示 `检测中…` | spinner 12px `--brand` + 灯 2s 呼吸（仅 transitional） | `aria-busy=true`，读屏播报「正在启动」一次，不每秒重复 |
| 停止中 | 主按钮区 `停止中…`；底栏 `停止中…` | spinner + 灯过渡 | 同上 |
| 检测中（轮询首次） | 灯 `检测中…` | 空心圆 + 呼吸 | 静默，1.5s 后提交真实态 |
| 二维码加载 | 弹层内 `正在获取二维码…` | 220×220 `--surface-sunken` 占位 + 20px spinner | `aria-live=polite` 一次 |
| 快速登录中 | Toast `正在快速登录 …` | Toast + spinner | `role=status` |
| AstrBot 拉起中 | Toast `正在启动 AstrBot，请稍候…` | Toast | `role=status` |

### 4.3 空态

| 场景 | 用户可见文案 | 视觉要点 |
|---|---|---|
| 日志为空 | 主文案 `暂无日志`，副文案 `启动后将在此显示运行日志` | 日志框居中；猫脸简笔 40px 描边 `--border-strong`；无大面积插画 |
| 无可快登账号 | Toast `暂无可快速登录的账号，请使用扫码登录` | Toast 3s |
| 配置摘要未就绪 | 字段显示 `—` 占位，不显示 `undefined/null` | 静态文本，掩码位显示 `••••` |

### 4.4 日志区约定（对齐 C5）

- 时间戳：`HH:mm:ss`，由 UTC 解析后 **+8 小时**，日志标题右侧固定标注 `UTC+8`（底部栏亦有）。格式示例：源 `2026-11-24T11:31:33Z` → 展示 `19:31:33`。
- 列宽：时间戳 60px / 等级 52px / 正文 flex，CSS Grid，禁用空格拼接。
- 着色：仅 `WARN`（`--warning-ink`）/ `ERROR|FAIL`（`--danger-ink`）行着色 + 左侧 2px 标记；`INFO`/`OK`/`DEBUG` 用正文色。单屏着色行 ≤3。
- 自动滚动：新日志追加时若用户已在底部则自动滚到底；用户上滚后显示「回到底部」浮标（32px），不再强制滚动。
- `DEBUG` 默认折叠（筛选器 `INFO▾` 含 `INFO / WARN / ERROR / DEBUG` 选项）。

---

## 5. 键盘与无障碍交互

### 5.1 Tab 顺序（严格按视觉从上到下、从左到右）

```
1. 顶条：最小化 → 最大化 → 关闭
2. 账号摘要：快速登录徽章 → OneBot 地址复制图标
3. 操作区第一行：启动 → 停止 → 重启 → 雪猫控制台 → AstrBot
4. 操作区第二行：打开目录 → 配置文件 → 开机自启勾选 → 复制 Token
5. 配置摘要：编辑（✎）
6. 日志区：日志滚动容器(tabindex=0) → 等级筛选 → 清空 → 复制
7. 底栏：无焦点元素
```

> 四态灯卡片只读不进 Tab（用 `role=status` + `aria-live` 播报）；禁用按钮仍保留在 Tab 序列中（用 `aria-disabled=true` 而非移除，便于读屏用户理解其存在与禁用原因），Phase 3 可按平台习惯决定跳过，但需保持顺序稳定。

### 5.2 快捷键（v1.1：含 WebUI 视图避让）

| 快捷键 | 动作 | 作用域 | 约束 |
|---|---|---|---|
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 切换到下一个/上一个视图 | 全局（含 WebUI 聚焦） | 仅两个视图，循环切换；`preventDefault()` |
| `Ctrl+1` / `Ctrl+2` | 直接切到控制台 / WebUI 视图 | 全局 | 切到 WebUI 时若 6099 未就绪显示占位（§4 #13） |
| `Ctrl+S` | 启动 | **仅控制台视图** | `pending!==none` 时忽略；前置校验同 §3.1 |
| `Ctrl+Shift+Q` | 停止 | **仅控制台视图** | 不二次确认；`qqCount===0` 时忽略 |
| `Ctrl+R` | 重启 | **仅控制台视图** | **必须二次确认**（§3.3）；需 `preventDefault()` 覆盖 Electron 默认刷新 |
| `Ctrl+,` | 打开设置模态 | 全局（模态内忽略） | 打开时焦点进第一个字段 |
| `Ctrl+W` / `Alt+F4` | 关窗 → 最小化到托盘 | 全局 | 必须 `preventDefault()`，不退出；遵循关窗偏好（§11.4） |
| `F5` | 控制台：手动刷新状态；**WebView 聚焦时：放行给页面刷新** | 按焦点归属分流 | 控制台节流 2s；WebView 聚焦时**不 `preventDefault()`**，交内嵌页面（§10.10） |
| `Alt+←` / `Alt+→` | WebUI 视图后退 / 前进 | **仅 WebUI 视图** | 基于 WebView 历史栈；无历史时禁用 |
| `Ctrl+L` | 聚焦 WebUI 地址栏（只读） | **仅 WebUI 视图** | 地址栏只读，不可编辑 URL（防跳转外部站点） |
| `Esc` | 关闭当前模态/弹层/浮层 | 全局 | 无模态时忽略；关闭后焦点返回触发元素；**WebView 聚焦时不拦截**（交给页面） |
| `Tab` / `Shift+Tab` | 正向/反向焦点 | 控制台与工具条；WebUI 内由页面处理 | 模态内循环（焦点陷阱） |
| `↑/↓` | 账号选择浮层内导航；日志容器滚动 | 控制台 | — |
| `Enter` / `Space` | 激活聚焦按钮（原生） | 全局 | 确认框默认焦点在「取消」，避免 Enter 误确认 |

> **避让总则（可直接编码）：** `if (activeView==='webui' && webviewHasFocus && !modalOpen) { 只放行 Ctrl+Tab / Ctrl+1 / Ctrl+2 / Ctrl+, / Ctrl+W / Alt+←→ / Ctrl+L，其余快捷键透传给 WebUI 页面；Ctrl+S/R/Shift+Q/F5/Esc 一律不拦截 }`。这样 WebUI 内的 CodeMirror 编辑器、终端（xterm）、快捷键绑定都不会被外壳抢走。Electron 默认冲突项（`Ctrl+R`/`Ctrl+W`/`F5`）在控制台视图必须 `preventDefault()`；设置模态内除 `Esc` 外全部快捷键禁用。

### 5.3 焦点管理

| 场景 | 规则 |
|---|---|
| 模态打开 | 保存 `document.activeElement`；焦点移到模态第一个可聚焦元素（设置→第一个输入框；二维码→关闭按钮或二维码容器；确认框→「取消」）；`aria-modal=true`；背景设 `inert`（或 `aria-hidden=true`） |
| 模态内 Tab | 焦点陷阱：最后一个元素 Tab → 回到第一个；`Shift+Tab` 反向同理 |
| 模态关闭 | 焦点返回保存的触发元素；清除 `inert` |
| Toast | `role=status`（成功）/ `role=alert`（错误）；不抢焦点，不进 Tab |
| 状态灯变化 | `aria-live=polite` 播报，30s 内同状态不重复；错误态用 `role=alert` 立即播报 |
| 禁用按钮 | `aria-disabled=true` + `aria-describedby` 指向原因 tooltip，读屏可读「启动，不可用，WebUI 就绪后可用」 |

### 5.4 屏幕阅读器播报要点

- 应用状态切换播报合并句：`雪猫运行中。QQ 运行中 1 个进程，WebUI 在线，OneBot 已连接，AstrBot 未启动。`
- 灯变化播报格式：`<灯名>，<状态文案>`，例如 `OneBot 链路，未连接`。
- 错误播报包含建议动作：`启动超时，WebUI 6099 未在 45 秒内就绪。请查看日志或重试。`
- 日志区用 `role=log`，但**默认不在 aria-live 内**（避免高频噪声）；仅 ERROR 行可选播报一次。
- 二维码 `role=img` + `alt="QQ 登录二维码"`；倒计时 `aria-live=off`；刷新/成功/失败 `aria-live=polite`。
- 时间戳读法：带 `UTC+8` 语境，例如 `19 点 31 分 33 秒（UTC+8）`。

### 5.5 `prefers-reduced-motion: reduce`

| 常规动效 | 减弱模式行为 |
|---|---|
| 状态灯 2s 呼吸（transitional） | 改常亮，靠形状（空心圆）+ 文字「检测中…」区分 |
| 按钮 hover `translateY(-1px)` | 取消位移，仅保留背景色变化 |
| Toast 淡入淡出 150ms | 即时显示/消失 |
| spinner 旋转 | 改静态省略号 `…` 或低频（≥2s 周期）指示 |
| 二维码遮罩 `blur(2px)` | 取消模糊，用纯 `--overlay` |

### 5.6 无障碍清单（交付前逐条验收，对齐 Phase 1 §6）

- [ ] 正文对比度 ≥4.5:1；UI 图形/焦点环 ≥3:1（用 `--text-secondary:#7A706C`、`--primary:#BF5738`）
- [ ] 最小字号 ≥12px（正文 13px），150% DPI 下可读
- [ ] 每盏灯三重建码（形状 + 文字 + 颜色）；红绿色盲可区分
- [ ] 所有可聚焦元素 `:focus-visible` 有 2px 焦点环，无裸 `outline:none`
- [ ] 异常灯常亮无闪烁；`prefers-reduced-motion` 已适配
- [ ] 图标按钮可视 28px、热区 ≥32×32、相邻间距 ≥8px
- [ ] 全程可键盘完成启停、登录、配置（无需鼠标）
- [ ] 模态焦点陷阱 + 焦点返回 + 背景 inert 均生效
- [ ] 错误提示含可理解文案与恢复动作，非仅错误码

---

## 6. 响应式与窗口行为

### 6.1 尺寸矩阵（v1.1：双视图独立尺寸）

**控制台视图：**

| 条件 | 布局调整 | 实现要点 |
|---|---|---|
| 基准 720×560 | 七段按 Phase 1 §3.1 尺寸 | 内容区宽 680，左右留白 20，栅格 2 列各 330、gap 20 |
| 高度 ≥640 | 日志区 flex 增长，每 +80px 约 +4 行 | 日志框 `flex:1`，其余段固定高 |
| 高度 <560 | 配置摘要 56→32（单行）；日志标题合并进框内 | 用 CSS `@media (max-height: 560px)`；隐藏配置摘要第二行说明，只留 label+value |
| 宽度 <700 | 配置摘要 3 字段改 2 列换行；状态卡 gap 20→8 | 用 CSS `@media (max-width: 700px)`；配置卡 `grid-template-columns: repeat(2, 1fr)` |
| 最小尺寸 660×540 | 不低于此尺寸（对齐 A 方案 `MinimumSize`） | Electron `minWidth:660, minHeight:540` |
| 最大化 | 允许；内容区横向拉伸，日志占满剩余高度 | 状态卡/操作按钮宽度可增但不无限拉宽（设 `max-width`） |

**WebUI 视图（v1.1 新增）：**

| 条件 | 布局调整 | 实现要点 |
|---|---|---|
| 默认 1200×800 | WebView 占满视图区，顶部内嵌工具条 40px | 比控制台大以适配网络/配置/插件表格；不改变 C1（C1 仅约束控制台视图） |
| 最小 900×600 | 低于此尺寸表格会出现横向滚动 | `minWidth:900, minHeight:600`；窗口被拖小时 WebView 内容自适应 |
| 用户调整后 | 记住该视图的尺寸与位置 | 与控制台视图分别持久化（`windowBounds.console` / `windowBounds.webui`） |
| 视图切换 | 平滑切到目标视图的记忆尺寸 | 若目标显示器放不下，回退到主屏可用区域居中；不销毁 WebView 会话 |
| 最大化 / 全屏 | 允许；WebView 跟随窗口尺寸 | 文件管理拖拽上传、终端 xterm 需要足够高度 |

### 6.2 窗口行为

| 行为 | 规则 |
|---|---|
| 关闭窗口 ✕ / Alt+F4 | 按「关窗行为偏好」执行：默认最小化到托盘（`hide()`），用户可在设置中改为「退出」；进行中任务继续（§11.4） |
| 最小化按钮 | 默认同「关闭」语义（隐藏到托盘）；偏好设为退出时，最小化仍走系统最小化（区分两种意图） |
| 单实例 | 具名 Mutex 互斥；第二实例激活已有窗口后退出（§3.11） |
| 视图尺寸记忆 | **v1.1：控制台与 WebUI 视图分别保存窗口坐标/尺寸**；退出时写配置，下次打开恢复上次使用的视图与尺寸；坐标不在任何显示器内则回退主屏居中 |
| WebView 会话保持 | **v1.1：切换视图不销毁 WebView 会话；仅退出或用户显式「刷新视图」时重建**（重建需重新鉴权，§10.7） |
| 多显示器 | DPI 变化时重算布局，不锁死 px；跨屏拖动后按目标屏 DPI 重新布局 |

### 6.3 DPI 缩放

1. 字体与间距用 `rem`/CSS 变量（Phase 1 §8 已给令牌），避免锁死 px 导致 150% 缩放不可读。
2. Electron 侧监听 `screen` 的 `display-metrics-changed` / `did-change-zoom-factor` 事件，必要时重设 `contentBounds`。
3. 在 100% / 125% / 150% 三档缩放下验证：文字不截断、按钮不重叠、日志列对齐、托盘图标清晰。
4. 托盘图标三尺寸（16/32/48）分别绘制，禁止 48px 缩放生成 16px（Phase 1 §5）。

### 6.4 响应式策略总结（一页速查）

```
高度：  ≥640 → 日志 flex 扩展
        560–640 → 默认
        <560  → 配置摘要压成 32px 单行；日志标题并入框内
宽度：  ≥700 → 状态卡 2 列 330；配置摘要 3 字段
        <700  → 状态卡 gap 收窄；配置摘要 2 列换行
DPI：   100/125/150% 用 rem，图标逐尺寸
关窗：  一律托盘，退出只走托盘菜单
```

---

## 7. 给 Phase 3 的验收检查清单

> 逐条对齐规格书 §8 六条验收标准。每条给「可观测断言 + 验证步骤 + 关联规则」。Phase 3 完成后需逐条打勾。

### 7.1 对照规格书 §8

- [ ] **验收 1（10s 全绿）**：双击 exe → 10 秒内四灯全绿，日志出现 `napcat imported ok` 与 `WebUI 已就绪`。
  - 断言：`deriveAppState()==='running'` 且四灯均 `ok` 且日志含两条关键字；时间戳为 UTC+8。
  - 步骤：冷启动，秒表计时，观察灯与日志。关联 §3.1、§4.4。
- [ ] **验收 2（3s 停止）**：点「停止」→ 3 秒内 QQ 进程归零，灯变红。
  - 断言：`qqCount===0` 且 QQ 灯文案 `未运行`（异常色/形状）；`pending='none'`。
  - 步骤：运行中点停止，观察进程与灯。关联 §3.2、§2.2。
- [ ] **验收 3（15s 重启恢复）**：点「启动」→ 15 秒内恢复全绿，AstrBot 日志出现 `aiocqhttp(OneBot v11) 适配器已连接`。
  - 断言：重启序列完成后四灯全绿；OneBot 判定为 Established 且 RemotePort=6199（非假阳性）。
  - 步骤：停止后点启动/点重启，观察。关联 §3.1、§3.3、§2.2。
- [ ] **验收 4（托盘常驻）**：关窗口 → 进托盘，进程常驻；托盘「退出」才真正退出。
  - 断言：关窗后 `window.isVisible()===false` 但进程存在、轮询继续；托盘退出后进程结束。
  - 步骤：关窗查任务管理器；托盘双击恢复；托盘退出验证进程消失。关联 §3.10。
- [ ] **验收 5（连启停 5 次）**：连续启停 5 次不残留僵尸 QQ，不出现「文件已损坏」。
  - 断言：每轮结束 `qqCount===0` 且无 zombie；第 6 次仍能正常启动；无 "文件已损坏" 日志。
  - 步骤：脚本循环 5 轮启停，末轮检查进程树。关联 §2.4、§3.2、§3.3（僵尸兜底与端口释放）。
- [ ] **验收 6（断网/未启动 AstrBot 不崩溃）**：断网或未启动 AstrBot 时灯正确变红但不崩溃。
  - 断言：AstrBot/OneBot 灯为 error 态（常亮、带文字）；应用主状态仍 `running`；无未捕获异常、无白屏。
  - 步骤：仅启动 SnowCat 不启 AstrBot，观察灯与应用状态。关联 §2.1（依赖灯不参与主状态）、§2.2（异常灯不闪）。

### 7.2 交互与体验附加检查（Phase 3 自检）

- [ ] 按钮启用矩阵在 5 个状态下与 §2.3 完全一致；禁用按钮均有 tooltip 原因。
- [ ] 连点启动/停止被 `pending` 锁幂等拦截，无重复脚本进程。
- [ ] 45s 启动超时、20s 停止超时有兜底计时器，状态转 error 且可重试。
- [ ] 重启有二次确认；确认框默认焦点在「取消」；重启无「已停止」误导 Toast。
- [ ] 四态灯判定用正确方法（OneBot 查 Established+RemotePort=6199，非 listening）。
- [ ] 扫码登录：URL 本地生成二维码、60s 自动刷新、关闭弹层清理定时器、鉴权 hash 正确。
- [ ] WebUI token 摘要掩码显示、复制走 UTF-8 无 BOM 读取。
- [ ] 配置保存写 UTF-8 无 BOM；含「重启生效」文案；改 UIN 有配置文件存在性提示。
- [ ] 单实例冲突：第二实例激活已有窗口后退出，不杀已有实例。
- [ ] 文案表 §4 全部场景有对应实现，无裸错误码暴露给用户。
- [ ] 键盘可完成全部核心操作；模态焦点陷阱与返回正确；`Esc` 关闭模态。
- [ ] `prefers-reduced-motion` 下无呼吸/位移/闪烁；异常灯常亮。
- [ ] 720×560 / ≥640 / <560 / <700 / 100-125-150% DPI 五档布局无截断重叠。

### 7.3 WebUI 内嵌验收（v1.1 新增，对齐 C8）

- [ ] **视图与窗口**：控制台默认 720×560；切到 WebUI 视图变 1200×800（或记忆尺寸）；切回恢复控制台尺寸，两者互不影响；`Ctrl+Tab` 可切换。
- [ ] **全部 14 页可打开**：从 WebUI 视图工具条/侧栏逐一打开 `/`（总览）、`/network`、`/config`、`/logs`、`/debug/http`、`/debug/ws`、`/file_manager`、`/terminal`、`/plugins`、`/plugin_store`、`/extension`、`/about`、`/qq_login`、`/web_login`。
  - 断言：每页 HTTP 200 且无鉴权重定向到 `/web_login`；页面关键文案可见（如「网络配置 - SnowCat WebUI」「插件管理」）。
  - 步骤：启动雪猫→切 WebUI 视图→逐路由导航→观察。关联 §10.3、§10.6。
- [ ] **鉴权透传成功**：`authReady===true`，WebView 内接口自动带 `Authorization: Bearer <Credential>`；token 改动态读 `webui.json`（改 token 后重启视图能重新鉴权）；hash 为小写 hex SHA256(token+".napcat")。
  - 断言：Network 面板无 401；`/auth/check` 通过；未出现登录页（除非用户主动打开 `/web_login`）。
  - 步骤：抓包/WebView devtools 检查请求头；改 token 验证重鉴权。关联 §10.7。
- [ ] **SSE/WS 长连接**：日志页实时日志、总览页 `GetSysStatusRealTime`、插件配置下发、商店安装进度、终端 `/api/ws/terminal` 均能建立长连接并持续收到数据。
  - 断言：连接状态为 open，无跨域/鉴权失败；断网重连有退避（§4 #16）。关联 §10.7、§11.14。
- [ ] **未启动兜底**：QQ 未启动/6099 未就绪时切到 WebUI 视图显示占位页（§4 #13），不白屏、不报错；「去启动」可回控制台执行启动；启动成功后占位自动消失。
- [ ] **鉴权失败兜底**：篡改 token 或停掉 WebUI 后，`authReady===false` 显示 §4 #14 文案 + `[重试鉴权][在浏览器中打开]`；点击重试可恢复。
- [ ] **WebView2 缺失兜底**：模拟无 WebView2 运行时→显示 §4 #15 文案 + 安装链接 + 「改用独立窗口」；Edge `--app` 能打开，不崩溃。
- [ ] **深链可达**：点控制台「配置摘要 ✎」旁的网络入口 → 直达 `/network`；点日志标题「在 WebUI 打开」→ 直达 `/logs`；点账号摘要「详细登录」→ 直达 `/qq_login`；`Alt+←` 可返回。
- [ ] **快捷键避让**：WebUI 视图聚焦 CodeMirror/终端时输入 `Ctrl+S`/`Ctrl+R`/`F5` 不被外壳拦截（触发页面自身行为或无效），`Ctrl+Tab` 仍能切回控制台。关联 §5.2。
- [ ] **外开链路**：WebUI 工具条「外开」用 Edge `--app` 打开独立窗口（1280×860）；Edge 缺失时降级默认浏览器；两种均不销毁内嵌会话。
- [ ] **鉴权双保险（v1.2）**：路径 A `webRequest.onBeforeSendHeaders` 给白名单 origin 注入 Bearer；路径 B `credentialKey` 可配置且实测 `lt.token` 键名（**非字面量 `"token"`**），写入值为 `JSON.stringify(Credential)`；仅关闭路径 B 时 API 仍鉴权成功，证明路径 A 独立生效。关联 §10.7。
- [ ] **失效自动重鉴权（v1.2）**：模拟 401 /「登录态已失效」→ 自动重 login 一次 + reload 一次恢复；再失败才进 `authFailed`；日志无 token 明文。关联 §10.7。
- [ ] **2FA / Passkey（v1.2）**：开启 2FA 时弹 6 位验证码输入框，填入后鉴权成功；Passkey 跳 `/web_login` 手动完成，不自动绕过。关联 §10.7。
- [ ] **白名单与外链（v1.2）**：WebView 内点外链（源码/GitHub/README）→ `shell.openExternal` 外开而非内嵌跳走；手输/脚本导航非白名单 origin 与 `file:`/`javascript:`/`data:` 被拦截；SPA 切页用 `goBack/goForward` 可后退前进。关联 §10.12。
- [ ] **白屏三级检测（v1.2）**：删除 `static/index.html` → 启动禁用入口 + WARN；加载失败/`#root` 空/3s 无 api 成功 → 兜底页 `[重试][检查配置目录][查看日志]`；控制台七段仍可用。关联 §10.5。
- [ ] **焦点分流（v1.2）**：WebView 聚焦时 `F5`/`Ctrl+R` 刷新页面（不关窗）；模态打开时 WebView 设 `inert`+`blur` 不抢焦点；`Esc` 外壳模态优先于 WebUI 模态。关联 §10.10。

### 7.4 B 类桌面能力入口可触达验收（v1.1 新增）

- [ ] **入口不隐藏**：§11 中标注为 P0/P1 的 B 类能力，其界面入口均可在主界面/托盘/设置模态中找到；`implState==='entry_only'` 的高级功能（SSH/Docker/邮件通知等）显示「入口 + 状态 + 提示」（§4 #18），不静默隐藏。
- [ ] **托盘扩展菜单**：显示控制台 / 显示 WebUI / 启动 / 停止 / 重启 / 打开 WebUI 独立窗口 / AstrBot / 设置 / 退出 均可见，启用态符合 §3.10 与 §2.3。
- [ ] **关窗偏好可切换**：设置中「关窗行为」在「最小化到托盘 / 退出」间切换后立即生效；两种行为分别验证（关窗进托盘 or 真退出）。
- [ ] **全局快捷键**：`Ctrl+Tab`/`Ctrl+1`/`Ctrl+2`/`Ctrl+,`/`Ctrl+W` 在两种视图下均按 §5.2 响应。
- [ ] **系统通知**：启停完成/超时/离线时发出系统通知；离线 Webhook/邮件（若实现）配置入口可触达，未实现显示规划中。关联 §11.5。
- [ ] **原生文件/目录选择**：设置中「数据目录」「导入配置」「导出配置」「AstrBot 路径」使用系统原生文件/目录对话框，支持中文路径（UTF-8）。关联 §11.7。
- [ ] **单实例 + 自启对账**：第二实例激活已有窗口后退出；开机自启写 HKCU Run 键 `SnowCatShell`，重启后键仍存在且能 `reconcile` 修复异常项。关联 §3.11、§11.8。
- [ ] **更新中心/组件管理入口**：设置模态中「更新中心」「组件管理」可打开，各阶段状态（检查/预检/下载/校验/安装；检测/安装/卸载）可见；未接入真实后端时显示 `entry_only` 提示而非空白。关联 §11.10/§11.11。
- [ ] **退出前安全检查**：退 bot 有本地/远端 bot 检查提示（若实现），避免直接杀进程；与 §2.4 中断确认合并为一次确认，不弹两次。关联 §11.12。

---

## 8. 高风险交互与降级方案汇总

| 风险 | 后果 | 降级方案 |
|---|---|---|
| 启停竞态（连点/中途关窗/退出） | 重复脚本、状态错乱、残留进程 | `pending` 互斥锁 + 幂等 noop；关窗不停任务；退出先中断确认（§2.4） |
| 启动 45s / 停止 20s 超时 | 卡在中间态 | 兜底计时器强制清锁 + error 态 + 重试入口（§3.1/§3.2） |
| 僵尸 QQ | 下次启动"文件已损坏" | `TerminateProcess` 兜底（kill-final.ps1 逻辑），失败则 error + 手动处理提示（§3.2） |
| 中文路径 + 编码错误 | JSON 损坏、token 读失败 | 全程 UTF-8 无 BOM；禁 `Get-Content -Raw`；读后校验 `U+FFFD`（§3 前言、§4 #9） |
| 账号 3862317498 误操作 | 违反用户明确要求 | 硬校验禁用启停 + WARN 日志（§4 #8） |
| OneBot 假阳性 | 误报"已连接" | 查 Established + RemotePort=6199，不用 listening（§2.2） |
| WebUI 静态资源缺失 | 白屏 | 入口禁用 + 白屏时 WARN 提示检查 `static/`（§3.6、§4 #12） |
| 配置改错导致内核起不来 | 服务不可用 | 保存前字段校验 + UIN 配置文件存在性提示 + 「重启生效」告知（§3.9） |
| Credential 失效 | WebUI 接口全 401 | 自动重新 login 一次，失败再提示（§3.4 步骤 0） |
| 单实例冲突 | 双实例抢端口/重复启停 | 具名 Mutex + 激活已有窗口，本实例退出（§3.11） |
| **WebView 自动鉴权失败（v1.1）** | WebUI 停在登录页，14 页全部不可用 | 主进程动态读 token→hash→login→注入 Bearer；失败显示 §4 #14 + 重试/外开；2FA/Passkey 场景引导 `/web_login`（§10.7） |
| **WebView2 运行时缺失（v1.1）** | 内嵌 WebUI 无法渲染 | 检测运行时→§4 #15 文案 + 安装链接 + Edge `--app` 降级；外开路径始终可用（§10.8） |
| **SSE/WS 长连接断开（v1.1）** | 实时日志/终端/插件进度冻结 | 指数退避重连 3 次 + 轻提示（§4 #16）；仍失败提示刷新视图，不整页重载 |
| **6099 未就绪即切 WebUI 视图（v1.1）** | 白屏/ERR_CONNECTION_REFUSED | 占位页（§4 #13）+ 去启动/重试；不显示浏览器原生错误（§10.5） |
| **WebUI 快捷键与外壳冲突（v1.1）** | 终端/编辑器输入被外壳劫持 | WebView 聚焦且无模态时全局快捷键避让透传（§5.2） |
| **B 类高级功能过度承诺（v1.1）** | 虚假完整、用户误以为可用 | `implState` 显式标注（ready/entry_only/planned），入口不隐藏、状态可见、提示明确（§11.0、§4 #18） |
| **更新失败/校验不符（v1.1）** | 组件损坏、服务不可用 | sha256 校验 + 断点续传 + 多镜像切换 + 失败日志（§4 #17、§11.10） |
| **`lt.token` 键名误用（v1.2）** | 鉴权注入失效、页面停在登录页 | 路径 A webRequest 注入为主（不依赖键名）；路径 B 键名 DevTools 实测 + 可配 `credentialKey`；禁用字面量 `"token"`（那是 WS token）（§10.7） |
| **SPA 切页导航失效（v1.2）** | 返回/前进按钮无效 | `pushState` 不触发 `will-navigate`，显式 `goBack/goForward` + `canGoBack/canGoForward`（§10.4、§10.12） |
| **刷新丢失终端会话（v1.2）** | 用户终端会话被误断 | 软刷新优先；终端会话存在时二次确认（§10.4） |
| **WebView 抢焦点 / 快捷键冲突（v1.2）** | 模态被打断、误关窗 | 按焦点归属分流；模态设 `inert`+`blur`；Esc 外壳优先（§10.10） |

---

## 9. 与视觉/前端的对齐边界

- **本文不定义**颜色 hex、字号、间距、圆角、阴影的具体值——全部引用 Phase 1 §8 的 CSS 变量；交互中出现的视觉描述均以令牌名指代（`--primary`、`--text-secondary`、`--warning-ink` 等）。
- **本文定义**状态判定、按钮启用、流程分支、文案、键盘/无障碍行为、响应式规则、双视图导航与 B 类能力落地形态——这些是 Phase 3 的条件判断与事件处理来源。
- **WebUI 视图内的页面视觉由 6099 自带**（React + Tailwind + HeroUI 雪猫配色），外壳只提供宿主窗口、工具条与占位/错误态，不覆盖、不注入第三方 CSS，避免与内核升级冲突。
- **需主理人裁决的开放项**（未裁决前按本文默认执行）：
  1. ~~关于/排障入口位置~~（v1.1 已定：排障在设置分组，关由 WebUI `/about` 承载）。
  2. 重启两阶段间隔取 1.5s（默认，压测后可调至 6s 对齐 A 方案）。
  3. 禁用按钮是否跳出 Tab 序列（默认保留在序列中，用 `aria-disabled` 说明）。
  4. 深色皮肤是否实现（Phase 1 标为可选，**v1.1 默认仍不实现**；设置中留 `entry_only` 入口）。
  5. **B 类能力本阶段实现范围**：默认 P0/P1 完整实现，`高级` 项（SSH/Docker/邮件/Onboarding/MSI）以 `entry_only` 呈现（§11.0）。
  6. **WebUI 视图默认尺寸**取 1200×800（默认，可按用户屏幕分布调整，§6.1）。

---

## 10. 导航模型（v1.1 新增：双视图 + 内嵌完整 WebUI）

> 依据用户裁决 C8：外壳须具备本地 NapCatQQ Desktop 3.1.8 全部功能；A 类 14 页采用内嵌 WebView 加载 6099，不逐页原生重做。调研证据见 `docs/napcat-desktop-features.md` §1.A。

### 10.1 导航状态模型

```mermaid
stateDiagram-v2
    [*] --> console: 应用启动（默认视图）
    console --> console: 原生操作 / 摘要按钮点击
    console --> webui: [WebUI] 标签 / Ctrl+Tab / Ctrl+2 / 深链
    webui --> console: [控制台] 标签 / Ctrl+Tab / Ctrl+1
    webui --> webui: 路由内导航（含深链，不重建 WebView）
    note right of webui
      webuiState ∈ {unready, authenticating,
      ready, authFailed, webviewMissing}
      切视图只切 activeView，不销毁会话
    end note
```

**两个状态变量（可直接编码）：**

```
activeView   ∈ { 'console', 'webui' }
webuiState   ∈ { 'unready', 'authenticating', 'ready', 'authFailed', 'webviewMissing' }
```

| webuiState | 进入条件 | 视图内容 |
|---|---|---|
| unready | `!webuiOnline` | 占位页（§10.5） |
| authenticating | `webuiOnline && !authReady && 正在 login` | 鉴权加载态（§4.2） |
| ready | `webuiOnline && authReady` | WebView 加载 6099 |
| authFailed | login 失败 | 鉴权失败文案 + 重试（§10.7） |
| webviewMissing | 无 WebView2 运行时 | 缺失文案 + 降级（§10.8） |

### 10.2 视图标签行为

- 位置：控制台顶条 48px 内，标题右侧；WebUI 视图内工具条保留同一组标签（始终可见、可切回）。
- 视觉：选中态用 `--brand-ink` 文字 + 2px `--brand` 下划线；未选中 `--text-secondary`；**不新增视觉令牌**。
- 语义：`role=tablist`，每个标签 `role=tab` + `aria-selected`，内容区 `role=tabpanel` + `aria-labelledby`。
- 切换规则：
  - `console → webui`：若 `!webuiOnline` → `webuiState='unready'` 显示占位；否则进入 `authenticating`（§10.7）。
  - `webui → console`：只改 `activeView`，**WebView 不销毁、不卸载**，会话保留。
  - 连续切换 5 次内不得重建 WebView（性能与会话稳定性）。

### 10.3 控制台摘要深链映射（具体到路由）

> 深链格式：`http://127.0.0.1:6099/webui/#<route>`。点击后 `activeView='webui'` 并导航到目标路由；工具条地址栏显示该完整 URL。

| 控制台触发点 | 目标路由 | 用户预期 | 未就绪时行为 |
|---|---|---|---|
| 顶条「雪猫控制台」主按钮 | `/`（总览） | 打开 WebUI 首页 | 占位页 + 去启动 |
| 账号摘要 uin / 「详细登录」 | `/qq_login` | 扫码/密码/快登/新设备验证 | 占位页 |
| 账号摘要「快速登录」徽章 | `/qq_login`（若原生快登失败时自动深链） | 设备 GUID 等完整流程 | 原生浮层处理 |
| OneBot 地址旁「网络配置」入口 | `/network` | 编辑四类接入点 | 占位页 |
| 配置摘要 ✎ → 「WebUI 设置」 | `/config` | 主题/安全/反检测/备份等 | 占位页 |
| 日志区标题「在 WebUI 打开」 | `/logs` | 实时日志 SSE + 历史 + 下载 | 占位页 |
| 四态灯卡「详情」（右键或悬停操作） | `/`（总览） | 看系统资源与接入点总览 | 占位页 |
| WebUI 工具条「更多」下拉 | 其余 7 页（见 §10.6） | 直达调试/文件/终端/插件/关于等 | 占位页 |
| 托盘「显示 WebUI」 | 上次停留的路由（无则 `/`） | 恢复现场 | 占位页 |

### 10.4 WebUI 内嵌工具条（是否显示的裁决）

| 控件 | 是否显示 | 行为与约束 |
|---|---|---|
| 返回 / 前进 | **显示** | WebUI 是 SPA，切页走 `pushState`，**`will-navigate` 拦不到切页**；必须显式调 `webContents.goBack()/goForward()`，并用 `canGoBack()/canGoForward()` 控制禁用态。无历史时 `aria-disabled=true` + tooltip「没有更早的页面」 |
| 刷新 | **显示，带二次确认或软刷新** | 刷新会重建 SSE（日志/状态）与 WS（`/api/ws/terminal`）长连接，**终端会话可能丢失**。默认软刷新（`location.reload()`）；若检测到终端会话存在则弹确认 `刷新将断开当前终端会话，是否继续？[取消][刷新]`。刷新后需重新鉴权（§10.7） |
| 地址栏 | **显示，只读** | 显示当前完整 URL（含 `#<route>`）；`readonly`，不可输入，防止手输外链绕过白名单；`aria-label="当前 WebUI 地址"`；可点击「复制地址」 |
| 外开（独立窗口） | **显示** | 用 `shell.openExternal` / Edge `--app` 打开 1280×860 独立窗口；**点击前提示「外部浏览器需重新登录」（因无外壳注入的 Bearer）**，确认后打开；不销毁内嵌会话（§3.6、§10.12） |
| 在浏览器中打开 | **显示**（置于外开旁或下拉） | 默认浏览器打开，同样带重新登录提示；Edge 缺失时自动走此项 |
| 14 页快捷入口 | **显示**（下拉或侧栏） | 覆盖 §10.6 全部路由，便于在深层页面间跳转 |
| 视图标签（控制台 / WebUI） | **显示** | 与控制台顶条同一组，始终可切回 |

> 裁决：工具条**全部显示但收紧能力**。`只读地址栏`是关键安全约束——避免手输外部 URL 绕过白名单或造成钓鱼；`goBack/goForward` 而非拦截导航是 SPA 路由的必然要求；刷新与外部打开的会话代价必须有明确提示。完整导航拦截规则见 **§10.12**。

### 10.5 6099 未就绪占位与引导

触发：`activeView==='webui' && !webuiOnline` → `webuiState='unready'`。

| 元素 | 内容 |
|---|---|
| 主文案 | `WebUI 尚未就绪`（13px `--text-secondary`，居中） |
| 副文案 | `请先启动雪猫，或等待 6099 端口开放，然后重试连接` |
| 主操作按钮 | `[去启动]` → 切回控制台视图并触发 §3.1 启动流程 |
| 次操作按钮 | `[重试连接]` → 立即重探 6099（不等待 1.5s 轮询）；成功→`authenticating` |
| 状态提示 | `当前：QQ 未运行 / WebUI 未监听`（取 §2.2 灯状态，避免只说"未就绪"不含原因） |

- 轮询仍以 1.5s 进行；6099 就绪后**不自动跳转**（用户主动切到 WebUI 视图时明确看到了占位，自动跳走会造成困惑），由用户点「重试连接」或再次点 `[WebUI]` 标签进入。
- 占位页不允许显示浏览器原生 `ERR_CONNECTION_REFUSED`（破坏体验且暴露技术细节）。

**白屏三级检测（6099 在线但页面空白，来自调研 §4.5）：** 与 §4 #12 文案联动，避免「页面白屏但外壳看起来正常」。

| 级别 | 时机 | 判定条件 | 处理 |
|---|---|---|---|
| 1 启动前置 | 应用启动 | `<Shell>\static\index.html` 与 `static\assets\` 存在且非空 | 缺失→禁用 WebUI 入口 + 日志 WARN（§4 #12） |
| 2 加载失败 | WebView 加载中 | `did-fail-load` / `render-process-gone`，或 6099 在线但出现 `net::ERR_*` | 判定资源异常，进兜底页 |
| 3 加载后白屏 | `did-finish-load` 后 | 关键 DOM（`#root` 子节点数）为空，或 3s 内无任何 `/api/*` 成功响应 | 判定白屏，进兜底页 |

> 兜底页：`WebUI 页面可能无法加载，请检查 <Shell>\static\` + 按钮 `[重试] [检查配置目录] [查看日志]`；外壳七段保持可用，不整体崩溃；同步写 WARN 日志与 Toast「检查 Shell 目录完整性」。

### 10.6 14 个 WebUI 路由清单（全部可达）

| # | 路由 | 页面 | 核心能力（调研摘要） | 依赖 |
|---|---|---|---|---|
| 1 | `/` | 总览 / 基础信息 | 系统信息、QQ 版本、接入点总览、版本管理、SSE 实时状态 | 6099 + 鉴权 |
| 2 | `/network` | 网络配置 | HTTP/WS/SSE/MCP 四类接入点统一管理、安全警告 | 6099 + 鉴权 |
| 3 | `/config` | 系统配置 | 反检测、主题、2FA/Passkey、备份恢复、SSL、日志配置、进程重启 | 6099 + 鉴权 |
| 4 | `/logs` | 雪猫日志 | 实时日志 SSE、历史日志、级别过滤、下载 | 6099 + 鉴权 + SSE |
| 5 | `/debug/http` | 接口调试 | OneBot v11 接口表、CQ 码构造、示例生成、发送请求 | 6099 + 鉴权 |
| 6 | `/debug/ws` | 实时调试 | WS 连接、事件筛选、消息构造、消息解析 | 6099 + 鉴权 + WS |
| 7 | `/file_manager` | 文件管理 | 浏览/上传/下载/编辑/预览/批量操作/字体上传 | 6099 + 鉴权 |
| 8 | `/terminal` | 系统终端 | xterm、多会话、`/api/ws/terminal` | 6099 + 鉴权 + WS |
| 9 | `/plugins` | 插件管理 | 加载/启停/配置/卸载、配置下发 SSE | 6099 + 鉴权 + SSE |
| 10 | `/plugin_store` | 插件商店 | 发现/搜索/镜像源/安装/更新进度 SSE | 6099 + 鉴权 + SSE |
| 11 | `/extension` | 扩展页面 | 插件注册界面，可新窗口打开 | 6099 + 鉴权 |
| 12 | `/about` | 关于我们 | 上游致谢、MCP/OneBot 接入说明 | 6099 + 鉴权 |
| 13 | `/qq_login` | QQ 登录 | 扫码/密码/快登/新设备验证/设备 GUID | 6099 + 鉴权 |
| 14 | `/web_login` | Web 登录 | Token/TOTP/Passkey/2FA | 6099（鉴权入口本身） |

> 全部 14 页由内嵌 WebView 加载，**外壳不接管、不重绘页面内容**；外壳仅提供入口、鉴权、占位、错误态与窗口宿主。

### 10.7 WebView 自动鉴权（含失败重试）

```mermaid
flowchart TD
    A[进入 WebUI 视图 / 刷新 / 重试鉴权] --> B[读 config/webui.json 的 token]
    B -->|读取失败| E1[authFailed: token 读取失败, §4 #14]
    B -->|成功| C[hash = SHA256(token + '.napcat').toLowerCase]
    C --> D[POST /api/auth/login body hash, 2FA 开启时带 totpCode]
    D -->|code:0, 返回 Credential| F1[注入路径A主: webRequest.onBeforeSendHeaders 给 127.0.0.1:6099 请求加 Bearer]
    F1 --> F2[注入路径B保险: localStorage 预置 JSON.stringify Credential]
    F2 --> G[加载目标路由; authReady=true; webuiState=ready]
    D -->|需要 totpCode| H[弹 6 位验证码输入框, 用户填后重试 login]
    D -->|需要 Passkey| H2[跳 /web_login 让用户手动完成, 不自动绕过]
    D -->|网络失败 / code!=0| E2[authFailed: §4 #14 文案]
    E1 --> R[按钮: 重试鉴权 / 在浏览器中打开]
    E2 --> R
    R -->|重试| A
    R -->|浏览器中打开| O[降级外开, 提示需重新登录, 保留内嵌会话]
    G --> S[SSE/WS 长连接经 webRequest 同样注入 Bearer; 断开按 §4 #16 退避]
    S -->|任一 /api/* 返回 401 或登录态失效| T[自动重 login 一次, 更新注入值, reload 一次]
    T -->|再失败| E2
```

**实现要点（v1.2：双保险，来自调研 §4.1）：**
1. **token 动态读**：每次进入视图、刷新、显式重试时重新读 `config/webui.json`（历史值 `02dc9fe9c828` 会变，禁止硬编码），UTF-8 无 BOM；`token`/`Credential` **只在内存，不写日志、不落盘、不拼进 URL**。
2. **hash 规则**：`SHA256(token + ".napcat")` 的**小写 hex**，与 `[F:index-DiaaLdUu.js]` 的 `Zb.SHA256(t+".napcat")` 一致；body `{hash, totpCode?}`。
3. **注入路径 A（主）**：Electron `session.webRequest.onBeforeSendHeaders`，过滤 `url.startsWith("http://127.0.0.1:6099/")`，设置 `Authorization: Bearer <Credential>`。优点：不依赖前端 localStorage 键名，内核升级改键也不失效；SSE（`EventSourcePolyfill`）与 WS（`/api/ws/terminal`）同样经 webRequest 注入，覆盖全部长连接。
4. **注入路径 B（保险）**：向 WebView `localStorage` 写入 `JSON.stringify(Credential)`（带引号的 JSON 字符串，否则前端 `JSON.parse` 失败），使前端自认已登录、避免被路由守卫弹回 `/web_login`。
   - **关键陷阱**：前端鉴权键是压缩常量 `lt.token`，**静态不可确定**；同文件字面量 `"token"` 是调试页 WS token，**不是鉴权凭据，禁止误用**。须 DevTools → Application → Local Storage 实测确认键名，并做成**可配置项 `credentialKey`**。
5. **2FA / Passkey**：login 需要 `totpCode` 时弹 6 位验证码输入框（外壳原生轻量弹窗）后重试；Passkey 流程跳 `/web_login` 让用户手动完成，**不自动绕过**。
6. **失效处理**：任一 `/api/*` 返回 401 或「登录态已失效」→ 自动重 login 一次、更新 A/B 注入值、`location.reload()` 一次；再失败才进 `authFailed`。
7. **失败文案与动作**：统一 §4 #14，含 `[重试鉴权] [在浏览器中打开]`（后者提示需重新登录）；日志 ERROR 记录原因与 token 来源路径，**不含 token 明文**。
8. **长连接**：实时日志、系统状态、插件配置、商店进度、终端均依赖 SSE/WS，断线后指数退避重连 3 次，仍失败显示 §4 #16 轻提示，不整页重载。
9. **DevTools**：发布版默认关闭 DevTools（会暴露 token 与凭据）；是否开放由主理人裁决（§5.2）。

### 10.8 WebView2 缺失兜底与 Edge `--app` 降级

1. 启动或首次进入 WebUI 视图时检测 WebView2 运行时（Electron 侧读注册表/`webview2Available`）。
2. 缺失 → `webuiState='webviewMissing'`，显示 §4 #15 文案：`缺少 WebView2 运行时，无法内嵌 WebUI`，附 `[安装 WebView2]`（跳 `https://developer.microsoft.com/en-us/microsoft-edge/webview2`）与 `[改用独立窗口]`。
3. `[改用独立窗口]` → 若 `Cfg.EdgeExe` 存在则 `Edge --app` 打开（§3.6），否则默认浏览器；**降级不影响控制台视图的 P0/P1 原生能力**。
4. 日志 ERROR 记录 `WebView2 运行时缺失，已降级外开`；不因此阻止应用启动。

### 10.9 外开与多窗口协同

- 内嵌会话与外开窗口**互不销毁**：外开只是 `Process.Start`，内嵌 WebView 继续存活；用户可两边同时使用（注意 WebUI token 若被一端修改，另一端下次请求会 401，按 §10.7 自动重 login）。
- 外开窗口不纳入单实例 Mutex 管辖（那是控制台实例的锁），避免误杀。

### 10.10 焦点与快捷键分流（v1.2 细化，来自调研 §4.6）

> WebView 是独立渲染进程，键盘事件**不冒泡**到外壳 DOM，必须按焦点归属分流。

| 场景 | 规则 |
|---|---|
| WebView 获得焦点 | 外壳全局快捷键让位；`F5`/`Ctrl+R` **放行给 WebView 刷新页面（不 preventDefault）**；WebUI 自身快捷键（插件商店 `Ctrl+K` 搜索、CodeMirror 编辑、`Ctrl+C/V`）正常工作 |
| WebView 未聚焦（控制台视图或模态打开） | `F5`/`Ctrl+R`/`Ctrl+W` 必须 `preventDefault()`，避免误刷新/关闭整个窗口 |
| `Esc` | 外壳模态内→关闭并焦点返回；WebView 内→交给 WebUI 关它自己的模态；**两者同时存在时外壳模态优先** |
| `Tab` / 方向键 | 视图标签之间用左右方向键（ARIA tablist 惯例）；`Tab` 进入 WebView 后交给页面；模态内维持焦点陷阱 |
| 视图切换 | 焦点移到新视图首个可聚焦元素（tab 或 WebView 容器），避免焦点滞留隐藏视图 |
| 模态打开 | 给 WebView 容器设 `inert`/遮罩并 `webContents.blur()`，防止抢焦点；关闭后恢复 |

- 可访问性：WebView 内容区 `role=document`、`aria-label="WebUI 内容"`；工具条按钮均有可访问名。
- 与 §5.2 避让总则一致：WebUI 聚焦且无模态时，除 `Ctrl+Tab`/`Ctrl+1`/`Ctrl+2`/`Ctrl+,`/`Ctrl+W`/`Alt+←→`/`Ctrl+L` 外，其余快捷键透传页面，不抢 CodeMirror 与 xterm 输入；发布版默认关闭 DevTools（会暴露 token，需主理人裁决）。

### 10.11 窗口尺寸与会话保持

见 **§6.1/§6.2**：控制台 720×560、WebUI 默认 1200×800，两视图独立记忆尺寸与位置；切视图不销毁 WebView 会话，仅退出或显式刷新时重建（重建需重新鉴权）。**1500ms 四态灯/日志探测在 WebUI 视图仍持续运行**（§0.3-1），状态异常经顶条徽标 + 托盘图标提示，避免用户滞留 WebUI 时漏看。

### 10.12 URL 白名单与导航拦截（v1.2 新增，来自调研 §4.2）

> 安全与会话完整性约束，Phase 3 必须在 `will-navigate` / `setWindowOpenHandler` / `webRequest` 三层落实。

| 规则 | 条件 | 处理 |
|---|---|---|
| Origin 白名单 | WebView 内只允许 `http://127.0.0.1:6099`（`http://localhost:6099` 按需放行），路径 `/webui/` 与 `/api/` | 其余 origin `preventDefault()` 并 `shell.openExternal(url)` 外开 |
| 协议白名单 | 只放行 `http:` | 禁 `file:` / `javascript:` / `data:` 导航（静态资源由 6099 提供，规避中文路径编码问题） |
| 外链外开 | 页面外链（「查看 WebUI 源码」「在 GitHub 查看」、README 等，`isExternal:true`） | `will-navigate` 与 `setWindowOpenHandler` 中 `preventDefault()` + `shell.openExternal(url)`，避免丢失工具条与鉴权上下文 |
| SPA 切页 | React Router `pushState` 不触发 `will-navigate` | 返回/前进显式 `goBack()/goForward()`（§10.4），不可用导航事件拦截代替 |
| `target=_blank` / 扩展页「新窗口打开」 | `setWindowOpenHandler` 捕获 | **在同一 WebView 内导航**（保持会话），不弹独立窗口 |
| 鉴权头范围 | `webRequest.onBeforeSendHeaders` 仅对白名单 origin 注入 Bearer | 不外泄 Credential 到其他 origin |

- 交互侧对应：地址栏只读（§10.4）、外开重新登录提示（§10.4）、工具条外开按钮（§10.4）。
- 违规导航不显示浏览器原生错误页，由外壳 Toast `已在本机浏览器中打开外部链接` 反馈。

---

## 11. B 类桌面能力映射（v1.1 新增：入口 / 状态 / 提示）

> 把调研报告 §1.B 的每一项映射到具体界面入口、交互状态、优先级与落地形态。**核心原则：不隐藏**——无法在本阶段完整实现的能力，定义为「入口 + 状态 + 提示」，让用户看得见、知道为何不可用。

### 11.0 实现状态标注（可直接编码的 `implState`）

| implState | 含义 | 界面表现 |
|---|---|---|
| `ready` | 本阶段完整实现 | 入口可用，走完整流程 |
| `entry_only` | 仅提供入口与状态，后端未接通 | 入口可见但禁用，`aria-disabled=true`，tooltip/说明 `该功能当前版本仅提供入口，尚未启用`（§4 #18） |
| `planned` | 规划中，无独立入口 | 仅在设置「规划中」列表出现一行说明，不提供按钮 |

图例：**优先级** P0（必须）/ P1（建议）/ P2（可选）/ 高级（超出规格书范围）；**落地形态** 主界面 / 标签 / 模态 / 设置分组 / 托盘 / 底层。

### 11.1 托盘扩展菜单

| 项 | 值 |
|---|---|
| 优先级 / 形态 | **P0** / 托盘 |
| 入口 | 右键托盘图标（完整菜单见 §3.10） |
| 交互状态 | 显示控制台 / 显示 WebUI / 启动 / 停止 / 重启 / 打开 WebUI 独立窗口 / AstrBot / 设置 / 退出；启用态随 §2.3 矩阵与 `webuiState` 变化 |
| implState | `ready`（「显示 WebUI」在 6099 未就绪时禁用并 tooltip 说明） |

### 11.2 全局快捷键

| 项 | 值 |
|---|---|
| 优先级 / 形态 | **P0** / 底层（全局） |
| 入口 | 键盘，无需界面入口；设置「快捷键」分组列出全部绑定供查阅 |
| 交互状态 | 双视图避让规则见 §5.2；设置页提供「恢复默认」按钮 |
| implState | `ready` |

### 11.3 原生菜单 / 窗口管理

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P2 / 主界面（顶条窗控）+ 底层 |
| 入口 | 顶条最小化/最大化/关闭；WebUI 视图工具条 返回/前进/刷新/外开 |
| 交互状态 | 多窗口管理与尺寸保持见 §6.2；原生编辑菜单（复制/粘贴/全屏） |
| implState | 窗控与视图导航 `ready`；原生编辑菜单 `entry_only`（Electron 默认菜单可覆盖基本项） |

### 11.4 关窗行为偏好

| 项 | 值 |
|---|---|
| 优先级 / 形态 | **P0** / 设置分组「通用」 |
| 入口 | 单选：`最小化到托盘（默认）` / `退出程序`；设置后立即生效并持久化（对应调研 `sync_close_action_preference`） |
| 交互状态 | 关窗（✕ / Alt+F4 / Ctrl+W）按偏好分流；启停中关窗永远只隐藏不中断（§2.4）；退出前走 §11.12 安全检查 |
| implState | `ready` |

### 11.5 系统通知 + 离线 Webhook/邮件 + 离线自动重启

| 项 | 值 |
|---|---|
| 优先级 / 形态 | 系统通知 **P1** / 底层；Webhook/邮件/自动重启 **P2** / 设置分组「通知」 |
| 入口 | 设置 → 通知：系统通知开关；离线 Webhook URL；邮件 SMTP（收件人/服务器/端口/账号）；离线自动重启开关与计划 |
| 交互状态 | 触发点：启动/停止完成、超时、机器人离线（四态灯由 green 转 error）；通知文案与 §4 文案表同源，不含 token |
| implState | 系统通知 `ready`；Webhook/邮件/自动重启 `entry_only`（需 SMTP 与计划任务后端，本阶段不接通） |

### 11.6 外开链接（opener）

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1 / WebUI 工具条 + 托盘 + 底层 |
| 入口 | WebUI 工具条「外开」「在浏览器中打开」；关于页文档链接；安装 WebView2 链接 |
| 交互状态 | 全部用系统默认程序打开；不使用自定义协议；外开失败走 §3.6 日志与 Toast |
| implState | `ready` |

### 11.7 原生文件 / 目录选择

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1 / 设置分组「路径与数据」 |
| 入口 | 数据目录、AstrBot 程序路径、导入配置、导出配置、SSL 证书上传等字段旁的「浏览…」按钮 |
| 交互状态 | 系统原生对话框；目录选择支持`新建文件夹`；路径含中文时 UTF-8 处理（踩坑 #1/#7）；选择后回填输入框并校验存在性 |
| implState | `ready` |

### 11.8 单实例 + 开机自启（HKCU Run + reconcile）

| 项 | 值 |
|---|---|
| 优先级 / 形态 | **P0** / 底层 + 控制台勾选框 |
| 入口 | 单实例：无界面（§3.11）；自启：控制台第二行「开机自启动控制台」勾选框 + 设置「通用」镜像项 |
| 交互状态 | 写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 键 `SnowCatShell`；启动时 `reconcile`：键存在但路径与当前 exe 不符 → 自动更正；写入失败 → Toast `自启设置失败：<原因>` + 日志 ERROR。Toast 若需 AUMID，按调研创建开始菜单快捷方式（P2） |
| implState | 自启写入 `ready`；reconcile 与 AUMID `entry_only`（P2，可后续补） |

### 11.9 数据目录 / 配置迁移与导入导出

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1 / 设置分组「路径与数据」 |
| 入口 | 数据根目录展示 + 「打开目录」；「导入配置」「导出配置」按钮（原生对话框，§11.7） |
| 交互状态 | 导出 zip（UTF-8，文件名带日期）；导入先预览再确认（调研 `ConfigImportPreview`），覆盖前二次确认并显示将变更的字段；迁移报告可下载 |
| implState | 导入导出入口 `entry_only`（本阶段提供入口 + 状态 + 提示，不接通真实解析）；数据目录展示与打开 `ready` |

### 11.10 更新中心（检查 / 预检 / 下载 / 校验 / 断点续传 / 多镜像 / 优雅关闭安装）

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1（组件与本体更新）/ 设置模态「更新中心」 |
| 入口 | 设置 → 更新中心；顶条版本旁「检查更新」徽章 |
| 交互状态 | 阶段状态机：`idle → checking → precheck(可升级/阻塞/需迁移) → downloading(进度,断点续传) → verifying(sha256) → installing(优雅关闭 bot 后安装) → done/failed`；镜像源列表可切换/测速/手动指定（复用调研镜像：gh.ddlc.top / gh-proxy.com / ghfast.top / ghproxy.cc / github.akams.cn）；失败写 `update-failures.jsonl`；按钮 `[检查][下载][暂停][继续][安装][取消]` 按阶段启停 |
| implState | `entry_only`（本阶段提供完整入口与阶段状态展示，后端下载/安装未接通）；失败文案 §4 #17 |

### 11.11 组件管理（QQ / NapCat / SnowLuma 检测与安装）

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1 / 设置模态「组件管理」 |
| 入口 | 设置 → 组件管理；首次运行检测未部署时引导打开 |
| 交互状态 | 三组件各自卡片：检测结果（已装/未装/版本）、操作（安装/更新/卸载）；静默装 QQ（`/s`）与版本绑定提示：**QQ 9.9.37-54395 + NapCat 4.18.28 配对，升降级都会炸**（踩坑 #9）；未装 QQ 时提示先完成便携部署，不自动改系统 QQ 安装目录（踩坑 #4/#5） |
| implState | 检测与版本提示 `ready`（复用现有 Shell 目录/脚本检测）；自动安装/卸载 `entry_only` |

### 11.12 退出前安全检查

| 项 | 值 |
|---|---|
| 优先级 / 形态 | **P0** / 托盘退出 + 关窗退出 |
| 入口 | 托盘「退出」；偏好为退出时的窗口关闭 |
| 交互状态 | 一次确认覆盖两类风险：① pending 中启停会被中断（§2.4）；② 本地/远端 bot 是否可安全退出（调研 `prepare_exit_desktop`）。确认框文案合并为 `当前有{启停操作/bot 连接}，退出将中断。是否继续？ [取消][退出]`，焦点在「取消」，不弹两次 |
| implState | pending 检查 `ready`；远端 bot 检查 `entry_only`（无远端时跳过） |

### 11.13 首次启动 Onboarding / 协议同意

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P2 / 首次启动模态 |
| 入口 | 首次运行（无配置）时弹出；设置「通用」可「重新查看引导」 |
| 交互状态 | 分步：协议阅读（勾选同意）→ 路径确认（Root/Shell/AstrBot）→ 账号确认（禁号校验）→ 完成；记录 `accepted_at` 与 `completedStepIds`；未完成不阻塞 P0 启停，仅提示 |
| implState | `entry_only`（本阶段提供入口与步骤状态，协议文本与持久化后续接入） |

### 11.14 系统资源监控 + 实时长连接

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P2 / 控制台底栏 + WebUI `/`（总览） |
| 入口 | 控制台底栏轻量展示（CPU/内存，取自主机 API）；完整指标（rss/heap/hostCpu/hostDisk 等）走 WebUI 总览页 |
| 交互状态 | 1.5s 轮询随四态灯刷新；资源不可用时显示 `—` 不报错；SSE/WS 长连接断开按 §4 #16 退避重连（§10.7） |
| implState | 轻量展示 `entry_only`（P2）；长连接透传 `ready`（随 WebView 会话） |

### 11.15 主题切换

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1 / 设置分组「外观」 |
| 入口 | 单选 `浅色` / `深色` / `跟随系统`；切换即时生效 |
| 交互状态 | 浅色为 Phase 1 默认；深色映射 Phase 1 §7 已备但标可选——**v1.1 默认不实现深色**，入口显示 `entry_only` 并提示 `深色主题将在后续版本提供`；WebUI 内主题由 `/config` 页自管，不受外壳切换影响 |
| implState | 浅色 `ready`；深色 / 跟随系统 `entry_only` |

### 11.16 凭据安全存储

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P1 / 设置分组「安全」 |
| 入口 | 展示 WebUI token 与登录凭据的存储状态（`已安全存储` / `存于配置，建议迁移`）；「迁移到系统凭据库」按钮 |
| 交互状态 | 优先使用系统凭据库（调研 `keyring`）；不可用时降级配置文件 + 摘要掩码 `••••a1`；**任何界面与日志均不显示 token 明文**（复制按钮除外，用户主动触发） |
| implState | 状态展示 `ready`；系统凭据库读写 `entry_only` |

### 11.17 WebView2 缺失兜底与 Edge `--app` 降级

| 项 | 值 |
|---|---|
| 优先级 / 形态 | **P0**（C8 依赖）/ WebUI 视图 + 底层 |
| 入口 | 进入 WebUI 视图时自动检测；托盘「打开 WebUI（独立窗口）」 |
| 交互状态 | 完整流程见 §10.8；缺失时控制台 P0/P1 能力不受影响 |
| implState | `ready` |

### 11.18 SSH 远程服务器管理

| 项 | 值 |
|---|---|
| 优先级 / 形态 | 高级 / 设置分组「远程服务器」 |
| 入口 | 设置 → 远程服务器：服务器列表（用户名/认证方式/私钥路径/WebUI URL）、新增/编辑/删除、健康检查状态 |
| 交互状态 | 主机密钥校验提示、凭据存储状态；**本阶段不做真实 SSH 连接**，仅陈列配置与健康检查占位 |
| implState | `entry_only`（§4 #18），不隐藏入口 |

### 11.19 Docker 部署

| 项 | 值 |
|---|---|
| 优先级 / 形态 | 高级 / 设置分组「部署」 |
| 入口 | 设置 → 部署：Docker daemon 状态、Compose 可用性、部署按钮 |
| 交互状态 | 环境探测结果可见（已安装/未安装）；安装与部署动作禁用并提示 `该功能当前版本仅提供入口，尚未启用` |
| implState | `entry_only` |

### 11.20 安装包与分发

| 项 | 值 |
|---|---|
| 优先级 / 形态 | P2 / 交付物 |
| 入口 | 无界面入口；README 说明 |
| 交互状态 | 规格书 §9 优先绿色版 zip（**不打包 1.19 GB QQ 运行时**）；MSI/WiX 为可选（调研本机已有）；首次运行检测 Shell 缺失提示「请先完成 SnowCat 便携部署」 |
| implState | 绿色版 `ready`（Phase 3 交付）；MSI `planned` |

### 11.21 B 类入口呈现总则（给 Phase 3）

1. **同一设置模态，分组承载所有 B 类入口**：通用 / 通知 / 路径与数据 / 外观 / 安全 / 更新中心 / 组件管理 / 远程服务器 / 部署 / 规划中。
2. **每组首屏显示三项**：入口、`implState` 徽章（`ready` / `entry_only` / `planned`）、一句话状态；点击 `entry_only` 项不静默失败，弹 §4 #18 文案与替代建议。
3. **P0/P1 入口必须在主界面或托盘可达**（不只藏在设置里）：启停/重启、四态灯、控制台/WebUI 双视图、AstrBot、复制 token、托盘菜单、关窗偏好、更新检查徽章。
4. **不因未实现而隐藏**：隐藏会让用户误以为功能不存在，与「外壳须具备全部功能」的裁决冲突；用可见入口 + 明确状态表达进度，是本阶段的正确降级。

---

**交付确认：** 本文为 Phase 2 v1.2 最终体验与交互规范。v1.0/v1.1 全部内容保留；v1.1 新增 §10 导航模型（双视图 + 内嵌完整 WebUI 14 页）、§11 B 类桌面能力映射；v1.2 吸收调研 §4 集成要点——鉴权双保险（webRequest 主 + `credentialKey` 保险）、SPA `goBack/goForward`、URL 白名单、白屏三级检测、焦点分流，并补充 6 条集成验收与 4 条风险。所有流程、状态推导、按钮矩阵、文案、无障碍、响应式与导航规则均为可直接编码的条件判断；验收清单对齐规格书 §8 六条 + WebUI 内嵌 + B 类入口可触达。视觉令牌与 Phase 1 裁决（含 C8）不变，任何取舍以团队主理人裁决为准。
