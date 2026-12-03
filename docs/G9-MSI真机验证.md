# G-9 · MSI 真机装卸验证报告

> 验证对象：`release/msi/SnowCatQQDesktop-Setup-1.14.0-x64.msi`（sha256 `79FD64DE...278612`）
> 验证脚本：`scripts/real-msi-install-check.ps1`（`scripts/real-msi-install-check.cmd` 自动提权）
> 验证环境：Windows 10 Home China，build 26200.9974，x64
> 结论：**26 PASS / 0 FAIL** —— 安装 → 启动 → 卸载 → 清理 → 用户数据保留，全链路通过。
> 卸载 msiexec 退出码 **0**（不是 3010/1641，**不需要重启机器**）。

---

## 一、验证覆盖的 26 项

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 管理员权限 | PASS | MSI 是 perMachine 安装，写 Program Files 与 HKLM 必需管理员 |
| 2 | 环境干净 | PASS | 安装前无既有安装目录 / 注册表项 |
| 3 | 用户数据目录基线 | INFO | `%APPDATA%\snowcatqq-desktop` 已存在（卸载后应**仍在**） |
| 4 | 安装 msiexec 返回 0 | PASS | 退出码 0 |
| 5 | 安装目录存在 | PASS | `C:\Program Files\SnowCatQQ Desktop` |
| 6 | 主程序存在 | PASS | `SnowCatQQ Desktop.exe` |
| 7 | app.asar 存在 | PASS | — |
| 8 | 注册表项存在 | PASS | `HKLM:\Software\SnowCatQQ Desktop` |
| 9 | DisplayVersion 正确 | PASS | 实际 `1.14.0` |
| 10 | InstalledByMsi = 1 | PASS | 实际 `1`（应用据此停用自更新） |
| 11 | 开始菜单快捷方式 | PASS | `C:\ProgramData\...\Programs\SnowCatQQ Desktop\SnowCatQQ Desktop.lnk` |
| 12 | 桌面快捷方式 | PASS | `C:\Users\Public\Desktop\SnowCatQQ Desktop.lnk` |
| 13 | 卸载条目已注册 | PASS | `{010355D4-B30A-45D4-9BB5-A8B9B29F0EC1}` |
| 14 | 应用进程存活 | PASS | 启动后 4 个进程（启动前 0） |
| 15 | 应用真的写入用户数据 | PASS | 文件数 60 |
| 16 | `quit-for-uninstall` 让应用退出 | PASS | 退出后 0 进程 |
| 17 | 卸载前应用在运行 | PASS | 4 个进程（让卸载动作有活实例可关） |
| 18 | 卸载 msiexec 返回 0 | PASS | 退出码 **0**（不是 3010/1641，不需要重启） |
| 19 | 卸载把应用关掉了 | PASS | 卸载后残留进程 0 |
| 20 | 安装目录已删除 | PASS | `C:\Program Files\SnowCatQQ Desktop` 不存在 |
| 21 | 注册表项已删除 | PASS | `HKLM:\Software\SnowCatQQ Desktop` 不存在 |
| 22 | 开始菜单快捷方式已删除 | PASS | — |
| 23 | 桌面快捷方式已删除 | PASS | 公共桌面 + 用户桌面均已清 |
| 24 | 卸载条目已删除 | PASS | 控制面板里已无此条目 |
| 25 | 用户数据目录仍在 | PASS | `%APPDATA%\snowcatqq-desktop` 仍在 |
| 26 | 文件数未减少 / 关键文件未变 | PASS | 卸载前 59 → 卸载后 59；抽 8 个文件比对 hash 一致 |

---

## 二、本轮修掉的 5 个真实缺陷

前 4 轮验证共暴露 5 个问题，全部是**产品/脚本的真实缺陷**，不是误报。

### 缺陷 1 · 桌面快捷方式断言查错了位置

**现象**：首轮报告「桌面快捷方式 FAIL」。

**根因**：不是安装缺陷。MSI 日志显示 `Dir (target): Key: DesktopFolder, Object: C:\Users\Public\Desktop\` ——
perMachine 安装（`ALLUSERS=1`）下 MSI 的 `DesktopFolder` 解析到**公共桌面**，
而验证脚本查的是当前用户桌面 `C:\Users\zp\Desktop`。

**修复**（`scripts/real-msi-install-check.ps1`）：改为同时检查公共桌面与用户桌面，任一存在即算成功。

### 缺陷 2 · 卸载条目断言按键名找，永远找不到

**现象**：首轮报告「卸载条目已注册 FAIL」。

**根因**：不是安装缺陷。MSI 的 ARP 卸载项写在 `HKLM\...\Uninstall\{ProductCode}` 下，
**键名是 GUID**，脚本却用 `PSChildName -match 'SnowCat'` 匹配，必然落空。

**修复**：改为按 `DisplayName` 匹配。

### 缺陷 3 · 全新安装弹「Windows Installer 程序包有问题」（错误 1721）

**现象**：安装日志 `Note: 1: 1721 ... QuitAppForInstall`。
静默安装能过（`Return="ignore"`），但用户双击安装包会看到报错框。

**根因**：`QuitAppForInstall` 排在 `InstallFiles` 之前，此时**目标 exe 还没装上**，
自定义动作找不到可执行文件 → 1721。

**修复**（`scripts/wix/snowcatqq.wxs`）：加 `PREVIOUSINSTALL` 条件 ——
用 `RegistrySearch` 探测「本机是否已装过」，只在装过时才执行退出动作。

> 踩坑记录：WiX v3 **已移除 `FileSearch`**（candle 报 `unexpected child element 'FileSearch'`，
> 所有父元素都不接受）。`DirectorySearch` 只能搜目录、搜不到文件；
> `RegistrySearch` 放在 `Property` 下合法（见 `scripts/probe-wix-schema.mjs` 实证）。
> 探测注册表安装标记比探测文件更准：它是 MSI 自己写的，不受文件被手动删除等边缘情况影响。

### 缺陷 4 · 卸载时重复触发同一个动作，再次报 1721

**现象**：修复缺陷 3 后，**卸载**日志里 `QuitAppForInstall` 反而执行并报 1721。

**根因**：卸载时 `HKLM\Software\SnowCatQQ Desktop` 还在 → `PREVIOUSINSTALL` 成立 → 条件通过，
但此时 MSI 已经走到 `RemoveFiles` 之后，exe 已被删 → 1721。

**修复**：条件补上 `AND NOT REMOVE="ALL"` —— 安装动作不在卸载序列里跑。

### 缺陷 5 · 卸载把文件删除推迟到重启，msiexec 返回 3010，**机器被重启**

**现象**：第 4 轮验证后机器在 22:31:23 自动重启。
卸载日志：`MainEngineThread is returning 1641`、`MsiSystemRebootPending = 1`。

**根因**（分两层）：

1. `icudtl.dat` 与 `v8_context_snapshot.bin` 报错误 32（文件正被另一进程使用），
   MSI 只能把删除推迟到重启 → 3010/1641。
2. 之所以还被占用，是因为 **MSI 的延迟（deferred）自定义动作跑在 Windows Installer
   *服务会话*里，不是用户桌面会话** ——
   它启动的 exe 拿不到用户实例的单实例锁，退出请求根本送不到真正在跑的那个实例，
   是 Windows Installer 的重启管理器强行杀掉应用的（而且杀完还会「启动回来」）。

**修复**（两处一起改，缺一不可）：

- `scripts/wix/snowcatqq.wxs`：`QuitAppForUninstall` 改为 **`Execute="immediate"`**
  —— 立即动作跑在发起安装的客户端进程会话（用户桌面会话）里，
  这才能和真正在跑的那个实例对上话，拿到单实例锁、把退出请求递过去。
- `src/main/index.ts`：第二实例收到 `quit-for-uninstall` 后**等主实例真的退出再退** ——
  主实例退出前把自己的 PID 写进交接文件 `userData\uninstall-primary.pid`，
  第二实例轮询该 PID 直到它从进程表消失，再多等 2.5s
  （让 Chromium 映射的 icudtl.dat / v8_context_snapshot.bin 的句柄彻底松开），
  然后删掉交接文件、退出自己。
  用交接文件而不是「数同名进程」：Electron 会给本进程拉起一堆同名 helper 子进程
  （渲染器 / GPU 进程），只按名字数永远减不到 0，每次都得干等到超时。

修完后卸载返回 **0**，安装目录被**完整删除**，待删队列里不再有 SnowCatQQ 条目。

> **踩坑记录（很隐蔽，值得单列）**：
> `scripts/build-release-dir.mjs` 打包的是**已有的 `dist/`**，它**不编译 TypeScript** ——
> 脚本注释里也写了「打包前必须先 `npm run build`」。
> 我改完 `src/main/index.ts` 直接就打包，结果改动**从没进过 exe**，
> 于是「app 侧已经修好」的判断是假的（真正让卸载变干净的是 WiX 的 `immediate` 那一步）。
> 下次改主进程代码，顺序必须是：`npm run typecheck` → `npm run build` → 打包 → 重建 MSI → 重验。
> 判据：`dist/main/index.js` 的时间戳必须比 `src/main/index.ts` 新。

---

## 三、验证脚本自身修掉的问题

| 问题 | 修复 |
|---|---|
| 报告 JSON 带 UTF-8 BOM，Node 的 `JSON.parse` 直接抛错 | 改用 `File.WriteAllText` + 无 BOM 的 `UTF8Encoding` |
| `.cmd` 提权重启时**没转发 `%*`**，`-ReportPath` 丢失，报告写不出来还卡在 `pause` | 提权重启带上 `-ArgumentList '%*'` |
| 自提权时 `Start-Process -Verb RunAs` 直接指向 `.ps1` → `No application is associated` | 改为以 `powershell.exe` 为宿主 |
| 宿主环境有 `ELECTRON_RUN_AS_NODE=1`，Electron 会把自己当 **Node.js** 跑（应用起不来，误判成 FAIL） | 启动应用前显式清掉该变量，跑完恢复 |
| `quit-for-uninstall` 的等待只有 8s，不够新的「等主实例退出 + 2.5s 句柄释放」 | 改成轮询至多 30s |

> `ELECTRON_RUN_AS_NODE` 这一条值得单独记一笔：它在某些自动化宿主环境里是默认存在的，
> 会让 Electron 完全不启动应用，看起来像「应用坏了」，实际是环境变量污染。

## 四、配套审计脚本同步更新

改设计必然要改审计，否则审计会守着旧设计：

| 脚本 | 变化 |
|---|---|
| `scripts/audit-p2-26-msi.mjs` | 不再要求「延迟执行 + 不模拟用户」，改为要求卸载动作**立即执行**、安装动作带 `PREVIOUSINSTALL` 条件 → **60 PASS / 0 FAIL** |
| `scripts/real-p2-26-msi-check.mjs` | 同样改为校验「立即执行 + 客户端进程会话 + 非 SYSTEM 身份」→ **28 PASS / 0 FAIL** |

---

## 四、MSI 数据库层面的补充校验

`scripts/real-p2-26-msi-check.mjs`（读 MSI 数据库，不装不改机器）：**27 PASS / 0 FAIL**

覆盖：Product 属性（ProductName / ProductCode / UpgradeCode / Manufacturer / 语言 2052 /
ARPINSTALLLOCATION / ARPHELPLINK）、快捷方式（开始菜单 + 桌面，指向安装目录主程序）、
注册表（HKLM 键 + `InstalledByMsi` + `DisplayVersion`）、文件清单（72 个文件，含主程序 /
app.asar / locales，无备份垃圾、无 QQ 内核）、卸载流程（自定义动作是 EXE 型、
**立即执行 + 跑在客户端进程会话**、执行 `quit-for-uninstall`）、升级链（有 Upgrade 条目 +
`AllowSameVersionUpgrades`）。

> 这一节的「卸载流程」描述随第四节的审计脚本更新同步修订 ——
> 「延迟执行 + 以 SYSTEM 身份运行」是**旧设计**，正是它导致了 3010 与机器重启。

---

## 五、复现方式

```powershell
# 双击 scripts\real-msi-install-check.cmd（会自动请求管理员权限）
# 或显式提权运行：
scripts\real-msi-install-check.cmd -ReportPath "%TEMP%\msi-verify-report.json"
```

脚本自带「卸载前应用在运行」阶段（阶段 4.5），
让卸载动作真的去关一个**活着的**托盘实例 —— 否则测不出卸载时能不能关掉在跑的应用。

**改主进程代码后的完整顺序**（漏一步就会验证到旧代码）：

```powershell
npm run typecheck
npm run build              # 产出 dist/ —— 打包脚本不编译 TS，这步不能省
node scripts/build-release-dir.mjs --label dev
node scripts/build-msi.mjs
scripts\real-msi-install-check.cmd -ReportPath "%TEMP%\msi-verify-report.json"
```

---

## 六、遗留与边界

- 本机是 Windows 10 **Home** 版：无 Hyper-V、无 Windows Sandbox、无第三方虚拟化软件，
  **无法提供真正的「干净虚拟机」**。本轮通过「安装前清空安装目录/注册表/待删队列」来近似干净环境，
  阶段 2 的「环境干净」检查项就是为此设的哨兵。
- 跨版本升级链（1.14.0 → 1.15.0）尚未做真机验证：当前只验证了同版本覆盖安装与全新安装。
- `MajorUpgrade` 的 `AllowSameVersionUpgrades` 允许同版本重装，
  其「先关旧实例」路径走 `PREVIOUSINSTALL` 条件，已随本轮一起构建进 MSI，但未单独做真机回归。
- 交接文件 `userData\uninstall-primary.pid` 只在卸载流程里短暂存在，用完即删；
  若上次卸载被强杀导致残留，手动删掉即可（不影响功能）。
