import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Card, Input } from '../ui';
import type { GlossaryEntry } from '../../hooks/useGlossary';

/** With this many entries a search box helps. */
const SEARCH_FROM = 12;

/** The book's abbreviations; each full name opens the original where the book gives it. */
export function GlossaryCard({ bookId, entries }: { bookId: string; entries: GlossaryEntry[] }) {
  const [query, setQuery] = useState('');
  const { pathname } = useLocation();
  const q = query.trim().toLowerCase();
  const shown = q
    ? entries.filter((e) => e.abbr.toLowerCase().includes(q) || e.meanings.some((m) => m.name.toLowerCase().includes(q)))
    : entries;
  return (
    <Card padding="md" className="space-y-3">
      <p className="m-0 text-caption text-ink-muted">
        Abbreviations this book spells out and uses more than four times. Choose a full name to see it in the original.
      </p>
      {entries.length >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label="Search the glossary"
          placeholder={`Search ${entries.length} abbreviations`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <p role="status" className={q ? 'm-0 text-caption text-ink-muted' : 'sr-only'}>
        {q ? (shown.length ? `${shown.length} found` : 'No abbreviation matches.') : ''}
      </p>
      <dl className="m-0 space-y-2 max-h-[28rem] overflow-y-auto" tabIndex={0} aria-label="Glossary">
        {shown.map((e) => (
          <div key={e.abbr} className="text-ui-sm">
            <dt className="font-semibold text-ink">{e.abbr}</dt>
            {e.meanings.map((m) => (
              <dd key={m.name} className="m-0">
                <Link
                  to={`/research/${bookId}?highlight=${encodeURIComponent(m.chunkId)}`}
                  state={{ returnTo: pathname }}
                  className="text-accent-ink hover:underline"
                >
                  {m.name}
                </Link>
              </dd>
            ))}
          </div>
        ))}
      </dl>
    </Card>
  );
}
