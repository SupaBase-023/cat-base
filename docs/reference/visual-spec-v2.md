# SnowCat 通用 NapCat 底座 · Phase 1 视觉规范 v2（Mecha HUD）

> ⚠️ **本文的定位表述已作废（2026-12-02）。**
> 最高依据改为 `docs/产品定位裁决-2026-12-02.md`（SnowCatQQ Desktop，四条支柱）。
> 本文写的「唯一需求基线：generic-base-brief.md」已失效 —— 涉及「产品是什么」时以 12-02 裁决为准。
>
> 📌 **本文不是整份归档 —— 按裁决逐条剥离（2026-12-03）**
> 依据：`docs/R3-方向冲突裁决-建议方.md` §2.1 问 3 / §4「visual-spec-v2 逐条剥离规则」。
> 裁决理由：本文头部自己声明「视觉令牌仍是 R3 验收基准之一」，整份归档会与它自身的有效声明冲突。
>
> | 条目 | 处置 | 说明 |
> |---|---|---|
> | **§7 #5** 对比度（AA / 控件 3:1） | ✅ **继续有效** | 与配色体系无关，任何主题都要守 |
> | **§7 #6** 不给 WebUI DOM 注入外壳 CSS | ✅ **继续有效** | 内核资产会升级覆写 |
> | **§7 #7** 状态灯形状 + 文字 | ✅ **继续有效** | 红绿色盲可辨性 |
> | **§7 #8** 光敏防护（无闪烁 / 无全屏扫描线） | ✅ **继续有效** | 安全底线 |
> | **§7 #11** 阴影克制（≤2 层 / 非模态无大光晕） | ✅ **继续有效** | 可维护性 |
> | **§7 #13** 控件边界 ≥3:1 | ✅ **继续有效** | 与 #5 同源 |
> | **§7 #14** 图标逐尺寸绘制（16px 不得缩放） | ✅ **继续有效** | 托盘图标质量 |
> | **§7 #15** 日志长读疲劳（仅异常行着色） | ✅ **继续有效** | 与主题无关 |
> | **§1.4 / §7 #1** 暖色令牌与猫图形的禁令 | ❌ **随定位变更失效** | 与「SnowCatQQ Desktop + 暖色雪猫风对标」直接冲突，不再作为验收项 |
> | **§7 #4** 圆角必须换切角 | ❌ **随定位变更失效** | 同上 |
> | **§7 #10** 不得把 SnowCat 当品牌主题 | ❌ **随定位变更失效** | 同上 |
> | **§8 的 Mecha HUD 整套令牌** | 🎨 **保留为可选主题** | 不删除、不默认启用；将来可作为主题选项 |
>
> **换言之**：本文从「视觉验收基准」降为「**主题参考 + 技术与可访问性规范**」。
> 三级基准口径见裁决 §4：一级 = 12-02 裁决 + features 实测部分；二级 = ux-spec-v2；三级 = 本文（剥离后）。
>

> 版本 v2.0 · 视觉设计架构师产出 · 供 Phase 2（体验）、Phase 3（原地重构）直接消费
> 唯一需求基线：`docs/generic-base-brief.md`（用户裁决优先级最高）
> 本文件取代 `docs/visual-spec.md` 的**全部暖色令牌与雪猫图形**；其布局/可访问性方法仅作历史参考。
> 编码约定：UTF-8 无 BOM；所有对比度均按 WCAG 2.1 相对亮度公式实测（见 §6）。

---

## 1. 设计基调、情绪关键词与旧风格切割

### 1.1 一句话基调

**「一台安静值守的机甲控制台」**——深色金属舱体、切角面板、铆钉与网格线构成仪表底座；橙红只用于**警示与主操作**，青/琥珀用于状态；信息密度高、长时间盯守不疲劳。它是**桌面工具**，不是游戏皮肤。

### 1.2 情绪关键词（按优先级）

`精密` · `硬核克制` · `一眼读状态` · `分区清晰` · `低打扰常驻`

### 1.3 视觉锚点

- **切角（chamfer）而非圆角**：面板左上 + 右下双切角为签名，小徽章才用四切角八边形。圆角仅限状态灯圆点与进度条端点。
- **金属灰阶分层**：底层 gunmetal `#1B1F22` → 面板 `#242A2E` → 抬起层 `#2C3338` → 凹陷层 `#14181B`，四层靠明度差而非描边区分。
- **HUD 仪表感**：24px 细网格线、刻度条、等宽数字、单像素高亮边、状态灯带几何形状（实心方/空心菱/横杠/感叹号）。
- **克制的发光**：全窗口最多 1 处 `box-shadow` 模糊光晕（模态），交互态一律用**1px inset 描边 + 极淡 8px 光**表达，不做霓虹外发光。

### 1.4 与旧暖色雪猫风格的明确切割

| 维度 | 旧 v1（已否决） | v2（本规范） |
|---|---|---|
| 底色 | 奶油白 `#FAF8F5` / 浅杏顶条 `#FFECE2` | 深金属灰 `#1B1F22` / 舱体灰 `#20262A` |
| 主色 | 陶土橙 `#D66442`（品牌暖色） | 警示橙红 `#FF6B3D`（**仅警示与主操作，不是品牌暖色**） |
| 文字 | 深褐 `#5A504C` | 冷灰白 `#D8DEE2` |
| 造型 | 6/8/12px **圆角**卡片、圆点灯 | **切角**面板、菱形/方形状态灯、铆钉、网格线 |
| 图形 | 简笔猫头 `CatMark`、猫脸空态 | 六角机甲模块、HUD 刻度；**全项目不得出现猫头/猫脸** |
| 气质 | 温润陪伴 | 精密硬核 |
| 顶条 | 浅杏色大色块 | 深灰条 + 1px 橙色下沿高亮 + 网格纹理 |
| 阴影 | 暖褐色柔和阴影 | 近黑硬阴影 + 1px inset 金属边；禁止暖色调阴影 |

> **切割执行点（Phase 3 必改）**：`styles.css:3-79` 暖色令牌整块替换；`TitleBar.tsx:14-22` `CatMark()` 删除并换六角模块；所有 `#D66442 / #FAF8F5 / #FFECE2 / #BF5738` 字面量清零（用 `Grep` 验收）。SnowCat 仅作为 **profile 名称文字**存在，不再是视觉主题。

---

## 2. 完整设计令牌

> 全部令牌见 §8 可直接粘贴的 `:root` 块；本节说明取值理由与使用边界。

### 2.1 颜色系统

#### 2.1.1 金属灰阶（深色为主基调）

| 令牌 | HEX | HSL | 用途 |
|---|---|---|---|
| `--canvas` | `#1B1F22` | HSL(200, 11%, 12%) | 窗口底、分区间底色 |
| `--surface` | `#242A2E` | HSL(204, 12%, 16%) | 实例卡、面板、内容区 |
| `--surface-raised` | `#2C3338` | HSL(205, 12%, 20%) | 抬起层：选中卡、悬浮工具条、按钮底 |
| `--surface-sunken` | `#14181B` | HSL(203, 15%, 9%) | 日志区、输入框、内嵌视口凹槽 |
| `--head-bg` | `#20262A` | HSL(203, 13%, 15%) | 自绘标题栏、工具条 |
| `--grid-line` | `rgba(107,119,128,.10)` | — | 24px 网格纹理（仅画在标题栏/面板背景，不叠加文字） |

#### 2.1.2 强调与状态色（含实测对比度）

| 令牌 | HEX | on `--canvas` | 用途 |
|---|---|---|---|
| `--accent` | `#FF6B3D` | **5.86:1** | 主操作填充（配深色字）、焦点环、激活指示、顶条 1px 高亮 |
| `--accent-hover` | `#FF8259` | — | 主按钮 hover 填充 |
| `--accent-press` | `#E8552A` | — | 主按钮 press 填充 |
| `--accent-ink` | `#14181B` | — | **主按钮文字**（on accent 6.31:1）；白字严禁用于 accent 填充 |
| `--accent-soft` | `rgba(255,107,61,.12)` | — | 激活态背景/1px 描边，HUD 微光上限 |
| `--success` | `#4ADE8B` | **9.57:1** | 运行中 / 在线 / 探活成功 |
| `--warning` | `#F5B740` | **9.27:1** | 启动中 / 待选号 / 发现中 / 需确认 |
| `--danger` | `#FF5A4E` | **5.39:1** | 异常灯、错误文字、危险标识 |
| `--danger-fill` | `#C7483E` | — | 危险按钮填充，**白字 4.75:1** |
| `--danger-hover` / `--danger-press` | `#B93F36` / `#A8362E` | — | 白字 5.49:1 / 6.50:1 |
| `--info` | `#4FC3D9` | **8.01:1** | 发现中扫描、只读地址栏图标、链接 |

#### 2.1.3 文字色

| 令牌 | HEX | on canvas | on surface | on raised | 用途 |
|---|---|---|---|---|---|
| `--text` | `#D8DEE2` | 12.22:1 | 10.70:1 | 9.44:1 | 正文、日志正文 |
| `--text-strong` | `#F2F5F7` | 15.15:1 | 13.27:1 | 11.71:1 | 标题、关键数值（UIN/端口/版本） |
| `--text-secondary` | `#A9B2B8` | 7.70:1 | 6.74:1 | 5.95:1 | 次要正文、字段标签 |
| `--text-muted` | `#96A1A8` | 6.29:1 | 5.51:1 | 4.86:1 | 时间戳、说明；对 sunken 6.77:1 |
| `--text-inverse` | `#F2F5F7` | — | — | — | 危险按钮文字 |

> 注：`--text-muted #96A1A8` 在四层表面上实测为 canvas 6.29:1 / surface 5.51:1 / raised 4.86:1 / sunken 6.77:1，均 ≥4.5:1；最弱一层是 raised，故浅色主题的 muted 限制使用见 §6.3。

#### 2.1.4 边框 / 遮罩 / 铆钉

| 令牌 | HEX / 值 | 对比度 | 用途 |
|---|---|---|---|
| `--border` | `#3A444A` | 1.66:1 on canvas | **装饰性分缝**，不承担控件边界识别 |
| `--border-soft` | `#2C3338` | 1.31:1 | 卡内细分隔、网格辅助线 |
| `--border-strong` | `#6B7780` | **3.62:1** on canvas / **3.17:1** on surface / 3.89:1 on sunken | **控件边界**（输入框、按钮、选中卡），满足非文字 ≥3:1 |
| `--rivet` | `#7A868E` | 4.45:1 on canvas | 铆钉高光点，3px 圆点 |
| `--focus-ring` | `#FF6B3D` | 5.86:1 | 2px `:focus-visible` 环 |
| `--overlay` | `rgba(10,14,16,.72)` | — | 模态遮罩（近黑，不用纯黑）；允许 `backdrop-filter: blur(2px)` 仅此一处 |

### 2.2 字体排印

| 层级 | 令牌 | 字体族 | 字号/行高 | 字重 | 字距 | 用途 |
|---|---|---|---|---|---|---|
| 应用标识 | `--fs-brand` | `--font-sans` | 13/20 | 700 | 1px | 顶条 "NapCat 控制底座" |
| 分区标题 | `--fs-section` | `--font-sans` | 12/18 | 600 | .6px | "实例列表"、"运行日志"、"设置" |
| 正文 | `--fs-body` | `--font-sans` | 13/20 | 400 | 0 | 状态标签、按钮、字段值 |
| 状态值 | `--fs-value` | `--font-sans` | 13/20 | 600 | 0 | 运行中 / 未配置 |
| 辅助文字 | `--fs-caption` | `--font-sans` | 11/16 | 400 | 0 | 字段标签、说明、徽章 |
| 日志/数值 | `--fs-mono` | `--font-mono` | 12/18 | 400 | 0 | 日志行、端口、UIN、路径、版本 |
| 数值强调 | `--fs-num` | `--font-mono` | 13/18 | 600 | .3px | 状态栏关键数字 |

```css
--font-sans: "Microsoft YaHei UI", "PingFang SC", "Segoe UI", sans-serif;
--font-mono: "Cascadia Mono", "JetBrains Mono", Consolas, "Courier New", monospace;
```

**排印规则：**
- 字号阶梯只有 **13 / 12 / 11** 三档（外加 13/600 数值强调），**不引入 14px**；标题靠字重与字距而非加大字号建立层级。
- 所有 UIN / 端口 / 版本 / 时间戳 / 路径统一 `--font-mono` + `font-variant-numeric: tabular-nums`，状态刷新时数字不跳动。
- 中文不进等宽族：字体栈顺序先中文黑体后等宽，避免豆腐块。
- 英文标签（STATUS / LINK / LOG / PROFILE）允许全大写 + 0.8px 字距，中文标签禁止全大写处理。

### 2.3 间距 / 切角 / 描边 / 网格线 / 铆钉

**间距标尺（4px 基准）：** `--sp-1:4 / --sp-2:8 / --sp-3:12 / --sp-4:16 / --sp-5:20 / --sp-6:24`。
内容区左右留白 `--sp-4:16px`（比旧 20px 更紧，容纳实例列表）；卡片内边距 12px；分区间距 16px。

**切角半径（hallmark，替代圆角）：**

| 令牌 | 值 | 用途 |
|---|---|---|
| `--cut-sm` | 4px | 徽章、小标签、图标按钮 |
| `--cut-md` | 8px | 按钮、输入框、实例卡 |
| `--cut-lg` | 12px | 大面板、模态、弹层 |
| `--r-dot` | 999px | **仅**状态灯圆点与进度条端点 |

**签名切角画法**（左上 + 右下双切角，`.hud-cut`）：

```css
.hud-cut { clip-path: polygon(
  var(--cut, 8px) 0, 100% 0,
  100% calc(100% - var(--cut, 8px)),
  calc(100% - var(--cut, 8px)) 100%,
  0 100%, 0 var(--cut, 8px)
); }
.hud-cut--octa { clip-path: polygon(
  var(--cut, 8px) 0, calc(100% - var(--cut, 8px)) 0, 100% var(--cut, 8px),
  100% calc(100% - var(--cut, 8px)), calc(100% - var(--cut, 8px)) 100%,
  var(--cut, 8px) 100%, 0 calc(100% - var(--cut, 8px)), 0 var(--cut, 8px)
); }
```

**1px 描边与切角共存**（`clip-path` 会裁掉原生 border，必须用双层）：

```css
.hud-panel { position: relative; padding: 1px; background: var(--border); }
.hud-panel > .hud-panel__body {
  height: 100%;
  background: var(--surface);
  /* 内层用同位切角，缩进 1px 后露出外层 1px 边 */
  clip-path: polygon(11px 0, 100% 0, 100% calc(100% - 11px), calc(100% - 11px) 100%, 0 100%, 0 11px);
}
/* 外层 --cut-lg:12px，内层 11px；按钮 --cut-md:8px 时内层 7px */
```

> 若 DOM 不允许嵌套，退路：`clip-path` + `background: linear-gradient(...)` 伪造 1px 边，**不要**用 `box-shadow` 模拟切角边（会被裁掉）。

**铆钉画法**（只放在未被切的角：右上与左下；每面板 2 颗，超过 2 颗会变蒸汽朋克）：

```css
.hud-panel::before, .hud-panel::after {
  content: ""; position: absolute; width: 3px; height: 3px; border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, var(--rivet) 0 1px, #3A444A 1px 2px);
}
.hud-panel::before { top: 4px; right: 4px; }
.hud-panel::after  { bottom: 4px; left: 4px; }
```

**网格线与刻度：**
- 标题栏与空态区背景：`background-image: linear-gradient(var(--grid-line) 1px, transparent 1px), linear-gradient(90deg, var(--grid-line) 1px, transparent 1px); background-size: 24px 24px;` 网格不覆盖正文区。
- 状态模块顶部 2px 刻度条：`repeating-linear-gradient(90deg, var(--border-strong) 0 1px, transparent 1px 8px)`，仅运行中显示 accent 色刻度。
- HUD 角落标记：面板左上切角处 12px 直角折线 `border-left/border-top: 1px solid var(--accent)`，仅用于「当前选中实例」与「模态标题」。

### 2.4 阴影与动效（HUD 发光克制）

| 令牌 | 值 | 用途 |
|---|---|---|
| `--shadow-sm` | `0 1px 0 rgba(0,0,0,.5)` | 实例卡静置（硬边，不模糊） |
| `--shadow-md` | `0 4px 12px rgba(0,0,0,.45)` | 悬浮层、Toast |
| `--shadow-lg` | `0 16px 40px rgba(0,0,0,.60)` | 模态（**全窗口唯一允许的大模糊**） |
| `--glow-active` | `inset 0 0 0 1px rgba(255,107,61,.35), 0 0 8px rgba(255,107,61,.10)` | 激活态唯一光晕，禁止再叠加第二层 |

- 动效仅 3 种：`150ms` 背景/描边过渡、`2s` 过渡态状态灯呼吸、`200ms` 模态淡入。**禁止**位移动画、缩放、旋转扫描线。
- `prefers-reduced-motion: reduce` 时：呼吸改常亮（用静态空心形状表达「进行中」），过渡时长归零。

---

## 3. 窗口布局视觉稿与双视图共存

### 3.1 基准尺寸

| 视图 | 尺寸 | 说明 |
|---|---|---|
| A · 控制台（默认启动） | **900 × 620** | 左侧实例列表 + 右侧详情/日志；比旧 720×560 多出 180px 给实例列表 |
| B · 内嵌 WebUI | **1200 × 800** | 工具条 + 14 路由快捷入口 + WebView 内容 |
| 最小尺寸 | 760 × 520 | 低于此值左栏折叠为 56px 图标条，日志区保持 ≥120px |

**共存规则（Phase 2/3 共守）：**
1. 同一窗口内两视图切换，**不销毁 WebView 实例**（切 CSS 显隐 / WebContentsView 挂载），否则鉴权注入与终端会话丢失。
2. 两视图**各自记忆窗口尺寸与位置**；进 B resize 到记忆的 1200×800（超出屏幕则主屏居中并收缩），回 A 恢复 900×620。
3. 顶条（44px）为两视图共用外壳；B 视图的 WebUI **内容 DOM 不得注入任何外壳 CSS**——它是内核资产，升级即变。类 HUD 感只存在于外壳 chrome（顶条、工具条、路由 rail、底栏）。
4. 视图 B 下后台探活与日志尾继续运行；异常时在顶条状态徽标 + 托盘图标提示。
5. 中文路径与越界回退由 Phase 2/3 处理；视觉上路径一律单行省略号截断。

### 3.2 视图 A · 控制台 ASCII（900 × 620）

```
900 ───────────────────────────────────────────────────────────────────────────────
┌──────────────────────────────────────────────────────────────────────────────────┐
│◣ ⬡ NAPCAT 控制底座  [PROFILE: SnowCat ▾] │ [控制台] [WebUI] │  13:42 ● │ ─ □ ✕ │ 44 顶条
│  13/700 #F2F5F7     11/400 #A9B2B8       │  切角 tab 2px 橙高亮 │ 28px 窗控      │ 网格底纹
├───────────────────────┬──────────────────────────────────────────────────────────┤
│ 实例 INSTANCES   [+]  │ ◣ 实例 01 · SnowCat-QQ          [运行中] ⚙ ⋯  │ 44 详情头
│ ┌───────────────────┐ │ ─────────────────────────────────────────────────────── │
│ │◆ SnowCat-QQ   运行中│ │ ┌────────────┐┌────────────┐┌────────────┐┌──────────┐│
│ │  onekey  6099      │ │ │ ◆ QQ 进程   │ │ ◆ WebUI    │ │ ◇ 接入点   │ │ ▬ 选号   ││ 112 状态簇
│ └───────────────────┘ │ │ │ 运行中 8 PID│ │ 在线 :6099 │ │ 1/3 就绪   │ │ UIN 已选 ││ 2×2 或 4×1
│ ┌───────────────────┐ │ │ └────────────┘└────────────┘└────────────┘└──────────┘│
│ │◇ Bot-02       未配置│ │ ─────────────────────────────────────────────────────── │
│ │  shell-node  自动   │ │ 账号 348******   QQ 9.9.37-54395   内核 4.18.28        │ 72 运行时信息
│ └───────────────────┘ │  launchType shell-node   路径 …\SnowCat.Shell\  ⧉        │ mono 12/18
│ ┌───────────────────┐ │ ─────────────────────────────────────────────────────── │
│ │○ Bot-03       未运行│ │ [ 启动 ]  [ 停止 ]  [ 重启 ]   [ 选号 ] [打开 WebUI ⧉]  │ 48 操作区
│ └───────────────────┘ │   primary   danger  secondary   secondary  secondary      │
│  发现中 ◌ 扫描 2/3    │ ─────────────────────────────────────────────────────── │
│  [+ 添加 / 自动发现]  │ ▣ LOG  [全部▾] [清] [复制]                   自动滚动 ↓ │ 24 日志头
│  210px               │ ┌──────────────────────────────────────────────────────┐ │
│                      │ │ 19:31:33 INFO  napcat imported ok                   │ │
│                      │ │ 19:31:34 OK    WebUI ready :6099                    │ │ 272 flex
│                      │ │ 19:31:40 WARN  endpoint ws client retry 1/3          │ │ mono 12/18
│                      │ │ 19:31:42 ERROR inject failed: winmm.dll missing     │ │ 等宽 · 凹槽
│                      │ └──────────────────────────────────────────────────────┘ │
├───────────────────────┴──────────────────────────────────────────────────────────┤
│ ⬡ 1 RUNNING / 3 TOTAL      端口 6099 · 6199      UTC+8 19:42        ● READY      │ 28 底栏
└──────────────────────────────────────────────────────────────────────────────────┘
```

**视图 A 尺寸表（620px 纵向）：**

| 分区 | 高度 | X / Y | 背景与说明 |
|---|---|---|---|
| 顶条 | 44 | 0–620 / 0–44 | `--head-bg` + 24px 网格；整条为拖拽区；下沿 1px `--accent`（仅 40% 宽，从左侧起） |
| 左栏 | 476 | 0–210 / 44–520 | `--surface`；右边界 1px `--border` |
| 详情头 | 44 | 210–884 / 44–88 | `--surface`；含切角 12px + 左上 HUD 角标 |
| 状态簇 | 112 | 210–884 / 88–200 | 4 列 × 1 行（每格 155×88，gap 8）或 2×2；每格 2px 顶部刻度 |
| 运行时信息 | 72 | 210–884 / 200–272 | `--surface-sunken` 凹槽；2 行 mono；路径省略号 |
| 操作区 | 48 | 210–884 / 272–320 | 5 个 32px 按钮，左主右次，间距 8 |
| 日志区 | 200(flex) | 210–884 / 320–520 | 凹槽 `--surface-sunken`；行高 18 |
| 底栏 | 28 | 0–900 / 592–620 | `--head-bg`；实例计数 / 端口 / 时间 / READY |

> 误差说明：详情区各段合计 44+112+72+48+200 = 476，与左栏一致；顶条 44 + 476 + 底栏 28 = 548，剩余 72px 为内容区上下留白与分区间距（`--sp-4`），由 flex 分配。**不锁死每段像素**，保持日志区最小 160px 即可。

**响应式断点：**
- 宽 < 760：左栏收为 56px 图标条（仅状态灯 + 序号），点击展开浮层 210px。
- 高 < 560：状态簇 4→2 列并压缩至 88px；运行时信息折叠为单行 32px；日志区保底 120px。
- 150% DPI：字号用 `px` 但整体布局走 `rem` 缩放基准，日志行高同步 ×1.25。

### 3.3 视图 B · 内嵌 WebUI ASCII（1200 × 800）

```
1200 ─────────────────────────────────────────────────────────────────────────────────────────
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│◣ ⬡ NAPCAT 控制底座 [PROFILE: SnowCat ▾] │ [控制台] [WebUI] │  ● READY │ ─ □ ✕              │44
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ ◀ ▶ ↻ │ 🔒 127.0.0.1:6099/webui/network  (只读)      │ ↗ 外开 │ ⚠ 外开需重新登录           │40 工具条
├────┬─────────────────────────────────────────────────────────────────────────────────────────┤
│ ◣  │                                                                                         │
│ ⌂  │                                                                                         │
│ ⚙  │            W E B V I E W   C O N T E N T                                                │692 内容
│ ▤  │            （内核 WebUI 原生样式，外壳不注入 CSS）                                      │
│ ◉  │                                                                                         │
│ ⎈  │                                                                                         │
│ ⋯  │                                                                                         │
│ 56 │                                                                                         │
├────┴─────────────────────────────────────────────────────────────────────────────────────────┤
│ 14 ROUTES: 总览 / 登录 / 网络 / 配置 / 日志 / 调试 / 文件 / 终端 / 插件 / 商店 / 扩展 / 关于   │24 底栏
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

- 工具条 40px：`--head-bg`，3 个 24px 图标按钮 + 只读地址栏（`--surface-sunken`，`--font-mono` 11px，`--text-secondary`）+ 外开按钮；按钮 `disabled` 态用 `--border` 而非隐藏。
- 左侧 route rail 56px：14 个路由按钮分 2 组（核心 6 / 扩展 8），24×24 图标 + tooltip；当前路由左侧 2px `--accent` 竖条 + `--accent-soft` 背景。
- 底栏 24px：路由快捷入口文字标签（11px），超出宽度横向滚动，**不换行**。

---

## 4. 组件视觉规范

### 4.1 切角面板与状态灯

**实例卡（切角面板的标准应用）**
- 尺寸：左栏满宽 194px × 64px，`--cut-md:8px`，双层 1px 边框（`--border`），内边距 10px。
- 结构：左侧状态灯 10px → gap 8 → 名称 13/600 + 副行 11px mono（`launchType · 端口`）→ 右侧状态值 11px。
- 选中态：**不用整块变色**，改用 ①外层边框 `--accent`（1px）②左上 HUD 角标 12px ③背景 `--surface-raised`。未选中卡 hover 仅边框改 `--border-strong`，无位移。
- 卡片右下切角处不放假铆钉（切角本身即装饰）；铆钉只在右上/左下出现，且仅详情大面板使用。

**状态灯与状态值（形状 + 颜色 + 文字三重编码）**

| 状态 | 形状 | 颜色 | 文字 | 动效 |
|---|---|---|---|---|
| 运行中 / 在线 | **实心菱形** 10×10（旋转 45° 的方） | `--success` | 运行中 / 在线 / 已就绪 | 常亮 |
| 启动中 / 探活中 | **空心菱形** 10×10，2px 描边 | `--warning` | 启动中… / 检测中… | 2s 呼吸 opacity 1→.45 |
| 未运行 | **实心横杠** 10×2px | `--text-muted` | 未运行 | 静止 |
| 未配置 / 未发现 | **空心方** 10×10 + 中心点 | `--text-muted` | 未配置 | 静止 |
| 发现中 | **空心圆** 12px + 1/4 弧 `--info` | `--info` | 发现中 2/3 | 2s 呼吸 |
| 异常 | **实心方** 10×10 + 中心镂空 `!` | `--danger` | 异常 / 探活失败 | **常亮，禁止闪烁** |

> 灯永远伴随文字状态值；红绿色盲用户靠形状（菱/杠/方/圆）即可区分。日志等级同样带 `[INFO]/[WARN]/[ERROR]` 文字前缀。

### 4.2 四类按钮

统一：高度 32px，`--cut-md:8px`（双层 1px 边），字号 13px/600，内边距 0 12px，图标 14px，过渡 150ms。

| 类型 | 默认 | Hover | Press | 禁用 |
|---|---|---|---|---|
| 主按钮（启动） | bg `--accent` `#FF6B3D`、字 `--accent-ink`（6.31:1） | `--accent-hover` | `--accent-press` | bg `--surface-sunken`、字 `--text-muted`、边框 `--border`、cursor not-allowed |
| 次按钮（停止外的一切） | bg `--surface-raised`、1px `--border-strong`、字 `--text` | bg `#333B41`、边 `--accent`、字 `--text-strong` | bg `--surface` | 同禁用通用态 |
| 危险按钮（停止/重启） | bg `--danger-fill` `#C7483E`、白字（4.75:1） | `#B93F36` | `#A8362E` | 同禁用通用态 |
| 图标按钮（复制/外开/设置） | 24×24 可视、热区 32×32、无底、icon `--text-secondary` | bg `--surface-raised`、icon `--text-strong` | bg `--surface-sunken` | opacity .4 |

- **禁止白字配 `--accent`**（2.83:1，不达标）；白字只配 `--danger-fill` 系。
- 加载中按钮保持宽度不变，图标换 12px 旋转指示器，`aria-busy=true`；旋转是**唯一允许的动效例外**，reduced-motion 时改静态省略号。
- 相邻按钮间距 8px；主操作左对齐、出口类右对齐，中间弹性空白，不平铺。

### 4.3 徽章

- 高 18px，内边距 0 6px，`--cut-sm:4px` 四切角八边形，11px/600，字距 .4px，1px 边。
- 中性：bg `--surface-raised`、字 `--text-secondary`、边 `--border-strong`（`onekey` / `shell-node`）。
- 警示：bg `--accent-soft`、字 `--accent`、边 `rgba(255,107,61,.4)`（`SnowCat 预设` / `需选号`）。
- 状态：字/边用对应 `--success / --warning / --danger / --info`，底为对应色 10% 透明度。
- **禁止**胶囊圆角（r999）与品牌色大色块填充。

### 4.4 输入框与字段

- 高 32px，`--cut-md`，bg `--surface-sunken`，1px `--border-strong`（3.89:1 ✓），padding 0 10px，13px `--text`。
- Focus：边框 `--accent` + `box-shadow: 0 0 0 2px rgba(255,107,61,.28)`（不占布局）；另加 `:focus-visible` 2px 环。
- Error：边框 `--danger` + `0 0 0 2px rgba(255,90,78,.22)`，下方 11px `--danger` 文案 + `role=alert` 图标。
- 只读（地址栏、 token 掩码）：bg `--surface-sunken`、字 `--text-secondary`、无 focus ring，右侧 12px 锁形图标；token 显示为 `••••••••a1`，**复制按钮是独立图标按钮**。
- 字段标签 11px `--text-secondary` 在上，控件在下，间距 6px；字段纵向间距 16px。

### 4.5 日志区

- 外框：`--surface-sunken`，1px `--border`，`--cut-md`，`overflow-y:auto`，`scrollbar-width:thin; scrollbar-color: #6B7780 transparent`。
- 三列 CSS Grid：时间戳 64px（`--text-muted` mono 11px）｜等级 52px（11px/600 按语义色）｜正文 flex（`--text` mono 12px）。行高 18px，padding 0 10px。
- 等级色：INFO `--text-secondary`｜OK `--success`｜WARN `--warning`｜ERROR/FATAL `--danger`｜DEBUG `--text-muted`（默认折叠）。
- ERROR 行左侧 2px `--danger` 常驻标记 + 背景 `rgba(255,90,78,.06)`；行间不加边框（长读降噪）；hover 背景 `rgba(255,255,255,.03)`。
- 正文对比度 `--text` on `--surface-sunken` = **13.15:1**；时间戳 `--text-muted` = **6.77:1**，均达标。**禁止**纯黑底/纯白字/整屏高饱和。
- 时间戳：日志源为 UTC，展示 +8 并在日志头标注 `UTC+8`；格式 `HH:mm:ss`。
- 回到底部浮标：28×28 切角按钮，`--surface-raised`，用户上滚 > 3 行时出现。

### 4.6 实例自动发现界面

- 发现中：左栏底部 36px 条，空心圆 `--info` 呼吸 + 文案「发现中 2/3」+ 2px 进度刻度条（完成段 `--info`）。
- 发现结果行：每段 64px 实例卡，状态值用徽章区分：
  - 已发现未配置 → `未配置`（中性徽章 + 空心方灯）+ 右侧 `[配置]` 图标按钮
  - 已配置 → 按实例状态灯显示
  - 异常（路径失效/探测超时）→ `异常`（危险徽章 + 方心 `!` 灯）+ `[重新定位]` 按钮
- 发现结果为 0：空态文案「未发现本机 NapCat 运行时，可手动添加」，下方次按钮 `[手动添加实例]`。
- 发现过程**禁止**全屏 loading 遮罩；后台发现不阻塞已配置实例操作。

### 4.7 运行时选号弹层（不预设账号）

- 模态 480×360，`--cut-lg`，双层边框；标题「选择运行账号 · 实例 01」，右上 24px 关闭。
- 内容：账号列表（每行 44px：头像位 28px 六角占位 + `UIN 348******` mono + `[快速登录]` 小按钮），未配置账号单独一组标注「手动输入 UIN」。
- 底部：输入框「UIN（可选）」+ `[跳过]` 次按钮 + `[确认]` 主按钮。
- **视觉硬约束**：任何位置不得出现预填账号、示例真实 QQ 号、禁号；占位符写 `请输入 UIN（可选）`，不写数字样例。
- 加载列表时：3 行 44px 骨架条（`--surface-raised` + 1px 微光扫过动画，reduced-motion 时静态）。

### 4.8 WebUI 工具条

- 高 40px，`--head-bg`；控件顺序固定：`◀ ▶ ↻ │ 只读地址栏 │ ↗外开 │ 状态提示`。
- 地址栏只读、mono 11px、`--text-secondary`，前缀锁形图标 `--info`，尾部 `只读` 11px 徽章。
- 前进/后退禁用态用 `--border` 边框 + opacity .45，**保留按钮位置**（不隐藏，避免布局跳动）。
- 外开按钮带 `⚠` 提示图标，tooltip「外部浏览器需重新登录」。
- route rail 当前项：左侧 2px `--accent` + `--accent-soft` 背景 + `--text-strong` 图标；未激活 `--text-muted`。
- WebView 容器 `role=document`、`aria-label="WebUI 内容"`；模态打开时置 `inert`。
- **不注入 CSS 到 WebUI DOM**（见 §3.1 规则 3）。

### 4.9 设置模态与 Profile 入口

- 模态：宽 560px、`max-height: 80vh`、`--cut-lg`、`--shadow-lg`、遮罩 `--overlay`。
- 左侧分组导航 140px：通用 / 实例 / 外观 / 关于；当前项 2px `--accent` 竖条 + `--accent-soft` 背景。
- 右侧内容：分组标题 12px/600 + 1px `--border-soft` 分隔；字段按 §4.4；底部固定操作栏 48px 右对齐 `[取消]` + `[保存]`。
- 外观分组提供主题切换（深色金属 / 浅色金属 / 跟随系统），**默认深色金属**。
- **Profile 切换入口**（顶条左侧 chip，非模态）：高 24px、`--cut-sm`、bg `--surface-raised`、1px `--border-strong`、文本 `PROFILE: SnowCat ▾` 11px。
  - 下拉面板 220px：内置 `SnowCat（内置预设）` 带 `--accent-soft` 徽章；其余为用户自定义 profile；底部 `[+ 新增 Profile]` 次按钮。
  - 视觉上 Profile 是**配置集合**，不是品牌标识：图标一律六角模块，不得用猫头。
  - 切换 profile 后实例列表重排，但视觉规范不变；不显示任何 QQ 号作为 profile 名。

### 4.10 Toast / 空态 / 加载态

- Toast：底部居中距底 24px，`padding: 10px 14px`，`--cut-md`，bg `--surface-raised`，1px `--border-strong`，`--shadow-md`，13px `--text`；成功/警示/错误左侧 6px 圆点（`--success/--warning/--danger`）+ 文字标签；3s 消失，200ms 淡入淡出。
- 空态：日志/实例列表居中，40px 六角描边图标 `--border-strong`，主文案 12px `--text-secondary`，副文案 11px `--text-muted`；24px 网格背景；**禁止**大面积插画与猫脸。
- 加载态：优先局部骨架/进度刻度条；仅首次冷启动允许 24px 旋转指示器居中。禁止骨架扫过动画超过 1.2s 循环、禁止扫描线全屏滚动。

---

## 5. 托盘三态图标（机甲风，逐尺寸绘制）

**共享图形语言：** 六角模块（半径 = 画布 42%）+ 中心状态符号 + 右上 2px 缺口（HUD 扫描口）。透明背景，1px 深色外描边 `#14181B` 保证浅色任务栏可见。**每个尺寸独立绘制，禁止缩放 48px 位图。**

| 态 | 16×16 | 32×32 | 48×48 | 中心符号 | 触发 |
|---|---|---|---|---|---|
| 未启动 | 六角 1px 描边 `#8B969D`，中心 6×1px 横杠 | 六角 2px，横杠 10×2px | 六角 3px，横杠 16×3px，加 2 颗 1px 铆钉 | `—` | 全部实例未运行 |
| 运行中 | 六角 1.5px 描边 `#FF6B3D` + 中心 2×7px 实心竖条（深色底 `#242A2E` 填充六角内部） | 描边 2.5px，竖条 4×14px | 描边 4px，竖条 6×22px + 右上缺口内嵌 `--success` 2px 点 | `▮` | ≥1 实例运行且探活通过 |
| 异常 | 六角 1.5px 描边 `#FF5A4E`，中心 `!`（2×6px 竖条 + 2×2px 点） | 描边 2.5px，`!` 为 3×12px + 3×3px | 描边 4px，`!` 为 5×18px + 5×5px，右上缺口断开 3px | `!` | 期望运行但探活失败 / 进程消失 / 配置失效 |

**绘制底线：**
- 16px 下线宽不得小于 1px；三态在灰度下靠形状（横杠/竖条/感叹号）可辨。
- 运行中态六角内部填充 `--surface #242A2E`，不用纯黑；浅色任务栏下深色描边保证边界。
- 文件：`tray_idle.ico` / `tray_running.ico` / `tray_error.ico`，每文件内含 16/32/48 三帧，交 Phase 3 生成；**不得复用 v1 猫头 ICO**。

---

## 6. 可访问性底线（实测）

### 6.1 对比度实测表（WCAG 2.1）

| 前景 | 背景 | 比值 | 要求 |
|---|---|---|---|
| `--text #D8DEE2` | `--canvas #1B1F22` | **12.22:1** | 正文 ≥4.5 ✓ |
| `--text` | `--surface-sunken #14181B`（日志） | **13.15:1** | 长读 ✓ |
| `--text-strong #F2F5F7` | `--surface #242A2E` | **13.27:1** | 标题 ✓ |
| `--text-secondary #A9B2B8` | `--surface #242A2E` | **6.74:1** | 次要正文 ✓ |
| `--text-muted #96A1A8` | `--surface-raised #2C3338` | **4.86:1** | 最弱一处仍 ✓ |
| `--accent #FF6B3D` | `--canvas` | **5.86:1** | 强调文字 ✓ |
| `--accent-ink #14181B` | `--accent` 填充 | **6.31:1** | 主按钮文字 ✓ |
| `#FFFFFF` | `--danger-fill #C7483E` | **4.75:1** | 危险按钮文字 ✓ |
| `--success #4ADE8B` | `--canvas` | **9.57:1** | 状态 ✓ |
| `--warning #F5B740` | `--canvas` | **9.27:1** | 状态 ✓ |
| `--danger #FF5A4E` | `--canvas` | **5.39:1** | 状态 ✓ |
| `--info #4FC3D9` | `--canvas` | **8.01:1** | 状态 ✓ |
| `--border-strong #6B7780` | `--surface #242A2E` | **3.17:1** | 控件边界 ≥3 ✓ |
| `--focus-ring #FF6B3D` | `--canvas` | **5.86:1** | 焦点环 ≥3 ✓ |

> **明确不达标、禁止使用**：白字 on `--accent #FF6B3D` = **2.83:1**；白字 on `--danger #FF5A4E` = **3.08:1**；`#8B969D` on `--surface-raised` = 4.24:1。

### 6.2 其余底线

1. **状态不只靠颜色**：菱形/空心菱/横杠/空心方/空心圆/方心 `!` 六种形状 + 中文状态值 + 日志文字前缀；托盘三态形状不同。
2. **焦点可见**：所有可聚焦元素 `:focus-visible` 用 2px `--focus-ring` + 1px `--canvas` offset；禁止 `outline:none` 无替代。图标按钮热区 ≥32×32，间距 ≥8px。
3. **字号下限 11px**，正文 13px；不使用 10px 以下文字；150% DPI 下不裁切。
4. **动效克制**：仅 150ms 过渡 / 2s 呼吸 / 200ms 淡入；`prefers-reduced-motion: reduce` 关闭呼吸、旋转改静态、过渡归零。
5. **禁止闪烁**：异常灯常亮；无 `blink`、无 >3Hz 闪烁（WCAG 2.3.1）。
6. **语义结构**：实例列表 `role=list`，日志 `role=log` + `aria-live=polite`（仅新增行播报），Toast `role=status`，错误 Toast `role=alert`，双视图 `role=tablist`。
7. **键盘**：tablist 左右方向键切换；模态焦点陷阱；关闭后焦点归还触发元素。

### 6.3 可选浅色金属主题（深色为默认）

通过 `<html data-theme="light">` 覆盖，令牌见 §8。核心映射：canvas `#E8ECEE` / surface `#F5F7F8` / sunken `#DDE3E6` / head `#D8DEE1`；text `#1B2226`（13.55:1 on canvas）、secondary `#4A565D`（6.35:1）、accent `#A83917`（5.41:1，白字 6.44:1）；success `#12693F`（5.66:1）、warning `#8A5A08`（4.98:1）、danger `#A53127`（5.76:1）、info `#0F6175`（5.91:1）。
> 浅色下 `--text-muted #5C6870` 仅用于 canvas/surface（≥4.81:1）；head/sunken 上改用 `--text-secondary`，不得用 muted（4.21–4.42:1）。

---

## 7. 明确避免清单（防 Phase 3 回流）

| # | 不要做 | 原因 |
|---|---|---|
| 1 | 任何暖色雪猫令牌（`#D66442 / #FAF8F5 / #FFECE2 / #BF5738`）与猫头/猫脸图形 | 用户明确否决 v1 |
| 2 | 蓝色/紫色科技渐变、赛博霓虹、玻璃拟态 | 用户否决的 3 个备选 |
| 3 | 纯黑 `#000` 背景 + 高饱和霓虹外发光 | 不是机甲 HUD，是游戏皮肤 |
| 4 | 圆角卡片 / 胶囊徽章代替切角 | 丢失 hallmark，退回通用模板 |
| 5 | 白字配 `--accent` 或 `--danger` 原始填充 | 2.83:1 / 3.08:1 未达 AA |
| 6 | 给 WebUI 内容 DOM 注入外壳 CSS | 内核资产会升级覆写，且破坏其自身功能 |
| 7 | 状态灯只变色不换形状、不配文字 | 红绿色盲不可辨 |
| 8 | 异常灯闪烁 / 全屏扫描线 / 位移动画 | 光敏风险 + 长时间盯守疲劳 |
| 9 | 预填任何真实 QQ 号、禁号、AstrBot 端口 6185、固定 6099/6199 | 通用底座禁止专用绑定 |
| 10 | 把 SnowCat 当品牌主题延伸到图标/配色 | 它只是一个 profile 名称 |
| 11 | 阴影堆叠超过 2 层 / 大模糊光晕出现在非模态 | HUD 发光要克制 |
| 12 | 每面板 >2 颗铆钉、铆钉压在切角上 | 变蒸汽朋克，破坏精密感 |
| 13 | 输入框/按钮用装饰级 `--border #3A444A` 作边界 | 1.66:1 不达控件 3:1 |
| 14 | 16px 托盘图标由 48px 缩放 | 糊成一团，必须逐尺寸绘制 |
| 15 | 日志用纯黑底纯白字或整屏等级高亮 | 长读疲劳，仅异常行着色 |

---

## 8. 给 Phase 3 的直接可执行 CSS 变量清单

```css
/* ============ Phase 1 v2 · Mecha HUD 令牌（深色为默认） ============ */
:root {
  /* —— 金属灰阶 —— */
  --canvas:              #1B1F22;
  --surface:             #242A2E;
  --surface-raised:      #2C3338;
  --surface-sunken:      #14181B;
  --head-bg:             #20262A;
  --grid-line:           rgba(107,119,128,.10);

  /* —— 强调与状态 —— */
  --accent:              #FF6B3D;   /* 主操作/焦点，白字禁用 */
  --accent-hover:        #FF8259;
  --accent-press:        #E8552A;
  --accent-ink:          #14181B;   /* 主按钮文字 6.31:1 */
  --accent-soft:         rgba(255,107,61,.12);
  --success:             #4ADE8B;
  --warning:             #F5B740;
  --danger:              #FF5A4E;
  --danger-fill:         #C7483E;   /* 白字 4.75:1 */
  --danger-hover:        #B93F36;
  --danger-press:        #A8362E;
  --info:                #4FC3D9;

  /* —— 文字 —— */
  --text:                #D8DEE2;
  --text-strong:         #F2F5F7;
  --text-secondary:      #A9B2B8;
  --text-muted:          #96A1A8;
  --text-inverse:        #F2F5F7;

  /* —— 边框 / 铆钉 / 焦点 / 遮罩 —— */
  --border:              #3A444A;   /* 装饰分缝 */
  --border-soft:         #2C3338;
  --border-strong:       #6B7780;   /* 控件边界 ≥3:1 */
  --rivet:               #7A868E;
  --focus-ring:          #FF6B3D;
  --focus-halo:          rgba(255,107,61,.28);
  --overlay:             rgba(10,14,16,.72);

  /* —— 字体族 —— */
  --font-sans:  "Microsoft YaHei UI", "PingFang SC", "Segoe UI", sans-serif;
  --font-mono:  "Cascadia Mono", "JetBrains Mono", Consolas, "Courier New", monospace;

  /* —— 字号 / 行高（三档阶梯 + 数值强调） —— */
  --fs-brand:    13px;  --lh-brand:    20px;
  --fs-section:  12px;  --lh-section:  18px;
  --fs-body:     13px;  --lh-body:     20px;
  --fs-value:    13px;  --lh-value:    20px;
  --fs-caption:  11px;  --lh-caption:  16px;
  --fs-mono:     12px;  --lh-mono:     18px;
  --fs-num:      13px;  --lh-num:      18px;

  /* —— 间距 4px 标尺 —— */
  --sp-1: 4px;  --sp-2: 8px;  --sp-3: 12px;
  --sp-4: 16px; --sp-5: 20px; --sp-6: 24px;

  /* —— 切角（替代圆角） —— */
  --cut-sm:  4px;
  --cut-md:  8px;
  --cut-lg:  12px;
  --r-dot:   999px;      /* 仅状态灯与进度条端点 */

  /* —— 阴影 / 发光 —— */
  --shadow-sm:  0 1px 0 rgba(0,0,0,.50);
  --shadow-md:  0 4px 12px rgba(0,0,0,.45);
  --shadow-lg:  0 16px 40px rgba(0,0,0,.60);
  --glow-active: inset 0 0 0 1px rgba(255,107,61,.35), 0 0 8px rgba(255,107,61,.10);

  /* —— 动效 —— */
  --ease:        cubic-bezier(.2, .7, .3, 1);
  --dur-fast:    150ms;
  --dur-breathe: 2s;
  --dur-fade:    200ms;

  /* —— 布局尺寸 —— */
  --win-console-w: 900px;   --win-console-h: 620px;
  --win-webui-w:   1200px;  --win-webui-h:   800px;
  --win-min-w:     760px;   --win-min-h:     520px;
  --titlebar-h:    44px;
  --footer-h:      28px;
  --webui-toolbar-h: 40px;
  --webui-rail-w:    56px;
  --sidebar-w:     210px;
  --sidebar-collapsed-w: 56px;
  --status-cluster-h: 112px;
  --runtime-h:       72px;
  --action-h:        48px;
  --log-min-h:      160px;
  --log-line-h:      18px;
  --btn-h:           32px;
  --content-pad-x:   16px;
}

/* ============ 可选浅色金属主题：html[data-theme="light"] ============ */
html[data-theme="light"] {
  --canvas:         #E8ECEE;
  --surface:        #F5F7F8;
  --surface-raised: #FFFFFF;
  --surface-sunken: #DDE3E6;
  --head-bg:        #D8DEE1;
  --grid-line:      rgba(27,34,38,.07);
  --text:           #1B2226;
  --text-strong:    #10171B;
  --text-secondary: #4A565D;
  --text-muted:     #5C6870;   /* 仅 canvas/surface 使用 */
  --accent:         #A83917;   /* 白字 6.44:1 */
  --accent-hover:   #BD431D;
  --accent-press:   #8E2F12;
  --accent-ink:     #FFFFFF;
  --accent-soft:    rgba(168,57,23,.10);
  --success:        #12693F;
  --warning:        #8A5A08;
  --danger:         #A53127;
  --danger-fill:    #A53127;
  --danger-hover:   #8F281F;
  --danger-press:   #7C231B;
  --info:           #0F6175;
  --border:         #B7C1C6;
  --border-soft:    #C9D2D6;
  --border-strong:  #6B7780;
  --rivet:          #6B7780;
  --focus-ring:     #A83917;
  --overlay:        rgba(20,26,30,.42);
  --shadow-sm:      0 1px 0 rgba(27,34,38,.12);
  --shadow-md:      0 4px 12px rgba(27,34,38,.14);
  --shadow-lg:      0 16px 40px rgba(27,34,38,.22);
  --glow-active:    inset 0 0 0 1px rgba(168,57,23,.30), 0 0 8px rgba(168,57,23,.08);
}

/* ============ 通用切角与铆钉工具类 ============ */
.hud-cut { clip-path: polygon(
  var(--cut, 8px) 0, 100% 0,
  100% calc(100% - var(--cut, 8px)),
  calc(100% - var(--cut, 8px)) 100%,
  0 100%, 0 var(--cut, 8px)); }
.hud-cut--octa { clip-path: polygon(
  var(--cut, 8px) 0, calc(100% - var(--cut, 8px)) 0, 100% var(--cut, 8px),
  100% calc(100% - var(--cut, 8px)), calc(100% - var(--cut, 8px)) 100%,
  var(--cut, 8px) 100%, 0 calc(100% - var(--cut, 8px)), 0 var(--cut, 8px)); }

.hud-panel { position: relative; padding: 1px; background: var(--border); }
.hud-panel > .hud-panel__body { height: 100%; background: var(--surface); }
.hud-panel--cut-sm { clip-path: polygon(4px 0,100% 0,100% calc(100% - 4px),calc(100% - 4px) 100%,0 100%,0 4px); }
.hud-panel--cut-sm > .hud-panel__body { clip-path: polygon(3px 0,100% 0,100% calc(100% - 3px),calc(100% - 3px) 100%,0 100%,0 3px); }
.hud-panel--cut-md { clip-path: polygon(8px 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%,0 8px); }
.hud-panel--cut-md > .hud-panel__body { clip-path: polygon(7px 0,100% 0,100% calc(100% - 7px),calc(100% - 7px) 100%,0 100%,0 7px); }
.hud-panel--cut-lg { clip-path: polygon(12px 0,100% 0,100% calc(100% - 12px),calc(100% - 12px) 100%,0 100%,0 12px); }
.hud-panel--cut-lg > .hud-panel__body { clip-path: polygon(11px 0,100% 0,100% calc(100% - 11px),calc(100% - 11px) 100%,0 100%,0 11px); }

.hud-panel::before, .hud-panel::after {
  content: ""; position: absolute; width: 3px; height: 3px; border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, var(--rivet) 0 1px, #3A444A 1px 2px);
  pointer-events: none;
}
.hud-panel::before { top: 4px; right: 4px; }
.hud-panel::after  { bottom: 4px; left: 4px; }

:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
  }
}
```

---

**交付确认：** 本规范给出可直接落地的 HEX / CSS 变量 / 尺寸 / ASCII 稿 / 对比度实测数据，覆盖 §需求基线全部界面对象。Phase 2 按此定义交互与状态流转，Phase 3 直接复制 §8 令牌块替换 `styles.css:3-79`。视觉取舍以主理人裁决为准。
