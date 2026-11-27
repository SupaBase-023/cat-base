# NapCatQQ Desktop 3.1.8 功能调研报告（SnowCat 外壳功能对齐）

> 调研人：feature-researcher（ui-snowcat-shell 团队）
> 调研日期：2026-11-24
> 范围：用户本机 `Q:\机器人\NapCatQQ-Desktop.exe`（DisplayVersion 3.1.8, Publisher Qiao, InstallLocation `Q:\机器人\`）与其内置 WebUI 静态资源。
> 性质：**只做只读调研，未改动任何工程代码。**

---

## 0. 调研方法与证据来源

| 方法 | 具体操作 | 原始产物 |
|---|---|---|
| 静态资源枚举 | 列出 `static/` 与 `static/assets/` 全部文件（React SPA + Vite 产物） | 文件名与模块清单见 §1 |
| 路由/API/文案提取 | 对 `assets/*.js` 正则提取 `path:"..."`、`.get/.post("/...")`、`/api/...`、连续中文串 | `_features_raw.txt`、`_deep_raw.txt`、`_api_exe_raw.txt` |
| 二进制字符串提取 | 对 exe/msi 提取 ASCII 与 UTF-16LE 可打印串，按关键词过滤 | `_shell_probe.txt`、`_api_exe_raw.txt` |
| 规格书对照 | 逐条比对 `Q:\机器人\bot\SnowCat外壳规格书.md` 的 P0/P1/P2 | 见 §2 |

**证据标注约定**：`[F:文件名]` 表示证据来自 `static/assets/` 下该文件；`[EXE:片段]` 表示来自 exe 内可打印字符串；`[MSI:片段]` 来自 msi。所有片段均为原文截取，可复核。

### 0.1 两个必须先纠正的认知

1. **`static/` 不是原版 NapCat WebUI，而是「SnowCat WebUI · 雪猫控制台」**。
   证据：`[F:index.html]` 标题 `SnowCat WebUI · 雪猫控制台`，meta 描述 `SnowCat WebUI（雪猫），NapCat + SnowLuma 融合自持版，基于 React + Tailwind + HeroUI`。入口脚本 `index-DiaaLdUu.js`。即：它是 NapCat 4.18.28 + SnowLuma 融合内核自带的 WebUI（6099 提供），页面本身就是定制过的。
2. **`NapCatQQ-Desktop.exe` 不是"薄壳"，而是一个完整的 Tauri 2.11.2 桌面应用**（源码工程名 `napcat-desktop` / crate `ncd-tauri`、`ncd-component`、`ncd-update`、`ncd-deploy`、`ncd-backend-napcat`、`ncd-backend-snowluma`）。
   证据：`[EXE:tauri-2.11.2/src/...]`、`[EXE:src-tauri\src\lib.rs]`、`[EXE:napcat-desktopsrc-tauri\src\desktop_update\mod.rs]`、`[EXE:NapCatQQ Desktop3.1.8com.napcatqq.desktophttp://localhost:1420/../disticons/icon.ico]`。
   - 前端开发服务器 `http://localhost:1420/`，生产构建 `dist/`，应用标识 `com.napcatqq.desktop`（与用户数据目录一致）。
   - 它同时承担"QQ/NapCat/SnowLuma 组件安装与管理""SSH 远程服务器管理""Docker 部署""自更新"等远超规格书 P0/P1 的职责。

---

## 1. 功能全清单

### 1.A 类：WebUI 页面能力（6099 提供，可通过内嵌 WebView2 完整获得）

路由表证据（完整，来自 `[F:index-DiaaLdUu.js]` 的 `createBrowserRouter` 等价结构，行 137）：
`/`、`/qq_login`、`/web_login`，以及 `/` 的子路由 `network / config / logs / debug(/ws,/http) / file_manager / terminal / plugins / plugin_store / extension / about`。
侧边栏菜单标签见 `[F:process_utils-Bjmp-2dU.js]`：`关于我们 / 基础信息 / 实时调试 / 扩展页面 / 接口调试 / 插件商店 / 插件管理 / 文件管理 / 系统终端 / 系统配置 / 网络配置 / 雪猫日志`。

| 模块（路由） | 具体能力 | 关键证据 |
|---|---|---|
| **总览 / 基础信息**（`/`） | 系统信息（CPU/主频/内核数/型号/内存/系统版本）、QQ 版本、WebUI 版本、QQ主线程状态、四类接入点总览（HTTP 客户端/HTTP 服务器/WS 客户端/WS 服务器/MCP 服务器）、**版本管理**（正式/预发布/临时版本、切换镜像、测速、立即更新、确认降级警告、重启生效） | `[F:index-j_lE0ff_.js]`：`雪猫运行总览 / 接入点总览 / 版本管理 / 发现新版本 / 切换镜像 / 确认降级 / 重启 SnowCat 生效`；SSE 实时状态 `[F:index-DiaaLdUu.js]`：`/api/base/GetSysStatusRealTime` |
| **网络配置**（`/network`） | 四类接入点统一管理：HTTP 服务器、HTTP 客户端、HTTP SSE 服务器、WS 客户端、WS 服务器、MCP 服务器；字段 `name/host/port/url/token/enableCors/enableWebsocket/heartInterval/reconnectInterval/messagePostFormat/reportSelfMessage/enableForcePushEvent/verifyCertificate/debug`；安全警告、鉴权留空提示 | `[F:network-CV3GIG8e.js]`：`四类接入点，一处统一管理 / 网络配置 - SnowCat WebUI / 启用CORS / 强制推送事件 / 消息格式 / 重连间隔`；接口 `[F:_api_exe]` `/OB11Config/GetConfig`、`/OB11Config/SetConfig` |
| **系统配置**（`/config`） | 服务器配置（监听地址/端口/超时）、核心配置、登录配置（速率限制、快速登录QQ）、**反检测**（容器反检测/进程反检测/窗口伪造/特征隐藏/加载模块隐藏）、**主题配置**（浅色/深色/系统、自定义配色、字体上传、背景图）、**安全配置**（2FA 双因素认证、Passkey 注册/认证、修改密码、访问控制白名单/黑名单、`accessControlMode`、WebUI token 修改、设备 GUID 管理）、SSL 证书上传/删除、备份与恢复（导入/导出 zip）、日志配置（控制台日志/文件日志）、音乐签名地址、自动对时、X-Forwarded-For、本地文件转 URL、图片下载代理、合并消息上报、禁用 WebUI、进程重启 | `[F:index-BMgeCmqo.js]` 大量字段与文案：`服务器配置 - SnowCat WebUI / 反检测配置 / 双因素认证 / 注册Passkey / 访问控制模式 / 备份与恢复 / 导入配置 / 导出配置 / 修改密码 / 监听端口 / 登录速率限制`；接口 `/WebUIConfig/*`、`/auth/2fa/*`、`/auth/passkey/*`、`/auth/update_token`、`/QQLogin/SetDeviceGUID`、`/Process/Restart` |
| **雪猫日志**（`/logs`） | 实时日志（SSE）、历史日志列表、日志级别过滤（Debug/Info/Warn/Error/Fatal）、刷新、下载日志 | `[F:logs-FVKktap5.js]`：`实时日志 / 历史日志 / 日志级别 / 下载日志 / 刷新列表`；SSE `[F:index-DiaaLdUu.js]` `/api/Log/GetLogRealTime`；接口 `/Log/GetLogList`、`/Log/GetLog?id=` |
| **接口调试**（`/debug/http`） | OneBot v11 接口全表、搜索接口、构造 CQ 码、生成示例、请求体 JSON 编辑、Bearer token、发送请求、返回码/状态 | `[F:index-B7sEHDC8.js]`：`HTTP调试 - SnowCat WebUI / 接口文档 / 搜索并打开一个 OneBot 接口 / 构造 CQ 码 / 生成示例`；`/api/Debug/schemas`、`/api/Debug/call/${s}`、`/api/Debug/create` |
| **实时调试**（`/debug/ws`） | 连接 WebSocket URL（可填 Token）、事件筛选（消息/元事件/请求/通知/心跳）、消息构造与发送、查看完整消息、消息解析、清理日志，展示好友/群/匿名消息、戳一戳、猜拳、掷骰子、禁言、管理员变动、群文件、音乐等事件 | `[F:index-CNcy_3u9.js]`：`Websocket调试 - SnowCat WebUI / 筛选消息类型 / 消息发送 / 元事件 / 构造请求`；`/api/Debug/ws` |
| **文件管理**（`/file_manager`） | 目录浏览、上传（拖拽/点击）、下载、新建文件/文件夹、重命名、移动、批量删除/移动、编辑文件、文件预览、字体上传（WebUI 字体）、排序、跳转路径 | `[F:file_manager-DG9T_SkS.js]`：`文件管理 / 拖拽文件到此处上传 / 批量删除 / 编辑文件 / 文件预览 / 这个目录是空的 / 上传字体文件`；接口 `/File/list,create,mkdir,rename,move,delete,batchDelete,batchMove,upload,download,read,write,font/*` |
| **系统终端**（`/terminal`） | WebSocket 终端（`ws(s)://.../api/ws/terminal`）、多终端会话、新建/关闭、xterm 渲染 | `[F:terminal-RrXWbdeN.js]`：`系统终端 / 新建一个终端 / 还没有终端会话 / /api/ws/terminal`；接口 `/Log/terminal/create,list,/${t}/close` |
| **插件管理**（`/plugins`） | 本地插件列表、加载/启用/禁用/停止、插件配置表单、卸载（可同时删除配置）、SSE 配置下发、插件错误展示 | `[F:plugin-y4YoZhit.js]`：`插件管理 - SnowCat WebUI / 加载、启停与配置本地插件 / 卸载插件 / 插件配置`；`/api/Plugin/Config/SSE`；接口 `/Plugin/List,Config,Config/Change,SetStatus,Uninstall,Import,RegisterManager` |
| **插件商店**（`/plugin_store`） | 社区插件发现/搜索、分类（官方/工具/娱乐/其它/随机）、镜像源切换、详情/README、下载/安装/更新、注册插件管理器、安装进度 SSE | `[F:plugin_store-DB9s3Pf8.js]`：`插件商店 - SnowCat WebUI / 社区插件一键发现与安装 / 切换列表源 / 立即安装 / 可更新`；`/api/Plugin/Store/Install/SSE`；接口 `/Plugin/Store/List,Detail/${t},Install` |
| **扩展页面**（`/extension`） | 插件注册的自定义扩展界面，在控制台内打开或新窗口打开 | `[F:extension-BuyZL8L1.js]`：`扩展页面 - SnowCat WebUI / 插件注册的扩展界面，可直接在控制台内打开 / 点击在新窗口打开` |
| **关于我们**（`/about`） | 项目/社区信息、上游致谢（NapCat/NapNeko、SnowLuma 继任）、MCP 接入说明、OneBot v11 文档、README 入口、能力说明（自动发现已装 QQ、一键注入、动作调用双通道） | `[F:about-hJDPu37V.js]`：`关于我们 / 上游致谢 / 为什么有雪猫 / 接入方式 / 把雪猫的全部动作以 MCP 工具形式暴露` |
| **QQ 登录**（`/qq_login`） | 扫码登录（二维码生成/刷新/过期/扫码确认）、密码登录、快速登录、新设备验证、安全验证码、设备 GUID 管理（备份/恢复/设置 GUID/MAC）、登录状态轮询、登录成功启动内核 | `[F:qq_login-CEQa75PR.js]`：`QQ登录 - SnowCat WebUI / 扫码登录 / 密码登录 / 快速登录 / 二维码刷新超时 / 检测到新设备，请扫码验证 / 设备 GUID 管理`；接口 `/QQLogin/*`（见附录 A） |
| **Web 登录**（`/web_login`） | Token 登录、验证码（Authenticator/TOTP）、Passkey 自动登录、2FA | `[F:web_login-CMycqFcX.js]`：`WebUI登录 - SnowCat WebUI / 请输入token / 请输入Authenticator中的验证码 / 正在检查Passkey...` |
| **鉴权（全局）** | `POST /auth/login`：body `hash = SHA256(token+".napcat")` 小写 hex（+可选 `totpCode`），返回 `Credential`；后续 `Authorization: Bearer <Credential>`；`/auth/check`、`/auth/2fa/*`、`/auth/passkey/*`；token 动态读自 `<Shell>/config/webui.json` | `[F:index-DiaaLdUu.js]`：`Zb.SHA256(t+".napcat")`、`/auth/login`、`localStorage.getItem("token")`、`Bearer ${...}` |

### 1.B 类：桌面壳自身能力（Tauri Rust，非 WebUI 页面）

以下均为 exe 内可核验字符串证据，按"规格书关注点 → 本机对应能力"排列。

| 桌面壳能力 | 证据 | 说明 |
|---|---|---|
| **系统托盘 + 托盘菜单** | `[EXE:core:tray:default]`、`[EXE:struct TrayIconOptions with 9 elements]`、`[EXE:UpDownTrayIconEventClickbuttonbuttonStateDoubleClickEnterMoveLeaveLeftRightMiddle]`、`[EXE:menuOnLeftClickshowMenuOnLeftClick]`、`[EXE:src-tauri\src\tray_summary.rs]`、`[EXE:tauri-2.11.2/src/tray/mod.rs]`、`muda-0.19.2`（跨平台原生菜单库） | Tauri 托盘，支持单击/双击/进入/离开及左/中/右键；托盘图标可由 `tray_summary` 动态汇总状态 |
| **原生菜单 / 全局快捷键** | `[EXE:CopyCutPasteSelectAllUndoRedoMinimizeMaximizeFullscreenHideHideOthersShowAllCloseWindowAboutServicesBringAllToFront]`、`[EXE:accelerator]`、`[EXE:tauri-2.11.2/src/menu/mod.rs]` | 标准原生菜单项与加速器（快捷键），含最小化/最大化/全屏/隐藏/关闭 |
| **窗口管理** | `[EXE:core:window:default,core:webview:default]`、`[EXE:get_all_windows,set_size,set_position,show,destroy,set_focus]`、`[EXE:tauri://close-requested,tauri://resize,tauri://move,tauri://theme-changed,tauri://drag-drop]`、`[EXE:struct WindowConfig with 61 elements]` | 多窗口、尺寸/位置、显示/销毁、聚焦、关闭请求拦截（可拦截关窗→隐藏托盘）、拖拽文件、主题变化 |
| **系统通知 / 离线提醒** | `[EXE:tauri-plugin-notification-2.3.3]`、`[EXE:struct NotificationData with 20 elements]`、`[EXE:src-tauri\src\desktop_notify.rs]`、`[EXE:botOfflineWebHookNoticebotOfflineEmailNoticeofflineNotifyBehavior]`、`[EXE:AutoRestartSchedule ... offlineAutoRestart]` | 桌面通知；机器人离线 Webhook/邮件通知；离线自动重启计划。邮件由 `lettre-0.11.22` SMTP 实现 |
| **原生对话框 / 文件选择器** | `[EXE:tauri-plugin-dialog-2.7.1]`、`[EXE:filtersmultipledirectorydefaultPathrecursivecanCreateDirectories]`、`[EXE:ConfigExportResult,ConfigImportPreview]` | 文件/目录选择（用于配置导入导出、路径配置） |
| **外部打开（opener）** | `[EXE:tauri-plugin-opener-2.5.4/src/commands.rs]`、`[EXE:tauri_plugin_opener::Opener<tauri_runtime_wry::Wry<...>>]` | 用系统默认程序打开 URL/文件（外开 WebUI、文档链接） |
| **单实例锁** | `[EXE:single-instance]`（tauri 单实例插件字符串） | 防止多开 |
| **开机自启** | `[EXE:src-tauri\src\autostart.rs]`、`[EXE:event src-tauri\src\autostart.rs:54ncd_tauri::autostart]`、`[EXE:Software\Microsoft\Windows\CurrentVersion\Run]`、`[EXE:failed to reconcile HKCU Run autostart entry]` | 写 HKCU Run 项并做"对账/修复"（reconcile）；Toast 通知还需 Start Menu 快捷方式 AUMID：`[EXE:created Start Menu shortcut for toast AppUserModelID]` |
| **自更新（组件 + 桌面本体）** | `[EXE:ncd-update::UpdateOrchestrator::install_with_graceful_shutdown]`、`[EXE:install_desktop_update,check_desktop_update,precheck_desktop_update,cancel_component_action]`、`[EXE:AvailableUpdate,...notespub_datedownload_urlcontent_sha256,PrecheckReportcan_upgradeblocking]`、`[EXE:UpdateResumePoint]`、`[EXE:update-failures.jsonl]`、`[EXE:NapCatQQ-Desktop-x64.msi]` | 完整更新编排：检查/预检（是否阻塞、是否需迁移）/下载/校验 sha256/优雅关闭后安装/断点续传/失败记录；镜像源含 `[EXE:https://gh.ddlc.top,https://gh-proxy.com,https://ghfast.top,https://ghproxy.cc,https://github.akams.cn]` |
| **QQ / NapCat / SnowLuma 组件管理** | `[EXE:components/NapCatQQ,components/SnowLuma]`、`[EXE:detect_components,run_component_action,install_qq_dependencies,detect_qq_dependencies]`、`[EXE:qq_silent_install ... run installer /s]`、`[EXE:verify install artifacts index.mjs / write .installed_tag]`、`[EXE:spawn QQ.exe: no PID]`、`[EXE:node.exe exited before WebUI ready]`、`[EXE:loadNapCat.js]`、`[EXE:napcat.mjs]` | 检测已装 QQ、静默安装 QQ（`/s`）、下载 NapCat.Shell.zip 并注入（`loadNapCat.js`/`package.json main` patch）、等待 WebUI 就绪、组件安装/更新/卸载（桌面自卸载走 OS 卸载流程：`DesktopSelfComponent::uninstall is not supported (use OS uninstall flow)`） |
| **数据目录 / 配置迁移与导入导出** | `[EXE:NCD_DATA_ROOT]`、`[EXE:ProgramData]`、`[EXE:NCD_FORCE_DATA_CONSOLIDATE]`、`[EXE:delete_retired_data_root,restart_after_data_root_migrate,config/migration-report.json]`、`[EXE:config_transfer.rs]`、`[EXE:ConfigExportResult,ConfigImportPreview]` | 数据目录集中化管理（legacy → `components/NapCatQQ/config`、`logs/bots`、`logs/desktop`）、迁移报告、导入导出配置 |
| **SSH 远程服务器管理** | `[EXE:src-tauri\src\commands\server_manager.rs]`、`[EXE:ServerProfileusernameauthMethodprivateKeyPath]`、`[EXE:rememberCredential,healthwebuiUrlconnectingconnectedConnectionHealth]`、`[EXE:ssh_keysknown_hostsnapcatqq-desktopssh]`、`[EXE:hostKeyPrompthostKeyMismatch]`、`[EXE:servers.json v1]` | 多服务器配置、密钥/密码凭据（keyring 存储）、主机密钥校验提示、WebUI 健康检查。远超 SnowCat 规格书范围 |
| **Docker 部署** | `[EXE:src-tauri\src\commands\docker\install.rs, deploy.rs]`、`[EXE:daemon_runningcompose_available]`、`[EXE:install_progress.rs]`、`[EXE:docker_layers]` | Docker 环境探测/安装/Compose 部署（远程/容器化场景） |
| **系统资源监控** | `[EXE:src-tauri\src\commands\bot_metrics.rs]`、`[EXE:get_system_resource_snapshot]`、`[EXE:rssBytesheapUsedByteshostTotalByteshostUsedByteshostCpuPercenthostDiskTotalByteshostDiskUsedBytes]` | 宿主 CPU/内存/磁盘与 bot 进程指标 |
| **退出控制 / 关闭行为** | `[EXE:src-tauri\src\commands\exit.rs]`、`[EXE:prepare_exit_desktop]`、`[EXE:PrepareExitDesktopResponselocal_activeremote_activecan_exit]`、`[EXE:sync_close_action_preference]`、`[EXE:tauri://close-requested]` | 退出前检查本地/远端 bot 是否可安全退出，同步"关窗动作偏好"（→ 托盘 or 退出） |
| **首次启动引导 / 协议同意** | `[EXE:DesktopAgreementsPayloadconsent_requireddocumentsaccepted_at]`、`[EXE:DesktopOnboardingState ... completedStepIds]`、`[EXE:reopen_desktop_onboarding,complete_desktop_onboarding,skip_d...]` | Onboarding 流程与协议同意记录 |
| **主题 / Windows 11 视觉** | `[EXE:set_app_theme]`、`[EXE:apply_mica(),apply_tabbed() is only supported on Windows]`、`[EXE:set_dock_visibility]` | Mica/Tabbed 窗口材质，窗口主题切换 |
| **凭据安全存储** | `[EXE:keyring-2.3.3]`、`[EXE:Poisoned RwLock in keyring-rs]`、`[EXE:Credential]`、`[EXE:NapCat WebUI token]` | 系统凭据库存储 WebUI token / 登录凭据 |
| **WebUI 内嵌/代理** | `[EXE:Could not find the WebView2 Runtime. ... developer.microsoft.com/en-us/microsoft-edge/webview2]`、`[EXE:tauri_runtime_wry::Wry]`、`[EXE:ncd_backend_napcat::napcat::webui_client::client.rs]`、`[EXE:not Login.napcat/api/auth/login]`、`[EXE:http://localhost:1420/../dist]` | Tauri Wry/WebView2 渲染前端；Rust 侧 `webui_client` 自动完成 `/api/auth/login`（hash 由 token 计算），把 WebUI 会话托管起来。前端与 WebUI 同进程栈内协作 |
| **安装包（MSI / WiX）** | `[MSI:ManufacturerQiaoProductCode{B31874CA-10D1-446B-A9F4-AF80FF8B8DB1}ProductLanguage2052ProductNameNapCatQQ DesktopProductVersion3.1.7...]`、`[MSI:Desktop Shortcut#1Uninstaller ShortcutStart Menu Shortcut]`、`[MSI:Software\NapCatQQ Desktop ... DataRoot[CommonAppDataFolder]NapCatQQ Desktop]`、`[MSI:Externalkteg7zf3.exe|NapCatQQ-Desktop.exe3.1.7.0]`、`[MSI:PFilesProgramMenuFolder]` | WiX 生成的 x64 MSI（包版本 3.1.7，exe 版本 3.1.7.0，注册表展示 3.1.8）；桌面/开始菜单/卸载快捷方式；注册表写 `Software\NapCatQQ Desktop` 与 `DataRoot`（CommonAppDataFolder） |

> 注：`[EXE:...]` 中的 `\` 与 `\\` 为二进制原文，路径含义即 `src-tauri/src/...`、`Software\Microsoft\Windows\CurrentVersion\Run` 等。

---

## 2. 与 SnowCat 规格书 P0/P1/P2 对照

图例：**A** = WebUI 页面（需内嵌 6099 才具备）；**B** = 桌面壳原生能力；**—** = 本机 NapCat Desktop 未覆盖/属 SnowCat 特有。

### 2.1 P0（必须）

| 规格书 P0 项 | 本机覆盖 | 证据/说明 |
|---|---|---|
| 四态灯 + 账号（uin/nick） | **更强（B+A）** | B：`get_bootstrap_status`/`NapcatWebuiBindingDto{online, injected, uin, login_state, endpoints_ready}`、`get_system_resource_snapshot`、托盘 `tray_summary`；A：`/QQLogin/GetQQLoginInfo` 返回 uin/nick。规格书四态（QQ/WebUI/OneBot/AstrBot）中 AstrBot 属 SnowCat 特有链路，本机无 AstrBot，需 SnowCat 外壳自行判定 6185 |
| 启动 / 停止 / 重启（异步、启动中状态） | **已覆盖（B）** | `spawn QQ.exe`、`node.exe exited before WebUI ready`、`run_component_action`、`/Process/Restart`、`/QQLogin/RestartSnowCat`、`checkQQLoginStatus` 轮询 |
| OneBot 目标展示 `ws://127.0.0.1:6199/ws` | **更强（A）** | 网络配置页统一管理 WS/HTTP/MCP 接入点（`network-CV3GIG8e.js`），展示全部接入点而非单一地址 |
| 打开 WebUI（内嵌 WebView2 或 Edge `--app`） | **已覆盖（B）** | Tauri Wry/WebView2 内嵌，`webui_client` 自动鉴权；opener 插件可外开 |
| 日志尾巴（`nc-boot.log` 轮询） | **更强（A）** | 实时日志 SSE + 历史日志 + 级别过滤 + 下载（logs 页），比规格书的"尾部 1–2 秒轮询"更完整 |
| 单实例锁；关窗口最小化到托盘 | **已覆盖（B）** | `single-instance`、`tauri://close-requested`、`sync_close_action_preference`、托盘 + 菜单项 Minimize/Hide |

### 2.2 P1（建议）

| 规格书 P1 项 | 本机覆盖 | 证据/说明 |
|---|---|---|
| 托盘菜单（显示/启动/停止/退出）+ 三态图标 | **已覆盖（B）** | 托盘/菜单/快捷键全套 + `tray_summary` 汇总状态 |
| 开机自启（HKCU Run） | **已覆盖（B）** | `src-tauri/src/autostart.rs`、`Software\Microsoft\Windows\CurrentVersion\Run`、reconcile 对账 |
| 复制 WebUI token 按钮 | **已覆盖（A+B）** | A：`/WebUIConfig/GetConfig` 可读 token；B：`keyring` 凭据存储、复制能力 |
| 扫码登录（本地生成二维码、过期刷新） | **已覆盖（A）** | QQ 登录页完整扫码/刷新/过期/确认/安全验证流程 |
| 配置编辑面板（uin/WS/token/AstrBot 路径） | **更强（A）**，AstrBot 项 — | 系统配置 + 网络配置页覆盖 uin/WS/token；AstrBot 路径为 SnowCat 特有，需外壳自做 |
| 内嵌 AstrBot 面板入口（6185） | **—（B，需新增）** | 本机无 AstrBot 相关字符串；SnowCat 外壳需自行加 6185 入口 |
| 异常提示（QQ 没起来/45s 超时/config 缺失） | **已覆盖（B）** | `spawn QQ.exe failed`、`node.exe exited before WebUI ready`、`validate_downloads`、`ConfigInvalid`、`LaunchFailed` 等错误枚举 |

### 2.3 P2（可选）

| 规格书 P2 项 | 本机覆盖 | 证据/说明 |
|---|---|---|
| 多账号 = 多实例（每实例一套 Shell/端口，串行） | **部分（B）** | 有数据根迁移/多数据目录（`NCD_FORCE_DATA_CONSOLIDATE`、`delete_retired_data_root`），但未见"每账号独立端口并发实例"；且 QQ 单实例互斥（规格书踩坑 #3） |
| 自动更新（GitHub 停更，走镜像） | **更强（B）** | 完整更新编排 + 多镜像源（gh-proxy/ghfast 等），本机已解决规格书担心的镜像问题 |
| 日志检索（关键字过滤 + 等级） | **部分（A）** | 日志页有**等级过滤**（Debug/Info/Warn/Error/Fatal），未发现关键字检索（需复核，可能由浏览器查找替代） |

### 2.4 本机额外能力（规格书未列，评估是否纳入 SnowCat）

`SSH 远程服务器管理`、`Docker 部署`、`组件安装/静默装 QQ`、`配置导入导出/迁移`、`系统资源监控`、`Onboarding/协议同意`、`邮件/Webhook 离线通知 + 离线自动重启`、`Passkey/2FA`、`文件管理`、`系统终端`、`插件商店`、`接口/实时调试`、`扩展页面`、`Windows 11 Mica/Tabbed 视觉`。

---

## 3. 给主理人的关键结论：SnowCat 外壳最小可行架构

> **用户裁决（C8，已锁定）**：外壳须具备本地 NapCatQQ Desktop 3.1.8 的全部功能；采用「内嵌完整 WebUI」，不逐页原生重做。本章按该裁决收敛，不再讨论替代方案；集成细节见 §4。

### 3.1 已裁决方案：内嵌完整 WebUI + 外壳叠加能力

具体分层：

1. **外壳原生（B 类，自研，对齐规格书 P0/P1）**：四态灯（含 AstrBot 6185 判定）、账号摘要、启动/停止/重启（调 `snowcat-run.ps1`）、日志尾（`nc-boot.log` +8 小时）、托盘+三态图标+菜单、开机自启、单实例锁、关窗进托盘、异常提示、OneBot 目标、复制 token、配置面板（uin/WS/token/AstrBot 路径）、AstrBot 入口。
2. **内嵌 WebUI（A 类，复用 6099）**：用一个 WebView2/Edge `--app` 窗口直接加载 `http://127.0.0.1:6099/webui/`，把总览/网络/系统配置/日志/插件/商店/文件/终端/调试/登录/关于等**全部 A 类页面**交给内核 WebUI；外壳只做"打开/聚焦/鉴权传递"。

即：**外壳首页原生做规格书 P0/P1 的"控制台体验"，其余 14 个 WebUI 页面通过内嵌 WebView 直达 6099**。这正是本机 NapCatQQ Desktop 自身验证过的架构（Tauri 前端 + WebView2 + `webui_client` 自动鉴权）。

### 3.2 理由

1. **A 类体量巨大**：14 个路由、100+ API（附录 A）、SSE 实时流、WebSocket 终端（xterm）、CodeMirror 配置编辑器、Passkey/2FA、插件商店镜像……逐页原生重做等于重写一个 SnowCat WebUI，工作量以"人月"计，且**永远落后于内核版本**。
2. **WebUI 与内核强绑定**：这些页面是 SnowCat/NapCat 内核的一部分（`static/` 随内核发布），内核升级后页面/API 会变。原生重做需持续跟进，维护成本 oppressive；内嵌则自动跟随。
3. **技术风险已被本机验证**：用户机器上这套 Tauri+WebView2+自动鉴权方案已实际运行（exe + `com.napcatqq.desktop` 用户数据目录 + WebView2/EBWebView 均存在），路径可行。
4. **规格书本身如此定位**：规格书第 22 行明确"界面能力来自 NapCat 自带的 WebUI（6099）；桌面壳要做的是启停+状态+日志+配置+内嵌或外开 WebUI"。
5. **保留原生体验**：四态灯、托盘、自启、日志尾这些"桌面感"能力原生实现，避免把外壳降级成纯浏览器壳。

### 3.3 代价与取舍

| 取舍 | 说明 |
|---|---|
| 依赖 6099 可用 | WebUI 页面在 QQ/内核未启动时打不开；外壳需做"未启动"占位页并引导启动（同本机 `webui_client` 的 `Not Login` 状态处理） |
| WebView2 运行时依赖 | 需检测/提示安装 WebView2（本机报 `Could not find the WebView2 Runtime`）；或退化为 Edge `--app`（规格书已列为可选） |
| 鉴权 token 传递 | WebView 内需自动完成 `POST /auth/login`（`SHA256(token+".napcat")`）并注入 `Bearer Credential`，否则页面停登录态；token 动态读 `config/webui.json`（会变） |
| 品牌/视觉一致性 | WebUI 是雪猫配色（React+Tailwind+HeroUI），外壳原生页需用规格书 §6 配色（`#FAF8F5/#FFECE2/#D66442` 等）尽量趋同 |
| 逐页原生重做 | **已按用户裁决排除**，不再作为备选评估；理由见 §3.2 |

---

## 4. 内嵌 WebUI 集成要点（用户裁决方案的实现细节）

> 与 `docs/ux-spec.md` **v1.2**（1183 行，UTF-8 无 BOM）的 **§0.3-4 WebView 会话托管 / §0.3-5 视图状态记忆 / §1.2 内容归属 / §10 导航模型 / §11 B 类映射** 对齐。本节只补充"为什么这样做、技术上怎么落、证据是什么"，交互文案与无障碍规则以 ux-spec 为准。
>
> **版本说明**：ux-spec 已升级至 v1.2，**§10.1–10.12 导航模型、§11.0–11.21 B 类映射、§7.3/§7.4 验收（共 53 条）均已补齐**，并已吸收本节的鉴权双保险（含 `lt.token` 压缩常量陷阱）、`goBack/goForward`、刷新保护终端会话、URL 白名单（§10.12）、白屏三级检测、焦点分流等技术结论。§10.4 工具条六项定义与本节 §4.3 一致，无设计冲突。

### 4.1 鉴权：自动登录 + Bearer 注入（双保险）

**主进程登录流程（每次视图 B 首次加载 / 凭据失效时重跑）**：
```
1. 读 <Shell>\config\webui.json 的 token（UTF-8 无 BOM，动态读，勿硬编码）
2. hash = SHA256(token + ".napcat").toLowerCase()   // 小写 hex
3. POST http://127.0.0.1:6099/api/auth/login
   body { "hash": hash, "totpCode"?: "<6位>" }      // 2FA 开启时需 totpCode
   → { code:0, data:{ Credential:"<256字符>" } }
4. 得到 Credential，进入下方注入
```
证据：`[F:index-DiaaLdUu.js]` `Zb.SHA256(t+".napcat")`、`/auth/login`、`{hash:n,totpCode:r}`；规格书 §4.1/§4.2。

**注入路径 A（主，推荐）——请求头注入**：Electron `session.webRequest.onBeforeSendHeaders`，过滤 `url.startsWith("http://127.0.0.1:6099/")`，设置 `Authorization: Bearer <Credential>`。
- 可行性证据：`[F:index-DiaaLdUu.js]` 请求拦截器 `Ry` 仅在 localStorage 有值时才写 Bearer；主进程注入的头不会被前端覆盖，因此即使前端 localStorage 为空，API 也能鉴权成功。
- SSE/WS 同样走 webRequest：`[F:index-DiaaLdUu.js]` `/api/Log/GetLogRealTime`、`/api/base/GetSysStatusRealTime` 用 `EventSourcePolyfill` 带 `Authorization` 头；`[F:terminal-RrXWbdeN.js]` `/api/ws/terminal` 从 localStorage 取 token。请求头注入对两者一致生效。
- 优点：不依赖前端 localStorage 键名，内核升级改键也不受影响。

**注入路径 B（保险）——预置前端登录态**：向 WebView 的 localStorage 写入 Credential，让前端"自认已登录"，避免被路由守卫弹回 `/web_login`。
- 证据：`[F:index-DiaaLdUu.js]` `localStorage.setItem(lt.token, JSON.stringify(Qo))`、请求时 `Authorization: \`Bearer ${JSON.parse(r)}\``；登出为 `localStorage.removeItem(te.token)` 并跳 `/web_login`（`[F:index-BMgeCmqo.js]`）。
- **注意**：键名由前端常量 `lt.token` 定义，压缩后无法静态确定（同文件还有独立的字面量 `"token"`，那是调试页的 WS token，非鉴权凭据）。**实现时须在 DevTools → Application → Local Storage 实测确认键名，并做成可配置项 `credentialKey`**；不要把字面量 `"token"` 当鉴权键。
- 存储值需为 `JSON.stringify(Credential)`（带引号的 JSON 字符串），否则 `JSON.parse` 失败。

**失效与边界**：
- 任一 `/api/*` 返回 401 或"登录态已失效" → 自动重跑 login 一次、更新 A/B 注入值、`location.reload()` 一次；再失败才提示（对齐 ux-spec §3.4 步骤 0 / §10.7）。
- 2FA / Passkey 开启时：login 需要 `totpCode` 或 Passkey 流程，外壳需提供"输入 6 位验证码"弹窗，否则自动注入会停在登录页（证据：`/auth/2fa/*`、`/auth/passkey/*`、`web_login` 页 "请输入Authenticator中的验证码"）。
- 凭据只在内存；不写日志、不落盘。本机原版用 `keyring-2.3.3` 存凭据（`[EXE:keyring-2.3.3]`），SnowCat 外壳可选同方案。
- 禁止把 `token`/`Credential` 拼进 URL：鉴权全靠 header，URL 里不要带 query token（避免历史记录/日志泄露）。

### 4.2 URL 白名单与导航拦截

- **WebView 内白名单仅一个 origin**：`http://127.0.0.1:6099`（等价写法 `http://localhost:6099` 可按需放行），路径含 `/webui/` 与 `/api/`。证据：`[F:index.html]` 资源引用均为 `/webui/assets/...`，路由基路径 `/webui/`。
- **协议白名单**：WebView 内只放行 `http:`；禁 `file:`、`javascript:`、`data:` 导航（静态资源由 6099 提供，无需 `file://`，也规避中文路径编码问题）。
- **外部链接一律外开**：`will-navigate` 与 `setWindowOpenHandler` 中，目标不是白名单 origin 时 `preventDefault()` + `shell.openExternal(url)`。证据：页面确有大量外链——`[F:pure-XNiwTrk_.js]` "查看 WebUI 源码"（`isExternal:true`）、`[F:plugin_store-DB9s3Pf8.js]` "在 GitHub 查看"、`[F:about-hJDPu37V.js]` 文档/README 链接。若让其在 WebView 内跳走，会丢失外壳工具条与鉴权上下文。
- **SPA history 路由**：React Router 切页是 `pushState`，不触发 `will-navigate`；后退/前进须显式调 `webContents.goBack()/goForward()`，用 `canGoBack()/canGoForward()` 控制工具条按钮禁用态。
- **target=_blank / 新窗口**：WebUI 的"新窗口打开"扩展页（`[F:extension-BuyZL8L1.js]` "点击在新窗口打开"）由 `setWindowOpenHandler` 处理——建议在同一 WebView 内导航（保持会话），而非弹独立窗口。

### 4.3 返回 / 刷新 / 地址栏是否需要

**结论：保留一条紧凑工具条，但只读、不可输入**（与 ux-spec §10.4 定义的"返回 / 前进 / 刷新 / 只读地址栏 / 外开 / 14 页快捷入口"一致）。

| 控件 | 是否需要 | 理由与实现约束 |
|---|---|---|
| 返回 / 前进 | **需要** | WebUI 是 14 页 SPA，靠 history 切换；禁用后无法回退。用 `canGoBack/canGoForward` 控禁用态，禁用时给 tooltip 原因（ux-spec §1.2） |
| 刷新 | **需要，但加确认/软刷新** | 刷新会重建 SSE（日志/状态）与 WS（终端）长连接，终端会话可能丢失（证据：`/Log/terminal/create,list,/${t}/close` 显式管理会话）。建议二次确认或提供"软刷新 = `location.reload()`"，避免误触 |
| 地址栏 | **只读**展示当前路由（如 `webui/network`） | 不可编辑输入——防止用户手输外链绕过白名单，也避免误导成"这是浏览器"；用只读 textbox + `aria-label="当前 WebUI 地址"` |
| 外开按钮 | **需要** | 用系统浏览器打开当前 URL 时**需重新鉴权**（浏览器无外壳注入的 header），点击时提示"外部浏览器需重新登录" |
| 完整 omnibox / 多标签 | 不需要 | 14 页快捷入口已覆盖导航；多标签会与单实例/托盘语义冲突 |

### 4.4 与外壳七段布局如何共存

**结论：主窗口内双视图切换（非独立窗口、非嵌套标签页）**——与 ux-spec v1.2 §0.3-5、§10.2 一致。

- 视图 A（控制台）：七段布局 720×560，顶条 48 / 四态灯 104 / 账号摘要 52 / 操作 96 / 配置摘要 56 / 日志 176(flex) / 底栏 28。
- 视图 B（WebUI）：内嵌 WebView + 紧凑工具条，建议 1200×800；加载 `http://127.0.0.1:6099/webui/` 全部 14 路由。
- 切换机制：顶层 `role=tablist` 两个 tab（控制台 / WebUI，`aria-selected`）。切视图时**只切内容与窗口尺寸，不销毁 WebView 实例**——否则 §4.1 的会话注入与终端会话全部丢失。用 CSS 显隐（或 Electron `BrowserView`/`WebContentsView` 挂载切换）保留实例。
- 尺寸记忆：两视图各自记住窗口尺寸/位置（ux-spec §0.3-5）；进 B 自动 resize 到记忆的 1200×800（越界回退主屏居中），回 A 恢复 720×560。
- 后台探测不中断：1500ms 单一调度器在视图 B 仍驱动四态灯与日志尾；状态异常通过顶条徽标/托盘图标提示，避免用户滞留 WebUI 时漏看（ux-spec §0.3-1）。
- **不采用独立窗口**：单实例锁 + 关窗进托盘语义下，多窗口会复杂化"哪个窗口算主窗口"；WebView 会话托管与尺寸记忆也更难一致。
- **不采用把 WebView 塞进七段某一段**：720×560 下 14 个复杂 SPA 页面（表格、CodeMirror 编辑器、xterm 终端）不可读。

### 4.5 静态资源缺失 / 白屏兜底

三级检测 + 兜底页，避免"页面白屏但外壳看起来正常"：

1. **启动前置**：校验 `<Shell>\static\index.html` 与 `static\assets\` 存在且非空；缺失则禁用 WebUI 入口、日志 WARN（ux-spec §4 #12、踩坑 #10）。
2. **加载失败捕获**：监听 `did-fail-load` / `render-process-gone`；6099 在线但出现 `net::ERR_*` → 判定资源异常。
3. **加载后白屏判定**：`did-finish-load` 后关键 DOM（`#root` 子节点数）为空，或 3s 内无任何 `/api/*` 成功响应 → 判定白屏。

兜底页内容：`WebUI 页面可能无法加载，请检查 <Shell>\static\` + 按钮【重试】【检查配置目录】【查看日志】；外壳七段保持可用，不整体崩溃。同时写 WARN 日志 + Toast 建议"检查 Shell 目录完整性"（ux-spec §3.6 / §4 #12）。

### 4.6 焦点与快捷键冲突

WebView 是独立渲染进程，键盘事件**不冒泡**到外壳 DOM，必须按焦点归属分流：

| 场景 | 规则 |
|---|---|
| WebView 获得焦点 | 外壳全局快捷键让位（仅保留 Esc 关闭外壳模态）；`F5`/`Ctrl+R` **放行给 WebView 刷新页面**（不 preventDefault）；WebUI 自身快捷键（插件商店 `Ctrl+K` 搜索、CodeMirror 编辑、`Ctrl+C/V`）正常工作 |
| WebView 未聚焦（视图 A 或模态打开） | `F5`/`Ctrl+R`/`Ctrl+W` 必须 `preventDefault()`，避免误刷新/关闭整个 Electron 窗口（ux-spec §5.2） |
| `Esc` | 外壳模态内 → 关闭并焦点返回；WebView 内 → 交给 WebUI 关它自己的模态；两者同时存在时**外壳模态优先** |
| `Tab` / 方向键 | tab 之间用左右方向键（ARIA tablist 惯例）；Tab 进入 WebView 后交给页面；模态内维持焦点陷阱 |
| 视图切换 | 焦点移到新视图首个可聚焦元素（tab 或 WebView 容器），避免焦点滞留隐藏视图 |
| 模态打开 | 给 WebView 容器设 `inert`/遮罩并 `webContents.blur()`，防止 WebView 抢焦点；关闭后恢复 |

- 可访问性：WebView 内容区 `role=document`、`aria-label="WebUI 内容"`；工具条按钮均有可访问名（ux-spec §1.2）。
- 调试期可用 DevTools 验证焦点边界；发布版是否开放 DevTools 由主理人裁决（开放会暴露 token，建议默认关闭）。

---

## 5. 风险与注意事项

1. **中文路径**：`Q:\机器人\bot` 含中文。Rust/Node 侧一律 UTF-8 与宽字符 API，禁用 ANSI 拼命令行（规格书踩坑 #1）。内嵌 WebView 打开 `file://`/本地资源时注意 URL 编码（`encodeURIComponent`，见 `/File/list?path=${...}`）。
2. **编码 BOM**：所有配置文件（`webui.json`/`onebot11_*.json`/`cmd_config.json`）写盘必须 **UTF-8 无 BOM**；PowerShell 5.1 读要用 `[IO.File]::ReadAllText($p, UTF8)`，否则中文损坏/JSON 作废（踩坑 #7，已发生过）。本交付文档亦按 UTF-8 无 BOM 写入。
3. **鉴权 token**：`hash = SHA256(token+".napcat")` 小写 hex；token 动态读取（`02dc9fe9c828` 仅是历史值）；`Authorization: Bearer <Credential>`；**绝大多数接口是 POST，GET 返回 404**（规格书 §4.2 实测）；2FA/Passkey 开启时还需 `totpCode`/Passkey 流程。
4. **静态资源完整性**：`<Shell>\static\` 缺文件即白屏（踩坑 #10）；内嵌 WebView 指向 6099 而非 `file://`，由内核提供资源，避免路径/编码问题。
5. **SSE/WS 前端依赖**：实时日志、系统状态、插件配置、商店安装、终端均用 `EventSourcePolyfill`/WebSocket 长连接（带 `Authorization` 头），外壳内嵌 WebView 需允许跨源/长连接且正确透传 Bearer。
6. **端口冲突**：6099（WebUI）、6199（OneBot WS，AstrBot 自己也 listen）、6185（AstrBot）。四态判定必须按规格书 §3（连 `Established && RemotePort==6199`，不能只看 listening）。
7. **QQ 单实例/僵尸进程**：启动前彻底 `taskkill /F /IM QQ.exe`，僵尸进程用 `TerminateProcess` 兜底（踩坑 #3）；不要提权（UIPI，踩坑 #2）；不要改系统 QQ 安装目录（踩坑 #4/#5）。
8. **版本绑定**：NapCat 4.18.28 + QQ 9.9.37-54395 是配对的，升级/降级会炸（踩坑 #9）；账号 `3862317498` 不要碰（踩坑 #6）。
9. **日志时间戳**：`nc-boot.log` 为 UTC（`2026-11-24T11:31:33Z` = 本地 19:31），展示 +8（踩坑 #8）。
10. **MSI 版本不一致**：注册表 DisplayVersion=3.1.8，MSI ProductVersion=3.1.7、exe 版本 3.1.7.0；升级/比对版本时以实际 exe 为准，勿被单一字段误导。
11. **自动更新镜像**：本机已内置多镜像（gh.ddlc.top / gh-proxy.com / ghfast.top 等），SnowCat 外壳若做更新应复用并支持"手动指定源"，避免 GitHub 直连失败。
12. **不打包 QQ 运行时**：QQ Shell 约 1.19 GB，不进安装包；首次运行检测 `<Shell>` 缺失则提示部署（规格书 §9）。

---

## 附录 A：WebUI API 路径全集（相对 baseURL，前缀 `/api` 或根）

来自 `_api_exe_raw.txt` §RELATIVE API PATHS（去重后 103 条），按模块归类：

- **鉴权**：`/auth/login`、`/auth/check`、`/auth/update_token`、`/auth/2fa/{status,enable,disable,generate-secret}`、`/auth/passkey/{generate-authentication-options,generate-registration-options,verify-authentication,verify-registration}`
- **QQ 登录**：`/QQLogin/{CheckLoginStatus,GetQQLoginInfo,GetQQLoginQrcode,GetQuickLoginList,GetQuickLoginListNew,GetQuickLoginQQ,SetQuickLogin,SetQuickLoginQQ,RefreshQRcode,GetNewDeviceQRCode,PollNewDeviceQR,PasswordLogin,CaptchaLogin,NewDeviceLogin,RestartSnowCat,GetAllUsers,GetDeviceGUID,SetDeviceGUID,ResetDeviceID,ComputeLinuxGUID,GetLinuxMAC,SetLinuxMAC,GetLinuxMachineId,GetPlatformInfo,CreateGUIDBackup,GetGUIDBackups,RestoreGUIDBackup,CreateLinuxMachineInfoBackup,GetLinuxMachineInfoBackups,RestoreLinuxMachineInfoBackup,ResetLinuxDeviceID}`；`/Config/SetConfig`
- **进程/状态**：`/Process/Restart`、`/base/{GetSysStatusRealTime,GetSnowCatVersion,GetSnowCatFileHash,QQVersion,Theme,SetTheme,getAllReleases,getLatestTag,getMirrors,proxy?url=}`
- **日志/终端**：`/Log/{GetLogList,GetLog?id=,GetLogRealTime,terminal/create,terminal/list,terminal/${t}/close}`、`/api/ws/terminal`
- **配置**：`/OB11Config/{GetConfig,SetConfig}`、`/SnowCatConfig/{GetConfig,SetConfig,GetUinConfig,SetUinConfig}`、`/WebUIConfig/{GetConfig,UpdateConfig,GetDisableWebUI,UpdateDisableWebUI,GetClientIP,GetSSLStatus,UploadSSLCert,DeleteSSLCert}`、`/use-config`
- **文件**：`/File/{list,create,mkdir,rename,move,delete,batchDelete,batchMove,upload,download,read,write,font/upload/webui,font/exists/webui,font/delete/webui}`
- **插件**：`/Plugin/{List,Config,Config/Change,SetStatus,Uninstall,Import,RegisterManager,Store/List,Store/Install,Store/Detail/${t}}`、`/api/Plugin/Config/SSE`、`/api/Plugin/Store/Install/SSE`
- **调试**：`/api/Debug/{create,schemas,call/${s},ws}`
- **镜像/更新**：`/Mirror/{List,SetCustom,Test}`、`/api/Mirror/Test/SSE`、`/UpdateSnowCat/update`

## 附录 B：证据文件索引（供团队复核）

| 中间产物 | 内容 |
|---|---|
| `_features_raw.txt` | 每个 JS 的 API/路由/NAME/中文串提取结果 |
| `_deep_raw.txt` | 全量 API、关键词上下文、主路由逐条上下文 |
| `_api_exe_raw.txt` | 103 条相对 API + exe/msi 关键词字符串 |
| `_shell_probe.txt` | exe/msi 的 Tauri/托盘/自启/更新/SSH/Docker 等壳能力字符串（含行号可查） |

> 以上文件均在工作目录 `c:/Users/zp/WorkBuddy/2026-11-24-20-01-20/`，与本文档同批生成，为只读提取，未修改任何源文件。
