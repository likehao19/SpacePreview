import { zipSync } from 'fflate';
import { it, expect } from 'vitest';
import { documentMedia } from './document-media';

function sample(name: string) {
  const bytes = zipSync({
    'docProps/thumbnail.jpeg': new Uint8Array(10),
    'ppt/media/photo.jpg': new Uint8Array(200),
    'ppt/media/movie.mp4': [new Uint8Array(1024 * 1024), { level: 0 }],
    'ppt/media/sound.wav': new Uint8Array(10),
    'ppt/media/object.exe': new Uint8Array(10),
    'ppt/slides/slide1.xml': new Uint8Array(10),
  });
  return {
    name,
    id: name,
    modified: 0,
    mime: '',
    size: bytes.length,
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>]),
  };
}

it('indexes Office media without reading the movie and enforces the extraction limit', async () => {
  const file = sample('meeting.pptx');
  const abort = new AbortController();
  let total = 0;
  const slice = file.blob.slice.bind(file.blob);
  file.blob.slice = (start = 0, end = file.size) => {
    total += end - start;
    return slice(start, end);
  };
  const { items } = await documentMedia(file, 1024, abort.signal);
  expect(total).toBeLessThan(70000);
  expect(items.map((i) => i.type)).toEqual(['image/jpeg', 'video/mp4', 'audio/wav']);
  await expect(items[1].load(abort.signal)).rejects.toThrow('MB');
  abort.abort();
  await expect(items[0].load(abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
});
