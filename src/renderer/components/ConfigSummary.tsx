import type { InstanceView } from '../../shared/types';
import { maskUin } from './status-util';

interface ConfigSummaryProps {
  view: InstanceView | null;
  maskedToken: string;
  onEdit: () => void;
  onNetwork: () => void;
}

const LAUNCH_LABEL: Record<string, string> = {
  onekey: 'ONEKEY',
  'shell-node': 'SHELL-NODE',
  framework: 'FRAMEWORK',
  external: 'EXTERNAL'
};

export function ConfigSummary({ view, maskedToken, onEdit, onNetwork }: ConfigSummaryProps): JSX.Element {
  const path = view?.shellDir ?? view?.frameworkDir ?? view?.entryFile ?? view?.qqPath ?? '—';
  const port = view?.webuiPort ? `:${view.webuiPort}` : '自动发现';
  return (
    <section className="runtime-strip" aria-label="运行时信息">
      <div className="runtime-cell">
        <span className="runtime-key">LAUNCH</span>
        <span className="runtime-value">{view ? LAUNCH_LABEL[view.launchType] ?? view.launchType : '—'}</span>
      </div>
      <div className="runtime-cell runtime-path">
        <span className="runtime-key">PATH</span>
        <span className="runtime-value" title={path}>{path}</span>
      </div>
      <div className="runtime-cell">
        <span className="runtime-key">PORT</span>
        <span className="runtime-value">{port}</span>
      </div>
      <div className="runtime-cell">
        <span className="runtime-key">UIN</span>
        <span className="runtime-value">{view ? maskUin(view.uin) : '—'}</span>
      </div>
      <div className="runtime-cell">
        <span className="runtime-key">TOKEN</span>
        <span className="runtime-value">{maskedToken}</span>
      </div>
      <div className="runtime-actions">
        <button className="icon-btn" aria-label="在 WebUI 打开网络配置" title="网络配置" onClick={onNetwork}>⇗</button>
        <button className="icon-btn" aria-label="编辑实例" title="编辑实例" onClick={onEdit}>✎</button>
      </div>
    </section>
  );
}
