import { useState } from 'react';
import { Modal } from './Modal';
import type { Instance, LaunchType } from '../../shared/types';

const TYPES: { key: LaunchType; label: string; hint: string }[] = [
  { key: 'onekey', label: 'ONEKEY', hint: '注入版：引导程序 / QQ.exe' },
  { key: 'shell-node', label: 'SHELL-NODE', hint: 'Node 包：node + napcat.mjs' },
  { key: 'framework', label: 'FRAMEWORK', hint: '框架注入：入口文件 + 配置' },
  { key: 'external', label: 'EXTERNAL', hint: '外部已运行，只做探活与管理' }
];

interface InstanceFormModalProps {
  initial: Instance | null;
  onClose: () => void;
  onSave: (input: Partial<Instance> & { name: string; launchType: LaunchType }) => void;
  onBrowse: (kind: 'file' | 'directory', title: string) => Promise<string | null>;
}

export function InstanceFormModal({ initial, onClose, onSave, onBrowse }: InstanceFormModalProps): JSX.Element {
  const [name, setName] = useState(initial?.name ?? '');
  const [launchType, setLaunchType] = useState<LaunchType>(initial?.launchType ?? 'onekey');
  const [qqPath, setQqPath] = useState(initial?.qqPath ?? '');
  const [shellDir, setShellDir] = useState(initial?.shellDir ?? '');
  const [bootEntry, setBootEntry] = useState(initial?.bootEntry ?? '');
  const [nodePath, setNodePath] = useState(initial?.nodePath ?? '');
  const [entryFile, setEntryFile] = useState(initial?.entryFile ?? '');
  const [frameworkDir, setFrameworkDir] = useState(initial?.frameworkDir ?? '');
  const [configFile, setConfigFile] = useState(initial?.configFile ?? '');
  const [host, setHost] = useState(initial?.host ?? '127.0.0.1');
  const [port, setPort] = useState(initial?.webuiPort ? String(initial.webuiPort) : '');
  const [error, setError] = useState('');

  const pick = async (setter: (v: string) => void, kind: 'file' | 'directory', title: string): Promise<void> => {
    const v = await onBrowse(kind, title);
    if (v) setter(v);
  };

  const save = (): void => {
    if (!name.trim()) { setError('请填写实例名称'); return; }
    if (port && !/^\d+$/.test(port.trim())) { setError('WebUI 端口必须为数字'); return; }
    const parsed = port ? Number(port.trim()) : undefined;
    if (parsed !== undefined && (parsed < 1 || parsed > 65535)) { setError('WebUI 端口需在 1–65535 之间'); return; }
    onSave({
      name: name.trim(),
      launchType,
      qqPath: qqPath.trim() || undefined,
      shellDir: shellDir.trim() || undefined,
      bootEntry: bootEntry.trim() || undefined,
      nodePath: nodePath.trim() || undefined,
      entryFile: entryFile.trim() || undefined,
      frameworkDir: frameworkDir.trim() || undefined,
      configFile: configFile.trim() || undefined,
      host: host.trim() || undefined,
      webuiPort: parsed,
      portSource: parsed ? 'configured' : undefined
    });
  };

  const field = (label: string, value: string, setter: (v: string) => void, kind: 'file' | 'directory', title: string): JSX.Element => (
    <div className="field">
      <label className="field-label">{label}</label>
      <div className="field-row">
        <input className="field-input" value={value} onChange={(e) => setter(e.target.value)} placeholder="留空表示自动发现" />
        <button className="btn btn-secondary" onClick={() => void pick(setter, kind, title)}>浏览…</button>
      </div>
    </div>
  );

  return (
    <Modal title={initial ? `编辑实例 · ${initial.name}` : '新增实例'} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>取消</button>
        <button className="btn btn-primary" onClick={save}>保存</button></>}>
      <div className="field">
        <label className="field-label">实例名称</label>
        <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：本地主实例" />
      </div>
      <div className="field">
        <span className="field-label">启动方式（launchType）</span>
        <div className="type-grid">
          {TYPES.map((t) => (
            <button key={t.key} className={`type-card${launchType === t.key ? ' active' : ''}`}
              aria-pressed={launchType === t.key} onClick={() => setLaunchType(t.key)}>
              <b>{t.label}</b><small>{t.hint}</small>
            </button>
          ))}
        </div>
      </div>

      {launchType === 'onekey' ? <>
        {field('Shell 目录（可选，自动发现）', shellDir, setShellDir, 'directory', '选择 NapCat Shell 目录')}
        {field('QQ.exe 路径（可选）', qqPath, setQqPath, 'file', '选择 QQ.exe')}
        {field('引导程序（可选，优先于 QQ.exe）', bootEntry, setBootEntry, 'file', '选择引导程序')}
      </> : null}
      {launchType === 'shell-node' ? <>
        {field('Shell 目录', shellDir, setShellDir, 'directory', '选择 Shell 目录')}
        {field('入口 napcat.mjs', entryFile, setEntryFile, 'file', '选择 napcat.mjs')}
        {field('Node 运行时（可选）', nodePath, setNodePath, 'file', '选择 node.exe')}
      </> : null}
      {launchType === 'framework' ? <>
        {field('框架目录', frameworkDir, setFrameworkDir, 'directory', '选择框架目录')}
        {field('入口文件', entryFile, setEntryFile, 'file', '选择入口文件')}
        {field('框架配置（可选）', configFile, setConfigFile, 'file', '选择配置文件')}
      </> : null}
      {launchType === 'external' ? <>
        <div className="field">
          <label className="field-label">主机（只读管理）</label>
          <input className="field-input" value={host} onChange={(e) => setHost(e.target.value)} />
        </div>
      </> : null}

      <div className="field">
        <label className="field-label">WebUI 端口（留空 = 自动发现，默认起点可改）</label>
        <input className="field-input" value={port} onChange={(e) => setPort(e.target.value)} placeholder="留空自动发现" />
        <div className="field-hint">内核默认起点由设置项提供，冲突时自动 +1；实际端口由探活结果回填</div>
      </div>
      {error ? <div className="field-error" role="alert">{error}</div> : null}
      <div className="field-hint" style={{ marginTop: 12 }}>
        UIN 不在此处预设：请在实例启动后通过「选号」从 WebUI 快速登录列表选择，或跳过。
      </div>
    </Modal>
  );
}
