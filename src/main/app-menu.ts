/**
 * 原生应用菜单（R3 · G-7）。
 *
 * ## 对标依据
 * `napcat-desktop-features.md` B 类 #2（实测对方 exe）：
 * ```
 * [EXE:CopyCutPasteSelectAllUndoRedoMinimizeMaximizeFullscreenHideHideOthersShowAllCloseWindowAboutServicesBringAllToFront]
 * [EXE:accelerator]
 * [EXE:tauri-2.11.2/src/menu/mod.rs]
 * ```
 * 即：**标准原生菜单项 + 加速器**，含最小化 / 最大化 / 全屏 / 隐藏 / 关闭。
 *
 * `HideOthers` / `ShowAll` / `BringAllToFront` / `Services` 是 **macOS 专属**概念，
 * Windows 上没有对应物，不做（并在下方注明）。
 *
 * ## 关键约束：窗口是无边框的
 * 我们的窗口是 `frame: false`（自绘标题栏），所以**原生菜单条不会显示**在窗口上。
 * 但这不影响两件真正有价值的事：
 * 1. **`Menu.setApplicationMenu(template)` 的 accelerator 仍然全局生效** ——
 *    这是「快捷键」那一半的能力，恰恰是 features 证据里明确提到的。
 * 2. **`menu.popup()` 可以在任意坐标弹出原生菜单** ——
 *    于是标题栏加一个「菜单」按钮，就能拿到**真正的原生菜单**
 *    （系统渲染、键盘可导航、项自带 role 的正确行为），而不必自己画一套。
 *
 * ## 为什么用原生 role 而不是自己实现点击
 * `role: 'copy'` 这类原生角色由 Electron 处理**焦点上下文**：
 * 焦点在 WebUI 的 webview 里时，复制走的是 webview 的选区，不是外壳的。
 * 自己实现点击就会抢走 webview 的复制粘贴 —— 这是真实的功能回退。
 */
import { app, Menu, screen, type MenuItemConstructorOptions } from 'electron';
import { getMainWindow } from './window-manager';
import { logInfo } from './log-tail';
import { emitShortcut } from './events';

/**
 * 菜单栏模板（同时用作 popup 的内容）。
 *
 * ## 与 features 证据的逐项对应
 * ```
 * features  Copy / Cut / Paste / SelectAll / Undo / Redo  → role 同名
 *           Minimize                                    → role 'minimize'
 *           Maximize                                    → role 'window'（切换最大化）
 *                                                          （Electron 无 'maximize' role）
 *           Fullscreen                                  → role 'togglefullscreen'
 *           Hide                                        → role 'hide'
 *           CloseWindow                                 → role 'close'
 *           BringAllToFront                            → role 'front'
 *           About                                       → 自定义项（走「设置 → 关于」）
 *           HideOthers / ShowAll / Services             → **macOS 专属**，Windows 无对应物，不做
 * ```
 */
export function buildAppMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        {
          /**
           * 收起 / 展开侧栏。
           *
           * 走既有的 emitShortcut 通道 → 渲染层的 runShortcut('ctrl+b')，
           * 和侧栏按钮、标题栏按钮是**同一条路径**（状态不会分叉）。
           *
           * 为什么需要这个入口：侧栏收起后，原来唯一的展开按钮
           * 会被 `.sidebar.collapsed .brand > .btn { display:none }` 一起藏掉，
           * 用户就再也没有办法把侧栏拿回来了。
           */
          label: '收起 / 展开侧栏',
          accelerator: 'CmdOrCtrl+B',
          click: () => emitShortcut('ctrl+b')
        },
        { type: 'separator' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'resetZoom', label: '实际大小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'reload', label: '重新加载' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'window', label: '最大化 / 还原' },
        { role: 'front', label: '置于所有窗口之上' },
        { type: 'separator' },
        /**
         * 「隐藏」用原生 role —— features 证据里明确列了 Hide。
         * role 'hide' 会把窗口隐藏（不是关闭），效果就是「收进托盘」。
         */
        { role: 'hide', label: '隐藏到托盘' },
        { role: 'close', label: '关闭窗口' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于 SnowCatQQ Desktop',
          click: () => {
            // 复用既有的「设置 → 关于」入口，不另开一套
            const win = getMainWindow();
            if (!win) return;
            win.show();
            win.webContents.send('ui:openSettings', '关于');
          }
        }
      ]
    }
  ];
}

/**
 * 安装应用菜单。
 *
 * 即使无边框窗口看不到菜单条，**accelerator 也会注册并生效** ——
 * 这是 features 证据里「原生菜单 / 全局快捷键」那一项的实质。
 */
export function installAppMenu(): void {
  try {
    const menu = Menu.buildFromTemplate(buildAppMenuTemplate());
    Menu.setApplicationMenu(menu);
    logInfo('已安装原生应用菜单（编辑 / 视图 / 窗口 / 帮助）');
  } catch (err) {
    logInfo(`安装原生菜单失败：${(err as Error).message}`);
  }
}

/**
 * 在当前光标位置弹出原生菜单。
 *
 * 用 `screen.getCursorScreenPoint()` 而不是传渲染层的坐标：
 * 渲染层给的是**客户区坐标**，换算成屏幕坐标还要考虑窗口位置与缩放，
 * 而光标位置本身就是用户点的地方 —— 直接用最准，也最省事。
 */
export function popupAppMenu(): void {
  const win = getMainWindow();
  if (!win) return;
  try {
    const point = screen.getCursorScreenPoint();
    Menu.buildFromTemplate(buildAppMenuTemplate()).popup({
      window: win,
      x: point.x,
      y: point.y
    });
  } catch (err) {
    logInfo(`弹出原生菜单失败：${(err as Error).message}`);
  }
}

/**
 * 供托盘「退出」复用：确认后真正退出应用。
 */
export function requestAppExit(): void {
  const win = getMainWindow();
  if (!win) {
    app.quit();
    return;
  }
  win.close();
}
