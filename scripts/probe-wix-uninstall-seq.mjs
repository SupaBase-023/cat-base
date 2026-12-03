/**
 * 实证 WiX v3 里 `UninstallExecuteSequence` 的合法位置。
 *
 * 已排除：Product 内（CNDL0005）、Package 内（CNDL0005）。
 *
 * 用法：node scripts/probe-wix-uninstall-seq.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WIX = path.join(ROOT, 'tools', 'wix');
const TMP = path.join(ROOT, 'release', `wix-probe2-${Date.now()}`);
fs.mkdirSync(TMP, { recursive: true });
fs.writeFileSync(path.join(TMP, 'a.txt'), 'x');

const HEAD =
  '<?xml version="1.0" encoding="utf-8"?>\n<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">';
const PROD_OPEN =
  '<Product Id="{33333333-3333-3333-3333-333333333333}" Name="t" Language="2052" Version="1.0.0" Manufacturer="m" UpgradeCode="{22222222-2222-2222-2222-222222222222}">';
const PROD_BODY =
  '<Package InstallerVersion="500" Compressed="yes" InstallScope="perMachine" Platform="x64" /><MediaTemplate EmbedCab="yes" />' +
  '<Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramFiles64Folder"><Directory Id="INSTALLFOLDER" Name="App" /></Directory></Directory>' +
  '<Component Id="c1" Directory="INSTALLFOLDER" Guid="{11111111-1111-1111-1111-111111111111}"><File Id="f1" Name="a.txt" Source="a.txt" KeyPath="yes" /></Component>' +
  '<Feature Id="M" Level="1" />';

const CASES = {
  'F: UninstallExecuteSequence 放 Wix 层（</Product> 之后）':
    `${HEAD}${PROD_OPEN}${PROD_BODY}</Product><UninstallExecuteSequence><RemoveExistingProducts /></UninstallExecuteSequence></Wix>`,

  'G: 用 RemoveExistingProducts 代替（MajorUpgrade 自带，不需要）':
    `${HEAD}${PROD_OPEN}${PROD_BODY}</Product></Wix>`,

  'H: UninstallExecuteSequence 放 Product 内（对照，已知不行）':
    `${HEAD}${PROD_OPEN}${PROD_BODY}<UninstallExecuteSequence><RemoveExistingProducts /></UninstallExecuteSequence></Product></Wix>`
};

console.log('\n=== UninstallExecuteSequence 位置实证 ===\n');
for (const [name, xml] of Object.entries(CASES)) {
  const wxs = path.join(TMP, 'p.wxs');
  fs.writeFileSync(wxs, xml, 'utf8');
  try {
    execFileSync(path.join(WIX, 'candle.exe'), ['-nologo', '-arch', 'x64', '-out', path.join(TMP, 'p.wixobj'), wxs], { stdio: 'pipe' });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    const msg = String(err.stdout ?? '') + String(err.stderr ?? '');
    const line = (msg.split('\n').find((l) => /error/i.test(l)) ?? '').trim();
    console.log(`  FAIL  ${name}`);
    console.log(`        ${line.slice(0, 150)}`);
  }
}
console.log('');
