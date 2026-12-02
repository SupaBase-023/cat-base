/**
 * G-1 凭据加密审计脚本。
 *
 * ## 关键：测的是真模块，不是复刻品
 * `src/main/secret-store.ts` 的加解密后端**可注入**（`setSecretBackend`），
 * 这里注入一个假后端（base64 + 固定前缀），然后 import **真正的 dist 产物**来测。
 * 这样纯 node 环境也能跑，而测的仍是生产代码路径。
 *
 * 真正绑 DPAPI 的那部分由 `real-p2-18-secret-check.mjs` 在真机 Electron 上验。
 *
 * 测什么：
 *   1. 路径解析：根数组 / 中间数组 / 末段数组 / 多层嵌套
 *   2. 加密：明文 → 密文字段，明文被删，密文不含明文
 *   3. 解密：密文 → 明文字段，密文被删
 *   4. 往返一致 + 幂等
 *   5. 坏密文：解不开 → 凭据按空处理，**不抛**
 *   6. 迁移：明文配置 → 迁移后文件里没有明文
 *   7. 导出脱敏：`tokenEnc` 也必须被清空（否则密文会进配置包）
 *   8. 边界：空 token、非字符串 token、缺字段、类型不符、null 根
 *
 * 用法：node scripts/audit-p2-18-secret.mjs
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

console.log('\n=== G-1 凭据加密审计 ===\n');

/* ---------------- 载入真模块 + 注入假后端 ---------------- */
const secret = await import(pathToFileURL(path.join(DIST, 'secret-store.js')).href);

/** 假后端：base64 + 固定前缀，可解；乱串解不开。 */
secret.setSecretBackend({
  isAvailable: () => true,
  encrypt: (plain) => (plain ? `enc(${Buffer.from(plain, 'utf8').toString('base64')})` : ''),
  decrypt: (enc) => {
    if (!enc) return '';
    if (!enc.startsWith('enc(') || !enc.endsWith(')')) return null;
    try {
      return Buffer.from(enc.slice(4, -1), 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
});

const {
  findSecretSlots,
  encryptSecretsInPlace,
  decryptSecretsInPlace,
  hasPlainSecrets,
  isSecretStorageAvailable,
  getSecretWarnings,
  ENC_SUFFIX
} = secret;

/* ---------------- 1. 路径解析 ---------------- */
console.log('[1] 路径解析');
{
  const obj = {
    bots: [
      { id: 'a', token: 'T1', connect: { websocketClients: [{ token: 'C1' }], websocketServers: [{ token: 'S1' }] } },
      { id: 'b', token: 'T2', connect: { websocketClients: [{ token: 'C2' }], websocketServers: [] } }
    ]
  };
  ok('根对象 + 数组 + 末段属性 → 命中 2', findSecretSlots(obj, '$.bots[].token').length === 2);
  ok('多层嵌套 + 中间数组 → 命中 2', findSecretSlots(obj, '$.bots[].connect.websocketClients[].token').length === 2);
  ok('末段数组 → 命中 1', findSecretSlots(obj, '$.bots[].connect.websocketServers[].token').length === 1);
  ok('根就是数组 → 命中 2', findSecretSlots([{ token: 'X' }, { token: 'Y' }], '$[].token').length === 2);
  ok('路径不存在 → 命中 0', findSecretSlots(obj, '$.missing[].token').length === 0);
  ok('current.token 形态 → 命中 1', findSecretSlots({ items: [{ current: { token: 'T' } }] }, '$.items[].current.token').length === 1);
  ok('mcp-auth 形态 $.token → 命中 1', findSecretSlots({ token: 'T', enabled: true }, '$.token').length === 1);
}

/* ---------------- 2. 加密 ---------------- */
console.log('\n[2] 加密');
{
  const obj = {
    bots: [
      { id: 'a', token: 'SECRET1', connect: { websocketClients: [{ token: 'SECRET2' }] } },
      { id: 'b', token: '' }
    ]
  };
  const paths = ['$.bots[].token', '$.bots[].connect.websocketClients[].token'];
  const n = encryptSecretsInPlace(obj, paths);
  ok('加密字段数 = 2（空串不加密）', n === 2, `实际 ${n}`);
  ok('明文 token 已被删除', obj.bots[0].token === undefined);
  ok('密文字段已生成', typeof obj.bots[0][`token${ENC_SUFFIX}`] === 'string');
  ok('密文不含明文', !JSON.stringify(obj).includes('SECRET1'));
  ok('嵌套字段也加密了', typeof obj.bots[0].connect.websocketClients[0][`token${ENC_SUFFIX}`] === 'string');
  ok('空 token 保持原样', obj.bots[1].token === '');
  ok('非凭据字段不受影响', obj.bots[0].id === 'a');
  ok('明文 token 不再是凭据槽位', hasPlainSecrets(obj, paths) === false);
}

/* ---------------- 3. 解密 ---------------- */
console.log('\n[3] 解密');
{
  // 用真模块生成密文（不要手写 base64 —— 手写容易错）
  const obj = {
    bots: [
      {
        id: 'a',
        tokenEnc: secret.encryptSecret('SECRET1'),
        connect: { websocketClients: [{ tokenEnc: secret.encryptSecret('SECRET2') }] }
      }
    ]
  };
  const paths = ['$.bots[].token', '$.bots[].connect.websocketClients[].token'];
  const r = decryptSecretsInPlace(obj, paths);
  ok('解密成功 2 个', r.decrypted === 2, `实际 ${r.decrypted}`);
  ok('明文恢复', obj.bots[0].token === 'SECRET1', String(obj.bots[0].token));
  ok('密文字段被删除', obj.bots[0].tokenEnc === undefined);
  ok('嵌套明文恢复', obj.bots[0].connect.websocketClients[0].token === 'SECRET2');
  ok('无失败', r.failed === 0);
}

/* ---------------- 4. 往返一致 + 幂等 ---------------- */
console.log('\n[4] 往返一致与幂等');
{
  const paths = ['$.bots[].token'];
  const original = { bots: [{ token: 'ROUND', other: 'keep' }] };
  const snap = JSON.parse(JSON.stringify(original));
  encryptSecretsInPlace(original, paths);
  decryptSecretsInPlace(original, paths);
  // 深比较：解密会把 token 键挪到对象末尾（密文键名不同，无法原地替换），
  // JSON 字符串顺序会变，但语义必须完全一致。
  ok(
    '加解密往返后内容一致',
    original.bots[0].token === snap.bots[0].token && original.bots[0].other === snap.bots[0].other,
    JSON.stringify(original)
  );
  ok('往返后键数量不变', Object.keys(original.bots[0]).length === Object.keys(snap.bots[0]).length);
  const again = encryptSecretsInPlace(original, paths);
  ok('再次加密仍只改一个字段', again === 1, `实际 ${again}`);
  ok('加密后无明文待处理', hasPlainSecrets(original, paths) === false);
}

/* ---------------- 5. 坏密文 ---------------- */
console.log('\n[5] 坏密文（换了用户 / 机器）');
{
  const obj = { bots: [{ id: 'a', tokenEnc: '乱码不是密文', name: 'x' }] };
  let threw = false;
  let r = null;
  try {
    r = decryptSecretsInPlace(obj, ['$.bots[].token']);
  } catch {
    threw = true;
  }
  ok('不抛异常（配置加载不失败）', threw === false);
  ok('解不开记为 failed', r?.failed === 1, `实际 ${r?.failed}`);
  ok('坏密文被清掉', obj.bots[0].tokenEnc === undefined);
  ok('其他字段完好', obj.bots[0].id === 'a' && obj.bots[0].name === 'x');
  ok('凭据按空处理', obj.bots[0].token === undefined);
}

/* ---------------- 6. 降级（safeStorage 不可用） ---------------- */
console.log('\n[6] 降级：safeStorage 不可用');
{
  secret.setSecretBackend({
    isAvailable: () => false,
    encrypt: () => null,
    decrypt: () => null
  });
  ok('isSecretStorageAvailable 返回 false', isSecretStorageAvailable() === false);
  const warns = getSecretWarnings();
  ok('有降级提示', warns.length > 0 && warns[0].includes('明文'));
  const obj = { bots: [{ token: 'KEEPME' }] };
  const n = encryptSecretsInPlace(obj, ['$.bots[].token']);
  ok('不可用时不加密（保持明文，不丢凭据）', n === 0 && obj.bots[0].token === 'KEEPME');
  secret.setSecretBackend({
    isAvailable: () => true,
    encrypt: (p) => `enc(${Buffer.from(p, 'utf8').toString('base64')})`,
    decrypt: (e) => (e?.startsWith('enc(') ? Buffer.from(e.slice(4, -1), 'base64').toString('utf8') : null)
  });
  ok('恢复可用后无警告', getSecretWarnings().length === 0);
}

/* ---------------- 7. 迁移 ---------------- */
console.log('\n[7] 迁移（明文配置 → 密文）');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-secret-'));
  const botsFile = path.join(dir, 'bots.json');
  fs.writeFileSync(
    botsFile,
    JSON.stringify({ version: 1, bots: [{ id: 'a', token: 'PLAINTEXT', connect: { websocketClients: [{ token: 'PLAIN2' }] } }] }, null, 2),
    'utf8'
  );
  const raw = JSON.parse(fs.readFileSync(botsFile, 'utf8'));
  const paths = ['$.bots[].token', '$.bots[].connect.websocketClients[].token'];
  ok('迁移前能检出明文凭据', hasPlainSecrets(raw, paths) === true);
  const n = encryptSecretsInPlace(raw, paths);
  fs.writeFileSync(botsFile, JSON.stringify(raw, null, 2), 'utf8');
  const after = fs.readFileSync(botsFile, 'utf8');
  ok('迁移写回成功', n === 2, `实际 ${n}`);
  ok('文件里不再有明文', !after.includes('PLAINTEXT') && !after.includes('PLAIN2'));
  ok('文件里有密文字段', after.includes('tokenEnc'));

  // 幂等：再跑一次迁移应无变化
  const raw2 = JSON.parse(fs.readFileSync(botsFile, 'utf8'));
  ok('迁移是幂等的（第二次无事可做）', hasPlainSecrets(raw2, paths) === false);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------------- 8. 导出脱敏 ---------------- */
console.log('\n[8] 导出脱敏（tokenEnc 也必须清空）');
{
  const bundle = await import(pathToFileURL(path.join(DIST, 'config-bundle.js')).href);
  const isSecretField = bundle.isSecretField;
  ok('config-bundle 可加载', typeof isSecretField === 'function');
  ok('token 判定为机密', isSecretField('token') === true);
  ok('tokenEnc 判定为机密（否则密文会进配置包）', isSecretField('tokenEnc') === true);
  ok('password 判定为机密', isSecretField('password') === true);
  ok('passphrase 判定为机密', isSecretField('passphrase') === true);
  ok('secret 判定为机密', isSecretField('secret') === true);
  ok('非机密字段不误判：id', isSecretField('id') === false);
  ok('非机密字段不误判：name', isSecretField('name') === false);
  ok('非机密字段不误判：credentialKey（键名不是凭据）', isSecretField('credentialKey') === false);
  ok('非机密字段不误判：privateKeyPath（路径不是密钥）', isSecretField('privateKeyPath') === false);

  // 真跑一次脱敏
  const redacted = [];
  const out = bundle.redactSecrets(
    { bots: [{ token: 'x', tokenEnc: 'y', name: 'n' }] },
    'root',
    redacted
  );
  // redactSecrets 的语义是**直接不写这个键**（不是置空串）——
  // 导入后该字段不存在，等价于「凭据为空」。
  ok('脱敏后 token 键被移除', out.bots[0].token === undefined, JSON.stringify(out.bots[0]));
  ok('脱敏后 tokenEnc 键被移除', out.bots[0].tokenEnc === undefined, JSON.stringify(out.bots[0]));
  ok('脱敏保留非机密字段', out.bots[0].name === 'n');
  ok('脱敏记录了 2 个字段', redacted.length === 2, `实际 ${redacted.length}`);
  ok('脱敏后不含任何凭据字样', !JSON.stringify(out).includes('x') && !JSON.stringify(out).includes('y'));
}

/* ---------------- 9. 边界 ---------------- */
console.log('\n[9] 边界');
{
  const paths = ['$.bots[].token'];
  const obj = { bots: [{ token: 123 }, { token: null }, {}, { token: 'ok' }] };
  const n = encryptSecretsInPlace(obj, paths);
  ok('非字符串值被跳过', n === 1, `实际 ${n}`);
  ok('数字 token 未被动过', obj.bots[0].token === 123);
  ok('null token 未被动过', obj.bots[1].token === null);
  ok('空数组安全', encryptSecretsInPlace({ bots: [] }, paths) === 0);
  ok('类型不符时安全跳过', encryptSecretsInPlace({ bots: {} }, paths) === 0);
  ok('null 根安全', encryptSecretsInPlace(null, paths) === 0);
  ok('缺字段安全', encryptSecretsInPlace({ bots: [{}] }, paths) === 0);
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
