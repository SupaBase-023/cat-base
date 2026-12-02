# SnowCat 通用 NapCat 底座 · v2 重构统一简报

> ⚠️ **本文的定位表述已作废（2026-12-02）。**
> 最高依据改为 `docs/产品定位裁决-2026-12-02.md`（SnowCatQQ Desktop，四条支柱）。
> 本文保留为**历史资料**与**执行细节参考**：技术规范、交互规则、视觉令牌仍然有效，
> 但「产品是什么」的部分以裁决为准。本文第 0 节的「用户裁决（最高优先级，不得推翻）」已被 12-02 裁决取代：「只做通用底座」作废，「不绑定 QQ 号 / 不绑定下游产品 / 内核能力交给 WebUI」等解耦原则**继续有效**。
>

> 编排层汇编 · 2026-11-25 · 供 Phase 1/2/3 各成员消费的唯一需求基线
> 本简报优先级高于旧版 visual-spec.md / ux-spec.md（那两版是「专用控制台」，已被用户否决）

---

## 0. 用户裁决（最高优先级，不得推翻）

用户对 v1 交付的评价：「UI 界面很差劲，功能的实现也抱有疑惑」。原话诉求：

1. **通用性**：「我希望它具有泛用性，而不是特定的，不要绑定 QQ 号，也不要绑定 astrbot。当好底座就行。」
2. **定位**：「我只是要一个外壳，让它可以变成 SnowCat QQ Desktop」——外壳是底座，SnowCat 只是其上可切换的一套配置预设（profile）。
3. **视觉**：明确选择「机械机甲 / Mecha HUD」科技机能风（非此前的暖色雪猫）。
4. **WebUI**：保留内嵌完整 WebUI 双视图（外壳管实例/启停/托盘，WebUI 管内核功能）。
5. **工程**：「能用的原地重构，不能用就全新开始」——复用审计判定约 60% 可复用，按原地重构执行。
6. 若实在做不好，「复刻 NapCatQQ Desktop」是可接受兜底。

### 必须消除的 v1 专用绑定（用户明确禁止）
- 硬编码 QQ 号 `2129440169`、禁号 `3862317498` → 全部移除，改为运行时选择。
- 绑定 AstrBot `6185` 端口 / exe 路径 / 四态灯中的 AstrBot 灯 → 全部移除，下游不由外壳决定。
- 硬编码路径 `Q:\机器人\bot`、`snowcat-run.ps1`、版本串 `9.9.37-54395` / `4.18.28` → 改为自动发现 + 可配置。
- 固定端口 `6099` / `6199` → 按实例分配，启动后动态发现。

---

## 1. 本机实测环境（盘点结果）

| 项 | 实测值 |
|---|---|
| QQ 运行时 | `Q:\机器人\bot\SnowCat.Portable\SnowCat.9.9.37-54395.Shell\`（含 QQ.exe、napcat.mjs、node_modules、config、static） |
| 启动脚本 | `Q:\机器人\bot\SnowCat.Portable\tools\build\snowcat-run.ps1`（SnowCat 专用，v2 不得依赖它作为唯一启动方式） |
| QQ 进程 | 盘点时有 8 个 QQ.exe 进程在运行 |
| NapCatQQ Desktop | 3.1.8 已安装（`Q:\机器人\NapCatQQ-Desktop.exe`），启动后进程存活但**无可见窗口**（单实例/隐藏启动），无法作为视觉截图参考 |
| WebView2 | 本机具备（EBWebView 用户数据目录存在） |
| Node/npm | v22.22.2 / 10.9.7 |

> 结论：视觉参考以用户指定的 Mecha HUD 为准，不依赖 NapCatQQ Desktop 截图；功能参考见 `docs/napcat-desktop-features.md`（14 个 WebUI 路由 + B 类桌面能力）。

---

## 2. 源码复用审计结论（来自 reuse-auditor）

**可原样复用**：`events.ts`、`log-tail.ts`、`Modal.tsx`、`ConfirmDialog.tsx`、`TotpDialog.tsx`、`vite.config.ts`、`tsconfig*.json`
**参数化后复用**：`window-manager.ts`、`tray.ts`、`ipc.ts`、`autostart.ts`、`api-client.ts`、`webui.ts`、`main/index.ts`、`preload/index.ts`、多数展示组件
**需重写**：`config.ts`、`process-manager.ts`（脚本层）、`status.ts`（灯层）、`types.ts`、`App.tsx`、`AccountSummary.tsx`、`ActionBar.tsx`、`ConfigSummary.tsx`、`SettingsModal.tsx`
**硬编码落点**：上述专用值集中在上述需重写文件；暖色令牌集中在 `styles.css:3-79`，`TitleBar.tsx:17-20` 有 4 处硬编码暖色。
**改造顺序建议**：地基模型 → 端口收敛 → 去 AstrBot → 基础设施去品牌 → 运行时发现/选号 → renderer 重写 → 换肤 → 构建改名。

---

## 3. NapCat 通用底座架构结论（来自 napcat-researcher）

### 3.1 实例抽象的必要性
NapCat 生态存在多种运行时形态，外壳不能假设单一目录结构：
- **OneKey 注入版**：`NapCat.XXXX.Shell` + `NapCatWinBootMain.exe` / hook 注入
- **Shell 独立 Node 包**：`node.exe` + `wrapper.node` + `index.js` + `napcat/napcat.mjs`
- **Framework 注入版**、**Linux / Docker / AppImage** 等

→ 必须用 `launchType` 策略抽象「一个可管理的 NapCat 实例（Instance/Profile）」，不同形态用不同启动器。

### 3.2 端口与登录
- WebUI 默认 `6099`，冲突时 NapCat 自动 +1（最多尝试 100 次）→ 外壳端口不能写死，须启动后发现实际端口。
- 鉴权：`SHA256(token + ".napcat")` → `POST /api/auth/login` → `Bearer Credential`（与 v1 实现一致，可复用 api-client/webui 鉴权链路）。
- 登录：快速登录 / 扫码 / 密码 / 新设备验证，全部由 WebUI 承担，外壳只提供入口与深链。

### 3.3 社区外壳可参考的配置模型
- 官方 NapCatQQ-Desktop：Bot / App 实例分层 + SSH 隧道
- MAI Launcher：实例 + 组件 + `local / wsl2 / docker` 运行时抽象

### 3.4 通用底座最小配置模型（建议字段）
```
Instance {
  id            // 与 uin 解耦的稳定标识
  name          // 用户可读名称
  launchType    // onekey | shell-node | framework | external
  qqPath        // QQ.exe 路径（可自动发现）
  shellDir      // NapCat.Shell 目录（可自动发现）
  uin?          // 可选，运行时选择，非必填
  webuiPort?    // 可配置/自动发现，不写死 6099
  token?        // 从 webui.json 动态读，不落明文
  status        // 状态机 + 探活
}
Profile { name, instanceIds[], description }  // SnowCat 只是内置的一个 profile 预设
```

**六条设计原则**：id 与 uin 解耦、launchType 策略化、端口不写死、状态机与探活、密钥隔离、下游（AstrBot 等）不进入底座模型。

---

## 4. 旧资料的有效性
- `docs/napcat-desktop-features.md`：仍有效，作为「外壳需覆盖的桌面能力清单」参考。
- `docs/visual-spec.md`：暖色令牌部分**作废**，其余布局尺寸/可访问性底线可参考。
- `docs/ux-spec.md` v1.2：鉴权/深链/WebView 集成技术细节**仍有效**（与 QQ 号/AstrBot 绑定无关的部分），四态灯与 AstrBot 相关部分**作废**。
- `snowcat-shell/`：原地重构基础，约 60% 可复用。

---

## 5. 交付目标（v2）
一个通用 NapCat 桌面底座：可管理多个实例、自动发现本机 QQ/NapCat、运行时选号、端口/路径可配、内嵌完整 WebUI、托盘常驻、Mecha HUD 视觉、不绑定任何 QQ 号与下游；内置一个名为「SnowCat」的 profile 预设作为开箱配置，但用户可新增/切换到任意 NapCat 实例。
