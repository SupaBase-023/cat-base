/**
 * 真机布局审计（UI 响应式 + 侧栏折叠可达性）。
 *
 * 【为什么需要它】
 * 「窗口不够宽时按钮不显示」「侧栏收起后没法展开」这两类问题，
 * 光看 CSS 源码判断不了 —— 真正的判据是**渲染后的实际几何**：
 * 按钮是不是被裁到视口外了？展开按钮在折叠态是不是真的可见可点？
 * 所以这个脚本用 CDP 连上**真跑的渲染进程**，量真实坐标。
 *
 * 【怎么做】
 *  1. 用项目自带的 Electron 拉起应用（`electron .`），带 --remote-debugging-port。
 *  2. CDP 连上那个页面 target。
 *  3. 用 Emulation.setDeviceMetricsOverride 模拟各种视口宽度
 *     （不动真实窗口，纯测 CSS 断点行为）。
 *  4. 在渲染进程里量：
 *       - **可见交互元素是否越出视口**（越出 = 用户点不到 = 「按钮不显示」）
 *       - 主区横向溢出量
 *     再测侧栏：
 *       - 折叠后是否存在**可见、在视口内、可点**的「展开侧栏」按钮
 *       - 点它之后侧栏是否真的展开
 *
 * 【判据】
 *  - 任何可见的 button / a / input / select 越出视口 → FAIL
 *  - 折叠态下没有可用的展开入口 → FAIL
 *
 * 运行：node scripts/real-ui-layout-check.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** 待测视口宽度（覆盖最小窗口宽 760 到宽屏）。 */
const WIDTHS = [760, 860, 1024, 1280, 1600];
/** 待测页面（路由 key，对应 src/renderer/App.tsx 的 NAV / TOOL_ROUTES）。 */
const ROUTES = ['overview', 'bots', 'chat', 'components', 'remote', 'terminal', 'debug', 'settings', 'tasks'];
/** 交互元素选择器 —— 这些越界就等于「用户点不到」。 */
const INTERACTIVE = 'button, a, input, select, textarea, [role="button"]';

/** 截图输出目录（可选，--shots <dir>）。 */
const args = process.argv.slice(2);
const shotArg = args.indexOf('--shots');
const SHOT_DIR = shotArg >= 0 && args[shotArg + 1] ? path.resolve(args[shotArg + 1]) : '';
if (SHOT_DIR) fs.mkdirSync(SHOT_DIR, { recursive: true });

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: Boolean(cond), detail: String(detail) });
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n         ${detail}` : ''}`);
};

/** 找一个空闲端口。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 轮询直到 HTTP 端点可用。 */
async function waitHttp(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error(`等待 ${url} 超时`);
}

/** 极简 CDP 客户端。 */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? '')})`));
      else p.resolve(msg.result);
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} 超时`));
        }
      }, 30000);
    });
  }

  /** 在页面里跑一段表达式，返回 JS 值。 */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails) {
      throw new Error(`页面异常：${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
    }
    return r.result.value;
  }
}

/**
 * 页面内测量脚本。
 * 找出所有**可见**的交互元素里，越出视口的那些 —— 这些就是用户说的「按钮不显示」。
 *
 * 越界分两类，性质不同：
 *  - **clipped**：祖先里有 overflow:hidden / clip → 元素被**永久裁掉**，
 *    滚都滚不出来 → 这才是真 bug（用户说「按钮不显示」指的就是这个）。
 *  - **scrollable**：祖先里有 overflow-x:auto/scroll → 内容还在，
 *    只是要横向滚动才看得到 → 体验问题（且全局隐藏了横向滚动条，几乎等于找不到）。
 */
const MEASURE = `(() => {
  const vw = window.innerWidth;
  const out = { vw, mainOverflow: 0, clipped: [], scrollable: [] };
  const main = document.querySelector('.main');
  if (main) out.mainOverflow = main.scrollWidth - main.clientWidth;

  // 祖先里有没有能让它滚出来的容器
  const hasScrollableAncestor = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/auto|scroll/.test(cs.overflowX)) return true;
    }
    return false;
  };

  const sel = ${JSON.stringify(INTERACTIVE)};
  for (const el of document.querySelectorAll(sel)) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (cs.position === 'fixed') continue;
    if (r.right <= vw + 1 && r.left >= -1) continue;
    const item = {
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').split(' ')[0].slice(0, 40),
      text: (el.textContent || '').trim().slice(0, 20),
      left: Math.round(r.left),
      right: Math.round(r.right),
      vw
    };
    if (hasScrollableAncestor(el)) out.scrollable.push(item);
    else out.clipped.push(item);
  }
  return JSON.stringify(out);
})()`;

/**
 * 侧栏折叠可达性测量。
 * 返回折叠态下所有「展开侧栏」入口的可见性，以及点击后是否真的展开。
 */
const SIDEBAR_MEASURE = `(() => {
  const vw = window.innerWidth;
  const sb = document.querySelector('.sidebar');
  if (!sb) return JSON.stringify({ error: 'no sidebar' });
  const collapsed = sb.classList.contains('collapsed');
  const entries = [];
  for (const el of document.querySelectorAll('button, [role="button"]')) {
    const label = el.getAttribute('aria-label') || el.getAttribute('title') || '';
    if (!/展开侧栏|收起侧栏/.test(label)) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const visible = cs.display !== 'none' && cs.visibility !== 'hidden'
      && Number(cs.opacity) > 0 && r.width >= 1 && r.height >= 1;
    entries.push({
      where: el.closest('.titlebar') ? 'titlebar' : (el.closest('.sidebar') ? 'sidebar' : 'other'),
      label: label.slice(0, 24),
      visible,
      inView: r.left >= -1 && r.right <= vw + 1,
      w: Math.round(r.width),
      h: Math.round(r.height)
    });
  }
  return JSON.stringify({ collapsed, entries, vw });
})()`;

/** 点一下「展开侧栏」，看侧栏是否真的展开。 */
const SIDEBAR_CLICK = `(() => {
  const sb = document.querySelector('.sidebar');
  if (!sb) return 'no sidebar';
  const btn = [...document.querySelectorAll('button')].find((b) => {
    const l = b.getAttribute('aria-label') || '';
    return /展开侧栏/.test(l);
  });
  if (!btn) return 'no button';
  btn.click();
  return 'clicked';
})()`;

/**
 * 弹层测量（弹窗 / 弹出菜单 / 浮动按钮组）。
 * 这些元素多为 position:fixed —— 主区越界检查（MEASURE）会跳过 fixed，
 * 所以必须单独量：弹出后它自己越不越界、它内部的按钮够不够得着。
 *
 * 判据：
 *  - 弹层本体水平方向必须在视口内（top>=0 允许贴边；垂直方向允许
 *    「弹层高于视口但 .modal-body 自己纵向滚动」—— 这是合法形态，
 *    要单独确认 body 真的 overflowY:auto）。
 *  - 弹层内部所有可交互元素：水平必须可达；垂直要么在视口内，
 *    要么在弹层内部的滚动容器里。
 */
const OVERLAY_MEASURE = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // 类选择器在前，保证同元素被标记成更具体的类名（dedupe 按首次命中计）
  const SELS = ['.tool-menu-pop', '.profile-popover', '.drawer', '.modal', '.fab', '[role="menu"]', '[role="dialog"]'];
  const hasScrollableAncestor = (el, stop) => {
    for (let p = el.parentElement; p && p !== stop; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/auto|scroll/.test(cs.overflowX)) return 'x';
      if (/auto|scroll/.test(cs.overflowY)) return 'y';
    }
    return '';
  };
  const overlays = [];
  const seen = new Set();
  for (const sel of SELS) {
    for (const el of document.querySelectorAll(sel)) {
      if (seen.has(el)) continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const panel = el;
      const pr = panel.getBoundingClientRect();
      // 面板内部的可交互元素可达性
      const bad = [];
      for (const c of panel.querySelectorAll('button, a, input, select, textarea, [role="button"]')) {
        const ccs = getComputedStyle(c);
        if (ccs.display === 'none' || ccs.visibility === 'hidden' || Number(ccs.opacity) === 0) continue;
        const cr = c.getBoundingClientRect();
        if (cr.width < 1 || cr.height < 1) continue;
        const clipX = cr.left < -1 || cr.right > vw + 1;
        const clipY = cr.top < -1 || cr.bottom > vh + 1;
        if (!clipX && !clipY) continue;
        const sc = hasScrollableAncestor(c, panel);
        const okX = !clipX || sc === 'x';
        const okY = !clipY || sc === 'y';
        if (okX && okY) continue;
        bad.push({
          tag: c.tagName.toLowerCase(),
          cls: String(c.className || '').split(' ')[0].slice(0, 30),
          text: (c.textContent || '').trim().slice(0, 16),
          left: Math.round(cr.left), right: Math.round(cr.right),
          top: Math.round(cr.top), bottom: Math.round(cr.bottom)
        });
      }
      // 面板自身横向溢出
      const hOverflow = panel.scrollWidth - panel.clientWidth;
      // 垂直超出时，body 是否自己滚（合法形态）
      const body = panel.querySelector('.modal-body');
      const bodyScrolls = body ? /auto|scroll/.test(getComputedStyle(body).overflowY) : false;
      overlays.push({
        sel,
        cls: String(panel.className || '').split(' ')[0].slice(0, 30),
        left: Math.round(pr.left), right: Math.round(pr.right),
        top: Math.round(pr.top), bottom: Math.round(pr.bottom),
        vw, vh, hOverflow, bodyScrolls, bad
      });
    }
  }
  return JSON.stringify({ vw, vh, overlays });
})()`;

/** 关闭当前打开的弹层：Escape + 点空白处，双保险。 */
const CLOSE_OVERLAY = `(() => {
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return 'closed';
})()`;

/**
 * 把有限动画跳到终态。
 * 隐藏窗口下 Chromium 会节流渲染 —— CSS 入场动画（.scrim 的 fadeIn 等）
 * 会停在 opacity:0，肉眼等不到。审计不关心过渡本身，只关心终态几何。
 * 无限动画（livePulse 等）finish() 会抛，逐个 try/catch 跳过。
 */
const FINISH_ANIM = `(() => {
  let n = 0;
  for (const a of document.getAnimations()) {
    try {
      if (a.effect && a.effect.getTiming().iterations !== Infinity) { a.finish(); n++; }
    } catch { /* 无限动画 / 不可完成，略过 */ }
  }
  return n;
})()`;

/** 点一个文本匹配的可见按钮（弹层触发器用）。 */
function clickTrigger(cdp, { text, sel }) {
  return cdp.eval(`(() => {
    const sel = ${JSON.stringify(sel)};
    const text = ${JSON.stringify(text)};
    let el = null;
    if (sel) {
      el = [...document.querySelectorAll(sel)].find((b) => {
        const cs = getComputedStyle(b);
        return cs.display !== 'none' && cs.visibility !== 'hidden';
      });
    }
    if (!el && text) {
      el = [...document.querySelectorAll('button, [role="button"], [role="menuitem"]')].find((b) => {
        const cs = getComputedStyle(b);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        return (b.textContent || '').includes(text);
      });
    }
    if (!el) return 'no trigger';
    el.click();
    return 'clicked';
  })()`);
}

async function main() {
  console.log('\n=== UI 布局真机审计 ===\n');

  const dist = path.join(ROOT, 'dist', 'main', 'index.js');
  if (!fs.existsSync(dist)) {
    console.error('dist 不存在：请先 npm run build');
    process.exit(2);
  }
  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(electron)) {
    console.error('找不到 Electron：node_modules/electron/dist/electron.exe');
    process.exit(2);
  }

  const port = await freePort();
  const env = { ...process.env };
  // Electron 见到 ELECTRON_RUN_AS_NODE 会把自己当 Node 跑，应用根本起不来
  delete env.ELECTRON_RUN_AS_NODE;

  console.log(`  启动 Electron（调试端口 ${port}）…`);
  const child = spawn(electron, [
    ROOT,
    `--remote-debugging-port=${port}`,
    // 用户可能正在用别的窗口：不给遮挡/后台节流任何机会，否则渲染会被冻住，
    // DOM 迟迟不就绪、CSS 动画停在第一帧、截图挂起 —— 全是环境噪音不是产品问题
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'
  ], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true
  });

  let cdp;
  try {
    const list = await waitHttp(`http://127.0.0.1:${port}/json/list`, 40000);
    const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url ?? ''))
      ?? list.find((t) => t.type === 'page');
    if (!page) throw new Error('没有找到页面 target');

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败')), { once: true });
    });
    cdp = new Cdp(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    // 等应用真的渲染出来
    for (let i = 0; i < 60; i++) {
      const has = await cdp.eval(`!!document.querySelector('.sidebar')`).catch(() => false);
      if (has) break;
      await sleep(250);
    }

    /* ---------------- 1. 各宽度下的越界检查 ---------------- */
    console.log('\n[1] 各视口宽度下的可见交互元素越界检查');
    for (const route of ROUTES) {
      await cdp.eval(`localStorage.setItem('nb.route', ${JSON.stringify(route)})`);
      await cdp.send('Page.reload', { ignoreCache: false });
      await sleep(1200);
      for (const w of WIDTHS) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: w, height: 800, deviceScaleFactor: 1, mobile: false
        });
        await sleep(220);
        const m = JSON.parse(await cdp.eval(MEASURE));
        const clipped = m.clipped;
        const scrollable = m.scrollable;
        const detail = clipped.length
          ? clipped.slice(0, 4).map((b) => `${b.tag}.${b.cls}「${b.text}」right=${b.right}>${b.vw}`).join(' | ')
          : `视口 ${w}px，无被裁剪元素`;
        ok(`路由 ${route} @ ${w}px 无按钮被裁掉`, clipped.length === 0, detail);
        if (scrollable.length) {
          ok(`路由 ${route} @ ${w}px 无需横向滚动才能看到的按钮`, false,
            `可滚动到但看不到：${scrollable.slice(0, 4).map((b) => `${b.tag}.${b.cls}「${b.text}」`).join(' | ')}`);
        }
        if (m.mainOverflow > 1) {
          ok(`路由 ${route} @ ${w}px 主区无横向溢出`, false, `溢出 ${m.mainOverflow}px`);
        }
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
    }

    /* ---------------- 2. 侧栏折叠后的展开可达性 ---------------- */
    console.log('\n[2] 侧栏折叠后的展开入口');
    for (const w of [760, 1280]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: w, height: 800, deviceScaleFactor: 1, mobile: false
      });
      await cdp.eval(`localStorage.setItem('nb.sidebar', '1')`);
      await cdp.send('Page.reload', { ignoreCache: false });
      await sleep(1200);

      const s = JSON.parse(await cdp.eval(SIDEBAR_MEASURE));
      const usable = (s.entries ?? []).filter((e) => e.visible && e.inView);
      ok(`@${w}px 侧栏确实处于折叠态`, s.collapsed === true, `collapsed=${s.collapsed}`);
      ok(`@${w}px 折叠后存在可见且在视口内的展开入口`, usable.length > 0,
        `入口清单：${JSON.stringify(s.entries ?? [])}`);

      const clicked = await cdp.eval(SIDEBAR_CLICK);
      await sleep(400);
      const after = JSON.parse(await cdp.eval(SIDEBAR_MEASURE));
      ok(`@${w}px 点击展开入口后侧栏真的展开`, after.collapsed === false,
        `clicked=${clicked} collapsed=${after.collapsed}`);
    }

    /* ---------------- 3. Ctrl+B 快捷键 ---------------- */
    console.log('\n[3] Ctrl+B 快捷键');
    await cdp.eval(`localStorage.setItem('nb.sidebar', '1')`);
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1200);
    const before = JSON.parse(await cdp.eval(SIDEBAR_MEASURE));
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66,
      modifiers: 2 /* Ctrl */
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66,
      modifiers: 2
    });
    await sleep(500);
    const afterKb = JSON.parse(await cdp.eval(SIDEBAR_MEASURE));
    ok('Ctrl+B 能展开折叠的侧栏',
      before.collapsed === true && afterKb.collapsed === false,
      `按前 collapsed=${before.collapsed} → 按后 collapsed=${afterKb.collapsed}`);

    /* ---------------- 4. 弹窗 / 弹出菜单 / 浮动按钮组逐个打开量坐标 ---------------- */
    console.log('\n[4] 弹窗 / 弹出菜单 / 浮动按钮组');
    // 只挑「点开是安全的」触发器 —— 会触发安装/删除/发消息的一律不进这份清单。
    // 已核实的实挂情况（探针 scripts/probe-overlay-dom.mjs）：
    //  - .fab：styles.css 有定义、TSX 无引用 → 条件断言（出现就量，没出现记说明）
    //  - ProfileMenu：components/TitleBar.tsx 是未接线组件 → 条件断言
    //  - Drawer（实例详情）：依赖已有 Bot 数据 → 条件断言
    const OVERLAY_CASES = [
      {
        name: '实例工具菜单',
        route: 'bots',
        open: { sel: '.main .tool-menu button[aria-haspopup="menu"]' },
        expect: '.tool-menu-pop'
      },
      {
        name: '远端「添加 SSH」表单弹窗',
        route: 'remote',
        open: { text: '添加 SSH' },
        expect: '.modal'
      },
      {
        name: '「重新打开引导」弹窗',
        route: 'settings',
        // 先切到「引导」标签页，再点重开按钮（面板里的按钮文本是「重新打开」）
        pre: async () => {
          await clickTrigger(cdp, { text: '引导' });
          await sleep(450);
        },
        open: { text: '重新打开' },
        expect: '[role="dialog"]',
        // 引导弹窗没有 Escape / 遮罩关闭（onClose 只在 完成/跳过 按钮上，
        // 点它们会改真实引导状态）—— 用重载复位，跳过「关闭后消失」断言
        noCloseCheck: true
      },
      {
        // 「新建 Bot」不是弹窗，是整页配置页（config-title）。它不在 NAV 路由里，
        // 第 [1] 节的常规路由扫描覆盖不到 —— 在这里按窄屏可达性单测一次。
        name: '「新建 Bot」整页配置（窄屏可达）',
        route: 'bots',
        kind: 'page',
        open: { text: '新建 Bot' }
      }
    ];
    for (const w of [760, 1024]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: w, height: 800, deviceScaleFactor: 1, mobile: false
      });
      for (const c of OVERLAY_CASES) {
        await cdp.eval(`localStorage.setItem('nb.route', ${JSON.stringify(c.route)})`);
        await cdp.send('Page.reload', { ignoreCache: false });
        await sleep(1300);
        if (c.pre) await c.pre();
        const opened = await clickTrigger(cdp, c.open);
        await sleep(500);
        await cdp.eval(FINISH_ANIM);
        if (c.kind === 'page') {
          // 整页型：断言目标页面出现且其可交互元素在窄屏下不越界。
          // 窄屏下 PageHead 会换行、首帧渲染偏慢 —— 触发点击重试几次。
          let titleOk = false;
          for (let t = 0; t < 3 && !titleOk; t++) {
            if (t > 0) { await clickTrigger(cdp, c.open); await sleep(700); }
            await cdp.eval(FINISH_ANIM);
            titleOk = await cdp.eval(
              `!![...document.querySelectorAll('.config-title')].find((e) => (e.textContent||'').includes('新建 Bot 配置'))`);
          }
          const pg = JSON.parse(await cdp.eval(MEASURE));
          ok(`@${w}px ${c.name} 能进入`, titleOk, `config-title 是否出现=${titleOk}`);
          ok(`@${w}px ${c.name} 页面内无按钮被裁掉`, pg.clipped.length === 0,
            pg.clipped.length ? pg.clipped.slice(0, 4).map((b) =>
              `${b.tag}.${b.cls}「${b.text}」right=${b.right}>${b.vw}`).join(' | ') : '全部在视口内');
          ok(`@${w}px ${c.name} 页面无需横向滚动才可见的按钮`, pg.scrollable.length === 0,
            pg.scrollable.length ? pg.scrollable.slice(0, 4).map((b) => `${b.tag}.${b.cls}「${b.text}」`).join(' | ') : '无');
          // 复位回列表页
          await cdp.eval(`localStorage.setItem('nb.route', ${JSON.stringify(c.route)})`);
          await cdp.send('Page.reload', { ignoreCache: false });
          await sleep(900);
          continue;
        }
        let m = JSON.parse(await cdp.eval(OVERLAY_MEASURE));
        if (!m.overlays.find((o) => o.sel === c.expect)) {
          // 没看到目标 —— 再给一次机会（渲染/动画可能偏慢），并 dump 诊断
          await sleep(900);
          await cdp.eval(FINISH_ANIM);
          m = JSON.parse(await cdp.eval(OVERLAY_MEASURE));
        }
        const target = m.overlays.find((o) => o.sel === c.expect);
        if (!target) {
          const dump = await cdp.eval(`JSON.stringify(
            [...document.querySelectorAll('.modal,.scrim,.modal-overlay,.tool-menu-pop,[role="menu"],.drawer')]
              .map((e) => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect();
                return { cls: e.className.toString().slice(0, 26), dis: cs.display, op: cs.opacity,
                  vis: cs.visibility, w: Math.round(r.width), h: Math.round(r.height) }; }))`);
          ok(`@${w}px ${c.name} 能打开`, false,
            `open=${opened}，未见 ${c.expect}；候选元素：${dump}`);
          await cdp.eval(CLOSE_OVERLAY);
          await sleep(350);
          continue;
        }
        // 1) 面板水平方向必须在视口内（弹出菜单贴右缘是合法的，但越出不行）
        const fitsX = target.left >= -1 && target.right <= target.vw + 1;
        ok(`@${w}px ${c.name} 面板水平方向在视口内`, fitsX,
          `left=${target.left} right=${target.right} vw=${target.vw}`);
        // 2) 面板垂直方向：要么完整可见，要么 body 自己纵向滚动
        const fitsY = (target.top >= -1 && target.bottom <= target.vh + 1) || target.bodyScrolls;
        ok(`@${w}px ${c.name} 面板垂直方向可达（自身完整或 body 纵向滚动）`, fitsY,
          `top=${target.top} bottom=${target.bottom} vh=${target.vh} bodyScrolls=${target.bodyScrolls}`);
        // 3) 面板内部无横向溢出
        ok(`@${w}px ${c.name} 面板内部无横向溢出`, target.hOverflow <= 1,
          `溢出 ${target.hOverflow}px`);
        // 4) 面板内部的可交互元素都可够到
        ok(`@${w}px ${c.name} 内部按钮全部可点`, target.bad.length === 0,
          target.bad.length ? target.bad.slice(0, 4).map((b) =>
            `${b.tag}.${b.cls}「${b.text}」L${b.left}/R${b.right}/T${b.top}/B${b.bottom}`).join(' | ') : '全部在视口内');
        // 5) 关闭方式：引导弹窗没有 Escape / 遮罩关闭，onClose 只在 完成/跳过 按钮上。
        //    审计走「跳过」这条真实用户路径收尾 —— 它同时把 reopen 造成的
        //    skipped=false 恢复回去（reopen 会持久化改真实引导状态，必须还原）。
        if (c.noCloseCheck) {
          const skipRes = await cdp.eval(`window.shellApi ? 'skip可用' : '无shellApi'`).catch(() => 'eval失败');
          if (skipRes === 'skip可用') {
            await cdp.eval(`void window.shellApi.onboardingSkip()`);
            await sleep(500);
          }
          await cdp.send('Page.reload', { ignoreCache: false });
          await sleep(900);
          const after = JSON.parse(await cdp.eval(OVERLAY_MEASURE));
          const gone = !after.overlays.some((o) => o.sel === c.expect);
          ok(`@${w}px ${c.name} 跳过收尾后弹层消失（引导状态已还原为 skipped）`, gone,
            `skip=${skipRes}，弹层残留：${after.overlays.map((o) => o.sel).join(', ') || '无'}`);
          continue;
        }
        await cdp.eval(CLOSE_OVERLAY);
        await sleep(400);
        const after = JSON.parse(await cdp.eval(OVERLAY_MEASURE));
        const gone = !after.overlays.some((o) => o.sel === c.expect);
        ok(`@${w}px ${c.name} 关闭后弹层消失`, gone,
          `关闭后仍可见：${after.overlays.map((o) => o.sel).join(', ') || '无'}`);
      }
      // 条件弹层：出现了就必须在视口内，没出现记说明（不是 FAIL —— 是未接线的预留）
      const cond = JSON.parse(await cdp.eval(OVERLAY_MEASURE));
      for (const c of [
        { sel: '.fab', label: '浮动按钮组（fab）', note: 'styles.css 有定义、TSX 无引用，属预留样式' },
        { sel: '.drawer', label: '实例详情抽屉（drawer）', note: '依赖已有 Bot 档案，空列表下无法打开' },
        { sel: '.profile-popover', label: 'Profile 弹出菜单', note: 'components/TitleBar.tsx 与 ProfileMenu 为未接线组件，实挂 TitleBar（ui.tsx）无此入口' }
      ]) {
        const it = cond.overlays.find((o) => o.sel === c.sel);
        if (it) {
          ok(`@${w}px ${c.label} 在视口内`,
            it.left >= -1 && it.right <= it.vw + 1 && it.top >= -1 && it.bottom <= it.vh + 1,
            `L${it.left}/R${it.right}/T${it.top}/B${it.bottom}`);
        } else {
          ok(`@${w}px ${c.label} 未挂载`, true, c.note);
        }
      }
    }
    await cdp.send('Emulation.clearDeviceMetricsOverride');

    /* ---------------- 5. 截图（可选） ---------------- */
    if (SHOT_DIR) {
      console.log('\n[5] 截图');
      const shots = [
        { name: 'overview-760', route: 'overview', w: 760, collapsed: false },
        { name: 'overview-1600', route: 'overview', w: 1600, collapsed: false },
        { name: 'sidebar-collapsed-760', route: 'overview', w: 760, collapsed: true },
        { name: 'settings-760', route: 'settings', w: 760, collapsed: false },
        { name: 'bots-760', route: 'bots', w: 760, collapsed: false },
        { name: 'bots-tool-menu-760', route: 'bots', w: 760, collapsed: false, openToolMenu: true },
        { name: 'remote-ssh-modal-760', route: 'remote', w: 760, collapsed: false, openSsh: true }
      ];
      for (const s of shots) {
        await cdp.eval(`localStorage.setItem('nb.route', ${JSON.stringify(s.route)})`);
        await cdp.eval(`localStorage.setItem('nb.sidebar', '${s.collapsed ? '1' : '0'}')`);
        await cdp.send('Page.reload', { ignoreCache: false });
        await sleep(1400);
        if (s.openToolMenu) {
          await clickTrigger(cdp, { sel: '.main .tool-menu button[aria-haspopup="menu"]' });
          await sleep(400);
        }
        if (s.openSsh) {
          await clickTrigger(cdp, { text: '添加 SSH' });
          await sleep(500);
        }
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: s.w, height: 800, deviceScaleFactor: 1, mobile: false
        });
        await sleep(400);
        let data = '';
        for (let t = 0; t < 3 && !data; t++) {
          try {
            // 窗口被其他应用遮挡时 Chromium 会节流渲染（截图会挂起）—— 先带到前台。
            // 注意 fromSurface 必须用默认的 compositor 表面：窗口表面（fromSurface:false）
            // 在窗口被遮挡时只会采到黑帧。
            await cdp.send('Page.bringToFront');
            await sleep(150);
            data = (await cdp.send('Page.captureScreenshot', { format: 'png' })).data;
          } catch (e) { console.log(`    截图第 ${t + 1} 次超时，重试…`); await sleep(800); }
        }
        if (!data) { console.log(`    截图失败（隐藏窗口下采集可能被节流），跳过 ${s.name} —— 不影响几何断言`); continue; }
        const file = path.join(SHOT_DIR, `${s.name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        console.log(`  已保存 ${file}`);
        await cdp.eval(CLOSE_OVERLAY);
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await cdp.eval(`localStorage.setItem('nb.sidebar', '0')`);
    }

    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.eval(`localStorage.setItem('nb.sidebar', '0')`);
  } finally {
    try { child.kill(); } catch { /* 已退出 */ }
  }

  const pass = results.filter((r) => r.pass).length;
  const fail = results.length - pass;
  console.log(`\n=== 结果：${pass} PASS / ${fail} FAIL ===`);
  if (fail) {
    console.log('\n失败项：');
    for (const r of results.filter((x) => !x.pass)) console.log(`  - ${r.name} :: ${r.detail}`);
  }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(`\n审计失败：${e.message}`);
  process.exit(2);
});
