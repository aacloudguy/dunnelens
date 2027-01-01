import React, { useEffect, useId, useRef, useState } from 'react';
import { LensReading, SourceText } from '@/components/ui/icons';
import { Button } from '../ui';

/**
 * The small line above a Reader chapter title that says what the text is (page-first Reader, 2026-12).
 * The label is a button: its popover explains it in words and offers the other text. Derived text
 * keeps its own icon and label on every chapter (house style: derived vs source, channel 1).
 */
export function KindMarker({
  kind,
  meta,
  onOpenOther,
}: {
  kind: 'lens' | 'original';
  /** "1,204 words · about 5 min" */
  meta: string;
  /** Opens the original text (from the Lens Reading) or the Lens Reading (from the original). */
  onOpenOther?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const Icon = kind === 'lens' ? LensReading : SourceText;
  const label = kind === 'lens' ? 'Lens Reading' : 'Original text';

  return (
    <div ref={wrapRef} className="reader-kind not-prose">
      <button
        ref={buttonRef}
        type="button"
        className="reader-kind-label"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon className="w-4 h-4" aria-hidden="true" />
        {label}
        <span className="sr-only">: what is this?</span>
      </button>
      <span className="reader-meta">{meta}</span>
      {open ? (
        <div id={panelId} role="dialog" aria-label={label} className="reader-kind-pop">
          <p className="m-0">
            {kind === 'lens'
              ? 'Written by DunneLens from the original, in far fewer words. Choose Source beside a passage to see the paragraph it came from. Sentences with a dotted underline have no source paragraph.'
              : 'The imported text, word for word. Nothing here is written by DunneLens.'}
          </p>
          {onOpenOther ? (
            <Button
              variant="outline"
              size="sm"
              icon={kind === 'lens' ? SourceText : LensReading}
              onClick={() => {
                setOpen(false);
                onOpenOther();
              }}
            >
              {kind === 'lens' ? 'Original text' : 'Lens Reading'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export type KindMarkerProps = React.ComponentProps<typeof KindMarker>;
