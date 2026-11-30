import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SavedScreenshot } from '../../shared/types';
import { findOverlap, rowSignature, stitchHeight } from '../../shared/capture-stitch';
import {
  ANNOTATION_LIMITS,
  COLORS,
  TOOLS,
  WIDTHS,
  addAnnotation,
  canRedo,
  canUndo,
  clearAnnotations,
  createAnnotationModel,
  nextNumberLabel,
  nextNumberValue,
  redo,
  setColor,
  setTool,
  setWidth,
  undo
} from '../../shared/annotation-model';
import type { Annotation, AnnotationModel, Tool } from '../../shared/annotation-model';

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
 * - 标注模型（8 种工具 + 上限约束 + 撤销/重做）全部在 `src/shared/annotation-model.ts`，
 *   本文件只负责 UI 与绘制。
 */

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

/* ============================ 绘制工具 ============================ */

/**
 * 画一个标注到 2D 上下文。
 * @param ox 屏幕偏移（输出画布用 -sel.x / -sel.y，预览用 0）
 * @param scale 原始像素 → 画布坐标的比例（预览用 fit，输出用 1）
 */
function drawAnno(
  ctx: CanvasRenderingContext2D,
  a: Annotation,
  ox: number,
  oy: number,
  scale: number
): void {
  ctx.save();
  ctx.strokeStyle = a.color;
  ctx.fillStyle = a.color;
  ctx.lineWidth = Math.max(1, a.width * scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const sx = (v: number): number => v * scale + ox;
  const sy = (v: number): number => v * scale + oy;

  if (a.kind === 'rect') {
    ctx.strokeRect(sx(a.x1), sy(a.y1), (a.x2 - a.x1) * scale, (a.y2 - a.y1) * scale);
  } else if (a.kind === 'ellipse') {
    const cx = (sx(a.x1) + sx(a.x2)) / 2;
    const cy = (sy(a.y1) + sy(a.y2)) / 2;
    const rx = Math.abs(sx(a.x2) - sx(a.x1)) / 2;
    const ry = Math.abs(sy(a.y2) - sy(a.y1)) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (a.kind === 'arrow') {
    const x1 = sx(a.x1);
    const y1 = sy(a.y1);
    const x2 = sx(a.x2);
    const y2 = sy(a.y2);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(10, 18 * scale);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang - 0.4), y2 - head * Math.sin(ang - 0.4));
    ctx.lineTo(x2 - head * Math.cos(ang + 0.4), y2 - head * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
  } else if (a.kind === 'pen') {
    const p = a.points;
    if (p.length >= 4) {
      ctx.beginPath();
      ctx.moveTo(sx(p[0]), sy(p[1]));
      for (let i = 2; i + 1 < p.length; i += 2) ctx.lineTo(sx(p[i]), sy(p[i + 1]));
      ctx.stroke();
    }
  } else if (a.kind === 'number') {
    const r = Math.max(9, 12 * scale);
    const cx = sx(a.x1);
    const cy = sy(a.y1);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = a.color === '#ffffff' ? '#111111' : '#ffffff';
    ctx.font = `bold ${Math.max(11, 15 * scale)}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(a.label, cx, cy);
  } else if (a.kind === 'mosaic') {
    // 马赛克本体由 drawMosaic 处理，这里只画边框提示
    ctx.setLineDash([4 * scale, 3 * scale]);
    ctx.strokeRect(sx(a.x1), sy(a.y1), (a.x2 - a.x1) * scale, (a.y2 - a.y1) * scale);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

/**
 * 画文字批注（多行）。
 * @param scale 原始像素 → 画布坐标的比例（输出画布为 1）
 */
function drawTextAnno(
  ctx: CanvasRenderingContext2D,
  a: { color: string; text: string; x1: number; y1: number },
  ox: number,
  oy: number,
  scale: number
): void {
  ctx.save();
  ctx.fillStyle = a.color;
  ctx.font = `${Math.max(14, 22 * scale)}px "Microsoft YaHei", sans-serif`;
  ctx.textBaseline = 'top';
  const lines = a.text.split(/\r\n|\r|\n/);
  const lh = Math.max(14, 22 * scale) * 1.35;
  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i], a.x1 * scale + ox, a.y1 * scale + oy + i * lh);
  }
  ctx.restore();
}

/**
 * 画马赛克：把区域按 12px 格子缩到格子数大小再放大画回去 → 像素化效果。
 */
function drawMosaic(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  a: { x1: number; y1: number; x2: number; y2: number },
  ox: number,
  oy: number,
  scale: number
): void {
  const x = Math.min(a.x1, a.x2);
  const y = Math.min(a.y1, a.y2);
  const w = Math.abs(a.x2 - a.x1);
  const h = Math.abs(a.y2 - a.y1);
  if (w <= 0 || h <= 0) return;
  const cell = ANNOTATION_LIMITS.mosaicCellPx;
  const cols = Math.max(1, Math.ceil(w / cell));
  const rows = Math.max(1, Math.ceil(h / cell));
  const off = document.createElement('canvas');
  off.width = cols;
  off.height = rows;
  const octx = off.getContext('2d');
  if (!octx) return;
  octx.imageSmoothingEnabled = true;
  octx.drawImage(source, x, y, w, h, 0, 0, cols, rows);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    off,
    0, 0, cols, rows,
    x * scale + ox, y * scale + oy, w * scale, h * scale
  );
  ctx.restore();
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
  const [model, setModel] = useState<AnnotationModel>(() => createAnnotationModel());
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [textAt, setTextAt] = useState<{ x: number; y: number } | null>(null);
  const [textVal, setTextVal] = useState('');
  const [status, setStatus] = useState('拖动鼠标框选区域');
  const [slices, setSlices] = useState<HTMLCanvasElement[]>([]);
  const [longMode, setLongMode] = useState(false);
  const [busy, setBusy] = useState(false);

  const tool = model.tool;
  const annos = model.annotations;

  /** 模型镜像（供事件回调读取最新状态，避免在 setState 回调里做副作用）。 */
  const modelRef = useRef<AnnotationModel>(model);
  useEffect(() => { modelRef.current = model; }, [model]);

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

    // 马赛克（画在画面内容上，先于矢量标注）
    for (const a of annos) {
      if (a.kind === 'mosaic') drawMosaic(ctx, img, a, 0, 0, fit);
    }
    // 标注（原始像素坐标 → 展示坐标）
    for (const a of annos) {
      if (a.kind === 'mosaic') continue;
      if (a.kind === 'text') {
        // 文字批注：原始像素 → 展示坐标（a.x1 * fit）
        ctx.save();
        ctx.fillStyle = a.color;
        ctx.font = `${Math.max(14, 22 * fit)}px "Microsoft YaHei", sans-serif`;
        ctx.textBaseline = 'top';
        const lines = a.text.split(/\r\n|\r|\n/);
        const lh = Math.max(14, 22 * fit) * 1.35;
        for (let i = 0; i < lines.length; i += 1) {
          ctx.fillText(lines[i], a.x1 * fit, a.y1 * fit + i * lh);
        }
        ctx.restore();
        continue;
      }
      drawAnno(ctx, a, 0, 0, fit);
    }
    if (draft) {
      if (draft.kind === 'mosaic') drawMosaic(ctx, img, draft, 0, 0, fit);
      drawAnno(ctx, draft, 0, 0, fit);
    }
  }, [fit, sel, annos, draft]);

  useEffect(() => { draw(); }, [draw]);

  /* 坐标换算：屏幕 CSS 坐标 → 原始像素 */
  const toImage = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const r = canvas.getBoundingClientRect();
    return { x: (clientX - r.left) / fit, y: (clientY - r.top) / fit };
  }, [fit]);

  /* ---------- 标注提交 ---------- */

  /** 提交一个标注（统一走模型校验，越界会被拒绝并提示）。 */
  const commit = useCallback((a: Annotation): void => {
    const res = addAnnotation(modelRef.current, a);
    if (res.error) {
      setStatus(res.error);
      return;
    }
    modelRef.current = res.state;
    setModel(res.state);
    setStatus(`已添加标注（当前 ${res.state.annotations.length} 个）`);
  }, []);

  const base = useCallback((): { color: string; width: number } => (
    { color: model.color, width: model.width }
  ), [model.color, model.width]);

  /* 鼠标交互 */
  const dragging = useRef<{ x: number; y: number } | null>(null);
  const penPoints = useRef<number[]>([]);
  const penOverflow = useRef(false);

  const onDown = (e: React.MouseEvent): void => {
    if (e.button !== 0) return;
    const p = toImage(e.clientX, e.clientY);
    if (tool === 'text') {
      setTextAt({ x: e.clientX, y: e.clientY });
      setTextVal('');
      return;
    }
    if (tool === 'number') {
      commit({
        kind: 'number',
        x1: p.x, y1: p.y, x2: p.x, y2: p.y,
        label: nextNumberLabel(modelRef.current),
        value: nextNumberValue(modelRef.current),
        ...base()
      });
      return;
    }
    if (tool === 'pen') {
      penPoints.current = [p.x, p.y];
      penOverflow.current = false;
      setDraft({ kind: 'pen', points: [p.x, p.y], ...base() });
      dragging.current = p;
      return;
    }
    dragging.current = p;
    if (tool === 'select') setSel({ x: p.x, y: p.y, w: 0, h: 0 });
    else if (tool === 'rect' || tool === 'ellipse' || tool === 'arrow' || tool === 'mosaic') {
      setDraft({ kind: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y, ...base() });
    }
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
    } else if (tool === 'pen') {
      const pts = penPoints.current;
      const lastX = pts.length >= 2 ? pts[pts.length - 2] : NaN;
      const lastY = pts.length >= 2 ? pts[pts.length - 1] : NaN;
      if (pts.length / 2 >= ANNOTATION_LIMITS.maxPointsPerStroke) {
        penOverflow.current = true;
        return;
      }
      // 采样间隔 1px（原始像素），避免过密
      if (Number.isFinite(lastX) && Math.hypot(p.x - lastX, p.y - lastY) < 1) return;
      pts.push(p.x, p.y);
      setDraft({ kind: 'pen', points: [...pts], ...base() });
    } else if (draft) {
      setDraft({ ...draft, x2: p.x, y2: p.y } as Annotation);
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
      setDraft(null);
      return;
    }
    if (tool === 'pen') {
      const pts = penPoints.current;
      penPoints.current = [];
      const overflow = penOverflow.current;
      penOverflow.current = false;
      setDraft(null);
      if (overflow) {
        setStatus(`单笔点数超过上限（${ANNOTATION_LIMITS.maxPointsPerStroke} 点），该笔未添加`);
        return;
      }
      if (pts.length >= 4) commit({ kind: 'pen', points: pts, ...base() });
      return;
    }
    if (draft) {
      const a = draft;
      setDraft(null);
      if (a.kind === 'pen') return;
      if (Math.abs(a.x2 - a.x1) > 3 || Math.abs(a.y2 - a.y1) > 3) commit(a);
    }
  };

  /* ---------- 撤销 / 重做 ---------- */

  const doUndo = useCallback((): void => {
    const res = undo(modelRef.current);
    if (!res.changed) {
      setStatus('没有可撤销的操作');
      return;
    }
    modelRef.current = res.state;
    setModel(res.state);
    setStatus(`已撤销（剩余 ${res.state.annotations.length} 个标注）`);
  }, []);

  const doRedo = useCallback((): void => {
    const res = redo(modelRef.current);
    if (!res.changed) {
      setStatus('没有可重做的操作');
      return;
    }
    modelRef.current = res.state;
    setModel(res.state);
    setStatus(`已重做（当前 ${res.state.annotations.length} 个标注）`);
  }, []);

  /* 快捷键：Ctrl+Z / Ctrl+Y（只在覆盖层窗口内拦截，不影响其它窗口） */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo(); else doUndo();
      } else if (key === 'y') {
        e.preventDefault();
        doRedo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doUndo, doRedo]);

  /* ---------- 生成输出画布：裁剪 + 标注 ---------- */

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
    for (const a of annos) {
      if (a.kind === 'mosaic') {
        drawMosaic(ctx, img, a, -sel.x, -sel.y, 1);
      } else if (a.kind === 'text') {
        drawTextAnno(ctx, a, -sel.x, -sel.y, 1);
      } else {
        drawAnno(ctx, a, -sel.x, -sel.y, 1);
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

  /** 第二个出口：存成聊天附件并插进当前会话草稿（P2-4）。 */
  const sendToChat = useCallback(async (): Promise<void> => {
    const c = buildOutput();
    if (!c) { setStatus('还没有可保存的内容'); return; }
    setBusy(true);
    try {
      const dataUrl = c.toDataURL('image/png');
      const r = await api.chatSaveImageAttachment(dataUrl, mode === 'long' ? 'long' : 'region');
      if (!r.ok) { setStatus(`加入聊天失败：${r.reason ?? '未知原因'}`); return; }
      setStatus(`已加入聊天草稿：${r.attachment?.name ?? ''}`);
      await new Promise((res) => setTimeout(res, 700));
      await api.screenshotCloseOverlay();
    } catch (e) {
      setStatus(`加入聊天失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [api, buildOutput, mode]);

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
      else if (p.cmd === 'undo') doUndo();
      else if (p.cmd === 'redo') doRedo();
      else if (p.cmd === 'set-tool') {
        const t = String(p.payload ?? '') as Tool;
        const res = setTool(modelRef.current, t);
        if (res.error) { setStatus(res.error); return; }
        modelRef.current = res.state;
        setModel(res.state);
        setStatus(`当前工具：${t}`);
      } else if (p.cmd === 'set-color') {
        const c = String(p.payload ?? '');
        const res = setColor(modelRef.current, c);
        if (res.error) { setStatus(res.error); return; }
        modelRef.current = res.state;
        setModel(res.state);
        setStatus(`当前颜色：${c}`);
      } else if (p.cmd === 'set-width') {
        const w = p.payload as string | number;
        const res = setWidth(modelRef.current, w);
        if (res.error) { setStatus(res.error); return; }
        modelRef.current = res.state;
        setModel(res.state);
        setStatus(`当前笔宽：${res.state.width}`);
      }
    });
  }, [api, captureSlice, save, doUndo, doRedo]);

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

  const resetAll = useCallback((): void => {
    setSel(null);
    setLongMode(false);
    setSlices([]);
    const had = modelRef.current.annotations.length;
    const res = clearAnnotations(modelRef.current);
    modelRef.current = res.state;
    setModel(res.state);
    setStatus(had ? '已清空标注（可撤销）' : '已重选区域');
  }, []);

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
          maxLength={ANNOTATION_LIMITS.maxTextChars}
          onChange={(e) => setTextVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const p = toImage(textAt.x, textAt.y);
              const text = textVal.trim();
              setTextAt(null);
              setTextVal('');
              if (text) commit({ kind: 'text', x1: p.x, y1: p.y, x2: p.x, y2: p.y, text, ...base() });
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

      <div className="capture-toolbar" style={{
        position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)',
        display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', borderRadius: 10,
        background: 'rgba(18,20,26,0.95)', border: '1px solid rgba(255,255,255,0.12)'
      }}>
        <strong style={{ fontSize: 13 }}>{label}</strong>
        <div className="capture-tools">
          {TOOLS.map((x) => (
            <button
              key={x.id}
              title={x.hint}
              className={`btn btn-sm capture-tool${tool === x.id ? ' btn-primary active' : ''}`}
              onClick={() => {
                const res = setTool(modelRef.current, x.id);
                if (res.error) { setStatus(res.error); return; }
                modelRef.current = res.state;
                setModel(res.state);
              }}
            >{x.label}</button>
          ))}
        </div>
        <div className="capture-colors">
          {COLORS.map((c) => (
            <button
              key={c.value}
              title={c.name}
              className={`capture-swatch${model.color === c.value ? ' active' : ''}`}
              style={{ background: c.value }}
              onClick={() => {
                const res = setColor(modelRef.current, c.value);
                if (res.error) { setStatus(res.error); return; }
                modelRef.current = res.state;
                setModel(res.state);
              }}
            />
          ))}
        </div>
        <div className="capture-widths">
          {WIDTHS.map((w) => (
            <button
              key={w.value}
              title={`笔宽 ${w.name}`}
              className={`capture-width${model.width === w.value ? ' active' : ''}`}
              onClick={() => {
                const res = setWidth(modelRef.current, w.value);
                if (res.error) { setStatus(res.error); return; }
                modelRef.current = res.state;
                setModel(res.state);
              }}
            >{w.name}</button>
          ))}
        </div>
        <button className="btn btn-sm" disabled={!canUndo(model)} onClick={doUndo}>撤销</button>
        <button className="btn btn-sm" disabled={!canRedo(model)} onClick={doRedo}>重做</button>
        <button className="btn btn-sm" onClick={resetAll}>重选</button>
        {!longMode ? <button className="btn btn-sm" onClick={() => void startLong()}>长截图</button> : null}
        <button className="btn btn-sm" disabled={busy} onClick={() => void save(mode === 'long' ? 'long' : 'region')}>保存</button>
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void sendToChat()}
          title="存成聊天附件并插进当前会话的输入框">发到聊天</button>
        <button className="btn btn-sm" onClick={cancel}>取消</button>
      </div>

      <div className="capture-status" style={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)', fontSize: 12, color: '#c7ccd4' }}>
        {status}
        {sel ? `（选区 ${Math.round(sel.w)}×${Math.round(sel.h)}）` : ''}
        {`（标注 ${annos.length}/${ANNOTATION_LIMITS.maxAnnotations}）`}
      </div>
    </div>
  );
}

export function CaptureOverlayEntry(): JSX.Element {
  const role = params().get('role');
  return role === 'toolbar' ? <CaptureToolbar /> : <CaptureOverlay />;
}
