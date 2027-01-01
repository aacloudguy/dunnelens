import { useState, useMemo, useDeferredValue, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  FolderPlus,
  Search,
  Check,
  ChevronRight,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  Info,
  Dossier,
  SourceText,
  ImportTray,
} from '@/components/ui/icons';
import { apiClient } from '../../api/client';
import { ImportCancelledError, useImportQueueStore } from '../../store/useImportQueueStore';
import { toast } from '../../store/useToastStore';
import { useSoundEffects } from '../../hooks/useSoundEffects';
import { Book, normalizeBook, RawBook } from '../../types/domain';
import { Button, Card, Field, Input, ListRow, Segmented, Textarea } from '../ui';

interface PasteImportTabProps {
  onSuccess: (book: Book) => void;
}

const MIN_CHARS = 100;
const MAX_BYTES = 50 * 1024 * 1024; // 50 MB technical ceiling

function fastCountWords(str: string): number {
  if (!str) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 32) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

interface RawDossier extends RawBook {
  isDossier?: boolean;
}

export function PasteImportTab({ onSuccess }: PasteImportTabProps) {
  const { enqueuePaste } = useImportQueueStore();
  const { playClick } = useSoundEffects();

  // Wizard Step: 1: Text & Meta, 2: Dossier Selection, 3: Review & Confirm
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Text state
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [content, setContent] = useState('');

  // Step 2: Dossier state
  const [dossierMode, setDossierMode] = useState<'existing' | 'new'>('new');
  const [selectedDossierId, setSelectedDossierId] = useState<string>('');
  const [newDossierTitle, setNewDossierTitle] = useState('');
  const [dossierSearch, setDossierSearch] = useState('');

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Query existing dossiers
  const { data: dossiersData, isLoading: loadingDossiers } = useQuery({
    queryKey: ['dossiers'],
    queryFn: async () => {
      const res = await apiClient<{ dossiers: RawDossier[] }>('/api/books/dossiers');
      return (res.dossiers || []).map(normalizeBook);
    },
  });

  const existingDossiers = dossiersData || [];

  // Filter existing dossiers
  const filteredDossiers = useMemo(() => {
    if (!dossierSearch.trim()) return existingDossiers;
    const q = dossierSearch.toLowerCase();
    return existingDossiers.filter(
      (d) => d.title.toLowerCase().includes(q) || (d.author && d.author.toLowerCase().includes(q))
    );
  }, [existingDossiers, dossierSearch]);

  // Live text metrics (debounced to keep large pastes 100% fluid)
  const deferredContent = useDeferredValue(content);
  const [metrics, setMetrics] = useState({
    charCount: 0,
    wordCount: 0,
    byteSize: 0,
  });

  useEffect(() => {
    const trimmed = deferredContent.trim();
    if (!trimmed) {
      setMetrics({ charCount: 0, wordCount: 0, byteSize: 0 });
      return;
    }
    const timer = setTimeout(() => {
      setMetrics({
        charCount: trimmed.length,
        wordCount: fastCountWords(trimmed),
        byteSize: new Blob([deferredContent]).size,
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [deferredContent]);

  const trimmedContent = content.trim();
  const charCount = metrics.charCount || trimmedContent.length;
  const wordCount = metrics.wordCount || fastCountWords(trimmedContent);
  const byteSize = metrics.byteSize || content.length;
  const sizeKB = Math.round(byteSize / 1024);
  const sizeMB = (byteSize / (1024 * 1024)).toFixed(2);
  const estReadTimeMins = Math.max(1, Math.round(wordCount / 220));
  const estTokens = Math.round(wordCount * 1.3);

  // Validation
  const isSizeExceeded = byteSize > MAX_BYTES;
  const isTextValid = title.trim().length > 0 && charCount >= MIN_CHARS && !isSizeExceeded;

  const isDossierValid = useMemo(() => {
    if (dossierMode === 'existing') {
      return Boolean(selectedDossierId);
    }
    return newDossierTitle.trim().length >= 3 && newDossierTitle.trim().length <= 100;
  }, [dossierMode, selectedDossierId, newDossierTitle]);

  // Check if entered new dossier title matches an existing dossier
  const matchingExistingDossier = useMemo(() => {
    if (dossierMode !== 'new' || !newDossierTitle.trim()) return null;
    const q = newDossierTitle.trim().toLowerCase();
    return existingDossiers.find((d) => d.title.trim().toLowerCase() === q) || null;
  }, [dossierMode, newDossierTitle, existingDossiers]);

  const resolvedDossierName = useMemo(() => {
    if (dossierMode === 'existing') {
      const found = existingDossiers.find((d) => d.id === selectedDossierId);
      return found ? found.title : 'Selected Dossier';
    }
    return newDossierTitle.trim() || 'New Research Dossier';
  }, [dossierMode, selectedDossierId, newDossierTitle, existingDossiers]);

  // Final submission into background queue
  const handleConfirmEnqueue = async () => {
    if (!isTextValid || !isDossierValid || submitting) return;
    playClick();

    setSubmitting(true);
    setError(null);

    try {
      const task = await enqueuePaste({
        title: title.trim(),
        author: author.trim() || undefined,
        text: trimmedContent,
        isNewDossier: dossierMode === 'new',
        dossierId: dossierMode === 'existing' ? selectedDossierId : undefined,
        dossierTitle: dossierMode === 'new' ? newDossierTitle.trim() : undefined,
      });

      // Construct dummy/provisional book object for onSuccess callback
      const provisionalBook: Book = {
        id: task.bookId || `pending-${task.id}`,
        title: title.trim(),
        author: author.trim() || 'Pasted Research',
        description: `Enqueued into dossier "${resolvedDossierName}"`,
        contentType: 'research',
        chapterCount: 1,
        readChapterCount: 0,
        wordCount: wordCount,
        hasSmartContent: false,
        sourceFormat: 'paste',
      };

      onSuccess(provisionalBook);
    } catch (err) {
      if (err instanceof ImportCancelledError) {
        setSubmitting(false);
        return;
      }
      const errMsg = err instanceof Error ? err.message : 'Could not start the import. Please try again.';
      setError(errMsg);
      toast.error(errMsg);
      setSubmitting(false);
    }
  };

  const steps: { n: 1 | 2 | 3; label: string; enabled: boolean }[] = [
    { n: 1, label: 'Text and details', enabled: true },
    { n: 2, label: 'Dossier', enabled: isTextValid },
    { n: 3, label: 'Review', enabled: isTextValid && isDossierValid },
  ];

  return (
    <div className="w-full max-w-2xl mx-auto space-y-6">
      {/* ── Steps ── */}
      <nav aria-label="Paste import steps" className="border-b border-line pb-3">
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-ui-sm">
          {steps.map((st, i) => {
            const current = step === st.n;
            const done = step > st.n;
            return (
              <li key={st.n} className="flex items-center gap-2">
                {i > 0 && <ChevronRight className="w-4 h-4 text-ink-muted" aria-hidden="true" />}
                <button
                  type="button"
                  disabled={!st.enabled}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => st.enabled && setStep(st.n)}
                  className={`inline-flex items-center gap-2 min-h-[2.25rem] px-2.5 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    current
                      ? 'bg-select-wash text-select-ink font-extrabold shadow-[inset_0.1875rem_0_0_rgb(var(--select-bar))]'
                      : 'text-ink-muted font-semibold hover:text-ink hover:bg-subtle'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full border border-current flex items-center justify-center text-micro font-bold tabular-nums" aria-hidden="true">
                    {done ? <Check className="w-3 h-3" strokeWidth={3} /> : st.n}
                  </span>
                  <span>
                    <span className="sr-only">Step {st.n}: </span>
                    {st.label}
                    {done ? <span className="sr-only"> (done)</span> : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* ── Step 1: text and details ── */}
      {step === 1 && (
        <div className="space-y-4">
          <Field label="Title (required)">
            <Input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="For example: Distributed consensus under network partitions"
              required
            />
          </Field>

          <Field label="Author or source (optional)">
            <Input
              type="text"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              placeholder="For example: Leslie Lamport"
            />
          </Field>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="paste-content" className="text-ui-sm font-semibold text-ink">
                Text <span className="text-ink-muted font-normal">(required)</span>
              </label>
              <span className="text-caption text-ink-muted tabular-nums" aria-live="polite">
                {charCount < MIN_CHARS
                  ? `${(MIN_CHARS - charCount).toLocaleString()} more characters needed`
                  : `${charCount.toLocaleString()} characters`}
                {sizeKB > 0 ? ` · ${sizeKB < 1024 ? `${sizeKB} KB` : `${sizeMB} MB`}` : ''}
              </span>
            </div>

            <Textarea
              id="paste-content"
              rows={12}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Paste the text here: a paper, an article, lecture notes. At least 100 characters, up to 50 MB."
              required
            />

            {charCount > 0 && (
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-muted">
                <span>
                  Words: <strong className="text-ink tabular-nums">{wordCount.toLocaleString()}</strong>
                </span>
                <span>
                  Reading time: <strong className="text-ink">about {estReadTimeMins} min</strong>
                </span>
                <span>
                  Tokens: <strong className="text-ink tabular-nums">about {estTokens.toLocaleString()}</strong>
                </span>
              </p>
            )}

            {isSizeExceeded && (
              <div role="alert" className="rounded-md bg-err/10 border border-err/40 p-3 flex items-start gap-2.5 text-caption text-ink">
                <AlertTriangle className="w-4 h-4 text-err shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  <strong className="text-err">Too large to paste ({sizeMB} MB; the limit is 50 MB).</strong> Save the text as a{' '}
                  <code>.txt</code> or <code>.epub</code> file and add it from the File tab.
                </p>
              </div>
            )}
          </div>

          <div className="flex justify-end pt-2">
            <Button
              variant="main"
              trailingIcon={ArrowRight}
              disabled={!isTextValid}
              onClick={() => {
                playClick();
                setStep(2);
              }}
            >
              Next: choose a dossier
            </Button>
          </div>
        </div>
      )}

      {/* ── Step 2: dossier ── */}
      {step === 2 && (
        <div className="space-y-5">
          <div className="space-y-1">
            <h3 className="font-head text-h4 font-bold text-ink">Choose a dossier</h3>
            <p className="text-ui-sm text-ink-muted">
              Pasted text goes into a research dossier, so it keeps its context and its citations can be cross-referenced.
            </p>
          </div>

          <Segmented
            label="Dossier"
            value={dossierMode}
            onChange={setDossierMode}
            options={[
              { value: 'new', label: 'New dossier', icon: FolderPlus },
              { value: 'existing', label: 'Existing dossier', icon: Dossier },
            ]}
          />

          {dossierMode === 'existing' && (
            <div className="space-y-3">
              <p className="text-caption text-ink-muted">The text is added to the dossier you pick as a new source.</p>
              <div className="relative">
                <Search className="w-4 h-4 text-ink-muted absolute z-10 start-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                <Input
                  type="search"
                  aria-label="Search dossiers"
                  className="!ps-9"
                  value={dossierSearch}
                  onChange={(e) => setDossierSearch(e.target.value)}
                  placeholder="Search dossiers…"
                />
              </div>

              {loadingDossiers ? (
                <p role="status" className="text-caption text-ink-muted text-center py-4">
                  Loading your dossiers…
                </p>
              ) : filteredDossiers.length === 0 ? (
                <div className="text-center py-6 border border-dashed border-line-strong rounded-md text-ink-muted text-caption space-y-2">
                  <p>{dossierSearch.trim() ? `No dossier matches “${dossierSearch.trim()}”.` : 'You have no dossiers yet.'}</p>
                  <Button variant="quiet" size="sm" icon={FolderPlus} onClick={() => setDossierMode('new')}>
                    Make a new dossier instead
                  </Button>
                </div>
              ) : (
                <ul className="max-h-60 overflow-y-auto space-y-1 rounded-md border border-line bg-surface p-1.5" aria-label="Dossiers">
                  {filteredDossiers.map((dossier) => {
                    const isSelected = selectedDossierId === dossier.id;
                    return (
                      <li key={dossier.id}>
                        <ListRow
                          icon={Dossier}
                          title={dossier.title}
                          meta={`${dossier.chapterCount} ${dossier.chapterCount === 1 ? 'source' : 'sources'} · ${(dossier.wordCount || 0).toLocaleString()} words`}
                          end={isSelected ? <Check className="w-4 h-4" strokeWidth={2.75} aria-hidden="true" /> : null}
                          noChevron
                          selected={isSelected}
                          aria-pressed={isSelected}
                          onClick={() => setSelectedDossierId(dossier.id)}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {dossierMode === 'new' && (
            <div className="space-y-2">
              <Field label="Dossier title (required)" hint="Between 3 and 100 characters. Later related texts can go into the same dossier.">
                <Input
                  type="text"
                  value={newDossierTitle}
                  onChange={(e) => setNewDossierTitle(e.target.value)}
                  placeholder="For example: Distributed consensus"
                  required
                />
              </Field>
              {matchingExistingDossier && (
                <p role="status" className="flex items-start gap-2 p-2.5 rounded-md bg-subtle border border-line text-ink text-caption">
                  <Info className="w-4 h-4 text-accent-ink shrink-0 mt-px" aria-hidden="true" />
                  <span>
                    A dossier called “{matchingExistingDossier.title}” already exists. The text will be added to it as a new source.
                  </span>
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-line">
            <Button
              variant="quiet"
              icon={ArrowLeft}
              onClick={() => {
                playClick();
                setStep(1);
              }}
            >
              Back
            </Button>

            <Button
              variant="main"
              trailingIcon={ArrowRight}
              disabled={!isDossierValid}
              onClick={() => {
                playClick();
                setStep(3);
              }}
            >
              Next: review
            </Button>
          </div>
        </div>
      )}

      {/* ── Step 3: review ── */}
      {step === 3 && (
        <div className="space-y-5">
          <div className="space-y-1">
            <h3 className="font-head text-h4 font-bold text-ink">Review and add</h3>
            <p className="text-ui-sm text-ink-muted">Check the details. The import then waits in the queue and runs in the background.</p>
          </div>

          <Card as="section" aria-label="Import summary" className="space-y-4">
            <div>
              <p className="text-ui font-semibold text-ink">{title}</p>
              {author && <p className="text-caption text-ink-muted">by {author}</p>}
            </div>

            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-y border-line">
              <div>
                <dt className="text-caption text-ink-muted">Dossier</dt>
                <dd className="text-ui-sm font-semibold text-ink break-words">
                  {resolvedDossierName}
                  <span className="block text-caption font-normal text-ink-muted">{dossierMode === 'new' ? 'New' : 'Existing'}</span>
                </dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Words</dt>
                <dd className="text-ui-sm font-semibold text-ink tabular-nums">about {wordCount.toLocaleString()}</dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Reading time</dt>
                <dd className="text-ui-sm font-semibold text-ink">about {estReadTimeMins} min</dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Size</dt>
                <dd className="text-ui-sm font-semibold text-ink tabular-nums">{sizeKB} KB</dd>
              </div>
            </dl>

            <div>
              <p className="flex items-center gap-1.5 text-caption font-semibold text-ink-muted">
                <SourceText className="w-4 h-4" aria-hidden="true" />
                Original text (first 500 characters)
              </p>
              <div className="mt-1.5 p-3 rounded-md bg-subtle border border-line text-ui-sm text-ink font-reading leading-relaxed max-h-36 overflow-y-auto">
                <p>{trimmedContent.slice(0, 500)}…</p>
              </div>
            </div>
          </Card>

          {error && (
            <p role="alert" className="text-ui-sm text-err">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <Button
              variant="quiet"
              icon={ArrowLeft}
              onClick={() => {
                playClick();
                setStep(2);
              }}
            >
              Back
            </Button>

            <Button variant="main" icon={ImportTray} loading={submitting} onClick={() => void handleConfirmEnqueue()}>
              {submitting ? 'Adding…' : 'Add to library'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default PasteImportTab;
