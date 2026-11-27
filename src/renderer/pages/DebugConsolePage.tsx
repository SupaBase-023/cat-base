import { useEffect, useMemo, useRef, useState } from 'react';
import type { OneBotActionDef, OneBotDebugResult, OneBotDebugTarget, Bot } from '../../shared/types';
import { Card, Chip, Empty, Icon, PageHead } from '../ui';

interface Props {
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

/** 参数值：字符串，提交时主进程会做类型收敛（纯文本保留原样）。 */
type ParamValues = Record<string, string>;

export function DebugConsolePage({ onToast }: Props): JSX.Element {
  const [bots, setBots] = useState<Bot[]>([]);
  const [actions, setActions] = useState<OneBotActionDef[]>([]);
  const [botId, setBotId] = useState<string>('');
  const [action, setAction] = useState<string>('');
  const [params, setParams] = useState<ParamValues>({});
  const [result, setResult] = useState<OneBotDebugResult | null>(null);
  const [target, setTarget] = useState<OneBotDebugTarget | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [eventsOn, setEventsOn] = useState(false);
  const [showEvents, setShowEvents] = useState(false);
  const eventsRef = useRef<HTMLPreElement>(null);

  const api = window.shellApi;

  // 加载 Bot 列表
  useEffect(() => {
    void api.botsList().then(setBots).catch(() => setBots([]));
  }, [api]);

  // 默认选中第一个 Bot
  useEffect(() => {
    if (!botId && bots.length > 0) setBotId(bots[0].id);
  }, [bots, botId]);

  useEffect(() => {
    void api.onebotDebugActions().then(setActions).catch(() => setActions([]));
  }, [api]);

  // Bot 切换时刷新目标
  useEffect(() => {
    if (!botId) { setTarget(null); return; }
    void api.onebotDebugTarget(botId).then(setTarget).catch(() => setTarget(null));
  }, [api, botId]);

  const current = actions.find((a) => a.action === action) ?? null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => a.action.toLowerCase().includes(q) || a.label.includes(q));
  }, [actions, search]);

  const selectAction = (a: OneBotActionDef): void => {
    setAction(a.action);
    const init: ParamValues = {};
    for (const f of a.fields) init[f.key] = '';
    setParams(init);
    setResult(null);
  };

  const call = async (): Promise<void> => {
    if (!botId || !current) return;
    setLoading(true);
    setResult(null);
    try {
      // 值类型收敛：数字字段尝试转 number，其余保留字符串
      const parsed: Record<string, unknown> = {};
      for (const f of current.fields) {
        const v = params[f.key] ?? '';
        if (v === '') { if (f.required) parsed[f.key] = v; continue; }
        const num = Number(v);
        parsed[f.key] = (v !== '' && Number.isFinite(num) && !/^\s*0+[0-9]/.test(v) && /^-?\d+$/.test(v.trim()))
          ? num : v;
      }
      const r = await api.onebotDebugCall({ botId, action: current.action, params: parsed });
      setResult(r);
    } catch (err) {
      setResult({ ok: false, status: null, body: '', reason: (err as Error).message, elapsedMs: 0 });
    } finally {
      setLoading(false);
    }
  };

  const toggleEvents = async (): Promise<void> => {
    if (eventsOn) {
      await api.onebotDebugEventsStop();
      setEventsOn(false);
    } else {
      const r = await api.onebotDebugEventsStart(botId);
      if (!r.ok) { onToast(r.reason ?? '无法订阅事件流', 'err'); return; }
      setEventsOn(true);
      setShowEvents(true);
      setEvents([]);
    }
  };

  // 事件流订阅
  useEffect(() => {
    const off = api.onOnebotDebugEvent(({ text }) => {
      setEvents((prev) => [...prev.slice(-2000), text]);
    });
    return () => { off(); void api.onebotDebugEventsStop(); };
  }, [api]);

  // 事件流自动滚到底
  useEffect(() => {
    if (showEvents && eventsRef.current) eventsRef.current.scrollTop = eventsRef.current.scrollHeight;
  }, [events, showEvents]);

  // 组件卸载时停事件流
  useEffect(() => () => { void api.onebotDebugEventsStop(); }, [api]);

  let resultBody: string | null = null;
  if (result) {
    try {
      resultBody = JSON.stringify(JSON.parse(result.body), null, 2);
    } catch {
      resultBody = result.body;
    }
  }

  return (
    <div className="page">
      <PageHead
        eyebrow="ONEBOT DEBUG"
        title="OneBot 调试台"
        desc="直接调用 OneBot 11 接口：查接口、填参数、看回包，并订阅实时事件流。目标取自已启用并重启生效的 HTTP 服务器接入点。"
        actions={
          <>
            <select className="input" style={{ width: 180 }} value={botId}
              onChange={(e) => setBotId(e.target.value)}>
              {bots.length === 0 ? <option value="">没有 Bot</option> : null}
              {bots.map((b) => (
                <option key={b.id} value={b.id}>{b.name}{b.uin ? `（${b.uin}）` : ''}</option>
              ))}
            </select>
          </>
        }
      />

      {target && !target.ok ? (
        <Card style={{ marginBottom: 12 }}>
          <div className="row" style={{ gap: 8 }}>
            <Icon name="alert" size={16} />
            <span className="strong">{target.reason}</span>
          </div>
        </Card>
      ) : null}

      <div className="debug-grid">
        {/* 左侧：接口列表 */}
        <Card className="debug-left">
          <div className="debug-search">
            <input className="input" placeholder="搜索接口（action / 中文名）" value={search}
              onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="debug-action-list">
            {filtered.length === 0 ? (
              <Empty icon="list" text="没有匹配的接口" />
            ) : filtered.map((a) => (
              <button key={a.action}
                className={`debug-action${a.action === action ? ' active' : ''}`}
                onClick={() => selectAction(a)}>
                <span className="debug-action-label">{a.label}</span>
                <span className="debug-action-name">{a.action}</span>
              </button>
            ))}
          </div>
        </Card>

        {/* 右侧：参数 + 回包 / 事件 */}
        <div className="debug-right">
          <Card>
            {!current ? (
              <Empty icon="link" text="从左侧选择一个接口" hint="选好后在这里填参数并调用" />
            ) : (
              <>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                  <div>
                    <div className="strong">{current.label}</div>
                    <div className="tiny" style={{ fontFamily: 'JetBrains Mono, monospace' }}>{current.action}</div>
                  </div>
                  <button className="btn btn-primary" disabled={loading || !target?.ok}
                    onClick={() => void call()}>
                    <Icon name="play" size={14} /> {loading ? '调用中…' : '调用'}
                  </button>
                </div>

                {current.fields.length === 0 ? (
                  <div className="tiny">此接口无需参数。</div>
                ) : (
                  <div className="debug-form">
                    {current.fields.map((f) => (
                      <label key={f.key} className="field">
                        <span className="field-label">
                          {f.label}{f.required ? <span className="req"> *</span> : null}
                        </span>
                        <input className="input" value={params[f.key] ?? ''}
                          placeholder={f.placeholder ?? f.hint ?? ''}
                          onChange={(e) => setParams((p) => ({ ...p, [f.key]: e.target.value }))} />
                      </label>
                    ))}
                  </div>
                )}

                {target?.ok ? (
                  <div className="tiny" style={{ marginTop: 10 }}>
                    目标：<code>{target.baseUrl}</code>{target.hasToken ? ' · 已带 token' : ' · 无鉴权'}
                  </div>
                ) : null}
              </>
            )}
          </Card>

          {/* 回包 / 事件流切换 */}
          <Card className="debug-output">
            <div className="seg" style={{ marginBottom: 10 }}>
              <button className={!showEvents ? 'active' : ''} onClick={() => setShowEvents(false)}>回包</button>
              <button className={showEvents ? 'active' : ''} onClick={() => setShowEvents(true)}>事件流</button>
              <div className="spacer" />
              <button className="btn btn-sm" disabled={!botId}
                onClick={() => void toggleEvents()}>
                {eventsOn ? '停止事件流' : '订阅事件流'}
              </button>
            </div>

            {!showEvents ? (
              result === null ? (
                <Empty icon="info" text="还没有调用" hint="填好参数点「调用」，回包会显示在这里" />
              ) : (
                <div className="debug-result">
                  <div className="row" style={{ gap: 8, marginBottom: 8 }}>
                    <Chip kind={result.ok ? 'ok' : 'danger'}>
                      {result.ok ? '成功' : '失败'}
                    </Chip>
                    {result.status !== null ? <Chip kind="plain">HTTP {result.status}</Chip> : null}
                    <Chip kind="plain">{result.elapsedMs}ms</Chip>
                  </div>
                  {result.reason ? <div className="tiny" style={{ color: 'var(--danger)' }}>{result.reason}</div> : null}
                  <pre className="debug-pre">{resultBody ?? '(空回包)'}</pre>
                </div>
              )
            ) : (
              <div className="debug-events">
                {!eventsOn && events.length === 0 ? (
                  <Empty icon="cloud" text="事件流未订阅" hint="点上方「订阅事件流」，内核会持续推送消息、通知、请求等事件" />
                ) : (
                  <pre className="debug-pre debug-events-pre" ref={eventsRef}>
                    {events.length === 0 ? '等待事件…' : events.join('')}
                  </pre>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
