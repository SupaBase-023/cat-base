/**
 * 截图标注的**纯逻辑模型**（零 React / 零 Electron / 零 DOM 依赖）。
 *
 * 为什么要独立成一个文件：
 * - 覆盖层（CaptureOverlay.tsx）只负责「画」和「点」，所有约束判断都在这里；
 * - 审计脚本可以直接 `import` 这个模块做**行为级真测**（Node 里跑，零依赖）。
 *
 * 对标上游 NapCatQQ-Desktop 的标注约束（GPL-3.0，只对标行为与数值，不拷代码）：
 * - 8 种工具：select / rect / ellipse / arrow / pen / text / number / mosaic
 * - 7 色：红橙黄绿蓝紫白；3 档笔宽：细 2 / 中 4 / 粗 8（合法区间 0.5–64）
 * - 编号：第 1 个用阿拉伯数字「1」，第 2 个起用带圈数字「②」
 * - 上限：标注 ≤ 256；单笔点数 ≤ 4096；全图总点数 ≤ 65536；文字 ≤ 2048 字 / ≤ 64 行
 * - 撤销/重做：有界历史双栈，新提交清空 redo 栈
 */

/* ============================ 工具 ============================ */

/** 8 种工具；`select` 只是移动/重框选区，不产生标注。 */
export type Tool = 'select' | 'rect' | 'ellipse' | 'arrow' | 'pen' | 'text' | 'number' | 'mosaic';

/** 全部工具（UI 按钮顺序即此数组顺序）。 */
export const TOOLS: ReadonlyArray<{ id: Tool; label: string; hint: string }> = [
  { id: 'select', label: '框选', hint: '移动/重框选区' },
  { id: 'rect', label: '矩形', hint: '矩形强调' },
  { id: 'ellipse', label: '椭圆', hint: '椭圆圈选' },
  { id: 'arrow', label: '箭头', hint: '指向说明' },
  { id: 'pen', label: '画笔', hint: '自由手绘（单笔 ≤ 4096 点）' },
  { id: 'text', label: '文字', hint: '文字批注（≤ 2048 字 / 64 行）' },
  { id: 'number', label: '编号', hint: '自动递增编号' },
  { id: 'mosaic', label: '马赛克', hint: '隐私打码（12px 格子）' }
];

/* ============================ 约束常量 ============================ */

/** 所有硬上限（可被审计脚本直接断言）。 */
export const ANNOTATION_LIMITS = {
  /** 标注总数上限 */
  maxAnnotations: 256,
  /** 单笔（自由手绘）点数上限 */
  maxPointsPerStroke: 4096,
  /** 全图总点数上限 */
  maxTotalPoints: 65536,
  /** 文字字数上限 */
  maxTextChars: 2048,
  /** 文字行数上限 */
  maxTextLines: 64,
  /** 马赛克格子边长（像素） */
  mosaicCellPx: 12,
  /** 笔宽合法下限 */
  minWidth: 0.5,
  /** 笔宽合法上限 */
  maxWidth: 64
} as const;

/** 撤销/重做历史栈上限（有界）。 */
export const MAX_HISTORY = 100;

/* ============================ 颜色与笔宽 ============================ */

export interface ColorDef {
  /** 颜色值（可直接喂给 canvas） */
  value: string;
  /** 中文名 */
  name: string;
}

/** 7 色：红橙黄绿蓝紫白。 */
export const COLORS: ReadonlyArray<ColorDef> = [
  { value: '#ff3b30', name: '红' },
  { value: '#ff9500', name: '橙' },
  { value: '#ffcc00', name: '黄' },
  { value: '#34c759', name: '绿' },
  { value: '#3b82f6', name: '蓝' },
  { value: '#af52de', name: '紫' },
  { value: '#ffffff', name: '白' }
];

export interface WidthDef {
  /** 笔宽像素 */
  value: number;
  /** 中文名 */
  name: string;
}

/** 3 档笔宽：细 2 / 中 4 / 粗 8。 */
export const WIDTHS: ReadonlyArray<WidthDef> = [
  { value: 2, name: '细' },
  { value: 4, name: '中' },
  { value: 8, name: '粗' }
];

/** 按中文名或色值查颜色（找不到返回 undefined）。 */
export function findColor(key: string): ColorDef | undefined {
  return COLORS.find((c) => c.value === key || c.name === key);
}

/** 按中文名或数值查笔宽（找不到返回 undefined）。 */
export function findWidth(key: string | number): WidthDef | undefined {
  if (typeof key === 'number') return WIDTHS.find((w) => w.value === key);
  return WIDTHS.find((w) => w.name === key || String(w.value) === key);
}

/* ============================ 标注数据 ============================ */

export interface AnnoBase {
  /** 颜色值 */
  color: string;
  /** 笔宽 */
  width: number;
}

export interface RectAnno extends AnnoBase {
  kind: 'rect';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface EllipseAnno extends AnnoBase {
  kind: 'ellipse';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ArrowAnno extends AnnoBase {
  kind: 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PenAnno extends AnnoBase {
  kind: 'pen';
  /** 扁平点序列：[x0,y0,x1,y1,...]（原始像素坐标） */
  points: number[];
}

export interface TextAnno extends AnnoBase {
  kind: 'text';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  text: string;
}

export interface NumberAnno extends AnnoBase {
  kind: 'number';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 显示文本（如「1」「②」） */
  label: string;
  /** 序号数值（1 起） */
  value: number;
}

export interface MosaicAnno extends AnnoBase {
  kind: 'mosaic';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 全部标注类型（不含 select——select 不产生标注）。 */
export type Annotation =
  | RectAnno
  | EllipseAnno
  | ArrowAnno
  | PenAnno
  | TextAnno
  | NumberAnno
  | MosaicAnno;

/** 标注类型名（不含 select）。 */
export type AnnotationKind = Annotation['kind'];

/* ============================ 编号 ============================ */

/** 带圈数字字符表：②…⑳（①留给 1 的位置但按上游规则 1 用阿拉伯数字）。 */
const CIRCLED_2_20 = [
  '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩',
  '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳'
];
/** ㉑…㉟ */
const CIRCLED_21_35 = [
  '㉑', '㉒', '㉓', '㉔', '㉕', '㉖', '㉗', '㉘', '㉙',
  '㉚', '㉛', '㉜', '㉝', '㉞', '㉟'
];
/** ㊱…㊿ */
const CIRCLED_36_50 = [
  '㊱', '㊲', '㊳', '㊴', '㊵', '㊶', '㊷', '㊸', '㊹',
  '㊺', '㊻', '㊼', '㊽', '㊾', '㊿'
];

/**
 * 序号 → 显示文本。
 * 规则（对标上游）：第 1 个用阿拉伯数字 `1`，第 2 个起用带圈数字 `②`。
 * 超过 50 用 `(n)` 兜底。
 */
export function circleNumber(n: number): string {
  const i = Math.floor(n);
  if (!Number.isFinite(i) || i < 1) return '1';
  if (i === 1) return '1';
  if (i >= 2 && i <= 20) return CIRCLED_2_20[i - 2];
  if (i >= 21 && i <= 35) return CIRCLED_21_35[i - 21];
  if (i >= 36 && i <= 50) return CIRCLED_36_50[i - 36];
  return `(${i})`;
}

/* ============================ 校验 ============================ */

/** 校验结果：失败时给出可读的中文原因（供界面 toast 与审计断言）。 */
export interface ValidationResult {
  ok: boolean;
  /** 失败原因（中文），ok 为 true 时为 undefined */
  reason?: string;
}

/** 一个标注占用的「点数」（手绘按采样点，其余按 2 个端点）。 */
export function annotationPointCount(a: Annotation): number {
  if (a.kind === 'pen') return Math.floor(a.points.length / 2);
  return 2;
}

/** 文字行数（换行符计数 + 1；空串算 0 行）。 */
export function countTextLines(text: string): number {
  if (!text.length) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

/** 当前所有标注的总点数。 */
export function totalPointCount(annotations: readonly Annotation[]): number {
  let n = 0;
  for (const a of annotations) n += annotationPointCount(a);
  return n;
}

/**
 * 校验一个待新增的标注是否合法。
 * @param a 待新增标注
 * @param existing 已有的标注（用于校验总数与总点数）
 */
export function validateAnnotation(a: Annotation, existing: readonly Annotation[] = []): ValidationResult {
  const L = ANNOTATION_LIMITS;
  if (existing.length >= L.maxAnnotations) {
    return { ok: false, reason: `标注数量已达上限（${L.maxAnnotations} 个），无法继续添加` };
  }
  if (a.width < L.minWidth || a.width > L.maxWidth) {
    return { ok: false, reason: `笔宽 ${a.width} 超出合法区间（${L.minWidth}–${L.maxWidth}）` };
  }
  if (a.kind === 'pen' && annotationPointCount(a) > L.maxPointsPerStroke) {
    return { ok: false, reason: `单笔点数超过上限（${L.maxPointsPerStroke} 点）` };
  }
  if (a.kind === 'text') {
    if (a.text.length > L.maxTextChars) {
      return { ok: false, reason: `文字内容超过上限（${L.maxTextChars} 字）` };
    }
    if (countTextLines(a.text) > L.maxTextLines) {
      return { ok: false, reason: `文字行数超过上限（${L.maxTextLines} 行）` };
    }
  }
  if (totalPointCount(existing) + annotationPointCount(a) > L.maxTotalPoints) {
    return { ok: false, reason: `全图总点数超过上限（${L.maxTotalPoints} 点）` };
  }
  return { ok: true };
}

/* ============================ 模型状态 ============================ */

/** 标注模型状态（不可变快照，历史栈有界）。 */
export interface AnnotationModel {
  /** 当前所有标注（按加入顺序） */
  annotations: Annotation[];
  /** 当前工具 */
  tool: Tool;
  /** 当前颜色 */
  color: string;
  /** 当前笔宽 */
  width: number;
  /** 撤销栈（越往前越旧） */
  past: Annotation[][];
  /** 重做栈 */
  future: Annotation[][];
}

export interface ModelOptions {
  tool?: Tool;
  color?: string;
  width?: number;
  annotations?: Annotation[];
}

/** 创建一个标注模型（默认：框选 / 红 / 中）。 */
export function createAnnotationModel(options: ModelOptions = {}): AnnotationModel {
  const color = options.color && findColor(options.color) ? options.color : COLORS[0].value;
  const width = options.width !== undefined && options.width >= ANNOTATION_LIMITS.minWidth
    && options.width <= ANNOTATION_LIMITS.maxWidth
    ? options.width
    : WIDTHS[1].value;
  return {
    annotations: options.annotations ? [...options.annotations] : [],
    tool: options.tool ?? 'select',
    color,
    width,
    past: [],
    future: []
  };
}

/** 操作结果：state 为新状态（失败时与旧状态等价），error 为可读的中文原因。 */
export interface ModelResult {
  state: AnnotationModel;
  error?: string;
}

/** 是否可以撤销。 */
export function canUndo(m: AnnotationModel): boolean {
  return m.past.length > 0;
}

/** 是否可以重做。 */
export function canRedo(m: AnnotationModel): boolean {
  return m.future.length > 0;
}

function pushHistory(m: AnnotationModel, snapshot: Annotation[][]): Annotation[][] {
  const next = [...snapshot, [...m.annotations]];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

/**
 * 新增一个标注。
 * 越界时**拒绝新增**并返回中文原因（state 不变）。
 */
export function addAnnotation(m: AnnotationModel, a: Annotation): ModelResult {
  const v = validateAnnotation(a, m.annotations);
  if (!v.ok) return { state: m, error: v.reason };
  return {
    state: {
      ...m,
      annotations: [...m.annotations, a],
      past: pushHistory(m, m.past),
      future: []
    }
  };
}

/** 清空所有标注（可撤销）。 */
export function clearAnnotations(m: AnnotationModel): ModelResult {
  if (!m.annotations.length) return { state: m };
  return {
    state: {
      ...m,
      annotations: [],
      past: pushHistory(m, m.past),
      future: []
    }
  };
}

/** 撤销一步（无历史时返回原状态，changed=false）。 */
export function undo(m: AnnotationModel): { state: AnnotationModel; changed: boolean } {
  if (!m.past.length) return { state: m, changed: false };
  const prev = m.past[m.past.length - 1];
  return {
    state: {
      ...m,
      annotations: [...prev],
      past: m.past.slice(0, -1),
      future: pushHistory(m, m.future)
    },
    changed: true
  };
}

/** 重做一步（无历史时返回原状态，changed=false）。 */
export function redo(m: AnnotationModel): { state: AnnotationModel; changed: boolean } {
  if (!m.future.length) return { state: m, changed: false };
  const next = m.future[m.future.length - 1];
  return {
    state: {
      ...m,
      annotations: [...next],
      future: m.future.slice(0, -1),
      past: pushHistory(m, m.past)
    },
    changed: true
  };
}

/** 切换工具。 */
export function setTool(m: AnnotationModel, tool: Tool): ModelResult {
  if (!TOOLS.some((t) => t.id === tool)) {
    return { state: m, error: `未知工具：${tool}` };
  }
  return { state: { ...m, tool }, error: undefined };
}

/** 切换颜色（接受色值或中文名）。 */
export function setColor(m: AnnotationModel, color: string): ModelResult {
  const c = findColor(color);
  if (!c) return { state: m, error: `未知颜色：${color}` };
  return { state: { ...m, color: c.value }, error: undefined };
}

/** 切换笔宽（接受数值或中文名/数字字符串）。 */
export function setWidth(m: AnnotationModel, width: number | string): ModelResult {
  const w = typeof width === 'number' ? width : Number(width);
  if (!Number.isFinite(w) || w < ANNOTATION_LIMITS.minWidth || w > ANNOTATION_LIMITS.maxWidth) {
    return { state: m, error: `笔宽 ${String(width)} 超出合法区间（${ANNOTATION_LIMITS.minWidth}–${ANNOTATION_LIMITS.maxWidth}）` };
  }
  return { state: { ...m, width: w }, error: undefined };
}

/** 下一个编号标注应使用的文本（按已有编号数量递增）。 */
export function nextNumberLabel(m: AnnotationModel): string {
  const n = m.annotations.filter((a) => a.kind === 'number').length + 1;
  return circleNumber(n);
}

/** 下一个编号标注应使用的序号数值。 */
export function nextNumberValue(m: AnnotationModel): number {
  return m.annotations.filter((a) => a.kind === 'number').length + 1;
}
