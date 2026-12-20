import { replaceMediaTags } from '../lib/document-media';
import { invoke } from '@tauri-apps/api/core';
import { localResource } from '../lib/html-resources';
import PreviewToolbar from './PreviewToolbar';
import { TextAppearanceControls } from './TextAppearance';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trackReadingPosition } from '../lib/reading-position';
import DOMPurify from 'dompurify';
import { List, ChevronLeft, Search, X } from 'lucide-react';
import ReadingWidth from './ReadingWidth';
import { usePreviewState } from './PreviewSession';
import { markdownImageUrl } from '../lib/markdown-images';
import { documentLink, headingSlug } from '../lib/document-links';
import { desktop } from '../lib/bridge';
import type { PreviewFile } from '../lib/files';
import { usePreviewLoading } from './PreviewLoading';

export interface OutlineItem {
  id: string;
  title: string;
  level: number;
}
export function ReadingLayout({
  outline,
  onNavigate,
  children,
  toolbar,
  activeId,
  loading = false,
}: {
  outline: OutlineItem[];
  onNavigate: (id: string) => void;
  children: React.ReactNode;
  toolbar?: React.ReactNode;
  activeId?: string;
  loading?: boolean;
}) {
  const [open, setOpen] = usePreviewState('outline.open', () => !/Mac/i.test(navigator.platform));
  const [active, setActive] = useState('');
  const [width, setWidth] = usePreviewState('outline.width', 220);
  const [filter, setFilter] = usePreviewState('outline.filter', '');
  const nav = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const current = activeId ?? active;
  const showOutline = open && (outline.length > 0 || loading);
  useEffect(() => {
    const button = nav.current?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!button || !nav.current) return;
    const pane = nav.current.getBoundingClientRect(),
      item = button.getBoundingClientRect();
    if (item.top < pane.top) nav.current.scrollTop += item.top - pane.top - 8;
    else if (item.bottom > pane.bottom) nav.current.scrollTop += item.bottom - pane.bottom + 8;
  }, [current, open, filter]);
  return (
    <div className="reading-view">
      <PreviewToolbar className="reading-tools">
        <button
          className={showOutline ? 'selected' : ''}
          disabled={!outline.length && !loading}
          title="切换文档大纲"
          aria-expanded={showOutline}
          onClick={() => setOpen((v) => !v)}
        >
          <List size={15} /> 大纲
        </button>
        {toolbar}
      </PreviewToolbar>
      <div className="reading-body">
        {showOutline && (
          <aside className="reading-outline" aria-label="文档大纲" style={{ width }}>
            <div className="outline-caption">
              文档大纲 <span>{outline.length}</span>
              <button title="收起大纲" onClick={() => setOpen(false)}>
                <ChevronLeft size={14} />
              </button>
            </div>
            {outline.length > 8 && (
              <label className="outline-search">
                <Search size={13} />
                <input
                  aria-label="搜索文档标题"
                  placeholder="搜索标题"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                {filter && (
                  <button
                    type="button"
                    aria-label="清空目录搜索"
                    title="清空搜索"
                    onClick={(event) => {
                      setFilter('');
                      event.currentTarget.parentElement?.querySelector('input')?.focus();
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </label>
            )}
            {loading && !outline.length && (
              <p className="outline-empty" role="status">
                正在读取大纲…
              </p>
            )}
            <nav ref={nav}>
              {outline
                .filter((item) => item.title.toLowerCase().includes(filter.toLowerCase()))
                .map((item) => (
                  <button
                    key={item.id}
                    title={item.title}
                    className={current === item.id ? 'active' : ''}
                    aria-current={current === item.id ? 'location' : undefined}
                    style={{ paddingLeft: 12 + Math.min(item.level - 1, 5) * 12 }}
                    onClick={() => {
                      setActive(item.id);
                      onNavigate(item.id);
                    }}
                  >
                    {item.title}
                  </button>
                ))}
            </nav>
            {filter &&
              !outline.some((item) => item.title.toLowerCase().includes(filter.toLowerCase())) && (
                <p className="outline-empty">没有匹配的标题</p>
              )}
          </aside>
        )}
        {showOutline && (
          <div
            className="outline-resizer"
            role="separator"
            aria-label="调整大纲宽度"
            aria-orientation="vertical"
            aria-valuenow={width}
            aria-valuemin={160}
            aria-valuemax={320}
            tabIndex={0}
            onPointerDown={(e) => {
              drag.current = { x: e.clientX, width };
              e.currentTarget.setPointerCapture(e.pointerId);
              e.preventDefault();
            }}
            onPointerMove={(e) => {
              if (drag.current)
                setWidth(
                  Math.max(160, Math.min(320, drag.current.width + e.clientX - drag.current.x)),
                );
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            onKeyDown={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
                e.stopPropagation();
                e.preventDefault();
                if (e.code !== 'Space')
                  setWidth((w) =>
                    Math.max(160, Math.min(320, w + (e.code === 'ArrowRight' ? 16 : -16))),
                  );
              }
            }}
            onKeyUp={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.stopPropagation();
            }}
          />
        )}
        <div className="reading-content">{children}</div>
      </div>
    </div>
  );
}

export default function DocumentReader({
  html,
  loading = false,
  note,
  toolbar,
  remoteImages = false,
  imagePath,
  onOpen,
  initialAnchor,
}: {
  html: string;
  loading?: boolean;
  note?: string;
  toolbar?: React.ReactNode;
  remoteImages?: boolean;
  imagePath?: string;
  onOpen?: (file: PreviewFile) => void;
  initialAnchor?: string;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState('');
  const [pendingAnchor, setPendingAnchor] = usePreviewState<string | null>(
    'document.linkAnchor',
    initialAnchor ?? null,
  );
  const [linkError, setLinkError] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const navigation = useRef(0);
  usePreviewLoading(linkBusy, '正在打开链接');
  useEffect(
    () => () => {
      navigation.current++;
    },
    [],
  );
  const document = useMemo(() => {
    const safe = DOMPurify.sanitize(html, {
      FORBID_TAGS: [
        'script',
        'style',
        'iframe',
        'object',
        'embed',
        'form',
        ...(remoteImages ? [] : ['video', 'audio']),
        'link',
        'meta',
        'base',
      ],
      FORBID_ATTR: ['style', 'srcset'],
    });
    const parsed = new DOMParser().parseFromString(safe, 'text/html');
    if (remoteImages) replaceMediaTags(parsed);
    // Markdown can reference public images. Other document readers retain embedded images.
    parsed.querySelectorAll('img').forEach((img) => {
      const source = img.getAttribute('src') || '';
      if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(source)) return;
      const url = remoteImages ? markdownImageUrl(source) : null;
      const relative = remoteImages ? localResource(source) : null;
      const local = relative && /\.(png|jpe?g|gif|webp|svg|ico)$/i.test(relative);
      if (!url && !local) {
        img.remove();
        return;
      }
      if (url) img.src = url;
      else {
        img.removeAttribute('src');
        img.setAttribute('data-local-image', relative!);
      }
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      const wrapper = parsed.createElement('span');
      wrapper.className = 'reader-image';
      const error = parsed.createElement('span');
      error.className = 'reader-image-error';
      error.hidden = true;
      error.setAttribute('role', 'status');
      error.textContent = local
        ? `${img.alt || '图片'}加载失败，请确认附件存在、单张不超过 8 MB，并从桌面端打开原 Markdown 文件。`
        : `${img.alt || '图片'}加载失败，链接可能已失效或网络不可用。`;
      img.replaceWith(wrapper);
      wrapper.append(img, error);
    });
    parsed.querySelectorAll('input').forEach((input) => {
      if (input.type !== 'checkbox') input.remove();
      else input.disabled = true;
    });
    const anchors = new Map<string, string>();
    const counts = new Map<string, number>();
    const outline = Array.from(parsed.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((heading, i) => {
      const title = heading.textContent?.trim() || '无标题';
      const slug = headingSlug(title);
      const count = counts.get(slug) || 0;
      counts.set(slug, count + 1);
      if (heading.id) anchors.set(heading.id, `reader-heading-${i}`);
      anchors.set(count ? `${slug}-${count}` : slug, `reader-heading-${i}`);
      heading.id = `reader-heading-${i}`;
      return { id: heading.id, title, level: Number(heading.tagName[1]) };
    });
    parsed.querySelectorAll('a[href^="#"]').forEach((a) => {
      try {
        const id = anchors.get(decodeURIComponent(a.getAttribute('href')!.slice(1)));
        if (id) a.setAttribute('href', `#${id}`);
      } catch {
        /* Invalid fragment stays inert. */
      }
    });
    return { html: parsed.body.innerHTML, outline, anchors };
  }, [html, remoteImages]);
  useEffect(() => {
    if (!scroll.current) return;
    let active = true;
    const urls = new Map<string, Promise<string>>();
    const fail = (img: HTMLImageElement) => {
      img.hidden = true;
      const error = img.nextElementSibling as HTMLElement | null;
      if (error) error.hidden = false;
    };
    const load = async (img: HTMLImageElement) => {
      const relative = img.dataset.localImage!;
      if (!imagePath) {
        fail(img);
        return;
      }
      let pending = urls.get(relative);
      if (!pending) {
        pending = invoke<ArrayBuffer>('read_html_resource', { path: imagePath, relative }).then(
          (bytes) => {
            if (!active) throw new Error('Preview closed');
            const extension = relative.split('.').at(-1)!.toLowerCase();
            const type =
              extension === 'svg'
                ? 'image/svg+xml'
                : extension === 'jpg'
                  ? 'image/jpeg'
                  : extension === 'ico'
                    ? 'image/x-icon'
                    : `image/${extension}`;
            return URL.createObjectURL(new Blob([bytes], { type }));
          },
        );
        urls.set(relative, pending);
      }
      try {
        const url = await pending;
        if (active) img.src = url;
      } catch {
        if (active) fail(img);
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) {
            observer.unobserve(entry.target);
            void load(entry.target as HTMLImageElement);
          }
      },
      { root: scroll.current, rootMargin: '300px' },
    );
    scroll.current
      .querySelectorAll<HTMLImageElement>('img[data-local-image]')
      .forEach((img) => observer.observe(img));
    return () => {
      active = false;
      observer.disconnect();
      for (const pending of urls.values())
        void pending.then(
          (url) => URL.revokeObjectURL(url),
          () => {},
        );
    };
  }, [document, imagePath]);
  useEffect(() => {
    if (!scroll.current) return;
    const headings = document.outline.flatMap((item) => {
      const element = scroll.current!.querySelector(`#${item.id}`);
      return element ? [{ id: item.id, element }] : [];
    });
    return trackReadingPosition(scroll.current, headings, setActiveId);
  }, [document]);
  useEffect(() => {
    if (pendingAnchor === null || !scroll.current) return;
    const id = document.anchors.get(pendingAnchor) ?? pendingAnchor;
    const target = id
      ? scroll.current.querySelector(`#${CSS.escape(id)}, a[name="${CSS.escape(id)}"]`)
      : scroll.current.querySelector('article');
    if (target) {
      target.scrollIntoView({ block: 'start' });
      setPendingAnchor(null);
    } else if (!loading) {
      setLinkError(`未找到文档位置：${pendingAnchor}`);
      setPendingAnchor(null);
    }
  }, [document, pendingAnchor, loading, setPendingAnchor]);
  const followLink = async (reference: string) => {
    const version = ++navigation.current;
    setLinkError('');
    try {
      const link = documentLink(reference);
      if (link.kind === 'anchor') {
        setPendingAnchor(link.anchor);
        return;
      }
      if (link.kind === 'external') {
        if (desktop) await invoke('open_document_url', { url: link.url });
        else window.open(link.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (!desktop || !imagePath || !onOpen)
        throw new Error('请从桌面端打开原 Markdown 文件，再跳转本地文件链接');
      setLinkBusy(true);
      const target = await invoke<PreviewFile>('resolve_document_link', {
        path: imagePath,
        relative: link.path,
      });
      if (version !== navigation.current) return;
      if (target.path === imagePath) setPendingAnchor(link.anchor);
      else
        onOpen({ ...target, id: `${target.id}:link:${crypto.randomUUID()}`, anchor: link.anchor });
    } catch (error) {
      if (version === navigation.current) setLinkError(`无法打开链接：${String(error)}`);
    } finally {
      if (version === navigation.current) setLinkBusy(false);
    }
  };
  return (
    <ReadingLayout
      loading={loading}
      outline={document.outline}
      activeId={activeId}
      onNavigate={(id) => {
        setPendingAnchor(null);
        scroll.current?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'start' });
      }}
      toolbar={toolbar}
    >
      <ReadingWidth>
        <div
          className="document-scroll"
          ref={scroll}
          onWheel={() => setPendingAnchor(null)}
          onPointerDown={() => setPendingAnchor(null)}
        >
          <TextAppearanceControls />
          {note && <div className="document-note">{note}</div>}
          {linkError && (
            <div className="document-note" role="alert">
              {linkError}
            </div>
          )}
          <article
            className="document-paper prose"
            style={{
              fontSize: 'var(--preview-font-size, 16px)',
              fontFamily: 'var(--preview-font-family, var(--font-reading))',
            }}
            onClick={(e) => {
              const anchor = (e.target as HTMLElement).closest('a');
              if (anchor) {
                e.preventDefault();
                const href = anchor.getAttribute('href');
                if (href !== null && (remoteImages || href.startsWith('#'))) void followLink(href);
              }
            }}
            onErrorCapture={(event) => {
              const image = event.target;
              if (
                image instanceof HTMLImageElement &&
                image.parentElement?.classList.contains('reader-image')
              ) {
                image.hidden = true;
                const error = image.nextElementSibling as HTMLElement | null;
                if (error) error.hidden = false;
              }
            }}
            dangerouslySetInnerHTML={{ __html: document.html }}
          />
        </div>
      </ReadingWidth>
    </ReadingLayout>
  );
}
