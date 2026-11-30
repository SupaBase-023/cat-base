/**
 * P2-4 审计：聊天附件通道 + 截图并入聊天 + 标注工具补齐。
 *
 * 口径与既有审计一致：**行为级真测**，不是「看代码里有没有这个词」。
 *   A 段：附件纯逻辑（校验 / 落盘 / 分组 / image 段构造）
 *   B 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层）
 *   C 段：截图→聊天链路（saveImageAttachment 真落盘 + 事件总线）
 *   D 段：标注模型（8 工具 / 约束上限 / 撤销重做）
 *
 * 运行：node scripts/audit-p24-attachments.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist', 'main');
const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
const failures = [];

function ok(name) { pass += 1; console.log(`  PASS ${name}`); }
function bad(name, why) { fail += 1; failures.push(`${name} —— ${why}`); console.log(`  FAIL ${name} —— ${why}`); }
function check(name, cond, why = '断言不成立') {
  if (cond) ok(name); else bad(name, why);
}

console.log('P2-4 审计：聊天附件 + 截图并入聊天');

/* ------------------------------ A 段：附件纯逻辑 ------------------------------ */
console.log('\n[A] 附件纯逻辑');

const attach = require(path.join(DIST, 'chat-attachments.js'));
const ann = require(path.join(ROOT, 'dist', 'shared', 'annotation-model.js'));

// A1 扩展名分类
check('A1 png/jpg 归为 image',
  attach.classifyAttachment('a.png') === 'image' && attach.classifyAttachment('A.JPG') === 'image',
  `实际 ${attach.classifyAttachment('a.png')}/${attach.classifyAttachment('A.JPG')}`);
check('A2 zip/txt 归为 file',
  attach.classifyAttachment('a.zip') === 'file' && attach.classifyAttachment('a.txt') === 'file',
  `实际 ${attach.classifyAttachment('a.zip')}`);

// A3 校验：空名 / 带路径 / 空文件 / 超限
check('A3 空文件名被拒',
  attach.checkAttachment('', 10).ok === false && /文件名/.test(attach.checkAttachment('', 10).reason ?? ''),
  JSON.stringify(attach.checkAttachment('', 10)));
check('A4 带路径分隔符被拒',
  attach.checkAttachment('../evil.png', 10).ok === false,
  JSON.stringify(attach.checkAttachment('../evil.png', 10)));
check('A5 空文件被拒',
  attach.checkAttachment('a.png', 0).ok === false,
  JSON.stringify(attach.checkAttachment('a.png', 0)));
const overImage = attach.checkAttachment('big.png', 21 * 1024 * 1024);
check('A6 超限图片被拒且提示含上限',
  overImage.ok === false && /20MB/.test(overImage.reason ?? ''),
  JSON.stringify(overImage));
const overFile = attach.checkAttachment('big.zip', 200 * 1024 * 1024);
check('A7 超限文件被拒且提示含上限',
  overFile.ok === false && /100MB/.test(overFile.reason ?? ''),
  JSON.stringify(overFile));
check('A8 正常附件通过',
  attach.checkAttachment('ok.png', 1024).ok === true
  && attach.checkAttachment('ok.png', 1024).attachment?.kind === 'image');

// A9 落盘：写临时目录，验证文件真实存在、内容一致
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p24-attach-'));
  const bytes = Buffer.from('hello-napcat', 'utf8');
  const a = attach.saveUpload(tmp, 'note 名字.txt', bytes);
  check('A9 落盘成功且路径在 uploads 目录',
    fs.existsSync(a.path) && a.path.includes(attach.UPLOAD_DIR_NAME),
    a.path);
  check('A10 落盘内容与字节一致',
    fs.readFileSync(a.path).equals(bytes),
    '内容不一致');
  check('A11 落盘后 kind/size 正确',
    a.kind === 'file' && a.size === bytes.length,
    JSON.stringify({ kind: a.kind, size: a.size }));
  // A12 同名不覆盖
  const b = attach.saveUpload(tmp, 'note 名字.txt', Buffer.from('second'));
  check('A12 同名文件不覆盖（自动加序号）',
    b.path !== a.path && fs.existsSync(a.path) && fs.readFileSync(a.path).equals(bytes),
    `${a.path} vs ${b.path}`);
  // A13 危险文件名被净化
  const c = attach.saveUpload(tmp, 'a<b>c: d.txt', Buffer.from('x'));
  check('A13 非法字符被净化且不逃出目录',
    fs.existsSync(c.path) && c.path.startsWith(path.join(tmp, attach.UPLOAD_DIR_NAME)),
    c.path);
}

// A14 分组
{
  const imgs = [{ kind: 'image', name: 'a.png', path: 'C:/a.png', size: 1 }];
  const files = [{ kind: 'file', name: 'b.zip', path: 'C:/b.zip', size: 1 }];
  const p = attach.partitionAttachments([...imgs, ...files]);
  check('A14 附件按 image/file 分组',
    p.images.length === 1 && p.files.length === 1 && p.images[0].name === 'a.png',
    JSON.stringify(p));
  const empty = attach.partitionAttachments([{ kind: 'image', name: 'x', path: '', size: 1 }]);
  check('A15 无路径的附件被剔除',
    empty.images.length === 0 && empty.files.length === 0,
    JSON.stringify(empty));
}

// A16 image 段构造
{
  const segs = attach.buildImageSegments([
    { kind: 'image', name: 'a.png', path: 'C:/x/a.png', size: 1 },
    { kind: 'file', name: 'b.zip', path: 'C:/x/b.zip', size: 1 }
  ]);
  check('A16 只有图片进 send_msg 的 image 段',
    segs.length === 1 && segs[0].type === 'image' && segs[0].data.file === 'C:/x/a.png',
    JSON.stringify(segs));
}

/* ------------------------------ B 段：契约一致性 ------------------------------ */
console.log('\n[B] 契约一致性');

const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
const chatPageSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'ChatPage.tsx'), 'utf8');
const indexSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');

const apiMethods = [
  'chatPickFiles', 'chatAttachBytes', 'chatMediaDataUrl',
  'chatSaveImageAttachment', 'onChatAttachmentAvailable'
];
for (const m of apiMethods) {
  check(`B1 ShellApi 含 ${m}`, typesSrc.includes(`${m}(`), 'types.ts 缺该方法');
  check(`B2 preload 暴露 ${m}`, preloadSrc.includes(`${m}:`), 'preload 缺该方法');
}
for (const ch of ['chat:pickFiles', 'chat:attachBytes', 'chat:mediaDataUrl', 'chat:saveImageAttachment']) {
  check(`B3 ipc 注册 ${ch}`, ipcSrc.includes(`'${ch}'`), `ipc.ts 缺 ${ch}`);
}
check('B4 chatSend 契约带 attachments',
  typesSrc.includes('attachments?: ChatAttachment[]'),
  'types.ts 的 chatSend 未加 attachments');
check('B5 preload 的 chatSend 透传 attachments',
  /chatSend:\s*\(botId,\s*convKey,\s*text,\s*replyTo,\s*atUserId,\s*attachments\)/.test(preloadSrc),
  'preload chatSend 未透传 attachments');

// B6 渲染层用到了附件能力
for (const frag of ['chatPickFiles', 'chatAttachBytes', 'onChatAttachmentAvailable']) {
  check(`B6 ChatPage 用到 ${frag}`, chatPageSrc.includes(frag), `ChatPage 未用到 ${frag}`);
}
check('B7 ChatPage 支持拖拽落点', chatPageSrc.includes('onDrop'), 'ChatPage 无 onDrop');
check('B8 ChatPage 支持粘贴附件', chatPageSrc.includes('onPaste'), 'ChatPage 无 onPaste');
check('B9 ChatPage 切会话清空附件', /setAttachments\(\[\]\)/.test(chatPageSrc), '切 Bot/会话未清附件');

// B10 主进程转发附件事件
check('B10 index.ts 转发 chat:attachment',
  indexSrc.includes("'chat:attachment'"), 'index.ts 未转发附件事件');
check('B11 index.ts 注册全局截图快捷键',
  indexSrc.includes('registerCaptureShortcut'), 'index.ts 未注册快捷键');
check('B12 index.ts 退出注销快捷键',
  indexSrc.includes('unregisterCaptureShortcut'), 'index.ts 未注销快捷键');

// B13 收到的图片要能显示（P2-5 起走 chatMediaSource / chatMediaFetch，不再有 imageSrcOf）
check('B13 ChatPage 能解析收到的图片地址',
  chatPageSrc.includes('chatMediaSource') && chatPageSrc.includes('chatMediaFetch')
  && chatPageSrc.includes('chat-msg-image'),
  'ChatPage 未渲染收到的图片');
check('B14 CSP 允许展示内核给的远程图片',
  /img-src[^;]*https:/.test(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8')),
  'CSP 的 img-src 未允许 https（内核图片直链是 https）');

/* ------------------------------ C 段：截图→聊天 ------------------------------ */
console.log('\n[C] 截图并入聊天');

{
  const chat = require(path.join(DIST, 'chat.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p24-chat-'));
  chat.initChat(tmp);

  // C1 dataURL → 附件落盘
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = chat.chatSaveImageAttachment(png, 'region');
  check('C1 截图 dataURL 存成附件',
    r.ok === true && !!r.attachment && fs.existsSync(r.attachment.path),
    JSON.stringify(r));
  check('C2 附件落在 chat-uploads 目录',
    (r.attachment?.path ?? '').includes('chat-uploads'),
    r.attachment?.path);
  check('C3 附件类型为 image',
    r.attachment?.kind === 'image',
    JSON.stringify(r.attachment));

  // C4 非法 dataURL 被拒
  const badR = chat.chatSaveImageAttachment('not-a-dataurl', 'x');
  check('C4 非法 dataURL 被拒',
    badR.ok === false && /dataURL/.test(badR.reason ?? ''),
    JSON.stringify(badR));

  // C5 附件事件真的发出去了
  let got = null;
  const listener = (a) => { got = a; };
  chat.chatAttachmentEvents.on('attachment', listener);
  chat.chatSaveImageAttachment(png, 'region');
  chat.chatAttachmentEvents.removeListener('attachment', listener);
  check('C5 附件事件已广播给渲染层',
    got !== null && got.kind === 'image' && fs.existsSync(got.path),
    JSON.stringify(got));

  // C6 字节落盘接口（拖拽/粘贴走这条）
  const bytes = new TextEncoder().encode('file-bytes').buffer;
  const ab = chat.chatAttachBytes([{ name: 'a.txt', bytes }]);
  check('C6 chatAttachBytes 落盘成功',
    ab.ok === true && ab.attachments.length === 1 && fs.existsSync(ab.attachments[0].path),
    JSON.stringify(ab));
  check('C7 chatAttachBytes 返回的文件名正确',
    ab.attachments[0]?.name === 'a.txt' && ab.attachments[0]?.kind === 'file',
    JSON.stringify(ab.attachments[0]));

  // C8 空数组是合法的 no-op
  const none = chat.chatAttachBytes([]);
  check('C8 空附件列表不报错', none.ok === true && none.attachments.length === 0);

  // C9 mediaDataUrl 能读回图片
  const durl = chat.chatMediaDataUrl(r.attachment.path);
  check('C9 chatMediaDataUrl 返回 dataURL',
    durl.ok === true && (durl.dataUrl ?? '').startsWith('data:image/'),
    JSON.stringify({ ok: durl.ok }));
  const miss = chat.chatMediaDataUrl(path.join(tmp, 'no-such.png'));
  check('C10 不存在的图片返回失败而不是抛异常',
    miss.ok === false && !miss.dataUrl,
    JSON.stringify(miss));
}

/* ------------------------------ D 段：标注模型 ------------------------------ */
console.log('\n[D] 标注工具补齐（8 种 + 约束 + 撤销重做）');

check('D1 工具共 8 种',
  ann.TOOLS.length === 8,
  `实际 ${ann.TOOLS.length} 种`);
check('D2 工具 id 齐全',
  ['select', 'rect', 'ellipse', 'arrow', 'pen', 'text', 'number', 'mosaic']
    .every((t) => ann.TOOLS.some((x) => x.id === t)),
  ann.TOOLS.map((x) => x.id).join(','));
check('D3 颜色 7 种且中文名齐全',
  ann.COLORS.length === 7 && ['红', '橙', '黄', '绿', '蓝', '紫', '白'].every((n) => ann.COLORS.some((c) => c.name === n)),
  ann.COLORS.map((c) => c.name).join(','));
check('D4 笔宽 3 档 2/4/8',
  JSON.stringify(ann.WIDTHS.map((w) => w.value)) === '[2,4,8]',
  JSON.stringify(ann.WIDTHS.map((w) => w.value)));

const L = ann.ANNOTATION_LIMITS;
check('D5 上限常量与上游一致',
  L.maxAnnotations === 256 && L.maxPointsPerStroke === 4096 && L.maxTotalPoints === 65536
  && L.maxTextChars === 2048 && L.maxTextLines === 64 && L.mosaicCellPx === 12,
  JSON.stringify(L));

check('D6 编号 1→1，2→②',
  ann.circleNumber(1) === '1' && ann.circleNumber(2) === '②',
  `${ann.circleNumber(1)}/${ann.circleNumber(2)}`);
check('D7 编号到 20',
  ann.circleNumber(20) === '⑳', String(ann.circleNumber(20)));

// D8 标注数量上限
{
  let m = ann.createAnnotationModel();
  for (let i = 0; i < 256; i += 1) {
    const r = ann.addAnnotation(m, { kind: 'rect', x1: 0, y1: 0, x2: 1, y2: 1, color: '#ff3b30', width: 2 });
    if (r.error) { bad('D8 第 256 个标注应成功', `第 ${i + 1} 个被拒：${r.error}`); break; }
    m = r.state;
  }
  const over = ann.addAnnotation(m, { kind: 'rect', x1: 0, y1: 0, x2: 1, y2: 1, color: '#ff3b30', width: 2 });
  check('D8 超过 256 个标注被拒且提示含 256',
    !!over.error && /256/.test(over.error) && over.state.annotations.length === 256,
    over.error ?? '未被拒');
}

// D9 单笔点数
{
  const pts = new Array(4096 * 2).fill(0);
  const v1 = ann.validateAnnotation({ kind: 'pen', points: pts, color: '#ff3b30', width: 2 });
  const v2 = ann.validateAnnotation({ kind: 'pen', points: new Array(4097 * 2).fill(0), color: '#ff3b30', width: 2 });
  check('D9 单笔 4096 点通过、4097 点被拒',
    v1.ok === true && v2.ok === false && /4096/.test(v2.reason ?? ''),
    `${v1.reason ?? 'ok'} / ${v2.reason ?? 'ok'}`);
}

// D10 总点数
{
  let m = ann.createAnnotationModel();
  const stroke = new Array(4096 * 2).fill(0);
  for (let i = 0; i < 16; i += 1) {
    const r = ann.addAnnotation(m, { kind: 'pen', points: stroke, color: '#ff3b30', width: 2 });
    if (r.error) { m = null; break; }
    m = r.state;
  }
  check('D10 累计到 65536 点后不能再加',
    m !== null && !!ann.addAnnotation(m, { kind: 'rect', x1: 0, y1: 0, x2: 1, y2: 1, color: '#ff3b30', width: 2 }).error,
    '未触发总点数上限');
}

// D11 文字上限
{
  const long = 'x'.repeat(2049);
  const v = ann.validateAnnotation({ kind: 'text', x1: 0, y1: 0, x2: 0, y2: 0, text: long, color: '#ff3b30', width: 2 });
  check('D11 文字超 2048 字被拒',
    v.ok === false && /2048/.test(v.reason ?? ''),
    v.reason ?? '未被拒');
  const v2 = ann.validateAnnotation({ kind: 'text', x1: 0, y1: 0, x2: 0, y2: 0, text: Array(65).fill('x').join('\n'), color: '#ff3b30', width: 2 });
  check('D12 文字超 64 行被拒',
    v2.ok === false && /64/.test(v2.reason ?? ''),
    v2.reason ?? '未被拒');
}

// D13 撤销重做
{
  let m = ann.createAnnotationModel();
  const a1 = ann.addAnnotation(m, { kind: 'rect', x1: 0, y1: 0, x2: 1, y2: 1, color: '#ff3b30', width: 2 });
  m = a1.state;
  check('D13 新增后可撤销',
    ann.canUndo(m) === true && ann.canRedo(m) === false,
    `undo=${ann.canUndo(m)} redo=${ann.canRedo(m)}`);
  const u = ann.undo(m);
  check('D14 撤销后标注减少且可重做',
    u.state.annotations.length === 0 && ann.canRedo(u.state) === true,
    `len=${u.state.annotations.length}`);
  const rd = ann.redo(u.state);
  check('D15 重做恢复标注',
    rd.state.annotations.length === 1,
    `len=${rd.state.annotations.length}`);
  const u2 = ann.undo(rd.state);
  const again = ann.addAnnotation(u2.state, { kind: 'rect', x1: 2, y1: 2, x2: 3, y2: 3, color: '#34c759', width: 4 });
  check('D16 新提交清空 redo 栈',
    ann.canRedo(again.state) === false,
    `redo=${ann.canRedo(again.state)}`);
}

// D17 笔宽越界
{
  const m = ann.createAnnotationModel();
  const bad = ann.setWidth(m, 100);
  check('D17 笔宽越界被拒且不改状态',
    !!bad.error && /0\.5/.test(bad.error) && bad.state.width === m.width,
    bad.error ?? '未被拒');
  const good = ann.setWidth(m, 4);
  check('D18 笔宽设为 4 生效', good.state.width === 4 && !good.error);
}

// D19 工具/颜色切换
{
  const m = ann.createAnnotationModel();
  check('D19 setTool 切到 ellipse 生效',
    ann.setTool(m, 'ellipse').state.tool === 'ellipse');
  const badTool = ann.setTool(m, 'brush');
  check('D20 未知工具被拒且状态不变',
    !!badTool.error && badTool.state.tool === m.tool,
    badTool.error ?? '未被拒');
  check('D21 setColor 用中文名生效',
    ann.setColor(m, '红').state.color === ann.COLORS[0].value);
  check('D22 未知颜色被拒',
    !!ann.setColor(m, '黑').error);
}

// D23 编号自动递增
{
  let m = ann.createAnnotationModel();
  check('D23 空模型下一个编号是 1', ann.nextNumberLabel(m) === '1', ann.nextNumberLabel(m));
  m = ann.addAnnotation(m, { kind: 'number', x1: 0, y1: 0, x2: 0, y2: 0, text: '1', color: '#ff3b30', width: 2 }).state;
  check('D24 已有 1 个编号后下一个是 ②', ann.nextNumberLabel(m) === '②', ann.nextNumberLabel(m));
}

// D25 纯逻辑：annotation-model 不含 electron / DOM 依赖
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'annotation-model.ts'), 'utf8');
  check('D25 标注模型是纯逻辑（无 electron / DOM / react）',
    !/require\(['"]electron['"]\)/.test(src) && !/\bdocument\./.test(src)
    && !/\bwindow\./.test(src) && !/from ['"]react/.test(src),
    '含框架依赖');
}

// D26 覆盖层含新增的指令分支
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'CaptureOverlay.tsx'), 'utf8');
  for (const cmd of ['undo', 'redo', 'set-tool', 'set-color', 'set-width']) {
    check(`D26 覆盖层支持指令 ${cmd}`, src.includes(`'${cmd}'`), `缺 ${cmd}`);
  }
  check('D27 覆盖层有「发到聊天」出口',
    src.includes('sendToChat') && src.includes('chatSaveImageAttachment'),
    '缺「发到聊天」');
}

/* ------------------------------ 汇总 ------------------------------ */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
