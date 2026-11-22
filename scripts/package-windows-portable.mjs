import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const built = path.join(root, 'src-tauri/target/release');
const binary = fs.readFileSync(path.join(built, 'space-preview.exe'));
const pe = binary.readUInt32LE(0x3c);
if (binary.toString('ascii', pe, pe + 4) !== 'PE\0\0' || binary.readUInt16LE(pe + 4) !== 0x8664)
  throw new Error('Expected a Windows x64 executable.');

const name = `SpacePreview-${config.version}-windows-x64`;
const folder = `${name}-portable`;
const files = { [`${folder}/SpacePreview.exe`]: binary };
function add(source, destination) {
  if (fs.statSync(source).isDirectory()) {
    for (const entry of fs.readdirSync(source)) add(path.join(source, entry), `${destination}/${entry}`);
  } else {
    files[`${folder}/${destination}`] = fs.readFileSync(source);
  }
}
// Keep the portable package's notices and licenses identical to the installer resources.
for (const [source, destination] of Object.entries(config.bundle.resources))
  add(path.resolve(root, 'src-tauri', source), destination.replace(/\/$/, ''));
add(path.join(root, 'LICENSE'), 'LICENSE');
files[`${folder}/使用说明.txt`] = strToU8(`瞬览 SpacePreview ${config.version} · Windows x64 免安装版

1. 将整个文件夹解压到固定位置，不要直接从压缩包中运行。
2. 双击 SpacePreview.exe；在资源管理器或桌面选中文件后按空格预览。
3. 需要 Windows 10/11 x64 和 Microsoft Edge WebView2 Runtime。
   缺少 WebView2 时请使用安装版，或从微软官网安装运行时：
   https://developer.microsoft.com/microsoft-edge/webview2/
4. 本包免安装，但设置和缓存仍使用当前用户的应用数据目录，与安装版共享；
   不属于将所有数据保存在程序目录的隔离便携模式。
5. 请先退出已运行的瞬览再启动此版本。若启用过开机启动，移动文件夹后需重新设置。
6. 此本地构建没有 Windows Authenticode 发布者签名；不要将更新校验签名视为代码签名。

官网：https://spacepreview.likh.cn/
源码：https://github.com/likehao19/SpacePreview
`);
const installers = fs.readdirSync(path.join(built, 'bundle/nsis'))
  .filter((file) => file.endsWith('.exe') && file.includes(`_${config.version}_`));
if (installers.length !== 1) throw new Error(`Expected one ${config.version} installer.`);
const output = path.join(root, 'release');
fs.mkdirSync(output, { recursive: true });
const setupName = `${name}-setup.exe`;
const zipName = `${name}-portable.zip`;
fs.copyFileSync(path.join(built, 'bundle/nsis', installers[0]), path.join(output, setupName));
fs.writeFileSync(path.join(output, zipName), zipSync(files, { level: 6 }));
fs.writeFileSync(path.join(output, `${name}-SHA256SUMS.txt`), [setupName, zipName].map((file) =>
  `${createHash('sha256').update(fs.readFileSync(path.join(output, file))).digest('hex')}  ${file}\n`
).join(''));
console.log(`Created ${path.join(output, setupName)}\nCreated ${path.join(output, zipName)}`);
