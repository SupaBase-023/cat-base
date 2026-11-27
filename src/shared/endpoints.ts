/**
 * OneBot 11 网络配置（`<runtimeRoot>/config/onebot11_<uin>.json` 的 `network`）的唯一 schema 来源。
 *
 * 字段不是凭想象写的 —— 全部来自本机内核（SnowCat.Core 4.18.42）自带的 WebUI 表单：
 * `static/assets/network-*.js` 里每种类型的 `defaultValues` 与字段定义：
 *   httpClients        {enable,debug,name,url,reportSelfMessage,messagePostFormat,token}
 *   httpServers        {enable,debug,name,host,port,enableCors,enableWebsocket,messagePostFormat,token[,reportSelfMessage]}
 *   httpSseServers     {enable,debug,name,host,port,token}
 *   websocketServers   {enable,debug,name,host,port,messagePostFormat,reportSelfMessage,enableForcePushEvent,token,heartInterval}
 *   websocketClients   {enable,debug,name,url,reportSelfMessage,messagePostFormat,token,heartInterval,reconnectInterval,verifyCertificate}
 * 现场实测的 websocketClients 里还有一个内核自己写的 `role` 字段 —— 本模块**从不删除未知字段**，
 * 编辑时只覆盖用户在表单里动过的那几个键（D02 的教训：整段重建会把用户手配的东西写没）。
 *
 * 主进程与渲染层共用本文件：UI 用它渲染表单，主进程用它做二次校验（不信任界面传来的值）。
 */

export type EndpointKind =
  | 'httpServers' | 'httpClients' | 'httpSseServers' | 'websocketServers' | 'websocketClients';

/** 只读展示、不提供编辑的两类（写坏上游结构得不偿失）。 */
export const READONLY_KINDS = ['mcpServers', 'plugins'] as const;

export type EndpointFieldType = 'switch' | 'text' | 'number' | 'select';

export interface EndpointFieldSpec {
  key: string;
  label: string;
  type: EndpointFieldType;
  hint?: string;
  placeholder?: string;
  options?: string[];
  /** 表单里占满一行 */
  wide?: boolean;
}

export interface EndpointKindSpec {
  kind: EndpointKind;
  /** 中文名，界面直接用 */
  label: string;
  /** 一句话说明这类是「内核建立、等框架来连」还是「去连框架」 */
  summary: string;
  shape: 'server' | 'client';
  fields: EndpointFieldSpec[];
  /** 新增时的默认值（与内核表单保持一致） */
  defaults: () => Record<string, unknown>;
}

const ENABLE: EndpointFieldSpec = { key: 'enable', label: '启用此连接', type: 'switch', hint: '保存后启用此配置' };
const DEBUG: EndpointFieldSpec = { key: 'debug', label: '开启调试输出', type: 'switch' };
const NAME: EndpointFieldSpec = { key: 'name', label: '连接名称', type: 'text', placeholder: 'ws-server-1' };
const HOST: EndpointFieldSpec = { key: 'host', label: '监听 IP（Host）', type: 'text', placeholder: '0.0.0.0' };
const PORT: EndpointFieldSpec = { key: 'port', label: '端口', type: 'number', hint: '1–65535，不能与 WebUI 端口或本组其它接入点重复' };
const TOKEN: EndpointFieldSpec = { key: 'token', label: '鉴权 Token', type: 'text', hint: '外部应用请求时携带在 Authorization Header / URL Query' };
const FORMAT: EndpointFieldSpec = {
  key: 'messagePostFormat', label: '消息上报格式', type: 'select', options: ['array', 'string']
};
const REPORT_SELF: EndpointFieldSpec = { key: 'reportSelfMessage', label: '上报 Bot 自身消息', type: 'switch' };
const HEART: EndpointFieldSpec = { key: 'heartInterval', label: '心跳间隔（ms）', type: 'number' };
const RECONNECT: EndpointFieldSpec = { key: 'reconnectInterval', label: '重连间隔（ms）', type: 'number' };

export const ENDPOINT_SPECS: EndpointKindSpec[] = [
  {
    kind: 'httpServers',
    label: 'HTTP 服务器',
    summary: '由内核建立 HTTP 服务，你的框架连过来（POST 到它）',
    shape: 'server',
    fields: [ENABLE, NAME, HOST, PORT, FORMAT, TOKEN, REPORT_SELF,
      { key: 'enableCors', label: '启用 CORS', type: 'switch' },
      { key: 'enableWebsocket', label: '启用 Websocket', type: 'switch' }, DEBUG],
    defaults: () => ({
      enable: false, name: '', host: '127.0.0.1', port: 3000,
      enableCors: true, enableWebsocket: false, messagePostFormat: 'array', token: '', debug: false
    })
  },
  {
    kind: 'httpClients',
    label: 'HTTP 客户端',
    summary: '内核主动把事件 POST 到你的框架地址',
    shape: 'client',
    fields: [ENABLE, NAME, { key: 'url', label: 'URL', type: 'text', wide: true, placeholder: 'http://127.0.0.1:8080', hint: 'http:// 或 https://' },
      FORMAT, TOKEN, REPORT_SELF, DEBUG],
    defaults: () => ({
      enable: false, name: '', url: 'http://127.0.0.1:8080',
      reportSelfMessage: false, messagePostFormat: 'array', token: '', debug: false
    })
  },
  {
    kind: 'httpSseServers',
    label: 'HTTP SSE 服务器',
    summary: '由内核建立 SSE 服务，框架用长连接收事件',
    shape: 'server',
    fields: [ENABLE, NAME, HOST, PORT, TOKEN, DEBUG],
    defaults: () => ({ enable: false, name: '', host: '127.0.0.1', port: 3002, token: '', debug: false })
  },
  {
    kind: 'websocketServers',
    label: 'Websocket 服务器',
    summary: '由内核建立 WS 服务，你的框架连过来',
    shape: 'server',
    fields: [ENABLE, NAME, HOST, PORT, FORMAT, TOKEN, REPORT_SELF,
      { key: 'enableForcePushEvent', label: '强制推送事件', type: 'switch' }, HEART, DEBUG],
    defaults: () => ({
      enable: false, name: '', host: '127.0.0.1', port: 3001,
      reportSelfMessage: false, enableForcePushEvent: true, messagePostFormat: 'array',
      token: '', debug: false, heartInterval: 30000
    })
  },
  {
    kind: 'websocketClients',
    label: 'Websocket 客户端',
    summary: '内核主动连你的框架（反向 WS）',
    shape: 'client',
    fields: [ENABLE, NAME, { key: 'url', label: 'URL', type: 'text', wide: true, placeholder: 'ws://127.0.0.1:6199/ws', hint: 'ws:// 或 wss://' },
      FORMAT, TOKEN, REPORT_SELF, HEART, RECONNECT,
      { key: 'verifyCertificate', label: '校验 SSL 证书', type: 'switch', hint: 'wss 连自签名证书时可关闭' }, DEBUG],
    defaults: () => ({
      enable: false, name: '', url: 'ws://127.0.0.1:6199/ws',
      reportSelfMessage: false, messagePostFormat: 'array', token: '', debug: false,
      heartInterval: 30000, reconnectInterval: 5000, verifyCertificate: true
    })
  }
];

export function specOf(kind: EndpointKind): EndpointKindSpec | undefined {
  return ENDPOINT_SPECS.find((s) => s.kind === kind);
}

export function isEndpointKind(value: unknown): value is EndpointKind {
  return typeof value === 'string' && ENDPOINT_SPECS.some((s) => s.kind === value);
}

/* ------------------------------- 校验 ------------------------------- */

export interface EndpointValidationContext {
  /** 该 Bot 的 WebUI 端口：接入点不能再占它（内核会 bind 失败） */
  webuiPort?: number;
  /** 同组其它接入点已占用的端口 / URL（不含正在编辑这一条） */
  siblingPorts?: number[];
  siblingUrls?: string[];
}

/**
 * 字段级校验。返回 `{字段名: 中文错误}`，空对象 = 通过。
 * 主进程保存前必须再跑一次（界面可以绕过，磁盘不行）。
 */
export function validateEndpoint(
  kind: EndpointKind,
  item: Record<string, unknown>,
  ctx: EndpointValidationContext = {}
): Record<string, string> {
  const spec = specOf(kind);
  const errors: Record<string, string> = {};
  if (!spec) return { _kind: '未知的接入点类型' };

  const name = String(item.name ?? '').trim();
  if (name.length > 64) errors.name = '名称不要超过 64 个字符';

  if (spec.shape === 'server') {
    const host = String(item.host ?? '').trim();
    if (!host) errors.host = '监听主机不能为空（本机填 127.0.0.1）';
    else if (!/^[a-zA-Z0-9.:_-]+$/.test(host)) errors.host = '监听主机只能包含字母、数字、点、冒号、下划线、减号';

    const rawPort = item.port;
    const port = typeof rawPort === 'number' ? rawPort : Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.port = '端口必须是 1–65535 的整数';
    } else if (ctx.webuiPort && port === ctx.webuiPort) {
      errors.port = `端口 ${port} 是这只 Bot 的 WebUI 端口，接入点不能再用它`;
    } else if ((ctx.siblingPorts ?? []).includes(port)) {
      errors.port = `端口 ${port} 已被本组另一条接入点占用`;
    }
  } else {
    const url = String(item.url ?? '').trim();
    const needWs = kind === 'websocketClients';
    const pattern = needWs ? /^wss?:\/\/[^\s]+$/i : /^https?:\/\/[^\s]+$/i;
    if (!url) errors.url = 'URL 不能为空';
    else if (!pattern.test(url)) errors.url = needWs ? 'URL 必须以 ws:// 或 wss:// 开头' : 'URL 必须以 http:// 或 https:// 开头';
    else if ((ctx.siblingUrls ?? []).includes(url)) errors.url = '这个 URL 本组已经有了';
  }

  if (item.messagePostFormat !== undefined && item.messagePostFormat !== ''
    && item.messagePostFormat !== 'array' && item.messagePostFormat !== 'string') {
    errors.messagePostFormat = '消息格式只能是 array 或 string';
  }
  for (const key of ['heartInterval', 'reconnectInterval'] as const) {
    if (item[key] === undefined || item[key] === '') continue;
    const n = Number(item[key]);
    if (!Number.isFinite(n) || n < 1000) errors[key] = '间隔至少 1000ms';
  }
  return errors;
}

/**
 * 按 schema 把界面传来的值变成「要写盘的干净对象」：
 * 未知键一律丢弃（它们来自界面，不是用户原配置）；已知键做类型收敛。
 * 注意：合并时是 `{...旧值, ...干净对象}`，所以旧对象里的未知键（如内核自己写的 role）不会被删。
 */
export function normalizeEndpoint(kind: EndpointKind, raw: Record<string, unknown>): Record<string, unknown> {
  const spec = specOf(kind);
  const out: Record<string, unknown> = {};
  if (!spec) return out;
  const base = spec.defaults();
  for (const field of spec.fields) {
    const value = raw[field.key];
    if (field.type === 'switch') {
      out[field.key] = value === undefined ? Boolean(base[field.key]) : Boolean(value);
    } else if (field.type === 'number') {
      if (value === undefined || value === '' || value === null) {
        if (base[field.key] !== undefined) out[field.key] = base[field.key];
        continue;
      }
      const n = Number(value);
      out[field.key] = Number.isFinite(n) ? n : base[field.key];
    } else if (field.type === 'select') {
      const s = String(value ?? '');
      out[field.key] = s === 'string' || s === 'array' ? s : String(base[field.key] ?? 'array');
    } else {
      out[field.key] = String(value ?? '');
    }
  }
  out.name = String(out.name ?? '').trim();
  out.token = String(out.token ?? '');
  return out;
}

/* ------------------------------- 统计 ------------------------------- */

/** 一条接入点是否「真的可用」：启用 + 有合法目标（服务器的端口 / 客户端的 URL）。 */
export function endpointUsable(item: Record<string, unknown>): boolean {
  if (item.enable === false) return false;
  const port = Number(item.port);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) return true;
  const url = String(item.url ?? '').trim();
  return /^(wss?|https?):\/\/\S+$/i.test(url);
}

/**
 * 「对外 N 路」的唯一口径（D10）：数 `onebot11_<uin>.json` 里 enable 且目标有效的
 * servers + clients 条数。以前是打 `/api/OneBot/GetOneBotList`，本内核该路由 404，
 * 于是永远 0/0 —— 现在改成读磁盘上的真实配置，不依赖内核路由。
 */
export function countUsableEndpoints(network: Record<string, unknown> | undefined): { enabled: number; total: number } {
  let enabled = 0;
  let total = 0;
  if (!network) return { enabled, total };
  for (const spec of ENDPOINT_SPECS) {
    const list = network[spec.kind];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      total += 1;
      if (endpointUsable(item as Record<string, unknown>)) enabled += 1;
    }
  }
  return { enabled, total };
}
