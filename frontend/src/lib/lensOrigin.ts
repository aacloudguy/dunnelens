import type { BlockOrigin } from '../types/domain';

/** Who wrote a Lens block, in words (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md). */
export const ORIGIN_LABEL: Record<Exclude<BlockOrigin, 'ai'>, string> = {
  edited: 'Edited by you',
  quoted: 'Quoted from the original',
  yours: 'Your words',
};
