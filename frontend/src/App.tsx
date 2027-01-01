import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './api/queryClient';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Layout } from './components/layout/Layout';
import { ModalHost } from './components/shared/ModalHost';
import { ErrorBoundary } from './components/shared/ErrorBoundary';
import { LibraryRoute } from './routes/LibraryRoute';
import React, { Suspense, lazy, useEffect, useState } from 'react';
import { whenIdle } from './lib/idle';
import { useResourceStore } from './store/useResourceStore';
import { useSettings } from './hooks/useSettings';
import { preloadUiSounds, registerThemeResolver, playUiSound } from './audio/soundPlayer';
import { soundSetForTheme } from './audio/soundEvents';
import { useThemeStore } from './store/useThemeStore';

// Every screen but the Library is its own chunk, so the app starts with less code to read. The
// chunks are fetched once the first screen is drawn (preloadRoutes), so opening a screen later
// does not wait for its code.
const routeChunks = [
  () => import('./routes/BookDetailsRoute'),
  () => import('./routes/ReaderRoute'),
  () => import('./routes/ImportRoute'),
  () => import('./routes/ResearchRoute'),
  () => import('./routes/ResearchViewerRoute'),
  () => import('./routes/SettingsRoute'),
  () => import('./routes/HelpRoute'),
] as const;
const [loadBook, loadReader, loadImport, loadResearch, loadResearchViewer, loadSettings, loadHelp] = routeChunks;
const BookDetailsRoute = lazy(loadBook);
const ReaderRoute = lazy(loadReader);
const ImportRoute = lazy(loadImport);
const ResearchRoute = lazy(loadResearch);
const ResearchViewerRoute = lazy(loadResearchViewer);
const SettingsRoute = lazy(loadSettings);
const HelpRoute = lazy(loadHelp);

let routesPreloaded = false;
function preloadRoutes() {
  if (routesPreloaded) return;
  routesPreloaded = true;
  whenIdle(() => {
    for (const load of routeChunks) void load().catch(() => {});
  });
}

/** Shown in the main pane for the moment a screen's code takes to load. */
function RouteLoading() {
  return (
    <p className="flex items-center gap-3 p-8 text-ui text-ink-muted" role="status">
      <span className="ui-spinner" aria-hidden="true" />
      Loading…
    </p>
  );
}

// Dev-only primitives gallery; the DEV guard lets Vite drop it from release builds.
const UiGalleryRoute = import.meta.env.DEV ? lazy(() => import('./routes/UiGalleryRoute')) : () => null;
import { StartPage } from './components/start';
import { Lockup } from './components/brand/Lockup';
import { Button } from './components/ui';
import { getShellInfo, isReaderOnly, whenWindowShown } from './lib/shell';
import { listenForOpenedBundles } from './lib/bundles';
import { toast } from './store/useToastStore';
import { AlertCircle, RotateCw } from '@/components/ui/icons';

/** Where the shell writes the Node log, for the boot error screen (same data dir as src-tauri app_local_data_dir). */
function nodeLogPath(): string {
  const { platform } = getShellInfo();
  if (platform === 'windows') return '%LOCALAPPDATA%\\com.dunnecorp.dunnelens\\logs\\node.log';
  if (platform === 'linux') return '~/.local/share/com.dunnecorp.dunnelens/logs/node.log';
  return '~/Library/Application Support/com.dunnecorp.dunnelens/logs/node.log';
}

/** Branded frame for the moments before the app shell exists: the navy band and a centred column. */
function StartFrame({ children, busy }: { children: React.ReactNode; busy?: boolean }) {
  return (
    <div className="start">
      <header className="start-band on-chrome" data-tauri-drag-region>
        <Lockup size="sm" />
      </header>
      <main id="main" className="start-col" aria-busy={busy || undefined}>
        {children}
      </main>
    </div>
  );
}

function OnboardingRedirect({ isWizardActive }: { isWizardActive: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { settings, isLoading } = useSettings();

  useEffect(() => {
    if (isLoading || !settings) return;
    if (location.pathname === '/settings' || location.pathname.startsWith('/settings/')) return;
    if (isWizardActive) return;

    const openrouterApiKey = settings.openrouterApiKey || settings.openrouter?.apiKey || '';
    const localBaseUrl = settings.localBaseUrl || '';
    let isDismissed = false;
    try {
      isDismissed = typeof window !== 'undefined' && (
        localStorage.getItem('dunnelens.onboarding.completed') === 'true' ||
        localStorage.getItem('dunnelens.onboarding.dismissed') === 'true' ||
        localStorage.getItem('dunnelens_onboarding_skipped') === 'true' ||
        sessionStorage.getItem('dunnelens_onboarding_skipped') === 'true'
      );
    } catch {
      isDismissed = true;
    }

    if (!openrouterApiKey.trim() && !localBaseUrl.trim() && !isDismissed) {
      navigate('/settings?onboarding=true', { replace: true });
    }
  }, [settings, isLoading, location.pathname, navigate, isWizardActive]);

  return null;
}

export default function App() {
  // The iPad/iPhone reader has no Node backend to wait for and no desktop setup to run.
  const readerOnly = isReaderOnly();
  const isTauri = !readerOnly && typeof (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== 'undefined';
  const [nodePort, setNodePort] = useState<number | undefined>(() => {
    const direct = (window as unknown as { __DUNNELENS__?: { nodePort?: number } }).__DUNNELENS__?.nodePort;
    if (direct) return direct;
    try {
      const cached = sessionStorage.getItem('dunnelens_ports');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.nodePort) {
          (window as unknown as { __DUNNELENS__?: unknown }).__DUNNELENS__ = parsed;
          return parsed.nodePort;
        }
      }
    } catch {}
    return undefined;
  });
  const [hasTimeout, setHasTimeout] = useState(false);
  const [showWizard, setShowWizard] = useState<boolean>(() => {
    try {
      if (typeof window === 'undefined' || readerOnly) return false;
      return localStorage.getItem('dunnelens.onboarding.completed') !== 'true';
    } catch {
      return false;
    }
  });

  // StartPage marks onboarding done itself before calling this.
  const handleStartDone = () => setShowWizard(false);

  const { status, isLoading, error, fetchStatus } = useResourceStore();

  useEffect(() => {
    registerThemeResolver(() => soundSetForTheme(useThemeStore.getState().theme));
    void preloadUiSounds();

    // Play signature motif on user theme change (skip initial mount hydration)
    let currentTheme = useThemeStore.getState().theme;
    const unsub = useThemeStore.subscribe((state) => {
      if (state.theme !== currentTheme) {
        currentTheme = state.theme;
        playUiSound('settings.theme.switch', { theme: soundSetForTheme(state.theme) });
      }
    });

    return unsub;
  }, []);

  useEffect(() => {
    if (!isTauri || nodePort) return;
    // Counted from when the window appears: until then the splash screen reports start-up, and
    // the shell has its own time limits and error dialog.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopWaiting = whenWindowShown(() => {
      timer = setTimeout(() => setHasTimeout(true), 20000);
    });
    return () => {
      stopWaiting();
      clearTimeout(timer);
    };
  }, [isTauri, nodePort]);

  useEffect(() => {
    if (nodePort) return;
    const checkPort = () => {
      let port = (window as unknown as { __DUNNELENS__?: { nodePort?: number } }).__DUNNELENS__?.nodePort;
      if (!port) {
        try {
          const cached = sessionStorage.getItem('dunnelens_ports');
          if (cached) {
            const parsed = JSON.parse(cached);
            if (parsed?.nodePort) {
              (window as unknown as { __DUNNELENS__?: unknown }).__DUNNELENS__ = parsed;
              port = parsed.nodePort;
            }
          }
        } catch {}
      }
      if (port) {
        setNodePort(port);
      }
    };
    checkPort();
    window.addEventListener('dunnelens:ready', checkPort);
    const interval = setInterval(checkPort, 50);
    return () => {
      window.removeEventListener('dunnelens:ready', checkPort);
      clearInterval(interval);
    };
  }, [nodePort]);

  useEffect(() => {
    if (isTauri && !nodePort) return;
    fetchStatus();
  }, [fetchStatus, isTauri, nodePort]);

  useEffect(() => {
    const handleBooksChanged = () => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['book'] });
      queryClient.invalidateQueries({ queryKey: ['chapters'] });
      queryClient.invalidateQueries({ queryKey: ['chapter'] });
      queryClient.invalidateQueries({ queryKey: ['smart-chapters'] });
      queryClient.invalidateQueries({ queryKey: ['editorial'] });
      queryClient.invalidateQueries({ queryKey: ['editorial-progress'] });
      queryClient.invalidateQueries({ queryKey: ['book-lifecycle'] });
      queryClient.invalidateQueries({ queryKey: ['sources'] });
      queryClient.invalidateQueries({ queryKey: ['book-synopsis'] });
      queryClient.invalidateQueries({ queryKey: ['book-summary'] });
      queryClient.invalidateQueries({ queryKey: ['semantic-status'] });
      queryClient.invalidateQueries({ queryKey: ['resume-target'] });
      queryClient.invalidateQueries({ queryKey: ['dossiers'] });
      queryClient.invalidateQueries({ queryKey: ['import-queue'] });
    };
    window.addEventListener('dunnelens:books-changed', handleBooksChanged);
    return () => {
      window.removeEventListener('dunnelens:books-changed', handleBooksChanged);
    };
  }, []);

  // Reader companion: books opened from Files, AirDrop or a Share sheet are imported by the shell.
  // At a cold start the page runs behind the system splash screen, which a slow device keeps up
  // for several seconds (measured on the Android emulator: the message came 6 s after launch, the
  // splash went at ~15 s), so these messages stay longer than the usual 5 s.
  useEffect(() => {
    if (!isReaderOnly()) return;
    const duration = 12_000;
    return listenForOpenedBundles((ok, message) =>
      ok ? toast.success(message, { duration }) : toast.error(message, { duration }),
    );
  }, []);

  if (isTauri && !nodePort) {
    if (hasTimeout) {
      return (
        <StartFrame>
          <div role="alert" className="start-note" data-tone="err">
            <AlertCircle aria-hidden="true" />
            <div>
              <h1 className="font-bold">DunneLens could not start</h1>
              <p>The library service did not report that it was ready within 20 seconds, so there is nothing to show yet.</p>
              <p className="mt-2 font-mono text-caption">Its log is at {nodeLogPath()}</p>
            </div>
          </div>
        </StartFrame>
      );
    }
    return null;
  }

  if (error && !status) {
    return (
      <StartFrame>
        <div role="alert" className="start-note" data-tone="err">
          <AlertCircle aria-hidden="true" />
          <div>
            <h1 className="font-bold">DunneLens could not check its models</h1>
            <p>{error}</p>
          </div>
        </div>
        <div className="mt-4">
          <Button variant="main" icon={RotateCw} onClick={() => fetchStatus()}>Try again</Button>
        </div>
      </StartFrame>
    );
  }

  if (isLoading || !status) {
    return (
      <StartFrame busy>
        <p className="flex items-center gap-3 text-ui text-ink-muted" role="status">
          <span className="ui-spinner" aria-hidden="true" />
          Checking which reading models are installed…
        </p>
      </StartFrame>
    );
  }

  if (!status.allInstalled || showWizard) {
    // The setup screen also leads to Settings.
    preloadRoutes();
    return (
      <QueryClientProvider client={queryClient}>
        <StartPage onDone={handleStartDone} />
      </QueryClientProvider>
    );
  }

  preloadRoutes();
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        {readerOnly ? null : <OnboardingRedirect isWizardActive={showWizard} />}
        <Layout>
          <ErrorBoundary>
            <Suspense fallback={<RouteLoading />}>
              <Routes>
                <Route path="/" element={<LibraryRoute />} />
                <Route path="/library" element={<Navigate to="/" replace />} />
                {/* The tablet and phone reader has no Research list: bundles carry only their own book. */}
                <Route path="/research" element={readerOnly ? <Navigate to="/" replace /> : <ResearchRoute />} />
                <Route path="/research/:bookId" element={<ResearchViewerRoute />} />
                <Route path="/book/:bookId" element={<BookDetailsRoute />} />
                <Route path="/import" element={<ImportRoute />} />
                <Route path="/read/:bookId/:chapterId" element={<ReaderRoute />} />
                <Route path="/reader/:bookId/:chapterId" element={<ReaderRoute />} />
                <Route path="/settings" element={<SettingsRoute />} />
                <Route path="/settings/:section" element={<SettingsRoute />} />
                <Route path="/help" element={<HelpRoute />} />
                {import.meta.env.DEV && (
                  <Route path="/dev/ui" element={<Suspense fallback={null}><UiGalleryRoute /></Suspense>} />
                )}
              </Routes>
            </Suspense>
          </ErrorBoundary>
          <ModalHost />
        </Layout>
      </BrowserRouter>
    </QueryClientProvider>
  );
}