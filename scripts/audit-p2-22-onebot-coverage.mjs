/**
 * R2 OneBot 动作覆盖度审计脚本。
 *
 * ## 测什么
 * 1. **动作清单解析**（`extractActionNames`）—— 从内核返回的多种结构里认动作名，
 *    认不出来就返回空数组（**不瞎猜**）。
 * 2. **只读分级**（`isReadonlyAction`）—— get_/fetch_ 前缀是只读，
 *    其余都要走 mutating 通道。
 * 3. **覆盖度计算** —— 缺口 = 内核支持 − 本机内置。
 * 4. **MCP 工具集** —— 新增的四个工具在不在、权限标注对不对。
 *
 * 用法：node scripts/audit-p2-22-onebot-coverage.mjs
 */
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

console.log('\n=== R2 OneBot 动作覆盖度审计 ===\n');

const cov = await import(pathToFileURL(path.join(DIST, 'onebot-coverage.js')).href);
const { extractActionNames, isReadonlyAction, READONLY_ACTION_PREFIXES, KNOWN_GAPS } = cov;

/* ---------------- 1. 动作清单解析 ---------------- */
console.log('[1] 从内核返回里提取动作名');
{
  // 形态 A：{ data: ["get_login_info", "send_msg"] }
  ok('形态 A（字符串数组）', extractActionNames({ data: ['get_login_info', 'send_msg'] }).length === 2);

  // 形态 B：{ actions: [{ name: 'get_login_info' }] }
  ok('形态 B（actions + name）', extractActionNames({ actions: [{ name: 'get_login_info' }] }).includes('get_login_info'));

  // 形态 C：{ get_login_info: {...}, send_msg: {...} } —— 键就是动作名
  const c = extractActionNames({ get_login_info: { desc: 'x' }, send_msg: { desc: 'y' } });
  ok('形态 C（对象键即动作名）', c.includes('get_login_info') && c.includes('send_msg'), JSON.stringify(c));

  // 形态 D：{ data: { actions: [{ action: 'get_status' }] } }
  ok('形态 D（嵌套 data.actions + action）', extractActionNames({ data: { actions: [{ action: 'get_status' }] } }).includes('get_status'));

  // 认不出来 → 空数组（不瞎猜）
  ok('无法识别 → 空数组', extractActionNames({ foo: 'bar' }).length === 0);
  ok('null → 空数组', extractActionNames(null).length === 0);
  ok('数字 → 空数组', extractActionNames(42).length === 0);
  ok('空对象 → 空数组', extractActionNames({}).length === 0);

  // 不该把明显不是动作名的字符串收进来
  const r = extractActionNames({ data: ['get_login_info', '这不是动作名', 'a'] });
  ok('过滤掉非法动作名', !r.includes('这不是动作名') && !r.includes('a'), JSON.stringify(r));

  // 深度上限：防止无限递归
  const deep = { a: { b: { c: { d: { e: { f: { g: 'get_deep' } } } } } } };
  ok('深层结构不会无限递归', Array.isArray(extractActionNames(deep)));
}

/* ---------------- 2. 只读分级 ---------------- */
console.log('\n[2] 只读动作分级');
{
  ok('get_ 前缀 → 只读', isReadonlyAction('get_login_info') === true);
  ok('get_ 无参形式 → 只读', isReadonlyAction('get_status') === true);
  ok('fetch_ 前缀 → 只读', isReadonlyAction('fetch_something') === true);
  ok('大写 Get_ → 只读', isReadonlyAction('GET_LOGIN_INFO') === true);
  ok('send_ → 非只读', isReadonlyAction('send_group_msg') === false);
  ok('delete_ → 非只读', isReadonlyAction('delete_msg') === false);
  ok('set_ → 非只读', isReadonlyAction('set_group_card') === false);
  ok('空串 → 非只读', isReadonlyAction('') === false);
  ok('恰好叫 get 也不是只读', isReadonlyAction('get') === false);
  ok('前缀表就是 get_/fetch_', READONLY_ACTION_PREFIXES.join(',') === 'get_,fetch_');
}

/* ---------------- 3. 已知缺口的定性说明 ---------------- */
console.log('\n[3] 已知缺口说明');
{
  ok('有已知缺口说明', KNOWN_GAPS.length >= 1);
  ok('提到了 SnowCat 独门动作', KNOWN_GAPS.some((g) => g.includes('SnowCat')));
  // R2 收尾：清单已从真实内核取到 → 「56 项未内置」的说法作废，缺口闭合
  ok('说明了动作层面已无缺口', KNOWN_GAPS.some((g) => g.includes('动作层面已无缺口')));
  ok('说明了清单来源是真实内核', KNOWN_GAPS.some((g) => g.includes('/api/Debug/schemas')));
  ok('说明了清单这个来源', KNOWN_GAPS.some((g) => g.includes('清单')));
  ok('说明了 onebot_call 可以绕过', KNOWN_GAPS.some((g) => g.includes('onebot_call')));
  ok('每条都有实质内容', KNOWN_GAPS.every((g) => g.length > 20));
}

/* ---------------- 4. MCP 工具集 ---------------- */
console.log('\n[4] MCP 工具集');
{
  const toolsMod = await import(pathToFileURL(path.join(DIST, 'mcp-tools.js')).href);
  const tools = toolsMod.buildMcpTools({ userDataDir: () => process.cwd() });
  const byName = new Map(tools.map((t) => [t.name, t]));

  ok('工具总数增加了', tools.length >= 16, `${tools.length} 个`);
  ok('onebot_actions 存在', byName.has('onebot_actions'));
  ok('onebot_query 存在', byName.has('onebot_query'));
  ok('onebot_call 存在', byName.has('onebot_call'));
  ok('onebot_coverage 存在', byName.has('onebot_coverage'));

  ok('onebot_actions 是只读', byName.get('onebot_actions')?.permission === 'readonly');
  ok('onebot_query 是只读', byName.get('onebot_query')?.permission === 'readonly');
  ok('onebot_call 是实例操作', byName.get('onebot_call')?.permission === 'mutating');
  ok('onebot_coverage 是只读', byName.get('onebot_coverage')?.permission === 'readonly');

  ok('onebot_query 要求 botId 与 action',
    (byName.get('onebot_query')?.inputSchema.required ?? []).includes('botId') &&
      (byName.get('onebot_query')?.inputSchema.required ?? []).includes('action'));
  ok('onebot_call 要求 botId 与 action',
    (byName.get('onebot_call')?.inputSchema.required ?? []).includes('botId') &&
      (byName.get('onebot_call')?.inputSchema.required ?? []).includes('action'));

  ok('onebot_query 的描述写明了只接受 get_/fetch_',
    (byName.get('onebot_query')?.description ?? '').includes('get_'));
  ok('onebot_call 的描述写明了可调任意动作',
    (byName.get('onebot_call')?.description ?? '').includes('任意'));
  ok('onebot_coverage 的描述写明了缺口',
    (byName.get('onebot_coverage')?.description ?? '').includes('缺口'));

  // 原有工具不能被弄丢
  for (const n of ['list_bots', 'bot_status', 'bot_log', 'runtime_health', 'list_endpoints',
    'quick_login_list', 'start_bot', 'stop_bot', 'send_message', 'list_conversations',
    'toggle_endpoint', 'delete_endpoint']) {
    ok(`原有工具仍在：${n}`, byName.has(n));
  }

  // 工具名唯一
  ok('工具名唯一', new Set(tools.map((t) => t.name)).size === tools.length);
}

/* ---------------- 5. 内置动作清单覆盖情况 ---------------- */
console.log('\n[5] 内置动作清单');
{
  const dbg = await import(pathToFileURL(path.join(DIST, 'debug-console.js')).href);
  const actions = dbg.ONEBOT_ACTIONS;
  ok('有内置动作', actions.length >= 15, `${actions.length} 个`);
  ok('动作名唯一', new Set(actions.map((a) => a.action)).size === actions.length);
  ok('每个动作都有中文说明', actions.every((a) => a.label && a.label.length > 0));
  ok('每个动作都有字段定义', actions.every((a) => Array.isArray(a.fields)));
  ok('必填字段都有提示', actions.every((a) => a.fields.every((f) => !f.required || f.label)));
  ok('get_ 类动作都算只读', actions.filter((a) => a.action.startsWith('get_')).every((a) => isReadonlyAction(a.action)));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
