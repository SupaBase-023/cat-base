import { useEffect, useState, type ReactNode } from 'react';
import { Modal } from './Modal';
import type { AppConfig, ComponentInfo, Instance } from '../../shared/types';

const GROUPS = ['通用', '实例', '外观', '关于'] as const;
type Group = typeof GROUPS[number];

interface SettingsModalProps {
  settings: AppConfig;
  instances: Instance[];
  components: ComponentInfo[];
  maskedToken: string;
  initialGroup: string;
  onClose: () => void;
  onSave: (patch: Partial<AppConfig>) => Promise<void>;
  onToast: (text: string, kind: 'success' | 'error' | 'info') => void;
  onBrowse: (kind: 'file' | 'directory', title: string) => Promise<string | null>;
  onOpenFolder: (kind: 'logs' | 'userData' | 'shell') => void;
  onEditInstance: (id: string) => void;
}

export function SettingsModal({
  settings, instances, components, maskedToken, initialGroup,
  onClose, onSave, onToast, onBrowse, onOpenFolder, onEditInstance
}: SettingsModalProps): JSX.Element {
  const [group, setGroup] = useState<Group>(GROUPS.includes(initialGroup as Group) ? initialGroup as Group : '通用');
  const [draft, setDraft] = useState<AppConfig>({ ...settings });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [portHint, setPortHint] = useState(String(settings.portStartHint));

  useEffect(() => { setDraft({ ...settings }); setPortHint(String(settings.portStartHint)); }, [settings]);

  const set = <K extends keyof AppConfig>(key: K, value: AppConfig[K]): void => {
    setDraft((d) => ({ ...d, [key]: value }));
    setError('');
  };

  const save = async (): Promise<void> => {
    const hint = Number(portHint.trim());
    if (!Number.isInteger(hint) || hint < 1 || hint > 65535) { setError('端口起点需为 1–65535 的整数'); return; }
    setSaving(true);
    try {
      await onSave({ ...draft, portStartHint: hint });
      onToast('设置已保存', 'success');
      onClose();
    } catch (e) {
      setError((e as Error).message);
      onToast(`保存失败：${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const textField = (label: string, value: string, setter: (v: string) => void, hint?: string): ReactNode => (
    <div className="field">
      <label className="field-label">{label}</label>
      <input className="field-input" value={value} onChange={(e) => setter(e.target.value)} />
      {hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );

  const renderGroup = (): ReactNode => {
    switch (group) {
      case '通用':
        return <>
          <div className="field">
            <span className="field-label">关窗行为</span>
            <div className="field-row">
              <label className="checkbox"><input type="radio" name="close" checked={draft.closeAction === 'tray'}
                onChange={() => set('closeAction', 'tray')} />最小化到托盘（默认）</label>
              <label className="checkbox"><input type="radio" name="close" checked={draft.closeAction === 'exit'}
                onChange={() => set('closeAction', 'exit')} />退出程序</label>
            </div>
          </div>
          <div className="field">
            <label className="checkbox"><input type="checkbox" checked={draft.autoStart}
              onChange={(e) => set('autoStart', e.target.checked)} />随 Windows 启动底座</label>
          </div>
          <div className="field">
            <label className="checkbox"><input type="checkbox" checked={draft.notificationsEnabled}
              onChange={(e) => set('notificationsEnabled', e.target.checked)} />启用系统通知</label>
          </div>
          {textField('WebUI 端口起点提示', portHint, (v) => setPortHint(v),
            '仅作为动态发现的起点；真实端口由探活结果回填到实例')}
          <div className="field">
            <label className="field-label">搜索根目录（每行一个）</label>
            <div className="field-row">
              <textarea className="field-input" style={{ minHeight: 64, padding: '6px 10px' }}
                value={draft.searchRoots.join('\n')}
                onChange={(e) => set('searchRoots', e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))} />
              <button className="btn btn-secondary" onClick={() => {
                void onBrowse('directory', '添加搜索根目录').then((v) => {
                  if (v && !draft.searchRoots.includes(v)) set('searchRoots', [...draft.searchRoots, v]);
                });
              }}>添加目录…</button>
            </div>
            <div className="field-hint">自动发现会额外扫描这些目录；留空则使用通用位置</div>
          </div>
          {textField('鉴权 localStorage 键名（可选）', draft.credentialKey, (v) => set('credentialKey', v),
            '留空 = 仅用请求头注入。切勿填写调试页的 WS token 键名')}
        </>;
      case '实例':
        return <>
          <div className="settings-group-title">已配置实例 <span className="count">{instances.length}</span></div>
          {instances.length === 0 ? <div className="field-hint">尚未添加实例，请在控制台点击「＋」或「自动发现」</div> : null}
          {instances.map((i) => (
            <div className="component-card" key={i.id}>
              <div className="component-row">
                <span className="component-name">{i.name}</span>
                <span className="hud-badge">{i.launchType}</span>
                <button className="link-btn" onClick={() => onEditInstance(i.id)}>编辑</button>
              </div>
              <div className="component-row mono" title={i.shellDir}>{i.shellDir ?? i.entryFile ?? '—'}</div>
              <div className="component-row">{i.webuiPort ? `端口 :${i.webuiPort}` : '端口自动发现'} · token {maskedToken}</div>
            </div>
          ))}
          <div className="settings-group-title" style={{ marginTop: 16 }}>组件检测（当前实例）</div>
          {components.map((c) => (
            <div className="component-card" key={c.name}>
              <div className="component-row">
                <span className="component-name">{c.name}</span>
                <span className="component-meta">{c.installed ? `已安装 ${c.version}` : '未检测到'} · {c.required}</span>
                <span className={`hud-badge ${c.installed ? 'accent' : ''}`}>{c.installed ? '就绪' : '缺失'}</span>
              </div>
              <div className="component-row mono">{c.path}</div>
            </div>
          ))}
        </>;
      case '外观':
        return <>
          <div className="settings-group-title">主题（默认深色金属）</div>
          <div className="field">
            <label className="checkbox"><input type="radio" name="theme" checked={draft.theme === 'dark'}
              onChange={() => set('theme', 'dark')} />深色金属（Mecha HUD 默认）</label>
          </div>
          <div className="field">
            <label className="checkbox"><input type="radio" name="theme" checked={draft.theme === 'light'}
              onChange={() => set('theme', 'light')} />浅色金属</label>
          </div>
          <div className="field">
            <label className="checkbox"><input type="radio" name="theme" checked={draft.theme === 'system'}
              onChange={() => set('theme', 'system')} />跟随系统</label>
          </div>
          <div className="field-hint">主题只改外壳 chrome；内嵌 WebUI 是内核资产，不注入任何外壳样式。</div>
        </>;
      case '关于':
        return <>
          <div className="settings-group-title">NapCat Base · 通用控制底座</div>
          <p className="field-hint">
            仅提供外壳能力：多实例管理、自动发现、运行时选号、动态端口、内嵌 WebUI、托盘常驻。
            下游产品不属于底座模型；SnowCat 只是一个内置 Profile 名称，可编辑、复制或删除。
          </p>
          <div className="field-row" style={{ marginTop: 8 }}>
            <button className="btn btn-secondary" onClick={() => onOpenFolder('userData')}>打开配置目录</button>
            <button className="btn btn-secondary" onClick={() => onOpenFolder('logs')}>打开日志目录</button>
            <button className="btn btn-secondary" onClick={() => onOpenFolder('shell')}>打开 Shell 目录</button>
          </div>
          <div className="settings-group-title" style={{ marginTop: 16 }}>排障提示</div>
          <ul className="faq-list">
            <li>中文路径需 UTF-8；配置文件必须 UTF-8 无 BOM。</li>
            <li>端口冲突：外壳会按起点逐端口探测 WebUI 特征，实际值回填到实例。</li>
            <li>token 每次可能变化，始终从实例的 config/webui.json 动态读取。</li>
            <li>WebView2 缺失时可改用独立窗口；外部浏览器需重新登录。</li>
            <li>停止超时会对残留进程执行强制结束兜底。</li>
          </ul>
        </>;
    }
  };

  return (
    <Modal title="设置" onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button></>}>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分组">
          {GROUPS.map((g) => (
            <button key={g} className={`settings-nav-item${group === g ? ' active' : ''}`}
              aria-current={group === g ? 'true' : undefined} onClick={() => setGroup(g)}>{g}</button>
          ))}
        </nav>
        <div className="settings-content">
          <h3 className="settings-group-title" style={{ marginTop: 0 }}>{group}</h3>
          {error ? <div className="field-error" role="alert">{error}</div> : null}
          <div className="entry-list">{renderGroup()}</div>
        </div>
      </div>
    </Modal>
  );
}
