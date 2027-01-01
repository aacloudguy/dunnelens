/**
 * LaTeX commands KaTeX does not know, written with ones it does. They come from the
 * unicode-math package, which books made with XeLaTeX or LuaLaTeX use (`\symbfit{\Sigma}` is a
 * bold italic sigma). Without these a formula shows the command's name in red.
 *
 * KaTeX's `\mathbf` leaves lowercase Greek thin, so the bold ones use `\boldsymbol`: a bold
 * letter often means something else (a vector, a matrix) than the thin one.
 */
const MACROS: Record<string, string> = {
  '\\symbf': '\\boldsymbol{#1}',
  '\\symbfit': '\\boldsymbol{#1}',
  '\\symbfup': '\\mathbf{#1}',
  '\\mathbfit': '\\boldsymbol{#1}',
  '\\symit': '\\mathit{#1}',
  '\\symup': '\\mathrm{#1}',
  '\\symrm': '\\mathrm{#1}',
  '\\mathup': '\\mathrm{#1}',
  '\\symnormal': '\\mathnormal{#1}',
  '\\symsf': '\\mathsf{#1}',
  '\\symsfup': '\\mathsf{#1}',
  '\\symsfit': '\\mathsfit{#1}',
  '\\symtt': '\\mathtt{#1}',
  '\\symbb': '\\mathbb{#1}',
  '\\symcal': '\\mathcal{#1}',
  '\\symscr': '\\mathscr{#1}',
  '\\symfrak': '\\mathfrak{#1}',
};

/** A new object each time: a formula with `\gdef` writes into the one KaTeX is given. */
export function mathMacros(): Record<string, string> {
  return { ...MACROS };
}
