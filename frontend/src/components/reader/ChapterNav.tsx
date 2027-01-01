import { ChevronLeft, ChevronRight } from '@/components/ui/icons';
import { Button } from '../ui';
import { ChapterPicker, type ChapterPickerItem } from './ChapterPicker';

export type ChapterNavItem = ChapterPickerItem;

/** The Reader's bottom bar: Previous, the chapter picker (opens up) and Next. */
export function ChapterNav({
  chapters,
  currentId,
  onNavigate,
}: {
  chapters: ChapterNavItem[];
  currentId: string;
  onNavigate: (chapterId: string) => void;
}) {
  const currentIndex = chapters.findIndex((c) => c.id === currentId);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex !== -1 && currentIndex < chapters.length - 1;
  const prevId = hasPrev ? chapters[currentIndex - 1].id : null;
  const nextId = hasNext ? chapters[currentIndex + 1].id : null;

  return (
    <nav
      aria-label="Chapter navigation"
      className="relative flex items-center justify-between gap-2 border-t border-line bg-surface shadow-[0_-0.375rem_1rem_var(--drop)] px-4 py-2"
    >
      <Button
        variant="quiet"
        icon={ChevronLeft}
        aria-label="Previous chapter"
        disabled={!hasPrev}
        onClick={() => {
          if (hasPrev && prevId) onNavigate(prevId);
        }}
      >
        <span className="hidden sm:inline">Previous</span>
      </Button>

      <ChapterPicker chapters={chapters} currentId={currentId} onNavigate={onNavigate} opens="up" />

      <Button
        variant="quiet"
        trailingIcon={ChevronRight}
        aria-label="Next chapter"
        disabled={!hasNext}
        onClick={() => {
          if (hasNext && nextId) onNavigate(nextId);
        }}
      >
        <span className="hidden sm:inline">Next</span>
      </Button>
    </nav>
  );
}
