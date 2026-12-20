import { usePreviewLoading } from './PreviewLoading';
import { MediaContext } from './DocumentMedia';
import type { MediaBox, MediaItem } from '../lib/document-media';
import { useContext, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, TextLayer } from 'pdfjs-dist';

export default function PdfPage({
  doc,
  number,
  zoom,
  initialSize,
}: {
  doc: PDFDocumentProxy;
  number: number;
  zoom: number;
  initialSize: { width: number; height: number };
}) {
  const [nearby, setNearby] = useState(false);
  const { pack, open } = useContext(MediaContext);
  const [pictures, setPictures] = useState<MediaBox[]>([]);
  const [shapes, setShapes] = useState<MediaBox[]>([]);
  useEffect(() => {
    if (!pack || !nearby) return;
    const abort = new AbortController();
    void pack
      .slide(number, abort.signal)
      .then((boxes) => {
        if (!abort.signal.aborted) setShapes(boxes);
      })
      .catch(() => {
        /* Fall back to the rendered page for unsupported slide layouts. */
      });
    return () => {
      abort.abort();
      setShapes([]);
    };
  }, [pack, nearby, number]);
  const container = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textContainer = useRef<HTMLDivElement>(null);

  const [size, setSize] = useState(initialSize);
  const [rendered, setRendered] = useState(false);
  const [error, setError] = useState('');
  usePreviewLoading(nearby && !rendered && !error, `正在渲染 PDF 第 ${number} 页`);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNearby(entry.isIntersecting), {
      root: container.current!.closest('.pdf-scroll'),
      rootMargin: '800px 0px',
    });
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setRendered(false);
    setPictures([]);
    if (!nearby) return;
    let cancelled = false;
    let render: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    let textLayer: TextLayer | undefined;
    const target = canvas.current!;
    const textTarget = textContainer.current!;
    setError('');
    void doc
      .getPage(number)
      .then(async (page) => {
        if (cancelled) return;
        const base = page.getViewport({ scale: 1.15 });
        setSize({ width: base.width, height: base.height });
        const view = page.getViewport({ scale: zoom * 1.15 });
        // Bound each bitmap even for huge scanned pages and high zoom levels.
        const ratio = Math.min(
          2,
          window.devicePixelRatio,
          Math.sqrt(16_000_000 / (view.width * view.height)),
        );
        const viewport = page.getViewport({ scale: zoom * 1.15 * ratio });
        target.width = Math.ceil(viewport.width);
        target.height = Math.ceil(viewport.height);
        render = page.render({ canvas: target, viewport, recordImages: true });
        await render.promise;
        if (cancelled) return;
        setRendered(true);
        setPictures(pagePictures(target, page.imageCoordinates, number));
        const [content, engine] = await Promise.all([
          page.getTextContent(),
          import('pdfjs-dist/legacy/build/pdf.mjs'),
        ]);
        if (cancelled) return;
        textTarget.style.setProperty('--total-scale-factor', String(view.scale * view.userUnit));
        textLayer = new engine.TextLayer({
          textContentSource: content,
          container: textTarget,
          viewport: view,
        });
        await textLayer.render();
      })
      .catch((error) => {
        if (!cancelled && error?.name !== 'RenderingCancelledException') setError('此页无法渲染。');
      });
    return () => {
      cancelled = true;
      render?.cancel();
      textLayer?.cancel();
      textTarget.replaceChildren();
      target.width = target.height = 0;
    };
  }, [doc, number, nearby, zoom]);
  return (
    <section
      ref={container}
      className="pdf-page"
      data-pdf-page={number}
      data-rendered={rendered}
      aria-label={`PDF 第 ${number} 页`}
      onClick={(e) => {
        if (!rendered || window.getSelection()?.type === 'Range') return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width,
          y = (e.clientY - rect.top) / rect.height;
        const hit = ({ x: left, y: top, width, height }: MediaBox) =>
          x >= left && x <= left + width && y >= top && y <= top + height;
        const shape = shapes.slice().reverse().find(hit);
        if (shape && pack) open(shape.item, pack.items);
        else {
          const picture = pictures.slice().reverse().find(hit);
          if (picture)
            open(
              picture.item,
              pictures.map((p) => p.item),
            );
        }
      }}
      style={{ width: size.width * zoom, height: size.height * zoom }}
    >
      <canvas
        ref={canvas}
        style={{ width: '100%', height: '100%', visibility: rendered ? 'visible' : 'hidden' }}
      />
      {rendered &&
        (shapes.length ? shapes : pictures)
          .slice(0, 100)
          .map(({ x, y, width, height, item }, i) => (
            <div
              key={i}
              className="pdf-media-area"
              style={{
                left: x * 100 + '%',
                top: y * 100 + '%',
                width: width * 100 + '%',
                height: height * 100 + '%',
              }}
            >
              {!item.type.startsWith('image') && (
                <span>▶ {item.type.startsWith('video') ? '视频' : '音频'}</span>
              )}
            </div>
          ))}
      <div ref={textContainer} className="pdf-text-layer" />
      {!rendered && (
        <div className="pdf-page-status" role={error ? 'alert' : 'status'}>
          {!error && <span className="spinner" />} {error || `正在加载第 ${number} 页…`}
        </div>
      )}
    </section>
  );
}

// PDF.js records three corners per image, normalized to the rendered canvas.
function pagePictures(canvas: HTMLCanvasElement, coords: ArrayLike<number> | null, page: number) {
  const result: MediaBox[] = [];
  if (!coords) return result;
  for (let i = 0; i + 5 < coords.length; i += 6) {
    const ax = coords[i],
      ay = coords[i + 1],
      bx = coords[i + 2],
      by = coords[i + 3],
      cx = coords[i + 4],
      cy = coords[i + 5];
    const dx = bx + cx - ax,
      dy = by + cy - ay;
    const x = Math.max(0, Math.min(ax, bx, cx, dx)),
      y = Math.max(0, Math.min(ay, by, cy, dy));
    const width = Math.min(1, Math.max(ax, bx, cx, dx)) - x,
      height = Math.min(1, Math.max(ay, by, cy, dy)) - y;
    if (!(width * canvas.width >= 12 && height * canvas.height >= 12)) continue;
    const item: MediaItem = {
      name: '第 ' + page + ' 页 · 图片 ' + (result.length + 1),
      type: 'image/png',
      load: async () => {
        const copy = document.createElement('canvas');
        copy.width = Math.ceil(width * canvas.width);
        copy.height = Math.ceil(height * canvas.height);
        copy.getContext('2d')!.drawImage(canvas, -x * canvas.width, -y * canvas.height);
        return new Promise<Blob>((resolve, reject) =>
          copy.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('图片不可用')))),
        );
      },
    };
    result.push({ x, y, width, height, item });
  }
  return result;
}
