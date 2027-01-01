# DunneLens — Product Vision & Architectural Contract

> **North Star Document.** Product: **DunneLens**.  
> Every technical decision defers to this contract. The backend exists to serve this model; the frontend exists to surface it. When implementation and this document disagree, this document wins — or this document gets revised deliberately in its own commit.

---

## Product Identity & Core Invariant

DunneLens is named for what it does: it holds a lens over a book. The original stays as it is; the lens brings out what it says.

### The Three Foundational Laws
1. **Law 1: Source is paper.** Neutral, book-like, uncorrupted ground truth. Original uploaded documents (PDF, EPUB, DOCX, RTF, Markdown, Web, TXT) are preserved verbatim. The system never alters, rewrites, or mutates original source text.
2. **Law 2: The lens is tinted.** Derived representations are explicitly identified and calibrated. Derived chapters densify information while preserving the source's concepts.
3. **Law 3: Derivation never masquerades as source.** Every synthesized sentence must carry deterministic, clickable citations linking directly back to verbatim source paragraphs/chunks. Sentences without provenance are treated as defects, rendered with distinct visual indicators (`text-ink-muted` with dotted underline).

---

## The Core Insight & Two-Representation Invariant

DunneLens is not a summary app. It is a **navigable lens over source material you own**. Every compressed view is traceable back to the exact position and passage it was derived from.

| Representation | View & Role | Architectural Invariant |
| :--- | :--- | :--- |
| **Original Reading** | **Research View** | **Immutable Ground Truth.** Pristine verbatim source document. Governed by Law 1 (*"Source is paper"*). |
| **Lens Reading** | **Library View** | **Derived Reading Lens.** Loss-bounded semantic compression without a word limit. Governed by Law 2 & Law 3. |

The Original is not a "mode." It is the ground truth you reach by clicking through from Lens. The two representations are not peers — one serves the other: **Lens is the product. Original is the proof.**

The Moat: *"Nobody wants compression. They want traceability."* Competitors sell summaries; DunneLens sells navigable, verifiable provenance.

---

## The backend model — word-count-driven, not chapter-driven

### On import

1. Parse the file. Detect all sections — body chapters, preface, table
   of contents, index, appendix, front matter.

2. **Strip non-body content** from the chapter synthesis pipeline:
   preface, index, TOC, boilerplate. These sections are still stored
   and processed, but they feed the **synopsis**, not the chapters.

3. Compute total **body** word count.

4. Distribute body words into source units of **1,500–2,500 words**
   (target ceiling 2,800). This is **not** the same as source chapter
   boundaries. A source unit may span the end of one chapter and the
   beginning of the next.
   - **Boundary tolerance:** when a natural chapter break falls within
     ±10% of the target word count, shift the unit boundary to the
     chapter break. Prefer clean boundaries when they're close; only
     cut mid-chapter when the deviation would exceed 10%.

5. Each source unit → **one Smart Chapter**, with **no word limit**: its length follows from what the source says, and the UI handles varied lengths gracefully. A chapter that is far too short for its source, or that repeats itself, is written again with that feedback.

6. **Synopsis is generated first**, before chapters, from:
   - the preface (if present)
   - the table of contents
   - strategic samples: first paragraph of chapter 1, first paragraph
     of the last chapter

   The synopsis is not a compressed version of the body. It is an
   **abstract drawn from the author's own framing**. Body compression
   produces a summary of the body; the abstract produces the *point*
   of the book.

### The smart internal ledger

The result of processing is a ledger:
```
source words (format-appropriate position, sequence)
→ source unit id
→ smart chapter id
→ synthesized text
→ per-sentence citation refs back to source chunks
```

Every line in a Smart Chapter knows which source chunk it came from,
which source chapter that chunk belongs to, and which position.

---

## Compression, not summarization

DunneLens is a **compression** engine, not a **summarization**
engine. The difference is the whole product.

A summarizer:
- Skips content to fit a narrative
- Adds framing not in the source
- Produces output length proportional to input
- Invents connective tissue between ideas
- Answers the question "what is the gist?"

A compressor:
- Preserves every distinct concept, argument, and factual claim
- Adds nothing that isn't in the source
- Produces output length dictated by the instruction, not the input
- Uses the source's own structure, denser
- Answers the question "what would this say if every sentence
  carried 5–8× its information?"

Every Smart Chapter is a **compressed** representation of its source
unit. Every sentence is a compression of one or more source sentences.
The ideas survive; the phrasing doesn't.

This is why the two-representation invariant works: the original is
the fully expanded source; Smart is the compressed lens. Nothing is
lost, only densified. Trace any compressed line back and you'll find
the full source idea it derived from.

The compression ratio is not a fixed target. It is an observed outcome. The ratio is the result, not the input. Until 2026-12-27 a limit of 500 words a chapter contradicted this and left out a third of the terms the sources mark; it is gone.

### The ratio

- Source unit: 1,500–2,500 words (target ceiling 2,800 words)
- Smart Chapter: no target and no ceiling. In the trial of 2026-12-27, dense non-fiction came to 36–60% of its source, about 2:1 to 3:1.
- What is cut: introductions, previews, recaps, setup, background the point does not need, filler, and anything said before.
- What is never cut: terms and their meaning, lists, names and roles, figures, claims and the reasons for them.
- In a story, what happens and why decides what stays.
- Do not pad a short source. Split a source unit of 5,000 words into two before writing.

### Implementation implications

- **Prompts must say "compress," never "synthesize" or "summarize."**
  The word sets the mode. "Synthesize" invites narrative
  transformation; "compress" demands preservation.
- **The prompt says what to leave out and what to keep, never how
  many words to write.**
- **Retry behavior:** a chapter that is a stub, or that says the same
  things over and over, is asked for again.
- **What was left out is measured, not guessed:** the source's terms and
  figures are looked up in the finished chapter, the missing ones asked
  for once more, and what is still missing is shown to the reader.
- **What the chapter keeps is the fundamental quality metric**, not its
  length or ratio.

### What this rules out

- Calling the pipeline "synthesis" in code, prompts, or docs
  (rename over time, not in one pass)
- Any prompt that says "provide a comprehensive overview of..."
- Any prompt that says "summarize the following..."
- Any output that adds framing not present in the source

---

## The frontend model — Smart is the surface, Original is the depth

### Reader defaults to Smart

The user sees the derived lens first. Original is reached by tracing
back from a specific Smart passage, or by explicit toggle.

### Import shows real progress

Parsing → stripping → distributing → synopsis → synthesizing Chapter 1
→ Chapter 2 → ... Each stage animates into the UI with genuine
status from `processing_jobs`. **No `setTimeout` theatre.** If a stage
takes 40 seconds, the UI says 40 seconds, not a fake progression.

### Inline source tracker

Every Smart sentence carries a subtle citation marker. Interaction
opens the source material **inside the DunneLens interface** at the
exact position, with the passage highlighted.

**Cross-platform interaction pattern:**

- **Desktop:** hover reveals the marker; click opens the source panel.
- **Tablet:** tap-and-hold reveals a "Trace to source" action.
- **Mobile:** long-press (with haptic feedback) opens an action sheet
  with "Trace to source."

The source view is **not a separate route**. It is an overlay or side
panel within the reader. The user never leaves DunneLens — the
original material is available within it.

**Round-trip required:** after tracing to source, browser Back (or
explicit close) returns to the exact Smart position, not to the top of
the chapter.

---

## Trust is fragile — provenance must be earned, not decorative

This is the moat. It must be enforced, not hoped for.

### The failure mode to avoid

If the backend stores only "which chunks the LLM was given," and the
LLM writes a plausible sentence that synthesizes nothing specific
from any chunk, then clicking "Trace to source" lands on chunks that
**don't support the claim**. The moat collapses in one click. The
user never trusts the app again.

### The three-layer enforcement

**1. Prompt-level.**
Every sentence in a Smart Chapter must end with a citation marker
(`[1]`, `[2]`). The LLM is instructed: *"If you cannot cite a source
chunk for a sentence, do not write it."*

**2. Validation-level.**
If fewer than **80% of sentences** in a generated chapter have
citations, the chapter is rejected and regenerated. Failed
validations are logged with the chapter id and provider used.

**3. UI-level.**
Sentences without a citation render in a visibly different style —
`text-ink-muted` with a dotted underline instead of `text-ink` with
solid. **Honest about what is traced and what is not.** Never silently
link to the nearest chunk.

---

## Position, not page — formats do not share a coordinate system

Your source material may be PDF, EPUB, HTML, Markdown, or plain text.
Only PDF has pages. The product must not promise "page 47" for a book
that has no pages.

**Format-appropriate position representation:**

| Source format | Position expressed as |
|---|---|
| PDF | page N |
| EPUB | location (chapter + paragraph index) |
| HTML / web | anchor or paragraph index |
| Markdown | line N |
| Plain text | line N |

The backend already stores `semantic_chunks.source_page` for PDF. For
other formats, position falls back to chapter + sequence. The UI
displays whichever the source provides — never invents one.

---

## Smart Chapters are their own object

A Smart Chapter may span the end of source Chapter 3 and the start of
source Chapter 4. It is **not** "Chapter 3.5" or "Chapters 3-4."

Smart Chapters have:
- **their own titles**, generated by the LLM from content
- **their own numbering** (1, 2, 3...)
- **their own reading length** (no word limit)

The source mapping is a provenance concern, not a naming concern.
Smart Chapter titles are *about the argument*, not inherited from
source boundaries. This is more useful to the reader than inherited
titles would be.

---

## The source view is text-first

**v1 renders the stored parsed text with the target passage
highlighted** — not the raw PDF page, not a PDF viewer embedded in the
browser.

Rationale: in-browser PDF rendering requires `pdfjs-dist` (~500KB
bundle), canvas page rendering, scroll synchronization, and a class of
bugs unrelated to the core product. Users who click "Trace to source"
want to **verify the claim** — they do not want to see the original
typesetting.

Optional addition: a "View original file" button that opens the raw
uploaded document in the OS default viewer. Cheap, honest, and lets
users who genuinely want the original format get to it.

If v2 users demand in-app PDF rendering, revisit then. Do not build it
for v1.

---

## What this rules out

- Treating Original as a peer mode to Smart.
- Chapter-boundary-based synthesis (source chapters ≠ Smart Chapters).
- Synopsis generated from body text.
- Fake loading animations or `setTimeout`-driven progress.
- Provenance as a one-directional jump — must be a round-trip.
- Page numbers as a universal coordinate (only PDF has pages).
- Decorative provenance — citations without verification are worse
  than no citations.

## What this reaffirms

- **The two-representation invariant** (Original immutable, Smart
  traceable) is not a UI pattern. It is the product.
- **The moat** — every competitor sells compression; none sell
  traceability to position and passage, with per-sentence honesty
  about what is and isn't traced.
- **The market** — Japan and Europe. Data sovereignty, reading
  culture, and refusal of AI slop.

## Sequencing principle

**Synopsis before chapters.** The synopsis depends only on parsing
(preface + TOC + samples), not on any synthesis. Build it first, show
it in the UI as soon as it exists, then stream chapters in as they
complete. The user sees meaningful value in seconds; the full Smart
Chapter set arrives over the next minute.

---

## Lens is the product. Original is the proof.

Lens Reading is not a feature of the app — it is the app. The
reading experience is Lens-Reading-first. Original reading is the
ground truth you reach by clicking a specific line in Lens.

This reframes several earlier decisions:

1. **The Original | Lens toggle is not a peer switch.** Under this
   framing they are not peers. The reader defaults to Lens
   and offers a subtle "Source" or "Original" affordance — not a
   symmetric two-option control in the top bar.

2. **Default is always Lens** when the book has representations.
   No automatic per-chapter fallback to Original.

3. **Click-through is the primary path.** Clicking an inline citation marker
   (`[1]`, `[2]`) in Lens opens the source panel at that passage — the round-trip
   provenance pattern implemented and verified in the reader interface.

The early Phase 3.5 / 4.5 reader prototype (peer toggle, per-chapter mode
resolution) was permanently superseded by this framing, which was canonically
implemented before DunneLens's first public release.

---

*End of vision. Revision requires its own commit.*


