/**
 * MCP 授权策略持久化 + 操作审计落盘（R1）。
 *
 * ## 授权模型（裁决硬要求）
 *   只读（状态 / 日志 / 体检）→ **默认开启**
 *   实例操作（启停 / 切端 / 发消息）→ 需要确认
 *   改配置（接入点写 / 对接 / 导入）→ 需要显式授权
 *
 *   实现上拆成两个开关：
 *   - `allowed`  允许的级别集合
 *   - `allowWithConfirm`  允许「操作级」但每次要用户确认
 *   两者独立：既可以「只读 + 改配置显式授权、不确认」，
 *   也可以「只读 + 操作级允许但每次确认」。
 *
 * ## 审计落盘
 *   每一次 AI 调用都记一条：工具名 / 授权级别 / 参数（脱敏）/ 是否放行 /
 *   结果摘要 / 耗时 / 来源（stdio|http）。
 *
 *   审计文件按天切分（`mcp-audit-YYYY-MM-DD.jsonl`），JSONL 格式 —— 一行一条，
 *   追加写不重写，崩溃后也能读到最后一条。
 *
 *   为什么不用数据库：审计是「只追加、只读多」的访问模式，
 *   JSONL 直接 `appendFileSync` 就行，还方便用户自己 `tail -f` 看。
 */
import fs from 'node:fs';
import path from 'node:path';
import { redactArgs, type AuthPolicy, type McpAuditEntry, type ToolPermission } from './mcp-protocol';
import { decryptSecretsInPlace, encryptSecretsInPlace } from './secret-store';

/** 授权配置文件名（放在 userData 下）。 */
export const AUTH_FILE = 'mcp-auth.json';
/** 审计目录名（放在 userData 下）。 */
export const AUDIT_DIR = 'mcp-audit';

/** 审计文件最大字节数：超过就滚动到下一个序号，避免单文件无限长。 */
const AUDIT_MAX_BYTES = 8 * 1024 * 1024;

/** 持久化后的授权配置。 */
export interface StoredAuth {
  allowed: ToolPermission[];
  allowWithConfirm: boolean;
  /** 是否启用 MCP 服务（默认关 —— 这是对外暴露的能力，必须显式开） */
  enabled: boolean;
  /** HTTP 端点的 Bearer token（不生成就用随机） */
  token?: string;
  /** HTTP 端口（仅监听回环） */
  port?: number;
}

/** 默认：服务关、只读开、操作与改配置都关。 */
export function defaultStoredAuth(): StoredAuth {
  return {
    allowed: ['readonly'],
    allowWithConfirm: false,
    enabled: false,
    port: 17570
  };
}

/** 从 StoredAuth 转成协议层用的 AuthPolicy。 */
export function toAuthPolicy(stored: StoredAuth): AuthPolicy {
  return { allowed: stored.allowed, allowWithConfirm: stored.allowWithConfirm };
}

/**
 * 授权管理器：负责持久化 + 审计落盘。
 */
/**
 * 授权配置里的凭据字段路径。
 *
 * 只有 `token`（MCP 端点的 Bearer token）。
 */
const MCP_SECRET_PATHS = ['$.token'];

export class McpAuthStore {
  private readonly userDataDir: string;
  private stored: StoredAuth;

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
    this.stored = this.load();
  }

  private get authPath(): string {
    return path.join(this.userDataDir, AUTH_FILE);
  }

  private load(): StoredAuth {
    try {
      const raw = fs.readFileSync(this.authPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredAuth>;
      // R3 · G-1：解密 token（落盘是 tokenEnc，内存是明文 token）
      const r = decryptSecretsInPlace(parsed, MCP_SECRET_PATHS);
      if (r.failed > 0) {
        // 换了用户 / 机器 → 旧 token 解不开，直接作废，ensureToken 会重新生成
        parsed.token = undefined;
      }
      const d = defaultStoredAuth();
      const allowed = Array.isArray(parsed.allowed)
        ? (parsed.allowed.filter((x) => x === 'readonly' || x === 'mutating' || x === 'config') as ToolPermission[])
        : d.allowed;
      return {
        allowed,
        allowWithConfirm: Boolean(parsed.allowWithConfirm ?? d.allowWithConfirm),
        enabled: Boolean(parsed.enabled ?? d.enabled),
        token: typeof parsed.token === 'string' && parsed.token ? parsed.token : undefined,
        port: Number.isFinite(parsed.port) ? Number(parsed.port) : d.port
      };
    } catch {
      return defaultStoredAuth();
    }
  }

  /** 保存。 */
  save(next: Partial<StoredAuth>): StoredAuth {
    this.stored = { ...this.stored, ...next };
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      // R3 · G-1：写盘前加密 token（深拷贝，内存态保持明文）
      const copy = JSON.parse(JSON.stringify(this.stored)) as StoredAuth;
      encryptSecretsInPlace(copy, MCP_SECRET_PATHS);
      fs.writeFileSync(this.authPath, JSON.stringify(copy, null, 2), 'utf8');
    } catch {
      /* 落盘失败不阻塞运行，内存态仍然生效 */
    }
    return this.stored;
  }

  get(): StoredAuth {
    return { ...this.stored };
  }

  getPolicy(): AuthPolicy {
    return toAuthPolicy(this.stored);
  }

  /** 生成/读取 Bearer token。 */
  ensureToken(): string {
    if (this.stored.token) return this.stored.token;
    // 32 字节随机 → 64 位十六进制
    const token = require('node:crypto').randomBytes(32).toString('hex');
    this.save({ token });
    return token;
  }

  /* ------------------------------ 审计 ------------------------------ */

  private get auditDir(): string {
    return path.join(this.userDataDir, AUDIT_DIR);
  }

  /** 当天的审计文件路径。 */
  auditFileFor(day = new Date()): string {
    const y = day.getFullYear();
    const m = String(day.getMonth() + 1).padStart(2, '0');
    const d = String(day.getDate()).padStart(2, '0');
    return path.join(this.auditDir, `mcp-audit-${y}-${m}-${d}.jsonl`);
  }

  /**
   * 追加一条审计记录。
   *
   * 同步写：审计不能丢。异步写的话进程可能在 flush 前退出。
   * 单条写入失败不抛 —— 审计失败不能把业务操作也带崩。
   */
  appendAudit(entry: McpAuditEntry): void {
    try {
      fs.mkdirSync(this.auditDir, { recursive: true });
      const file = this.auditFileFor(new Date(entry.ts));
      // 滚动：超过上限就换序号文件
      let target = file;
      try {
        const st = fs.statSync(target);
        if (st.size > AUDIT_MAX_BYTES) {
          target = target.replace(/\.jsonl$/, `.${Date.now()}.jsonl`);
        }
      } catch {
        /* 文件不存在，正常 */
      }
      // 二次脱敏：调用方可能忘了脱敏，审计文件是明文落盘的，不能漏凭据
      const safe: McpAuditEntry = { ...entry, args: redactArgs(entry.args ?? {}) };
      fs.appendFileSync(target, `${JSON.stringify(safe)}\n`, 'utf8');
    } catch {
      /* 审计写失败：吞掉，不能影响业务 */
    }
  }

  /**
   * 读取最近的审计记录（给设置页「审计记录」列表用）。
   *
   * 只读当天 + 前一天的文件 —— 更早的翻页需求用日志工具处理。
   */
  recentAudit(limit = 200): McpAuditEntry[] {
    const out: McpAuditEntry[] = [];
    const files = [this.auditFileFor(new Date()), this.auditFileFor(new Date(Date.now() - 86400000))];
    for (const f of files) {
      try {
        const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          try {
            out.push(JSON.parse(line) as McpAuditEntry);
          } catch {
            /* 坏行跳过 */
          }
        }
      } catch {
        /* 文件不存在 */
      }
    }
    return out.reverse().slice(0, limit);
  }

  /** 清空审计（设置页的「清空审计」按钮）。 */
  clearAudit(): number {
    let removed = 0;
    try {
      for (const name of fs.readdirSync(this.auditDir)) {
        if (!/^mcp-audit-.*\.jsonl$/.test(name)) continue;
        const p = path.join(this.auditDir, name);
        try {
          fs.unlinkSync(p);
          removed++;
        } catch {
          /* 跳过被占用的 */
        }
      }
    } catch {
      /* 目录不存在 */
    }
    return removed;
  }
}
