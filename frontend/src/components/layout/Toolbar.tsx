import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Coffee, Eye, EyeOff, ImportTray, Moon, PanelLeftClose, PanelLeftOpen, Sun, Type } from '@/components/ui/icons';
import { Button, IconButton } from '../ui';
import { Lockup } from '../brand/Lockup';
import { ModelActivity } from './ModelActivity';
import { OpenBundleButton } from '../library/OpenBundleButton';
import { isReaderOnly } from '../../lib/shell';
import { useBooks } from '../../hooks/useBooks';
import { playUiSound } from '../../audio/soundPlayer';
import { THEME_CATALOG, THEMES, useThemeStore } from '../../store/useThemeStore';
import type { Theme } from '../../types/domain';

export interface ToolbarProps {
  sidebarId: string;
  sidebarHidden: boolean;
  isReader: boolean;
  readerFocus: boolean;
  onToggleSidebar: () => void;
  onToggleReaderFocus: () => void;
}

interface RouteTitle {
  /** Section name, always shown. */
  section: string;
  /** Book id for routes about one book; its title is shown after the section. */
  bookId?: string;
  /** Nested pages get a back button. */
  nested: boolean;
}

const BOOK_ROUTES: Array<[string, string]> = [
  ['/book/:bookId', 'Book'],
  ['/read/:bookId/:chapterId', 'Lens Reading'],
  ['/reader/:bookId/:chapterId', 'Lens Reading'],
  ['/research/:bookId', 'Source'],
];

const TOP_ROUTES: Record<string, string> = {
  '/': 'Library',
  '/research': 'Research',
  '/import': 'Import',
  '/settings': 'Settings',
  '/help': 'Help',
  '/dev/ui': 'UI primitives',
};

export function routeTitle(pathname: string): RouteTitle {
  for (const [pattern, section] of BOOK_ROUTES) {
    const m = matchPath(pattern, pathname);
    if (m?.params.bookId) return { section, bookId: m.params.bookId, nested: true };
  }
  if (pathname.startsWith('/settings/')) return { section: 'Settings', nested: false };
  return { section: TOP_ROUTES[pathname] ?? 'DunneLens', nested: false };
}

/** Pages with no main action of their own: there the band's Import is the view's one raised action. */
const IMPORT_IS_MAIN = ['/', '/research'];

const THEME_ICON: Record<Theme, typeof Sun> = { day: Sun, night: Moon, sepia: Coffee };
const TEXT_SIZES = ['standard', 'large', 'larger'] as const;
const TEXT_SIZE_NAME: Record<(typeof TEXT_SIZES)[number], string> = { standard: 'Standard', large: 'Large', larger: 'Larger' };

function LookButton() {
  const theme = useThemeStore((s) => s.theme);
  const cycleTheme = useThemeStore((s) => s.cycleTheme);
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  return (
    <IconButton
      icon={THEME_ICON[theme]}
      size="sm"
      label={`Look: ${THEME_CATALOG[theme].name}. Switch to ${THEME_CATALOG[next].name}`}
      title={`Look: ${THEME_CATALOG[theme].name} (click for ${THEME_CATALOG[next].name})`}
      onClick={cycleTheme}
    />
  );
}

function TextSizeButton() {
  const size = useThemeStore((s) => s.textSize);
  const setTextSize = useThemeStore((s) => s.setTextSize);
  const next = TEXT_SIZES[(TEXT_SIZES.indexOf(size) + 1) % TEXT_SIZES.length];
  return (
    <Button
      variant="quiet"
      size="sm"
      icon={Type}
      aria-label={`Text size: ${TEXT_SIZE_NAME[size]}. Change to ${TEXT_SIZE_NAME[next]}`}
      title={`Text size: ${TEXT_SIZE_NAME[size]} (click for ${TEXT_SIZE_NAME[next]})`}
      onClick={() => setTextSize(next)}
    >
      <span className="shell-band-hint" aria-hidden="true">{TEXT_SIZE_NAME[size]}</span>
    </Button>
  );
}

/**
 * The navy chrome band across the top of the window (DunneCorp UI standard section 8): the lockup,
 * the sidebar and back buttons, the page title, then text size, look, Reader focus, and the one
 * raised action (Import). The whole band is the window drag region; on macOS it starts after the
 * traffic lights.
 */
export function Toolbar({ sidebarId, sidebarHidden, isReader, readerFocus, onToggleSidebar, onToggleReaderFocus }: ToolbarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { books } = useBooks();
  const { section, bookId, nested } = routeTitle(location.pathname);
  const bookTitle = bookId ? books.find((b) => b.id === bookId)?.title : undefined;
  const focusActive = isReader && readerFocus;

  return (
    <header className="shell-band on-chrome" data-tauri-drag-region="">
      <span className="shell-traffic-spacer" aria-hidden="true" data-tauri-drag-region="" />
      <span className="shell-band-lockup" data-tauri-drag-region="">
        <Lockup size="sm" />
      </span>
      <IconButton
        icon={sidebarHidden ? PanelLeftOpen : PanelLeftClose}
        size="sm"
        label={sidebarHidden ? (focusActive ? 'Leave focus mode and show the sidebar' : 'Show sidebar') : 'Hide sidebar'}
        title={`${sidebarHidden ? 'Show' : 'Hide'} sidebar (⌘\\ or Ctrl+\\)`}
        aria-controls={sidebarId}
        aria-expanded={!sidebarHidden}
        onClick={onToggleSidebar}
      />
      {nested ? (
        <IconButton
          icon={ArrowLeft}
          size="sm"
          label="Go back"
          onClick={() => {
            playUiSound('nav.back');
            navigate(-1);
          }}
        />
      ) : null}

      <div className="shell-band-title" data-tauri-drag-region="">
        <span className="shell-band-section" data-tauri-drag-region="">{section}</span>
        {bookTitle ? (
          <>
            <span className="shell-band-sep" aria-hidden="true" data-tauri-drag-region="">/</span>
            <span className="shell-band-book" title={bookTitle} data-tauri-drag-region="">{bookTitle}</span>
          </>
        ) : null}
      </div>

      <div className="shell-band-actions">
        {/* The sidebar shows this; with the sidebar hidden (rail, narrow window, focus mode) the band does. */}
        {sidebarHidden && !isReaderOnly() ? <ModelActivity place="band" /> : null}
        <TextSizeButton />
        <LookButton />
        {isReader ? (
          <IconButton
            icon={readerFocus ? EyeOff : Eye}
            size="sm"
            label="Focus mode"
            title={readerFocus ? 'Leave focus mode (show the sidebar)' : 'Focus mode (hide the sidebar while reading)'}
            pressed={readerFocus}
            onClick={onToggleReaderFocus}
          />
        ) : null}
        {isReaderOnly() ? (
          <OpenBundleButton
            variant={IMPORT_IS_MAIN.includes(location.pathname) ? 'main' : 'outline'}
            size="sm"
            className="shell-band-main"
          />
        ) : location.pathname !== '/import' ? (
          <Button
            variant={IMPORT_IS_MAIN.includes(location.pathname) ? 'main' : 'outline'}
            size="sm"
            icon={ImportTray}
            className="shell-band-main"
            onClick={() => {
              playUiSound('nav.primary.import');
              navigate('/import');
            }}
          >
            <span className="shell-band-label">Import</span>
          </Button>
        ) : null}
      </div>
    </header>
  );
}
