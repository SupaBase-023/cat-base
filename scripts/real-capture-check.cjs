/**
 * P2-2 原生截图**真机验证**（跑在真实 Electron 主进程里）。
 *
 * 验证的是真东西，不是 mock：
 *  1. desktopCapturer 真的能列出屏幕与窗口源
 *  2. 真的能抓到一帧**原始像素**并写成合法 PNG
 *  3. 真的能开出一个透明置顶覆盖层窗口并加载页面
 *  4. 裁剪 + 标注 + 拼接这条链路（用真实抓到的像素跑）
 *  5. 保存 → 落盘 → 再读回来，尺寸与内容都对
 *
 * 用法：npx electron scripts/real-capture-check.cjs
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, BrowserWindow, desktopCapturer, ipcMain } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const shot = require(path.join(ROOT, 'dist', 'main', 'screenshot.js'));
const stitch = require(path.join(ROOT, 'dist', 'shared', 'capture-stitch.js'));

let failed = 0;
function ok(name, cond, extra) {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${extra ? ` :: ${extra}` : ''}`);
  }
}

app.disableHardwareAcceleration();

/** 覆盖层窗口要真的能跑起来，就得把应用的 IPC 通道在这里补上。 */
function registerIpc() {
  ipcMain.handle('screenshot:sources', () => shot.listCaptureSources());
  ipcMain.handle('screenshot:capture', (_e, id) => shot.captureSourceImage(String(id)));
  ipcMain.handle('screenshot:save', async (_e, dataUrl, prefix) => shot.saveScreenshotData(String(dataUrl), prefix ? String(prefix) : undefined));
  ipcMain.handle('screenshot:list', () => shot.listSavedScreenshots());
  ipcMain.handle('screenshot:reveal', () => undefined);
  ipcMain.handle('screenshot:copy', () => undefined);
  ipcMain.handle('screenshot:openOverlay', (_e, id, mode) => shot.openCaptureOverlay(String(id), mode === 'long' ? 'long' : 'region'));
  ipcMain.handle('screenshot:openToolbar', () => shot.openCaptureToolbar());
  ipcMain.handle('screenshot:sendCommand', (_e, cmd, payload) => shot.routeCaptureCommand(String(cmd), payload));
  ipcMain.handle('screenshot:closeOverlay', () => { shot.closeCaptureOverlays(); return true; });
}

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-capture-'));
  shot.initScreenshots(tmp);
  registerIpc();
  // 保活窗口：否则关掉覆盖层后「无窗口」会让 Electron 直接退出，脚本跑不完
  const keepAlive = new BrowserWindow({ show: false, width: 200, height: 100 });
  keepAlive.loadURL('data:text/html,<html><body>keep</body></html>');

  console.log('\n=== 1. 枚举截图源 ===');
  const sources = await shot.listCaptureSources();
  ok('拿到截图源列表', Array.isArray(sources) && sources.length > 0, `count=${sources.length}`);
  const screens = sources.filter((s) => s.kind === 'screen');
  const windows = sources.filter((s) => s.kind === 'window');
  ok('至少有一个屏幕源', screens.length > 0, `screens=${screens.length}`);
  ok('屏幕源带缩略图', screens.every((s) => s.thumb.startsWith('data:image/')), '有源没有缩略图');
  console.log(`    屏幕 ${screens.length} 个 / 窗口 ${windows.length} 个`);

  console.log('\n=== 2. 抓取原始像素 ===');
  const target = screens[0];
  const cap = await shot.captureSourceImage(target.id);
  ok('抓到 dataURL', cap.dataUrl.startsWith('data:image/png;base64,'), cap.dataUrl.slice(0, 40));
  ok('尺寸大于 0', cap.width > 0 && cap.height > 0, `${cap.width}x${cap.height}`);
  const buf = Buffer.from(cap.dataUrl.split(',')[1], 'base64');
  ok('PNG 文件头正确', buf.slice(1, 4).toString() === 'PNG', buf.slice(0, 8).toString('hex'));
  console.log(`    ${cap.width}x${cap.height}，${Math.round(buf.length / 1024)} KB`);

  console.log('\n=== 3. 覆盖层窗口 ===');
  const ov = shot.openCaptureOverlay(target.id, 'region');
  ok('覆盖层打开成功', ov.ok, ov.reason);
  await new Promise((r) => setTimeout(r, 1500));
  ok('覆盖层进程活着', shot.captureOverlayAlive());
  const tb = shot.openCaptureToolbar();
  ok('工具条打开成功', tb.ok, tb.reason);
  await new Promise((r) => setTimeout(r, 800));
  ok('指令能送达覆盖层', shot.sendCaptureCommand('slice-count', 1) === true);
  shot.closeCaptureOverlays();
  await new Promise((r) => setTimeout(r, 400));
  ok('覆盖层已关闭', !shot.captureOverlayAlive());

  console.log('\n=== 4. 覆盖层 UI 端到端（真拖框 + 真点保存） ===');
  {
    const ovRes = shot.openCaptureOverlay(target.id, 'region');
    ok('覆盖层重新打开', ovRes.ok, ovRes.reason);
    await new Promise((r) => setTimeout(r, 2500));
    const ow = shot.getCaptureOverlay();
    ok('拿到覆盖层窗口句柄', Boolean(ow));

    if (ow) {
      // 等图片加载完（canvas 尺寸 > 0）
      let canvasOk = false;
      for (let i = 0; i < 40; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const info = await ow.webContents.executeJavaScript(`
          (() => {
            const c = document.querySelector('canvas');
            if (!c) return null;
            const ctx = c.getContext('2d');
            const d = ctx.getImageData(0, 0, Math.min(50, c.width), Math.min(50, c.height)).data;
            let nonzero = 0;
            for (let i = 3; i < d.length; i += 4) { if (d[i] > 0) nonzero += 1; }
            return { w: c.width, h: c.height, nonzero };
          })()
        `);
        if (info && info.w > 100 && info.nonzero > 0) { canvasOk = true; break; }
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 300));
      }
      ok('覆盖层画出了真实画面（canvas 有像素）', canvasOk);

      // 模拟拖框
      const sel = await ow.webContents.executeJavaScript(`
        (() => {
          const c = document.querySelector('canvas');
          if (!c) return null;
          const r = c.getBoundingClientRect();
          const fire = (type, x, y) => c.dispatchEvent(new MouseEvent(type, {
            bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0
          }));
          const x1 = r.left + 40, y1 = r.top + 40, x2 = r.left + 340, y2 = r.top + 240;
          fire('mousedown', x1, y1);
          fire('mousemove', (x1 + x2) / 2, (y1 + y2) / 2);
          fire('mousemove', x2, y2);
          fire('mouseup', x2, y2);
          return { x1, y1, x2, y2 };
        })()
      `);
      ok('拖框事件被派发', Boolean(sel));
      await new Promise((r) => setTimeout(r, 600));
      const statusText = await ow.webContents.executeJavaScript(
        "(() => { const t = document.body.innerText; return t.includes('选区'); })()"
      );
      ok('选区状态已回显到界面', statusText === true);

      // 点「保存」
      await ow.webContents.executeJavaScript(`
        (() => {
          const btns = Array.from(document.querySelectorAll('button'));
          const b = btns.find((x) => x.textContent.trim() === '保存');
          if (b) b.click();
          return Boolean(b);
        })()
      `);
      await new Promise((r) => setTimeout(r, 2500));
      const shots = fs.existsSync(path.join(tmp, 'screenshots'))
        ? fs.readdirSync(path.join(tmp, 'screenshots')).filter((f) => f.startsWith('region-'))
        : [];
      ok('覆盖层保存出了区域截图文件', shots.length >= 1, `目录=${JSON.stringify(shots)}`);
      if (shots.length >= 1) {
        const f = path.join(tmp, 'screenshots', shots[0]);
        const b2 = fs.readFileSync(f);
        ok('保存的确实是 PNG', b2.slice(1, 4).toString() === 'PNG');
        ok('区域截图比整屏小（说明确实裁剪过）', b2.length < buf.length, `${b2.length} vs ${buf.length}`);
      }
    }
    shot.closeCaptureOverlays();
    await new Promise((r) => setTimeout(r, 400));
  }

  console.log('\n=== 6. 裁剪 + 标注链路（真实像素） ===');
  // 用真实抓到的帧当输入，在离屏 canvas 上跑一遍「裁剪 + 标注」
  const out = await runCropAnnotate(cap.dataUrl);
  ok('裁剪后尺寸正确', out.width === 320 && out.height === 200, `${out.width}x${out.height}`);
  ok('裁剪结果是合法 PNG', out.dataUrl.startsWith('data:image/png;base64,'));
  const obuf = Buffer.from(out.dataUrl.split(',')[1], 'base64');
  ok('裁剪结果 PNG 头正确', obuf.slice(1, 4).toString() === 'PNG');
  ok('裁剪后体积小于原图', obuf.length < buf.length, `${obuf.length} vs ${buf.length}`);

  console.log('\n=== 5. 长截图拼接（纯逻辑 + 真实签名） ===');
  const sigA = rowSigOfSolid(200, 100, [10, 20, 30]);
  const sigB = rowSigOfSolid(200, 100, [10, 20, 30]);
  ok('完全相同的帧能算出满重叠', stitch.findOverlap(sigA, sigB, 100) === 100, String(stitch.findOverlap(sigA, sigB, 100)));
  const sigC = rowSigOfSolid(200, 100, [250, 250, 250]);
  ok('完全不同的帧算出 0 重叠', stitch.findOverlap(sigA, sigC, 100) === 0);
  const h = stitch.stitchHeight([100, 100], [40]);
  ok('拼接高度 = 200 - 40', h === 160, String(h));
  ok('重叠不会超过段高', stitch.stitchHeight([50, 50], [999]) === 50, String(stitch.stitchHeight([50, 50], [999])));

  console.log('\n=== 7. 长截图端到端（覆盖层 + 工具条） ===');
  {
    const ovRes = shot.openCaptureOverlay(target.id, 'long');
    ok('长截图覆盖层打开', ovRes.ok, ovRes.reason);
    await new Promise((r) => setTimeout(r, 2500));
    const ow = shot.getCaptureOverlay();
    ok('拿到长截图覆盖层句柄', Boolean(ow));

    if (ow) {
      // 等画面真的画出来再拖框（否则拖到的是空画布）
      const canvasReady = await waitForCanvas(ow);
      ok('长截图覆盖层画面已就绪', canvasReady);

      // 拖框
      await ow.webContents.executeJavaScript(`
        (() => {
          const c = document.querySelector('canvas');
          if (!c) return null;
          const r = c.getBoundingClientRect();
          const fire = (type, x, y) => c.dispatchEvent(new MouseEvent(type, {
            bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0
          }));
          fire('mousedown', r.left + 30, r.top + 30);
          fire('mousemove', r.left + 180, r.top + 140);
          fire('mousemove', r.left + 330, r.top + 250);
          fire('mouseup', r.left + 330, r.top + 250);
          return true;
        })()
      `);
      await new Promise((r) => setTimeout(r, 800));
      const hasSel = await ow.webContents.executeJavaScript(
        "(() => document.body.innerText.includes('选区'))()"
      );
      ok('长截图选区已建立', hasSel === true);

      // 点「长截图」进入拼接模式
      const clicked = await ow.webContents.executeJavaScript(`
        (() => {
          const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.trim() === '长截图');
          if (b) b.click();
          return Boolean(b);
        })()
      `);
      ok('「长截图」按钮可点', clicked);
      await new Promise((r) => setTimeout(r, 1500));
      const tw = shot.getCaptureToolbar();
      ok('工具条已弹出', Boolean(tw));

      if (tw) {
        // 工具条点「再抓一段」
        await tw.webContents.executeJavaScript(`
          (() => {
            const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.trim() === '再抓一段');
            if (b) b.click();
            return Boolean(b);
          })()
        `);
        await new Promise((r) => setTimeout(r, 12000));
        const countText = await tw.webContents.executeJavaScript(
          "(() => { const m = /已拼 (\\d+) 段/.exec(document.body.innerText); return m ? Number(m[1]) : 0; })()"
        );
        ok('工具条显示已拼段数 ≥ 2', countText >= 2, `count=${countText}`);

        // 完成并保存
        await tw.webContents.executeJavaScript(`
          (() => {
            const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.trim() === '完成并保存');
            if (b) b.click();
            return Boolean(b);
          })()
        `);
        await new Promise((r) => setTimeout(r, 2500));
        const longs = fs.existsSync(path.join(tmp, 'screenshots'))
          ? fs.readdirSync(path.join(tmp, 'screenshots')).filter((f) => f.startsWith('long-'))
          : [];
        ok('长截图已保存成文件', longs.length >= 1, `目录=${JSON.stringify(longs)}`);
        if (longs.length >= 1) {
          const b3 = fs.readFileSync(path.join(tmp, 'screenshots', longs[0]));
          ok('长截图是合法 PNG', b3.slice(1, 4).toString() === 'PNG');
          // PNG 的 IHDR 里带着宽高（第 16-24 字节）
          const w = b3.readUInt32BE(16);
          const h = b3.readUInt32BE(20);
          // 测试里没有真的滚动内容，第二段与第一段完全重合 →
          // 重叠检测应当把它整段裁掉，结果高度 = 一段（选区高）
          ok('长截图高度等于一段（无滚动时自动去重）', h === 230, `${w}x${h}`);
          ok('长截图宽度等于选区宽', w === 313, `${w}x${h}`);
        }
      }
    }
    shot.closeCaptureOverlays();
    await new Promise((r) => setTimeout(r, 400));
  }

  console.log('\n=== 8. 保存 → 落盘 → 读回 ===');
  const saved = await shot.saveScreenshotData(out.dataUrl, 'region');
  ok('文件已落盘', fs.existsSync(saved.file), saved.file);
  ok('大小与内容一致', fs.statSync(saved.file).size === saved.bytes, `${fs.statSync(saved.file).size} vs ${saved.bytes}`);
  ok('文件名带前缀', saved.name.startsWith('region-'), saved.name);
  const list = shot.listSavedScreenshots();
  ok('列表里能查到', list.some((x) => x.file === saved.file));
  const reread = fs.readFileSync(saved.file);
  ok('读回的是合法 PNG', reread.slice(1, 4).toString() === 'PNG');

  console.log('\n=== 7. 坏输入不崩 ===');
  let threw = false;
  try { await shot.saveScreenshotData('not-a-dataurl', 'x'); } catch { threw = true; }
  ok('非法 dataURL 被拒绝', threw);
  threw = false;
  try { await shot.captureSourceImage('screen:does-not-exist'); } catch { threw = true; }
  ok('不存在的源被拒绝', threw);

  console.log(`\n结果：${failed === 0 ? '全部通过' : `${failed} 项失败`}`);
  app.exit(failed === 0 ? 0 : 1);
}).catch((e) => {
  console.error('真机验证异常：', e);
  app.exit(1);
});

/* --------------------- 辅助（跑在主进程，用隐藏窗口做 canvas） --------------------- */

/** 等覆盖层的画布真的画出画面（图片解码 + 绘制完成）。 */
async function waitForCanvas(win) {
  for (let i = 0; i < 50; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const info = await win.webContents.executeJavaScript(`
      (() => {
        const c = document.querySelector('canvas');
        if (!c || c.width < 100) return null;
        const ctx = c.getContext('2d');
        const d = ctx.getImageData(0, 0, Math.min(50, c.width), Math.min(50, c.height)).data;
        let nonzero = 0;
        for (let i = 3; i < d.length; i += 4) { if (d[i] > 0) nonzero += 1; }
        return { w: c.width, h: c.height, nonzero };
      })()
    `);
    if (info && info.w > 100 && info.nonzero > 0) return true;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function rowSigOfSolid(width, height, rgb) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = rgb[0];
    pixels[i * 4 + 1] = rgb[1];
    pixels[i * 4 + 2] = rgb[2];
    pixels[i * 4 + 3] = 255;
  }
  return stitch.rowSignature(pixels, width, height, 4);
}

/** 用一个离屏窗口跑真实的 canvas 裁剪 + 标注。 */
function runCropAnnotate(dataUrl) {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      width: 400,
      height: 300,
      webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false }
    });
    win.webContents.once('did-finish-load', async () => {
      try {
        const result = await win.webContents.executeJavaScript(`
          (async () => {
            const img = new Image();
            await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = ${JSON.stringify(dataUrl)}; });
            const c = document.createElement('canvas');
            c.width = 320; c.height = 200;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0, 320, 200, 0, 0, 320, 200);
            ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = 3;
            ctx.strokeRect(10, 10, 100, 50);
            ctx.beginPath(); ctx.moveTo(20, 180); ctx.lineTo(300, 40); ctx.stroke();
            ctx.fillStyle = '#ff3b30'; ctx.font = '22px sans-serif'; ctx.fillText('test', 40, 120);
            return { dataUrl: c.toDataURL('image/png'), width: c.width, height: c.height };
          })()
        `);
        win.destroy();
        resolve(result);
      } catch (e) {
        win.destroy();
        reject(e);
      }
    });
    win.loadURL('data:text/html,<html><body></body></html>');
  });
}
