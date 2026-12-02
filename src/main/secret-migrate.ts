/**
 * 凭据迁移（R3 · G-1）。
 *
 * ## 做什么
 * 老配置里凭据是**明文**（`token: "abc"`）。迁移把它们加密后写成
 * `tokenEnc: "<base64>"`，并删掉明文 `token`。
 *
 * ## 什么时候跑
 * 应用启动时（在各模块 init 之前），一次性扫描 `<userData>` 下的凭据文件。
 *
 * ## 幂等
 * 已经迁移过的文件里没有明文 `token`，扫不到东西就直接跳过。
 * 中途失败也不会留下半成品 —— 每个文件要么整体迁移成功，要么保持原样。
 *
 * ## 安全性
 * - 迁移前会**先备份**原文件（`.bak-<时间戳>`），万一 safeStorage 之后出问题还能回退。
 * - safeStorage 不可用时**不迁移**（保持明文），并在设置页提示。
 * - 密文解不开（换了用户 / 机器）由各模块按「凭据为空」处理，不会让加载失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { encryptSecretsInPlace, hasPlainSecrets, isSecretStorageAvailable } from './secret-store';
import { SECRET_FILES } from './secret-fields';
import { logInfo, logWarn } from './log-tail';

export interface SecretMigrationResult {
  /** 迁移过的文件 */
  migrated: string[];
  /** 明文凭据字段总数 */
  fields: number;
  /** safeStorage 不可用（未迁移） */
  skipped?: string;
}

/**
 * 迁移所有凭据文件。
 *
 * @param userDataDir 用户数据目录
 */
export function migrateSecrets(userDataDir: string): SecretMigrationResult {
  const result: SecretMigrationResult = { migrated: [], fields: 0 };

  if (!isSecretStorageAvailable()) {
    result.skipped = '系统凭据加密不可用，本次未迁移（凭据仍为明文）';
    logWarn('系统凭据加密不可用，WebUI token 等凭据仍以明文保存');
    return result;
  }

  for (const spec of SECRET_FILES) {
    const file = path.join(userDataDir, spec.file);
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      continue; // 文件不存在 → 没有需要迁移的
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      logWarn(`${spec.file} 不是合法 JSON，跳过凭据迁移`);
      continue;
    }

    if (!hasPlainSecrets(parsed, spec.paths)) continue; // 已迁移过 → 幂等跳过

    // 迁移前备份
    try {
      const backup = `${file}.bak-${stamp()}`;
      fs.copyFileSync(file, backup);
    } catch (err) {
      logWarn(`备份 ${spec.file} 失败：${(err as Error).message}`);
      continue;
    }

    const count = encryptSecretsInPlace(parsed, spec.paths);
    if (count === 0) continue;

    try {
      fs.writeFileSync(file, JSON.stringify(parsed, null, 2), 'utf8');
    } catch (err) {
      logWarn(`写回 ${spec.file} 失败：${(err as Error).message}`);
      continue;
    }

    result.migrated.push(spec.file);
    result.fields += count;
    logInfo(`已加密 ${spec.file} 里的 ${count} 个凭据字段`);
  }

  if (result.migrated.length > 0) {
    logInfo(`凭据迁移完成：${result.fields} 个字段已加密`);
  }
  return result;
}

/** 时间戳（文件名安全）。 */
function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
