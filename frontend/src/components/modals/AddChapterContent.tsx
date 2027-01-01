import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../api/client';
import { Plus } from '@/components/ui/icons';
import { Button, Field, Input, Textarea } from '../ui';

export interface AddChapterContentProps {
  close: (reason?: 'action') => void;
  bookId: string;
  nextNumber: number;
}

export function AddChapterContent({
  close,
  bookId,
  nextNumber,
}: AddChapterContentProps) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState({ title: false, content: false });

  const isTitleValid = title.trim().length >= 1;
  const isContentValid = content.trim().length >= 1;
  const isValid = isTitleValid && isContentValid;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({ title: true, content: true });

    if (!isValid || isSubmitting) return;

    setIsSubmitting(true);
    setError(null);

    try {
      await apiClient(`/api/books/${bookId}/chapters`, {
        method: 'POST',
        body: JSON.stringify({
          number: nextNumber,
          title: title.trim(),
          content: content.trim(),
        }),
      });

      // Invalidate chapters and book queries
      await queryClient.invalidateQueries({ queryKey: ['chapters', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['book', bookId] });

      close('action');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add chapter');
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Chapter number indicator */}
      <p className="text-caption text-ink-muted">
        This becomes chapter {nextNumber}. Both fields are required.
      </p>

      {/* Title Field */}
      <Field
        label={<>Title <span className="text-err" aria-hidden="true">*</span></>}
        error={touched.title && !isTitleValid ? 'Enter a title for the chapter.' : undefined}
      >
        <Input
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => setTouched((prev) => ({ ...prev, title: true }))}
          placeholder="For example, Chapter 1: Loomings"
          autoFocus
        />
      </Field>

      {/* Content Field */}
      <Field
        label={<>Text <span className="text-err" aria-hidden="true">*</span></>}
        hint="This is kept word for word as the chapter's original text."
        error={touched.content && !isContentValid ? 'Paste or type the chapter text.' : undefined}
      >
        <Textarea
          rows={8}
          required
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onBlur={() => setTouched((prev) => ({ ...prev, content: true }))}
          placeholder="Paste or type the chapter text…"
        />
      </Field>

      {error && (
        <p role="alert" className="text-caption text-err font-medium animate-fade-in">
          {error}
        </p>
      )}

      {/* Footer / Buttons */}
      <div className="pt-2 flex flex-wrap justify-end gap-2 border-t border-line">
        <Button variant="quiet" disabled={isSubmitting} onClick={() => close('action')}>
          Cancel
        </Button>
        <Button type="submit" variant="main" icon={Plus} loading={isSubmitting} disabled={!isValid}>
          {isSubmitting ? 'Adding…' : 'Add chapter'}
        </Button>
      </div>
    </form>
  );
}

