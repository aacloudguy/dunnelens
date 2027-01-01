import type { MathOverlaySpan } from '../lib/mathOverlay';
import { maskMath } from '../lib/mathSpans.ts';
import type { SentenceAnchor } from '../lib/compareSentences';

/** Resolved visual theme (data-theme on <html>). */
export type Theme = 'day' | 'night' | 'sepia';
/** What the user picked: a theme, or follow the OS. */
export type ThemePreference = Theme | 'system';
export type ContrastPreference = 'auto' | 'more' | 'standard';
export type TextSize = 'standard' | 'large' | 'larger';
export type RepMode = 'original' | 'smart';
export type JobState = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface Job {
  id: string;
  bookId: string;
  chapterId?: string | null;
  type: string;
  status: string;
  progress: number;
  error?: string | null;
  startedAt: string;
  completedAt?: string | null;
}

export interface RawJob {
  id: string;
  book_id?: string | null;
  bookId?: string | null;
  chapter_id?: string | null;
  chapterId?: string | null;
  type: string;
  status: string;
  progress?: number | null;
  error?: string | null;
  started_at?: string;
  startedAt?: string;
  completed_at?: string | null;
  completedAt?: string | null;
}

export function normalizeJob(raw: RawJob): Job {
  return {
    id: raw.id,
    bookId: raw.bookId || raw.book_id || '',
    chapterId: raw.chapterId || raw.chapter_id || null,
    type: raw.type,
    status: raw.status,
    progress: typeof raw.progress === 'number' ? raw.progress : 0,
    error: raw.error || null,
    startedAt: raw.startedAt || raw.started_at || '',
    completedAt: raw.completedAt || raw.completed_at || null,
  };
}

export type ImportTaskType = 'file' | 'paste' | 'web' | 'web_multi';
export type ImportTaskStatus = 'queued' | 'initializing' | 'processing' | 'finalizing' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type ImportStageKey = 'preparing' | 'acquiring' | 'extracting' | 'structuring' | 'indexing' | 'synthesizing' | 'ready';

export interface ImportTaskStage {
  stage: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  started_at?: string | null;
  completed_at?: string | null;
}

export type PipelineStageNumber = 1 | 2 | 3 | 4 | 5;
export type PipelineStageName = 'Parsing' | 'Indexing' | 'Classifying' | 'Planning' | 'Synthesizing';

/**
 * Liveness and the estimate for the running import (UI standard v3 §13),
 * computed by the backend (services/ingestion/importProgress.js).
 */
export interface ImportProgressInfo {
  /** When the pipeline last did something. */
  lastActivityAt: string | null;
  /** The step running now, in plain words ("Indexing: batch 3 of 5"). */
  activityDetail: string | null;
  /** Waiting for a turn on a shared computer, or stopped by its owner; activityDetail says it in words. */
  turn?: { state: 'waiting' | 'paused' | 'needs_token'; since: string } | null;
  /** Set while a language-model call is in flight. */
  waitingForModelSince: string | null;
  /** Silence longer than this is worth telling the user about. */
  quietAfterSec: number;
  estimate: {
    /** From earlier imports on this computer; null when there is no basis. */
    remainingSec: number | null;
    /** How many earlier imports the estimate rests on. */
    basisImports: number;
    reason: 'no_history' | 'size_unknown' | null;
    /** The current step is taking longer than it usually does here. */
    stageOverdue: boolean;
  };
  /** Client clock when this snapshot arrived, so the estimate can count down between updates. */
  receivedAt?: number;
}

export interface ImportTask {
  id: string;
  type: ImportTaskType;
  sourceTitle: string;
  sourceMeta: Record<string, any>;
  status: ImportTaskStatus;
  stage: ImportStageKey;
  stageLabel: string;
  progress: number;
  currentStage: PipelineStageNumber;
  stageName: PipelineStageName;
  progressPercentage: number;
  queueOrder: number;
  bookId?: string | null;
  error?: string | null;
  stages?: ImportTaskStage[];
  createdAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  progressInfo?: ImportProgressInfo | null;
  /** Only on a finished import whose source check failed: the coverage now. */
  sourceCheck?: SourceCheck | null;
}

export interface RawImportTask {
  id: string;
  type: string;
  source_title?: string;
  sourceTitle?: string;
  source_meta?: Record<string, any> | string;
  sourceMeta?: Record<string, any>;
  status: string;
  stage?: string;
  stage_label?: string;
  stageLabel?: string;
  progress?: number;
  currentStage?: number;
  current_stage?: number;
  stageName?: string;
  stage_name?: string;
  progressPercentage?: number;
  progress_percentage?: number;
  queue_order?: number;
  queueOrder?: number;
  book_id?: string | null;
  bookId?: string | null;
  error?: string | null;
  stages?: ImportTaskStage[];
  stages_json?: ImportTaskStage[] | string;
  created_at?: string;
  createdAt?: string;
  started_at?: string | null;
  startedAt?: string | null;
  completed_at?: string | null;
  completedAt?: string | null;
  progressInfo?: ImportProgressInfo | null;
  /** Only on a finished import whose source check failed: the coverage now. */
  sourceCheck?: SourceCheck | null;
}

export const STAGE_PROGRESS_MAP: Record<string, number> = {
  ingest: 15,
  acquiring: 5,
  extracting: 10,
  structuring: 15,
  semantic_index: 30,
  indexing: 30,
  classify: 45,
  classification: 45,
  outline: 55,
  synopsis: 60,
  synthesis: 70,
  attribution: 85,
  ready: 100,
  done: 100,
};

export function normalizeImportTask(raw: RawImportTask): ImportTask {
  let meta: Record<string, any> = {};
  const rawMeta = raw.sourceMeta || raw.source_meta;
  if (typeof rawMeta === 'string') {
    try {
      meta = JSON.parse(rawMeta);
    } catch {
      meta = {};
    }
  } else if (rawMeta && typeof rawMeta === 'object') {
    meta = rawMeta;
  }

  let stages: ImportTaskStage[] = [];
  if (Array.isArray(raw.stages)) {
    stages = raw.stages;
  } else if (Array.isArray(raw.stages_json)) {
    stages = raw.stages_json;
  } else if (typeof raw.stages_json === 'string') {
    try {
      stages = JSON.parse(raw.stages_json);
    } catch {
      stages = [];
    }
  }

  const rawProgress = typeof raw.progress === 'number' ? raw.progress : 0;
  const taskStatus = (raw.status as ImportTaskStatus) || 'queued';
  let taskStage = (raw.stage as ImportStageKey) || 'preparing';

  // Align progress percentage with active/completed stages
  let computedProgress = rawProgress;
  if (taskStatus === 'completed') {
    computedProgress = 100;
  } else if (stages.length > 0) {
    const runningStage = stages.find((s) => s.status === 'running');
    if (runningStage && STAGE_PROGRESS_MAP[runningStage.stage] !== undefined) {
      computedProgress = STAGE_PROGRESS_MAP[runningStage.stage];
      taskStage = runningStage.stage as ImportStageKey;
    } else {
      let maxDone = 0;
      for (const s of stages) {
        if (s.status === 'done' && STAGE_PROGRESS_MAP[s.stage] !== undefined) {
          maxDone = Math.max(maxDone, STAGE_PROGRESS_MAP[s.stage]);
        }
      }
      if (maxDone > 0) {
        computedProgress = Math.max(rawProgress, maxDone);
      }
    }
  } else if (taskStage && STAGE_PROGRESS_MAP[taskStage] !== undefined) {
    computedProgress = Math.max(rawProgress, STAGE_PROGRESS_MAP[taskStage]);
  }

  // Extract or compute structured currentStage (1-5) and stageName
  let currentStage: PipelineStageNumber = 1;
  const rawStageNum = raw.currentStage ?? raw.current_stage;
  if (typeof rawStageNum === 'number' && rawStageNum >= 1 && rawStageNum <= 5) {
    currentStage = Math.round(rawStageNum) as PipelineStageNumber;
  } else {
    if (taskStatus === 'completed') {
      currentStage = 5;
    } else if (['synthesis', 'synthesizing', 'attribution', 'ready', 'done'].includes(taskStage)) {
      currentStage = 5;
    } else if (['outline', 'synopsis', 'planning'].includes(taskStage)) {
      currentStage = 4;
    } else if (['classify', 'classification'].includes(taskStage)) {
      currentStage = 3;
    } else if (['semantic_index', 'indexing'].includes(taskStage)) {
      currentStage = 2;
    } else {
      currentStage = 1;
    }
  }

  const STAGE_NAME_MAP: Record<PipelineStageNumber, PipelineStageName> = {
    1: 'Parsing',
    2: 'Indexing',
    3: 'Classifying',
    4: 'Planning',
    5: 'Synthesizing',
  };

  const stageName: PipelineStageName =
    ((raw.stageName || raw.stage_name) as PipelineStageName) || STAGE_NAME_MAP[currentStage] || 'Parsing';
  const progressPercentage = Math.min(
    100,
    Math.max(0, Math.round(raw.progressPercentage ?? raw.progress_percentage ?? computedProgress))
  );

  return {
    id: raw.id,
    type: (raw.type as ImportTaskType) || 'file',
    sourceTitle: raw.sourceTitle || raw.source_title || 'Untitled Import',
    sourceMeta: meta,
    status: taskStatus,
    stage: taskStage,
    stageLabel: raw.stageLabel || raw.stage_label || 'Waiting to start',
    progress: Math.min(100, Math.max(0, Math.round(computedProgress))),
    currentStage,
    stageName,
    progressPercentage,
    queueOrder: typeof (raw.queueOrder ?? raw.queue_order) === 'number' ? (raw.queueOrder ?? raw.queue_order)! : 0,
    bookId: raw.bookId || raw.book_id || null,
    error: raw.error || null,
    stages,
    createdAt: raw.createdAt || raw.created_at || new Date().toISOString(),
    startedAt: raw.startedAt || raw.started_at || null,
    completedAt: raw.completedAt || raw.completed_at || null,
    sourceCheck: raw.sourceCheck ?? null,
    progressInfo: raw.progressInfo ? { ...raw.progressInfo, receivedAt: Date.now() } : null,
  };
}

export interface BookClassification {
  contentType: string;
  tags: string[];
  readingLevel?: 'introductory' | 'intermediate' | 'advanced' | 'research' | string;
  targetAudience?: string;
  prerequisites?: string[];
  toolsCovered?: string[];
  fell_back?: boolean;
  classifiedAt?: string;
}

export interface BookBibliographic {
  publisher?: string | null;
  publication_year?: number | null;
  publicationYear?: number | null;
  isbn?: string | null;
  edition?: string | null;
  authors?: string[];
  editors?: string[];
  copyright_holder?: string | null;
  copyrightHolder?: string | null;
  language?: string | null;
  subtitle?: string | null;
  series?: string | null;
  fell_back?: boolean;
  fallback_reason?: string;
  extractedAt?: string;
}

export interface SourceCheck {
  chapters: number;
  verified: number;
  running: boolean;
  /** The app checks the missing chapters by itself the next time it starts. */
  retries_at_start?: boolean;
}

export interface Book {
  id: string;
  title: string;
  author?: string;
  description?: string;
  contentType: string;
  chapterCount: number;
  readChapterCount?: number;
  /** Library list only: chapters with a Lens Reading, and chapters waiting or being compressed. */
  generatedChapterCount?: number;
  pendingChapterCount?: number;
  /** Library list only: the latest time any chapter was opened, or null when never. */
  lastOpenedAt?: string | null;
  wordCount?: number;
  integrityStatus?: 'ok' | 'valid' | 'empty_content';
  /** What the import could not read (text, tables, formulas), in plain words. */
  integrityWarning?: string;
  coverPath?: string;
  sourceFormat?: string;
  sourceSite?: string;
  sourceUrl?: string;
  hasSmartContent?: boolean;
  classification?: BookClassification;
  bibliographic?: BookBibliographic;
  metadata?: Record<string, unknown>;
  aiProvider?: string;
  createdAt?: string;
  importStartedAt?: string | null;
  importCompletedAt?: string | null;
  synthesisCompletedAt?: string | null;
  attributionCompletedAt?: string | null;
  lensWordCount?: number;
  lensReadingTimeMinutes?: number;
  /** Words of the written Lens chapters and of the text they were written from; null when unknown. */
  lensLength?: { sourceWords: number; lensWords: number } | null;
  /** Source-check coverage: generated chapters, chapters with attribution rows, a check running. */
  sourceCheck?: SourceCheck;
  /** The Library folder the book is in (a book is in at most one), or null when unfiled. */
  folderId?: string | null;
  folderName?: string | null;
}

/** The license a source came with (backend/services/ingestion/sourceLicense.js). */
export interface SourceLicense {
  id: string;
  name: string;
  /** Only when the file states one. */
  version?: string;
  edition?: string;
  rights?: string;
  url?: string;
  /** The title of the source, in a dossier of several. */
  source?: string;
  hasText: boolean;
}

export interface RawBook {
  id: string;
  title: string;
  author?: string;
  description?: string;
  content_type?: string;
  contentType?: string;
  chapter_count?: number;
  chapterCount?: number;
  read_chapter_count?: number;
  readChapterCount?: number;
  generated_chapter_count?: number;
  pending_chapter_count?: number;
  last_opened_at?: string | null;
  total_words?: number;
  wordCount?: number;
  integrity_status?: 'ok' | 'valid' | 'empty_content';
  integrity_warning?: string | null;
  integrityStatus?: 'ok' | 'valid' | 'empty_content';
  cover_path?: string;
  coverPath?: string;
  source_format?: string;
  sourceFormat?: string;
  source_site?: string;
  sourceSite?: string;
  source_url?: string;
  sourceUrl?: string;
  has_smart_content?: boolean;
  hasSmartContent?: boolean;
  ai_provider?: string;
  aiProvider?: string;
  lens_word_count?: number;
  lens_reading_time_minutes?: number;
  lens_length?: { source_words: number; lens_words: number } | null;
  source_check?: SourceCheck;
  folder_id?: string | null;
  folderId?: string | null;
  folder_name?: string | null;
  folderName?: string | null;
  lensWordCount?: number;
  lensReadingTimeMinutes?: number;
  metadata_json?: string | { classification?: BookClassification; bibliographic?: BookBibliographic; [key: string]: unknown };
  metadata?: { classification?: BookClassification; bibliographic?: BookBibliographic; [key: string]: unknown };
  classification?: BookClassification;
  bibliographic?: BookBibliographic;
  created_at?: string;
  createdAt?: string;
  import_started_at?: string | null;
  importStartedAt?: string | null;
  import_completed_at?: string | null;
  importCompletedAt?: string | null;
  synthesis_completed_at?: string | null;
  synthesisCompletedAt?: string | null;
  attribution_completed_at?: string | null;
  attributionCompletedAt?: string | null;
}

export function formatAuthorList(authors?: string[] | null, fallback: string = 'Unknown Author'): string {
  if (!authors || !Array.isArray(authors) || authors.length === 0) {
    return fallback;
  }
  const clean = authors.map((a) => (typeof a === 'string' ? a.trim() : '')).filter(Boolean);
  if (clean.length === 0) return fallback;
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(', ')}, and ${clean[clean.length - 1]}`;
}

export function normalizeBook(raw: RawBook): Book {
  let classification: BookClassification | undefined;
  let bibliographic: BookBibliographic | undefined;

  if (raw.classification) {
    classification = raw.classification;
  }
  if (raw.bibliographic) {
    bibliographic = raw.bibliographic;
  }

  if (raw.metadata_json) {
    try {
      const parsed = typeof raw.metadata_json === 'string' ? JSON.parse(raw.metadata_json) : raw.metadata_json;
      if (parsed) {
        if (!classification && parsed.classification) {
          classification = parsed.classification;
        }
        if (!bibliographic && parsed.bibliographic) {
          bibliographic = parsed.bibliographic;
        }
      }
    } catch {}
  }

  if (raw.metadata) {
    const meta = raw.metadata as Record<string, unknown>;
    if (!classification && meta.classification) {
      classification = meta.classification as BookClassification;
    }
    if (!bibliographic && meta.bibliographic) {
      bibliographic = meta.bibliographic as BookBibliographic;
    }
  }

  const rawAuthor = raw.author?.trim();
  const effectiveAuthor = (bibliographic?.authors && bibliographic.authors.length > 0)
    ? formatAuthorList(bibliographic.authors, rawAuthor || 'Unknown Author')
    : (rawAuthor || 'Unknown Author');

  return {
    id: raw.id,
    title: raw.title || 'Untitled',
    author: effectiveAuthor,
    description: raw.description || '',
    contentType: raw.contentType || raw.content_type || 'novel',
    chapterCount: raw.chapterCount ?? raw.chapter_count ?? 0,
    readChapterCount: raw.readChapterCount ?? raw.read_chapter_count ?? 0,
    generatedChapterCount: raw.generated_chapter_count,
    pendingChapterCount: raw.pending_chapter_count,
    lastOpenedAt: raw.last_opened_at ?? null,
    wordCount: raw.wordCount ?? raw.total_words ?? 0,
    integrityStatus: raw.integrityStatus || (raw.integrity_status === 'empty_content' ? 'empty_content' : 'ok'),
    integrityWarning: raw.integrity_warning || undefined,
    coverPath: raw.coverPath || raw.cover_path,
    sourceFormat: raw.sourceFormat || raw.source_format,
    sourceSite: raw.sourceSite || raw.source_site,
    sourceUrl: raw.sourceUrl || raw.source_url,
    hasSmartContent: Boolean(raw.hasSmartContent ?? raw.has_smart_content ?? false),
    classification,
    bibliographic,
    metadata: (raw.metadata as Record<string, unknown>) || (typeof raw.metadata_json === 'object' ? raw.metadata_json as Record<string, unknown> : undefined),
    aiProvider: raw.aiProvider || raw.ai_provider,
    createdAt: raw.createdAt || raw.created_at || undefined,
    importStartedAt: raw.importStartedAt || raw.import_started_at || null,
    importCompletedAt: raw.importCompletedAt || raw.import_completed_at || null,
    synthesisCompletedAt: raw.synthesisCompletedAt || raw.synthesis_completed_at || null,
    attributionCompletedAt: raw.attributionCompletedAt || raw.attribution_completed_at || null,
    lensWordCount: raw.lensWordCount ?? raw.lens_word_count ?? 0,
    lensReadingTimeMinutes: raw.lensReadingTimeMinutes ?? raw.lens_reading_time_minutes ?? 0,
    lensLength: raw.lens_length ? { sourceWords: raw.lens_length.source_words, lensWords: raw.lens_length.lens_words } : null,
    sourceCheck: raw.source_check,
    folderId: raw.folderId ?? raw.folder_id ?? null,
    folderName: raw.folderName ?? raw.folder_name ?? null,
  };
}

/** A Library folder (GET /api/folders). */
export interface Folder {
  id: string;
  name: string;
  bookCount: number;
}

export type CanonicalBlockType =
  | 'paragraph'
  | 'heading'
  | 'quote'
  | 'list'
  | 'code'
  | 'separator'
  | 'callout'
  | 'table';

export interface ParagraphSentence {
  text: string;
  start: number;
  end: number;
}

/**
 * Who wrote a Lens block (chunk 4a, docs/LENS_EDITING_AND_ANNOTATIONS.md). Missing means 'ai'.
 * 'quoted' is original text the reader copied in; `source` names its paragraph.
 */
export type BlockOrigin = 'ai' | 'edited' | 'quoted' | 'yours';
/**
 * What DunneLens wrote before the reader edited a block (`origin: 'edited'`): the block then and
 * its provenance row. Set by the server only (lensEditService); drives the changed-word marks and
 * Undo my edit.
 */
export interface AiOriginal {
  block: { type: string; text?: string; [key: string]: unknown };
  row: unknown;
}

export interface BlockSource {
  chapterId: string;
  blockId: string;
}

export interface ParagraphBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  source?: BlockSource;
  type: 'paragraph';
  text: string;
  sentences?: ParagraphSentence[];
  /** Original text whose line breaks matter (verse): each line is shown on its own line. */
  verse?: boolean;
  /** Formulas read from a PDF, beside the text (roadmap 5c; lib/mathOverlay.ts). */
  mathOverlay?: MathOverlaySpan[];
}

export interface HeadingBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'heading';
  level: number;
  text: string;
}

export interface QuoteBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'quote';
  text: string;
  /** As ParagraphBlock.verse. */
  verse?: boolean;
  /** Formulas read from a PDF, beside the text (roadmap 5c; lib/mathOverlay.ts). */
  mathOverlay?: MathOverlaySpan[];
}

export interface ListBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'list';
  ordered?: boolean;
  /** First number of an ordered list (a list continuing after a nested run). */
  start?: number;
  /** Nesting level of a nested run (Markdown imports); absent at the top level. */
  depth?: number;
  /** Part of the same source list as the block before it: no gap between them. */
  continues?: boolean;
  items: (string | CanonicalBlock)[];
}

export interface CodeBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'code';
  language?: string;
  text: string;
}

export interface SeparatorBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'separator';
}

export interface CalloutBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'callout';
  variant?: string;
  title?: string;
  text?: string;
}

export interface TableBlock {
  id?: string;
  sourcePage?: number;
  origin?: BlockOrigin;
  type: 'table';
  caption?: string;
  headers?: string[];
  rows?: string[][];
  alignments?: ('left' | 'center' | 'right')[];
  /** Markdown imports name the same thing `align` (null = no alignment set). */
  align?: ('left' | 'center' | 'right' | null)[];
  /**
   * 'pdf': DunneLens found this table in a PDF's ruled lines (roadmap 5b). The cells are the
   * page's words; the arrangement is derived, so Research marks it and offers the original.
   */
  detected?: 'pdf';
  /** The page's lines inside the table, verbatim (detected tables only). */
  sourceText?: string;
}

/** A figure of a PDF, drawn from its page. Its caption is a paragraph of its own. */
export interface FigureBlock {
  id?: string;
  origin?: BlockOrigin;
  type: 'figure';
  /** GET /api/books/:id/figures/:image; missing when it could not be drawn. */
  image?: string;
  width?: number;
  height?: number;
  /** The words inside the figure, line by line. */
  sourceText?: string;
  sourcePage?: number;
}

export type CanonicalBlock =
  | FigureBlock
  | ParagraphBlock
  | HeadingBlock
  | QuoteBlock
  | ListBlock
  | CodeBlock
  | SeparatorBlock
  | CalloutBlock
  | TableBlock;

export interface Chapter {
  id: string;
  number: number;
  title: string;
  wordCount: number;
  status: 'unread' | 'reading' | 'read';
  bookId?: string;
  content?: string;
  canonical_content?: string | CanonicalBlock[];
  canonicalBlocks?: CanonicalBlock[];
  canonical_blocks?: CanonicalBlock[];
  structuralRole?: string;
}

export interface RawChapter {
  id: string;
  book_id?: string;
  bookId?: string;
  number: number;
  title: string;
  word_count?: number;
  wordCount?: number;
  status?: 'unread' | 'reading' | 'read' | string;
  content?: string;
  canonical_content?: string | CanonicalBlock[];
  canonicalContent?: string | CanonicalBlock[];
  canonical_blocks?: CanonicalBlock[];
  canonicalBlocks?: CanonicalBlock[];
  structural_role?: string;
  structuralRole?: string;
  has_summary?: number | boolean;
}

export function normalizeChapter(raw: RawChapter): Chapter {
  let parsedCanonical: CanonicalBlock[] | undefined = undefined;

  if (Array.isArray(raw.canonicalBlocks)) {
    parsedCanonical = raw.canonicalBlocks;
  } else if (Array.isArray(raw.canonical_blocks)) {
    parsedCanonical = raw.canonical_blocks;
  } else if (typeof raw.canonical_content === 'string') {
    try {
      const parsed = JSON.parse(raw.canonical_content);
      if (Array.isArray(parsed)) {
        parsedCanonical = parsed as CanonicalBlock[];
      }
    } catch {
      parsedCanonical = undefined;
    }
  } else if (Array.isArray(raw.canonical_content)) {
    parsedCanonical = raw.canonical_content;
  }

  const rawStatus = raw.status;
  const status: 'unread' | 'reading' | 'read' =
    rawStatus === 'reading' || rawStatus === 'read' ? rawStatus : 'unread';

  return {
    id: raw.id,
    bookId: raw.bookId || raw.book_id,
    number: raw.number,
    title: raw.title || `Chapter ${raw.number}`,
    wordCount: raw.wordCount ?? raw.word_count ?? 0,
    status,
    content: raw.content,
    canonical_content: parsedCanonical || raw.canonical_content,
    canonicalBlocks: parsedCanonical || [],
    canonical_blocks: parsedCanonical || [],
    structuralRole: raw.structuralRole || raw.structural_role,
  };
}

export interface RepresentationMetadata {
  canonicalBlocks?: CanonicalBlock[];
  provenance?: ProvenanceRef[];
  provider?: string;
  model?: string;
  fell_back?: boolean;
  duplicate?: boolean;
  fallback_reason?: string;
  [key: string]: unknown;
}

export interface ChapterRepresentation {
  id: string;
  chapter_id?: string;
  chapterId?: string;
  book_id: string;
  bookId?: string;
  type: string;             // 'SUMMARY' | 'BOOK_SUMMARY' | ...
  content: string;
  metadata_json?: string;   // raw JSON from DB
  metadata?: RepresentationMetadata;  // parsed if available
  created_at?: string;
  createdAt?: string;
}

export function parseRepresentationMetadata(rep: ChapterRepresentation): RepresentationMetadata {
  if (rep.metadata && typeof rep.metadata === 'object') return rep.metadata;
  if (typeof rep.metadata_json === 'string') {
    try {
      const parsed = JSON.parse(rep.metadata_json);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* fall through */ }
  }
  return {};
}

export interface ProvenanceRef {
  chunkId: string;
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle?: string;
  sectionHeading?: string;
  blockStart: number;
  blockEnd: number;
}

export interface ProvenanceSegment {
  sentence_start: number;
  sentence_end: number;
  chunk_id: string;
  chunk_ids?: string[];
  confidence: number;
}

export interface ParagraphAttribution {
  paragraph_index: number;
  segments: ProvenanceSegment[];
  source_chunk_ids: string[];
  weights: Record<string, number>;
  method: string;
  confidence: string;
  grounded: boolean;
  fell_back?: boolean;
  fallback_reason?: string | null;
  /** The sentence of the original each sentence is closest to; null when not looked for yet. */
  anchors?: SentenceAnchor[] | null;
}

export interface SegmentRun {
  runIndex: number;
  sentenceStart: number;
  sentenceEnd: number;
  chunkId: string;
  chunkIds: string[];
  confidence: number;
}

/**
 * Split paragraph text into sentences, preserving sentence boundary punctuation.
 * Phase 5.5e.1: Correct splitter over-clumping regression. Handles strong abbreviations,
 * initials, and boundary punctuation without swallowing sentence-ending single-letter variables
 * (e.g. math clauses) or terminal abbreviations (e.g. etc.).
 * Roadmap 5a: boundaries are looked for with mathematics masked (same length), so a formula is
 * never cut in two; the sentences are sliced from the real text.
 * Matches backend provenanceResolver.splitIntoSentences contract (sentence_splitter_version 4).
 */
export function splitIntoSentences(text?: string | null): string[] {
  if (!text || typeof text !== 'string') return [];
  const raw = text.replace(/\s*\[Source\s+\d+\]/gi, '').trim();
  if (!raw) return [];
  // Boundaries are read from `cleaned` (masked); sentences are sliced from `raw`.
  const cleaned = maskMath(raw, 'X');

  const STRONG_ABBREVIATIONS = new Set([
    'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'st.', 'sr.', 'jr.',
    'e.g.', 'i.e.', 'vs.', 'cf.', 'fig.', 'eq.', 'no.', 'ch.', 'sec.', 'vol.',
    'approx.', 'ca.', 'dept.', 'est.', 'inc.', 'corp.', 'ltd.', 'co.'
  ]);

  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (!/[.!?。！？]/u.test(ch)) continue;
    const isCjkBoundary = /[。！？]/u.test(ch);

    let j = i + 1;
    while (j < cleaned.length && /[.!?。！？]/u.test(cleaned[j])) j++;
    // Keep closing punctuation with its sentence (including Japanese quotes).
    while (j < cleaned.length && /["'”’」』）)]/u.test(cleaned[j])) j++;

    if (j >= cleaned.length) break;
    if (!isCjkBoundary && !/\s/.test(cleaned[j])) { i = j - 1; continue; }

    let k = j;
    while (k < cleaned.length && /\s/.test(cleaned[k])) k++;
    if (k >= cleaned.length) break;

    const next = cleaned[k];
    if (!isCjkBoundary && !/[A-Z0-9"'([“‘「『\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(next)) { i = j - 1; continue; }

    const before = cleaned.slice(0, i);
    const lastSpace = Math.max(
      before.lastIndexOf(' '),
      before.lastIndexOf('\n'),
      before.lastIndexOf('\t')
    );
    const token = (lastSpace >= 0 ? before.slice(lastSpace + 1) : before).toLowerCase();

    if (ch === '.' && STRONG_ABBREVIATIONS.has(token + '.')) { i = j - 1; continue; }

    // "H.R. 5", "S. 3418", "442 U.S. 347", "pp. 12": before a number these do not end a sentence.
    if (ch === '.' && /\d/.test(next) && /^\(?(?:H\.R|H\.J|H\.Res|S|U\.S|U\.S\.C|Res|Nos|pp|Art|Stat|Supp)$/.test(before.slice(lastSpace + 1))) { i = j - 1; continue; }

    if (ch === '.' && /^[a-z]$/.test(token)) {
      const prev = lastSpace >= 0 ? before.slice(0, lastSpace).trim() : '';
      const prevWord = (prev.split(/\s+/).pop() || '').toLowerCase();
      const isPrevInitial = /^[a-z]\.$/.test(prevWord) && !STRONG_ABBREVIATIONS.has(prevWord);
      const isNextInitial = /^[A-Z]\./.test(cleaned.slice(k));

      if (isPrevInitial || isNextInitial) {
        i = j - 1;
        continue;
      }
    }

    out.push(raw.slice(start, j).trim());
    start = k;
    i = k - 1;
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out.length > 0 ? out : [raw];
}

/**
 * Group consecutive segments sharing the same chunk_id into a single run.
 * Example: [s1->chkA, s2->chkA, s3->chkB, s4->chkA] -> 3 runs.
 */
export function groupSegmentsIntoRuns(segments?: ProvenanceSegment[]): SegmentRun[] {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const runs: SegmentRun[] = [];

  for (const seg of segments) {
    const rawChunkIds = Array.isArray(seg.chunk_ids) && seg.chunk_ids.length > 0
      ? seg.chunk_ids
      : (seg.chunk_id ? [seg.chunk_id] : []);
    const cleanChunkIds = rawChunkIds.map((c) => String(c).trim()).filter(Boolean);
    if (cleanChunkIds.length === 0) continue;

    const primaryChunkId = String(seg.chunk_id || cleanChunkIds[0]).trim();
    const compositeKey = [...cleanChunkIds].sort().join(',');

    const lastRun = runs[runs.length - 1];
    const lastKey = lastRun ? [...lastRun.chunkIds].sort().join(',') : null;

    if (lastRun && lastKey === compositeKey) {
      lastRun.sentenceEnd = Math.max(lastRun.sentenceEnd, seg.sentence_end);
      lastRun.confidence = Math.max(lastRun.confidence, seg.confidence);
    } else {
      runs.push({
        runIndex: runs.length,
        sentenceStart: seg.sentence_start,
        sentenceEnd: seg.sentence_end,
        chunkId: primaryChunkId,
        chunkIds: cleanChunkIds,
        confidence: seg.confidence,
      });
    }
  }

  return runs;
}

/** One of the chapters a passage covers, when short chapters (poems) share it. */
export interface PassageChapter {
  id: string;
  /** null when the source gives no title; `firstLine` then says which text it is. */
  title: string | null;
  firstLine: string | null;
  blockIds: string[];
}

export interface ProvenanceChunk {
  id: string;
  chapter_id?: string | null;
  sequence?: number | null;
  section_heading: string | null;
  source_page: number | null;
  excerpt: string;
  block_ids: string[];
  /** Only when the passage covers more than one chapter. */
  chapters?: PassageChapter[];
}

export interface ProvenanceData {
  representation_id: string;
  verified_at: string | null;
  paragraphs: ParagraphAttribution[];
  chunks?: Record<string, ProvenanceChunk>;
}

export interface SmartChapter {
  id: string;
  bookId: string;
  sequence: number;
  title: string | null;
  status: 'pending' | 'generating' | 'generated' | 'failed';
  plannedWordCount: number | null;
  wordCount: number | null;
  content: string | null;
  synthesisType: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  openedAt: string | null;
  readAt: string | null;
  readSource: 'scroll' | 'button' | null;
}

export interface BookSummary {
  content: string;
}

export interface BookSynopsis {
  content: string;
  fellBack?: boolean;
  fallbackReason?: string;
  canonicalBlocks?: CanonicalBlock[];
  llmFlaggedPartial?: boolean;
}

export interface SemanticStatus {
  chunkCount: number;
  dimensions?: number;
  status?: string;
}

// ---------------------------------------------------------------------------
// F52: Lifecycle State Coordination & LLM Token/Cost Types
// ---------------------------------------------------------------------------

export type LifecycleState = 'active' | 'library_only' | 'research_only' | 'archived';

export interface BookLifecycle {
  id: string;
  book_id: string;
  in_library: number;
  in_research: number;
  source_preserved: number;
  lifecycle_state: LifecycleState;
  deleted_at: string | null;
  deleted_reason: string | null;
  deleted_from: string | null;
  last_read_chapter_id: string | null;
  last_read_sequence: number | null;
  last_read_title: string | null;
  last_read_scroll_pct: number | null;
  last_read_at: string | null;
  re_synthesis_source_id: string | null;
  synthesis_count: number;
  created_at: string;
  updated_at: string;
}

export interface ReadingProgressSnapshot {
  last_read_sequence: number | null;
  last_read_title: string | null;
  last_read_scroll_pct: number | null;
  last_read_at: string | null;
}

export interface ChapterRenameEntry {
  id: string;
  lifecycle_id: string;
  book_id: string;
  chapter_sequence: number;
  old_title: string | null;
  new_title: string;
  rename_source: string;
  synthesis_cycle: number;
  created_at: string;
}

export interface SynopsisVersionEntry {
  version: number;
  word_count: number;
  created_at: string;
  generator_type: string;
  model_used?: string | null;
}

export interface DossierAppendEntry {
  id: string;
  dossier_id: string;
  book_id: string | null;
  source_id: string;
  source_type: string;
  file_name: string | null;
  file_hash: string | null;
  file_size: number | null;
  source_url: string | null;
  char_count: number;
  word_count: number;
  appended_at: string;
  metadata_json?: string;
}

export interface LlmUsageByStage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  calls: number;
}

export interface BookLlmUsageSummary {
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_cost_usd: number;
  by_stage?: Record<string, LlmUsageByStage | null>;
  /** Providers recorded in the ledger for this book ('ollama', 'openrouter', 'gemini'). */
  providers?: string[];
}

export interface BookLifecycleDetails {
  lifecycle: BookLifecycle;
  reading: ReadingProgressSnapshot;
  chapter_history: ChapterRenameEntry[];
  synopsis_versions: SynopsisVersionEntry[];
  append_log: DossierAppendEntry[];
  usage_summary: BookLlmUsageSummary;
}

export interface LlmUsageSummary {
  total_cost_usd: number;
  total_tokens: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  by_provider: Record<string, {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cost_usd: number;
    calls: number;
  }>;
  by_stage: Record<string, {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cost_usd: number;
    calls: number;
  }>;
  by_book: Array<{
    book_id: string;
    title: string;
    total_cost_usd: number;
    total_tokens: number;
  }>;
}


