import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '../api/client';
import { exportBundles } from '../lib/bundles';
import { getShellInfo } from '../lib/shell';
import { toast } from '../store/useToastStore';
import type { Book } from '../types/domain';

export type BatchKind = 'send' | 'dunnenote' | 'lens';
export type LensFormat = 'markdown' | 'pdf' | 'epub';

/** Lens Reading export (docs/LENS_EXPORT.md): the file type, and whether the original text goes in too. */
export interface LensExportOptions {
  format: LensFormat;
  includeOriginal: boolean;
  /** The reader's highlights and notes (chunk 4b). */
  includeAnnotations: boolean;
  /** The distilled version, before the Lens Reading, for the chapters that have one. */
  includeDistilled: boolean;
}

export const LENS_FORMAT_NOUN: Record<LensFormat, [one: string, many: string]> = {
  markdown: ['Markdown file', 'Markdown files'],
  pdf: ['PDF', 'PDFs'],
  epub: ['EPUB', 'EPUBs'],
};

export interface BatchProgress {
  kind: BatchKind;
  done: number;
  total: number;
  stopping: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "2 skipped: no Lens Reading yet." and "Could not export 1: Title (reason)." lines. */
function notes(skipped: Book[], failed: { title: string; error: string }[]): string {
  const parts: string[] = [];
  if (skipped.length) parts.push(`${plural(skipped.length, 'book')} skipped: no Lens Reading yet.`);
  if (failed.length) {
    const first = failed[0];
    parts.push(
      `${plural(failed.length, 'book')} failed: ${first.title} (${first.error})${failed.length > 1 ? ' and others' : ''}.`,
    );
  }
  return parts.join(' ');
}

export interface SavedFile {
  name?: string;
  folder?: string;
  stats?: { distilledChapters?: number };
}

export async function postExport(url: string, body: unknown, fallback: string): Promise<SavedFile> {
  const res = await apiFetch(url, {
    method: 'POST',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const out = (await res.json().catch(() => ({}))) as SavedFile & { error?: string };
  if (!res.ok) throw new Error(out.error || fallback);
  return out;
}

const exportNotebook = (bookId: string) =>
  postExport(`/api/books/${encodeURIComponent(bookId)}/export/dunnenote`, undefined, 'Could not export the notebook.');

const exportLens = (bookId: string, opts: LensExportOptions) =>
  postExport(`/api/books/${encodeURIComponent(bookId)}/export/lens`, opts, 'Could not export the Lens Reading.');

/**
 * Library selection and Book details: "Send to tablet or phone", "Export to DunneNote" and
 * "Export Lens Reading" (Markdown, PDF or EPUB) for one book or several.
 * Books are handled one at a time; Stop takes effect between books. Books without a Lens
 * Reading are skipped and named in the result.
 */
export function useBatchExport() {
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const stopRef = useRef(false);

  const stop = useCallback(() => {
    stopRef.current = true;
    setProgress((p) => (p ? { ...p, stopping: true } : p));
  }, []);

  const run = useCallback(async (kind: BatchKind, books: Book[], lens?: LensExportOptions) => {
    const ready = books.filter((b) => b.hasSmartContent);
    const skipped = books.filter((b) => !b.hasSmartContent);
    if (ready.length === 0) {
      toast.error(`Nothing to ${kind === 'send' ? 'send' : 'export'}: ${books.length === 1 ? 'this book has' : 'none of these books have'} a Lens Reading yet.`);
      return;
    }
    const titleOf = (id: string) => books.find((b) => b.id === id)?.title || id;
    stopRef.current = false;
    setProgress({ kind, done: 0, total: ready.length, stopping: false });
    try {
      if (kind === 'send') {
        const result = await exportBundles(
          ready.map((b) => b.id),
          (done, total) => setProgress((p) => (p ? { ...p, done, total } : p)),
          () => stopRef.current,
        );
        const failed = result.failed.map((f) => ({ title: titleOf(f.bookId), error: f.error }));
        const extra = notes(skipped, failed);
        if (result.stopped) {
          toast.info(`Stopped. Nothing was sent.${extra ? ` ${extra}` : ''}`);
        } else if (result.saved.length === 0) {
          toast.error(extra || 'Could not make the bundles.');
        } else {
          const what = plural(result.saved.length, 'book');
          const how =
            getShellInfo().platform === 'macos'
              ? `Choose AirDrop to send ${result.saved.length === 1 ? 'it' : 'them'} to your iPad or iPhone.`
              : `Send ${result.saved.length === 1 ? 'it' : 'them'} to your tablet or phone with Quick Share, a cloud drive or USB.`;
          (failed.length ? toast.warning : toast.success)(`Saved ${what} to Downloads. ${how}${extra ? ` ${extra}` : ''}`);
        }
      } else {
        const exportOne = kind === 'lens' && lens ? (id: string) => exportLens(id, lens) : exportNotebook;
        let saved = 0;
        let folder: string | undefined;
        let lastName: string | undefined;
        const failed: { title: string; error: string }[] = [];
        let stopped = false;
        let withoutFacts = 0; // asked for, but no chapter has a distilled version
        for (let i = 0; i < ready.length; i++) {
          if (stopRef.current) {
            stopped = true;
            break;
          }
          setProgress((p) => (p ? { ...p, done: i } : p));
          try {
            const body = await exportOne(ready[i].id);
            saved++;
            if (lens?.includeDistilled && body.stats?.distilledChapters === 0) withoutFacts++;
            lastName = body.name;
            folder = body.folder === '~/Downloads' ? 'Downloads' : body.folder;
          } catch (err) {
            failed.push({ title: ready[i].title, error: err instanceof Error ? err.message : String(err) });
          }
        }
        const extra = [
          withoutFacts === 0 ? '' : saved === 1 ? 'It has no distilled version: none was made yet.' : `${plural(withoutFacts, 'book')} without a distilled version: none was made yet.`,
          notes(skipped, failed),
        ].filter(Boolean).join(' ');
        const where = folder || 'Downloads';
        const [one, many] = kind === 'lens' && lens ? LENS_FORMAT_NOUN[lens.format] : ['notebook', 'notebooks'];
        if (saved === 0) {
          (stopped ? toast.info : toast.error)(
            stopped ? `Stopped. Nothing was exported.${extra ? ` ${extra}` : ''}` : extra || `Could not export the ${many}.`,
          );
        } else {
          const what = saved === 1 && lastName ? lastName : plural(saved, one, many);
          const head = stopped
            ? `Stopped after ${plural(saved, one, many)}, saved to ${where}.`
            : kind === 'lens'
              ? `Saved ${what} to ${where}.`
              : `Saved ${what} to ${where}. In DunneNote, choose Open notebook… and pick ${saved === 1 ? 'it' : 'one'}.`;
          (failed.length ? toast.warning : toast.success)(`${head}${extra ? ` ${extra}` : ''}`);
        }
      }
    } finally {
      setProgress(null);
      stopRef.current = false;
    }
  }, []);

  return { progress, run, stop };
}
