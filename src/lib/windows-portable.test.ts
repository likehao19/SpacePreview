import { expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
// @ts-expect-error Release scripts are Node ESM modules.
import { createWindowsPortable } from '../../scripts/windows-portable.mjs';

test('portable ZIP includes executable, configured resources, license and manual update instructions', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'spacepreview-portable-'));
  try {
    const binary = path.join(temporary, 'space-preview.exe');
    fs.writeFileSync(binary, 'test executable');
    const output = createWindowsPortable(binary, temporary, '1.2.3');
    expect(path.basename(output)).toBe('SpacePreview-1.2.3-windows-x64-portable.zip');
    const files = unzipSync(fs.readFileSync(output));
    expect(strFromU8(files['SpacePreview/SpacePreview.exe'])).toBe('test executable');
    expect(files['SpacePreview/.spacepreview-portable']).toBeDefined();
    expect(files['SpacePreview/LICENSE']).toBeDefined();
    expect(files['SpacePreview/THIRD-PARTY-NOTICES.md']).toBeDefined();
    expect(files['SpacePreview/licenses/index.json']).toBeDefined();
    expect(files['SpacePreview/third-party/acadrust-0.6.8/LICENSE']).toBeDefined();
    expect(strFromU8(files['SpacePreview/README.txt'])).toContain('WebView2');
    expect(strFromU8(files['SpacePreview/README.txt'])).toContain('完整解压替换');
    expect(Object.keys(files).every((name) => name.startsWith('SpacePreview/'))).toBe(true);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
