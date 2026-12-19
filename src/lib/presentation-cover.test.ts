import { zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { presentationCover } from './presentation-cover';

it('reads only bounded ranges of a large presentation and preserves the cover bytes', async () => {
  const cover = Uint8Array.of(255, 216, 255, 217);
  const deck = zipSync({
    'docProps/thumbnail.jpeg': cover,
    'ppt/media/video.mp4': [new Uint8Array(20 * 1024 * 1024), { level: 0 }],
  });
  let total = 0;
  const result = await presentationCover(
    deck.length,
    async (offset, length) => {
      total += length;
      return deck.slice(offset, offset + length);
    },
    new AbortController().signal,
  );
  expect(total).toBeLessThan(70000);
  expect(result?.type).toBe('image/jpeg');
  expect(new Uint8Array(await result!.arrayBuffer())).toEqual(cover);
});

it('skips absent covers and rejects excessive expansion or cancelled reads', async () => {
  const controller = new AbortController();
  let deck = zipSync({});
  const load = () =>
    presentationCover(deck.length, async (o, n) => deck.slice(o, o + n), controller.signal);
  expect(await load()).toBeUndefined();
  deck = zipSync({ 'docProps/thumbnail.png': new Uint8Array(512 * 1024 + 1) });
  await expect(load()).rejects.toThrow('MB');
  controller.abort();
  await expect(load()).rejects.toMatchObject({ name: 'AbortError' });
});
