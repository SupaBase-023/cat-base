/**
 * P2-0 审计：QQ 版本兼容矩阵 + 运行时健康诊断。
 *
 *   node scripts/audit-p20-compat.mjs
 *
 * 全部在临时目录里构造假的运行时目录，不碰 Q:\ 与 %APPDATA%。
 * 末尾有一段「真机体检」：本机若存在 SnowCat 便携目录就跑一次（存在才断言，没有则跳过）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}

const cm = require(path.join(project, 'dist', 'main', 'compat-matrix.js'));
const rh = require(path.join(project, 'dist', 'main', 'runtime-health.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-p20-'));

function makeRuntime(name, opts) {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, 'versions'), { recursive: true });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  if (opts.qqVersion) {
    fs.writeFileSync(path.join(root, 'versions', 'config.json'), JSON.stringify({
      baseVersion: opts.qqVersion, curVersion: opts.qqVersion, buildId: opts.buildId ?? '', prevVersion: '', onErrorVersions: []
    }), 'utf8');
  }
  if (opts.bundle !== null) {
    fs.writeFileSync(path.join(root, 'napcat.mjs'), opts.bundle ?? '', 'utf8');
  }
  for (const d of opts.deps ?? []) {
    fs.mkdirSync(path.join(root, 'node_modules', d), { recursive: true });
  }
  if (opts.injector) {
    for (const f of ['winmm.dll', 'snowcat-boot.js']) {
      fs.writeFileSync(path.join(root, f), 'x', 'utf8');
    }
    fs.mkdirSync(path.join(root, 'static'), { recursive: true });
    fs.writeFileSync(path.join(root, 'static', 'index.html'), '<html></html>', 'utf8');
  }
  if (opts.bootLog !== undefined) {
    fs.writeFileSync(path.join(root, 'nc-boot.log'), opts.bootLog, 'utf8');
  }
  if (opts.webui) {
    fs.writeFileSync(path.join(root, 'config', 'webui.json'), JSON.stringify(opts.webui), 'utf8');
  }
  if (opts.onebot) {
    fs.writeFileSync(path.join(root, 'config', 'onebot11_2129440169.json'), JSON.stringify(opts.onebot), 'utf8');
  }
  return root;
}

console.log('\n[A] 版本解析与比较');
{
  check('parseQQVersion 拆出主版本与构建号',
    JSON.stringify(cm.parseQQVersion('9.9.37-54395')) === JSON.stringify({ parts: [9, 9, 37], build: 54395 }),
    JSON.stringify(cm.parseQQVersion('9.9.37-54395')));
  check('compareQQVersion：9.9.37-54395 < 9.9.38-54395',
    cm.compareQQVersion('9.9.37-54395', '9.9.38-54395') === -1);
  check('compareQQVersion：同版本相等',
    cm.compareQQVersion('9.9.37-54395', '9.9.37-54395') === 0);
  check('compareQQVersion：构建号参与比较',
    cm.compareQQVersion('9.9.37-54396', '9.9.37-54395') === 1);
  check('无法解析的版本不假装可比',
    cm.compareQQVersion('abc', '9.9.37') === 0 && cm.parseQQVersion('abc').parts.length === 0);
}

console.log('\n[B] QQ 版本探测');
{
  const r1 = makeRuntime('qq-cfg', { qqVersion: '9.9.37-54395', buildId: '54395' });
  const v1 = cm.detectQQVersion(r1);
  check('优先读 versions/config.json 的 curVersion',
    v1?.version === '9.9.37-54395' && v1.source.includes('config.json'), JSON.stringify(v1));

  const r2 = makeRuntime('qq-pkg', {});
  fs.mkdirSync(path.join(r2, 'versions', '9.9.37-54395', 'resources', 'app'), { recursive: true });
  fs.writeFileSync(path.join(r2, 'versions', '9.9.37-54395', 'resources', 'app', 'package.json'),
    JSON.stringify({ version: '9.9.37-54395' }), 'utf8');
  const v2 = cm.detectQQVersion(r2);
  check('没有 config.json 时退回 package.json',
    v2?.version === '9.9.37-54395' && v2.source.includes('package.json'), JSON.stringify(v2));

  const r3 = makeRuntime('qq-none', {});
  check('什么都没有时返回 null（不编一个版本出来）', cm.detectQQVersion(r3) === null);
  check('空目录参数不抛异常', cm.detectQQVersion('') === null);
}

console.log('\n[C] 兼容判定');
{
  const qq = { version: '9.9.37-54395', source: 'test' };
  const ok = cm.evaluateCompat('snowcat', qq);
  check('SnowCat + 受支持版本 → ok', ok.level === 'ok', ok.level);

  const tooNew = cm.evaluateCompat('snowcat', { version: '9.9.38-60000', source: 'test' });
  check('QQ 太新 → tooNew，并给出可执行动作',
    tooNew.level === 'tooNew' && tooNew.actions.length > 0, tooNew.level);

  const tooOld = cm.evaluateCompat('snowcat', { version: '9.9.20-10000', source: 'test' });
  check('QQ 太旧 → tooOld', tooOld.level === 'tooOld', tooOld.level);

  const stopped = cm.evaluateCompat('napcat', qq);
  check('已停更的运行端 → stopped 且说明上游状态',
    stopped.level === 'stopped' && !stopped.upstreamActive && stopped.detail.includes('停止'), stopped.level);

  const noQQ = cm.evaluateCompat('snowcat', null);
  check('没有 QQ → noQQ', noQQ.level === 'noQQ', noQQ.level);

  const rows = cm.compatMatrix(qq);
  check('兼容矩阵覆盖三个运行端', rows.length === 3 && rows.every((r) => r.verdict && r.name), String(rows.length));
}

console.log('\n[D] 内核外部依赖解析（不写死清单）');
{
  const bundle = [
    "import fs from 'node:fs';",
    "import path from 'path';",
    "import express from 'express';",
    "import { WebSocketServer } from 'ws';",
    "import './local.mjs';",
    "const m = await import('electron');"
  ].join('\n');
  const root = makeRuntime('deps', { bundle });
  const externals = rh.detectExternalImports(path.join(root, 'napcat.mjs'));
  check('只认真正的外部包（express / ws）',
    externals.length === 2 && externals.includes('express') && externals.includes('ws'),
    JSON.stringify(externals));
  check('排除 node: 内置模块', !externals.includes('node:fs') && !externals.includes('fs'));
  check('排除相对路径', !externals.some((e) => e.startsWith('.')));
  check('排除 electron（由 QQ 运行时提供）', !externals.includes('electron'));
  check('bundle 不存在时返回空数组', rh.detectExternalImports(path.join(root, 'nope.mjs')).length === 0);
}

console.log('\n[E] 接入点判定');
{
  check('HTTP 接入点：启用 + 端口合法才算可用',
    rh.endpointUsable({ enable: true, port: 3000 }, 'http') === true
    && rh.endpointUsable({ enable: false, port: 3000 }, 'http') === false
    && rh.endpointUsable({ enable: true, port: 0 }, 'http') === false);
  check('WS 接入点：url 必须是 ws:// 或 wss://',
    rh.endpointUsable({ enable: true, url: 'ws://127.0.0.1:6199/ws' }, 'ws') === true
    && rh.endpointUsable({ enable: true, url: 'http://x' }, 'ws') === false);
}

console.log('\n[F] 运行时体检（构造假运行时）');
{
  const root = makeRuntime('healthy', {
    qqVersion: '9.9.37-54395',
    bundle: "import express from 'express';\nimport 'ws';",
    deps: ['express', 'ws'],
    injector: true,
    bootLog: '[pid 1] injected; electron=40.0.0\n[pid 1] napcat imported ok\n',
    webui: { host: '127.0.0.1', port: 6099, token: 'tok' },
    onebot: {
      network: {
        httpServers: [{ enable: true, name: 'http-server-1', host: '127.0.0.1', port: 3000 }],
        httpSseServers: [{ enable: true, name: 'sse-server-1', host: '127.0.0.1', port: 3002 }],
        httpClients: [], websocketServers: [],
        websocketClients: [{ enable: true, name: 'ws-client-1', url: 'ws://127.0.0.1:6199/ws' }],
        mcpServers: [], plugins: []
      }
    }
  });
  const h = rh.inspectRuntime(root, 'snowcat');
  const by = (id) => h.checks.find((c) => c.id === id);
  check('QQ 版本检查为 ok', by('qq-version')?.status === 'ok', by('qq-version')?.detail);
  check('兼容检查为 ok', by('compat')?.status === 'ok', by('compat')?.detail);
  check('注入件齐全 → ok', by('injector')?.status === 'ok', by('injector')?.detail);
  check('依赖齐全 → ok', by('deps')?.status === 'ok', by('deps')?.detail);
  check('注入成功标记 → ok', by('injected')?.status === 'ok', by('injected')?.detail);
  check('WebUI token → ok', by('webui-token')?.status === 'ok');
  check('HTTP action 接入点存在 → ok', by('action-ep')?.status === 'ok', by('action-ep')?.detail);
  check('SSE 接入点存在 → ok', by('sse-ep')?.status === 'ok', by('sse-ep')?.detail);
  check('整体结论为 ok', h.overall === 'ok', h.summary);
}

console.log('\n[G] 缺项时的结论必须「指名道姓」（真机最常见的两类故障）');
{
  const root = makeRuntime('broken', {
    qqVersion: '9.9.37-54395',
    bundle: "import express from 'express';\nimport 'ws';",
    deps: ['express'],
    injector: true,
    bootLog: '[pid 1] injected\n',
    webui: { host: '127.0.0.1', port: 6099, token: 'tok' },
    onebot: {
      network: {
        httpServers: [], httpSseServers: [], httpClients: [],
        websocketServers: [], websocketClients: [{ enable: true, name: 'ws-client-1', url: 'ws://127.0.0.1:6199/ws' }],
        mcpServers: [], plugins: []
      }
    }
  });
  const h = rh.inspectRuntime(root, 'snowcat');
  const by = (id) => h.checks.find((c) => c.id === id);
  check('缺 HTTP action 接入点 → err，并说明「聊天工作台与调试台不可用」',
    by('action-ep')?.status === 'err' && /聊天工作台/.test(by('action-ep')?.detail ?? ''),
    by('action-ep')?.detail);
  check('缺 HTTP action 接入点 → 给出可执行动作',
    /HTTP 服务器/.test(by('action-ep')?.action ?? ''), by('action-ep')?.action);
  check('缺 SSE 接入点 → warn（历史补拉仍可用，不是致命）',
    by('sse-ep')?.status === 'warn' && /历史补拉/.test(by('sse-ep')?.detail ?? ''),
    by('sse-ep')?.detail);
  check('依赖缺失 → err', by('deps')?.status === 'err', by('deps')?.detail);
  check('依赖缺失时列出缺哪个', /ws/.test(by('deps')?.detail ?? ''), by('deps')?.detail);
  check('没有 "napcat imported ok" → warn 而非 ok（不谎报注入成功）',
    by('injected')?.status === 'warn', by('injected')?.detail);
  check('整体结论为 err', h.overall === 'err', h.summary);
}

console.log('\n[H] 真机体检（存在 SnowCat 便携目录时才跑）');
{
  const realRoot = 'Q:\\机器人\\bot\\SnowCat.Portable\\SnowCat.9.9.37-54395.Shell';
  if (fs.existsSync(realRoot)) {
    const h = rh.inspectRuntime(realRoot, 'snowcat');
    check('真机：读到了 QQ 版本', Boolean(h.qq?.version), JSON.stringify(h.qq));
    check('真机：兼容矩阵判定为 ok（SnowCat 9.9.37-54395）',
      h.compat.level === 'ok', h.compat.title);
    check('真机：注入件齐全', h.checks.find((c) => c.id === 'injector')?.status === 'ok');
    check('真机：能读出 nc-boot.log 的注入成功标记',
      h.checks.find((c) => c.id === 'injected')?.status === 'ok');
    console.log(`  INFO  真机结论：${h.overall} — ${h.summary}`);
  } else {
    console.log('  SKIP  本机没有 SnowCat 便携目录，跳过真机体检');
  }
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（P2-0 兼容矩阵与健康诊断成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
