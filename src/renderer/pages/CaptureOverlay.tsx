import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SavedScreenshot } from '../../shared/types';
import { findOverlap, rowSignature, stitchHeight } from '../../shared/capture-stitch';

/**
 * P2-2 截图覆盖层。
 *
 * 这个组件被**两种窗口**复用：
 * - `?capture=1&sourceId=...&mode=region|long` → 全屏透明置顶窗口（role=overlay）
 * - `?capture=1&role=toolbar` → 底部小工具条（role=toolbar），长截图时用
 *
 * 关键约定：
 * - **选区与标注一律用「原始像素」坐标**记录，展示时才乘缩放比 → 截图不会因为缩放而错位
 * - 长截图的每一片都是同一区域，拼接时按行签名自动裁掉重复部分
 */

type Tool = 'select' | 'rect' | 'arrow' | 'text';

interface Anno {
  kind: 'rect' | 'arrow' | 'text';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  text?: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function params(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = src;
  });
}

/** 把一段签名化的行签名算出来（用于长截图重叠检测）。 */
function signatureOf(canvas: HTMLCanvasElement): Float64Array {
  const ctx = canvas.getContext('2d');
  if (!ctx) return new Float64Array(0);
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  return rowSignature(data, width, height, 4);
}

/* ============================ 工具条 ============================ */

function CaptureToolbar(): JSX.Element {
  const api = window.shellApi;
  const [count, setCount] = useState(0);
  const [note] = useState('滚动目标内容后点「再抓一段」');

  useEffect(() => {
    return api.onCaptureCommand((p) => {
      if (p.cmd === 'slice-count') setCount(Number(p.payload ?? 0));
    });
  }, [api]);

  const send = (cmd: string): void => {
    void api.screenshotSendCommand(cmd).catch(() => undefined);
  };

  return (
    <div style={{
      height: '100%', borderRadius: 12, padding: '10px 14px', boxSizing: 'border-box',
      background: 'rgba(18,20,26,0.96)', border: '1px solid rgba(255,255,255,0.14)',
      color: '#e6e8ec', fontFamily: 'system-ui, "Microsoft YaHei", sans-serif', fontSize: 12,
      display: 'flex', flexDirection: 'column', gap: 6, userSelect: 'none'
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 12 }}>长截图</strong>
        <span style={{ color: '#9aa3ae' }}>已拼 {count} 段</span>
        <span style={{ marginLeft: 'auto', color: '#9aa3ae', fontSize: 11 }}>{note}</span>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn-sm" onClick={() => send('capture-next')}>再抓一段</button>
        <button className="btn btn-sm btn-primary" onClick={() => send('finish-long')}>完成并保存</button>
        <button className="btn btn-sm" onClick={() => { void api.screenshotCloseOverlay(); }}>取消</button>
      </div>
    </div>
  );
}

/* ============================ 覆盖层 ============================ */

function CaptureOverlay(): JSX.Element {
  const api = window.shellApi;
  const q = params();
  const sourceId = q.get('sourceId') ?? '';
  const mode = q.get('mode') === 'long' ? 'long' : 'region';

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const [ready, setReady] = useState(false);
  const [fit, setFit] = useState(1);
  const [sel, setSel] = useState<Rect | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [annos, setAnnos] = useState<Anno[]>([]);
  const [draft, setDraft] = useState<Anno | null>(null);
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null);
  const [textVal, setTextVal] = useState('');
  const [status, setStatus] = useState('拖动鼠标框选区域');
  const [slices, setSlices] = useState<HTMLCanvasElement[]>([]);
  const [longMode, setLongMode] = useState(false);
  const [busy, setBusy] = useState(false);

  /** 长截图：已拼接的画布（原始像素） */
  const stitchedRef = useRef<HTMLCanvasElement | null>(null);

  /* 载入截图 */
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const cap = await api.screenshotCapture(sourceId);
        const img = await loadImage(cap.dataUrl);
        if (!alive) return;
        imgRef.current = img;
        setReady(true);
      } catch (e) {
        setStatus(`截图失败：${(e as Error).message}`);
      }
    })();
    return () => { alive = false; };
  }, [api, sourceId]);

  /* 计算缩放：图片按窗口尺寸等比缩小 */
  const computeFit = useCallback((): number => {
    const img = imgRef.current;
    if (!img) return 1;
    const pad = 24;
    const w = Math.max(1, window.innerWidth - pad * 2);
    const h = Math.max(1, window.innerHeight - pad * 2);
    return Math.min(w / img.naturalWidth, h / img.naturalHeight, 1);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const onResize = (): void => setFit(computeFit());
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [ready, computeFit]);

  /* 绘制 */
  const draw = useCallback((): void => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const dpr = window.devicePixelRatio || 1;
    const dispW = img.naturalWidth * fit;
    const dispH = img.naturalHeight * fit;
    if (canvas.width !== Math.round(dispW * dpr) || canvas.height !== Math.round(dispH * dpr)) {
      canvas.width = Math.round(dispW * dpr);
      canvas.height = Math.round(dispH * dpr);
      canvas.style.width = `${dispW}px`;
      canvas.style.height = `${dispH}px`;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, dispW, dispH);
    ctx.drawImage(img, 0, 0, dispW, dispH);

    // 选区外压暗
    const s = sel ? { x: sel.x * fit, y: sel.y * fit, w: sel.w * fit, h: sel.h * fit } : null;
    if (s) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, 0, dispW, dispH);
      ctx.clearRect(s.x, s.y, s.w, s.h);
      ctx.drawImage(img, s.x / fit, s.y / fit, s.w / fit, s.h / fit, s.x, s.y, s.w, s.h);
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w, s.h);
    }

    // 标注（原始像素坐标 → 展示坐标）
    const drawAnno = (a: Anno): void => {
      ctx.save();
      ctx.strokeStyle = '#ff3b30';
      ctx.fillStyle = '#ff3b30';
      ctx.lineWidth = Math.max(2, 3 * fit);
      ctx.font = `${Math.max(14, 22 * fit)}px "Microsoft YaHei", sans-serif`;
      if (a.kind === 'rect') {
        ctx.strokeRect(a.x1 * fit, a.y1 * fit, (a.x2 - a.x1) * fit, (a.y2 - a.y1) * fit);
      } else if (a.kind === 'arrow') {
        const x1 = a.x1 * fit;
        const y1 = a.y1 * fit;
        const x2 = a.x2 * fit;
        const y2 = a.y2 * fit;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(10, 18 * fit);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - 0.4), y2 - head * Math.sin(ang - 0.4));
        ctx.lineTo(x2 - head * Math.cos(ang + 0.4), y2 - head * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
      } else if (a.kind === 'text' && a.text) {
        ctx.fillText(a.text, a.x1 * fit, a.y1 * fit);
      }
      ctx.restore();
    };
    for (const a of annos) drawAnno(a);
    if (draft) drawAnno(draft);
  }, [fit, sel, annos, draft]);

  useEffect(() => { draw(); }, [draw]);

  /* 坐标换算：屏幕 CSS 坐标 → 原始像素 */
  const toImage = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const r = canvas.getBoundingClientRect();
    return { x: (clientX - r.left) / fit, y: (clientY - r.top) / fit };
  }, [fit]);

  /* 鼠标交互 */
  const dragging = useRef<{ x: number; y: number } | null>(null);

  const onDown = (e: React.MouseEvent): void => {
    if (e.button !== 0) return;
    const p = toImage(e.clientX, e.clientY);
    if (tool === 'text') {
      setTextAt({ x: e.clientX, y: e.clientY });
      setTextVal('');
      return;
    }
    dragging.current = p;
    if (tool === 'select') setSel({ x: p.x, y: p.y, w: 0, h: 0 });
    else setDraft({ kind: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y });
  };

  const onMove = (e: React.MouseEvent): void => {
    if (!dragging.current) return;
    const p = toImage(e.clientX, e.clientY);
    if (tool === 'select') {
      const s = dragging.current;
      setSel({
        x: Math.min(s.x, p.x),
        y: Math.min(s.y, p.y),
        w: Math.abs(p.x - s.x),
        h: Math.abs(p.y - s.y)
      });
    } else if (draft) {
      setDraft({ ...draft, x2: p.x, y2: p.y });
    }
  };

  const onUp = (): void => {
    if (!dragging.current) return;
    dragging.current = null;
    if (tool === 'select') {
      setSel((cur) => {
        if (cur && cur.w > 4 && cur.h > 4) {
          setStatus(`已框选 ${Math.round(cur.w)}×${Math.round(cur.h)}，可用工具标注`);
          return cur;
        }
        return null;
      });
    } else if (draft) {
      const a = { ...draft };
      if (Math.abs(a.x2 - a.x1) > 3 || Math.abs(a.y2 - a.y1) > 3) setAnnos((cur) => [...cur, a]);
      setDraft(null);
    }
  };

  /* 生成输出画布：裁剪 + 标注 */
  const buildOutput = useCallback((): HTMLCanvasElement | null => {
    const img = imgRef.current;
    if (!img) return null;
    if (longMode) return stitchedRef.current;
    if (!sel) return null;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sel.w));
    c.height = Math.max(1, Math.round(sel.h));
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, sel.x, sel.y, sel.w, sel.h, 0, 0, c.width, c.height);
    // 标注是原始像素坐标，直接按 1:1 画
    ctx.strokeStyle = '#ff3b30';
    ctx.fillStyle = '#ff3b30';
    ctx.lineWidth = 3;
    ctx.font = '22px "Microsoft YaHei", sans-serif';
    for (const a of annos) {
      if (a.kind === 'rect') {
        ctx.strokeRect(a.x1 - sel.x, a.y1 - sel.y, a.x2 - a.x1, a.y2 - a.y1);
      } else if (a.kind === 'arrow') {
        const x1 = a.x1 - sel.x;
        const y1 = a.y1 - sel.y;
        const x2 = a.x2 - sel.x;
        const y2 = a.y2 - sel.y;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = 18;
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - 0.4), y2 - head * Math.sin(ang - 0.4));
        ctx.lineTo(x2 - head * Math.cos(ang + 0.4), y2 - head * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
      } else if (a.kind === 'text' && a.text) {
        ctx.fillText(a.text, a.x1 - sel.x, a.y1 - sel.y);
      }
    }
    return c;
  }, [longMode, sel, annos]);

  const save = useCallback(async (prefix: string): Promise<void> => {
    const c = buildOutput();
    if (!c) { setStatus('还没有可保存的内容'); return; }
    setBusy(true);
    try {
      const dataUrl = c.toDataURL('image/png');
      const saved: SavedScreenshot = await api.screenshotSave(dataUrl, prefix);
      setStatus(`已保存：${saved.name}（${Math.round(saved.bytes / 1024)} KB）`);
      await new Promise((r) => setTimeout(r, 700));
      await api.screenshotCloseOverlay();
    } catch (e) {
      setStatus(`保存失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [api, buildOutput]);

  /* 长截图：抓下一段并拼接 */
  const captureSlice = useCallback(async (): Promise<void> => {
    const img = imgRef.current;
    if (!img || !sel) return;
    setStatus('正在抓取下一段…');
    try {
      const cap = await api.screenshotCapture(sourceId);
      const next = await loadImage(cap.dataUrl);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(sel.w));
      c.height = Math.max(1, Math.round(sel.h));
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(next, sel.x, sel.y, sel.w, sel.h, 0, 0, c.width, c.height);

      const nextSlices = [...slices, c];
      // 每一对相邻片段都要单独算重叠（不能只算第一对）
      const overlaps: number[] = [];
      for (let i = 1; i < nextSlices.length; i += 1) {
        const p = nextSlices[i - 1];
        const s2 = nextSlices[i];
        overlaps.push(findOverlap(signatureOf(p), signatureOf(s2), Math.min(p.height, s2.height)));
      }
      const heights = nextSlices.map((s2) => s2.height);
      const totalH = stitchHeight(heights, overlaps);
      const out = document.createElement('canvas');
      out.width = c.width;
      out.height = Math.max(1, totalH);
      const octx = out.getContext('2d');
      if (!octx) return;
      let y = 0;
      for (let i = 0; i < nextSlices.length; i += 1) {
        const s2 = nextSlices[i];
        const cut = i === 0 ? 0 : Math.min(overlaps[i - 1] ?? 0, s2.height);
        octx.drawImage(s2, 0, cut, s2.width, s2.height - cut, 0, y, s2.width, s2.height - cut);
        y += s2.height - cut;
      }
      stitchedRef.current = out;
      setSlices(nextSlices);
      const lastOverlap = overlaps.length > 0 ? overlaps[overlaps.length - 1] : 0;
      setStatus(lastOverlap > 0
        ? `已拼接 ${nextSlices.length} 段（自动裁掉 ${lastOverlap} 行重复）`
        : `已拼接 ${nextSlices.length} 段`);
      void api.screenshotSendCommand('slice-count', nextSlices.length);
      void api.screenshotSendCommand('slice-done');
    } catch (e) {
      setStatus(`抓取失败：${(e as Error).message}`);
    }
  }, [api, sel, slices, sourceId]);

  /* 工具条 → 覆盖层的指令 */
  useEffect(() => {
    return api.onCaptureCommand((p) => {
      if (p.cmd === 'capture-next') void captureSlice();
      else if (p.cmd === 'finish-long') void save('long');
    });
  }, [api, captureSlice, save]);

  const startLong = useCallback(async (): Promise<void> => {
    if (!sel) { setStatus('先框选区域'); return; }
    // 关键：**第一段也要用实时画面**。
    // 选区是在「冻结画面」上框的，若第一段直接用冻结画面、后面几段用实时画面，
    // 接缝处内容会对不上。所以第一段同样走「藏起覆盖层 → 实时抓一帧」。
    stitchedRef.current = null;
    setSlices([]);
    setLongMode(true);
    setStatus('长截图：正在抓取第一段…');
    await api.screenshotOpenToolbar();
    await api.screenshotSendCommand('capture-next');
  }, [api, sel]);

  const cancel = useCallback((): void => {
    void api.screenshotCloseOverlay();
  }, [api]);

  const tools: Array<{ t: Tool; label: string }> = [
    { t: 'select', label: '框选' },
    { t: 'rect', label: '矩形' },
    { t: 'arrow', label: '箭头' },
    { t: 'text', label: '文字' }
  ];

  const label = useMemo(() => (mode === 'long' ? '长截图' : '区域截图'), [mode]);

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(8,10,14,0.72)',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'system-ui, "Microsoft YaHei", sans-serif', color: '#e6e8ec', cursor: 'crosshair'
    }}>
      <canvas
        ref={canvasRef}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={onUp}
        onMouseLeave={onUp}
      />
      {textAt ? (
        <input
          autoFocus
          value={textVal}
          onChange={(e) => setTextVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const p = toImage(textAt.x, textAt.y);
              if (textVal.trim()) setAnnos((cur) => [...cur, { kind: 'text', x1: p.x, y1: p.y, x2: p.x, y2: p.y, text: textVal }]);
              setTextAt(null);
              setTextVal('');
            } else if (e.key === 'Escape') {
              setTextAt(null);
            }
          }}
          onBlur={() => setTextAt(null)}
          style={{
            position: 'fixed', left: textAt.x + 8, top: textAt.y + 8, zIndex: 20,
            background: '#12141a', color: '#fff', border: '1px solid #3b82f6', borderRadius: 6, padding: '4px 8px', fontSize: 13
          }}
        />
      ) : null}

      <div style={{
        position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)',
        display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', borderRadius: 10,
        background: 'rgba(18,20,26,0.95)', border: '1px solid rgba(255,255,255,0.12)'
      }}>
        <strong style={{ fontSize: 13 }}>{label}</strong>
        {tools.map((x) => (
          <button
            key={x.t}
            className={`btn btn-sm${tool === x.t ? ' btn-primary' : ''}`}
            onClick={() => setTool(x.t)}
          >{x.label}</button>
        ))}
        <button className="btn btn-sm" onClick={() => { setSel(null); setAnnos([]); setLongMode(false); setSlices([]); }}>重选</button>
        {!longMode ? <button className="btn btn-sm" onClick={() => void startLong()}>长截图</button> : null}
        <button className="btn btn-sm" disabled={busy} onClick={() => void save(mode === 'long' ? 'long' : 'region')}>保存</button>
        <button className="btn btn-sm" onClick={cancel}>取消</button>
      </div>

      <div style={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)', fontSize: 12, color: '#c7ccd4' }}>
        {status}
        {sel ? `（选区 ${Math.round(sel.w)}×${Math.round(sel.h)}）` : ''}
      </div>
    </div>
  );
}

export function CaptureOverlayEntry(): JSX.Element {
  const role = params().get('role');
  return role === 'toolbar' ? <CaptureToolbar /> : <CaptureOverlay />;
}
