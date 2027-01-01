# Sentence links

Each sentence of the Lens Reading is linked to the sentence of the original it is closest to, so
that Compare can put the two level. This is finer than the source check's links, which go from a
sentence or a group of sentences to passages of about 200 words, and it never changes them.

Status: the links are found, stored and served, and Compare follows them. Bundles for tablets and
phones carry the ones that had been made when the book was sent.

## How a link is found

`backend/services/semantic/sentenceAnchors.js`, with the search model (BGE-M3) only:

1. The candidates are the sentences of every passage the chapter was planned from, and of any it
   links to: paragraphs, quotes, callouts and list items. Headings, tables, code and lines of a
   table of contents are left out.
2. Pieces the sentence splitter leaves at initials ("Thomas F." / "Gilman…") are joined first.
3. A candidate's score is its similarity, plus up to 0.15 for the telling words it shares (names,
   numbers, words that are rare in the chapter). One outside the sentence's linked passages must be
   0.05 better.
4. The best one is the link if it scores at least 0.70. Otherwise the sentence has none.

**Measured (2026-12-24)** on 6 books of an older library: fiction, essays, a policy book and a
standard. The cut-off was set by reading 196 sentences of 15 chapters. On 10 other chapters, 119 of
132 sentences got a link; of 40 of those read by hand, about 35 pointed to the right sentence and 5
to an endnote whose title resembles the sentence. Preferring the text to endnotes was tried and
dropped: it changed 2 links, both for the worse.

About half of the closest sentences were outside the linked passages. Those links dated from
2026-12-03, when a paragraph was scored against 5 passages only; "Check sources again" renews them.

Known limits: one source sentence per Lens sentence, though a sentence may draw on several; broad
sentences often get none; a Lens Reading in another language than its original shares no words with
it and gets fewer links.

## When

- In the source check, while the reading models have their turn (`_planSentences`), so it costs no
  extra swap on a computer whose graphics card is shared. A few seconds a chapter.
- "Check sources again" adds them to chapters checked before.
- `POST /api/smart-chapters/:id/sentence-links` starts it for a chapter without them and answers at
  once: `ready`, `running`, `none` (the chapter has no source links) or `failed` (the models did not
  answer; `{ "retry": true }` tries again).

If the models fail during a check, the source links are saved as usual and these are made later.

## Storage

`paragraph_attributions.anchors_json` (schema v10): `{ version, items }`, or null when they have not
been looked for. `GET …/provenance` gives each paragraph's `anchors` (the items, or null). An item:

| Field | Meaning |
|---|---|
| `sentence_start`, `sentence_end` | sentences of the Lens paragraph, as the Reader counts them |
| `chapter_id`, `block_id` | the block of the original |
| `unit` | the block id, or `<block id>/<item>` in a list |
| `start`, `end` | place in the unit's plain text, as highlights count it (`annotations/anchor.js`) |
| `score` | see above |

They move with their paragraph when the Lens Reading is edited, are dropped when the paragraph's
words change, and are kept in its history. Bump `ANCHOR_VERSION` when they must be made again (also
when the sentence splitter changes).

## In Compare

With Follow on, the two texts go sentence by sentence as soon as the chapter has one link; until then
(and on failure) they go passage by passage (`lib/compareFollow.ts`). Opening Compare has missing
links made (`hooks/useSentenceLinks.ts`).

Chapters checked before the links existed are also matched in the background
(`semantic/sentenceLinkCatchUp.js`): after the source checks left from an earlier session, one chapter
at a time, the book read last first. Before each chapter it looks whether an import, a compression, a
source check, a language model request or read aloud is going on, and waits if so. It uses the search
model only and writes `anchors_json` only. Two chapters in a row without an answer end it until the
next start; Compare still tries those chapters by itself. Setting `matchSentencesInBackground`, on by
default; turning it on starts a run.

- **The reading line** is the middle of the view. In the first and last half screen of the chapter it
  moves from the top and to the bottom, since those sentences cannot reach the middle. Side by side
  it is at the same height in both texts; above and below, at the same share of each.
- **Level:** the Lens sentence on the line and its source are both marked, and an arrow goes from one
  to the other. No good match: no mark and no arrow.
- **Which links count:** the heaviest run that never goes back in the original
  (`risingLinks`). A sentence whose source is out of that order does not move the original; the bar
  under it offers "Source is earlier" or "Source is later", and scrolling on returns.
- **Between sentences** the original moves up to 20 times as fast as the Lens Reading, and skips what
  is left. When the original leads, the Lens Reading waits there, and the bar says "No sentence
  linked here", or "Not linked from this chapter" in a passage with no link of either kind.
- **The ends:** while the original leads, it stops at the first and last passage of the stretch it is in
  (neighbouring chapters this Lens chapter draws on, `stretchesOf`), and the bar says to choose
  Previous or Next, which go to the next stretch or Lens chapter. With Follow off or paused it scrolls
  through the whole book. This also holds without sentence links.
  A wheel is stopped before it moves the text. A finger's glide cannot be, and iOS carries on with it
  after the position is put back, so the text shook: `stopGlide` in `ReaderRoute.tsx` ends the glide,
  and a swipe that starts at an end and goes past it is ignored.
- A passage with a sentence link is not marked as unlinked.

The scroll positions that belong together are one rising list (`buildSentenceTrack` in
`lib/compareSentences.ts`, pure and tested in `compare_layout_test.js`), so either text can lead.
`components/reader/useSentenceFollow.tsx` measures, marks and draws. The source's words are marked
with a CSS custom highlight (`::highlight(dl-source-sentence)`), which leaves the original's markup
alone; Safari before 17.2 has none, and shows the arrow only. `rangeInUnit` in
`lib/annotationRanges.ts` finds the words by counting characters that are not white space, because
verse keeps its lines on the page.
