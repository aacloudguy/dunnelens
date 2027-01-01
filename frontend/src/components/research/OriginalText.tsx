/**
 * The blocks of the original text, word for word, with the passages asked for highlighted, and
 * where to find a passage. OriginalBook puts the whole book together from them.
 */
import { Fragment, memo } from 'react';
import { CanonicalBlock } from '../reader/CanonicalBlock';
import { OriginalFigure } from './OriginalFigure';
import { TitleText } from '../shared/TitleText';
import { plainTitle } from '../../lib/titleText';
import { apiClient } from '../../api/client';
import type { CanonicalBlock as CanonicalBlockType, Chapter, PassageChapter } from '../../types/domain';

type CanonicalBlockShape = {
  id?: string;
  type?: string;
  blocks?: CanonicalBlockShape[];
};

type ChunkApiResponse = {
  id: string;
  bookId: string;
  chapterId: string | null;
  sequence: number | null;
  textContent: string;
  canonicalBlock?: CanonicalBlockShape | null;
  sourcePage?: number | null;
  /** Only when short chapters share the passage: each, with its own blocks. */
  chapters?: PassageChapter[];
};

/**
 * 5.8.0h.1: a chunk's canonical_json is polymorphic — either a single block
 * ({ id, type, text }) or a composite ({ type: 'composite', blocks: [...] }).
 * Flatten to a list of block IDs that can be matched against rendered blocks.
 */
function extractBlockIds(canonicalBlock?: CanonicalBlockShape | null): string[] {
  if (!canonicalBlock) return [];
  if (canonicalBlock.type === 'composite' && Array.isArray(canonicalBlock.blocks)) {
    return canonicalBlock.blocks
      .map((b) => b?.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  }
  if (typeof canonicalBlock.id === 'string' && canonicalBlock.id.length > 0) {
    return [canonicalBlock.id];
  }
  return [];
}

export interface SourceTarget {
  /** Null when none of the passages could be found. */
  chapterId: string | null;
  blockIds: string[];
}

/**
 * Where some passages (chunks) are in the original: the chapter to open and the blocks to
 * highlight in it. `askedChapterId` is the chapter whose link was chosen; without it the first
 * passage's chapter opens. Passages in other chapters contribute nothing. Never rejects.
 */
export async function findSourceTarget(chunkIds: string[], askedChapterId: string | null): Promise<SourceTarget> {
  const results = await Promise.all(
    chunkIds.map((cid) => apiClient<ChunkApiResponse>(`/api/chunks/${cid}`).catch(() => null)),
  );
  const found = results.filter((r): r is ChunkApiResponse => r !== null);
  const chapterId = found.length === 0 ? null : askedChapterId ?? found.find((r) => r.chapterId !== null)?.chapterId ?? null;
  const blockIds = new Set<string>();
  for (const r of found) {
    const shared = r.chapters?.find((c) => c.id === chapterId);
    if (!shared && chapterId !== null && r.chapterId !== chapterId) continue;
    for (const bid of shared ? shared.blockIds : extractBlockIds(r.canonicalBlock)) blockIds.add(bid);
  }
  return { chapterId, blockIds: [...blockIds] };
}

/** A blank chapter says why it is blank, and what to do next. */
export function NoTextNotice() {
  return (
    <div className="space-y-1 text-ui-sm text-ink-muted">
      <p className="font-semibold text-ink">No text could be extracted here</p>
      <p>
        If the original is a scanned document, its pages may be images with no text layer. Delete the book (its
        page, ··· menu, Delete…) and import a copy with selectable text.
      </p>
    </div>
  );
}

/** A figure's caption, the paragraph after or before it, as the picture's description. */
function captionNear(blocks: CanonicalBlockType[], idx: number): string | undefined {
  for (const b of [blocks[idx + 1], blocks[idx - 1]]) {
    if ((b?.type === 'paragraph' || b?.type === 'heading') && /^(fig|chart|map|exhibit|plate|diagram|illustration|photo)/i.test(b.text)) return b.text;
  }
  return undefined;
}

const NO_BLOCKS: CanonicalBlockType[] = [];

export function blocksOf(chapter: Chapter): CanonicalBlockType[] {
  return chapter.canonicalBlocks ?? chapter.canonical_blocks ?? NO_BLOCKS;
}

/** Most chapters open with their own title; it is not said twice. */
function startsWithTitle(chapter: Chapter): boolean {
  const first = blocksOf(chapter)[0];
  return first?.type === 'heading' && plainTitle(first.text).trim() === plainTitle(chapter.title).trim();
}

interface OriginalPieceTextProps {
  chapter: Chapter;
  /** Blocks `from` up to, not including, `to`. */
  from: number;
  to: number;
  /** The first chapter of the book has no line above it. */
  isFirst: boolean;
  highlightBlockIds: string[];
  /** Compare: blocks the Lens chapter does not link to (lib/compareSources marksIn). */
  marks?: ReadonlyMap<string, boolean>;
  typesetFormulas: boolean;
  titleLevel: 2 | 3;
}

/** Some blocks of one chapter of the original (OriginalBook), with the chapter's title before its first. */
export const OriginalPieceText = memo(function OriginalPieceText({ chapter, from, to, isFirst, highlightBlockIds, marks, typesetFormulas, titleLevel }: OriginalPieceTextProps) {
  const blocks = blocksOf(chapter);
  const Title = titleLevel === 2 ? 'h2' : 'h3';
  return (
    <>
      {from === 0 && !isFirst && <hr className="original-chapter-line" />}
      {from === 0 && chapter.title && !startsWithTitle(chapter) && (
        <Title className="original-chapter-title"><TitleText title={chapter.title} /></Title>
      )}
      {from === 0 && blocks.length === 0 && <p className="original-chapter-empty">No text was found in this part of the original.</p>}
      {blocks.slice(from, to).map((block, i) => {
        // 5.8.0h.1: the block's real ID (blk-…), so highlights can match on it.
        const id = block.id;
        const mark = id ? marks?.get(id) : undefined;
        return (
          <Fragment key={from + i}>
            {/* Outside the block, so it is never part of a copied quotation. */}
            {mark && <p className="research-unlinked-label">Not linked from this chapter</p>}
            <div
              data-block-id={id || undefined}
              className={`research-block${id && highlightBlockIds.includes(id) ? ' research-block-highlighted' : ''}${mark !== undefined ? ' research-block-unlinked' : ''}`}
            >
              {block.type === 'figure'
                ? <OriginalFigure block={block} bookId={chapter.bookId} caption={captionNear(blocks, from + i)} />
                : <CanonicalBlock block={block} typesetFormulas={typesetFormulas} />}
            </div>
          </Fragment>
        );
      })}
    </>
  );
});
