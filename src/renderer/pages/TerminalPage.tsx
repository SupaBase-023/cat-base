import { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { TerminalSession, TerminalCwdKind } from '../../shared/types';
import { Card, Chip, Empty, Icon, PageHead } from '../ui';

interface Props {
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

/** 一个标签页 = 一个 xterm 实例 + 会话元信息。 */
interface Tab {
  session: TerminalSession | { id: string; title: string; error: string };
  term: Terminal;
  fit: FitAddon;
  dispose: () => void;
}

const CWD_OPTIONS: Array<{ kind: TerminalCwdKind; label: string }> = [
  { kind: 'bot', label: 'Bot 运行时' },
  { kind: 'logs', label: '日志目录' },
  { kind: 'home', label: '本机（用户主目录）' }
];

export function TerminalPage({ onToast }: Props): JSX.Element {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<Tab[]>([]);
  tabsRef.current = tabs;

  const api = window.shellApi;

  const attach = useCallback((session: TerminalSession) => {
    const container = document.createElement('div');
    container.className = 'xterm-host';
    container.style.display = 'none';
    hostRef.current?.appendChild(container);

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'JetBrains Mono, Consolas, "Courier New", monospace',
      theme: {
        background: '#12141a',
        foreground: '#d7dae2',
        cursor: '#f283b1',
        selectionBackground: '#3a3f4b'
      },
      convertEol: false
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    fit.fit();

    const dataSub = term.onData((d) => { void api.terminalWrite(session.id, d); });

    const dispose = (): void => {
      dataSub.dispose();
      term.dispose();
      container.remove();
      void api.terminalKill(session.id);
    };

    const tab: Tab = { session, term, fit, dispose };
    setTabs((prev) => [...prev, tab]);
    setActiveId(session.id);
    term.writeln(`\x1b[1;35mNapCat Base 终端\x1b[0m · ${session.title}（cwd: ${session.cwd}）`);
    term.writeln('');
    return tab;
  }, [api]);

  const create = useCallback(async (kind: TerminalCwdKind) => {
    setCreating(true);
    try {
      const r = await api.terminalCreate(kind, undefined);
      if ('error' in r) {
        onToast(r.error, 'err');
        return;
      }
      attach(r);
    } catch (err) {
      onToast(`创建终端失败：${(err as Error).message}`, 'err');
    } finally {
      setCreating(false);
    }
  }, [api, attach, onToast]);

  const close = useCallback((id: string) => {
    setTabs((prev) => {
      const t = prev.find((x) => x.session.id === id);
      t?.dispose();
      const next = prev.filter((x) => x.session.id !== id);
      if (activeId === id) setActiveId(next.length > 0 ? next[next.length - 1].session.id : null);
      return next;
    });
  }, [activeId]);

  // 终端数据流 / 退出事件
  useEffect(() => {
    const offData = api.onTerminalData(({ id, data }) => {
      const t = tabsRef.current.find((x) => x.session.id === id);
      t?.term.write(data);
    });
    const offExit = api.onTerminalExit(({ id, code }) => {
      const t = tabsRef.current.find((x) => x.session.id === id);
      if (t) t.term.writeln(`\r\n\x1b[33m[进程已退出，code=${code ?? 'null'}]\x1b[0m`);
    });
    return () => { offData(); offExit(); };
  }, [api]);

  // 清理所有终端（组件卸载时）
  useEffect(() => () => {
    tabsRef.current.forEach((t) => t.dispose());
  }, []);

  // 切换活动标签时 fit + 显示
  useEffect(() => {
    tabs.forEach((t) => {
      const el = t.term.element?.parentElement;
      if (!el) return;
      el.style.display = t.session.id === activeId ? 'block' : 'none';
    });
    const active = tabs.find((t) => t.session.id === activeId);
    if (active) {
      // 等 DOM 显示后再 fit，避免尺寸为 0
      requestAnimationFrame(() => { try { active.fit.fit(); } catch { /* ignore */ } });
    }
  }, [tabs, activeId]);

  // 窗口尺寸变化时 fit 活动终端
  useEffect(() => {
    const onResize = (): void => {
      const active = tabsRef.current.find((t) => t.session.id === activeId);
      if (active) { try { active.fit.fit(); } catch { /* ignore */ } }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [activeId]);

  return (
    <div className="page">
      <PageHead
        eyebrow="TERMINAL"
        title="终端"
        desc="内嵌终端：查看日志、跑命令、快速排错。默认工作在 Bot 运行时 / 日志目录，也可切到本机主目录。"
        actions={
          <div className="row" style={{ gap: 8 }}>
            {CWD_OPTIONS.map((o) => (
              <button key={o.kind} className="btn" disabled={creating}
                onClick={() => void create(o.kind)}>
                <Icon name="plus" size={14} /> {o.label}
              </button>
            ))}
          </div>
        }
      />

      <Card>
        {tabs.length === 0 ? (
          <Empty icon="terminal" text="还没有终端会话"
            hint="点右上角「Bot 运行时 / 日志目录 / 本机」新建一个终端。注意：这是命令管道（非交互 PTY），vim 等全屏程序不可用。" />
        ) : (
          <div className="term-wrap">
            <div className="term-tabs">
              {tabs.map((t) => (
                <div key={t.session.id}
                  className={`term-tab${t.session.id === activeId ? ' active' : ''}`}
                  onClick={() => setActiveId(t.session.id)}>
                  <Icon name="terminal" size={13} />
                  <span className="term-tab-title">{t.session.title}</span>
                  {'cwd' in t.session ? <span className="term-tab-cwd">{t.session.cwd}</span> : null}
                  <button className="term-tab-close" title="关闭"
                    onClick={(e) => { e.stopPropagation(); close(t.session.id); }}>
                    <Icon name="close" size={12} />
                  </button>
                </div>
              ))}
              {tabs.length === 0 ? null : (
                <div className="term-tab-hint">
                  <Chip kind="plain">命令管道 · 非 PTY</Chip>
                </div>
              )}
            </div>
            <div className="term-host" ref={hostRef} />
          </div>
        )}
      </Card>
    </div>
  );
}
