/**
 * 设置页的「AI 调用（MCP）」面板（R1）。
 *
 * ## 这一页要解决什么
 * MCP 给了 AI 操控本机机器人的能力。这类能力必须让用户**看得见、管得住**：
 * - 现在开了什么端口、谁在连
 * - AI 被授权到哪一级（只读 / 操作 / 改配置）
 * - 刚才 AI 干了什么（审计记录）
 *
 * ## 设计取舍
 * - **默认关**：MCP 不是随产品附送的开关，进来先关着。
 * - **只读默认开**：只读不改变任何状态，风险低，开箱即用。
 * - **操作与改配置要显式授权**：这两个会真的动机器，必须用户点。
 * - **端口只监听 127.0.0.1**：面板上写死这一点，避免用户误以为能远程连。
 */
import { useEffect, useState } from 'react';
import type { McpAuditEntry, McpPermission, McpServiceState } from '../../shared/types';
import { Switch } from '../ui';

/**
 * 单个实例的动作覆盖度行（R2）。
 *
 * 缺口是**探测**出来的（来源是内核本身），探测不到时如实说明原因 ——
 * 不猜，也不假装「全覆盖」。
 */
function CoverageRow({ botId, name }: { botId: string; name: string }): JSX.Element {
  /**
   * 类型直接引用 ShellApi 的返回类型 ——
   * 手写一份局部类型会跟主进程漂移（改过覆盖报告字段后这里就报过时了）。
   */
  const [data, setData] = useState<Awaited<ReturnType<typeof window.shellApi.onebotCoverage>> | null>(null);
  const [busy, setBusy] = useState(false);

  const probe = async (): Promise<void> => {
    setBusy(true);
    try {
      setData(await window.shellApi.onebotCoverage(botId));
    } catch (err) {
      setData({
        ok: false,
        reason: (err as Error).message,
        debugConsoleActions: [],
        supported: [],
        v11Count: 0,
        snowcatCount: 0,
        kernelActions: null,
        gap: [],
        knownGaps: []
      });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void probe();
  }, [botId]);

  if (!data) return <div className="tiny">正在探测 {name} 的动作覆盖…</div>;

  return (
    <div style={{ padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,.05)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, fontWeight: 700 }}>{name}</span>
        {/* R2：动作基线（v11 + 独门） */}
        <span className="chip chip-ok">
          基线 {data.supported.length} 个（v11 {data.v11Count} / 独门 {data.snowcatCount}）
        </span>
        {data.kernelActions ? (
          <span className={`chip ${data.gap.length > 0 ? 'chip-warn' : 'chip-ok'}`}>
            内核支持 {data.kernelActions.length} 个
            {data.gap.length > 0 ? ` · 清单差 ${data.gap.length}` : ' · 清单已同步'}
          </span>
        ) : (
          <span className="chip chip-warn">内核动作集探测不到</span>
        )}
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void probe()}>
          重新探测
        </button>
      </div>

      {data.kernelActions && data.gap.length > 0 ? (
        <div className="tiny" style={{ marginTop: 6, lineHeight: 1.7 }}>
          内核有、但本机基线里没有的动作（基线落后于内核，需重新生成清单）：
          <br />
          <code>{data.gap.join('、')}</code>
        </div>
      ) : null}

      {data.probeError ? (
        <div className="tiny" style={{ marginTop: 6, color: 'var(--warn)' }}>
          探测失败：{data.probeError}
        </div>
      ) : null}

      {data.knownGaps?.length ? (
        <div className="tiny" style={{ marginTop: 6, lineHeight: 1.7 }}>
          {data.knownGaps.map((g) => (
            <div key={g}>· {g}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface Props {
  onToast: (msg: string, kind?: 'ok' | 'info' | 'err') => void;
}

function Group({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }): JSX.Element {
  return (
    <section className="setting-group">
      <div className="setting-group-title">{title}</div>
      {desc ? <p className="setting-group-desc">{desc}</p> : null}
      <div className="card pad">{children}</div>
    </section>
  );
}

function Row({ name, hint, children }: { name: string; hint?: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-name">{name}</div>
        {hint ? <div className="setting-hint">{hint}</div> : null}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

const PERM_LABEL: Record<McpPermission, string> = {
  readonly: '只读',
  mutating: '实例操作',
  config: '改配置'
};

const PERM_HINT: Record<McpPermission, string> = {
  readonly: '查看状态、日志、体检、接入点 —— 不改变任何东西',
  mutating: '启动 / 停止实例、发送消息 —— 会改变运行状态',
  config: '增删改 OneBot 接入点 —— 会改写内核配置'
};

function fmtTs(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function McpPanel({ onToast }: Props): JSX.Element {
  const [state, setState] = useState<McpServiceState | null>(null);
  const [token, setToken] = useState('');
  /** R2：动作覆盖度要按实例探测，所以得先知道有哪些实例。 */
  const [bots, setBots] = useState<Array<{ id: string; name: string; uin: string }>>([]);
  const [audit, setAudit] = useState<McpAuditEntry[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = async (): Promise<void> => {
    try {
      const s = await window.shellApi.mcpState();
      setState(s);
      setAudit(await window.shellApi.mcpAudit(100));
      // R2：动作覆盖度按实例探测，先把实例列表拉出来
      const list = await window.shellApi.botsList();
      setBots(
        list.map((b) => ({ id: b.id, name: b.name, uin: b.uin }))
      );
    } catch (err) {
      onToast(`读取 MCP 状态失败：${(err as Error).message}`, 'err');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const apply = async (patch: Partial<{ allowed: McpPermission[]; allowWithConfirm: boolean; enabled: boolean }>): Promise<void> => {
    setBusy(true);
    try {
      const s = await window.shellApi.mcpUpdate(patch);
      setState(s);
      onToast('MCP 配置已更新', 'ok');
    } catch (err) {
      onToast(`更新失败：${(err as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const togglePerm = (perm: McpPermission, on: boolean): void => {
    if (!state) return;
    const next = on ? [...new Set([...state.allowed, perm])] : state.allowed.filter((p) => p !== perm);
    void apply({ allowed: next });
  };

  const showToken = async (): Promise<void> => {
    try {
      setToken(await window.shellApi.mcpToken());
    } catch (err) {
      onToast(`读取 token 失败：${(err as Error).message}`, 'err');
    }
  };

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      onToast('已复制到剪贴板', 'ok');
    } catch {
      onToast('复制失败，请手动选中复制', 'info');
    }
  };

  const exportCfg = async (): Promise<void> => {
    try {
      const r = await window.shellApi.mcpExportClientConfig();
      await copy(r.content);
      onToast(`配置已复制，同时写入 ${r.path}`, 'ok');
    } catch (err) {
      onToast(`导出失败：${(err as Error).message}`, 'err');
    }
  };

  if (!state) return <div className="tiny">正在读取 MCP 状态…</div>;

  const endpoint = `http://127.0.0.1:${state.port}/mcp`;

  return (
    <>
      <Group title="AI 调用（MCP）" desc="把本机的机器人能力暴露成 MCP 工具，让 Claude / Cursor 等 AI 客户端直接调用。">
        <Row name="启用 MCP 服务" hint="默认关闭。开启后 AI 客户端才能连上本机端口。">
          <Switch on={state.enabled} onChange={(v) => void apply({ enabled: v })} label="启用 MCP 服务" />
        </Row>
        <Row name="服务状态" hint="端口只监听 127.0.0.1，不接受局域网访问。">
          <span className={`chip ${state.running ? 'chip-ok' : 'chip-warn'}`}>
            {state.running ? '运行中' : state.enabled ? '已开启但未运行' : '已关闭'}
          </span>
          {state.running ? <code className="tiny" style={{ marginLeft: 8 }}>{endpoint}</code> : null}
        </Row>
        <Row name="可用工具" hint="按授权级别分组统计。">
          <span className="tiny">
            共 {state.tools.total} 个 · 只读 {state.tools.readonly} · 操作 {state.tools.mutating} · 配置 {state.tools.config}
          </span>
        </Row>
      </Group>

      <Group title="授权级别" desc="分级授权：只读默认开；实例操作与改配置要你自己开。">
        {(Object.keys(PERM_LABEL) as McpPermission[]).map((p) => (
          <Row key={p} name={PERM_LABEL[p]} hint={PERM_HINT[p]}>
            <Switch
              on={state.allowed.includes(p)}
              onChange={(v) => togglePerm(p, v)}
              label={`允许${PERM_LABEL[p]}`}
            />
          </Row>
        ))}
        <Row name="每次操作需确认" hint="开启后，即便授权了操作 / 配置级别，每次调用也会先请求确认。">
          <Switch
            on={state.allowWithConfirm}
            onChange={(v) => void apply({ allowWithConfirm: v })}
            label="每次操作需确认"
          />
        </Row>
      </Group>

      <Group
        title="动作覆盖"
        desc="OneBot 动作的覆盖情况。缺口 = 内核支持但本机未内置的动作 —— 缺口是探测出来的，不靠人工清单。"
      >
        {bots.length === 0 ? (
          <div className="tiny">还没有实例。</div>
        ) : (
          bots.map((b) => (
            <CoverageRow key={b.id} botId={b.id} name={b.name || b.uin || b.id} />
          ))
        )}
      </Group>

      <Group title="连接凭据" desc="每次请求都要带 Bearer token；泄露等于让别人能操控你的机器人。">
        <Row name="Bearer token">
          {token ? (
            <>
              <code className="tiny" style={{ wordBreak: 'break-all' }}>{token}</code>
              <button className="btn" style={{ marginLeft: 8 }} onClick={() => void copy(token)}>复制</button>
            </>
          ) : (
            <button className="btn" onClick={() => void showToken()}>显示</button>
          )}
        </Row>
        <Row name="重新生成 token" hint="生成后旧 token 立即失效，需要同步更新 AI 客户端配置。">
          <button
            className="btn"
            disabled={busy}
            onClick={() => void window.shellApi.mcpRotateToken().then((t) => { setToken(t); onToast('token 已重新生成', 'ok'); })}
          >
            重新生成
          </button>
        </Row>
        <Row name="导出客户端配置" hint="生成可直接粘进 AI 客户端的 mcpServers 配置。">
          <button className="btn" onClick={() => void exportCfg()}>导出</button>
        </Row>
      </Group>

      <Group title="调用审计" desc="每一次 AI 调用都会落盘：工具名、参数（凭据已遮蔽）、是否放行、结果与耗时。">
        <div className="log-box" style={{ marginTop: 10, height: 260 }}>
          {audit.length === 0 ? (
            <div className="tiny">还没有 AI 调用记录。</div>
          ) : (
            audit.map((a, i) => (
              <div key={`${a.ts}-${i}`} style={{ padding: '3px 0', borderBottom: '1px solid rgba(255,255,255,.05)' }}>
                <span className={`chip ${a.allowed ? 'chip-ok' : 'chip-warn'}`}>
                  {a.allowed ? (a.needsConfirm ? '已确认' : '放行') : '拒绝'}
                </span>{' '}
                <code>{a.tool}</code>{' '}
                <span className="chip">{PERM_LABEL[a.permission]}</span>{' '}
                <span className="tiny">{fmtTs(a.ts)} · {a.durationMs}ms · {a.source}</span>
                {a.error ? <div className="tiny" style={{ color: 'var(--err)' }}>{a.error}</div> : null}
              </div>
            ))
          )}
        </div>
        <div style={{ marginTop: 10 }}>
          <button
            className="btn"
            onClick={() => void window.shellApi.mcpClearAudit().then((n) => { void refresh(); onToast(`已清空 ${n} 个审计文件`, 'ok'); })}
          >
            清空审计
          </button>
        </div>
      </Group>
    </>
  );
}
