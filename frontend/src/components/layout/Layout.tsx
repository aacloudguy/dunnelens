import React, { ReactNode, useEffect, useState } from 'react';
import { matchPath, Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Toolbar } from './Toolbar';
import { ToastRegion } from '../shared/ToastRegion';
import { Rail } from '../ui';
import { BookOpen } from '@/components/ui/icons';
import { isReaderOnly } from '../../lib/shell';
import { sidebarNamesShown, useLayoutStore } from '../../store/useLayoutStore';
import { useThemeStore } from '../../store/useThemeStore';
import { useImportQueueStore } from '../../store/useImportQueueStore';
import { useLibraryStore } from '../../store/useLibraryStore';
import { ManageFoldersModal } from '../library/ManageFoldersModal';

export interface LayoutProps {
  children?: ReactNode;
}

const SIDEBAR_ID = 'app-sidebar';
const READER_PATTERNS = ['/read/:bookId/:chapterId', '/reader/:bookId/:chapterId'];
const BOOK_PATTERNS = ['/book/:bookId', '/research/:bookId', ...READER_PATTERNS];

export function isReaderPath(pathname: string): boolean {
  return READER_PATTERNS.some((p) => matchPath(p, pathname));
}

export function bookIdFromPath(pathname: string): string | null {
  for (const p of BOOK_PATTERNS) {
    const id = matchPath(p, pathname)?.params.bookId;
    if (id) return id;
  }
  return null;
}

/** True below 1024px, where the sidebar becomes an overlay (DunneCorp UI standard section 8). */
function useNarrow(): boolean {
  const query = '(max-width: 1023px)';
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * The app window (Phase 3 Mac-native shell, house style since Phase 4.5): a fixed sidebar beside the main
 * pane, which has a sticky toolbar over the page. The document itself still
 * scrolls (Reader scroll tracking and restoration use window.scrollY), so the
 * sidebar is position: fixed and the main pane is offset by --shell-sidebar-w.
 * The navy band (Toolbar) spans the window above both. A collapsed sidebar
 * leaves a labelled Rail; below 1024px the sidebar opens as an overlay with a
 * scrim instead of pushing the page. With names turned off in Settings the shown sidebar is a
 * strip of icons; the overlay always has names. Reader focus mode hides everything.
 */
export const Layout: React.FC<LayoutProps> = ({ children }) => {
  const location = useLocation();
  const isReader = isReaderPath(location.pathname);
  const { sidebarWidth, sidebarCollapsed, readerFocus, setSidebarCollapsed, setReaderFocus, toggleReaderFocus, noteBookOpened } =
    useLayoutStore();
  const names = useLayoutStore((s) => s.sidebarNames);
  const namesContrast = useLayoutStore((s) => s.sidebarNamesContrast);
  const contrastMore = useThemeStore((s) => s.contrastMore);
  const fetchQueue = useImportQueueStore((s) => s.fetchQueue);
  const foldersDialog = useLibraryStore((s) => s.foldersDialog);
  const closeFoldersDialog = useLibraryStore((s) => s.closeFoldersDialog);

  const narrow = useNarrow();
  const [overlayOpen, setOverlayOpen] = useState(false);
  const focusActive = isReader && readerFocus;
  // Narrow windows ignore the saved preference: the sidebar is an overlay, closed by default.
  const sidebarHidden = focusActive || (narrow ? !overlayOpen : sidebarCollapsed);
  const overlay = narrow && !sidebarHidden;
  const strip =
    !sidebarHidden && !overlay && !sidebarNamesShown({ sidebarNames: names, sidebarNamesContrast: namesContrast }, contrastMore, isReaderOnly());

  // Queue status for the sidebar (fetchQueue also opens the SSE stream).
  useEffect(() => {
    // The iPad/iPhone reader has no import queue.
    if (!isReaderOnly()) void fetchQueue();
  }, [fetchQueue]);

  // Recent books are the ones opened on this device.
  useEffect(() => {
    const id = bookIdFromPath(location.pathname);
    if (id) noteBookOpened(id);
  }, [location.pathname, noteBookOpened]);

  const showSidebar = () => {
    if (focusActive) setReaderFocus(false);
    if (narrow) setOverlayOpen(true);
    else setSidebarCollapsed(false);
  };
  const hideSidebar = () => {
    if (narrow) setOverlayOpen(false);
    else setSidebarCollapsed(true);
  };

  const collapseFromEdge = (keyboard: boolean) => {
    hideSidebar();
    if (keyboard) requestAnimationFrame(() => document.querySelector<HTMLElement>('.shell-rail button')?.focus());
  };

  // The overlay closes on navigation and on Escape.
  useEffect(() => setOverlayOpen(false), [location.pathname]);
  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverlayOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay]);

  // ⌘\ (macOS) or Ctrl+\ toggles the sidebar, as in other sidebar apps.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '\\' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      if (sidebarHidden) showSidebar();
      else hideSidebar();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      className="shell"
      data-sidebar={sidebarHidden ? (focusActive ? 'hidden' : 'rail') : overlay ? 'overlay' : strip ? 'strip' : 'shown'}
      data-focus={focusActive || undefined}
      style={{ '--shell-sidebar-w': `${sidebarWidth / 16}rem` } as React.CSSProperties}
    >
      <a href="#main" className="shell-skip">
        Skip to main content
      </a>

      <Toolbar
        sidebarId={SIDEBAR_ID}
        sidebarHidden={sidebarHidden}
        isReader={isReader}
        readerFocus={readerFocus}
        onToggleSidebar={sidebarHidden ? showSidebar : hideSidebar}
        onToggleReaderFocus={toggleReaderFocus}
      />

      {sidebarHidden ? (
        focusActive ? null : (
          <div className="shell-rail">
            <Rail label="Library and books" icon={BookOpen} onExpand={showSidebar} controls={SIDEBAR_ID} />
          </div>
        )
      ) : (
        <Sidebar id={SIDEBAR_ID} strip={strip} onCollapse={collapseFromEdge} />
      )}
      {overlay ? <div className="shell-scrim" aria-hidden="true" onClick={() => setOverlayOpen(false)} /> : null}

      <div className="shell-main">
        <main id="main" tabIndex={-1} className="shell-content" data-reader={isReader || undefined}>
          {children || <Outlet />}
        </main>
      </div>

      {isReaderOnly() ? null : (
        <ManageFoldersModal open={foldersDialog !== null} startWithNew={foldersDialog === 'new'} onClose={closeFoldersDialog} />
      )}
      <ToastRegion />
    </div>
  );
};
