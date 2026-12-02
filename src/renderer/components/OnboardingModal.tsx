/**
 * 首次启动引导（R3 · G-4）。
 *
 * ## 设计要点
 * - **步骤可自动判定，也可手动标记**。
 *   自动判定不可靠：QQ 装没装是看实例目录的，用户装了 QQ 但还没加实例时判定不出来。
 *   所以两种都支持 —— 自动打勾是省事，手动标记是兜底。
 * - **可跳过**，跳过后从设置页随时能重新打开。
 * - **最后一步是可选的**（对接框架），不阻塞完成。
 * - 每步给一个「去看看」按钮，直接跳到对应页面 —— 引导的价值在于把人送到该去的地方。
 */
import { useState } from 'react';
import type { OnboardingStep } from '../../shared/types';

interface Props {
  steps: OnboardingStep[];
  completed: number;
  total: number;
  /** 跳转到某个页面 */
  onGo: (route: string) => void;
  /** 标记某步完成 */
  onComplete: (id: string) => void;
  /** 取消完成标记 */
  onUncomplete: (id: string) => void;
  /** 跳过引导 */
  onSkip: () => void;
  /** 关闭（完成或跳过） */
  onClose: () => void;
  /** 是否为「重新打开」（重新打开时不强调完成） */
  reopened?: boolean;
}

export function OnboardingModal({
  steps,
  completed,
  total,
  onGo,
  onComplete,
  onUncomplete,
  onSkip,
  onClose,
  reopened = false
}: Props): JSX.Element {
  const [showDone, setShowDone] = useState(false);
  const allRequiredDone = steps.filter((s) => s.required).every((s) => s.done);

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
      aria-label="首次启动引导"
    >
      <div
        className="card"
        style={{
          width: 'min(680px, 100%)',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0
        }}
      >
        <div className="modal-head">
          <div className="modal-heading">
            <div className="modal-title">{reopened ? '使用引导' : '欢迎使用 SnowCatQQ Desktop'}</div>
            <div className="modal-subtitle">
              {reopened ? '随时可以回来再看看这几步' : '跟着这几步跑通第一个机器人，大约需要几分钟'}
            </div>
          </div>
        </div>

        <div className="modal-body" style={{ overflowY: 'auto' }}>
          <div style={{ marginBottom: 12 }}>
            <span className="tiny">
              进度 {completed} / {total}
              {allRequiredDone ? ' · 必需步骤已完成' : ''}
            </span>
          </div>

          {steps.map((s) => (
            <div
              key={s.id}
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'flex-start',
                padding: '11px 12px',
                border: '1px solid var(--line-2)',
                borderRadius: 'var(--r)',
                marginBottom: 8,
                background: s.done ? 'var(--panel-2)' : 'transparent'
              }}
            >
              <span
                className={`chip ${s.done ? 'chip-ok' : 'chip-warn'}`}
                style={{ flexShrink: 0, marginTop: 2 }}
              >
                {s.done ? '已完成' : '待办'}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}>
                  {s.title}
                  {s.required ? '' : '（可选）'}
                </div>
                <div className="tiny" style={{ marginTop: 3, lineHeight: 1.6 }}>
                  {s.desc}
                </div>
                <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {s.route ? (
                    <button className="btn btn-sm" onClick={() => onGo(s.route!)}>
                      去看看
                    </button>
                  ) : null}
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => (s.done ? onUncomplete(s.id) : onComplete(s.id))}
                  >
                    {s.done ? '标记为未完成' : '标记为已完成'}
                  </button>
                </div>
              </div>
            </div>
          ))}

          {showDone ? (
            <div className="tiny" style={{ marginTop: 10, lineHeight: 1.7 }}>
              跑通之后可以在「设置 → 掉线监控」里打开本地掉线通知与自动重启；
              在「设置 → AI 调用」里把本机的能力暴露给 Claude / Cursor 等 AI 客户端。
            </div>
          ) : null}
        </div>

        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={onSkip}>
            跳过引导
          </button>
          <button className="btn btn-ghost" onClick={() => setShowDone((v) => !v)}>
            {showDone ? '收起提示' : '跑通之后呢？'}
          </button>
          <button className="btn btn-primary" onClick={onClose}>
            {allRequiredDone ? '完成' : '稍后再说'}
          </button>
        </div>
      </div>
    </div>
  );
}
