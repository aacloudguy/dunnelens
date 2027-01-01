import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button, Card, Input, Menu, Select } from '../ui';
import { Upload } from '../ui/icons';
import { useExportReferences } from '../../hooks/useExportReferences';
import { isReaderOnly } from '../../lib/shell';
import { plainTitle } from '../../lib/titleText';
import type { ReferenceEntry } from '../../hooks/useReferences';

/** With this many entries a search box and the filter help. */
const SEARCH_FROM = 12;
/** A long report cites over a thousand; the rest are drawn when asked for. */
const FIRST = 100;
/** This many citations are linked one by one. */
const MAX_CITES = 8;

type Show = 'all' | 'work' | 'law' | 'unlisted';
const SHOW: { value: Show; label: string; is: (e: ReferenceEntry) => boolean }[] = [
  { value: 'work', label: 'Works', is: (e) => e.kind === 'work' && e.listed },
  { value: 'law', label: 'Laws and court cases', is: (e) => e.kind === 'law' },
  { value: 'unlisted', label: 'Cited, not in the book’s list', is: (e) => !e.listed },
];

/** "Émile" is found by "emile", and "O’Brien" by "o'brien". */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'").toLowerCase();

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** The book's own sources; each opens the original where it is cited. */
export function ReferencesCard({ bookId, entries }: { bookId: string; entries: ReferenceEntry[] }) {
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [all, setAll] = useState(false);
  const { pathname } = useLocation();
  const groups = useMemo(() => SHOW.map((g) => ({ ...g, n: entries.filter(g.is).length })).filter((g) => g.n > 0), [entries]);
  const texts = useMemo(() => new Map(entries.map((e) => [e, plain([e.text, e.authors, e.title, e.published].filter(Boolean).join('\n'))])), [entries]);
  const q = plain(query.trim());
  const group = SHOW.find((g) => g.value === show);
  const found = entries.filter((e) => (!group || group.is(e)) && (!q || texts.get(e)?.includes(q)));
  const { exportReferences, busy } = useExportReferences(bookId);
  const save = (format: 'markdown' | 'bibtex') => {
    const chosen = new Set(found);
    void exportReferences(format, entries.length, found.length < entries.length ? entries.flatMap((e, i) => (chosen.has(e) ? [i] : [])) : undefined);
  };
  const shown = all ? found : found.slice(0, FIRST);
  const open = (chunkId: string) => ({ to: `/research/${bookId}?highlight=${encodeURIComponent(chunkId)}`, state: { returnTo: pathname } });

  return (
    <Card padding="md" className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className="m-0 text-caption text-ink-muted">
          The sources this book cites, as the book gives them. Nothing is looked up online.
        </p>
        {!isReaderOnly() && (
          <Menu
            label={busy ? 'Exporting…' : 'Export'}
            menuLabel="Export the references"
            icon={Upload}
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={busy || found.length === 0}
            title={found.length < entries.length ? `Export the ${found.length} found to Downloads` : `Export all ${entries.length} to Downloads`}
            items={[
              { label: 'Markdown', hint: 'A list to read or paste', onSelect: () => save('markdown') },
              { label: 'BibTeX', hint: 'For Zotero, JabRef or LaTeX', onSelect: () => save('bibtex') },
            ]}
          />
        )}
      </div>
      {entries.length >= SEARCH_FROM && (
        <>
          <Input
            type="search"
            aria-label="Search the references"
            placeholder={`Search ${entries.length} references`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {groups.length > 1 && (
            <Select aria-label="Show references" value={show} onChange={(e) => setShow(e.target.value as Show)}>
              <option value="all">All references ({entries.length})</option>
              {groups.map((g) => <option key={g.value} value={g.value}>{g.label} ({g.n})</option>)}
            </Select>
          )}
        </>
      )}
      <p role="status" className={q ? 'm-0 text-caption text-ink-muted' : 'sr-only'}>
        {q || show !== 'all' ? (found.length ? `${found.length} found` : 'No reference matches.') : ''}
      </p>
      <ul className="m-0 p-0 list-none space-y-3 max-h-[28rem] overflow-y-auto" tabIndex={0} aria-label="References">
        {shown.map((e, i) => (
          <li key={`${e.chunkId} ${e.text} ${i}`} className="text-ui-sm text-ink break-words">
            <Entry entry={e} />
            <span className="block text-caption text-ink-muted">
              {e.cites.length > 0 ? 'Cited: ' : ''}
              {e.cites.slice(0, MAX_CITES).map((c, n) => (
                <span key={c.chunkId}>
                  {n > 0 && ', '}
                  <Link
                    {...open(c.chunkId)}
                    className="text-accent-ink hover:underline"
                    title={c.chapter ? plainTitle(c.chapter) : undefined}
                    aria-label={`Citation ${n + 1}${c.chapter ? `, in ${plainTitle(c.chapter)}` : ''}`}
                  >
                    {n + 1}
                  </Link>
                </span>
              ))}
              {e.cites.length > MAX_CITES && ` and ${e.cites.length - MAX_CITES} more`}
              {e.listed && (
                <>
                  {e.cites.length > 0 && ' · '}
                  <Link {...open(e.chunkId)} className="text-accent-ink hover:underline">In the book’s list</Link>
                </>
              )}
              {e.links.map((l) => (
                <span key={l.url}>
                  {' · '}
                  <a href={l.url} target="_blank" rel="noopener noreferrer" title={l.url} className="text-accent-ink hover:underline">
                    {l.label || hostOf(l.url)}
                  </a>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {shown.length < found.length && (
        <Button size="sm" onClick={() => setAll(true)}>Show all {found.length}</Button>
      )}
    </Card>
  );
}

function Entry({ entry: e }: { entry: ReferenceEntry }) {
  if (!e.split) return <>{e.text.replace(/,?\s*https?:\/\/\S+/g, '')}</>;
  const who = [e.authors, e.year && (e.kind === 'work' ? `(${e.year})` : null)].filter(Boolean).join(' ');
  return (
    <>
      {who && <>{who}{e.title ? '. ' : ''}</>}
      {e.title && <span className="font-semibold">{e.title}</span>}
      {e.published && <>. {e.published}</>}
    </>
  );
}
