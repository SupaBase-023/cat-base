import { useState } from 'react';
import type { ComponentInfo, MetricsPoint, RemoteSecret, StatusSnapshot, V3Snapshot } from '../../shared/types';
import type { Route } from '../App';
import { AreaChart, Card, Chip, Dot, Icon, Mascot, Modal, fmtTime } from '../ui';
import { buildBotStatusRows, formatAge, summarizeBotRows } from '../../shared/bot-status-view';
import type { BotStatusRow } from '../../shared/bot-status-view';

interface Props {
  status: StatusSnapshot | null;
  v3: V3Snapshot | null;
  components: ComponentInfo[];
  onGo: (r: Route) => void;
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

function seriesOf(series: MetricsPoint[] | undefined, pick: (p: MetricsPoint) => number): number[] {
  if (!series || series.length === 0) return [0, 0];
  return series.map(pick);
}

export function OverviewPage({ status, v3, components, onGo, onToast }: Props): JSX.Element {
  const metrics = v3?.metrics;
  const cpuSeries = seriesOf(v3?.series, (p) => p.cpu);
  const memSeries = seriesOf(v3?.series, (p) => p.mem);
  const napcat = components.find((c) => c.name.includes('NapCat'));
  const qq = components.find((c) => c.name.includes('QQ'));
  /**
   * status.instances 现在由 Bot 派生（status.ts 直接读 bots.json + 托管进程），
   * 所以这里的「机器人」就是真的 Bot 数量 —— 之前统计的是旧 Instance，永远是 0。
   */
  const running = status?.instances.filter((i) => i.runtime.status === 'running' || i.runtime.status === 'needsSelection' || i.runtime.processCount > 0) ?? [];
  const totalBots = status?.instances.length ?? 0;
  /**
   * 对外接入点总数（D10）：来自状态快照里的 runtime.endpointCount —— 它的唯一来源是
   * `<runtimeRoot>/config/onebot11_<uin>.json`。以前打 `/api/OneBot/GetOneBotList` 永远 404，
   * 概览上「0 路」是假的。
   */
  const endpointEnabled = status?.instances.reduce((sum, i) => sum + i.runtime.endpointCount, 0) ?? 0;
  const endpointTotal = status?.instances.reduce((sum, i) => sum + i.runtime.endpointTotal, 0) ?? 0;
  const notices = (v3?.tasks ?? []).slice(0, 6);
  const noInstances = totalBots === 0;
  /**
   * P2-11：本机 + 远端 Bot 统一成一份行列表。
   *
   * 刻意**不**复用上面 running/totalBots 那套计数 —— 那是「本机 Bot 档案」的口径，
   * 远端 Bot 不在 bots.json 里，混进去会污染「机器人页」的语义。这里单独算。
   */
  const botRows = buildBotStatusRows(status?.instances, status?.remoteBots, status?.updatedAt ?? Date.now());
  const botSummary = summarizeBotRows(botRows);

  /* ---------------- P2-14：远端 Bot 逐个操作入口 ---------------- */
  /** 正在执行的操作（键 = profileId:dir:action），用于行内 loading */
  const [opBusy, setOpBusy] = useState<string | null>(null);
  /** 待输入密码的操作（密码认证的远端不能后台轮询，也拿不到密码） */
  const [opAsk, setOpAsk] = useState<{ row: BotStatusRow; action: 'start' | 'stop' | 'restart' } | null>(null);
  const [opPassword, setOpPassword] = useState('');

  const opVerb = (a: 'start' | 'stop' | 'restart'): string => (a === 'start' ? '启动' : a === 'stop' ? '停止' : '重启');

  /** 真正执行一次远端操作；完成后立刻重新采集状态。 */
  const runRemoteOp = async (
    row: BotStatusRow,
    action: 'start' | 'stop' | 'restart',
    secret?: RemoteSecret
  ): Promise<void> => {
    if (!row.profileId || !row.dir) {
      onToast('这条记录缺少远端档案或目录信息，无法操作', 'err');
      return;
    }
    const key = `${row.profileId}:${row.dir}:${action}`;
    setOpBusy(key);
    try {
      const r = await window.shellApi.remoteBotControl(row.profileId, row.dir, action, secret);
      if (r.ok) onToast(`已${opVerb(action)}「${row.name}」`, 'ok');
      else onToast(`${opVerb(action)}失败：${r.reason ?? '未知原因'}`, 'err');
    } catch (err) {
      onToast(`${opVerb(action)}失败：${(err as Error).message}`, 'err');
    } finally {
      setOpBusy(null);
      // 状态是慢轮询（15s），这里主动重采一次，操作完立刻能看到结果
      void window.shellApi.remoteStatusRefresh().catch(() => undefined);
    }
  };

  /**
   * 点按钮后的分流：
   * - 密钥认证的远端 → 直接执行（私钥在档案里）
   * - 密码认证的远端 → 先要密码（密码不落盘，后台轮询拿不到，只能问用户要）
   */
  const beginRemoteOp = (row: BotStatusRow, action: 'start' | 'stop' | 'restart'): void => {
    const profile = v3?.remotes.find((r) => r.id === row.profileId);
    if (!profile || profile.authMethod === 'password') {
      setOpPassword('');
      setOpAsk({ row, action });
      return;
    }
    void runRemoteOp(row, action);
  };

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-body">
          <div className="hero-eyebrow"><span className="hero-live" /> CONTROL DECK · 控制中枢</div>
          <h1 className="hero-title">控制台已就绪</h1>
          <p className="hero-desc">统一管理运行时、账号与接入点。当前 {totalBots} 只 Bot 档案，{running.length} 只在线，{endpointEnabled}/{endpointTotal} 条接入点已启用。</p>
          <div className="hero-stats">
            <span className="hero-stat"><b>{totalBots}</b><i>Bot 档案</i></span>
            <span className="hero-stat"><b>{running.length}</b><i>在线运行</i></span>
            <span className="hero-stat"><b>{endpointEnabled}</b><i>接入点</i></span>
          </div>
          <div className="hero-actions">
            <button className="btn btn-primary" onClick={() => onGo('bots')}>管理 Bot</button>
            <button className="btn" onClick={() => onGo('components')}>检查运行时</button>
          </div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <span className="hero-orbit" />
          <Mascot />
        </div>
      </section>
      <div className="overview-grid">
        <div className="stack">

          {noInstances ? (
            <Card pad>
              <div className="eyebrow">QUICK START · 三步上手</div>
              <div className="steps" style={{ marginTop: 10 }}>
                <div className="step">
                  <div className="step-no">STEP 01</div>
                  <div className="step-title">新建一只 Bot</div>
                  <div className="step-desc">机器人页点「新建 Bot」：选运行时目录 + 填 QQ 号，端口自动分配。</div>
                </div>
                <div className="step">
                  <div className="step-no">STEP 02</div>
                  <div className="step-title">启动并扫码登录</div>
                  <div className="step-desc">保存后会直接给出「立即启动并登录」，等 WebUI 就绪后在内嵌页扫码。</div>
                </div>
                <div className="step">
                  <div className="step-no">STEP 03</div>
                  <div className="step-title">接入 Bot 框架</div>
                  <div className="step-desc">WebUI → 网络配置 → 加反向 WS，指向你的 OneBot 框架地址。</div>
                </div>
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <button className="btn btn-primary btn-sm" onClick={() => onGo('bots')}>去新建 Bot</button>
                <button className="btn btn-sm" onClick={() => onGo('components')}>检查运行时组件</button>
              </div>
            </Card>
          ) : null}

          <Card pad className="hoverable">
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <span className="comp-chip-icon" style={{ color: 'var(--cyan)' }}>
                <Icon name="server" size={18} />
              </span>
              <div className="grow">
                <div className="row" style={{ gap: 8 }}>
                  <span className="strong">远端主机</span>
                  <Chip kind={(v3?.remotes.length ?? 0) > 0 ? 'ok' : 'plain'}>
                    {(v3?.remotes.length ?? 0) > 0 ? `${v3?.remotes.length} 台` : '未配置'}
                  </Chip>
                </div>
                <div className="tiny faint" style={{ marginTop: 4 }}>
                  {(v3?.remotes.length ?? 0) > 0
                    ? '已保存 SSH 档案，可在远端页管理并向远端部署 NapCat。'
                    : '添加 SSH 档案后，可在组件页向远端部署 NapCat。'}
                </div>
              </div>
              <button className="btn btn-sm" onClick={() => onGo('remote')}>管理</button>
            </div>
          </Card>

          <Card>
            <div className="spread" style={{ padding: '16px 18px 6px' }}>
              <span className="strong">Bot 运行状态</span>
              <span className="tiny faint">
                本机 {botSummary.localRunning}/{botSummary.localTotal} · 远端 {botSummary.remoteRunning}/{botSummary.remoteTotal}
                {botSummary.remoteStale > 0 ? `（${botSummary.remoteStale} 条状态已过期）` : ''}
              </span>
            </div>
            <div style={{ padding: '4px 18px 14px' }}>
              {botRows.length === 0 ? (
                <div className="empty" style={{ padding: '28px 8px' }}>
                  <span className="empty-icon"><Icon name="bot" size={26} /></span>
                  <div style={{ color: 'var(--text-2)', fontWeight: 550 }}>还没有任何 Bot</div>
                  <div className="tiny">本机新建一只，或到「远端」页部署到服务器</div>
                </div>
              ) : (
                <>
                  {botRows.map((r) => (
                    <div className="notice" key={r.key}>
                      <Dot state={r.dot} />
                      <div className="grow">
                        <div className="notice-text">
                          {r.name}
                          <span className="tiny faint"> · {r.scope === 'local' ? '本机' : `远端${r.mode === 'docker' ? ' · Docker' : ''}`}</span>
                        </div>
                        <div className="notice-time">
                          {r.detail}
                          {r.subtitle ? ` · ${r.subtitle}` : ''}
                          {r.scope === 'remote' ? ` · ${formatAge(r.ageMs)}${r.stale ? '（已过期）' : ''}` : ''}
                        </div>
                      </div>
                      {r.error ? <Chip kind="warn">{r.error}</Chip> : null}
                      {/* P2-14：远端 Bot 逐个操作入口 —— 不用再跑到远端页 */}
                      {r.scope === 'remote' && r.profileId && r.dir ? (
                        <span className="row" style={{ gap: 4 }}>
                          {(['start', 'stop', 'restart'] as const).map((a) => {
                            const busy = opBusy === `${r.profileId}:${r.dir}:${a}`;
                            return (
                              <button
                                key={a}
                                className="btn btn-sm"
                                disabled={opBusy !== null}
                                title={`${opVerb(a)}远端「${r.name}」`}
                                onClick={() => beginRemoteOp(r, a)}
                              >
                                {busy ? '…' : opVerb(a)}
                              </button>
                            );
                          })}
                        </span>
                      ) : null}
                    </div>
                  ))}
                  <div className="row" style={{ marginTop: 10, gap: 8 }}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        void window.shellApi
                          .remoteStatusRefresh()
                          .then(() => onToast('已重新采集远端状态', 'ok'))
                          .catch((e: Error) => onToast(`采集失败：${e.message}`, 'err'));
                      }}
                    >
                      刷新远端状态
                    </button>
                    <button className="btn btn-sm" onClick={() => onGo('remote')}>去远端页</button>
                  </div>
                </>
              )}
            </div>
          </Card>

          <Card>
            <div className="spread" style={{ padding: '16px 18px 6px' }}>
              <span className="strong">Recent Notices</span>
              <span className="tiny faint">{notices.length === 0 ? '一切正常' : `${notices.length} 条`}</span>
            </div>
            <div style={{ padding: '4px 18px 14px' }}>
              {notices.length === 0 ? (
                <div className="empty" style={{ padding: '36px 8px' }}>
                  <span className="empty-icon"><Icon name="box" size={30} /></span>
                  <div style={{ color: 'var(--text-2)', fontWeight: 550 }}>暂无新通知</div>
                  <div className="tiny">系统状态、更新、事件都会在这里出现</div>
                </div>
              ) : (
                notices.map((t) => (
                  <div className="notice" key={t.id}>
                    <Dot state={t.status === 'failed' ? 'err' : t.status === 'running' ? 'busy' : t.status === 'done' ? 'ok' : 'warn'} />
                    <div className="grow">
                      <div className="notice-text">{t.title}</div>
                      <div className="notice-time">{fmtTime(t.updatedAt)}{t.detail ? ` · ${t.detail}` : ''}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>

        <div className="stack">
          <div className="stack" style={{ gap: 12 }}>
            <Card className="comp-chip hoverable" >
              <span className="comp-chip-icon"><Icon name="box" size={19} /></span>
              <div className="grow">
                <div className="row" style={{ gap: 7 }}>
                  {/* components() 探测的是「活动 Bot 的运行时目录」。一只 Bot 都没有时它必然
                      什么也找不到 —— 这时显示灰态「未选择运行时」，而不是红灯报错。 */}
                  <Dot state={napcat?.installed ? 'ok' : totalBots === 0 ? 'idle' : 'err'} />
                  <span className="comp-chip-name">NapCat</span>
                </div>
                <div className="comp-chip-ver">
                  {napcat?.version && napcat.version !== '未检测到'
                    ? `v${napcat.version}`
                    : napcat?.installed ? '已安装' : totalBots === 0 ? '未选择运行时' : '未检测到'}
                </div>
              </div>
            </Card>
            <Card className="comp-chip hoverable">
              <span className="comp-chip-icon" style={{ color: 'var(--cyan)' }}>
                <Icon name="terminal" size={19} />
              </span>
              <div className="grow">
                <div className="row" style={{ gap: 7 }}>
                  <Dot state={qq?.installed ? 'ok' : totalBots === 0 ? 'idle' : 'err'} />
                  <span className="comp-chip-name">QQ 运行时</span>
                </div>
                <div className="comp-chip-ver">
                  {qq?.version && qq.version !== '未检测到'
                    ? qq.version
                    : qq?.installed ? '已安装' : totalBots === 0 ? '未选择运行时' : '未检测到'}
                </div>
              </div>
            </Card>
          </div>

          <Card>
            <div className="chart-head">
              <span className="chart-title"><Icon name="cpu" size={15} /> CPU</span>
              <span className="chart-value cpu">{Math.round(metrics?.cpu ?? 0)}%</span>
            </div>
            <div className="chart-body">
              <AreaChart values={cpuSeries} color="var(--accent)" />
            </div>
          </Card>

          <Card>
            <div className="chart-head">
              <span className="chart-title"><Icon name="memory" size={15} /> RAM</span>
              <span className="chart-value mem">{Math.round(metrics?.memPercent ?? 0)}%</span>
            </div>
            <div className="chart-body">
              <AreaChart values={memSeries} color="var(--info)" />
            </div>
            <div className="spread tiny faint" style={{ padding: '0 18px 14px' }}>
              <span>{metrics ? `${(metrics.memUsed / 1024 ** 3).toFixed(1)} / ${(metrics.memTotal / 1024 ** 3).toFixed(1)} GB` : '—'}</span>
              <span>{metrics ? `${metrics.cpuCount} 线程` : ''}</span>
            </div>
          </Card>

          <Card pad className="hoverable" >
            <div className="spread">
              <div>
                <div className="small strong">机器人（Bot）</div>
                <div className="tiny faint" style={{ marginTop: 3 }}>
                  {totalBots === 0 ? '还没有 Bot 档案：去「机器人」页新建一只'
                    : running.length > 0 ? `${running.length} / ${totalBots} 只 Bot 正在运行`
                    : `${totalBots} 只 Bot 档案，当前都没在跑`}
                </div>
                <div className="tiny faint" style={{ marginTop: 2 }}>
                  对外接入点 {endpointEnabled} / {endpointTotal} 路已启用
                  {endpointTotal > 0 && endpointEnabled === 0 ? '（框架连不上：至少启用一条）' : ''}
                </div>
              </div>
              <button className="btn btn-sm" onClick={() => onGo('bots')}>去管理</button>
            </div>
          </Card>

          <Card pad className="hoverable">
            <div className="spread">
              <div>
                <div className="small strong">WebUI 控制台</div>
                <div className="tiny faint" style={{ marginTop: 3 }}>内嵌内核 WebUI，登录态自动注入</div>
              </div>
              <button
                className="btn btn-sm"
                onClick={() => {
                  if (!status?.instances.some((i) => i.signals.webui.state === 'ok')) {
                    onToast('WebUI 尚未就绪：请先启动一只 Bot', 'err');
                    onGo('bots');
                    return;
                  }
                  onGo('webui');
                }}
              >
                打开
              </button>
            </div>
          </Card>
        </div>
      </div>

      {/* P2-14：密码认证的远端 —— 密码不落盘，后台轮询拿不到，只能在这里问一次 */}
      {opAsk ? (
        <Modal
          title={`${opVerb(opAsk.action)}远端「${opAsk.row.name}」`}
          subtitle={opAsk.row.dir}
          onClose={() => setOpAsk(null)}
          footer={
            <>
              <button className="btn" onClick={() => setOpAsk(null)}>取消</button>
              <button
                className="btn btn-primary"
                disabled={!opPassword}
                onClick={() => {
                  const { row, action } = opAsk;
                  setOpAsk(null);
                  void runRemoteOp(row, action, { password: opPassword });
                  setOpPassword('');
                }}
              >
                {opVerb(opAsk.action)}
              </button>
            </>
          }
        >
          <div className="field">
            <span className="field-label">SSH 密码</span>
            <input
              className="input"
              type="password"
              autoFocus
              value={opPassword}
              onChange={(e) => setOpPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && opPassword) {
                  const { row, action } = opAsk;
                  setOpAsk(null);
                  void runRemoteOp(row, action, { password: opPassword });
                  setOpPassword('');
                }
              }}
            />
            <span className="field-hint">
              这个远端用的是密码认证，密码不会落盘 —— 每次操作都要重新输入一次。
              换成密钥认证就能一键操作。
            </span>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
