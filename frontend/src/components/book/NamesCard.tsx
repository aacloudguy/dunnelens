import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button, Card, Input, Select, Switch } from '../ui';
import { useNameCollection } from '../../hooks/useNames';
import type { NameEntry, NameKind } from '../../hooks/useNames';

/** With this many entries a search box and the filter help. */
const SEARCH_FROM = 12;
/** A long report names hundreds; the rest are drawn when asked for. */
const FIRST = 100;

const KINDS: { value: NameKind; one: string; many: string }[] = [
  { value: 'person', one: 'person', many: 'People' },
  { value: 'organization', one: 'organization', many: 'Organizations' },
  { value: 'place', one: 'place', many: 'Places' },
  { value: 'law', one: 'law', many: 'Laws' },
  { value: 'work', one: 'work', many: 'Works' },
];
const ONE = Object.fromEntries(KINDS.map((k) => [k.value, k.one])) as Record<NameKind, string>;

/** "Émile" is found by "emile", and "O’Brien" by "o'brien". */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'").toLowerCase();

/** The book's names; each statement opens the original where the book says it. */
export function NamesCard({ bookId, entries: every, collection }: { bookId: string; entries: NameEntry[]; collection: ReturnType<typeof useNameCollection> }) {
  const [mentioned, setMentioned] = useState(true);
  const mentions = useMemo(() => every.filter((e) => e.mentioned).length, [every]);
  const entries = useMemo(() => (mentioned ? every : every.filter((e) => !e.mentioned)), [every, mentioned]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<NameKind | 'all'>('all');
  const [all, setAll] = useState(false);
  const { pathname } = useLocation();
  const kinds = useMemo(() => KINDS.map((k) => ({ ...k, n: entries.filter((e) => e.kind === k.value).length })).filter((k) => k.n > 0), [entries]);
  const texts = useMemo(() => new Map(entries.map((e) => [e, plain([e.name, ...e.also, ...e.says.map((s) => s.role)].join('\n'))])), [entries]);
  const q = plain(query.trim());
  const found = entries.filter((e) => (kind === 'all' || e.kind === kind) && (!q || texts.get(e)?.includes(q)));
  const shown = all ? found : found.slice(0, FIRST);
  const open = (chunkId: string) => ({ to: `/research/${bookId}?highlight=${encodeURIComponent(chunkId)}`, state: { returnTo: pathname } });

  return (
    <Card padding="md" className="space-y-3">
      {every.length > mentions && (
        <p className="m-0 text-caption text-ink-muted">
          Who and what the chapters tell about. The short descriptions are derived from the book: choose one to see what the original says.
        </p>
      )}
      <Collect {...collection} mentions={mentions} />
      {mentions > 0 && every.length > mentions && (
        <Switch checked={mentioned} onCheckedChange={setMentioned} label={`Only mentioned (${mentions})`} />
      )}
      {every.length >= SEARCH_FROM && (
        <>
          <Input
            type="search"
            aria-label="Search the names"
            placeholder={`Search ${entries.length} names`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {kinds.length > 1 && (
            <Select aria-label="Show" value={kind} onChange={(e) => setKind(e.target.value as NameKind | 'all')}>
              <option value="all">All kinds ({entries.length})</option>
              {kinds.map((k) => <option key={k.value} value={k.value}>{k.many} ({k.n})</option>)}
            </Select>
          )}
        </>
      )}
      <p role="status" className={q ? 'm-0 text-caption text-ink-muted' : 'sr-only'}>
        {q || kind !== 'all' ? (found.length ? `${found.length} found` : 'No name matches.') : ''}
      </p>
      {every.length > 0 && <dl className="m-0 space-y-2 max-h-[28rem] overflow-y-auto" tabIndex={0} aria-label="Names">
        {shown.map((e) => (
          <div key={`${e.kind} ${e.name}`} className="text-ui-sm">
            <dt className="font-semibold text-ink">
              {e.name}
              {kind === 'all' && <span className="ml-2 font-normal text-caption text-ink-muted">{ONE[e.kind]}</span>}
            </dt>
            {(e.says.length ? e.says : [{ role: e.mentioned ? 'Only mentioned: see it in the original' : 'See it in the original', chunkId: e.chunkId }]).map((s) => (
              <dd key={s.role} className="m-0">
                <Link {...open(s.chunkId)} className="text-accent-ink hover:underline">{s.role}</Link>
              </dd>
            ))}
          </div>
        ))}
      </dl>}
      {shown.length < found.length && (
        <Button size="sm" onClick={() => setAll(true)}>Show all {found.length}</Button>
      )}
    </Card>
  );
}

/** The button for names the book only mentions, and how the run is going. */
function Collect({ status, start, stop, sending, failed, mentions }: ReturnType<typeof useNameCollection> & { mentions: number }) {
  if (!status) return null;
  const { running, stopping, done, total, minutesLeft, left, collected, error } = status;
  if (running) {
    return (
      <div className="space-y-2">
        <p className="m-0 text-ui-sm text-ink">
          {stopping ? 'Stopping after this request…' : `Collecting names: ${done} of ${total} phrases looked at${minutesLeft ? `, about ${minutesLeft} min left` : ''}`}
        </p>
        <div
          role="progressbar"
          aria-label="Collecting names"
          aria-valuenow={done}
          aria-valuemin={0}
          aria-valuemax={total}
          className="w-full h-1 bg-subtle rounded-full overflow-hidden"
        >
          <div className="h-full bg-accent transition-all duration-300 motion-reduce:transition-none" style={{ width: `${total ? (100 * done) / total : 0}%` }} />
        </div>
        {!stopping && <Button size="sm" onClick={stop} disabled={sending}>Stop</Button>}
      </div>
    );
  }
  const problem = failed?.message ?? error;
  if (left === 0 && !problem) {
    return collected && mentions === 0 ? <p className="m-0 text-caption text-ink-muted">The book mentions no other names.</p> : null;
  }
  return (
    <div className="space-y-2">
      {problem && <p role="alert" className="m-0 text-ui-sm text-err">Collecting stopped: {problem} Names found so far are kept.</p>}
      {left > 0 && (
        <>
          <p className="m-0 text-caption text-ink-muted">
            {collected
              ? `${left} more capitalised phrases can be looked through for names.`
              : `Names the book only mentions are not listed yet. The language model can sort them out of ${left} capitalised phrases. Your chapters do not change.`}
          </p>
          <Button size="sm" onClick={start} disabled={sending}>{collected ? 'Collect the rest' : 'Collect names'}</Button>
        </>
      )}
    </div>
  );
}
