/**
 * .dunnelens bundles (Phase 5; docs/BUNDLE_FORMAT.md).
 * Desktop: exportBundle() asks the backend for one book's bundle and hands it to the user as a file;
 * exportBundles() does the same for several books.
 * Reader companion: importBundle() sends a picked file to the app's own store (src-tauri/src/mobile).
 */
import { apiFetch } from '../api/client';
import { getShellInfo } from './shell';

/**
 * File types the picker offers. Neither mobile web view honours `.dunnelens`: Android knows no
 * MIME type for it, and on iOS a bundle AirDropped into Downloads was greyed out even though the
 * app declares the type (Info.ios.plist), so only application/zip, which a bundle is not typed
 * as, was left. On both, the picker also offers octet-stream (iOS: public.data). The store
 * checks every file's contents, whatever it is called, and rejects anything that is not a bundle.
 */
export function bundleAccept(): string {
  const p = getShellInfo().platform;
  return p === 'android' || p === 'ios'
    ? '.dunnelens,application/zip,application/octet-stream'
    : '.dunnelens,application/zip';
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error || fallback;
  } catch {
    return fallback;
  }
}

/** How long the desktop shell may take to report a finished save (see waitForShellDownload). */
const SHELL_DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * In the desktop shell the download goes through its handler (`handle_download` in
 * src-tauri/src/desktop.rs), which saves to Downloads, may rename to avoid overwriting,
 * shows the file, then fires `dunnelens:download`. Resolves with the saved name.
 */
function waitForShellDownload(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      window.removeEventListener('dunnelens:download', onEvent);
      clearTimeout(timer);
      fn();
    };
    const onEvent = (e: Event) => {
      const d = (e as CustomEvent<{ url?: string; name?: string | null; ok?: boolean }>).detail;
      if (d?.url !== url) return;
      if (d.ok && d.name) done(() => resolve(d.name as string));
      else done(() => reject(new Error('The bundle could not be saved to your Downloads folder.')));
    };
    const timer = setTimeout(
      () => done(() => reject(new Error('Saving the bundle took too long. Check your Downloads folder.'))),
      SHELL_DOWNLOAD_TIMEOUT_MS,
    );
    window.addEventListener('dunnelens:download', onEvent);
  });
}

/** A bundle the backend has built, not yet saved. */
interface BuiltBundle {
  bookId: string;
  name: string;
  blob: Blob;
}

async function buildBundle(bookId: string): Promise<BuiltBundle> {
  const res = await apiFetch(`/api/books/${encodeURIComponent(bookId)}/export`, { method: 'POST' });
  if (!res.ok) throw new Error(await errorText(res, `Could not make the bundle (${res.status}).`));
  const disposition = res.headers.get('Content-Disposition') || '';
  const m = disposition.match(/filename\*=UTF-8''([^;]+)/);
  const name = m ? decodeURIComponent(m[1]) : 'book.dunnelens';
  return { bookId, name, blob: await res.blob() };
}

/** Saves a built bundle to Downloads. Returns the saved file's name. */
async function saveBundle({ name, blob }: BuiltBundle): Promise<string> {
  const url = URL.createObjectURL(blob);
  const saved = getShellInfo().isTauri ? waitForShellDownload(url) : Promise.resolve(name);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  try {
    return await saved;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

/** Downloads `<title>.dunnelens` for one book. Returns the name of the saved file. */
export async function exportBundle(bookId: string): Promise<string> {
  return saveBundle(await buildBundle(bookId));
}

/** Gap between the saves of several bundles, so the web view never drops one. */
const SAVE_STAGGER_MS = 150;

export interface BundlesResult {
  saved: string[];
  failed: { bookId: string; error: string }[];
  stopped: boolean;
}

/**
 * Downloads a bundle for each book. The backend builds them one at a time (memory stays low
 * on an 8 GB Mac); only then are they all saved together, so the desktop shell offers them in
 * one share picker (desktop.rs, offer_saved_file). `shouldStop` is checked between books;
 * after a stop nothing is saved.
 */
export async function exportBundles(
  bookIds: string[],
  onProgress: (done: number, total: number) => void,
  shouldStop: () => boolean,
): Promise<BundlesResult> {
  const built: BuiltBundle[] = [];
  const failed: BundlesResult['failed'] = [];
  for (let i = 0; i < bookIds.length; i++) {
    if (shouldStop()) return { saved: [], failed, stopped: true };
    onProgress(i, bookIds.length);
    try {
      built.push(await buildBundle(bookIds[i]));
    } catch (err) {
      failed.push({ bookId: bookIds[i], error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (shouldStop()) return { saved: [], failed, stopped: true };
  onProgress(bookIds.length, bookIds.length);
  const results = await Promise.allSettled(
    built.map(
      (b, i) =>
        new Promise<string>((resolve, reject) => {
          setTimeout(() => saveBundle(b).then(resolve, reject), i * SAVE_STAGGER_MS);
        }),
    ),
  );
  const saved: string[] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') saved.push(r.value);
    else failed.push({ bookId: built[i].bookId, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
  });
  return { saved, failed, stopped: false };
}

/** Imports a picked bundle on the reader companion. Returns the book's title. */
export async function importBundle(file: File): Promise<string> {
  const res = await apiFetch('/api/bundles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: await file.arrayBuffer(),
  });
  if (!res.ok) throw new Error(await errorText(res, `Could not open ${file.name}.`));
  const body = (await res.json()) as { book?: { title?: string } };
  window.dispatchEvent(new Event('dunnelens:books-changed'));
  return body.book?.title || file.name;
}

/**
 * Reader companion: "Open in DunneLens" (iOS) or "Open with DunneLens" (Android) from Files,
 * AirDrop or a Share sheet. The shell imports the file itself (src-tauri/src/mobile/mod.rs) and
 * then fires `dunnelens:bundle-opened`. This turns that into a library refresh plus a message.
 * The page also asks for results it missed: at start-up, and each time it comes back into view,
 * which on Android is when an opened file has just been copied into the shell's inbox.
 * Returns the function that stops listening.
 */
export function listenForOpenedBundles(report: (ok: boolean, message: string) => void): () => void {
  const onOpened = (e: Event) => {
    const d = (e as CustomEvent<{ ok?: boolean; title?: string; error?: string }>).detail;
    if (d?.ok) {
      window.dispatchEvent(new Event('dunnelens:books-changed'));
      report(true, `Added ${d.title || 'the book'}.`);
    } else {
      report(false, d?.error || 'Could not open that file.');
    }
  };
  const askForMissed = () => {
    void apiFetch('/api/bundles/opened')
      .then((res) => (res.ok ? (res.json() as Promise<{ notices?: unknown[] }>) : { notices: [] }))
      .then((body) => {
        for (const detail of body.notices ?? []) onOpened(new CustomEvent('dunnelens:bundle-opened', { detail }));
      })
      .catch(() => undefined);
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') askForMissed();
  };
  window.addEventListener('dunnelens:bundle-opened', onOpened);
  document.addEventListener('visibilitychange', onVisible);
  askForMissed();
  return () => {
    window.removeEventListener('dunnelens:bundle-opened', onOpened);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
