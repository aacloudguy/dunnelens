import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { HelpCircle, Settings } from '@/components/ui/icons';
import { Nav, PRIMARY_NAV, type NavItem } from './Nav';
import { SidebarQueue } from './SidebarQueue';
import { SidebarCompression } from './SidebarCompression';
import { ModelActivity } from './ModelActivity';
import { SidebarFolders } from './SidebarFolders';
import { isReaderOnly } from '../../lib/shell';
import { useBooks } from '../../hooks/useBooks';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import {
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  RECENT_LIMIT,
  useLayoutStore,
} from '../../store/useLayoutStore';
import { playUiSound } from '../../audio/soundPlayer';
import type { Book } from '../../types/domain';

/** Books for the Recent list: the ones opened on this device, else the newest imports. */
export function pickRecentBooks(books: readonly Book[], recentIds: readonly string[], limit = RECENT_LIMIT): Book[] {
  const byId = new Map(books.map((b) => [b.id, b]));
  const opened = recentIds.map((id) => byId.get(id)).filter((b): b is Book => Boolean(b));
  if (opened.length > 0) return opened.slice(0, limit);
  return [...books]
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, limit);
}

function RecentBooks() {
  const { books, isLoading, isError } = useBooks();
  const recentIds = useLayoutStore((s) => s.recentBookIds);
  const forgetBooks = useLayoutStore((s) => s.forgetBooks);
  const location = useLocation();

  // Drop deleted books from the device's recent list once the library has loaded.
  useEffect(() => {
    if (isLoading || isError) return;
    const ids = new Set(books.map((b) => b.id));
    forgetBooks((id) => ids.has(id));
  }, [books, isLoading, isError, forgetBooks]);

  const recent = useMemo(() => pickRecentBooks(books, recentIds), [books, recentIds]);
  if (recent.length === 0) return null;

  return (
    <section className="shell-section" aria-labelledby="shell-recent-heading">
      <h2 id="shell-recent-heading" className="shell-section-heading">
        Recent books
      </h2>
      <ul className="shell-nav">
        {recent.map((book) => {
          const active =
            location.pathname === `/book/${book.id}` ||
            location.pathname.startsWith(`/read/${book.id}/`) ||
            location.pathname.startsWith(`/reader/${book.id}/`) ||
            location.pathname === `/research/${book.id}`;
          return (
            <li key={book.id}>
              <NavLink
                to={`/book/${book.id}`}
                className="shell-nav-item"
                data-recent=""
                aria-current={active ? 'page' : undefined}
                title={book.author ? `${book.title} by ${book.author}` : book.title}
                onClick={() => playUiSound('ui.button.secondary')}
              >
                <span className="truncate">{book.title}</span>
              </NavLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ResizeHandle({ onCollapse }: Pick<SidebarProps, 'onCollapse'>) {
  const width = useLayoutStore((s) => s.sidebarWidth);
  const setWidth = useLayoutStore((s) => s.setSidebarWidth);
  const drag = useRef<{ startX: number; startW: number } | null>(null);
  // The width is stored at scale 1 and drawn in rem, so a drag divides by the current text scale.
  const scale = useRef(1);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag.current = { startX: e.clientX, startW: width };
    scale.current = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('is-resizing-sidebar');
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setWidth(drag.current.startW + (e.clientX - drag.current.startX) / scale.current);
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    document.documentElement.classList.remove('is-resizing-sidebar');
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 16;
    if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(width - step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(width + step); }
    else if (e.key === 'Home') { e.preventDefault(); setWidth(SIDEBAR_MIN); }
    else if (e.key === 'End') { e.preventDefault(); setWidth(SIDEBAR_MAX); }
    else if (e.key === 'Enter') { e.preventDefault(); onCollapse(true); }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      aria-valuenow={width}
      tabIndex={0}
      className="shell-resize"
      title="Drag to resize, double-click to hide"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onCollapse(false)}
      onKeyDown={onKeyDown}
    />
  );
}

const FOOTER_NAV: NavItem[] = [
  { to: '/settings', label: 'Settings', icon: Settings, sound: 'settings.open' },
  { to: '/help', label: 'Help', icon: HelpCircle, sound: 'ui.button.secondary' },
];

export interface SidebarProps {
  id: string;
  /** Names off (Settings, Appearance): only the places to go, as icons that show their name on hover and focus. */
  strip?: boolean;
  /** Hides the sidebar, from its edge. `keyboard`: focus has to go somewhere, as the edge goes away. */
  onCollapse: (keyboard: boolean) => void;
}

/** Escape hides the strip's name labels until the pointer or the focus moves on (WCAG 1.4.13). */
function useDismissedNames(strip: boolean) {
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!strip) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDismissed(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [strip]);
  return { dismissed: strip && dismissed, restore: () => setDismissed(false) };
}

/**
 * The window's sidebar, under the navy band: primary nav, recent books, folders, import
 * queue status, and Settings / Help. Translucent over the native material when
 * the shell has one (html.has-vibrancy). Hiding it leaves a labelled rail. As a strip it leaves out
 * recent books and folders, which have no icons of their own to tell them apart; both are in the Library.
 */
export function Sidebar({ id, strip = false, onCollapse }: SidebarProps) {
  const names = useDismissedNames(strip);
  const pendingCount = useImportQueueStore((s) => s.pendingCount);
  const readerOnly = isReaderOnly();
  // The tablet and phone reader cannot import, and has no Research list (bundles carry one book each).
  const items = PRIMARY_NAV.filter((item) => !(readerOnly && (item.to === '/import' || item.to === '/research'))).map((item) =>
    item.to === '/import' ? { ...item, badge: pendingCount } : item,
  );

  return (
    <aside
      id={id}
      className="shell-sidebar"
      aria-label="Sidebar"
      data-names-dismissed={names.dismissed || undefined}
      onPointerOver={names.dismissed ? names.restore : undefined}
      onFocus={names.dismissed ? names.restore : undefined}
    >
      <div className="shell-sidebar-scroll">
        <Nav items={items} />
        {strip ? null : <RecentBooks />}
        {strip ? null : <SidebarFolders />}
      </div>

      <div className="shell-sidebar-footer">
        {readerOnly ? null : <SidebarQueue strip={strip} />}
        {readerOnly ? null : <SidebarCompression strip={strip} />}
        {readerOnly ? null : <ModelActivity place={strip ? 'strip' : 'sidebar'} />}
        <Nav items={FOOTER_NAV} label="App" />
      </div>

      {strip ? null : <ResizeHandle onCollapse={onCollapse} />}
    </aside>
  );
}
