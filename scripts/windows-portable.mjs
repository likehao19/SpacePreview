import fs from 'node:fs';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';

export function createWindowsPortable(binary, destination, version) {
  const files = {};
  const add = (source, name) => {
    if (fs.statSync(source).isDirectory()) {
      for (const child of fs.readdirSync(source)) add(path.join(source, child), `${name}/${child}`);
    } else files[`SpacePreview/${name}`] = fs.readFileSync(source);
  };
  add(binary, 'SpacePreview.exe');
  const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  for (const [source, name] of Object.entries(config.bundle.resources))
    add(path.resolve('src-tauri', source), name.replace(/\/$/, ''));
  add('LICENSE', 'LICENSE');
  files['SpacePreview/.spacepreview-portable'] = strToU8('SpacePreview portable\n');
  files['SpacePreview/README.txt'] = strToU8(
    'SpacePreview Windows x64 便携版\n\n' +
      '解压整个文件夹后运行 SpacePreview.exe，请保留附带资源目录。\n' +
      '需要 Microsoft Edge WebView2 Runtime；未安装时请先从微软官网下载。\n' +
      '设置和缓存仍保存在当前用户的应用数据目录，不随便携文件夹迁移。\n' +
      '更新请退出程序，下载新版便携 ZIP 并完整解压替换。\n' +
      '下载：https://spacepreview.likh.cn/downloads/latest/SpacePreview-windows-x64-portable.zip\n',
  );
  const output = path.join(destination, `SpacePreview-${version}-windows-x64-portable.zip`);
  fs.writeFileSync(output, zipSync(files));
  return output;
}
