/**
 * Highlights and notes on the Lens Reading (chunk 4b, docs/LENS_EDITING_AND_ANNOTATIONS.md).
 * GET /api/books/:id/annotations is also served from a bundle on the iPad, iPhone and Android
 * reader, where annotations are read-only (no create, change or delete).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../api/client';
import { isReaderOnly } from '../lib/shell';
import type { AnnRange, Annotation, HlColour, HlFont } from '../lib/annotationRanges';

export const annotationsKey = (bookId: string) => ['annotations', bookId] as const;

export function useAnnotations(bookId: string | null | undefined) {
  const query = useQuery<Annotation[]>({
    queryKey: annotationsKey(bookId || ''),
    queryFn: async () => {
      const res = await apiClient<{ annotations?: Annotation[] }>(`/api/books/${encodeURIComponent(bookId || '')}/annotations`);
      return Array.isArray(res?.annotations) ? res.annotations : [];
    },
    enabled: Boolean(bookId),
  });
  return { annotations: query.data ?? [], isLoading: query.isLoading, readOnly: isReaderOnly() };
}

export interface NewAnnotation {
  smartChapterId: string;
  ranges: AnnRange[];
  prefix: string;
  suffix: string;
  colour: HlColour;
  font: HlFont;
  note?: string;
}

/** A change to a highlight: its look and note, and/or its words ("Change words"). */
export interface AnnotationPatch {
  id: string;
  colour?: HlColour;
  font?: HlFont;
  note?: string;
  smartChapterId?: string;
  ranges?: AnnRange[];
  prefix?: string;
  suffix?: string;
}

export function useAnnotationActions(bookId: string) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: annotationsKey(bookId) });
  const create = useMutation<Annotation, Error, NewAnnotation>({
    mutationFn: async (body) =>
      (await apiClient<{ annotation: Annotation }>('/api/annotations', { method: 'POST', body: JSON.stringify({ bookId, ...body }) })).annotation,
    onSuccess: refresh,
  });
  const update = useMutation<Annotation, Error, AnnotationPatch>({
    mutationFn: async ({ id, ...body }) =>
      (await apiClient<{ annotation: Annotation }>(`/api/annotations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })).annotation,
    onSuccess: refresh,
  });
  const remove = useMutation<unknown, Error, string>({
    mutationFn: (id) => apiClient(`/api/annotations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  return { create, update, remove };
}
