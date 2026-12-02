/**
 * 凭据加密存储（R3 · G-1）。
 *
 * ## 背景
 * 审计发现：WebUI token、OneBot 接入点 token、MCP Bearer token 都以**明文**写在
 * `<userData>` 下的 JSON 里。NapCatQQ-Desktop 的对标实现用 keyring（系统凭据库），
 * 我们此前一直缺这一层。
 *
 * ## 为什么用 Electron safeStorage
 * - Windows 上底层是 **DPAPI**，密文绑定当前用户 —— 别的用户/别的机器解不开。
 * - 不引原生依赖（`keyring` 是 Rust 侧的，Electron 侧有 `safeStorage` 现成的）。
 * - Linux 上可能不可用（需要 libsecret），此时**降级为明文**并给出警告，不阻塞运行。
 *
 * ## 存储约定
 * 同层字段成对出现，二者**不共存**：
 * - `token`      —— 明文（仅内存态 / 老配置）
 * - `tokenEnc`   —— 密文（base64），**落盘用这个**
 *
 * 读盘时把 `tokenEnc` 解密成内存里的 `token`；
 * 写盘时把内存里的 `token` 加密成 `tokenEnc`。
 * 业务代码全程只见明文，不需要改一行。
 *
 * ## 迁移
 * 老配置里只有明文 `token`。迁移 = 加密后写成 `tokenEnc`、删掉明文 `token`。
 * 幂等：已经是 `tokenEnc` 的不动。
 *
 * ## 失败处理
 * - safeStorage 不可用 → 明文落盘 + `getSecretWarnings()` 提示（不静默）。
 * - 密文解不开（换了用户 / 换了机器）→ 该凭据按**空**处理，并提示用户重填，
 *   绝不让一个坏密文导致整个配置加载失败。
 */
import { safeStorage } from 'electron';

/**
 * 加密后端。
 *
 * 默认用 Electron safeStorage（Windows 上是 DPAPI）。
 * **可注入**是为了让纯逻辑能在纯 node 环境下被测试 ——
 * 审计脚本注入一个假后端，测的是**本模块的真实代码路径**，
 * 而不是脚本自己复刻的一份影子实现。
 */
export interface SecretBackend {
  isAvailable(): boolean;
  /** @returns base64 密文；失败返回 null */
  encrypt(plain: string): string | null;
  /** @returns 明文；解不开返回 null */
  decrypt(enc: string): string | null;
}

const electronBackend: SecretBackend = {
  isAvailable: () => {
    try {
      return Boolean(safeStorage?.isEncryptionAvailable());
    } catch {
      return false;
    }
  },
  encrypt: (plain) => {
    try {
      return safeStorage.encryptString(plain).toString('base64');
    } catch {
      return null;
    }
  },
  decrypt: (enc) => {
    try {
      const plain = safeStorage.decryptString(Buffer.from(enc, 'base64'));
      /**
       * 解出**空串**视为失败。
       *
       * 原因：`Buffer.from(乱码, 'base64')` 会静默忽略非法字符，可能得到空 buffer，
       * 于是 `decryptString` 返回 '' 而不是抛异常 —— 看起来像「成功解出空凭据」，
       * 实际上是把用户的 token **悄悄抹掉**。
       *
       * 空凭据不会产生密文（`encryptSecret('')` 直接返回 ''），
       * 所以「有密文却解出空串」一定是解不开，必须按失败处理并提示用户重填。
       */
      return plain || null;
    } catch {
      return null;
    }
  }
};

let backend: SecretBackend = electronBackend;

/** 注入后端（仅测试用；生产不要调用）。 */
export function setSecretBackend(b: SecretBackend): void {
  backend = b;
}

/** 还原为 Electron safeStorage 后端。 */
export function resetSecretBackend(): void {
  backend = electronBackend;
}

/** 密文字段后缀。 */
export const ENC_SUFFIX = 'Enc';

/** 降级原因（safeStorage 不可用时记录，供设置页展示）。 */
let unavailableReason = '';

/** safeStorage 是否可用。 */
export function isSecretStorageAvailable(): boolean {
  try {
    if (!backend.isAvailable()) {
      unavailableReason = unavailableReason || 'safeStorage 不可用';
      return false;
    }
    return true;
  } catch (err) {
    unavailableReason = (err as Error).message;
    return false;
  }
}

/** 取降级原因（空 = 可用）。 */
export function getSecretWarnings(): string[] {
  if (isSecretStorageAvailable()) return [];
  return [
    `系统凭据加密不可用（${unavailableReason || 'safeStorage 不可用'}），` +
      'WebUI token 等凭据将**以明文保存**。换机器或换用户后需要重新填写。'
  ];
}

/**
 * 加密一个字符串。
 *
 * @returns base64 密文；不可用时返回 `null`（调用方应退回明文）。
 */
export function encryptSecret(plain: string): string | null {
  if (!plain) return '';
  if (!isSecretStorageAvailable()) return null;
  try {
    return backend.encrypt(plain);
  } catch (err) {
    unavailableReason = (err as Error).message;
    return null;
  }
}

/**
 * 解密一个字符串。
 *
 * @returns 明文；解密失败（换了用户/机器）返回 `null`。
 */
export function decryptSecret(enc: string): string | null {
  if (!enc) return '';
  if (!isSecretStorageAvailable()) return null;
  try {
    return backend.decrypt(enc);
  } catch {
    // 解不开不是致命错误：调用方按「凭据为空」处理。
    return null;
  }
}

/* --------------------------- JSON 路径处理 --------------------------- */

/**
 * 迷你 JSON 路径语法：`$.a[].b[].c`
 * - `$` 根
 * - `.name` 对象属性
 * - `[]` 该属性的值是数组，要遍历它
 */
export type SecretPath = string;

export interface PathHit {
  /** 命中处的父对象 */
  parent: Record<string, unknown>;
  /** 命中的属性名（明文键名） */
  key: string;
  /** 对应的密文字段名 */
  encKey: string;
  /** 命中的值 */
  value: unknown;
}

/** 路径段。 */
interface PathSeg {
  key: string;
  /** 该属性的值是数组，需要遍历它 */
  arr: boolean;
  /** 根本身就是数组（路径写作 `$[].x`） */
  rootArray?: boolean;
}

/** 解析路径段。`a[]` → 属性 a，其值是数组。 */
function parsePath(p: SecretPath): PathSeg[] {
  let rest = p.replace(/^\$/, '');
  const segs: PathSeg[] = [];
  if (rest.startsWith('[]')) {
    segs.push({ key: '', arr: true, rootArray: true });
    rest = rest.slice(2).replace(/^\./, '');
  }
  for (const raw of rest.split('.').filter(Boolean)) {
    const arr = raw.endsWith('[]');
    segs.push({ key: arr ? raw.slice(0, -2) : raw, arr });
  }
  return segs;
}

/**
 * 找出路径上所有命中的属性。
 *
 * 只命中「值为字符串」的属性（凭据都是字符串）。
 */
export function findSecretSlots(root: unknown, p: SecretPath): PathHit[] {
  const chain = parsePath(p);
  const hits: PathHit[] = [];

  const collect = (node: unknown, idx: number): void => {
    if (idx >= chain.length) return;
    const seg = chain[idx];
    if (!node || typeof node !== 'object') return;

    if (seg.rootArray) {
      if (!Array.isArray(node)) return;
      for (const item of node) collect(item, idx + 1);
      return;
    }

    const obj = node as Record<string, unknown>;
    if (!(seg.key in obj)) return;

    if (seg.arr) {
      const arr = obj[seg.key];
      if (!Array.isArray(arr)) return;
      for (const item of arr) collect(item, idx + 1);
      return;
    }

    if (idx === chain.length - 1) {
      const value = obj[seg.key];
      if (typeof value === 'string') {
        hits.push({ parent: obj, key: seg.key, encKey: seg.key + ENC_SUFFIX, value });
      }
      return;
    }
    collect(obj[seg.key], idx + 1);
  };

  collect(root, 0);
  return hits;
}

/* --------------------------- 加解密应用层 --------------------------- */

/**
 * 把内存态里的明文 `token` 换成落盘用的 `tokenEnc`。
 *
 * **就地修改**传入的对象（调用方通常直接 JSON.stringify 它）。
 *
 * @returns 实际加密的字段数；safeStorage 不可用时返回 0（保持明文）。
 */
export function encryptSecretsInPlace(root: unknown, paths: SecretPath[]): number {
  if (!isSecretStorageAvailable()) return 0;
  let count = 0;
  for (const p of paths) {
    for (const hit of findSecretSlots(root, p)) {
      const plain = hit.value as string;
      if (!plain) continue;
      const enc = encryptSecret(plain);
      if (enc === null) continue;
      hit.parent[`${hit.key}${ENC_SUFFIX}`] = enc;
      delete hit.parent[hit.key];
      count++;
    }
  }
  return count;
}

/**
 * 把落盘态里的 `tokenEnc` 换回内存态的明文 `token`。
 *
 * **就地修改**。解密失败的字段保持「无凭据」状态并记录到 `failed`。
 *
 * @returns { decrypted, failed } 成功与失败的字段数
 */
export function decryptSecretsInPlace(root: unknown, paths: SecretPath[]): { decrypted: number; failed: number } {
  let decrypted = 0;
  let failed = 0;
  for (const p of paths) {
    const chain = parsePath(p);
    const last = chain[chain.length - 1];
    if (!last) continue;
    const encSeg: PathSeg = { key: last.key + ENC_SUFFIX, arr: last.arr };

    const collect = (node: unknown, idx: number): void => {
      if (idx >= chain.length) return;
      const isLast = idx === chain.length - 1;
      const seg: PathSeg = isLast ? encSeg : chain[idx];
      if (!node || typeof node !== 'object') return;

      if (seg.rootArray) {
        if (!Array.isArray(node)) return;
        for (const item of node) collect(item, idx + 1);
        return;
      }

      const obj = node as Record<string, unknown>;
      if (!(seg.key in obj)) return;

      if (seg.arr) {
        const arr = obj[seg.key];
        if (!Array.isArray(arr)) return;
        for (const item of arr) collect(item, idx + 1);
        return;
      }

      if (isLast) {
        const enc = obj[seg.key];
        if (typeof enc !== 'string') return;
        const plain = decryptSecret(enc);
        if (plain === null) {
          // 解不开（换了用户 / 换了机器）：清掉坏密文，凭据按空处理。
          // 不抛 —— 一个坏密文不该让整个配置加载失败。
          delete obj[seg.key];
          failed++;
          return;
        }
        obj[last.key] = plain;
        delete obj[seg.key];
        decrypted++;
        return;
      }
      collect(obj[seg.key], idx + 1);
    };

    collect(root, 0);
  }
  return { decrypted, failed };
}

/**
 * 迁移判定：这个对象里还有**明文**凭据需要加密。
 *
 * 空串不算 —— 空凭据没有需要保护的东西，
 * 而且把它算进去会让「已迁移」的文件永远显示为「待迁移」，迁移就停不下来了。
 */
export function hasPlainSecrets(root: unknown, paths: SecretPath[]): boolean {
  return paths.some((p) => findSecretSlots(root, p).some((hit) => Boolean(hit.value)));
}

/**
 * 统计「已加密」的凭据字段数。
 *
 * 与 `hasPlainSecrets` 配对，用来在设置页展示
 * 「哪些文件的凭据已经加密、哪些还是明文」。
 */
export function countEncryptedSecrets(root: unknown, paths: SecretPath[]): number {
  let n = 0;
  for (const p of paths) {
    const chain = parsePath(p);
    const last = chain[chain.length - 1];
    if (!last) continue;
    const encChain: PathSeg[] = chain.map((s) => ({ ...s }));
    encChain[encChain.length - 1] = { ...last, key: last.key + ENC_SUFFIX };
    n += findSecretSlots(root, encChainToPath(encChain)).length;
  }
  return n;
}

/** 把路径段还原成字符串（仅用于内部再解析）。 */
function encChainToPath(chain: PathSeg[]): SecretPath {
  let out = '$';
  for (const seg of chain) {
    out += `.${seg.key}${seg.arr ? '[]' : ''}`;
  }
  return out;
}
