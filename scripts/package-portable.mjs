import fs from 'node:fs';
import { createWindowsPortable } from './windows-portable.mjs';

if (process.platform === 'win32') {
  const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
  fs.mkdirSync('release-assets', { recursive: true });
  console.log(createWindowsPortable('src-tauri/target/release/space-preview.exe', 'release-assets', version));
}
