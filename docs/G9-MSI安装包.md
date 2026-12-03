# G-9 · MSI 安装包（打包链与卸载流程落地）

> 落实《R3-体验对标审计》§6.3 的 P2 项：**安装包（MSI）**。
> 方案：`docs/G9-MSI安装包方案.md` ｜ 对标依据：`napcat-desktop-features.md` B 类 #20。

## 一、对标依据

features B 类 #20 的实测证据：

```
[MSI:ManufacturerQiaoProductCode{B31874CA-...}ProductLanguage2052ProductNameNapCatQQ DesktopProductVersion3.1.7...]
[MSI:Desktop Shortcut#1Uninstaller ShortcutStart Menu Shortcut]
[MSI:Software\NapCatQQ Desktop ... DataRoot[CommonAppDataFolder]NapCatQQ Desktop]
[MSI:Externalkteg7zf3.exe|NapCatQQ-Desktop.exe3.1.7.0]
[MSI:PFilesProgramMenuFolder]
```

| 能力项 | 我们的实现 |
|---|---|
| MSI 安装包（WiX 生成，x64） | ✅ `SnowCatQQDesktop-Setup-1.14.0-x64.msi`（108MB） |
| 开始菜单快捷方式 | ✅ `AppShortcutFolder` |
| 桌面快捷方式 | ✅ `DesktopFolder` |
| 卸载器 | ✅ MSI 自动生成（控制面板条目 + 卸载快捷方式） |
| 注册表项 | ✅ `HKLM\Software\SnowCatQQ Desktop` |
| 安装到 Program Files | ✅ `[ProgramFiles64Folder]SnowCatQQ Desktop` |
| 语言 2052 | ✅ `Language="2052"` + `Codepage="936"` |

## 二、动手前必须先解决的三处现状问题

实测发现**现有分发目录不能直接拿来装 MSI**：

### 硬伤 1：目录里混着 457MB 的备份垃圾

`Q:\机器人\SnowCatQQ-Desktop-win-x64\resources\` 下有 **48 个 `app.asar.bak-*`，合计 457.3MB**。
根因不在 MSI，而在打包流程 —— 备份链一直和正式产物混在同一目录。

**修法**：新增 `scripts/build-release-dir.mjs` 产出**干净的生产目录**
（从 `node_modules/electron/dist` 取干净运行时 + 我们的 app.asar 重新组装）。
新打包开始把备份写到独立目录；既有 48 个备份留在原处不动（不删）。

### 硬伤 2：那个 exe 不是当前 Electron

| | Q 盘的 exe | 当前 Electron |
|---|---|---|
| 大小 | **456.94 MB** | 172.47 MB |
| ProductName | **NapCat Base** | Electron |
| FileVersion | **3.0.0** | 31.7.7 |

带着旧品牌名和旧版本号，体积还是标准 Electron 的 2.6 倍 —— 是 3.0.0 时期的自制打包产物。
装进 MSI 等于「旧壳 + 新 asar」的怪东西。**修法**：用干净生产目录重新组装。

### 硬伤 3：版本号没治理

`package.json` 的 version 还是 **1.5.0**，而 Release 已经发到 **v1.14.0**。
MSI 的 ProductVersion 必须正确，且「关于」页显示的版本要与实际发布版本一致
（R3 审计里的 P2-24 老待办）。**已一并做**：version → 1.14.0；
顺带修 `build.appId` / `build.productName` / `author`（R0 改名的又几处遗漏）。

## 三、打包链

```
npm run build                        → dist/
node scripts/build-release-dir.mjs    → 干净生产目录（268.8MB，零删除策略）
node scripts/fetch-wix.mjs          → WiX v3.14.1 工具链（tools/wix/，不入 git）
node scripts/build-msi.mjs           → heat → candle → light → .msi
```

### 为什么用 heat 而不是手写 File 清单

Electron 运行时 70+ 个文件，locales 还有 50 多个语言包 —— 手写既长又漏，
**漏了就是「装上去跑不起来」**。heat 自动采集，漏不了。

### 三个 GUID 的分工

| GUID | 值 | 作用 |
|---|---|---|
| ProductCode | 按版本**确定性**派生 | 每个版本不同 → 升级 = 卸载旧版 + 装新版 |
| UpgradeCode | **固定** | 跨版本识别为同一产品，构成升级链 |
| 组件 GUID | 按 Component Id 确定性派生 | 稳定，MSI 修复/升级行为才稳 |

全部用 SHA-256 派生（置 version 4 / variant 位），**不用随机** ——
随机 GUID 会让「同版本重打包」被当成两个产品。

## 四、卸载流程

| 步 | 动作 |
|---|---|
| 1 | **关闭应用**：MSI 的自定义动作执行 `SnowCatQQ Desktop.exe quit-for-uninstall` |
| 2 | 移除文件（Program Files 下） |
| 3 | 移除注册表 `HKLM\Software\SnowCatQQ Desktop` |
| 4 | 移除快捷方式（开始菜单组 + 桌面） |
| 5 | **保留用户数据**（`%APPDATA%\snowcatqq-desktop`） |

### 「关闭应用」怎么做到的

应用可能托盘常驻，文件被占用 → 不关就卸载失败。

关键在于**单实例机制正好能派上用场**：MSI 的自定义动作会再启动一份本程序并带上
`quit-for-uninstall`；如果**已有实例在跑**，这份进程拿不到单实例锁 ——
但 Electron 会把它的 **argv 通过 `second-instance` 事件传给已在运行的实例**，
于是真正该退出的那个实例收到了请求，走完整清理路径退出。

（`quit-for-uninstall` 是**无连字符**的：XML 注释里不能出现 `--`，
而 WiX 的 ExeCommand 需要把可执行文件和参数分开。）

### 用户数据保留

`%APPDATA%\snowcatQQ-desktop` 里是实例档案、聊天记录、审计日志、配置包 —— 用户资产，
删掉等于「重装后什么都没了」。**决定保留**；设置页已有「打开用户数据目录」入口，
文档给出完全清理步骤。

## 五、与应用内自更新的共存（关键架构决策）

`app-update.ts` 头注释写得很清楚：我们是文件夹式分发，更新 = **替换 app.asar**。
装进 Program Files 后这条路会坏：

1. 应用改了 MSI 装过的文件 → **Windows Installer 的文件校验失配**
   → 「修复」会把文件还原成 MSI 记录的版本；「卸载」可能报「文件被占用/已损坏」
2. 应用写 Program Files 需要管理员权限 → 更新直接失败

**决定：两条路并存，靠注册表标记区分。**

| 分发形态 | 升级路径 | 判据 |
|---|---|---|
| 绿色版（Q 盘目录） | 应用内自更新（替换 asar） | 无 `InstalledByMsi` 标记 |
| **安装包版**（Program Files） | **MSI 升级**（MajorUpgrade） | `HKLM\...\InstalledByMsi = 1` |

应用启动读到标记 → **检查 / 下载 / 安装三个入口都拦下**，提示
「本机是通过安装包安装的，请下载新的安装包升级」；设置页显示「已停用应用内自更新」。

保留绿色版是因为应用内自更新依赖它，且 Q 盘目录是既有用户的使用路径。

## 六、WiX v3 的结构规则（全部靠实证，不靠猜）

写 `scripts/probe-wix-schema.mjs` 与 `probe-wix-uninstall-seq.mjs` 逐一实证：

| 规则 | 踩过的坑 |
|---|---|
| Component 可以**直接放在 Product 里**并带 @Directory | 这是 harvest 组件的落位方式 |
| DirectoryRef 里**不能**放 ComponentGroupRef | 也不能放带 @Directory 的 Component |
| `<Fragment>` 不能放进 Product | ComponentGroup 要放顶层 Fragment，由 Feature 的 ComponentGroupRef 引用 |
| **WiX v3 没有 `UninstallExecuteSequence` 这个元素** | Product / Package / Wix 层放都被拒 → 卸载走 InstallExecuteSequence + `REMOVE="ALL"` 条件 |
| heat 的子目录 DirectoryRef 指向**父目录 id** | 漏改会报「Unresolved reference to symbol 'Directory:dirXXX'」 |
| WixUI_InstallDir **已包含**功能树 | 再 UIRef WixUI_FeatureTree 会报一堆「Duplicate symbol 'ControlEvent:…'」 |
| `InstallScope="perMachine"` 已隐含 ALLUSERS | 再显式声明 → 「Duplicate symbol 'Property:ALLUSERS'」 |
| **WiX v3 的 NuGet 包不含 WixCA.dll** | 所以不能用 WixQuietExec → 改用 **EXE 型自定义动作**跑我们自己的 exe |
| Product/@Codepage 在 v3 不生效 | 中文描述装不进 1252 代码页 → MSI 内描述改 ASCII（中文表达留在产品自身） |

## 七、验证

| 脚本 | 项数 | 内容 |
|---|---|---|
| `scripts/audit-p2-26-msi.mjs` | 60 | **静态**：WiX 源结构 / 打包链 / quit-for-uninstall 开关 / InstalledByMsi 隔离 / 版本号治理 |
| `scripts/real-p2-26-msi-check.mjs` | 28 | **真机**：读**真实 MSI 数据库**（Windows Installer COM）|
| `scripts/real-msi-install-check.ps1` | 26 | **真机**：真装 → 真跑 → 真卸 → 检查清理干净、用户数据还在 |

真机脚本读的是最终产物的 MSI 数据库表（Property / Shortcut / Registry / File /
CustomAction / Upgrade），验的是「装出来的东西对不对」；
静态脚本验的是「为什么这么设计」—— 两者合起来才完整。

**真装真卸**由 `scripts/real-msi-install-check.ps1` 完成（需管理员权限，
同目录 `.cmd` 会自动请求提权），最终 **26 PASS / 0 FAIL**。
完整报告与本轮修掉的 5 个真实缺陷见 **`docs/G9-MSI真机验证.md`**。

自动化：**`npm test` 全量 563 PASS / 0 FAIL**（审计脚本），
本节三个 MSI 脚本另有 **60 + 28 + 26** 项，全绿。

> `scripts/real-*.mjs` 里有一部分硬编码指向旧构建目录
> （`Q:\机器人\SnowCatQQ-Desktop-win-x64`），在当前机器上会因找不到模块而失败 ——
> 那是既有的环境问题，与本轮改动无关。

### 真机脚本踩到的坑

1. **PowerShell 里的 SQL 表名不能用反引号** —— 反引号是转义符，落到 SQL 就成了非法标识符
   （`OpenView` 直接抛 COMException）。要用 `'SELECT * FROM ' + $name` 拼接。
2. **MSI 各表的列序要按标准来**，我一开始全猜错了：
   - File 表：文件名在**第 3 列**（且短名 | 长名 用 `|` 分隔）
   - Registry 表：Root 是**数字**（2 = HKLM），不是字符串
   - Shortcut 表：Name 在第 3 列、Target 在第 5 列
   - CustomAction 表：EXE 型动作的 Source + ExeCommand **合并在同一列**
3. **CustomAction Type 位**：3170 = 0x2(EXE) + 0x400(Deferred) + 0x800(NoImpersonate)
   —— 即「延迟执行 + 以 SYSTEM 身份运行」，正合需要。

## 八、遗留

- **MSI 内没有中文描述**。要中文得配 .wxl 本地化资源（WiX 的 WixUI 中文包），
  超出本次范围。中文表达保留在产品自身（设置 → 关于）。
- **exe 自身的版本信息仍是 Electron 默认**。要改需要 `rcedit`（**原生模块**，
  违反项目「不引原生模块」约定）→ 不做；版本由 MSI 的 ProductVersion 表达。
- 备份链搬到独立目录只做了**新打包**部分；既有 48 个备份仍在原处（不删）。
- **跨版本升级链（1.14.0 → 1.15.0）尚未真机验证**：当前只验了同版本覆盖安装与全新安装。
  `MajorUpgrade` 的 `AllowSameVersionUpgrades` 允许同版本重装，
  其「先关旧实例」走 `PREVIOUSINSTALL` 条件，已随本轮构建进 MSI，但未单独做真机回归。
- 本机是 Windows 10 **Home** 版，无 Hyper-V / Sandbox / 第三方虚拟化软件，
  **没有真正的干净虚拟机**。真机验证靠「安装前清空安装目录 / 注册表 / 待删队列」
  近似干净环境（阶段 2 的「环境干净」检查项就是哨兵）。
