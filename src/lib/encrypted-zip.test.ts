import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { expect, test } from 'vitest';
import { readEncryptedZipEntry } from './encrypted-zip';
import { parseZipDirectory, readZipDirectory } from './zip-range';

test.each([true, false])(
  'encrypted ZIP preview checks the password (ZipCrypto: %s)',
  async (zipCrypto) => {
    const content = new TextEncoder().encode('加密文件预览');
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add('文件.txt', new Uint8ArrayReader(content), {
      password: 'preview-test',
      zipCrypto,
    });
    const bytes = await writer.close();
    const read = async (offset: number, length: number) => bytes.slice(offset, offset + length);
    const directory = await readZipDirectory(bytes.length, read);
    const [entry] = parseZipDirectory(directory.bytes, directory.count);
    expect(entry.encrypted).toBe(true);
    const signal = new AbortController().signal;
    await expect(
      readEncryptedZipEntry(bytes.length, read, entry, 'wrong', 4096, signal),
    ).rejects.toThrow();
    const result = await readEncryptedZipEntry(
      bytes.length,
      read,
      entry,
      'preview-test',
      4096,
      signal,
    );
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(content);
    await expect(
      readEncryptedZipEntry(bytes.length, read, entry, 'preview-test', 1, signal),
    ).rejects.toThrow();
    await expect(
      readEncryptedZipEntry(bytes.length, read, entry, 'preview-test', 4096, AbortSignal.abort()),
    ).rejects.toThrow();
  },
);
