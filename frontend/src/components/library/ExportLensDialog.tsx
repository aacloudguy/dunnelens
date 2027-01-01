import { useEffect, useState } from 'react';
import { Upload } from '@/components/ui/icons';
import { Modal } from '../shared/Modal';
import { Button, Segmented, Switch } from '../ui';
import type { LensExportOptions, LensFormat } from '../../hooks/useBatchExport';

const STORE_KEY = 'dl.lensExport';

const FORMATS: ReadonlyArray<{ value: LensFormat; label: string }> = [
  { value: 'markdown', label: 'Markdown' },
  { value: 'pdf', label: 'PDF' },
  { value: 'epub', label: 'EPUB' },
];

const ABOUT: Record<LensFormat, string> = {
  markdown: 'Plain text with headings and emphasis, for notes apps and editors.',
  pdf: 'Laid out for reading on screen or printing, with bookmarks for each chapter.',
  epub: 'An e-book for Apple Books, Kobo and other e-readers.',
};

/** The last choices, on this device only (like the other `dl.*` settings). */
function loadChoice(): LensExportOptions {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') as Partial<LensExportOptions>;
    return {
      format: FORMATS.some((f) => f.value === raw.format) ? (raw.format as LensFormat) : 'epub',
      includeOriginal: raw.includeOriginal !== false,
      includeAnnotations: raw.includeAnnotations !== false,
      includeDistilled: raw.includeDistilled === true,
    };
  } catch {
    return { format: 'epub', includeOriginal: true, includeAnnotations: true, includeDistilled: false };
  }
}

export interface ExportLensDialogProps {
  open: boolean;
  onClose: () => void;
  /** How many books will be exported (for the title). */
  count: number;
  onExport: (opts: LensExportOptions) => void;
}

/**
 * Export the Lens Reading as Markdown, PDF or EPUB (docs/LENS_EXPORT.md). Used by Book details
 * and by the Library's Select mode; the export itself runs in useBatchExport.
 */
export function ExportLensDialog({ open, onClose, count, onExport }: ExportLensDialogProps) {
  const [choice, setChoice] = useState<LensExportOptions>(loadChoice);

  useEffect(() => {
    if (open) setChoice(loadChoice());
  }, [open]);

  const submit = () => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(choice));
    } catch {
      /* private mode: the choice is just not remembered */
    }
    onClose();
    onExport(choice);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={count === 1 ? 'Export Lens Reading' : `Export ${count} Lens Readings`}
      description="Saved to Downloads. The file says it was written by DunneLens, and a † marks each sentence with no source in the original."
      size="sm"
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="main" icon={Upload} onClick={submit}>
            Export
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Segmented<LensFormat>
            label="File type"
            value={choice.format}
            onChange={(format) => setChoice((c) => ({ ...c, format }))}
            options={FORMATS}
            fullWidth
          />
          <p className="text-caption text-ink-muted">{ABOUT[choice.format]}</p>
        </div>
        <div className="space-y-1">
          <Switch
            checked={choice.includeOriginal}
            onCheckedChange={(includeOriginal) => setChoice((c) => ({ ...c, includeOriginal }))}
            label="Include the original text"
          />
          <p className="text-caption text-ink-muted">
            {choice.includeOriginal
              ? 'The original follows the Lens Reading, and each Source link opens the paragraph a passage came from. The file is several times larger.'
              : 'Only the Lens Reading. Each passage names the chapter and paragraph of the original it came from.'}
          </p>
        </div>
        <div className="space-y-1">
          <Switch
            checked={choice.includeAnnotations}
            onCheckedChange={(includeAnnotations) => setChoice((c) => ({ ...c, includeAnnotations }))}
            label="Include highlights and notes"
          />
          <p className="text-caption text-ink-muted">
            {choice.includeAnnotations
              ? 'Your highlights are marked in the text and your notes follow each chapter. Markdown keeps that a passage is highlighted, not its colour.'
              : 'The Lens Reading without your highlights and notes.'}
          </p>
        </div>
        <div className="space-y-1">
          <Switch
            checked={choice.includeDistilled}
            onCheckedChange={(includeDistilled) => setChoice((c) => ({ ...c, includeDistilled }))}
            label="Include the distilled version"
          />
          <p className="text-caption text-ink-muted">
            {choice.includeDistilled
              ? 'The short facts come first, each with a link to the paragraph of the Lens Reading it came from. Only chapters you have distilled have them.'
              : 'The Lens Reading without its short facts.'}
          </p>
        </div>
      </div>
    </Modal>
  );
}
