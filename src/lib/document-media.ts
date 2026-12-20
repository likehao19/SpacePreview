import { readRange } from './bridge';
import { previewMime, type PreviewFile } from './files';
import { localResource } from './html-resources';
import { parseInWorker } from './worker-client';
import { inflateZipEntry, parseZipDirectory, readZipDirectory, readZipEntry } from './zip-range';

export type MediaItem = {
  name: string;
  type: string;
  load: (signal: AbortSignal) => Promise<Blob | string>;
};
export type MediaBox = { x: number; y: number; width: number; height: number; item: MediaItem };

export function replaceMediaTags(doc: Document) {
  for (const tag of doc.querySelectorAll('video,audio')) {
    const src = tag.getAttribute('src') || tag.querySelector('source')?.getAttribute('src') || '';
    const path = localResource(src);
    if (!path || !/^(video|audio)\//.test(previewMime(path))) {
      tag.remove();
      continue;
    }
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.playMedia = src;
    button.textContent =
      '▶ 播放' +
      (previewMime(path).startsWith('video') ? '视频' : '音频') +
      ' · ' +
      path.split('/').pop();
    tag.replaceWith(button);
  }
  doc.querySelectorAll('source,track').forEach((el) => el.remove());
}

export async function documentMedia(file: PreviewFile, limit: number, signal: AbortSignal) {
  const reader = (abort: AbortSignal) => async (offset: number, length: number) => {
    abort.throwIfAborted();
    const bytes = await readRange(file, offset, length);
    abort.throwIfAborted();
    return bytes;
  };
  const read = reader(signal);
  const directory = await readZipDirectory(file.size, read);
  const entries =
    directory.count > 1500
      ? (await parseInWorker({ kind: 'archive-directory', name: file.name, ...directory }, signal))
          .entries!
      : parseZipDirectory(directory.bytes, directory.count);
  const parts = new Map(entries.map((e) => [e.name, e]));
  const items: MediaItem[] = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!/\.epub$/i.test(file.name) && !/^(?:(?:ppt|word|xl)\/media|Pictures|Media)\//i.test(name))
      continue;
    const type = previewMime(name);
    if (!/^(image|video|audio)\//.test(type) || entry.directory) continue;
    items.push({
      name,
      type,
      load: async (abort) => {
        const bytes = await readZipEntry(entry, file.size, reader(abort), limit);
        const data = (
          await parseInWorker(
            { kind: 'archive-data', name, bytes, entry, archiveEntryLimit: limit },
            abort,
          )
        ).data!;
        return new Blob([data as Uint8Array<ArrayBuffer>], { type });
      },
    });
  }
  const byName = new Map(items.map((i) => [i.name, i]));
  const xml = async (path: string, abort: AbortSignal) => {
    const entry = parts.get(path);
    if (!entry) throw new Error('缺少文档部件');
    const max = 2 * 1024 * 1024;
    const bytes = await readZipEntry(entry, file.size, reader(abort), max);
    const data = inflateZipEntry(bytes, entry, max);
    return new DOMParser().parseFromString(new TextDecoder().decode(data), 'application/xml');
  };
  async function relationships(path: string, abort: AbortSignal) {
    const doc = await xml(path.replace(/([^/]+)$/, '_rels/$1.rels'), abort);
    const map = new Map<string, string>();
    for (const rel of doc.getElementsByTagNameNS('*', 'Relationship')) {
      const target = localResource(
        rel.getAttribute('Target')?.replace(/^\//, '') || '',
        rel.getAttribute('Target')?.startsWith('/') ? '' : path,
      );
      if (target && rel.getAttribute('TargetMode') !== 'External')
        map.set(rel.getAttribute('Id')!, target);
    }
    return map;
  }
  // Follow presentation order rather than assuming slideN.xml is page N.
  const index = async () => {
    const path = 'ppt/presentation.xml';
    const [doc, rels] = await Promise.all([xml(path, signal), relationships(path, signal)]);
    const size = doc.getElementsByTagNameNS('*', 'sldSz')[0];
    const slides = Array.from(doc.getElementsByTagNameNS('*', 'sldId'), (id) =>
      rels.get(id.getAttribute('r:id')!),
    );
    return { slides, w: Number(size.getAttribute('cx')), h: Number(size.getAttribute('cy')) };
  };
  let order: ReturnType<typeof index> | undefined;
  async function slide(page: number, abort: AbortSignal) {
    const { slides, w, h } = await (order ??= index());
    const path = slides[page - 1];
    if (!path || !w || !h) return [];
    const [doc, rels] = await Promise.all([xml(path, abort), relationships(path, abort)]);
    const boxes: MediaBox[] = [];
    for (const pic of doc.getElementsByTagNameNS('*', 'pic')) {
      if (pic.parentElement?.localName !== 'spTree') continue;
      const first = (tag: string) => pic.getElementsByTagNameNS('*', tag)[0];
      const off = first('off'),
        ext = first('xfrm')?.getElementsByTagNameNS('*', 'ext')[0];
      const media = first('media') || first('videoFile') || first('audioFile') || first('blip');
      const id = media?.getAttribute('r:embed') || media?.getAttribute('r:link');
      const item = id && byName.get(rels.get(id) || '');
      if (!off || !ext || !item) continue;
      boxes.push({
        item,
        x: Number(off.getAttribute('x')) / w,
        y: Number(off.getAttribute('y')) / h,
        width: Number(ext.getAttribute('cx')) / w,
        height: Number(ext.getAttribute('cy')) / h,
      });
    }
    return boxes;
  }
  return { items, slide };
}
