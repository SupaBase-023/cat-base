/**
 * 生成 SnowCat 动作基线清单。
 *
 * ## 数据来源（两个都要）
 * 1. **真机探测**：`GET /api/Debug/schemas` → 内核实际支持的动作名 + schema
 *    （release/snowcat-schemas-live.json，由真机脚本写出）
 * 2. **源码提取**：`packages/snowcat-onebot/action/router.ts` 的 `ActionName` 常量
 *    —— 内核**对外暴露**的动作名（schemas 返回的就是这些）
 *
 * 两个来源可能不一致（内核版本比源码新，或反之）→ 取**并集**，并记录差集。
 *
 * ## 为什么要有基线
 * 覆盖度报告需要「内核支持哪些」的参照。运行时探测要内核起着才有结果，
 * 基线让**内核没起时也知道缺哪些**。
 *
 * ## 分类
 * - `v11`      —— OneBot v11 标准动作
 * - `snowcat`  —— SnowCat 独门（`nc_` 前缀，或不在 v11 白名单里）
 *
 * 用法：node scripts/gen-snowcat-actions.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIVE = path.join(ROOT, 'release', 'snowcat-schemas-live.json');
const SRC = 'Q:\\机器人\\bot\\SnowCat\\packages\\snowcat-onebot\\action\\router.ts';
const OUT = path.join(ROOT, 'src', 'main', 'snowcat-actions.json');

/**
 * OneBot v11 标准动作白名单。
 *
 * 来源：OneBot v11 规范的动作名 + NapCat/GoCQ 的通用实现。
 * 白名单外的动作一律算作「独门」。
 */
const V11_ACTIONS = new Set([
  'get_login_info', 'get_status', 'get_version_info', 'get_friend_list', 'get_group_list',
  'get_group_member_list', 'get_group_member_info', 'get_stranger_info', 'get_group_info',
  'get_msg', 'get_forward_msg', 'get_group_msg_history', 'get_friend_msg_history',
  'get_markdown_msg', 'get_essence_msg_list', 'get_essence_msg', 'get_group_system_msg',
  'send_msg', 'send_private_msg', 'send_group_msg', 'send_group_forward_msg',
  'send_private_forward_msg', 'send_forward_msg', 'forward_friend_single_msg',
  'forward_group_single_msg', 'delete_msg', 'delete_forward_msg', 'set_msg_emoji_like',
  'send_like', 'get_group_robot_list', 'get_group_ignore_add_request',
  'set_group_add_request', 'set_friend_add_request', 'set_group_card', 'set_group_name',
  'set_group_leave', 'set_group_special_title', 'set_group_admin', 'set_group_ban',
  'set_group_whole_ban', 'set_group_kick', 'set_group_anonymous_ban',
  'set_group_whole_ban', 'set_group_remark', 'set_group_member_invite_policy',
  'set_group_member_permissions', 'set_group_new_member_history_visibility',
  'get_cookies', 'get_csrf_token', 'get_credentials', 'get_record', 'get_image',
  'can_send_image', 'can_send_record', 'get_group_info_ex', 'get_group_detail_info',
  'get_group_share_link', 'get_group_at_all_remain', 'get_group_honor_info',
  'get_group_system_msg', 'get_essence_msg_list', 'get_msg_emoji_likes',
  'send_group_ark_share', 'send_ark_share', 'set_qq_profile', 'get_online_clients',
  'send_group_sign', 'get_group_signed_list', 'delete_friend', 'delete_unidirectional_friend',
  'set_friend_remark', 'get_unidirectional_friend_list', 'get_friends_with_category',
  'upload_group_file', 'upload_private_file', 'get_group_file_url', 'get_private_file_url',
  'get_group_root_files', 'get_group_files_by_folder', 'get_group_file_system_info',
  'upload_private_file', 'delete_group_file', 'create_group_file_folder',
  'delete_group_folder', 'move_group_file', 'rename_group_file', 'trans_group_file',
  'get_group_ignored_notifies', 'set_group_sign', 'get_custom_face', 'fetch_custom_face',
  'set_custom_face_desc', 'get_recent_contact', 'get_group_info', 'get_friend_dress',
  'fetch_sys_faces', 'fetch_ptt_text', 'ocr_image', 'get_group_msg_history',
  'get_msg', 'get_forward_msg', 'delete_msg', 'send_msg', 'send_private_msg',
  'send_group_msg', 'send_like', 'get_login_info', 'get_status', 'get_version_info',
  'get_friend_list', 'get_group_list', 'get_group_member_list', 'get_stranger_info',
  'get_group_info', 'get_cookies', 'get_csrf_token', 'get_record', 'get_image',
  'set_group_card', 'set_group_name', 'set_group_leave', 'set_group_admin',
  'set_group_ban', 'set_group_kick', 'set_group_remark', 'set_friend_add_request',
  'set_group_add_request', 'get_msg_emoji_likes', 'set_msg_emoji_like',
  'get_essence_msg_list', 'get_group_system_msg', 'get_group_at_all_remain',
  'get_group_robot_list', 'get_group_honor_info', 'get_friend_msg_history',
  'get_group_msg_history', 'send_group_forward_msg', 'send_private_forward_msg',
  'get_online_clients', 'set_qq_profile', 'get_custom_face', 'fetch_custom_face',
  'set_custom_face_desc', 'get_recent_contact', 'get_group_share_link',
  'get_group_detail_info', 'get_group_info_ex', 'send_group_sign', 'get_group_signed_list',
  'get_group_ignored_notifies', 'delete_friend', 'set_friend_remark',
  'get_unidirectional_friend_list', 'get_friends_with_category', 'forward_friend_single_msg',
  'forward_group_single_msg', 'set_group_member_invite_policy',
  'set_group_member_permissions', 'set_group_new_member_history_visibility',
  'get_group_ignore_add_request', 'get_group_robot_list', 'can_send_image',
  'can_send_record', 'fetch_sys_faces', 'get_friend_dress', 'get_group_robot_list',
  'delete_unidirectional_friend', 'send_forward_msg', 'get_group_msg_history',
  'get_forward_msg', 'get_msg', 'get_login_info', 'get_status', 'get_version_info',
  'get_friend_list', 'get_group_list', 'get_group_member_list', 'get_group_member_info',
  'get_stranger_info', 'get_group_info', 'get_cookies', 'get_csrf_token',
  'get_credentials', 'get_record', 'get_image', 'set_group_card', 'set_group_name',
  'set_group_leave', 'set_group_special_title', 'set_group_admin', 'set_group_ban',
  'set_group_whole_ban', 'set_group_anonymous_ban', 'set_group_kick', 'set_group_remark',
  'set_friend_add_request', 'set_group_add_request', 'send_msg', 'send_private_msg',
  'send_group_msg', 'send_like', 'delete_msg', 'send_group_ark_share', 'send_ark_share',
  'get_markdown_msg', 'get_essence_msg', 'delete_forward_msg', 'set_qq_profile',
  'get_group_at_all_remain', 'get_group_system_msg', 'get_friend_msg_history'
]);

/* ---------- 源码提取 ---------- */
/**
 * 动作名的合法性判据 —— **必须与产品代码（onebot-coverage.ts）一致**。
 * 真实内核的 schemas 返回里混着 `.ocr_image`、`ArkSharePeer` 这类内部名，
 * 收进来会让覆盖报告出现假缺口。
 */
const ACTION_NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;

function extractFromSource() {
  if (!fs.existsSync(SRC)) return [];
  const text = fs.readFileSync(SRC, 'utf8');
  const start = text.indexOf('export const ActionName = {');
  if (start < 0) return [];
  const block = text.slice(start, start + 20000);
  const names = [...block.matchAll(/['"]?([A-Za-z0-9_]+)['"]?\s*:\s*['"]([a-z][a-z0-9_]*)['"]/g)].map((m) => m[2]);
  return [...new Set(names)].filter((n) => ACTION_NAME_RE.test(n));
}

/* ---------- 真机探测结果 ---------- */
function loadLive() {
  if (!fs.existsSync(LIVE)) return null;
  try {
    return JSON.parse(fs.readFileSync(LIVE, 'utf8'));
  } catch {
    return null;
  }
}

const fromSource = extractFromSource();
const live = loadLive();
/** 真机探测**已经过产品解析器过滤（只留合法动作名）。 */
const fromLive = live?.names ?? [];

console.log('\n=== 生成 SnowCat 动作基线 ===\n');
console.log(`  源码 ActionName   : ${fromSource.length} 个（已过滤非法名）`);
console.log(`  真机 /api/Debug   : ${fromLive.length} 个${live ? '' : '（还没探测 —— 先跑 real-p2-27 脚本）'}`);

/**
 * 基线以**真机**为准。
 *
 * 理由：覆盖度报告要回答的是「**这个内核**支持哪些」——
 * 真机探测是当前内核的权威答案；源码可能比内核新（或旧）。
 * 源码独有的那些记在 `sourceOnlyActions` 里，作为「本仓库对应的内核版本有、
 * 但当前内核未实现」的提示，不混进基线（混进去就成了假缺口）。
 */
const all = [...new Set(fromLive.length > 0 ? fromLive : fromSource)].sort();
const onlyLive = fromLive.filter((n) => !fromSource.includes(n));
const onlySource = fromSource.filter((n) => !fromLive.includes(n));
if (onlyLive.length) console.log(`  只有真机有：${onlyLive.join(', ')}`);
if (onlySource.length) console.log(`  只有源码有（当前内核未实现）：${onlySource.join(', ')}`);

const v11 = all.filter((n) => V11_ACTIONS.has(n));
const snowcat = all.filter((n) => !V11_ACTIONS.has(n));
const ncPrefixed = snowcat.filter((n) => n.startsWith('nc_'));

console.log(`  基线 ${all.length} 个：v11 ${v11.length} / 独门 ${snowcat.length}（其中 nc_ 前缀 ${ncPrefixed.length}）`);

const payload = {
  generatedAt: new Date().toISOString(),
  /**
   * 基线来源：
   * - live  ：真机 `GET /api/Debug/schemas`（经产品解析器过滤）—— **权威**
   * - source：`packages/snowcat-onebot/action/router.ts` → ActionName —— 参照
   */
  baselineSource: fromLive.length > 0 ? 'live' : 'source',
  sources: {
    source: 'packages/snowcat-onebot/action/router.ts → ActionName',
    live: live ? `GET /api/Debug/schemas @${live.at}` : '(未探测)',
    liveCount: fromLive.length,
    sourceCount: fromSource.length,
    onlyLive,
    /** 源码有、但当前内核未实现（不算缺口，算版本差异） */
    onlySource
  },
  counts: { total: all.length, v11: v11.length, snowcat: snowcat.length, ncPrefixed: ncPrefixed.length },
  actions: all,
  v11Actions: v11,
  snowcatActions: snowcat
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(payload, null, 2), 'utf8');
console.log(`\n  已写入 ${path.relative(ROOT, OUT)}`);
console.log('');
