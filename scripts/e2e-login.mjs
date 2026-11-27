import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const bots = require(path.resolve(here, '..', 'dist', 'main', 'bots.js'));
const dataDir = path.join(process.env.APPDATA, 'napcat-base');
bots.initBots(dataDir);
const target = bots.listBots()[0];
(async () => {
  await bots.startBot(target.id);
  let running = false;
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 2000));
    if (bots.botStates()[target.id].state === 'running') { running = true; break; }
  }
  console.log('running:', running);
  if (running) {
    const list = await bots.botQuickLoginList(target.id).catch((e) => [`ERR:${e.message}`]);
    console.log('quickLoginList →', JSON.stringify(list));
  }
  bots.stopBot(target.id);
  await new Promise((r) => setTimeout(r, 2500));
  console.log('final:', bots.botStates()[target.id].state);
  process.exit(0);
})();
