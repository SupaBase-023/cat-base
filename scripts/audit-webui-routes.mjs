/**
 * 现场探针：把内核 WebUI 的只读接口逐个打一遍，确认 status.ts / api-client.ts 用的路由名是否真实存在。
 *   node scripts/audit-webui-routes.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const bots = require(path.resolve(here, '..', 'dist', 'main', 'bots.js'));
const api = require(path.resolve(here, '..', 'dist', 'main', 'api-client.js'));
const dataDir = path.join(process.env.APPDATA, 'napcat-base');
bots.initBots(dataDir);
const target = bots.listBots()[0];

function post(port, route, body, cred) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body ?? {}));
    const headers = { 'Content-Type': 'application/json', 'Content-Length': String(data.length) };
    if (cred) headers.Authorization = `Bearer ${cred}`;
    const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({ status: res.statusCode, body: b.slice(0, 300) }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.write(data);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await bots.startBot(target.id);
  let ok = false;
  for (let i = 0; i < 40 && !ok; i += 1) { await sleep(2000); ok = bots.botStates()[target.id].state === 'running'; }
  console.log('running =', ok);
  const token = JSON.parse(fs.readFileSync(path.join(target.runtimeRoot, 'config', 'webui.json'), 'utf8')).token;
  const login = await api.loginCredential(token, target.port);
  const cred = login.data?.Credential;
  console.log('credential =', cred ? 'got' : 'none');

  const routes = [
    '/api/QQLogin/GetQQLoginInfo',
    '/api/QQLogin/CheckLoginStatus',
    '/api/QQLogin/GetQuickLoginList',
    '/api/OneBot/GetOneBotList',
    '/api/OB11/GetConfig',
    '/api/OB11/GetStatus',
    '/api/NapCat/GetStatus',
    '/api/System/GetStatus',
    '/api/WebUI/GetConfig',
    '/api/QQLogin/GetLoginInfo'
  ];
  for (const r of routes) {
    const res = await post(target.port, r, {}, r.includes('auth') ? undefined : cred);
    console.log(`${r} → ${res.status} ${res.body.replace(/\s+/g, ' ').slice(0, 220)}`);
  }
  bots.stopBot(target.id);
  await sleep(3000);
  process.exit(0);
})();
