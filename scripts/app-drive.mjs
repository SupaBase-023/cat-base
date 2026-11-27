/**
 * 通过 Chrome DevTools 协议驱动已运行的应用，用应用自己的 preload API 执行操作。
 * 这样「启动 Bot」是由应用进程发起的（内核子进程归属于应用），不是外部脚本代劳。
 *
 *   node scripts/app-drive.mjs "window.shellApi.botsStates()"
 *   node scripts/app-drive.mjs "await window.shellApi.botStart('bot_builtin-snowcat-01')"
 */
const port = Number(process.env.CDP_PORT ?? 9222);
const expr = process.argv.slice(2).join(' ');

async function targets() {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return res.json();
}

const list = await targets();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.error('没有可用的 page target');
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  const p = pending.get(msg.id);
  if (p) { pending.delete(msg.id); p(msg); }
});

await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});

function send(method, params) {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const wrapped = `(async () => { return (${expr}); })()`;
const r = await send('Runtime.evaluate', {
  expression: wrapped,
  awaitPromise: true,
  returnByValue: true,
  userGesture: true
});
if (r.result?.exceptionDetails) {
  console.log('EXCEPTION', JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails));
} else {
  console.log(JSON.stringify(r.result?.result?.value ?? null, null, 2));
}
ws.close();
process.exit(0);
