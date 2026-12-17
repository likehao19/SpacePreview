import {
  inflateZipEntry,
  parseZipDirectory,
  readZipDirectory,
  readZipEntry,
  type RangeReader,
} from './zip-range';

// A cover is optional. Skip unusually large directories or images on the first paint.
const limit = 512 * 1024;

export async function presentationCover(size: number, read: RangeReader, signal: AbortSignal) {
  const range = async (offset: number, length: number) => {
    signal.throwIfAborted();
    if (length > limit) throw new Error('封面读取范围过大');
    const bytes = await read(offset, length);
    signal.throwIfAborted();
    return bytes;
  };
  const directory = await readZipDirectory(size, range);
  const entry = parseZipDirectory(directory.bytes, directory.count).find((item) =>
    /^docProps\/thumbnail\.(jpe?g|png)$/i.test(item.name),
  );
  if (!entry) return;
  const compressed = await readZipEntry(entry, size, range, limit);
  const bytes = inflateZipEntry(compressed, entry, limit);
  const type = /\.png$/i.test(entry.name) ? 'image/png' : 'image/jpeg';
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
}
