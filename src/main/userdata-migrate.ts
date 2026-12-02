/**
 * 用户数据目录迁移（R0 产品改名）。
 *
 * ## 为什么必须做
 *   Electron 的 userData 路径 = `<appData>/<package.json 的 name>`。
 *   产品从 `napcat-base` 改名为 `snowcatqq-desktop` 之后，路径会变成
 *   `%APPDATA%\snowcatqq-desktop\` —— **旧目录不再被读取**，
 *   用户会看到「Bot 档案、远端档案、接入点、框架实例全没了」。
 *
 * ## 策略：复制而不是搬移
 *   搬移（rename）看着干净，但一旦中途被打断（磁盘满 / 进程被杀），
 *   用户就是**配置全没**。复制失败也只是新目录不完整，旧目录还在 —— 可以重来。
 *   代价是磁盘多占一份（配置目录只有几百 KB，可以接受）。
 *   旧目录保留不动，用户确认新版本一切正常后可以自己删。
 *
 * ## 幂等
 *   新目录已存在 → 什么都不做（避免覆盖用户在新目录里已经改过的配置）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { logInfo, logWarn } from './log-tail';

/** 旧目录名（改名前的 package.json name）。 */
const LEGACY_DIR_NAME = 'napcat-base';

/** 新目录名（改名后的 package.json name）。 */
const CURRENT_DIR_NAME = 'snowcatqq-desktop';

export interface UserDataMigrationResult {
  /** 最终使用的 userData 路径 */
  userData: string;
  /** 是否发生了迁移 */
  migrated: boolean;
  /** 迁移说明（给日志看） */
  detail: string;
}

/**
 * 确保 userData 指向新目录，并在需要时把旧目录复制过去。
 *
 * 必须在**任何 `app.getPath('userData')` 被真正用来读文件之前**调用。
 */
export function ensureUserDataDir(): UserDataMigrationResult {
  const appData = app.getPath('appData');
  const legacyDir = path.join(appData, LEGACY_DIR_NAME);
  const currentDir = path.join(appData, CURRENT_DIR_NAME);

  // 显式设置，不依赖 package.json name 的推导结果 —— 以后再改名也不会被动漂移
  app.setPath('userData', currentDir);

  const legacyExists = fs.existsSync(legacyDir);
  const currentExists = fs.existsSync(currentDir);

  if (!legacyExists) {
    return {
      userData: currentDir,
      migrated: false,
      detail: legacyExists ? '' : `没有旧目录（${legacyDir}），直接使用新目录`
    };
  }
  if (currentExists) {
    // 新目录已有内容 → 绝不覆盖（用户可能已经在新目录里改过配置）
    return {
      userData: currentDir,
      migrated: false,
      detail: '新目录已存在，保留旧目录不动'
    };
  }

  try {
    fs.mkdirSync(path.dirname(currentDir), { recursive: true });
    fs.cpSync(legacyDir, currentDir, {
      recursive: true,
      force: false,
      errorOnExist: false,
      // 复制过程中个别文件被占用（如日志）不该让整个迁移失败
      filter: (src) => {
        try {
          fs.accessSync(src, fs.constants.R_OK);
          return true;
        } catch {
          return false;
        }
      }
    });
    logInfo(`用户数据已迁移到新目录：${currentDir}（旧目录保留作备份：${legacyDir}）`);
    return {
      userData: currentDir,
      migrated: true,
      detail: `已从 ${legacyDir} 复制到 ${currentDir}（旧目录保留）`
    };
  } catch (err) {
    // 迁移失败**不阻塞启动** —— 退回旧目录，用户的数据还在
    logWarn(`用户数据迁移失败，改用旧目录（数据未丢失）：${(err as Error).message}`);
    app.setPath('userData', legacyDir);
    return {
      userData: legacyDir,
      migrated: false,
      detail: `迁移失败，已回退到旧目录：${(err as Error).message}`
    };
  }
}
