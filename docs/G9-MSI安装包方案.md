# G-9 · MSI 安装包 —— 打包链与卸载流程方案

> 落实《R3-体验对标审计》§6.3 的 P2 项：**安装包（MSI）**。
> 对标依据：`napcat-desktop-features.md` B 类 #20（实测对方 exe 的 MSI 结构）。

> **本文是动手前的方案。** 下面的每一条都在后续实现中落地，实现与本方案不一致的地方
> 会回来改本文，而不是默默改代码。

---

## 一、对标依据

features B 类 #20 的实测证据：

```
[MSI:ManufacturerQiaoProductCode{B31874CA-10D1-446B-A9F4-AF80FF8B8DB1}ProductLanguage2052
      ProductNameNapCatQQ DesktopProductVersion3.1.7...]
[MSI:Desktop Shortcut#1Uninstaller ShortcutStart Menu Shortcut]
[MSI:Software\NapCatQQ Desktop ... DataRoot[CommonAppDataFolder]NapCatQQ Desktop]
[MSI:Externalkteg7zf3.exe|NapCatQQ-Desktop.exe3.1.7.0]
[MSI:PFilesProgramMenuFolder]
```

拆成能力项：

| 能力项 | 对方证据 |
|---|---|
| MSI 安装包（WiX 生成，x64） | `[MSI:ProductCode{...}ProductVersion3.1.7]` |
| 开始菜单快捷方式 | `[MSI:Start Menu Shortcut]` |
| 桌面快捷方式 | `[MSI:Desktop Shortcut]` |
| 卸载器（控制面板条目） | `[MSI:Uninstaller Shortcut]` |
| 注册表项 | `[MSI:Software\NapCatQQ Desktop ...]` |
| 数据目录声明 | `[MSI:DataRoot[CommonAppDataFolder]NapCatQQ Desktop]` |
| 安装到 Program Files | `[MSI:PFilesProgramMenuFolder]` |

---

## 二、动手前必须先解决的现状问题

我先做了实测，发现**当前分发目录不能直接拿去装 MSI**。三处硬伤：

### 硬伤 1：目录里混着 457MB 的备份垃圾

`Q:\机器人\SnowCatQQ-Desktop-win-x64\resources\` 下有 **48 个 `app.asar.bak-*`，合计 457.3MB**。
整个目录 1011.4MB，其中近一半是历次打包留下的备份。

MSI 绝不能装这些 —— 但根因不在 MSI，而在**打包流程**：备份链一直和正式产物混在同一目录。
修法：备份链改放到**独立的备份目录**（`Q:\机器人\backups\`），产物目录只留 `app.asar`。

### 硬伤 2：那个 exe 不是当前 Electron

| | Q 盘的 exe | 当前 Electron |
|---|---|---|
| 大小 | **456.94 MB** | 172.47 MB |
| ProductName | **NapCat Base** | Electron |
| FileVersion | **3.0.0** | 31.7.7 |

它带着旧品牌名和旧版本号，而且体积是标准 Electron 的 2.6 倍 —— 是 3.0.0 时期的自制打包产物。
拿它装进 MSI，等于「旧壳 + 新 asar」的怪东西。

**修法**：新增一个**干净生产目录**的构建步骤，从 `node_modules/electron/dist` 取干净的
Electron 运行时 + 我们的 app.asar 重新组装。旧目录只作为绿色版历史产物保留。

### 硬伤 3：版本号没治理

`package.json` 的 version 还是 **1.5.0**，而 Release 已经发到 **v1.14.0**。

MSI 的 ProductVersion 必须正确，且「关于」页显示的版本要与实际发布版本一致
（R3 审计里的 P2-24 老待办，一直没做）。**G-9 必须带上版本治理**，否则 MSI 会把
错误版本号刻进注册表与卸载列表。

顺带：`package.json` 的 electron-builder 配置也还是旧名
（`appId: com.napcat.base` / `productName: NapCat Base`）—— R0 改名时的又一处遗漏。

---

## 三、打包链方案

### 3.1 总体流程

```
① npm run build                → dist/（主进程 + 渲染层）
② node scripts/build-release-dir.mjs
     从 node_modules/electron/dist 取干净 Electron 运行时
     + 用 @electron/asar 把 dist/ + package.json + assets/ 打成 app.asar
     → 产出干净生产目录（零删除策略）
③ node scripts/build-msi.mjs
     生成 .wxs（注入版本号 / GUID）
     → candle.exe（.wxs → .wixobj）
     → light.exe（.wixobj → .msi）
     → SnowCatQQDesktop-Setup-<ver>.msi
```

### 3.2 阶段 ②：干净生产目录（`scripts/build-release-dir.mjs`）

| 装什么 | 来源 |
|---|---|
| `SnowCatQQ Desktop.exe` | `node_modules/electron/dist/electron.exe`（改名） |
| `*.dll` `*.pak` `*.dat` `*.bin` `*.json` | 同上 |
| `locales/` | 同上 |
| `LICENSE.electron.txt` `LICENSES.chromium.html` | 同上 |
| `resources/app.asar` | `@electron/asar` 打包 `dist/` + `package.json` + `assets/` |
| `resources/app.asar.unpacked/` | 需 unpack 的原生依赖（`ssh2` 的部分文件） |

**不装什么**（重要）：

- ❌ QQ 运行时、内核运行时（SnowCat / NapCat / SnowLuma）—— 约 1.19GB，
  且下游协议端是**禁商用授权**，**绝不能打进安装包**。组件页提供官方来源下载。
- ❌ `app.asar.bak-*` 任何备份
- ❌ 开发期产物（`release/`、`dist/`、脚本）

### 3.3 阶段 ③：WiX 与工具链

| 项 | 决策 | 理由 |
|---|---|---|
| 工具 | **WiX v3.14.1**（candle + light） | v3 是免安装的二进制包；v4/v5 需要 .NET SDK（本机没有） |
| 获取 | nuget.org 的 `wix.3.14.1.nupkg`（41MB，实测可达） | 解开即得 `tools/candle.exe` `tools/light.exe` |
| 存放 | `tools/wix/`（**不入 git**，加 `.gitignore`） | 体积大；且属于第三方工具链 |
| 权限 | 构建 MSI 需要管理员（写 Program Files + HKLM） | 机器级安装的固有要求 |

**为什么不用 electron-builder**：它**不支持 MSI**（支持 nsis / squirrel / deb / rpm / appimage）。
要做 MSI 只有 WiX 这一条路。而且本项目的 electron-builder 早就被沙箱 `reg.exe` 黑名单拦着
（`build-asar.mjs` 头注释），用不上。

### 3.4 MSI 结构（`scripts/wix/snowcatqq.wxs`）

| 项 | 值 |
|---|---|
| ProductName | SnowCatQQ Desktop |
| Manufacturer | SnowCatQQ Desktop Contributors |
| ProductVersion | 从 `package.json` 注入（如 `1.14.0`） |
| ProductCode | **每个版本不同**（由版本号确定性派生的 GUID） |
| UpgradeCode | **固定 GUID**（跨版本不变） |
| MajorUpgrade | `AllowSameVersionUpgrades="yes"` —— 同版本重装也算升级，修 MSI 缓存问题 |
| 安装目录 | `[ProgramFiles64Folder]SnowCatQQ Desktop`（对齐 features 的 `PFilesProgramMenuFolder`） |
| 权限 | `InstallScope` = perMachine（需管理员） |
| 语言 | 2052（简体中文），对齐 features 的 `ProductLanguage2052` |

**文件组件**：把生产目录按目录分组件（exe / dlls / locales / resources），
便于 MSI 的按需组件与修复。

**注册表**：

```
HKLM\Software\SnowCatQQ Desktop
  DisplayName     = SnowCatQQ Desktop
  DisplayVersion  = <version>
  Publisher       = SnowCatQQ Desktop Contributors
  InstallLocation = [ProgramFiles64Folder]SnowCatQQ Desktop
  InstalledByMsi  = 1        ← 关键：用于关闭应用内自更新（见 §5）
```

**快捷方式**：

| 位置 | 目标 |
|---|---|
| `[ProgramMenuFolder]SnowCatQQ Desktop\SnowCatQQ Desktop` | 主 exe（开始菜单组） |
| `[DesktopFolder]SnowCatQQ Desktop` | 主 exe（桌面） |
| 卸载快捷方式 | MSI 自动生成（`Uninstaller Shortcut`） |

### 3.5 备份链搬家

| 位置 | 现状 | 改后 |
|---|---|---|
| `resources/app.asar.bak-*` | 48 个 / 457MB，混在产物目录 | 移到 `Q:\机器人\backups\<label>-<时间戳>\` |
| 打包脚本 | `build-asar.mjs` 在产物目录旁写备份 | 加 `--backup-dir`，默认独立目录 |

> 注意：这条会**改变既有备份链的位置**。既有 48 个备份留在原处不动（不删），
> 新打包开始写到独立目录。

---

## 四、卸载流程方案

### 4.1 正常卸载（用户在「应用和功能」里点卸载）

Windows Installer 执行 MSI 的 Uninstall 序列：

| 步 | 动作 | 说明 |
|---|---|---|
| 1 | **关闭应用** | 应用托盘常驻，文件被占用 → 不关就会卸载失败 |
| 2 | 移除文件 | Program Files 下的 exe / dlls / locales / resources |
| 3 | 移除注册表 | `HKLM\Software\SnowCatQQ Desktop`（含 `InstalledByMsi`） |
| 4 | 移除快捷方式 | 开始菜单组 + 桌面快捷方式 |
| 5 | 保留用户数据 | 见 §4.3 |

### 4.2 第 1 步「关闭应用」怎么实现

托盘里可能正跑着机器人。两种做法：

| 方案 | 做法 | 评价 |
|---|---|---|
| **A（推荐）** | 给 exe 加一个命令行开关 `--quit-for-uninstall`，MSI 的自定义操作调用它：它退出托盘、停掉自己拉起的子进程、退出 | 精确、只影响我们自己的进程 |
| B | 按**完整路径**匹配结束我们自己的进程 | 兜底用；按进程名匹配会误杀用户自己的 QQ |

**两段式**：先调 `--quit-for-uninstall`（给 5 秒）；超时未退出再走 B 的路径匹配兜底。

> 这里复用现有机制：`bots.stopAllBots()` + `stopChatEvents()` + `destroyTray()` 已在
> `before-quit` 里跑，`--quit-for-uninstall` 只要走同一条路即可。

### 4.3 用户数据：卸载时保留

`%APPDATA%\snowcatqq-desktop` 里是：

- 实例档案与配置（bots.json / config.json / app-frameworks.json）
- 聊天记录与未读状态
- 审计日志（MCP 调用审计）
- 配置包导出（用户自己导出的 ZIP）
- 本地掉线监控的状态与重启计数

**决定：卸载时保留。** 这些是用户资产 —— 删掉等于「重装后什么都没了」，
而且很多软件（浏览器、IDE）卸载也保留用户数据。

配套：
- 设置页里已有「打开用户数据目录」入口 → 卸载后用户能自己找到并删
- 文档里写一段「如何完全清理」
- MSI **不**声明 `RemoveFolder` 删用户数据

### 4.4 完全清理（可选的手动路径）

文档给出步骤：卸载 → 删 `%APPDATA%\snowcatqq-desktop` → 删 `Q:\机器人\backups`（若用户要删）。

**不**做成 MSI 的一个 checkbox —— MSI 的属性对话框定制成本高，
而且「顺手删用户数据」是危险默认。

### 4.5 卸载日志

构建时用 `light.exe -l` 产出安装日志，出问题时可查 MSI 的动作序列。

---

## 五、与应用内自更新的共存（关键架构决策）

### 5.1 冲突的本质

`src/main/app-update.ts` 头注释写得很清楚：

> 我们是**文件夹式分发**（`Q:\机器人\SnowCatQQ-Desktop-win-x64\resources\app.asar`），
> 所以更新 = **替换 app.asar**，不需要 MSI、不需要管理员权限。

如果把应用装进 Program Files，这条路会坏：

1. 应用替换了 MSI 安装过的 `app.asar` → **Windows Installer 的文件校验失配**
   → 后续「修复」会把文件还原成 MSI 记录的版本；「卸载」可能报「文件被占用/已损坏」。
2. 应用写 Program Files 需要管理员权限 → 更新直接失败。

### 5.2 决定：两条路并存，靠注册表标记区分

| 分发形态 | 升级路径 | 判据 |
|---|---|---|
| **绿色版**（Q 盘目录） | 应用内自更新（替换 asar） | 无 `InstalledByMsi` 标记 |
| **MSI 安装版**（Program Files） | **MSI 升级**（MajorUpgrade） | `HKLM\...\InstalledByMsi = 1` |

应用启动时读该键：
- 有标记 → **禁用应用内自更新**，设置页提示「本机为安装包安装，请用新版安装包升级」
- 无标记 → 应用内自更新照常

**为什么保留绿色版**：应用内自更新依赖它；且 Q 盘目录是既有用户的使用路径，
不能把老用户的方式砍掉。

### 5.3 MSI 升级怎么做

MajorUpgrade：新版本 ProductCode 不同、UpgradeCode 相同 →
Windows Installer 自动卸载旧版再装新版。**不需要用户手动卸载**。

---

## 六、版本号治理（G-9 的硬依赖）

| 现状 | 改后 |
|---|---|
| `package.json` version = 1.5.0 | 与 Release tag 对齐（当前应为 1.14.0） |
| 打包不校验版本 | 打包时校验「包内版本 == 目标 Release tag」，不一致**中止** |
| `build.productName` = NapCat Base | SnowCatQQ Desktop |
| `build.appId` = com.napcat.base | com.snowcatqq.desktop |
| 「关于」页显示 1.5.0 | 显示真实版本 |

「关于」页显示的版本与实际发布版本必须一致 —— 这条 R3 审计里列为 P2-24，
一直没做。MSI 会把版本刻进注册表与卸载列表，版本错了更显眼。

---

## 七、需要拍板的两项（我给了推荐，先按推荐做）

| # | 问题 | 我的推荐 | 理由 |
|---|---|---|---|
| 1 | 卸载时**删不删**用户数据 | **保留** | 用户资产；重装后还在。可在文档给完全清理步骤 |
| 2 | MSI 是**机器级**还是每用户 | **机器级**（ProgramFiles64 + HKLM） | 对齐 features 证据（`PFilesProgramMenuFolder` + `Software\...` HKLM）；每用户安装对「多用户共用一台机器」的机器人管理场景不合适 |

若你另有偏好，改这两处即可，其余设计不变。

---

## 八、风险清单

| 风险 | 处理 |
|---|---|
| 构建 MSI 需管理员权限 | 构建脚本检测权限，不足则明确报错；不做静默降级 |
| WiX 工具链不在 git | `tools/wix/` 加进 `.gitignore`，脚本缺失时给出下载指引 |
| candle/light 版本与 WiX 源语法要匹配 | 固定 v3.14.1，源文件用 v3 语法 |
| 应用托盘常驻导致卸载失败 | `--quit-for-uninstall` + 路径匹配兜底（§4.2） |
| MSI 与应用内自更新互相破坏 | 注册表标记隔离（§5.2） |
| exe 的版本信息仍是 Electron 默认 | 需要 `rcedit`（**原生模块**，违反项目约定）→ **不做**；版本由 MSI 的 ProductVersion 表达，并在文档说明 |
| 安装包体积 | 生产目录约 200MB（去掉备份后）；MSI 压缩后更小。不含 QQ/内核运行时 |
| 旧 Q 盘目录与新 MSI 并存 | 绿色版继续可用；两者互不干扰（§5.2） |

---

## 九、交付物清单

| 文件 | 作用 |
|---|---|
| `scripts/build-release-dir.mjs` | 干净生产目录 |
| `scripts/build-msi.mjs` | 生成 .wxs → candle → light → .msi |
| `scripts/wix/snowcatqq.wxs` | WiX 源（模板） |
| `scripts/build-asar.mjs` | 改：备份链移到独立目录 |
| `src/main/app-update.ts` | 改：识别 `InstalledByMsi` → 禁用应用内自更新 |
| `src/main/index.ts` | 改：支持 `--quit-for-uninstall` |
| `src/renderer/pages/Settings.tsx` | 改：版本号显示真实版本；MSI 实例提示走安装包升级 |
| `package.json` | 改：version + build.appId + build.productName |
| `scripts/audit-p2-26-msi.mjs` | 审计：MSI 结构 / 快捷方式 / 注册表 / 卸载流程 / 自更新隔离 |
| `docs/G9-MSI安装包.md` | 落地记录 |
