import { useCallback, useEffect, useState } from 'react';
import type { CaptureSourceInfo, SavedScreenshot } from '../../shared/types';
import { Card, Chip, Dot, Empty } from '../ui';

/**
 * P2-2 截图页。
 *
 * 三个动作：
 * - **整源截图**：把选中的屏幕/窗口整张存下来（不弹覆盖层，最快）
 * - **区域截图**：弹覆盖层，框选 + 标注
 * - **长截图**：弹覆盖层，框选后连续切片拼接
 */
export function CapturePage({ onToast }: { onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void }): JSX.Element {
  const api = window.shellApi;
  const [sources, setSources] = useState<CaptureSourceInfo[]>([]);
  const [saved, setSaved] = useState<SavedScreenshot[]>([]);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const [s, list] = await Promise.all([api.screenshotSources(), api.screenshotList()]);
      setSources(s);
      setSaved(list);
    } catch (e) {
      onToast(`读取截图源失败：${(e as Error).message}`, 'err');
    } finally {
      setLoading(false);
    }
  }, [api, onToast]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    return api.onScreenshotSaved((s) => {
      setSaved((cur) => [s, ...cur].slice(0, 30));
      onToast(`已保存截图：${s.name}`, 'ok');
    });
  }, [api, onToast]);

  const whole = async (src: CaptureSourceInfo): Promise<void> => {
    setBusy(src.id);
    try {
      const cap = await api.screenshotCapture(src.id);
      const s = await api.screenshotSave(cap.dataUrl, src.kind === 'screen' ? 'screen' : 'window');
      setSaved((cur) => [s, ...cur].slice(0, 30));
      onToast(`已保存：${s.name}（${Math.round(s.bytes / 1024)} KB）`, 'ok');
    } catch (e) {
      onToast(`截图失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  const region = async (src: CaptureSourceInfo, mode: 'region' | 'long'): Promise<void> => {
    setBusy(src.id);
    try {
      const r = await api.screenshotOpenOverlay(src.id, mode);
      if (!r.ok) onToast(r.reason ?? '打开覆盖层失败', 'err');
    } catch (e) {
      onToast(`打开覆盖层失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>截图</h1>
        <span className="tiny faint">原生截屏 · 区域框选 · 标注 · 长截图拼接</span>
        <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => void refresh()} disabled={loading}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <Card className="comp-compat" style={{ marginTop: 12 }}>
        <div className="section-head" style={{ marginBottom: 10 }}>
          <span className="section-bar" />
          <span className="section-title">截图源</span>
          <span className="tiny faint" style={{ marginLeft: 'auto' }}>屏幕与窗口</span>
        </div>
        {sources.length === 0 ? (
          <Empty icon="box" text={loading ? '正在枚举截图源…' : '没有找到可截图的源'} hint="桌面捕获在部分环境（如远程会话）下不可用" />
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {sources.map((src) => (
              <div key={src.id} style={{
                width: 210, border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden',
                background: 'var(--panel-2)'
              }}>
                <div style={{ height: 108, background: '#0d0f13', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                  {src.thumb ? <img src={src.thumb} alt="" style={{ maxWidth: '100%', maxHeight: '100%' }} /> : <span className="tiny faint">无预览</span>}
                </div>
                <div style={{ padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Chip kind={src.kind === 'screen' ? 'ok' : 'plain'}>
                      <Dot state={src.kind === 'screen' ? 'ok' : 'idle'} />
                      {src.kind === 'screen' ? '屏幕' : '窗口'}
                    </Chip>
                    <span className="tiny" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={src.name}>{src.name}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void whole(src)}>整张</button>
                    <button className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void region(src, 'region')}>区域</button>
                    <button className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void region(src, 'long')}>长截图</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="tiny faint" style={{ marginTop: 10 }}>
          截图只写到本机 <code className="mono">%APPDATA%\snowcatqq-desktop\screenshots\</code>，底座不会上传、不会自动清理。
        </div>
      </Card>

      <Card className="comp-compat" style={{ marginTop: 14 }}>
        <div className="section-head" style={{ marginBottom: 10 }}>
          <span className="section-bar" />
          <span className="section-title">已保存</span>
          <span className="tiny faint" style={{ marginLeft: 'auto' }}>最近 {saved.length} 张</span>
        </div>
        {saved.length === 0 ? (
          <Empty icon="box" text="还没有截图" hint="从上面挑一个源，点「整张」或「区域」" />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {saved.map((s) => (
              <div key={s.file} className="compat-row">
                <span className="strong mono" style={{ minWidth: 220 }}>{s.name}</span>
                <span className="tiny faint">{Math.round(s.bytes / 1024)} KB</span>
                <span className="tiny faint">{new Date(s.time).toLocaleString()}</span>
                <button className="btn btn-sm" onClick={() => void api.screenshotCopy(s.file).catch(() => undefined)}>复制</button>
                <button className="btn btn-sm" onClick={() => void api.screenshotReveal(s.file).catch(() => undefined)}>打开位置</button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
