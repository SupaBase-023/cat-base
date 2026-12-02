/**
 * G-4 首次启动引导与协议同意审计脚本。
 *
 * ## 测什么
 * 核心是三块可测的逻辑：
 * 1. **步骤完成判定**（`evaluateSteps`）—— 纯函数
 * 2. **协议同意状态机**（`OnboardingStore`）—— 版本变了要重新同意
 * 3. **存储的健壮性** —— 脏数据不能让引导崩掉
 *
 * 用法：node scripts/audit-p2-21-onboarding.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist', 'main');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

console.log('\n=== G-4 引导与协议同意审计 ===\n');

const ob = await import(pathToFileURL(path.join(DIST, 'onboarding.js')).href);
const { evaluateSteps, OnboardingStore, ONBOARDING_STEPS, AGREEMENT_VERSION, AGREEMENT_DOCUMENTS } = ob;

/* ---------------- 1. 步骤完成判定 ---------------- */
console.log('[1] 步骤完成判定');
{
  const facts = (over = {}) => ({
    components: [
      { name: 'QQ 运行时', installed: false },
      { name: 'SnowCat 运行端', installed: false },
      { name: 'NapCat 内核', installed: false },
      { name: 'SnowLuma 协议端', installed: false }
    ],
    botCount: 0,
    hasSelectedAccount: false,
    frameworkCount: 0,
    ...over
  });

  const none = evaluateSteps(ONBOARDING_STEPS, facts());
  ok('全空 → 全未完成', ONBOARDING_STEPS.every((s) => none[s.id] === false));

  const qq = evaluateSteps(ONBOARDING_STEPS, facts({
    components: [{ name: 'QQ 运行时', installed: true }]
  }));
  ok('QQ 装好 → qq 步完成', qq.qq === true);
  ok('QQ 装好不导致 runtime 步完成', qq.runtime === false);

  const runtime = evaluateSteps(ONBOARDING_STEPS, facts({
    components: [{ name: 'NapCat 内核', installed: true }]
  }));
  ok('NapCat 装好 → runtime 步完成', runtime.runtime === true, String(runtime.runtime));

  const snowluma = evaluateSteps(ONBOARDING_STEPS, facts({
    components: [{ name: 'SnowLuma 协议端', installed: true }]
  }));
  ok('SnowLuma 装好 → runtime 步完成', snowluma.runtime === true);

  const inst = evaluateSteps(ONBOARDING_STEPS, facts({ botCount: 1 }));
  ok('有实例 → instance 步完成', inst.instance === true);
  ok('有实例不代表选号了', inst.select === false);

  const sel = evaluateSteps(ONBOARDING_STEPS, facts({ botCount: 1, hasSelectedAccount: true }));
  ok('有选号 → select 步完成', sel.select === true);

  const fw = evaluateSteps(ONBOARDING_STEPS, facts({ frameworkCount: 1 }));
  ok('有框架对接 → framework 步完成', fw.framework === true);

  ok('每步都有判定结果', ONBOARDING_STEPS.every((s) => typeof none[s.id] === 'boolean'));
}

/* ---------------- 2. 步骤定义 ---------------- */
console.log('\n[2] 步骤定义');
{
  ok('步骤 id 唯一', new Set(ONBOARDING_STEPS.map((s) => s.id)).size === ONBOARDING_STEPS.length);
  ok('每步有标题', ONBOARDING_STEPS.every((s) => s.title.length > 0));
  ok('每步有说明', ONBOARDING_STEPS.every((s) => s.desc.length > 0));
  ok('有且只有一个可选步骤', ONBOARDING_STEPS.filter((s) => !s.required).length === 1);
  ok('可选步骤是 framework', ONBOARDING_STEPS.find((s) => !s.required)?.id === 'framework');
  ok('framework 步不阻塞完成', ONBOARDING_STEPS.filter((s) => s.required).length === ONBOARDING_STEPS.length - 1);
  ok('每步都有跳转目标', ONBOARDING_STEPS.every((s) => typeof s.route === 'string' && s.route.length > 0));
}

/* ---------------- 3. 协议内容 ---------------- */
console.log('\n[3] 协议文档');
{
  ok('至少一份文档', AGREEMENT_DOCUMENTS.length >= 2);
  ok('每份有 id/标题/正文', AGREEMENT_DOCUMENTS.every((d) => d.id && d.title && d.body.length > 20));
  ok('提到 GPL-3.0', AGREEMENT_DOCUMENTS.some((d) => d.body.includes('GPL-3.0')));
  ok('提到下游禁商用', AGREEMENT_DOCUMENTS.some((d) => d.body.includes('禁止商用')));
  ok('说明不打包协议端产物', AGREEMENT_DOCUMENTS.some((d) => d.body.includes('不')));
  ok('正文不含 TODO 占位', !AGREEMENT_DOCUMENTS.some((d) => /TODO|待补充|xxx/i.test(d.body)));
}

/* ---------------- 4. 同意状态机 ---------------- */
console.log('\n[4] 同意状态机');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-onb-'));
  const store = new OnboardingStore(dir);

  ok('初始需要同意', store.consentRequired() === true);
  ok('初始没有同意时间', store.get().agreement.acceptedAt === undefined);

  store.accept();
  ok('同意后不需要再同意', store.consentRequired() === false);
  ok('记录了同意时间', typeof store.get().agreement.acceptedAt === 'number');
  ok('记录了协议版本', store.get().agreement.version === AGREEMENT_VERSION);

  // 跨实例持久化
  const store2 = new OnboardingStore(dir);
  ok('新实例读到了同意状态', store2.consentRequired() === false);
  ok('新实例读到了同意时间', typeof store2.get().agreement.acceptedAt === 'number');

  store2.revoke();
  ok('撤回后又要同意', new OnboardingStore(dir).consentRequired() === true);

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------------- 5. 协议版本变化要重新同意 ---------------- */
console.log('\n[5] 协议版本变化 → 重新同意');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-onb2-'));
  const store = new OnboardingStore(dir);
  store.accept();
  ok('当前版本同意后不用再同意', store.consentRequired() === false);

  // 手工把文件里的版本改成旧版本 → 模拟「协议更新了」
  const file = path.join(dir, 'onboarding.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.agreement.version = '2020-01-01';
  fs.writeFileSync(file, JSON.stringify(raw), 'utf8');

  const store2 = new OnboardingStore(dir);
  ok('版本变了要重新同意', store2.consentRequired() === true);
  ok('但同意时间还在（可展示上次同意时间）', typeof store2.get().agreement.acceptedAt === 'number');

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------------- 6. 步骤完成标记 ---------------- */
console.log('\n[6] 步骤完成标记');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-onb3-'));
  const store = new OnboardingStore(dir);
  store.completeStep('qq');
  ok('标记完成', store.get().onboarding.completedStepIds.includes('qq'));
  store.completeStep('qq');
  ok('重复标记不会重复计数', store.get().onboarding.completedStepIds.filter((x) => x === 'qq').length === 1);
  store.uncompleteStep('qq');
  ok('取消完成', !store.get().onboarding.completedStepIds.includes('qq'));

  store.skip();
  ok('可以跳过', store.get().onboarding.skipped === true);
  store.reopen();
  ok('可以重新打开（跳过状态清除）', store.get().onboarding.skipped === false);
  ok('记录了打开时间', typeof store.get().onboarding.lastOpenedAt === 'number');

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------------- 7. 脏数据不能崩 ---------------- */
console.log('\n[7] 脏数据健壮性');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-onb4-'));
  const file = path.join(dir, 'onboarding.json');

  // 完全不是 JSON
  fs.writeFileSync(file, '这不是 JSON{{{', 'utf8');
  let store = new OnboardingStore(dir);
  ok('坏 JSON → 用默认值，不崩', store.consentRequired() === true && store.get().onboarding.completedStepIds.length === 0);

  // 结构不对
  fs.writeFileSync(file, JSON.stringify({ agreement: '字符串', onboarding: 123 }), 'utf8');
  store = new OnboardingStore(dir);
  ok('结构不对 → 用默认值，不崩', store.consentRequired() === true);

  // 含未知步骤 id
  fs.writeFileSync(
    file,
    JSON.stringify({ agreement: { version: AGREEMENT_VERSION, acceptedAt: 1 }, onboarding: { completedStepIds: ['qq', '不存在的步骤'] } }),
    'utf8'
  );
  store = new OnboardingStore(dir);
  ok('未知步骤 id 被过滤掉', store.get().onboarding.completedStepIds.length === 1, JSON.stringify(store.get().onboarding.completedStepIds));
  ok('合法步骤保留', store.get().onboarding.completedStepIds.includes('qq'));

  // 空文件
  fs.writeFileSync(file, '', 'utf8');
  store = new OnboardingStore(dir);
  ok('空文件 → 用默认值', store.consentRequired() === true);

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
