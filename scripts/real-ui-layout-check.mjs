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
  const child = spawn(electron, [ROOT, `--remote-debugging-port=${port}`], {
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

    /* ---------------- 4. 截图（可选） ---------------- */
    if (SHOT_DIR) {
      console.log('\n[4] 截图');
      const shots = [
        { name: 'overview-760', route: 'overview', w: 760, collapsed: false },
        { name: 'overview-1600', route: 'overview', w: 1600, collapsed: false },
        { name: 'sidebar-collapsed-760', route: 'overview', w: 760, collapsed: true },
        { name: 'settings-760', route: 'settings', w: 760, collapsed: false },
        { name: 'bots-760', route: 'bots', w: 760, collapsed: false }
      ];
      for (const s of shots) {
        await cdp.eval(`localStorage.setItem('nb.route', ${JSON.stringify(s.route)})`);
        await cdp.eval(`localStorage.setItem('nb.sidebar', '${s.collapsed ? '1' : '0'}')`);
        await cdp.send('Page.reload', { ignoreCache: false });
        await sleep(1400);
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: s.w, height: 800, deviceScaleFactor: 1, mobile: false
        });
        await sleep(400);
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(SHOT_DIR, `${s.name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        console.log(`  已保存 ${file}`);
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
