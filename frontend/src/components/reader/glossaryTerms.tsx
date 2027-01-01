/**
 * Abbreviations in the Lens Reading that the book's glossary explains: choosing one shows its full
 * name. The words on the page stay exactly as they are, so highlights, notes and read aloud
 * measure the same text.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import type { GlossaryEntry } from '../../hooks/useGlossary';

export interface GlossaryLookup {
  bookId: string;
  byAbbr: ReadonlyMap<string, GlossaryEntry>;
}

const TOKEN = /(?<![\p{L}\p{N}])[A-Za-z][A-Za-z0-9&-]{1,9}(?![\p{L}\p{N}])/gu;

function GlossaryTerm({ entry, bookId, children }: { entry: GlossaryEntry; bookId: string; children: string }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const term = useRef<HTMLElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const id = useId();
  const { pathname } = useLocation();

  const toggle = () => {
    const r = term.current?.getBoundingClientRect();
    setAt((open) => (open || !r ? null : { top: r.bottom + 6, left: Math.max(12, Math.min(r.left, window.innerWidth - 300)) }));
  };

  useEffect(() => {
    if (!at) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!term.current?.contains(t) && !pop.current?.contains(t)) setAt(null);
    };
    const close = () => setAt(null);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setAt(null);
      term.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', close, { passive: true });
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
    };
  }, [at]);

  return (
    <>
      <abbr
        ref={term}
        className="glossary-term"
        role="button"
        tabIndex={0}
        aria-expanded={at !== null}
        aria-describedby={at ? id : undefined}
        onClick={(e) => {
          e.stopPropagation(); // not the sentence's own click
          if (window.getSelection()?.isCollapsed ?? true) toggle();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          e.stopPropagation();
          toggle();
        }}
      >
        {children}
      </abbr>
      {at && createPortal(
        <span ref={pop} id={id} role="note" className="glossary-pop" style={at} onClick={(e) => e.stopPropagation()}>
          {entry.meanings.length > 1 && <span className="block text-caption text-ink-muted">This book uses {entry.abbr} for:</span>}
          {entry.meanings.map((m) => (
            <Link
              key={m.name}
              className="block text-accent-ink hover:underline"
              title="See it in the original"
              to={`/research/${bookId}?highlight=${encodeURIComponent(m.chunkId)}`}
              state={{ returnTo: pathname }}
            >
              {m.name}
            </Link>
          ))}
        </span>,
        document.body,
      )}
    </>
  );
}

/**
 * The drawn sentence with its glossary abbreviations made choosable: the first of each in a
 * paragraph (`seen`), and not where the sentence itself gives the full name.
 */
export function withGlossary(node: React.ReactNode, sentence: string, lookup: GlossaryLookup, seen: Set<string>): React.ReactNode {
  const found = new Set((sentence.match(TOKEN) ?? []).map((t) => lookup.byAbbr.get(t)).filter((e): e is GlossaryEntry => Boolean(e)));
  if (found.size === 0) return node;
  const low = sentence.toLowerCase();
  const explained = (e: GlossaryEntry) => e.meanings.some((m) => low.includes(m.name.toLowerCase()));

  const walk = (n: React.ReactNode): React.ReactNode => {
    if (typeof n === 'string') {
      const parts: React.ReactNode[] = [];
      let last = 0;
      for (const m of n.matchAll(TOKEN)) {
        const entry = lookup.byAbbr.get(m[0]);
        if (!entry || seen.has(entry.abbr)) continue;
        seen.add(entry.abbr);
        if (explained(entry)) continue;
        const from = m.index ?? 0;
        if (from > last) parts.push(n.slice(last, from));
        parts.push(<GlossaryTerm key={from} entry={entry} bookId={lookup.bookId}>{m[0]}</GlossaryTerm>);
        last = from + m[0].length;
      }
      if (parts.length === 0) return n;
      if (last < n.length) parts.push(n.slice(last));
      return <>{parts}</>;
    }
    if (Array.isArray(n)) return React.Children.map(n, walk);
    if (!React.isValidElement<{ children?: React.ReactNode }>(n)) return n;
    // Links and code keep what they do; components (mathematics) have no text here.
    if (n.type === 'a' || n.type === 'code' || (typeof n.type !== 'string' && n.type !== React.Fragment)) return n;
    return n.props.children === undefined ? n : React.cloneElement(n, undefined, walk(n.props.children));
  };
  return walk(node);
}
