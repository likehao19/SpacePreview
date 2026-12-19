import { Reader, ZipReader } from '@zip.js/zip.js';
import { readArchiveRange, type RangeReader } from './zip-range';
import type { ArchiveEntry } from './worker-types';

export async function readEncryptedZipEntry(
  size: number,
  read: RangeReader,
  entry: ArchiveEntry,
  password: string,
  limit: number,
  signal: AbortSignal,
) {
  class RangeZipReader extends Reader<undefined> {
    size = size;

    readUint8Array(offset: number, length: number) {
      return readArchiveRange(
        async (position, count) => {
          signal.throwIfAborted();
          const bytes = await read(position, count);
          signal.throwIfAborted();
          return bytes;
        },
        offset,
        Math.min(length, size - offset),
      );
    }
  }

  const zip = new ZipReader(new RangeZipReader(undefined), { useWebWorkers: false });
  try {
    for await (const item of zip.getEntriesGenerator()) {
      signal.throwIfAborted();
      if (item.offset !== entry.offset) continue;
      if (
        item.directory ||
        !item.encrypted ||
        item.uncompressedSize !== entry.size ||
        item.compressedSize !== entry.compressed ||
        item.uncompressedSize > limit ||
        item.compressedSize > limit
      ) {
        throw new Error('加密条目信息已变化或超过预览上限。');
      }
      const chunks: BlobPart[] = [];
      let length = 0;
      await item.getData(
        new WritableStream<Uint8Array>({
          write(bytes) {
            signal.throwIfAborted();
            length += bytes.byteLength;
            if (length > entry.size) throw new Error('解压内容超过声明大小。');
            chunks.push(bytes as Uint8Array<ArrayBuffer>);
          },
        }),
        { password, checkSignature: true, signal },
      );
      if (length !== entry.size) throw new Error('解压内容不完整。');
      return new Blob(chunks);
    }
    throw new Error('找不到加密条目。');
  } finally {
    await zip.close();
  }
}
