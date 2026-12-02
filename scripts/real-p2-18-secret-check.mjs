/**
 * G-1 真机验证：真 Electron 的 safeStorage（Windows DPAPI）。
 *
 * ## 为什么必须真机
 * 审计脚本注入的是**假后端**（base64）。它验的是路径解析与加解密编排，
 * 但验不了最关键的三件事：
 *   1. `safeStorage` 在这台机器上**真的可用**（DPAPI 就绪）
 *   2. 密文**真的能解开**（DPAPI 密文绑定当前用户，跨用户/跨机器解不开）
 *   3. 迁移**真的跑得通**，老配置里的明文真的变成了密文，且幂等
 *
 * ## 两个必须踩准的坑
 * 1. **必须等 `app.whenReady()`**。safeStorage 在 ready 之前调用会报「不可用」——
 *    DPAPI 需要已加载的用户配置文件。
 * 2. **必须用开发版 electron.exe**（`node_modules/electron/dist`）。
 *    打包后的 exe 不能当通用宿主：它的 main 固定指向 `resources/app.asar`，
 *    命令行传的 .js 会被忽略，而且它会真的把整个应用启动起来（挂住不退出）。
 *    开发版支持 `electron script.js`，正好用来跑探针。
 *    safeStorage 的行为由 Windows DPAPI 决定，与 Electron 版本无关。
 *
 * 用法：node scripts/real-p2-18-secret-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

console.log('\n=== G-1 凭据加密真机验证 ===\n');

const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
/** 必须**删掉** ELECTRON_RUN_AS_NODE —— 空串也算「存在」，exe 会退化成纯 node。 */
const electronEnv = { ...process.env };
delete electronEnv.ELECTRON_RUN_AS_NODE;

/** 跑一个 Electron 主进程脚本，等它写完结果文件。 */
function runElectron(scriptPath, outPath, timeoutMs = 30000) {
  const res = spawnSync(electronExe, [scriptPath], { env: electronEnv, encoding: 'utf8', timeout: timeoutMs });
  let out = null;
  try {
    out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  } catch {
    /* 没产出 */
  }
  return { out, stderr: res.stderr || '', stdout: res.stdout || '' };
}

const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-safe-'));

/* ---------------- 0. 前置 ---------------- */
console.log('[0] 前置检查');
ok('开发版 electron 存在', fs.existsSync(electronExe), electronExe);
if (!fs.existsSync(electronExe)) {
  console.log('\n缺少开发版 electron，无法真机验证。\n');
  process.exit(1);
}

/* ---------------- 1. 真 safeStorage 往返 ---------------- */
console.log('\n[1] 真 safeStorage（DPAPI）往返');
const probeJs = path.join(probeDir, 'probe.js');
const probeOut = path.join(probeDir, 'out.json');
fs.writeFileSync(
  probeJs,
  `const { app, safeStorage } = require('electron');
const fs = require('fs');
const out = { available: false, roundTrip: false, value: '', error: '', atReady: false };
app.whenReady().then(() => {
  out.atReady = true;
  try {
    out.available = safeStorage.isEncryptionAvailable();
    if (out.available) {
      const enc = safeStorage.encryptString('SNOWCAT-PROBE-SECRET').toString('base64');
      const dec = safeStorage.decryptString(Buffer.from(enc, 'base64'));
      out.roundTrip = dec === 'SNOWCAT-PROBE-SECRET';
      out.value = enc;
      out.encContainsPlain = enc.includes('SNOWCAT-PROBE-SECRET');
    }
  } catch (e) {
    out.error = String(e && e.message);
  }
  fs.writeFileSync(${JSON.stringify(probeOut)}, JSON.stringify(out));
  app.quit();
});
`,
  'utf8'
);
const probe = runElectron(probeJs, probeOut);
ok('探针产出了结果', !!probe.out, `stderr=${probe.stderr.slice(0, 300)}`);
if (probe.out) {
  ok('探针跑在 app ready 之后', probe.out.atReady === true);
  ok('safeStorage 可用（DPAPI 就绪）', probe.out.available === true, probe.out.error);
  ok('密文能解回原文', probe.out.roundTrip === true);
  ok('密文不含明文', probe.out.encContainsPlain !== true);
}

/* ---------------- 2. 准备明文老配置 ---------------- */
console.log('\n[2] 造一份明文老配置');
const userData = path.join(os.tmpdir(), `snowcat-g1-${Date.now()}`);
fs.mkdirSync(userData, { recursive: true });
const PLAIN_TOKEN = 'G1-PLAINTEXT-TOKEN-abcdef';
const WS_TOKEN = 'G1-WS-TOKEN';
const MCP_TOKEN = 'G1-MCP-TOKEN';
const botsFile = path.join(userData, 'bots.json');
fs.writeFileSync(
  botsFile,
  JSON.stringify(
    {
      version: 1,
      bots: [
        {
          id: 'g1-bot',
          name: 'G1 测试实例',
          uin: '10000',
          backend: 'snowcat',
          runtimeRoot: 'C:\\fake\\runtime',
          port: 6099,
          token: PLAIN_TOKEN,
          connect: {
            websocketClients: [{ name: 'c1', url: 'ws://127.0.0.1:6199/ws', token: WS_TOKEN }],
            websocketServers: []
          }
        }
      ]
    },
    null,
    2
  ),
  'utf8'
);
const mcpFile = path.join(userData, 'mcp-auth.json');
fs.writeFileSync(
  mcpFile,
  JSON.stringify({ allowed: ['readonly'], allowWithConfirm: false, enabled: false, token: MCP_TOKEN, port: 17570 }, null, 2),
  'utf8'
);
ok('明文 bots.json 已就位', fs.readFileSync(botsFile, 'utf8').includes(PLAIN_TOKEN));
ok('明文 mcp-auth.json 已就位', fs.readFileSync(mcpFile, 'utf8').includes(MCP_TOKEN));

/* ---------------- 3. 跑真迁移 ---------------- */
console.log('\n[3] 跑真迁移');
const migrateJs = path.join(probeDir, 'migrate.js');
const migrateOut = path.join(probeDir, 'migrate.json');
fs.writeFileSync(
  migrateJs,
  `const { app } = require('electron');
const fs = require('fs');
const out = { ok: false, error: '', result: null };
app.whenReady().then(() => {
  try {
    const mod = require(${JSON.stringify(path.join(ROOT, 'dist', 'main', 'secret-migrate.js'))});
    out.result = mod.migrateSecrets(${JSON.stringify(userData)});
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.stack);
  }
  fs.writeFileSync(${JSON.stringify(migrateOut)}, JSON.stringify(out));
  app.quit();
});
`,
  'utf8'
);
const migrate = runElectron(migrateJs, migrateOut);
ok('迁移脚本跑通', migrate.out?.ok === true, (migrate.out?.error || migrate.stderr).slice(0, 400));
if (migrate.out?.result) {
  ok('迁移报告了已迁移文件', migrate.out.result.migrated?.length >= 2, JSON.stringify(migrate.out.result));
  ok('迁移了 3 个凭据字段', migrate.out.result.fields === 3, `实际 ${migrate.out.result.fields}`);
  ok('没有跳过（safeStorage 可用）', !migrate.out.result.skipped, String(migrate.out.result.skipped));
}

console.log('\n[4] 检查落盘结果');
const botsAfter = fs.readFileSync(botsFile, 'utf8');
const mcpAfter = fs.readFileSync(mcpFile, 'utf8');
ok('bots.json 不再有明文 token', !botsAfter.includes(PLAIN_TOKEN));
ok('bots.json 不再有明文 WS token', !botsAfter.includes(WS_TOKEN));
ok('mcp-auth.json 不再有明文 token', !mcpAfter.includes(MCP_TOKEN));
ok('bots.json 有密文字段', botsAfter.includes('tokenEnc'));
ok('mcp-auth.json 有密文字段', mcpAfter.includes('tokenEnc'));
ok('非凭据字段保留', botsAfter.includes('G1 测试实例') && botsAfter.includes('ws://127.0.0.1:6199/ws'));
ok('迁移留了备份', fs.readdirSync(userData).some((f) => f.includes('.bak-')), fs.readdirSync(userData).join(', '));

console.log('\n[5] 幂等：再迁移一次');
const migrate2 = runElectron(migrateJs, migrateOut);
ok('第二次迁移无事可做', migrate2.out?.result?.migrated?.length === 0, JSON.stringify(migrate2.out?.result));
const botsAfter2 = fs.readFileSync(botsFile, 'utf8');
ok('二次迁移后内容不变', botsAfter2 === botsAfter);

console.log('\n[6] 密文真能解回原文');
const decJs = path.join(probeDir, 'dec.js');
const decOut = path.join(probeDir, 'dec.json');
const botsRaw = JSON.parse(botsAfter);
const encToken = botsRaw.bots[0].tokenEnc;
const encWs = botsRaw.bots[0].connect.websocketClients[0].tokenEnc;
fs.writeFileSync(
  decJs,
  `const { app, safeStorage } = require('electron');
const fs = require('fs');
const out = { botToken: '', wsToken: '', mcpToken: '', error: '' };
app.whenReady().then(() => {
  try {
    const dec = (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64'));
    out.botToken = dec(${JSON.stringify(encToken)});
    out.wsToken = dec(${JSON.stringify(encWs)});
    const mcpRaw = JSON.parse(fs.readFileSync(${JSON.stringify(mcpFile)}, 'utf8'));
    out.mcpToken = dec(mcpRaw.tokenEnc);
  } catch (e) {
    out.error = String(e && e.message);
  }
  fs.writeFileSync(${JSON.stringify(decOut)}, JSON.stringify(out));
  app.quit();
});
`,
  'utf8'
);
const dec = runElectron(decJs, decOut);
ok('解出了 bot token', dec.out?.botToken === PLAIN_TOKEN, String(dec.out?.botToken));
ok('解出了 WS token', dec.out?.wsToken === WS_TOKEN, String(dec.out?.wsToken));
ok('解出了 MCP token', dec.out?.mcpToken === MCP_TOKEN, String(dec.out?.mcpToken));

console.log('\n[7] 坏密文（模拟换了用户 / 机器）');
/**
 * 关键事实：Electron 的 `safeStorage.decryptString` 遇到坏密文是**抛异常**，
 * 不是返回 null。所以产品代码必须自己 try/catch ——
 * 这正是 `secret-store.ts` 里 `decryptSecret` 做的。
 *
 * 因此这里测**我们的封装**，而不是 Electron 原始 API。
 */
const badJs = path.join(probeDir, 'bad.js');
const badOut = path.join(probeDir, 'bad.json');
fs.writeFileSync(
  badJs,
  `const { app } = require('electron');
const fs = require('fs');
const out = { threw: false, result: 'unset', rawThrew: false, error: '' };
app.whenReady().then(() => {
  // 先确认 Electron 原始 API 确实是「抛」而不是「返回 null」
  try {
    const { safeStorage } = require('electron');
    safeStorage.decryptString(Buffer.from('这不是合法密文', 'utf8'));
  } catch (e) {
    out.rawThrew = true;
  }
  try {
    const store = require(${JSON.stringify(path.join(ROOT, 'dist', 'main', 'secret-store.js'))});
    out.result = store.decryptSecret('这不是合法密文');
  } catch (e) {
    out.threw = true;
    out.error = String(e && e.message);
  }
  fs.writeFileSync(${JSON.stringify(badOut)}, JSON.stringify(out));
  app.quit();
});
`,
  'utf8'
);
const bad = runElectron(badJs, badOut);
ok('Electron 原始 API 对坏密文是抛异常（所以必须自己兜）', bad.out?.rawThrew === true);
ok('我们的封装不抛异常', bad.out?.threw === false, String(bad.out?.error));
ok('我们的封装返回 null（上层按凭据为空处理）', bad.out?.result === null, JSON.stringify(bad.out));

/* ---------------- 清理 ---------------- */
try {
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(probeDir, { recursive: true, force: true });
} catch {
  /* 忽略 */
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
