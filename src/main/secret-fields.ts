/**
 * 各落盘文件里的**凭据字段位置**清单。
 *
 * ## 为什么集中在这里
 * 凭据散落在多个模块各自的 JSON 里。加解密必须**全对全错**：
 * 漏一个字段 = 明文继续落盘；多一个字段 = 加密了不该加密的东西（比如路径、描述）。
 *
 * 集中声明的好处：
 * 1. 一眼能看出「到底哪些是凭据」
 * 2. 迁移、加解密、导出脱敏三处共用同一份定义，不会走偏
 * 3. 新增凭据字段时只改这里一处
 *
 * ## 路径语法
 * `$.a[].b[].c` —— `[]` 表示该属性的值是数组，要遍历它。
 */
import type { SecretPath } from './secret-store';

/** 一个落盘文件里的凭据字段。 */
export interface SecretFileSpec {
  /** 文件名（相对 `<userData>`） */
  file: string;
  /** 凭据字段路径 */
  paths: SecretPath[];
}

/**
 * 全量清单。
 *
 * - `bots.json` —— `Bot.token`（WebUI token）+ 接入点的 WS token
 * - `app-frameworks.json` —— 应用端框架对接用的 OneBot 连接 token
 * - `mcp-auth.json` —— MCP 端点的 Bearer token
 *
 * **不含**的（刻意排除）：
 * - `remotes.json` 的 SSH 凭据 —— 口令不落盘（只在连接时经 `RemoteSecret` 传入），
 *   落盘的只有 `privateKeyPath`（文件路径，不是凭据本身）
 * - `config.json` —— `settings.credentialKey` 只是前端 localStorage 的**键名**，不是凭据
 * - 内核自己的 `webui.json` —— 那是内核的文件，我们只读不改
 */
export const SECRET_FILES: SecretFileSpec[] = [
  {
    file: 'bots.json',
    paths: [
      '$.bots[].token',
      '$.bots[].connect.websocketClients[].token',
      '$.bots[].connect.websocketServers[].token'
    ]
  },
  {
    file: 'app-frameworks.json',
    paths: ['$.items[].current.token']
  },
  {
    file: 'mcp-auth.json',
    paths: ['$.token']
  },
  {
    file: 'config.json',
    paths: ['$.settings.localWatch.webhookSecret']
  }
];

/** 按文件名取清单。 */
export function secretSpecFor(file: string): SecretFileSpec | undefined {
  const base = file.replace(/^.*[\\/]/, '');
  return SECRET_FILES.find((s) => s.file === base);
}
