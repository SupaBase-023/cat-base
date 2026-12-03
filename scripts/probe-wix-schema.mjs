/**
 * 实证 WiX v3 的结构规则（哪个父元素能放什么）。
 *
 * 目的：找出「ComponentGroup / ComponentGroupRef / DirectoryRef」的合法嵌套组合，
 * 不再靠猜 —— 之前已经连踩四条规则（ComponentGroup 不能进 DirectoryRef、
 * Fragment 不能进 Product、DirectoryRef 不能放 </Wix> 之后…）。
 *
 * 做法：生成若干个最小 .wxs，逐个跑 candle，看哪个通过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WIX = path.join(ROOT, 'tools', 'wix');
const TMP = path.join(ROOT, 'release', `wix-probe-${Date.now()}`);
fs.mkdirSync(TMP, { recursive: true });

const PROD = '<Product Id="{33333333-3333-3333-3333-333333333333}" Name="t" Language="2052" Version="1.0.0" Manufacturer="m" UpgradeCode="{22222222-2222-2222-2222-222222222222}"><Package InstallerVersion="500" Compressed="yes" InstallScope="perMachine" Platform="x64" /><MediaTemplate EmbedCab="yes" /><Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramFiles64Folder"><Directory Id="INSTALLFOLDER" Name="App" /></Directory></Directory>';

const COMP = '<Component Id="c1" Directory="INSTALLFOLDER" Guid="{11111111-1111-1111-1111-111111111111}"><File Id="f1" Name="a.txt" Source="a.txt" KeyPath="yes" /></Component>';

const CASES = {
  'A: DirectoryRef 里放 ComponentGroupRef（ComponentGroup 在顶层 Fragment）':
    `${PROD}<DirectoryRef Id="INSTALLFOLDER"><ComponentGroupRef Id="HG" /></DirectoryRef><Feature Id="M" Level="1" /></Product><Fragment><ComponentGroup Id="HG">${COMP}</ComponentGroup></Fragment></Wix>`,

  'B: DirectoryRef 里放 Component（不用 ComponentGroup）':
    `${PROD}<DirectoryRef Id="INSTALLFOLDER">${COMP}</DirectoryRef><Feature Id="M" Level="1" /></Product></Wix>`,

  'C: ComponentGroup 放 Product 里，DirectoryRef 里引用':
    `${PROD}<ComponentGroup Id="HG">${COMP}</ComponentGroup><DirectoryRef Id="INSTALLFOLDER"><ComponentGroupRef Id="HG" /></DirectoryRef><Feature Id="M" Level="1" /></Product></Wix>`,

  'D: 顶层 Fragment 里 DirectoryRef + ComponentGroupRef，ComponentGroup 在另一 Fragment':
    `${PROD}<Feature Id="M" Level="1" /></Product><Fragment><DirectoryRef Id="INSTALLFOLDER"><ComponentGroupRef Id="HG" /></DirectoryRef></Fragment><Fragment><ComponentGroup Id="HG">${COMP}</ComponentGroup></Fragment></Wix>`,

  'E: Product 里放 Component（不用 ComponentGroup）':
    `${PROD}${COMP}<Feature Id="M" Level="1" /></Product></Wix>`
};

fs.writeFileSync(path.join(TMP, 'a.txt'), 'x');

console.log('\n=== WiX v3 结构规则实证 ===\n');
for (const [name, raw] of Object.entries(CASES)) {
  const xml = raw.split('</Wix>').join('');
  const wxs = path.join(TMP, 'p.wxs');
  fs.writeFileSync(wxs, `<?xml version="1.0" encoding="utf-8"?>\n<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">${xml}</Wix>`, 'utf8');
  try {
    execFileSync(path.join(WIX, 'candle.exe'), ['-nologo', '-arch', 'x64', '-out', path.join(TMP, 'p.wixobj'), wxs], { stdio: 'pipe' });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    const msg = String(err.stdout ?? '') + String(err.stderr ?? '');
    const line = (msg.split('\n').find((l) => /error/i.test(l)) ?? '').trim();
    console.log(`  FAIL  ${name}`);
    console.log(`        ${line.slice(0, 160)}`);
  }
}
console.log('');
