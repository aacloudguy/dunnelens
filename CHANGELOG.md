# Changelog

What changed for people who use DunneLens. Dates are release dates.

## 1.2.0 (2026-12-31)

The first public release of DunneLens, for macOS (Apple silicon and Intel), Windows and Linux. It is
based on Omnitome 1.1.2 (see [NOTICE.md](./NOTICE.md)). New since then:

### The Lens Reading
- No word limit. A chapter leaves out setup, filler and repetition, and keeps terms, lists, names and
  figures. What the original defines and a chapter misses is asked for once more, and what is still
  missing is shown.
- Every sentence links to the sentence of the original it is closest to, not only to its paragraph.
- Figures are checked against the original, tables included.
- Edit any passage, quote the original, see earlier versions, highlight and add notes.
- **Distilled version**, on request: the main points of a chapter or book as short facts, each leading
  back to its sentence.
- Lists of a book's key terms, abbreviations, names and references.

### Reading
- **Compare** shows the original beside or below the Lens Reading and follows it sentence by sentence.
- The original is one continuous text, in Research and in Compare.
- Read aloud with a natural voice made on your computer.
- Day, Night and Sepia, high contrast, larger text and less motion.

### Importing and exporting
- PDFs: whole paragraphs, columns, headings, tables, figures and rotated pages; formulas on request.
- EPUBs keep all their text, poems included, and are called by their own title.
- Export as Markdown, PDF or EPUB, or to a DunneNote notebook.

### Your computer
- Runs on Apple silicon, Intel Macs, Windows and Linux. API keys are in the system's keychain.
- The models can be kept on another disk.
- A language model on your own computer and DunneLens's reading models take turns on one graphics card.
- **Optional:** take turns with other programs, or with other computers that share a model server,
  through [DunneTurnstile](https://github.com/aacloudguy/dunneturnstile) 0.2 or later.

### Known limits
- The Windows installer is not signed yet, so Windows warns before running it.
- The Intel Mac version has been tested only under Rosetta on an Apple silicon Mac.
- On Linux the models run on the processor, also with an NVIDIA card.
