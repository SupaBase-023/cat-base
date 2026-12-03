/**
 * R2 剩余部分审计脚本：动作基线 + 解析器校准 + 独门动作接入 MCP。
 *
 * ## 覆盖三件事
 * 1. **动作基线**：清单从真实内核拿到，且过滤了内部名
 * 2. **解析器**：能在真实 payload 结构里正确抽出动作名（形态 B：顶层键即动作名）
 * 3. **MCP 接入**：独门动作进了工具集，覆盖缺口报告口径已修正
 *
 * 用法：node scripts/audit-p2-28-snowcat-actions.mjs
 */
import fs from 'node:fs';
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

console.log('\n=== R2 动作基线与独门动作接入审计 ===\n');

const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'main', 'snowcat-actions.json'), 'utf8'));

/* ---------------- 1. 基线 ---------------- */
console.log('[1] 动作基线');
{
  ok('基线有动作名', Array.isArray(baseline.actions) && baseline.actions.length > 0);
  ok('基线来源是「真机实测」', baseline.baselineSource === 'live', baseline.baselineSource);
  ok('记录了真机探测时间', typeof baseline.sources.live === 'string' && baseline.sources.live.includes('/api/Debug/schemas'), baseline.sources.live);
  ok('记录了源码参照来源', baseline.sources.source.includes('ActionName'), baseline.sources.source);
  ok('动作名全部合法（小写蛇形）',
    baseline.actions.every((a) => /^[a-z][a-z0-9_]{2,63}$/.test(a)),
    baseline.actions.filter((a) => !/^[a-z][a-z0-9_]{2,63}$/.test(a)).join(','));
  ok('没有内部名（点开头）', !baseline.actions.some((a) => a.startsWith('.')));
  ok('没有内部名（大写开头）', !baseline.actions.some((a) => /^[A-Z]/.test(a)));
  ok('动作名唯一', new Set(baseline.actions).size === baseline.actions.length);
  ok('v11 与独门之和等于总数',
    baseline.counts.v11 + baseline.counts.snowcat === baseline.counts.total,
    `${baseline.counts.v11}+${baseline.counts.snowcat} vs ${baseline.counts.total}`);
  ok('独门动作数超过 56（裁决 C1 的估计偏低）', baseline.counts.snowcat > 56, `${baseline.counts.snowcat}`);
  ok('含 nc_ 前缀的独门动作', baseline.counts.ncPrefixed >= 3, `${baseline.counts.ncPrefixed}`);
  ok('记录了「源码有但内核没实现」的版本差异',
    Array.isArray(baseline.sources.onlySource) && baseline.sources.onlySource.length > 0,
    JSON.stringify(baseline.sources.onlySource));
}

/* ---------------- 2. 解析器校准 ---------------- */
console.log('\n[2] 解析器校准');
const cov = await import(pathToFileURL(path.join(DIST, 'onebot-coverage.js')).href);
{
  // 形态 B：顶层键即动作名（这正是 /api/Debug/schemas 的真实结构）
  const real = {
    get_login_info: { description: '获取登录号信息', payload: { type: 'object', properties: {} }, response: {} },
    send_group_msg: { description: '发送群消息', payload: { type: 'object' }, response: {} },
    nc_get_user_status: { description: '获取用户状态', payload: {}, response: {} }
  };
  const names = cov.extractActionNames(real);
  ok('形态 B（顶层键即动作名）能抽出', names.length === 3, JSON.stringify(names));
  ok('抽出的名字正确', names.includes('nc_get_user_status') && names.includes('send_group_msg'));

  // 内部名要被剔除
  const withInternal = {
    ...real,
    '.ocr_image': { description: '内部' },
    ArkSharePeer: { description: '内部' },
    _get_model_show: { description: '内部' }
  };
  const names2 = cov.extractActionNames(withInternal);
  ok('内部名（点开头）被剔除', !names2.includes('.ocr_image'), JSON.stringify(names2));
  ok('内部名（大写开头）被剔除', !names2.includes('ArkSharePeer'), JSON.stringify(names2));
  ok('内部名（下划线开头）被剔除', !names2.includes('_get_model_show'), JSON.stringify(names2));

  // 形态 C 不能把 JSON Schema 字段名当动作名
  const arrayForm = [{ name: 'get_status', payload: { type: 'object', properties: { group_id: { type: 'string' } } } }];
  const names3 = cov.extractActionNames(arrayForm);
  ok('形态 C 只认 name/action 字段', names3.includes('get_status'));
  ok('形态 C 不收 JSON Schema 字段名', !names3.includes('type') && !names3.includes('group_id'), JSON.stringify(names3));

  // 容器键不能被当成动作名
  const containerForm = { data: { get_status: {} }, actions: [], list: [] };
  const names4 = cov.extractActionNames(containerForm);
  ok('容器键（data/actions/list）不算动作名', !names4.includes('data'), JSON.stringify(names4));

  ok('认不出来时返回空数组（不瞎猜）', cov.extractActionNames({ foo: 'bar' }).length === 0);
  ok('null 安全', cov.extractActionNames(null).length === 0);
  ok('只读前缀判定正确', cov.isReadonlyAction('get_login_info') === true && cov.isReadonlyAction('send_msg') === false);
}

/* ---------------- 3. 独门动作接入 MCP ---------------- */
console.log('\n[3] 独门动作接入 MCP');
{
  const toolsMod = await import(pathToFileURL(path.join(DIST, 'mcp-tools.js')).href);
  const tools = toolsMod.buildMcpTools({ userDataDir: () => ROOT });
  const byName = new Map(tools.map((t) => [t.name, t]));

  ok('onebot_actions 存在', byName.has('onebot_actions'));
  ok('onebot_action_schema 存在', byName.has('onebot_action_schema'));
  ok('onebot_query 存在', byName.has('onebot_query'));
  ok('onebot_call 存在', byName.has('onebot_call'));
  ok('onebot_coverage 存在', byName.has('onebot_coverage'));

  ok('onebot_actions 是只读', byName.get('onebot_actions')?.permission === 'readonly');
  ok('onebot_action_schema 是只读', byName.get('onebot_action_schema')?.permission === 'readonly');
  ok('onebot_call 是实例操作', byName.get('onebot_call')?.permission === 'mutating');

  ok('onebot_actions 的描述提到了独门动作数',
    String(byName.get('onebot_actions')?.description ?? '').includes('独门'));
  ok('onebot_call 的描述提到了独门动作',
    String(byName.get('onebot_call')?.description ?? '').includes('独门'));

  // onebot_actions 真的能报出全部动作
  const list = await byName.get('onebot_actions').handler({});
  ok('onebot_actions 报出全部基线动作', list.actions.length === baseline.counts.total, `${list.actions.length} vs ${baseline.counts.total}`);
  ok('每条都标了分类', list.actions.every((a) => ['v11', 'snowcat', 'unknown'].includes(a.kind)));
  ok('独门动作标成了 snowcat', list.actions.some((a) => a.kind === 'snowcat'));
  ok('标了只读属性', list.actions.every((a) => typeof a.readonly === 'boolean'));
  ok('报了基线来源', typeof list.baselineSource === 'string' && list.baselineSource.length > 0);
}

/* ---------------- 4. 覆盖缺口口径已修正 ---------------- */
console.log('\n[4] 覆盖缺口口径');
{
  const gaps = cov.KNOWN_GAPS;
  ok('有已知缺口说明', gaps.length >= 2);
  ok('说明了动作层面已无缺口', gaps.some((g) => g.includes('动作层面已无缺口')), gaps.join(' | ').slice(0, 120));
  ok('说明了剩余缺口是参数说明', gaps.some((g) => g.includes('参数说明')));
  ok('提到了 /api/Debug/schemas 的来源', gaps.some((g) => g.includes('/api/Debug/schemas')));
  ok('区分了版本差异不是缺口', gaps.some((g) => g.includes('版本差异')));

  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'onebot-coverage.ts'), 'utf8');
  ok('旧的「独门动作未内置」说法已移除', !src.includes('独门动作（裁决 C1 记录为 56 项）未内置'));
  ok('覆盖报告引用了基线常量', src.includes('SNOWCAT_ACTIONS.includes(a)'));
}

/* ---------------- 5. 工具总数 ---------------- */
console.log('\n[5] 工具集');
{
  const toolsMod = await import(pathToFileURL(path.join(DIST, 'mcp-tools.js')).href);
  const tools = toolsMod.buildMcpTools({ userDataDir: () => ROOT });
  ok('工具总数 ≥ 17（R1 12 + R2 5）', tools.length >= 17, `${tools.length}`);
  ok('工具名唯一', new Set(tools.map((t) => t.name)).size === tools.length);
  ok('每个工具都有权限标注', tools.every((t) => ['readonly', 'mutating', 'config'].includes(t.permission)));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
