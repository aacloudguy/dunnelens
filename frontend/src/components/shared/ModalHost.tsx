import { useModalStore, ModalName, type DuplicateBookDetails } from '../../store/useModalStore';
import { Modal } from './Modal';
import { DeleteBookConfirmContent } from '../modals/DeleteBookConfirmContent';
import { AddChapterContent } from '../modals/AddChapterContent';
import { DuplicateBookContent } from '../modals/DuplicateBookContent';

interface ModalConfig {
  title: string;
  size: 'sm' | 'md' | 'lg';
  danger?: boolean;
  closeOnBackdrop?: boolean;
}

const configs: Record<ModalName, ModalConfig> = {
  deleteBook: {
    title: 'Delete book',
    size: 'sm',
    danger: true,
    closeOnBackdrop: false,
  },
  addChapter: {
    title: 'Add chapter',
    size: 'md',
  },
  duplicateBook: {
    title: 'Book already in your library',
    size: 'sm',
  },
};

export function ModalHost() {
  const active = useModalStore((s) => s.active);
  const close = useModalStore((s) => s.close);

  if (!active) return null;

  const config = configs[active.name];
  if (!config) return null;

  const renderContent = () => {
    switch (active.name) {
      case 'deleteBook':
        return (
          <DeleteBookConfirmContent
            close={close}
            bookId={active.props.bookId as string}
            bookTitle={active.props.bookTitle as string}
            chapterCount={active.props.chapterCount as number}
          />
        );
      case 'addChapter':
        return (
          <AddChapterContent
            close={close}
            bookId={active.props.bookId as string}
            nextNumber={active.props.nextNumber as number}
          />
        );
      case 'duplicateBook':
        return (
          <DuplicateBookContent
            existingTitle={active.props.existingTitle as string | undefined}
            details={active.props.details as DuplicateBookDetails | undefined}
            answer={active.props.answer as (replace: boolean) => void}
          />
        );
      default:
        return null;
    }
  };

  // Closing the duplicate-book question any other way (Esc, ×, backdrop) means Cancel.
  const onClose = () => {
    const answer = active.props.answer as ((replace: boolean) => void) | undefined;
    if (active.name === 'duplicateBook' && answer) answer(false);
    else close();
  };

  return (
    <Modal
      open={Boolean(active)}
      onClose={onClose}
      title={config.title}
      size={config.size}
      danger={config.danger}
      closeOnBackdrop={config.closeOnBackdrop ?? true}
    >
      {renderContent()}
    </Modal>
  );
}
