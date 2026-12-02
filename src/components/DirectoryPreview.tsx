import { usePreviewLoading } from './PreviewLoading';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  ArrowLeft,
  ExternalLink,
  RotateCw,
} from 'lucide-react';
import type { PreviewFile } from '../lib/files';
import { listDirectory, openDefault, type DirectoryPage } from '../lib/bridge';
import FileIcon from './FileIcon';
import Preview from './Preview';
import DirectorySidebar from './DirectorySidebar';
import PreviewSession, {
  newSessionCache,
  usePreviewState,
  type SessionCache,
} from './PreviewSession';
import FileChangeNotice from './FileChangeNotice';
import PreviewErrorBoundary from './PreviewErrorBoundary';

type Branch = DirectoryPage & { error?: string; retryOffset?: number };
export default function DirectoryPreview({
  file,
  mode,
  watchFileChanges,
  onSelection,
}: {
  file: PreviewFile;
  mode: 'auto' | 'text' | 'info';
  watchFileChanges: boolean;
  onSelection?: (file: PreviewFile | undefined) => void;
}) {
  const [branches, setBranches] = usePreviewState<Record<string, Branch>>('directory.branches', {});
  const [expanded, setExpanded] = usePreviewState('directory.expanded', () => new Set([file.id]));
  const [stack, setStack] = usePreviewState<PreviewFile[]>('directory.stack', []);
  const [sessions] = usePreviewState('directory.sessions', () => new Map<string, SessionCache>());
  const [loading, setLoading] = useState(new Set<string>());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(new Set<string>());
  const alive = useRef(true);
  usePreviewLoading(!error && (!branches[file.id] || loading.size > 0), '正在读取文件夹');
  const selected = stack.at(-1);
  useLayoutEffect(() => {
    onSelection?.(selected);
    return () => onSelection?.(undefined);
  }, [onSelection, selected]);
  if (selected && !sessions.has(selected.id)) sessions.set(selected.id, newSessionCache());
  const load = async (folder: PreviewFile, offset = 0) => {
    if (pending.current.has(folder.id)) return;
    pending.current.add(folder.id);
    setLoading((current) => new Set(current).add(folder.id));
    try {
      const page = await listDirectory(folder, offset);
      if (!alive.current) return;
      setBranches((all) => {
        const entries = [...(offset ? (all[folder.id]?.entries ?? []) : []), ...page.entries];
        const unique = [...new Map(entries.map((entry) => [entry.id, entry])).values()];
        unique.sort(
          (a, b) =>
            Number(!!b.directory) - Number(!!a.directory) ||
            a.name.localeCompare(b.name, undefined, { numeric: true }),
        );
        return { ...all, [folder.id]: { entries: unique, nextOffset: page.nextOffset } };
      });
      return page;
    } catch (reason) {
      if (alive.current)
        setBranches((all) => ({
          ...all,
          [folder.id]: {
            ...(all[folder.id] ?? { entries: [], nextOffset: null }),
            error: String(reason),
            retryOffset: offset,
          },
        }));
    } finally {
      pending.current.delete(folder.id);
      if (alive.current)
        setLoading((current) => {
          const next = new Set(current);
          next.delete(folder.id);
          return next;
        });
    }
  };
  useEffect(() => {
    alive.current = true;
    const restore = (folder: PreviewFile) => {
      const branch = branches[folder.id];
      if (!branch) void load(folder);
      else
        for (const entry of branch.entries) {
          if (entry.directory && expanded.has(entry.id)) restore(entry);
        }
    };
    restore(file);
    return () => {
      alive.current = false;
    };
  }, [file]);
  const refresh = async (folder: PreviewFile) => {
    const page = await load(folder);
    if (!page || !alive.current) return;
    if (page.nextOffset == null) {
      const ids = new Set(page.entries.map((entry) => entry.id));
      const removed = (branches[folder.id]?.entries ?? []).filter((entry) => !ids.has(entry.id));
      if (removed.length) {
        setStack((current) => {
          const path = current[0]?.path;
          return removed.some(
            (entry) =>
              entry.id === current[0]?.id ||
              (entry.directory &&
                entry.path &&
                (path?.startsWith(`${entry.path}\\`) || path?.startsWith(`${entry.path}/`))),
          )
            ? []
            : current;
        });
      }
    }
    for (const entry of page.entries) {
      if (entry.directory && expanded.has(entry.id)) await refresh(entry);
    }
  };
  const refreshDirectory = async () => {
    setRefreshing(true);
    try {
      await refresh(file);
    } finally {
      if (alive.current) setRefreshing(false);
    }
  };
  const toggle = (folder: PreviewFile) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(folder.id)) next.delete(folder.id);
      else next.add(folder.id);
      return next;
    });
    if (!branches[folder.id]) void load(folder);
  };
  const tree = (folder: PreviewFile, depth = 0): React.ReactNode => {
    const branch = branches[folder.id];
    const busy = loading.has(folder.id);
    return (
      <>
        {branch?.entries.map((entry) => (
          <div
            key={entry.id}
            role="treeitem"
            aria-expanded={entry.directory ? expanded.has(entry.id) : undefined}
            aria-selected={stack[0]?.id === entry.id}
          >
            <button
              className={`directory-row ${stack[0]?.id === entry.id ? 'selected' : ''}`}
              style={{ paddingLeft: 10 + depth * 16 }}
              title={entry.path}
              onClick={() => (entry.directory ? toggle(entry) : (setStack([entry]), setError('')))}
            >
              {entry.directory ? (
                expanded.has(entry.id) ? (
                  <ChevronDown size={14} />
                ) : (
                  <ChevronRight size={14} />
                )
              ) : (
                <span className="tree-indent" />
              )}
              <FileIcon name={entry.name} folder={entry.directory} size={16} />
              <span>{entry.name}</span>
            </button>
            {entry.directory && expanded.has(entry.id) && (
              <div role="group">{tree(entry, depth + 1)}</div>
            )}
          </div>
        ))}
        {busy && (
          <p className="directory-note" role="status">
            正在读取…
          </p>
        )}
        {!busy && branch?.error && (
          <div className="directory-note" role="alert">
            {branch.error}
            <button onClick={() => void load(folder, branch.retryOffset)}>重试</button>
          </div>
        )}
        {branch && !busy && !branch.error && !branch.entries.length && (
          <p className="directory-note">空文件夹</p>
        )}
        {branch?.nextOffset != null && !busy && !branch.error && (
          <button className="directory-more" onClick={() => void load(folder, branch.nextOffset!)}>
            加载更多
          </button>
        )}
      </>
    );
  };
  return (
    <div className="directory-preview">
      <DirectorySidebar>
        <div className="directory-file-heading">
          <button
            title="刷新文件夹"
            aria-label="刷新文件夹"
            disabled={refreshing || loading.size > 0}
            onClick={() => void refreshDirectory()}
          >
            <RotateCw size={15} />
          </button>
        </div>
        <div
          className="directory-tree"
          role="tree"
          aria-label="文件夹目录"
          onKeyDown={(event) => {
            if (
              !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                event.key,
              )
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('.directory-row'),
            );
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            const button = buttons[index];
            if (!button) return;
            const node = button.parentElement!;
            if (event.key === 'ArrowRight') {
              if (node.getAttribute('aria-expanded') === 'false') button.click();
              else buttons[index + 1]?.focus();
            } else if (event.key === 'ArrowLeft') {
              if (node.getAttribute('aria-expanded') === 'true') button.click();
              else node.parentElement?.closest('[role=treeitem]')?.querySelector('button')?.focus();
            } else
              buttons[
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : Math.max(
                        0,
                        Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)),
                      )
              ]?.focus();
          }}
        >
          {tree(file)}
        </div>
      </DirectorySidebar>
      <section className="directory-content">
        {selected ? (
          <>
            <div className="directory-file-heading">
              {stack.length > 1 && (
                <button
                  aria-label="返回上层文件"
                  onClick={() => setStack((value) => value.slice(0, -1))}
                >
                  <ArrowLeft size={16} />
                </button>
              )}
              <span title={selected.path ?? selected.name}>{selected.name}</span>
              {selected.path && (
                <button
                  title="默认应用打开所选文件"
                  onClick={() =>
                    void openDefault(selected).catch((reason) => setError(String(reason)))
                  }
                >
                  <ExternalLink size={16} />
                </button>
              )}
            </div>
            {error && <p role="alert">{error}</p>}
            <div className="directory-file-preview">
              <PreviewSession
                key={`${selected.id}:${selected.revision}`}
                cache={sessions.get(selected.id)!}
              >
                <PreviewErrorBoundary key={mode}>
                  <Preview
                    file={selected}
                    mode={mode}
                    watchFileChanges={watchFileChanges}
                    onOpen={(entry) => setStack((value) => [...value, entry])}
                  />
                </PreviewErrorBoundary>
              </PreviewSession>
              {watchFileChanges && (
                <FileChangeNotice
                  key={`notice:${selected.id}:${selected.revision}`}
                  file={selected}
                  onReload={(previous, latest) =>
                    setStack((current) =>
                      current.at(-1) === previous
                        ? [
                            ...current.slice(0, -1),
                            { ...latest, id: previous.id, anchor: previous.anchor },
                          ]
                        : current,
                    )
                  }
                />
              )}
            </div>
          </>
        ) : (
          <div className="preview-message">
            <FolderOpen size={40} />
            <h3>{file.name}</h3>
            <p>在左侧展开文件夹，选择文件查看内容。</p>
            <p>目录按需读取，不扫描整个项目。</p>
          </div>
        )}
      </section>
    </div>
  );
}
