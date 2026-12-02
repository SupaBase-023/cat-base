/**
 * 设置页的「凭据加密」面板（R3 · G-1）。
 *
 * ## 为什么要有这个面板
 * 凭据改成 safeStorage 加密后，用户需要一个**能看见**的状态：
 * - 现在到底加没加密？
 * - 哪些文件还有明文残留？
 * - 为什么我的 token 突然没了（换了 Windows 用户 → DPAPI 解不开）？
 *
 * 没有这个面板，上面三件事只能靠读日志猜。
 */
import { useEffect, useState } from 'react';
import type { SecretStatus } from '../../shared/types';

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

export function SecretPanel({ onToast }: Props): JSX.Element {
  const [status, setStatus] = useState<SecretStatus | null>(null);

  const refresh = async (): Promise<void> => {
    try {
      setStatus(await window.shellApi.secretStatus());
    } catch (err) {
      onToast(`读取凭据状态失败：${(err as Error).message}`, 'err');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  if (!status) return <div className="tiny">正在读取凭据状态…</div>;

  const plainTotal = status.files.reduce((n, f) => n + f.plain, 0);
  const encTotal = status.files.reduce((n, f) => n + f.enc, 0);

  return (
    <>
      <Group
        title="凭据加密"
        desc="WebUI token、接入点 token、MCP token 存在用户目录里，改用 Windows DPAPI 加密后落盘。"
      >
        <Row name="系统凭据加密" hint="Windows 上由 DPAPI 提供，密文绑定当前用户。">
          <span className={`chip ${status.available ? 'chip-ok' : 'chip-warn'}`}>
            {status.available ? '可用' : '不可用'}
          </span>
        </Row>
        <Row name="凭据现状" hint="已加密 / 仍为明文的字段数。">
          <span className="tiny">
            已加密 {encTotal} 项
            {plainTotal > 0 ? ` · 仍有 ${plainTotal} 项明文` : ' · 无明文残留'}
          </span>
        </Row>
        {status.warnings.map((w) => (
          <Row key={w} name="提示">
            <span className="tiny" style={{ color: 'var(--warn)' }}>{w}</span>
          </Row>
        ))}
        <Row name="凭据文件" hint="每个文件里已加密与仍明文的字段数。">
          <span className="tiny">
            {status.files
              .filter((f) => f.exists)
              .map((f) => `${f.file}：${f.enc} 加密 / ${f.plain} 明文`)
              .join('　') || '暂无凭据文件'}
          </span>
        </Row>
        <Row name="刷新状态">
          <button className="btn" onClick={() => void refresh()}>刷新</button>
        </Row>
      </Group>

      <Group title="关于凭据加密" desc="换机器、换 Windows 用户、重装系统后怎么办">
        <div className="tiny" style={{ lineHeight: 1.7 }}>
          DPAPI 密文<strong>绑定当前 Windows 用户</strong>，所以：
          <br />
          · 换用户 / 换机器后旧密文解不开 → 对应凭据会变空，<strong>需要在界面里重新填一次</strong>；
          <br />
          · 迁移到新机器前请先在「机器人」页确认 token 已填好；
          <br />
          · 导出的配置包<strong>不含</strong>任何凭据（token 会被清空），这是有意的；
          <br />
          · 迁移时原文件会留一份 <code>.bak-时间戳</code> 备份。
        </div>
      </Group>
    </>
  );
}
