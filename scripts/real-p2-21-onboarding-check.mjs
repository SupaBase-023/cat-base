/**
 * G-4 真机验证：跑**真实主进程模块**，验证协议同意与引导的全链路。
 *
 * ## 验什么
 *   1. 首次启动：未同意 → `consentRequired=true`
 *   2. 同意 → 记录 `accepted_at` 与版本
 *   3. 同意后跨重启仍有效（不重复要求同意）
 *   4. 协议版本变了 → 重新要求同意
 *   5. 引导步骤：标记完成 / 取消 / 跳过 / 重新打开
 *   6. 步骤完成判定接的是真实状态（组件 / 实例 / 选号 / 框架）
 *   7. 状态落盘格式正确
 *
 * 用法：node scripts/real-p2-21-onboarding-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n=== G-4 引导与协议同意真机验证 ===\n');

const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
ok('开发版 electron 存在', fs.existsSync(electronExe), electronExe);
if (!fs.existsSync(electronExe)) {
  console.log('\n缺少开发版 electron，无法真机验证。\n');
  process.exit(1);
}

const USER_DATA = path.join(os.tmpdir(), `snowcat-g4-${Date.now()}`);
fs.mkdirSync(USER_DATA, { recursive: true });

const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-g4-run-'));
const scriptPath = path.join(scriptDir, 'run.js');

/**
 * 跑一段主进程脚本，输出一个 JSON 结果。
 *
 * 脚本内容由 SCENARIO 决定。返回 { ok, ... }。
 */
async function runScenario(scenario, extraEnv = {}, clear = false) {
  // 场景之间共享 userData —— 不清的话后面的场景会读到前面标记的状态
  if (clear) {
    try {
      fs.unlinkSync(path.join(USER_DATA, 'onboarding.json'));
    } catch {
      /* 本来就没有 */
    }
  }
  const outPath = path.join(scriptDir, `out-${scenario}-${Date.now()}.json`);
  fs.writeFileSync(
    scriptPath,
    `const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const DIST = ${JSON.stringify(path.join(ROOT, 'dist', 'main'))};
const USER_DATA = ${JSON.stringify(USER_DATA)};
const SCENARIO = process.env.G4_SCENARIO;
const OUT = process.env.G4_OUT;
const out = { ok: false, error: '', steps: [], snapshot: null };

app.whenReady().then(async () => {
  try {
    const ob = require(path.join(DIST, 'onboarding.js'));
    ob.onboardingStore.init(USER_DATA);
    const store = ob.onboardingStore;

    if (SCENARIO === 'accept') {
      out.beforeConsentRequired = store.consentRequired();
      store.accept();
      out.afterConsentRequired = store.consentRequired();
      out.acceptedAt = store.get().agreement.acceptedAt;
      out.version = store.get().agreement.version;
      out.newInstanceConsentRequired = new ob.OnboardingStore(USER_DATA).consentRequired();
    } else if (SCENARIO === 'steps') {
      store.completeStep('qq');
      store.completeStep('runtime');
      store.skip();
      out.skipped = store.get().onboarding.skipped;
      store.reopen();
      out.afterReopenSkipped = store.get().onboarding.skipped;
      out.completed = store.get().onboarding.completedStepIds;
    } else if (SCENARIO === 'version') {
      // 模拟「协议更新」：把版本号改成旧的
      const file = path.join(USER_DATA, 'onboarding.json');
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      raw.agreement.version = '2020-01-01';
      fs.writeFileSync(file, JSON.stringify(raw), 'utf8');
      out.consentRequired = new ob.OnboardingStore(USER_DATA).consentRequired();
    } else if (SCENARIO === 'snapshot') {
      // 真实状态下的步骤判定（先同意协议，顺带把状态文件写出来）
      store.accept();
      const snap = ob.onboardingSnapshot();
      out.snapshot = { steps: snap.steps.map((s) => ({ id: s.id, done: s.done, required: s.required })), completed: snap.completed, total: snap.total, consentRequired: snap.consentRequired };
    }
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.stack);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  app.quit();
});
`,
    'utf8'
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const runner = spawn(electronExe, [scriptPath], {
    env: { ...env, G4_SCENARIO: scenario, G4_OUT: outPath, ...extraEnv },
    stdio: 'ignore'
  });
  let out = null;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    try {
      out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      break;
    } catch {
      /* 还没写 */
    }
  }
  try { runner.kill(); } catch { /* 忽略 */ }
  await sleep(300);
  return out;
}

/* ---------------- 1. 首次启动需要同意 ---------------- */
console.log('\n[1] 首次启动：需要同意协议');
{
  const out = await runScenario('accept', {}, true);
  ok('脚本跑通', out?.ok === true, String(out?.error).slice(0, 300));
  ok('同意前需要同意', out?.beforeConsentRequired === true);
  ok('同意后不需要了', out?.afterConsentRequired === false);
  ok('记录了同意时间戳', typeof out?.acceptedAt === 'number');
  ok('记录了协议版本', typeof out?.version === 'string' && out.version.length > 0);
  ok('跨实例（= 跨重启）不再要求同意', out?.newInstanceConsentRequired === false);
}

/* ---------------- 2. 协议版本变化 ---------------- */
console.log('\n[2] 协议版本更新 → 重新要求同意');
{
  const out = await runScenario('version');
  ok('脚本跑通', out?.ok === true, String(out?.error).slice(0, 300));
  ok('版本变了要重新同意', out?.consentRequired === true);
}

/* ---------------- 3. 步骤标记 / 跳过 / 重开 ---------------- */
console.log('\n[3] 步骤标记、跳过与重新打开');
{
  const out = await runScenario('steps', {}, true);
  ok('脚本跑通', out?.ok === true, String(out?.error).slice(0, 300));
  ok('可以跳过', out?.skipped === true);
  ok('重新打开会清掉跳过状态', out?.afterReopenSkipped === false);
  ok('完成的步骤被记录', Array.isArray(out?.completed) && out.completed.includes('qq'));
}

/* ---------------- 4. 真实状态下的步骤判定 ---------------- */
console.log('\n[4] 真实状态下的步骤判定');
{
  const out = await runScenario('snapshot', {}, true);
  ok('脚本跑通', out?.ok === true, String(out?.error).slice(0, 300));
  ok('快照有步骤', Array.isArray(out?.snapshot?.steps) && out.snapshot.steps.length > 0);
  ok('每个步骤都有 done 标记', out?.snapshot?.steps?.every((s) => typeof s.done === 'boolean'));
  ok('步骤总数与定义一致', out?.snapshot?.total === out?.snapshot?.steps?.length);
  ok('未装任何东西时全部未完成', out?.snapshot?.completed === 0, `completed=${out?.snapshot?.completed}`);
  ok('协议同意状态可查', typeof out?.snapshot?.consentRequired === 'boolean');
}

/* ---------------- 5. 落盘格式 ---------------- */
console.log('\n[5] 落盘格式');
{
  const file = path.join(USER_DATA, 'onboarding.json');
  ok('状态文件存在', fs.existsSync(file));
  if (fs.existsSync(file)) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    ok('含 agreement 段', !!raw.agreement && typeof raw.agreement.version === 'string');
    ok('含 accepted_at', typeof raw.agreement.acceptedAt === 'number');
    ok('含 onboarding 段', !!raw.onboarding && Array.isArray(raw.onboarding.completedStepIds));
    ok('含 skipped 标记', typeof raw.onboarding.skipped === 'boolean');
  }
}

try {
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.rmSync(scriptDir, { recursive: true, force: true });
} catch { /* 忽略 */ }

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
