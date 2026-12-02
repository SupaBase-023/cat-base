/**
 * P2-13 远端常驻监控组件（简化版 ncd-watch）。
 *
 * ## 上游是什么
 * 上游 NapCatQQ-Desktop 的 ncd-watch 是一个**独立的 Rust 二进制**，跑在远端，
 * 用 systemd user unit 常驻，监控 Bot 掉线并通过 webhook / 邮件 / 同机 OneBot 三路通知。
 *
 * ## 我们为什么用 shell 脚本而不是二进制
 * 上游的二进制要单独发版、独立下载上传、还要管版本升级（Desktop 更新不会自动换 watch）。
 * 我们改成**一个 POSIX shell 脚本**：
 *   - 随应用一起生成，不需要独立发版
 *   - 状态与配置都是普通文件，用户在服务器上直接看得懂、能改
 *   - 语义保持一致（边沿触发 / 防抖 / 桌面端在场抑制 / webhook 出口）
 *
 * ## 保留的上游语义
 * 1. **边沿触发**：只在 Online→Offline 时通知，DOWN→UP 时可选发恢复通知。
 *    不然每 15 秒探一次会把你刷屏。
 * 2. **防抖**：同一 Bot 两次掉线通知的最小间隔。
 * 3. **桌面端在场抑制**：桌面端每 60 秒在远端写一次心跳文件；
 *    心跳未过期时 watch 只探测不投递 —— 桌面端开着的时候它自己会提示，避免双边重复告警。
 * 4. **一个通知出口**：Webhook（POST JSON，可选 Bearer）。
 *
 * ## P2-13：WebUI 账号态探活（这才是「QQ 真的在线」的判据）
 *
 * **为什么必须加这一层**：进程活着 ≠ QQ 已登录。QQ 被踢下线、账号在另一台设备登录、
 * 内核起来了但账号没扫码 —— 这三种情况进程都活着，端口也通，但**机器人根本收不到消息**。
 * 只看端口/进程就会漏报最常见的那类故障。
 *
 * **探活流程（对齐上游 login_probe.rs）**：
 *   1. `POST /api/auth/login`  body `{"hash": sha256(token + ".napcat")}` → `data.Credential`
 *   2. `POST /api/QQLogin/CheckLoginStatus` + `POST /api/QQLogin/GetQQLoginInfo`
 *      （带 `Authorization: Bearer <Credential>`）
 *   3. 判定：`GetQQLoginInfo.online` 优先；缺失时 `isLogin=true` → 在线、
 *      `isOffline=true` → 离线、`isLogin=false` → 离线；都拿不到 → UNKNOWN。
 *
 * **凭据必须跨轮复用**（这条是硬约束）：
 *   上游 `/api/auth/login` 按来源 IP 限流（Docker 默认 loginRate 3 次 / 60 秒）。
 *   每 15 秒登一次会把同机 Desktop 隧道和用户浏览器的额度一起吃光，
 *   连带把用户的浏览器踢下线。所以凭据缓存 50 分钟（上游凭据最长 1 小时，留 10 分钟余量）。
 *   登录被拒/限流后退避 65 秒（上游限流窗口 60 秒）。
 *
 * **双层边沿**（对齐上游 observe_layers_prefer）：
 *   - 有 WebUI 凭据 → **账号态是主信号**；进程层只更新快照，不参与边沿
 *     （进程活着不代表 QQ 在线，绝不能拿它冒充在线）。
 *   - 登录态 Unknown → 允许进程层作回退边沿（进程与 WebUI 同死时仍能告警）。
 *   - 无 WebUI 凭据 → 进程层主路径。
 *   - 冷启动（从未在线过 → 掉线）**不告警**：`(None, false) => {}`，避免刚装就报假警。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RemoteProfile, RemoteSecret } from '../shared/types';
import { closeRemote, connectRemote, execRemote, shellQuote } from './remote-exec';
import { logError, logInfo } from './log-tail';
import type { Client } from 'ssh2';

/* ============================== 纯函数：脚本与配置 ============================== */

export type WatchCheck = 'process' | 'container' | 'port';

/** 账号态（对齐上游 LoginStatus）。 */
export type WatchLoginState = 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN';

export interface WatchOptions {
  /** 远端安装目录 */
  dir: string;
  /** 探测方式（进程层） */
  check: WatchCheck;
  /** process 模式：pgrep -f 的匹配串 */
  match?: string;
  /** container 模式：容器名 */
  container?: string;
  /** port 模式：本机 OneBot 端口 */
  port?: number;
  /** 探测间隔（秒） */
  interval?: number;
  /** 两次掉线通知的最小间隔（秒），0 = 不限 */
  debounce?: number;
  /** 掉线后是否发恢复通知 */
  notifyRecovered?: boolean;
  /** Webhook 地址（空 = 只记录不投递） */
  webhook?: string;
  /** Webhook Bearer 密钥 */
  secret?: string;
  /** 桌面端心跳有效期（秒） */
  presentTtl?: number;
  /** P2-13：WebUI 端口（用于账号态探活）。0 / 缺省 = 不启用账号态层。 */
  webuiPort?: number;
  /** P2-13：运行时目录（脚本从 <dir>/config/webui.json 读 token）。 */
  webuiRuntime?: string;
  /** P2-13：直接给 WebUI token（可选；给了就不读运行时目录）。 */
  webuiToken?: string;
}

/**
 * 生成 watcher 脚本（纯函数，可被审计脚本直接 require）。
 *
 * 脚本只做四件事：读配置 → 探测 → 边沿判断 → 投递（webhook）。
 * 全部状态在文件里，不依赖任何运行时。
 */
export function buildWatchScript(dir: string): string {
  const root = dir.replace(/'/g, `'\\''`);
  return [
    '#!/usr/bin/env bash',
    '# SnowCatQQ Desktop 远端常驻监控（由桌面端生成）',
    '# 两层探活：',
    '#   进程层 —— 进程 / 容器 / 端口，回答「内核还在不在」',
    '#   账号层 —— WebUI 登录态，回答「QQ 是不是真的还在线」（P2-13）',
    '# 有 WebUI 凭据时以账号层为主信号：进程活着不代表 QQ 在线。',
    'ROOT=' + "'" + root + "'",
    'CFG="$ROOT/nb-watch.conf"',
    'STATE="$ROOT/nb-watch.state"',
    'LOG="$ROOT/nb-watch.log"',
    'PIDFILE="$ROOT/nb-watch.pid"',
    'PRESENT="$ROOT/desktop_present"',
    'NOTIFY="$ROOT/nb-watch.last-notify"',
    '# 账号层状态 / 凭据缓存 / 登录退避（凭据文件是 600，里面是访问凭据）',
    'LOGIN_STATE="$ROOT/nb-watch.login"',
    'CRED="$ROOT/nb-watch.credential"',
    'BACKOFF="$ROOT/nb-watch.backoff"',
    '',
    'log() { echo "[$(date "+%Y-%m-%d %H:%M:%S")] $*" >> "$LOG"; }',
    '',
    '# UTF-8 BOM 的三个字节（用 printf 生成，避免源码里出现不可见字符）',
    'BOM_PREFIX=$(printf \'\\xEF\\xBB\\xBF\')',
    'load_conf() {',
    '  # 配置是 KEY=VALUE 的普通文本（不用 jq，远端不一定有）',
    '  [ -f "$CFG" ] || return 0',
    '  while IFS="=" read -r k v; do',
    '    # 容忍 UTF-8 BOM：配置文件是要给用户手工改的，',
    '    # 从 Windows 记事本存回去就可能带 BOM —— 带 BOM 时第一个键会变成',
    '    # 一个带 BOM 前缀的 check，匹配不上任何 case，配置就静默失效了。',
    '    k="${k#"$BOM_PREFIX"}"',
    '    case "$k" in',
    '      check) check="$v" ;;',
    '      match) match="$v" ;;',
    '      container) container="$v" ;;',
    '      port) port="$v" ;;',
    '      interval) interval="$v" ;;',
    '      debounce) debounce="$v" ;;',
    '      notify_recovered) notify_recovered="$v" ;;',
    '      webhook) webhook="$v" ;;',
    '      secret) secret="$v" ;;',
    '      present_ttl) present_ttl="$v" ;;',
    '      webui_port) webui_port="$v" ;;',
    '      webui_runtime) webui_runtime="$v" ;;',
    '      webui_token) webui_token="$v" ;;',
    '    esac',
    '  done < "$CFG"',
    '}',
    '',
    '# ---------- 进程层 ----------',
    'probe() {',
    '  case "$check" in',
    '    container)',
    '      if ! command -v docker >/dev/null 2>&1; then echo UNKNOWN; return; fi',
    '      if docker inspect -f "{{.State.Running}}" "$container" 2>/dev/null | grep -q true; then echo UP; else echo DOWN; fi',
    '      ;;',
    '    port)',
    '      if timeout 3 bash -c ">/dev/tcp/127.0.0.1/$port" 2>/dev/null; then echo UP; else echo DOWN; fi',
    '      ;;',
    '    process)',
    '      # pgrep -f 会匹配到「包含匹配串的命令行」，包括本脚本自己 —— 必须排除自己的 pid，',
    '      # 否则永远判定为 UP（这正是我们踩到的坑）。',
    '      if pgrep -f -- "$match" 2>/dev/null | grep -qv "^$$\\$"; then echo UP; else echo DOWN; fi',
    '      ;;',
    '    *) echo UNKNOWN ;;',
    '  esac',
    '}',
    '',
    '# ---------- 账号层（P2-13：WebUI 登录态） ----------',
    '# 从 JSON 里取字符串字段（远端不一定有 jq，用 grep/sed）',
    'json_str() {',
    '  printf \'%s\' "$1" | grep -oE "\\"$2\\"[[:space:]]*:[[:space:]]*\\"[^\\"]*\\"" | head -1 | sed \'s/.*:[[:space:]]*"\\(.*\\)"/\\1/\';',
    '}',
    '# 从 JSON 里取布尔字段',
    'json_bool() {',
    '  printf \'%s\' "$1" | grep -oE "\\"$2\\"[[:space:]]*:[[:space:]]*(true|false)" | head -1 | grep -oE "(true|false)$";',
    '}',
    '',
    '# 取 WebUI token：优先配置里直接给的，否则从运行时目录的 webui.json 读',
    'webui_token_value() {',
    '  if [ -n "$webui_token" ]; then printf \'%s\' "$webui_token"; return; fi',
    '  [ -n "$webui_runtime" ] || return 0',
    '  local f="$webui_runtime/config/webui.json"',
    '  [ -f "$f" ] || return 0',
    '  json_str "$(cat "$f" 2>/dev/null)" token',
    '}',
    '',
    '# 是否有 WebUI 凭据（决定账号层是否参与 —— 上游 has_webui_probe 的等价物）',
    'has_webui() {',
    '  [ -n "$webui_port" ] || return 1',
    '  case "$webui_port" in *[!0-9]*) return 1 ;; esac',
    '  [ "$webui_port" -gt 0 ] 2>/dev/null || return 1',
    '  [ -n "$(webui_token_value)" ]',
    '}',
    '',
    '# 账号态探活：返回 LOGGED_IN / LOGGED_OUT / UNKNOWN',
    'webui_probe() {',
    '  has_webui || { echo UNKNOWN; return; }',
    '  command -v curl >/dev/null 2>&1 || { echo UNKNOWN; return; }',
    '  # MSYS/Git-Bash 会把 URL 里的 "/api/..." 当成 Unix 路径转成 Windows 路径，',
    '  # 请求就打到错误的地方去了（表现为「永远拿不到凭据」）。',
    '  # Linux 上这个变量无副作用，纯属兜底。',
    '  export MSYS_NO_PATHCONV=1',
    '  export MSYS2_ARG_CONV_EXCL="*"',
    '  local now until token hash cred resp code body login_resp info_resp online islogin isoffline',
    '  now=$(date +%s)',
    '',
    '  # 登录退避：被拒/限流后等过上游 60s 限流窗口再试',
    '  until=$(cat "$BACKOFF" 2>/dev/null || echo 0)',
    '  case "$until" in *[!0-9]*) until=0 ;; esac',
    '  if [ "$until" -gt "$now" ]; then echo UNKNOWN; return; fi',
    '',
    '  # 凭据跨轮复用（50 分钟内）—— 否则每轮都登录会撞上限流，把用户浏览器也挤掉',
    '  cred=$(cut -f2 "$CRED" 2>/dev/null || echo "")',
    '  local cached_at',
    '  cached_at=$(cut -f1 "$CRED" 2>/dev/null || echo 0)',
    '  case "$cached_at" in *[!0-9]*) cached_at=0 ;; esac',
    '  if [ -z "$cred" ] || [ $((now - cached_at)) -ge 3000 ]; then',
    '    cred=""',
    '    command -v sha256sum >/dev/null 2>&1 || { echo UNKNOWN; return; }',
    '    token=$(webui_token_value)',
    '    hash=$(printf \'%s.napcat\' "$token" | sha256sum | cut -d\' \' -f1)',
    '    resp=$(curl -s -m 5 -w \'\\n%{http_code}\' -X POST -H \'Content-Type: application/json\' -H \'Connection: close\' \\',
    '      -d "{\\"hash\\":\\"$hash\\"}" "http://127.0.0.1:$webui_port/api/auth/login" 2>/dev/null)',
    '    code=$(printf \'%s\' "$resp" | tail -n 1)',
    '    body=$(printf \'%s\' "$resp" | sed \'$d\')',
    '    cred=$(json_str "$body" Credential)',
    '    if [ -z "$cred" ]; then',
    '      # 没拿到凭据：token 不对 / 被限流 / 开了 2FA —— 退避，别再硬试',
    '      echo $((now + 65)) > "$BACKOFF"',
    '      echo UNKNOWN',
    '      return',
    '    fi',
    '    printf \'%s\\t%s\' "$now" "$cred" > "$CRED"',
    '    chmod 600 "$CRED" 2>/dev/null || true',
    '  fi',
    '',
    '  login_resp=$(curl -s -m 5 -w \'\\n%{http_code}\' -X POST -H \'Connection: close\' \\',
    '    -H "Authorization: Bearer $cred" "http://127.0.0.1:$webui_port/api/QQLogin/CheckLoginStatus" 2>/dev/null)',
    '  info_resp=$(curl -s -m 5 -w \'\\n%{http_code}\' -X POST -H \'Connection: close\' \\',
    '    -H "Authorization: Bearer $cred" "http://127.0.0.1:$webui_port/api/QQLogin/GetQQLoginInfo" 2>/dev/null)',
    '',
    '  local lcode icode',
    '  lcode=$(printf \'%s\' "$login_resp" | tail -n 1)',
    '  icode=$(printf \'%s\' "$info_resp" | tail -n 1)',
    '  # 401/403 → 凭据失效，丢掉下轮重登',
    '  if [ "$lcode" = "401" ] || [ "$lcode" = "403" ] || [ "$icode" = "401" ] || [ "$icode" = "403" ]; then',
    '    rm -f "$CRED"',
    '    echo UNKNOWN',
    '    return',
    '  fi',
    '',
    '  online=$(json_bool "$(printf \'%s\' "$info_resp" | sed \'$d\')" online)',
    '  islogin=$(json_bool "$(printf \'%s\' "$login_resp" | sed \'$d\')" isLogin)',
    '  isoffline=$(json_bool "$(printf \'%s\' "$login_resp" | sed \'$d\')" isOffline)',
    '',
    '  # 判定顺序对齐上游：online 优先，其次 isLogin / isOffline',
    '  if [ -n "$online" ]; then',
    '    if [ "$online" = "true" ]; then echo LOGGED_IN; else echo LOGGED_OUT; fi',
    '    return',
    '  fi',
    '  if [ "$islogin" = "true" ]; then echo LOGGED_IN; return; fi',
    '  if [ "$isoffline" = "true" ]; then echo LOGGED_OUT; return; fi',
    '  if [ "$islogin" = "false" ]; then echo LOGGED_OUT; return; fi',
    '  echo UNKNOWN',
    '}',
    '',
    '# 桌面端是否在场（心跳未过期 → 只探测不投递）',
    'desktop_present() {',
    '  [ -f "$PRESENT" ] || return 1',
    '  local pnow now',
    '  pnow=$(cat "$PRESENT" 2>/dev/null || echo 0)',
    '  now=$(date +%s)',
    '  [ "$((now - pnow))" -lt "$present_ttl" ]',
    '}',
    '',
    'notify() {',
    '  local event="$1" body code',
    '  body="{\\"event\\":\\"$event\\",\\"time\\":\\"$(date -Is)\\",\\"host\\":\\"$(hostname)\\",\\"source\\":\\"watch\\",\\"target\\":\\"${container:-$match}\\"}"',
    '  echo "$(date +%s)" > "$NOTIFY"',
    '  if [ -z "$webhook" ]; then log "事件 $event（未配置 webhook，仅记录）"; return 0; fi',
    '  if ! command -v curl >/dev/null 2>&1; then log "事件 $event（远端没有 curl，无法投递）"; return 0; fi',
    '  if [ -n "$secret" ]; then',
    '    code=$(curl -s -m 10 -o /dev/null -w "%{http_code}" -X POST -H \'Connection: close\' \\',
    '      -H "Content-Type: application/json" -H "Authorization: Bearer $secret" \\',
    '      -d "$body" "$webhook" 2>/dev/null)',
    '  else',
    '    code=$(curl -s -m 10 -o /dev/null -w "%{http_code}" -X POST -H \'Connection: close\' \\',
    '      -H "Content-Type: application/json" -d "$body" "$webhook" 2>/dev/null)',
    '  fi',
    '  log "事件 $event → webhook HTTP $code"',
    '}',
    '',
    '# 掉线告警（带防抖与桌面端在场抑制）',
    'fire_offline() {',
    '  local now last',
    '  now=$(date +%s)',
    '  last=$(cat "$NOTIFY" 2>/dev/null || echo 0)',
    '  if [ "$debounce" -le 0 ] || [ $((now - last)) -ge "$debounce" ]; then',
    '    if ! desktop_present; then notify offline; else log "桌面端在场，暂不投递"; fi',
    '  else',
    '    log "在防抖窗口内，暂不投递"',
    '  fi',
    '}',
    '',
    '# 恢复通知',
    'fire_recovered() {',
    '  [ "$notify_recovered" = "1" ] || return 0',
    '  if ! desktop_present; then notify recovered; else log "桌面端在场，暂不投递恢复通知"; fi',
    '}',
    '',
    'check="process"; match=""; container=""; port=""; interval=15; debounce=0',
    'notify_recovered=0; webhook=""; secret=""; present_ttl=90',
    'webui_port=""; webui_runtime=""; webui_token=""',
    '',
    'echo $$ > "$PIDFILE"',
    'log "watch 启动（pid $$）"',
    '',
    'while true; do',
    '  load_conf',
    '  proc_state=$(probe)',
    '  prev_proc=$(cat "$STATE" 2>/dev/null || echo UNKNOWN)',
    '  echo "$proc_state" > "$STATE"',
    '  log "STATE=$proc_state"',
    '',
    '  if has_webui; then',
    '    login_state=$(webui_probe)',
    '    prev_login=$(cat "$LOGIN_STATE" 2>/dev/null || echo UNKNOWN)',
    '    echo "$login_state" > "$LOGIN_STATE"',
    '    if [ "$login_state" != "UNKNOWN" ]; then',
    '      # 账号态已知 → 账号层是主信号；进程层不参与边沿（进程活着不代表 QQ 在线）',
    '      if [ "$prev_login" != "$login_state" ]; then',
    '        log "状态变化：$prev_login → $login_state"',
    '      fi',
    '      if [ "$prev_login" = "LOGGED_IN" ] && [ "$login_state" = "LOGGED_OUT" ]; then',
    '        fire_offline',
    '      elif [ "$prev_login" = "LOGGED_OUT" ] && [ "$login_state" = "LOGGED_IN" ]; then',
    '        fire_recovered',
    '      fi',
    '    else',
    '      # 登录态未知 → 允许进程层作回退边沿（进程与 WebUI 同死时仍能告警）',
    '      if [ "$prev_proc" != "$proc_state" ]; then',
    '        log "状态变化：$prev_proc → $proc_state"',
    '      fi',
    '      if [ "$prev_proc" = "UP" ] && [ "$proc_state" = "DOWN" ]; then',
    '        log "进程掉线（账号态未知，按进程回退）"',
    '        fire_offline',
    '      fi',
    '    fi',
    '  else',
    '    # 没有 WebUI 凭据 → 进程层主路径。账号层不参与，但仍写一份 UNKNOWN，',
    '    # 这样状态文件始终存在，界面上能明确显示「账号态探活未启用」而不是一片空白。',
    '    echo UNKNOWN > "$LOGIN_STATE"',
    '    # 状态变化都记下来（可观测）；但只有「从在线掉到离线」才投递告警 ——',
    '    # 冷启动（首次探测就不在）不算掉线，否则刚装上就会报假警。',
    '    if [ "$prev_proc" != "$proc_state" ]; then',
    '      log "状态变化：$prev_proc → $proc_state"',
    '    fi',
    '    if [ "$prev_proc" = "UP" ] && [ "$proc_state" = "DOWN" ]; then',
    '      fire_offline',
    '    elif [ "$prev_proc" = "DOWN" ] && [ "$proc_state" = "UP" ]; then',
    '      fire_recovered',
    '    fi',
    '  fi',
    '  sleep "$interval"',
    '  # ONESHOT=1：跑完一轮就退出（手动排障 / 自动化验证用，不用等死循环）',
    '  if [ -n "$ONESHOT" ]; then log "单轮模式，退出"; break; fi',
    'done',
    ''
  ].join('\n');
}

/** 生成配置文件（KEY=VALUE，纯函数）。 */
export function buildWatchConfig(opts: WatchOptions): string {
  const lines = [
    `# SnowCatQQ Desktop 远端监控配置（可手工改，改完下轮生效）`,
    `check=${opts.check}`,
    `interval=${Math.max(5, Math.round(opts.interval ?? 15))}`,
    `debounce=${Math.max(0, Math.round(opts.debounce ?? 0))}`,
    `notify_recovered=${opts.notifyRecovered ? 1 : 0}`,
    `present_ttl=${Math.max(30, Math.round(opts.presentTtl ?? 90))}`
  ];
  if (opts.check === 'process') lines.push(`match=${opts.match ?? ''}`);
  if (opts.check === 'container') lines.push(`container=${opts.container ?? ''}`);
  if (opts.check === 'port') lines.push(`port=${opts.port ?? 3000}`);
  if (opts.webhook) lines.push(`webhook=${opts.webhook}`);
  if (opts.secret) lines.push(`secret=${opts.secret}`);
  // P2-13：账号态探活。有 webui_port 才启用；token 优先从运行时目录读，不落进这个文件。
  const webuiPort = Number(opts.webuiPort ?? 0);
  if (Number.isFinite(webuiPort) && webuiPort > 0) {
    lines.push(`webui_port=${Math.round(webuiPort)}`);
    if (opts.webuiRuntime) lines.push(`webui_runtime=${opts.webuiRuntime}`);
    if (opts.webuiToken) lines.push(`webui_token=${opts.webuiToken}`);
  }
  return `${lines.join('\n')}\n`;
}

/** 解析脚本输出的状态（纯函数，供审计与界面用）。 */
export function parseWatchState(stdout: string): {
  running: boolean;
  state: 'UP' | 'DOWN' | 'UNKNOWN';
  /** P2-13：账号态（LOGGED_IN / LOGGED_OUT / UNKNOWN） */
  login?: WatchLoginState;
  lastNotify?: number;
} {
  const running = /RUNNING=1/.test(stdout);
  const m = /^STATE=(UP|DOWN|UNKNOWN)$/m.exec(stdout);
  const lm = /^LOGIN=(LOGGED_IN|LOGGED_OUT|UNKNOWN)$/m.exec(stdout);
  const n = Number(/^LASTNOTIFY=(\d+)$/m.exec(stdout)?.[1] ?? '');
  return {
    running,
    state: (m?.[1] as 'UP' | 'DOWN' | 'UNKNOWN') ?? 'UNKNOWN',
    login: (lm?.[1] as WatchLoginState) ?? undefined,
    lastNotify: Number.isFinite(n) && n > 0 ? n : undefined
  };
}

/* ============================== 主进程：安装与控制 ============================== */

export interface WatchRecord {
  profileId: string;
  dir: string;
  check: WatchCheck;
  /** 部署时的目标描述（容器名 / 匹配串 / 端口） */
  target: string;
  installedAt: number;
  /** P2-13：是否启用了 WebUI 账号态探活 */
  webui?: boolean;
  /** P2-13：WebUI 端口 */
  webuiPort?: number;
}

let baseDir = '';
let records: Record<string, WatchRecord> = {};

function file(): string {
  return path.join(baseDir, 'remote-watches.json');
}

function persist(): void {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(file(), JSON.stringify({ version: 1, items: records }, null, 2), 'utf8');
  } catch (err) {
    logError(`保存远端监控记录失败：${(err as Error).message}`);
  }
}

export function initRemoteWatch(userDataDir: string): void {
  baseDir = userDataDir;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')) as { items?: Record<string, WatchRecord> };
    records = raw.items && typeof raw.items === 'object' ? raw.items : {};
  } catch {
    records = {};
  }
}

export function getWatchRecord(profileId: string): WatchRecord | undefined {
  return records[profileId];
}

export function listWatchRecords(): WatchRecord[] {
  return Object.values(records);
}

/** 远端目录名（默认 ~/napcat-base/watch-<档案名>）。 */
export function watchDirFor(profile: RemoteProfile, home = '/root'): string {
  const slug = profile.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '') || 'remote';
  return `${home}/napcat-base/watch-${slug}`;
}

/** 取远端用户的家目录（连不上时回落到 /root）。 */
export async function remoteHome(profile: RemoteProfile, secret?: RemoteSecret): Promise<string> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(client, 'echo "$HOME"', 15_000);
    const home = (r.stdout || '').trim();
    return home.startsWith('/') ? home : '/root';
  } catch {
    return '/root';
  } finally {
    closeRemote(client);
  }
}

/** 把脚本与配置写上去并启动。 */
export async function installWatch(
  profile: RemoteProfile,
  secret: RemoteSecret | undefined,
  opts: WatchOptions
): Promise<{ ok: boolean; reason?: string; dir?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const dir = opts.dir.replace(/\/+$/, '');

    const prep = await execRemote(client, `mkdir -p ${shellQuote(dir)} && echo PREP_OK`, 30_000);
    if (!prep.stdout.includes('PREP_OK')) {
      return { ok: false, reason: `远端建目录失败：${(prep.stderr || prep.stdout).slice(0, 200)}` };
    }

    // 写脚本（base64 传，避免引号/换行问题）
    const scriptB64 = Buffer.from(buildWatchScript(dir), 'utf8').toString('base64');
    const writeScript = await execRemote(
      client,
      `printf %s ${shellQuote(scriptB64)} | base64 -d > ${shellQuote(`${dir}/nb-watch.sh`)} && chmod +x ${shellQuote(`${dir}/nb-watch.sh`)} && echo SCRIPT_OK`,
      30_000
    );
    if (!writeScript.stdout.includes('SCRIPT_OK')) {
      return { ok: false, reason: `写脚本失败：${(writeScript.stderr || writeScript.stdout).slice(0, 200)}` };
    }

    // 写配置（600 权限：里面有 webhook 密钥）
    const cfgB64 = Buffer.from(buildWatchConfig(opts), 'utf8').toString('base64');
    const writeCfg = await execRemote(
      client,
      `printf %s ${shellQuote(cfgB64)} | base64 -d > ${shellQuote(`${dir}/nb-watch.conf`)} && chmod 600 ${shellQuote(`${dir}/nb-watch.conf`)} && echo CONF_OK`,
      30_000
    );
    if (!writeCfg.stdout.includes('CONF_OK')) {
      return { ok: false, reason: `写配置失败：${(writeConfigErr(writeCfg.stderr || writeCfg.stdout))}` };
    }

    // 启动
    const start = await execRemote(
      client,
      [
        `cd ${shellQuote(dir)} || exit 1`,
        'if [ -f nb-watch.pid ] && kill -0 "$(cat nb-watch.pid 2>/dev/null)" 2>/dev/null; then kill "$(cat nb-watch.pid)" 2>/dev/null; sleep 1; fi',
        'nohup bash nb-watch.sh >> nb-watch.log 2>&1 &',
        'sleep 1',
        'if [ -f nb-watch.pid ] && kill -0 "$(cat nb-watch.pid 2>/dev/null)" 2>/dev/null; then echo "STARTED $(cat nb-watch.pid)"; else echo START_FAILED; fi'
      ].join('; '),
      60_000
    );
    if (!/STARTED \d+/.test(start.stdout)) {
      return { ok: false, reason: `watch 启动失败：${(start.stderr || start.stdout).replace(/\s+/g, ' ').slice(0, 240)}` };
    }

    const target = opts.check === 'container' ? (opts.container ?? '')
      : opts.check === 'port' ? String(opts.port ?? '')
        : (opts.match ?? '');
    const webuiPort = Number(opts.webuiPort ?? 0);
    records[profile.id] = {
      profileId: profile.id,
      dir,
      check: opts.check,
      target,
      installedAt: Date.now(),
      webui: Number.isFinite(webuiPort) && webuiPort > 0,
      webuiPort: Number.isFinite(webuiPort) && webuiPort > 0 ? webuiPort : undefined
    };
    persist();
    logInfo(`远端监控已安装 ${profile.host}:${dir}`);
    return { ok: true, dir };
  } catch (err) {
    const msg = (err as Error).message;
    logError(`远端监控安装失败 ${profile.host}：${msg}`);
    return { ok: false, reason: msg };
  } finally {
    closeRemote(client);
  }
}

function writeConfigErr(s: string): string {
  return s.slice(0, 200);
}

/** 停止 watch。 */
export async function stopWatch(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(
      client,
      [
        `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
        'if [ -f nb-watch.pid ]; then PID=$(cat nb-watch.pid 2>/dev/null); kill "$PID" 2>/dev/null; rm -f nb-watch.pid; fi',
        'echo STOPPED'
      ].join('; '),
      30_000
    );
    if (!r.stdout.includes('STOPPED')) {
      return { ok: false, reason: `停止失败：${(r.stderr || r.stdout).slice(0, 200)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/** 卸载 watch（停止 + 删文件 + 删本机记录）。 */
export async function uninstallWatch(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string }> {
  const s = await stopWatch(profile, secret, dir);
  if (!s.ok) return s;
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    await execRemote(
      client,
      [
        `rm -f ${shellQuote(`${dir}/nb-watch.sh`)} ${shellQuote(`${dir}/nb-watch.conf`)} ${shellQuote(`${dir}/nb-watch.state`)} ${shellQuote(`${dir}/nb-watch.pid`)} ${shellQuote(`${dir}/nb-watch.last-notify`)}`,
        // P2-13：账号层状态 / 凭据缓存 / 登录退避文件
        `rm -f ${shellQuote(`${dir}/nb-watch.login`)} ${shellQuote(`${dir}/nb-watch.credential`)} ${shellQuote(`${dir}/nb-watch.backoff`)}`,
        'echo REMOVED'
      ].join('; '),
      30_000
    );
    delete records[profile.id];
    persist();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/** 查询 watch 状态。 */
export async function watchStatus(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{
  ok: boolean;
  reason?: string;
  state?: 'UP' | 'DOWN' | 'UNKNOWN';
  /** P2-13：账号态 */
  login?: WatchLoginState;
  running?: boolean;
  lastNotify?: number;
}> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(
      client,
      [
        `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
        'if [ -f nb-watch.pid ] && kill -0 "$(cat nb-watch.pid 2>/dev/null)" 2>/dev/null; then echo RUNNING=1; else echo RUNNING=0; fi',
        'echo "STATE=$(cat nb-watch.state 2>/dev/null || echo UNKNOWN)"',
        'echo "LOGIN=$(cat nb-watch.login 2>/dev/null || echo UNKNOWN)"',
        'echo "LASTNOTIFY=$(cat nb-watch.last-notify 2>/dev/null || echo 0)"'
      ].join('; '),
      30_000
    );
    if (r.stdout.includes('NO_DIR')) return { ok: false, reason: '远端没有安装监控组件' };
    const parsed = parseWatchState(r.stdout);
    return {
      ok: true,
      state: parsed.state,
      login: parsed.login,
      running: parsed.running,
      lastNotify: parsed.lastNotify
    };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/** 读取 watch 日志。 */
export async function watchLogs(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string, lines = 200
): Promise<{ ok: boolean; text: string; reason?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const n = Math.max(20, Math.min(2000, Math.round(lines)));
    const r = await execRemote(
      client,
      `test -f ${shellQuote(`${dir}/nb-watch.log`)} || { echo NO_LOG; exit 0; }; tail -n ${n} ${shellQuote(`${dir}/nb-watch.log`)}`,
      30_000
    );
    if (r.stdout.includes('NO_LOG')) return { ok: false, text: '', reason: '还没有日志' };
    return { ok: true, text: r.stdout };
  } catch (err) {
    return { ok: false, text: '', reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/**
 * 写桌面端心跳（远端 watch 据此判断"桌面端在场"→ 只探测不投递）。
 *
 * 心跳文件写的是秒级时间戳；watch 的 present_ttl 决定多久算过期。
 */
export async function touchWatchPresent(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(
      client,
      `date +%s > ${shellQuote(`${dir}/desktop_present`)} && echo TOUCHED`,
      20_000
    );
    return r.stdout.includes('TOUCHED')
      ? { ok: true }
      : { ok: false, reason: '写心跳失败' };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}
