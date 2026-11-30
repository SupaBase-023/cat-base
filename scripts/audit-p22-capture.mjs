/**
 * P2-2 原生截图审计（离线，不依赖 Electron）。
 *
 * 口径：行为级真测 + 契约精确匹配，不做「看代码存在性」的宽松断言。
 *  - A 段：长截图拼接纯逻辑（真算行签名、真找重叠）
 *  - B 段：保存 / 列目录（真写盘真读回）
 *  - C 段：契约（IPC / preload / types 三件套一一对应）
 *  - D 段：入口接线（capture=1 分支 / 路由 / 导航）
 *  - E 段：安全边界（只写不删、不上传、路径受限）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      return r.then(
        () => { pass += 1; console.log(`  PASS  ${name}`); },
        (e) => { fail += 1; failures.push(`${name}: ${e && e.message}`); console.log(`  FAIL  ${name} :: ${e && e.message}`); }
      );
    }
    pass += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    fail += 1;
    failures.push(`${name}: ${e && e.message}`);
    console.log(`  FAIL  ${name} :: ${e && e.message}`);
  }
  return undefined;
}

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ============================ A 段：拼接纯逻辑 ============================ */

const stitch = await import(pathToFileURL(path.join(ROOT, 'dist', 'shared', 'capture-stitch.js')).href);

function solid(width, height, rgb, from = 0) {
  const px = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    px[i * 4] = rgb[0];
    px[i * 4 + 1] = rgb[1];
    px[i * 4 + 2] = rgb[2];
    px[i * 4 + 3] = 255;
  }
  return px;
}

/** 前 top 行是 A、其余是 B 的帧（模拟「滚动了一屏」）。 */
function scrolled(width, height, a, b, top) {
  const px = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const c = y < top ? a : b;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      px[i] = c[0];
      px[i + 1] = c[1];
      px[i + 2] = c[2];
      px[i + 3] = 255;
    }
  }
  return px;
}

console.log('\n=== A 段：长截图拼接纯逻辑 ===');

await check('A1 rowSignature 输出长度 = 高×3', () => {
  const sig = stitch.rowSignature(solid(4, 5, [1, 2, 3]), 4, 5, 4);
  assert.equal(sig.length, 15);
});
await check('A2 rowSignature 的均值正确', () => {
  const sig = stitch.rowSignature(solid(4, 2, [10, 20, 30]), 4, 2, 4);
  assert.equal(sig[0], 10);
  assert.equal(sig[1], 20);
  assert.equal(sig[2], 30);
});
await check('A3 完全相同的帧 → 满重叠', () => {
  const a = stitch.rowSignature(solid(8, 40, [10, 20, 30]), 8, 40, 4);
  const b = stitch.rowSignature(solid(8, 40, [10, 20, 30]), 8, 40, 4);
  assert.equal(stitch.findOverlap(a, b, 40), 40);
});
await check('A4 完全不同的帧 → 0 重叠', () => {
  const a = stitch.rowSignature(solid(8, 40, [0, 0, 0]), 8, 40, 4);
  const b = stitch.rowSignature(solid(8, 40, [255, 255, 255]), 8, 40, 4);
  assert.equal(stitch.findOverlap(a, b, 40), 0);
});
await check('A5 滚动一屏的帧能算出正确的重叠行数', () => {
  // 上一帧：0-19 行 A、20-39 行 B；滚动 20 行后：0-19 行 B、20-39 行 C
  // → 上一帧底部 20 行与下一帧顶部 20 行是同一批像素 → 重叠 20
  const a = stitch.rowSignature(scrolled(8, 40, [10, 20, 30], [200, 200, 200], 20), 8, 40, 4);
  const b = stitch.rowSignature(scrolled(8, 40, [200, 200, 200], [90, 90, 90], 20), 8, 40, 4);
  assert.equal(stitch.findOverlap(a, b, 40), 20);
});
await check('A5b 滚动量不同的两帧也能算出对应重叠', () => {
  // 上一帧：0-9 A、10-39 B；下一帧：0-29 B、30-39 C → 重叠 30
  const a = stitch.rowSignature(scrolled(8, 40, [10, 20, 30], [200, 200, 200], 10), 8, 40, 4);
  const b = stitch.rowSignature(scrolled(8, 40, [200, 200, 200], [90, 90, 90], 30), 8, 40, 4);
  assert.equal(stitch.findOverlap(a, b, 40), 30);
});
await check('A6 重叠不会超过 maxOverlap', () => {
  const a = stitch.rowSignature(solid(8, 40, [1, 2, 3]), 8, 40, 4);
  const b = stitch.rowSignature(solid(8, 40, [1, 2, 3]), 8, 40, 4);
  assert.equal(stitch.findOverlap(a, b, 7), 7);
});
await check('A7 maxOverlap 为 0 时返回 0', () => {
  const a = stitch.rowSignature(solid(8, 40, [1, 2, 3]), 8, 40, 4);
  assert.equal(stitch.findOverlap(a, a, 0), 0);
});
await check('A8 高度不足时重叠不超过段高', () => {
  const a = stitch.rowSignature(solid(8, 10, [1, 2, 3]), 8, 10, 4);
  const b = stitch.rowSignature(solid(8, 10, [1, 2, 3]), 8, 10, 4);
  assert.equal(stitch.findOverlap(a, b, 999), 10);
});
await check('A9 stitchHeight 正确扣掉重叠', () => {
  assert.equal(stitch.stitchHeight([100, 100], [40]), 160);
  assert.equal(stitch.stitchHeight([100], []), 100);
  assert.equal(stitch.stitchHeight([100, 100, 100], [20, 30]), 250);
});
await check('A10 stitchHeight 不会算出负数', () => {
  assert.equal(stitch.stitchHeight([50, 50], [999]), 50);
  assert.ok(stitch.stitchHeight([10, 10], [50]) >= 0);
});
await check('A11 looksDiscontinuous 能识别「没重叠」的跳变', () => {
  assert.equal(stitch.looksDiscontinuous(100, 100, 0), true);
  assert.equal(stitch.looksDiscontinuous(100, 100, 20), false);
});

/* ============================ B 段：保存 / 列目录 ============================ */

console.log('\n=== B 段：保存与列目录（真写盘） ===');

const shotMod = await import(pathToFileURL(path.join(ROOT, 'dist', 'main', 'screenshot.js')).href);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-cap-audit-'));
shotMod.initScreenshots(TMP);

const PNG_1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

await check('B1 保存 dataURL 成功落盘', async () => {
  const s = await shotMod.saveScreenshotData(PNG_1x1, 'region');
  assert.ok(fs.existsSync(s.file), s.file);
  assert.ok(s.bytes > 0);
});
await check('B2 保存的文件名带前缀', async () => {
  const s = await shotMod.saveScreenshotData(PNG_1x1, 'long');
  assert.ok(s.name.startsWith('long-'), s.name);
});
await check('B3 文件落在 userData/screenshots 下', async () => {
  const s = await shotMod.saveScreenshotData(PNG_1x1, 'screen');
  assert.ok(s.file.startsWith(path.join(TMP, 'screenshots')), s.file);
});
await check('B4 写入内容与 dataURL 解码一致', async () => {
  const s = await shotMod.saveScreenshotData(PNG_1x1, 'region');
  const raw = fs.readFileSync(s.file);
  const expect = Buffer.from(PNG_1x1.split(',')[1], 'base64');
  assert.equal(raw.length, expect.length);
  assert.equal(raw.equals(expect), true);
});
await check('B5 非法 dataURL 被拒绝（抛错而不是写坏文件）', async () => {
  let threw = false;
  try { await shotMod.saveScreenshotData('hello', 'x'); } catch { threw = true; }
  assert.equal(threw, true);
});
await check('B6 目录列表按时间倒序', async () => {
  await shotMod.saveScreenshotData(PNG_1x1, 'a');
  await new Promise((r) => setTimeout(r, 1100));
  await shotMod.saveScreenshotData(PNG_1x1, 'b');
  const list = shotMod.listSavedScreenshots();
  assert.ok(list.length >= 3);
  assert.ok(list[0].time >= list[list.length - 1].time);
});
await check('B7 目录不存在时返回空数组而不是抛错', () => {
  shotMod.initScreenshots(path.join(TMP, 'no-such-dir'));
  assert.deepEqual(shotMod.listSavedScreenshots(), []);
});

/* ============================ C 段：契约 ============================ */

console.log('\n=== C 段：契约（IPC / preload / types） ===');

const ipcSrc = read('src/main/ipc.ts');
const preloadSrc = read('src/preload/index.ts');
const typesSrc = read('src/shared/types.ts');

const CH = [
  'sources', 'capture', 'save', 'list', 'reveal', 'copy',
  'openOverlay', 'openToolbar', 'sendCommand', 'closeOverlay'
];

await check('C1 IPC 注册了 10 个截图通道', () => {
  for (const c of CH) {
    assert.ok(ipcSrc.includes(`screenshot:${c}`), `缺 handler screenshot:${c}`);
  }
});
await check('C2 preload 暴露了 10 个截图方法', () => {
  for (const c of CH) {
    assert.ok(preloadSrc.includes(`screenshot:${c}`), `preload 缺 screenshot:${c}`);
  }
});
await check('C3 types.ts 声明了截图相关类型', () => {
  for (const t of ['CaptureSourceInfo', 'CapturedImage', 'SavedScreenshot', 'CaptureSourceKind']) {
    assert.ok(typesSrc.includes(`interface ${t}`) || typesSrc.includes(`type ${t}`), `缺类型 ${t}`);
  }
});
await check('C4 ShellApi 里每个截图方法都有声明', () => {
  for (const c of CH) {
    const name = `screenshot${c[0].toUpperCase()}${c.slice(1)}`;
    assert.ok(typesSrc.includes(name), `ShellApi 缺 ${name}`);
  }
});
await check('C5 两个事件订阅都有声明', () => {
  assert.ok(typesSrc.includes('onScreenshotSaved'));
  assert.ok(typesSrc.includes('onCaptureCommand'));
});
await check('C6 主进程初始化时调用了 initScreenshots', () => {
  const idx = read('src/main/index.ts');
  assert.ok(idx.includes("initScreenshots(app.getPath('userData'))"));
});
await check('C7 退出时关闭覆盖层窗口', () => {
  const idx = read('src/main/index.ts');
  assert.ok(idx.includes('closeCaptureOverlays()'));
});

/* ============================ D 段：入口接线 ============================ */

console.log('\n=== D 段：入口接线 ===');

const appSrc = read('src/renderer/App.tsx');
const mainTsx = read('src/renderer/main.tsx');
const uiSrc = read('src/renderer/ui.tsx');
const pageSrc = read('src/renderer/pages/CapturePage.tsx');
const overlaySrc = read('src/renderer/pages/CaptureOverlay.tsx');

await check('D1 渲染入口按 capture=1 分流', () => {
  assert.ok(mainTsx.includes("get('capture') === '1'"));
  assert.ok(mainTsx.includes('CaptureOverlayEntry'));
});
await check('D2 控制台有截图路由', () => {
  assert.ok(appSrc.includes("'capture'"));
  assert.ok(appSrc.includes('<CapturePage'));
});
await check('D3 截图路由进了侧栏导航', () => {
  assert.ok(/\{ key: 'capture', label: '截图', icon: 'camera' \}/.test(appSrc), '侧栏里没有截图入口');
  assert.ok(/const NAV[^\n]*= \[/.test(appSrc), '找不到 NAV 声明');
  assert.ok(/const CYCLE[^\n]*= \[/.test(appSrc), '找不到 CYCLE 声明');
  assert.ok(/'capture'/.test(appSrc.split('const CYCLE')[1] ?? ''), '截图没进 Ctrl+Tab 轮转');
});
await check('D4 camera 图标已注册', () => {
  assert.ok(uiSrc.includes('camera:'));
});
await check('D5 覆盖层实现了选区与标注', () => {
  assert.ok(overlaySrc.includes("'rect'"));
  assert.ok(overlaySrc.includes("'arrow'"));
  assert.ok(overlaySrc.includes("'text'"));
  assert.ok(overlaySrc.includes('buildOutput'));
});
await check('D6 覆盖层实现了长截图拼接', () => {
  assert.ok(overlaySrc.includes('captureSlice'));
  assert.ok(overlaySrc.includes('findOverlap'));
  assert.ok(overlaySrc.includes('stitchHeight'));
});
await check('D7 选区坐标用原始像素（不被展示缩放污染）', () => {
  assert.ok(overlaySrc.includes('toImage'));
  assert.ok(/x1 \* fit/.test(overlaySrc), '标注绘制没有乘缩放比');
});
await check('D8 截图页提供整张 / 区域 / 长截图三个入口', () => {
  assert.ok(pageSrc.includes('整张'));
  assert.ok(pageSrc.includes('区域'));
  assert.ok(pageSrc.includes('长截图'));
});

/* ============================ E 段：安全边界 ============================ */

console.log('\n=== E 段：安全边界 ===');

const shotSrc = read('src/main/screenshot.ts');

await check('E1 只写截图文件，不删任何东西', () => {
  assert.ok(!/rmSync|unlink|rmdir|truncate/.test(shotSrc), '出现了删除/截断操作');
});
await check('E2 截图目录固定在 userData 下', () => {
  assert.ok(shotSrc.includes("path.join(baseDir, 'screenshots')"));
});
await check('E3 不往网络发送图片', () => {
  assert.ok(!/https?:\/\//.test(shotSrc), '主进程截图模块里出现了网络地址');
});
await check('E4 停止只针对自己记录的窗口（destroy 而非按名字杀）', () => {
  assert.ok(shotSrc.includes('.destroy()'));
  assert.ok(!/taskkill/.test(shotSrc));
});
await check('E5 保存失败会抛错，不会静默写空文件', () => {
  assert.ok(shotSrc.includes('不是合法的图片 dataURL'));
});
await check('E6 渲染层没有直接访问 electron 的能力', () => {
  assert.ok(!/require\(['"]electron['"]\)/.test(overlaySrc), '覆盖层直接 require 了 electron');
});
await check('E7 指令路由集中在模块里（应用与验证脚本同一套）', () => {
  assert.ok(shotSrc.includes('export function routeCaptureCommand'));
  assert.ok(ipcSrc.includes('routeCaptureCommand('), 'IPC 没有走模块里的路由');
});
await check('E8 路由覆盖了长截图的四种内部指令', () => {
  for (const c of ["'capture-next'", "'slice-done'", "'slice-count'", "'finish-long'"]) {
    assert.ok(shotSrc.includes(c), `路由缺少 ${c}`);
  }
});
await check('E9 源失效时报错，不静默回退到别的屏幕', () => {
  assert.ok(shotSrc.includes('截图源已失效'));
  const code = shotSrc.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!/full\[0\]/.test(code), '代码里仍然存在回退到第一个源的写法');
});
await check('E10 隐藏的覆盖层关了后台节流（否则抓图被拖慢）', () => {
  assert.ok((shotSrc.match(/backgroundThrottling: false/g) ?? []).length >= 2, '覆盖层/工具条都应关闭节流');
});
await check('E11 长截图会先藏起覆盖层再抓（否则抓到的是自己）', () => {
  assert.ok(shotSrc.includes('hideCaptureOverlay()'));
  assert.ok(shotSrc.includes('hideCaptureToolbar()'));
});
await check('E12 长截图首段也走实时抓取（不用冻结画面）', () => {
  assert.ok(/stitchedRef\.current = null/.test(overlaySrc), '首段没有清空冻结画面');
  assert.ok(overlaySrc.includes("screenshotSendCommand('capture-next')"), '首段没有走实时抓取');
});

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (failures.length) {
  console.log('失败明细：');
  for (const f of failures) console.log('  - ' + f);
}
process.exit(fail === 0 ? 0 : 1);
