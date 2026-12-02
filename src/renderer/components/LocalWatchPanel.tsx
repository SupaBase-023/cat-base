/**
 * 设置页的「本地掉线监控」面板（R3 · G-2）。
 *
 * ## 这个面板要回答的三个问题
 * 1. **开没开** —— 关着就什么都不探测。
 * 2. **谁会收到通知** —— 桌面通知 / webhook（可都开）。
 * 3. **现在是什么状态** —— 每个 Bot 的进程层与账号层，以及最近一次投递成没成功。
 *
 * 第 3 点最容易被忽略：开了监控却没收到通知时，用户第一个怀疑是「功能坏了」，
 * 实际上常常是 webhook 地址填错或 Bot 从来没上线过。
 */
import { useEffect, useState } from 'react';
import type { LocalWatchSettings, LocalWatchSnapshot } from '../../shared/types';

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

const LOGIN_LABEL: Record<string, string> = {
  LOGGED_IN: '在线',
  LOGGED_OUT: '已掉线',
  UNKNOWN: '未知'
};

function fmtTs(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function LocalWatchPanel({ onToast }: Props): JSX.Element {
  const [settings, setSettings] = useState<LocalWatchSettings | null>(null);
  const [state, setState] = useState<LocalWatchSnapshot | null>(null);
  const [webhook, setWebhook] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async (): Promise<void> => {
    try {
      const [s, st] = await Promise.all([window.shellApi.localWatchSettings(), window.shellApi.localWatchState()]);
      setSettings(s);
      setState(st);
      setWebhook((prev) => (prev === '' ? s.webhook : prev));
    } catch (err) {
      onToast(`读取监控状态失败：${(err as Error).message}`, 'err');
    }
  };

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      void window.shellApi.localWatchState().then(setState).catch(() => { /* 忽略 */ });
    }, 5000);
    return () => clearInterval(t);
  }, []);

  const apply = async (patch: Partial<LocalWatchSettings>): Promise<void> => {
    setBusy(true);
    try {
      const r = await window.shellApi.localWatchUpdate(patch);
      setSettings(r.settings);
      setState(r.state);
      onToast('监控设置已保存', 'ok');
    } catch (err) {
      onToast(`保存失败：${(err as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const testWebhook = async (): Promise<void> => {
    if (!webhook.trim()) {
      onToast('先填 webhook 地址', 'info');
      return;
    }
    setBusy(true);
    try {
      const r = await window.shellApi.localWatchTestWebhook(webhook.trim(), secret);
      onToast(r.ok ? '测试通知已投递成功' : `测试失败：${r.reason ?? '未知原因'}`, r.ok ? 'ok' : 'err');
    } catch (err) {
      onToast(`测试失败：${(err as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  if (!settings) return <div className="tiny">正在读取监控设置…</div>;

  const botEntries = Object.entries(state?.bots ?? {});

  return (
    <>
      <Group
        title="本地掉线监控"
        desc="Bot 掉线时通知你。默认关闭 —— 开启后会周期性探测 WebUI 的登录态。"
      >
        <Row name="启用监控" hint="关掉就完全不探测，不产生任何请求。">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={busy}
            onChange={(e) => void apply({ enabled: e.target.checked })}
          />
        </Row>
        <Row name="桌面通知" hint="用系统通知弹窗提醒。">
          <input
            type="checkbox"
            checked={settings.desktopNotify}
            disabled={busy || !settings.enabled}
            onChange={(e) => void apply({ desktopNotify: e.target.checked })}
          />
        </Row>
        <Row name="掉线后恢复也通知" hint="只关心掉线的话可以关掉。">
          <input
            type="checkbox"
            checked={settings.notifyRecovered}
            disabled={busy || !settings.enabled}
            onChange={(e) => void apply({ notifyRecovered: e.target.checked })}
          />
        </Row>
        <Row name="探测间隔" hint="秒。最小 5 秒。">
          <input
            type="number"
            min={5}
            max={3600}
            value={settings.intervalSec}
            disabled={busy || !settings.enabled}
            onChange={(e) => void apply({ intervalSec: Number(e.target.value) })}
          />
        </Row>
        <Row name="掉线通知防抖" hint="秒。同一个 Bot 两次掉线通知的最小间隔，0 = 不防抖。">
          <input
            type="number"
            min={0}
            max={86400}
            value={settings.debounceSec}
            disabled={busy || !settings.enabled}
            onChange={(e) => void apply({ debounceSec: Number(e.target.value) })}
          />
        </Row>
      </Group>

      <Group
        title="Webhook 通知"
        desc="掉线时 POST 一条 JSON 到你的地址。留空则只走桌面通知。密钥会加密存储。"
      >
        <Row name="Webhook 地址" hint="http(s)://… 会收到 POST JSON：event / time / host / source / bot / message。">
          <input
            type="text"
            style={{ minWidth: 260 }}
            placeholder="https://example.com/hook"
            value={webhook}
            disabled={busy}
            onChange={(e) => setWebhook(e.target.value)}
            onBlur={() => {
              if (webhook !== settings.webhook) void apply({ webhook: webhook.trim() });
            }}
          />
        </Row>
        <Row name="Bearer 密钥" hint="留空则不带鉴权头。加密存储，不会在界面上回显。">
          <input
            type="password"
            style={{ minWidth: 260 }}
            placeholder={settings.webhookSecret ? '（已设置）' : '（未设置）'}
            value={secret}
            disabled={busy}
            onChange={(e) => setSecret(e.target.value)}
            onBlur={() => {
              if (secret !== '') void apply({ webhookSecret: secret }).then(() => setSecret(''));
            }}
          />
        </Row>
        <Row name="测试" hint="发一条 event=test 的测试通知，不会改变任何 Bot 状态。">
          <button className="btn" disabled={busy || !webhook.trim()} onClick={() => void testWebhook()}>
            发送测试
          </button>
        </Row>
      </Group>

      <Group
        title="离线自动重启"
        desc="Bot 掉线后自动把它拉起来。默认关闭 —— 它会真的启动 QQ 进程。"
      >
        <Row name="启用自动重启" hint="掉线后按下面的延迟与次数上限自动重启。">
          <input
            type="checkbox"
            checked={settings.autoRestartEnabled}
            disabled={busy || !settings.enabled}
            onChange={(e) => void apply({ autoRestartEnabled: e.target.checked })}
          />
        </Row>
        <Row name="重启延迟" hint="掉线后等多少秒再重启。给内核留出自愈时间。0 = 立即。">
          <input
            type="number"
            min={0}
            max={86400}
            value={settings.autoRestartDelaySec}
            disabled={busy || !settings.enabled || !settings.autoRestartEnabled}
            onChange={(e) => void apply({ autoRestartDelaySec: Number(e.target.value) })}
          />
        </Row>
        <Row name="最大重启次数" hint="连续最多重启几次。超过就停止并通知你 —— 防止内核起不来时无限重启。0 = 不限。">
          <input
            type="number"
            min={0}
            max={50}
            value={settings.autoRestartMaxCount}
            disabled={busy || !settings.enabled || !settings.autoRestartEnabled}
            onChange={(e) => void apply({ autoRestartMaxCount: Number(e.target.value) })}
          />
        </Row>
        <Row name="重启宽限期" hint="重启后多少秒内不判定「又掉线」。避免刚拉起来就被判失败。">
          <input
            type="number"
            min={0}
            max={3600}
            value={settings.autoRestartGraceSec}
            disabled={busy || !settings.enabled || !settings.autoRestartEnabled}
            onChange={(e) => void apply({ autoRestartGraceSec: Number(e.target.value) })}
          />
        </Row>
        <div className="tiny" style={{ marginTop: 6 }}>
          只有**本来就在运行**的 Bot 会被自动重启 —— 从没启动过的不会被拉起来。
          Bot 恢复在线后，连续重启计数自动清零。
        </div>
      </Group>

      <Group title="当前状态" desc="每个 Bot 的两层信号。账号层是主判据 —— 进程活着不代表 QQ 在线。">
        <div className="tiny" style={{ marginBottom: 8 }}>
          {state?.running ? '监控运行中' : '监控未运行'}
          {state?.lastRunAt ? ` · 上次检测 ${fmtTs(state.lastRunAt)}` : ''}
        </div>
        {botEntries.length === 0 ? (
          <div className="tiny">还没有探测到 Bot。</div>
        ) : (
          botEntries.map(([id, b]) => (
            <div key={id} style={{ padding: '4px 0' }}>
              <code>{id}</code>{' '}
              <span className={`chip ${b.proc === 'UP' ? 'chip-ok' : 'chip-warn'}`}>
                进程 {b.proc === 'UP' ? '运行中' : '未运行'}
              </span>{' '}
              <span className={`chip ${b.login === 'LOGGED_IN' ? 'chip-ok' : b.login === 'LOGGED_OUT' ? 'chip-warn' : ''}`}>
                账号 {LOGIN_LABEL[b.login] ?? b.login}
              </span>
              {b.lastNotifyAt ? <span className="tiny"> · 上次通知 {fmtTs(b.lastNotifyAt)}</span> : null}
            </div>
          ))
        )}
        {state?.lastDelivery ? (
          <div className="tiny" style={{ marginTop: 8 }}>
            最近投递：
            {state.lastDelivery.event === 'offline'
              ? '掉线'
              : state.lastDelivery.event === 'recovered'
                ? '恢复'
                : '自动重启已停止'}{' '}
            · {state.lastDelivery.bot} · {fmtTs(state.lastDelivery.at)} ·{' '}
            {state.lastDelivery.ok ? '成功' : `失败${state.lastDelivery.detail ? `（${state.lastDelivery.detail}）` : ''}`}
          </div>
        ) : null}
        {Object.keys(state?.pending ?? {}).length > 0 ? (
          <div className="tiny" style={{ marginTop: 6 }}>
            自动重启计划：
            {Object.entries(state?.pending ?? {})
              .map(([id, p]) => {
                const left = Math.max(0, Math.round((p.dueAt - Date.now()) / 1000));
                return p.exhausted
                  ? `${id}：已用尽次数，停止自动重启`
                  : `${id}：已尝试 ${p.attempts} 次，${left}s 后重启`;
              })
              .join('　')}
          </div>
        ) : null}
        <div style={{ marginTop: 10 }}>
          <button className="btn" disabled={busy || !settings.enabled} onClick={() => void window.shellApi.localWatchCheckNow().then(setState)}>
            立即检测
          </button>
        </div>
      </Group>
    </>
  );
}
