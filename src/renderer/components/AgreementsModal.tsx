/**
 * 协议同意弹窗（R3 · G-4）。
 *
 * ## 为什么要单独一个组件
 * 协议同意和引导是**两件事**：
 * - 协议是**一次性的法律确认**，必须显式同意，不能「跳过」
 * - 引导是**使用引导**，可以随时跳过、随时重新打开
 *
 * 混在一起会导致用户想跳过引导时被迫同意协议，或者反过来。
 */
import { useState } from 'react';
import type { AgreementDocument } from '../../shared/types';

interface Props {
  documents: AgreementDocument[];
  version: string;
  /** 同意 */
  onAccept: () => void;
  /** 关闭（未同意时不应允许关闭） */
  onClose?: () => void;
  /** 是否允许关闭（重新查看协议时允许） */
  closable?: boolean;
}

export function AgreementsModal({ documents, version, onAccept, onClose, closable = false }: Props): JSX.Element {
  const [expanded, setExpanded] = useState<string | null>(documents[0]?.id ?? null);
  const [checked, setChecked] = useState(false);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--scrim)',
        display: 'grid',
        placeItems: 'center',
        zIndex: 100,
        padding: 24
      }}
      role="dialog"
      aria-modal="true"
      aria-label="协议同意"
    >
      <div
        className="card"
        style={{
          width: 'min(720px, 100%)',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0
        }}
      >
        <div className="modal-head">
          <div className="modal-heading">
            <div className="modal-title">协议与声明</div>
            <div className="modal-subtitle">
              版本 {version} · 这是首次使用，需要先确认以下内容
            </div>
          </div>
          {closable && onClose ? (
            <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="关闭">
              ✕
            </button>
          ) : null}
        </div>

        <div className="modal-body" style={{ overflowY: 'auto' }}>
          {documents.map((d) => (
            <div key={d.id} style={{ border: '1px solid var(--line-2)', borderRadius: 'var(--r)' }}>
              <button
                className="link-btn"
                style={{ width: '100%', textAlign: 'left', padding: '10px 12px' }}
                onClick={() => setExpanded((cur) => (cur === d.id ? null : d.id))}
              >
                {expanded === d.id ? '▾' : '▸'} {d.title}
              </button>
              {expanded === d.id ? (
                <pre
                  style={{
                    margin: 0,
                    padding: '0 14px 12px',
                    whiteSpace: 'pre-wrap',
                    fontSize: 12.5,
                    lineHeight: 1.75,
                    color: 'var(--text-2)',
                    fontFamily: 'var(--mono)'
                  }}
                >
                  {d.body}
                </pre>
              ) : null}
            </div>
          ))}

          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 14, fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span>
              我已阅读并同意上述内容。本应用是桌面外壳，不包含 QQ 与机器人内核运行时；
              下游协议端由我自行部署，其授权条款由我自行确认。
            </span>
          </label>
        </div>

        <div className="modal-foot">
          <button
            className="btn btn-primary"
            disabled={!checked}
            onClick={onAccept}
          >
            同意并继续
          </button>
        </div>
      </div>
    </div>
  );
}
