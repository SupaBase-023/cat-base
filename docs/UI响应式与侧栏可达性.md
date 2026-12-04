# UI 响应式与侧栏可达性优化

> 起因：**窗口不够宽时很多按钮不显示**；**侧栏收起后没有任何展开的触发入口**。
> 结论：两个问题都定位到了根因，都已修复，并有真机（CDP 量真实坐标）与静态双重验证兜底。

---

## 一、两个报障的真实根因

### 报障 A：窗口不够宽 → 按钮不显示

不是「按钮没渲染」，而是**渲染了但被裁到视口外**，用户看不见也点不到。

三个叠加的原因：

| # | 根因 | 位置 | 后果 |
|---|---|---|---|
| A1 | **窄屏断点永远打不到**：窗口最小宽 760px（`src/main/window-manager.ts:13` 的 `MIN_W`），减去竖向滚动条后视口最小约 745px。而唯一的窄屏档写的是 `@media (max-width: 720px)` | `src/renderer/styles.css:734`（原） | 这一整档全是**死规则** —— `.hero-art{display:none}`、`.config-tabs{overflow-x:auto}`、`.tool-menu-pop{right:auto}` 都没生效过 |
| A2 | **全局隐藏横向滚动条**：`::-webkit-scrollbar:horizontal { display:none; height:0 }` | `src/renderer/styles.css:164` | 任何 `overflow-x:auto` 的区域都变成「能滚、但没有滚动条提示」，内容静默消失 |
| A3 | **页面签条不折行** + 父级 `overflow-x:clip` | `.settings-tabs` / `.config-tabs` / `.term-tabs` | 设置页的「凭据 / 引导 / 日志 / 数据 / 关于」在窄屏被裁掉，只剩前两个 |

另外还有几处独立的溢出高发点：

- `.hero-body` 没有 `min-width:0`（flex 项默认 `min-width:auto`，不肯收缩）+ `.hero{overflow:hidden}`
  → 概览页右侧吉祥物固定 210px 不缩，正文被挤 → **「管理 Bot / 检查运行时」按钮被裁掉**。
- `.bot-grid` 的 `minmax(330px,1fr)`：容器窄于 330px 时整列溢出。
- `.modal.narrow` 只有 `width:480px`，没有 `max-width` 兜底。
- `.config-head` 是 `auto minmax(0,1fr) auto` 三列网格，窄屏时第三列（保存按钮）被挤出。

### 报障 B：侧栏收起后没有展开的触发

**真的没有。** 逐项核查：

| 候选入口 | 原状态 |
|---|---|
| 侧栏内的收起/展开按钮 | **被自己的 CSS 藏了** —— `.sidebar.collapsed .brand > .btn { display:none }`（`styles.css:238`），按钮挂在 `.brand` 里，一折叠就一起没了 |
| 悬停展开 | 无此逻辑 |
| 双击标题栏 | 无 |
| 快捷键 | `runShortcut` 里没有 `ctrl+b` |
| 原生菜单「视图」 | 无该项 |
| 托盘菜单 | 无该项 |

而折叠状态是持久化的（`localStorage['nb.sidebar']`）→ **一旦收起，重启后仍是收起态，
且没有任何办法恢复，只能手动清 localStorage**。这是一条死路。

---

## 二、做了什么

### B. 侧栏：四个展开入口

| 入口 | 说明 |
|---|---|
| **标题栏左侧按钮** | 永远可见、永远在视口内 —— 最可靠的入口。新增 `titlebar-sidebar-btn`，图标随状态在 `<` / `>` 之间切换 |
| **侧栏内按钮（折叠态）** | 不再被 CSS 藏掉。折叠态下 `.brand` 改成**竖排**：N 标志在上、箭头按钮在下，70px 轨道里放得下，不重叠不裁切 |
| **原生菜单「视图 → 收起 / 展开侧栏」** | 走既有的 `emitShortcut('ctrl+b')` 通道，与渲染层同一条路径 |
| **Ctrl+B** | 控制台里由渲染层 DOM keydown 处理；WebUI 覆盖层里焦点在 guest 页面，收不到 DOM 事件，因此在 `src/main/webui.ts` 的 `before-input-event` 里补了转发 |

**四个入口共用同一个 `toggleSidebar`**（`src/renderer/App.tsx`），折叠状态只在那一处写 `localStorage`，
所以按钮、菜单、快捷键永远不会状态分叉。

**300ms 去抖**：同一次按键可能被两个入口同时响应 —— 原生菜单 accelerator 在浏览器进程处理，
渲染层 DOM keydown 也会看到。若都执行，用户按一下就是「切两次 = 没反应」。去抖保证一次按键只切一次。

### A. 窄屏：断点对齐 + 逐点加固

- **断点 720px → 820px**（两处：`styles.css` 的通用档与配置页专用档）。
  820px 能覆盖 760~835px 的窗口区间，正好是「最小窗口宽」附近。
- **`.hero-body` 加 `min-width:0`** → 概览页正文可收缩，按钮不再被裁。
- **页签条一律折行**（设置页 / Bot 配置页 / 终端页），窄屏时所有页签都可见，
  不再需要「横向滚动 + 隐藏的滚动条」这种找不回来的交互。
- **`.bot-grid` 改 `minmax(min(330px,100%),1fr)`**；**`.modal.narrow` 补 `max-width:92vw`**。
- **窄屏档补**：配置页头改两列（保存按钮独占一行不再被挤）、抽屉里的两列改单列、
  下拉弹层改左对齐（`right:0` 会溢出视口）、浮动按钮组内收。

---

## 三、怎么验证的

### 1. 真机布局审计（`scripts/real-ui-layout-check.mjs`）

这类问题光看源码判断不了 —— 判据是**渲染后的实际几何**。所以这个脚本：

1. 用项目自带的 Electron 拉起真实应用（`electron .`），带 `--remote-debugging-port`；
2. CDP 连上那个页面 target；
3. 用 `Emulation.setDeviceMetricsOverride` 模拟 **760 / 860 / 1024 / 1280 / 1600** 五档视口宽；
4. 在渲染进程里量：
   - **可见交互元素**（button / a / input / select / textarea）是否越出视口，
     并区分两类：
     - **clipped**：祖先有 `overflow:hidden` → 被**永久裁掉**，滚都滚不出来 → **真 bug**
     - **scrollable**：祖先有 `overflow-x:auto` → 内容还在，只是要横向滚才看得到 → 体验问题
   - 主区横向溢出量；
5. 侧栏专项：折叠后是否存在**可见、在视口内、可点**的展开入口；点它侧栏是否真的展开；
   Ctrl+B 是否真的能展开。

覆盖 **9 个路由 × 5 档宽度**，结果 **52 PASS / 0 FAIL**。

### 1.5 弹窗 / 弹出菜单 / 浮动按钮组逐个打开量坐标（第二轮补齐）

第一轮只测了**关闭状态**的页面。第二轮把弹层类补上 —— 它们多为
`position:fixed`，主区检查会跳过 fixed，必须**逐个打开后单独量**：

| 用例 | 触发 | 断言 |
|---|---|---|
| 实例工具菜单（`bots`） | 点 `.tool-menu` 的 `aria-haspopup` 按钮 | 面板水平在视口内 / 垂直可达 / 无横向溢出 / 内部按钮全可点 / 关闭后消失 |
| 「添加 SSH」表单弹窗（`remote`） | 点文本按钮 | 同上 |
| 「重新打开引导」弹窗（`settings`→引导 tab） | 点面板里的「重新打开」 | 同上；**跳过关闭断言**（见下） |
| 「新建 Bot」整页配置 | 点 PageHead 按钮 | 不是弹窗是整页 —— 断言页面可达 + 页内按钮不越界（该页不在 NAV 路由，第一轮扫不到） |
| `.fab` / `.drawer` / Profile 弹出菜单 | — | **条件断言**：出现就量；没出现记说明（fab 是预留样式无引用；ProfileMenu 属未接线组件；drawer 依赖已有 Bot 档案） |

每个用例在 **760 与 1024** 两档下执行，新增 **22 项断言**（总计 **94 PASS / 0 FAIL**）。

**这一轮实测钉出来的四件事：**

1. **`.modal` 有两套实现**：`ui.tsx` 的 Modal（`.scrim` + `.modal`）与
   `components/Modal.tsx`（portal + `.modal-overlay`）。实挂的是前者；
   引导弹窗（OnboardingModal）连类名都没有，是内联样式的 `[role="dialog"]`。
   选择器必须按真实 DOM 写。
2. **「新建 Bot」不是弹窗** —— 是整页配置。想当然写成的「表单弹窗」用例永远不会过。
3. **隐藏/遮挡窗口下 CSS 入场动画会冻结在第一帧**（`.scrim` 停在 opacity:0）。
   审计在测量前 `document.getAnimations()` 把有限动画 finish 到终态 ——
   不关心过渡，只关心终态几何。
4. **`onboardingReopen()` 会持久化改真实引导状态**。审计点完「重新打开」
   必须走 `onboardingSkip()`（等同用户点跳过的真实路径）还原，否则用户的
   引导弹窗从此每次启动都全屏弹出。第一轮真跑时真实踩中，已还原。

**审计自身的两个稳定性坑（都修了）：**

- 审计实例必须带 `--disable-background-timer-throttling --disable-backgrounding-occluded-windows
  --disable-renderer-backgrounding`：用户在用别的窗口时，遮挡节流会把渲染冻住
  （DOM 迟迟不就绪、动画停帧、截图挂起），全是环境噪音不是产品问题。
- 截图用默认 compositor surface + `Page.bringToFront`：`fromSurface:false`
  在遮挡下只采到黑帧。

### 2. 静态审计（`scripts/audit-ui-responsive.mjs`，已纳入 `npm test`）

把几条**结构性坑**钉死，防止回退（**29 PASS / 0 FAIL**）：

- 没有任何 CSS 在折叠态把侧栏按钮 `display:none`
- 三个界面入口都指向同一个 `toggleSidebar`，且只有一处写 `localStorage['nb.sidebar']`
- **没有够不着的 `max-width` 断点** —— 脚本会读 `window-manager.ts` 的 `MIN_W`，
  算出视口最小宽，再核对所有断点；这是最容易回退的一条
- 没有「横向可滚 + 滚动条不可见 + 不折行」的容器
- `.hero-body` 有 `min-width:0`、`.bot-grid` 用 `min()` 兜底、`.modal.narrow` 有 `max-width`

### 3. 截图目视确认

`outputs/ui-shots/` 下 7 张：概览 760 / 概览 1600 / **折叠态 760** / 设置页 760 / Bot 页 760 /
**实例工具菜单打开 760** / **SSH 表单弹窗打开 760**。
目视确认：折叠态无重叠无裁切；两个弹层完整可见、按钮齐全、无边缘裁切。

---

## 四、改动清单

| 文件 | 改动 |
|---|---|
| `src/renderer/App.tsx` | 抽出 `toggleSidebar`（含去抖）、四个入口接上、Ctrl+B 快捷键 |
| `src/renderer/ui.tsx` | `TitleBar` 增加侧栏切换按钮 |
| `src/renderer/styles.css` | 断点对齐、折叠态按钮不再隐藏、侧栏竖排、标题栏按钮样式、hero/网格/弹窗/页签折行等溢出加固 |
| `src/main/app-menu.ts` | 「视图」菜单增加「收起 / 展开侧栏」（走 `emitShortcut`） |
| `src/main/webui.ts` | `before-input-event` 转发 `ctrl+b`（WebUI 覆盖层里也能用） |
| `scripts/real-ui-layout-check.mjs` | **新增**：CDP 真机布局审计 + 截图 |
| `scripts/audit-ui-responsive.mjs` | **新增**：静态布局不变量审计（已进 `npm test`） |
| `scripts/audit-p2-25-app-menu.mjs` | 自绘点击改为**白名单**校验（原来硬编码「只有 1 处」） |

---

## 五、遗留与边界

- ~~弹窗 / 抽屉 / FAB 未逐个开合量坐标~~ → **已补齐**（见三 §1.5）。
  附带发现：`.fab` 是无引用的预留样式；`components/TitleBar.tsx` + `ProfileMenu`
  是未接线组件（实挂 TitleBar 在 ui.tsx）—— 两者要不要接线/删除，待裁决。
- `capture`（截图框选）与 `terminal` 的内嵌 WebView 内部布局不在本次范围。
- 最小窗口宽仍是 760px。本次没有下调 —— 下调到 680px 会让侧栏+内容区更挤，
  与其放宽窗口下限，不如先保证现有下限下每一档都正确。
- 远端 watch 审计（`audit-p210`）的 bash 子进程必须用 **usr/bin 直连 + taskkill /T**：
  `bin/bash.exe` 是包装器，kill 它会孤儿化脚本子进程（无限循环拖垮机器，真实踩过）。
