import { createContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { X } from 'lucide-react';
import { documentMedia, type MediaItem } from '../lib/document-media';
import { detectKind, previewMime, type PreviewFile } from '../lib/files';
import { localResource } from '../lib/html-resources';
import { usePreviewPreferences } from './PreviewPreferences';

async function localMedia(file: PreviewFile, relative: string) {
  const bytes = await invoke<ArrayBuffer>('read_html_resource', { path: file.path, relative });
  return new Blob([bytes], { type: previewMime(relative) });
}

type Package = Awaited<ReturnType<typeof documentMedia>>;
export const MediaContext = createContext<{
  pack?: Package;
  open: (item: MediaItem) => void;
}>({ open: () => {} });
export default function DocumentMedia({
  file,
  children,
}: {
  file: PreviewFile;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [pack, setPack] = useState<Package>();
  const [selected, open] = useState<MediaItem>();
  const { preferences } = usePreviewPreferences();
  const limit = preferences.maxArchiveEntryMiB * 1024 * 1024;
  useEffect(() => {
    setPack(undefined);
    if (!['pptx', 'epub'].includes(detectKind(file.name)))
      return;
    const abort = new AbortController();
    void documentMedia(file, limit, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted && data.items.length) setPack(data);
      })
      .catch(() => {
        /* The document reader handles corrupt or encrypted packages. */
      });
    return () => abort.abort();
  }, [file, limit]);
  useEffect(() => {
    const container = root.current!;
    const abort = new AbortController();
    function click(e: Event) {
      const el = (e.target as HTMLElement)?.closest?.(
        'img,button[data-play-media],button[data-book-media]',
      ) as HTMLElement | null;
      if (
        !el ||
        (el.ownerDocument === document &&
          !el.closest('.document-paper,.presentation-cover,.presentation-first'))
      )
        return;
      const relative = localResource(el.dataset.playMedia || '');
      if (el.dataset.bookMedia && pack) {
        const item = pack.items.find((m) => m.name === el.dataset.bookMedia);
        if (item) open(item);
      } else if (
        relative &&
        file.path &&
        ['markdown', 'html'].includes(detectKind(file.name)) &&
        /^(video|audio)\//.test(previewMime(relative))
      ) {
        const type = previewMime(relative);
        const item: MediaItem = { name: relative, type, load: () => localMedia(file, relative) };
        open(item);
      } else if (el.tagName === 'IMG') {
        const img = el as HTMLImageElement;
        if (!img.src && !img.dataset.localImage) return;
        open({
          name: img.alt || '图片',
          type: 'image',
          load: async () => {
            if (img.currentSrc || img.src) return img.currentSrc || img.src;
            const path = img.dataset.localImage!;
            if (
              !file.path ||
              detectKind(file.name) !== 'markdown' ||
              !previewMime(path).startsWith('image/')
            )
              throw new Error('图片不可用');
            return localMedia(file, path);
          },
        });
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }
    const options = { capture: true, signal: abort.signal };
    const attach = (frame: HTMLIFrameElement) =>
      frame.contentDocument?.addEventListener('click', click, options);
    container.addEventListener('click', click, options);
    container.addEventListener(
      'load',
      (e) => {
        if (e.target instanceof HTMLIFrameElement) attach(e.target);
      },
      options,
    );
    container.querySelectorAll('iframe').forEach(attach);
    return () => abort.abort();
  }, [file, pack]);
  return (
    <MediaContext.Provider value={{ pack, open }}>
      <div ref={root} style={{ display: 'contents' }}>
        {children}
      </div>
      {selected && <MediaDialog item={selected} close={() => open(undefined)} />}
    </MediaContext.Provider>
  );
}

function MediaDialog({ item, close }: { item: MediaItem; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="document-media-dialog"
      aria-label="文档媒体"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.code === 'Space') {
          e.preventDefault();
          if (!e.repeat) close();
        }
      }}
    >
      <button aria-label="关闭媒体" onClick={close}>
        <X />
      </button>
      <MediaContent item={item} />
    </dialog>
  );
}
function MediaContent({ item }: { item: MediaItem }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    let url = '';
    void item
      .load(abort.signal)
      .then((value) => {
        if (abort.signal.aborted) return;
        if (typeof value === 'string') setSrc(value);
        else {
          url = URL.createObjectURL(value);
          setSrc(url);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [item]);
  const fail = () => setError('此媒体无法解码或文件已损坏');
  if (error || !src) return <span>{error || '正在读取媒体…'}</span>;
  if (item.type.startsWith('video')) return <video autoPlay controls src={src} onError={fail} />;
  if (item.type.startsWith('audio')) return <audio autoPlay controls src={src} onError={fail} />;
  return (
    <img
      src={src}
      alt={item.name}
      draggable={false}
      onError={fail}
      referrerPolicy="no-referrer"
      style={{ transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + zoom + ')' }}
      onDoubleClick={(e) => {
        setOffset({ x: 0, y: 0 });
        setZoom(zoom === 1 ? e.currentTarget.naturalWidth / e.currentTarget.width : 1);
      }}
      onWheel={(e) => {
        e.stopPropagation();
        setZoom((z) => Math.max(0.1, Math.min(16, z * (e.deltaY < 0 ? 1.2 : 1 / 1.2))));
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onPointerMove={(e) => {
        if (drag.current)
          setOffset({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
      }}
    />
  );
}
