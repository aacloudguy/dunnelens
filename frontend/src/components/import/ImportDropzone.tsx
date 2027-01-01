import { useState, useEffect, useRef, useId, DragEvent, ChangeEvent } from 'react';
import { FileUp, ImportTray } from '@/components/ui/icons';
import { Button, cx } from '../ui';
import { getClientConfig } from '../../api/client';
import { useSoundEffects } from '../../hooks/useSoundEffects';

export interface ImportDropzoneProps {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  compact?: boolean;
  hint?: string;
  /** Raise the "Choose files" button: use when choosing files is the view's main action. */
  mainAction?: boolean;
}

export const ImportDropzone: React.FC<ImportDropzoneProps> = ({
  onFiles,
  accept = '.txt,.epub,.pdf,.html,.htm,.md,.docx,.rtf',
  multiple = true,
  disabled = false,
  compact = false,
  hint = 'Accepts PDF, EPUB, DOCX, RTF, Markdown, plain text and HTML.',
  mainAction = false,
}) => {
  // Null until the backend reports its limit; falls back to the 50 MB floor if it can't.
  const [maxImportSizeMB, setMaxImportSizeMB] = useState<number | null>(null);
  const hintId = useId();
  const [isDragOver, setIsDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { playClick } = useSoundEffects();

  useEffect(() => {
    let mounted = true;
    getClientConfig()
      .then((cfg) => {
        if (mounted && cfg?.maxImportSizeMB) {
          setMaxImportSizeMB(cfg.maxImportSizeMB);
        }
      })
      .catch((err) => {
        console.warn('[ImportDropzone] Failed to fetch client config, falling back to 50MB:', err);
        if (mounted) setMaxImportSizeMB(50);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleClick = () => {
    if (!disabled) {
      playClick();
      inputRef.current?.click();
    }
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) {
      setIsDragOver(true);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) {
      setIsDragOver(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (disabled) return;

    const droppedFiles = Array.from(e.dataTransfer.files);
    if (droppedFiles.length > 0) {
      playClick();
      onFiles(multiple ? droppedFiles : [droppedFiles[0]]);
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    if (disabled || !e.target.files) return;
    const selectedFiles = Array.from(e.target.files);
    if (selectedFiles.length > 0) {
      playClick();
      onFiles(multiple ? selectedFiles : [selectedFiles[0]]);
    }
    // Reset file input so selecting the same file triggers change again
    e.target.value = '';
  };

  const sizeLine = maxImportSizeMB ? `Up to ${maxImportSizeMB} MB per file.` : null;

  return (
    <div
      onClick={(e) => {
        if (e.target !== inputRef.current) handleClick();
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      aria-disabled={disabled || undefined}
      data-drag={isDragOver || undefined}
      className={cx(
        'relative w-full rounded-card border border-dashed flex flex-col items-center justify-center text-center gap-3 transition-colors duration-150',
        'bg-[var(--well)] shadow-[inset_0_0.125rem_0.3125rem_var(--well-in)]',
        compact ? 'p-5 min-h-[9rem]' : 'p-8 md:p-10 min-h-[13rem]',
        disabled
          ? 'border-line-strong opacity-50 cursor-not-allowed'
          : isDragOver
          ? 'border-select-bar bg-tint cursor-copy'
          : 'border-line-strong cursor-pointer',
      )}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        className="sr-only"
        tabIndex={-1}
        onChange={handleFileInput}
        aria-hidden="true"
      />

      <ImportTray className={cx('w-8 h-8', isDragOver ? 'text-ink' : 'text-ink-muted')} strokeWidth={1.75} aria-hidden="true" />

      <p className="font-ui font-semibold text-ui text-ink" aria-live="polite">
        {isDragOver ? (multiple ? 'Drop the files to add them' : 'Drop the file to add it') : multiple ? 'Drag files here, or choose them' : 'Drag a file here, or choose one'}
      </p>

      <Button
        variant={mainAction ? 'main' : 'outline'}
        icon={FileUp}
        disabled={disabled}
        aria-describedby={hintId}
        onClick={(e) => {
          e.stopPropagation();
          handleClick();
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {multiple ? 'Choose files…' : 'Choose a file…'}
      </Button>

      <p id={hintId} className="text-caption text-ink-muted max-w-sm">
        {hint}
        {sizeLine ? <><br />{sizeLine}</> : null}
      </p>
    </div>
  );
};

export default ImportDropzone;
