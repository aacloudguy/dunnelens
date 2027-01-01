/**
 * A chapter title as plain text, for places that cannot show markup: <option>, tooltips, labels,
 * the chapter filter and read aloud. Titles are stored as imported, so they may hold inline
 * Markdown and mathematics: "The Ghosts of the *Halcyon*", "Ridge ($L_2$)". Where markup can be
 * shown, use components/shared/TitleText.tsx, which reads the same leaves.
 * Plain TypeScript only (no enums or parameter properties): backend tests load it in Node.
 */
import { inlineLeaves } from './inlineLeaves.ts';

const SUPER: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', '°': '°', '′': '′',
};
const SUB: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ',
  s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ', 'β': 'ᵦ', 'γ': 'ᵧ', 'ρ': 'ᵨ', 'φ': 'ᵩ', 'χ': 'ᵪ',
};

const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ',
  sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', pm: '±', div: '÷', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', sim: '∼', equiv: '≡', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒',
  infty: '∞', in: '∈', partial: '∂', nabla: '∇', sum: '∑', prod: '∏', int: '∫', circ: '°', degree: '°',
  prime: '′', ldots: '…', dots: '…', cdots: '…', ell: 'ℓ', quad: ' ', qquad: ' ',
};

/** The braced group or single token that starts at i: [its text, the index after it]. */
function argAt(s: string, i: number): [string, number] {
  if (s[i] === '{') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '{') depth++;
      else if (s[j] === '}' && --depth === 0) return [s.slice(i + 1, j), j + 1];
    }
    return [s.slice(i + 1), s.length];
  }
  const cmd = /^\\(?:[a-zA-Z]+|.)/.exec(s.slice(i));
  if (cmd) return [cmd[0], i + cmd[0].length];
  return [s.slice(i, i + 1), i + 1];
}

function script(inner: string, map: Record<string, string>, sign: string): string {
  const chars = [...inner];
  if (chars.length > 0 && chars.every((c) => map[c])) return chars.map((c) => map[c]).join('');
  return chars.length > 1 ? `${sign}(${inner})` : sign + inner;
}

const BIG_OPS: Record<string, string> = { sum: 'the sum', prod: 'the product', int: 'the integral' };
const ACCENTS = /^(hat|bar|tilde|vec|dot|ddot)$/;
/** Read aloud only: commands whose sign the voice cannot say (the titles keep ⊕ and the rest). */
const SPOKEN_COMMANDS: Record<string, string> = {
  oplus: 'xor', otimes: 'times', bmod: 'modulo', mod: 'modulo', land: 'and', lor: 'or', neg: 'not',
  forall: 'for all', exists: 'there exists', cup: 'union', cap: 'intersect', subset: 'is a subset of',
  subseteq: 'is a subset of', emptyset: 'the empty set', mid: 'divides', notin: 'is not in',
};

/** The limits written after \sum, \prod or \int from i: [lower, upper, the index after them]. */
function limitsAt(s: string, i: number): [string, string, number] {
  let lo = '';
  let hi = '';
  for (;;) {
    let at = i;
    while (s[at] === ' ') at++;
    if (s[at] !== '_' && s[at] !== '^') return [lo, hi, i];
    let from = at + 1;
    while (s[from] === ' ') from++;
    const [arg, next] = argAt(s, from);
    if (s[at] === '_') lo = plainMath(arg, true);
    else hi = plainMath(arg, true);
    i = next;
  }
}

/**
 * Short LaTeX in ordinary characters: "L_2" is L₂. What has no plain form keeps its words.
 * `spoken` (read aloud, spokenMath): powers, fractions, limits and accents as words instead.
 */
export function plainMath(latex: string, spoken = false): string {
  let out = '';
  let i = 0;
  while (i < latex.length) {
    const c = latex[i];
    if (c === '^' || c === '_') {
      let at = i + 1;
      while (latex[at] === ' ') at++;
      const [arg, next] = argAt(latex, at);
      if (!spoken) out += script(plainMath(arg), c === '^' ? SUPER : SUB, c);
      else {
        const inner = plainMath(arg, true);
        if (c === '_') out += /^\d+$/.test(inner) ? inner : ` ${inner} `; // L2, but "y i"
        else out += inner === '2' ? ' squared ' : inner === '3' ? ' cubed ' : ` to the power ${inner} `;
      }
      i = next;
    } else if (c === '\\') {
      const name = /^[a-zA-Z]+/.exec(latex.slice(i + 1))?.[0];
      if (!name) {
        const next = latex[i + 1] ?? '';
        out += /[%$&#_{}]/.test(next) ? next : next === '!' ? '' : ' '; // \% is a sign, \, a space
        i += 2;
        continue;
      }
      i += 1 + name.length;
      // The space after a name stays ("\log n" is "log n"), except before its argument.
      const past = latex.slice(i).search(/[^ ]/);
      if (past > 0 && (latex[i + past] === '{' || /^([dt]?frac|sqrt|left|right)$/.test(name))) i += past;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const [a, n1] = argAt(latex, i);
        const [b, n2] = argAt(latex, n1);
        if (!spoken) out += `${plainMath(a)}/${plainMath(b)}`;
        else {
          const top = plainMath(a, true);
          out += ` ${top} ${/[\s+\-−±=]/.test(top) ? 'all over' : 'over'} ${plainMath(b, true)} `;
        }
        i = n2;
      } else if (name === 'sqrt') {
        const [a, n1] = argAt(latex, i);
        const inner = plainMath(a, spoken);
        out += [...inner].length > 1 ? `√(${inner})` : `√${inner}`;
        i = n1;
      } else if (spoken && BIG_OPS[name] && /^ *[_^]/.test(latex.slice(i))) {
        const [lo, hi, next] = limitsAt(latex, i);
        out += ` ${BIG_OPS[name]}${lo ? ` from ${lo}` : ''}${hi ? ` to ${hi}` : ''} of `;
        i = next;
      } else if (spoken && name === 'pmod') {
        const [a, n1] = argAt(latex, i);
        out += ` modulo ${plainMath(a, true)} `;
        i = n1;
      } else if (spoken && SPOKEN_COMMANDS[name]) {
        out += ` ${SPOKEN_COMMANDS[name]} `;
      } else if (spoken && ACCENTS.test(name) && latex[i] === '{') {
        const [a, n1] = argAt(latex, i);
        out += ` ${plainMath(a, true)} ${name} `;
        i = n1;
      } else if (SYMBOLS[name]) out += SYMBOLS[name];
      else if (name === 'left' || name === 'right') continue;
      else if (latex[i] !== '{') out += name; // \log, \max: the word itself
      // else \text{…}, \mathrm{…}, \hat{…}: the group that follows is read on its own
    } else {
      if (c !== '{' && c !== '}') out += c === '~' ? ' ' : c;
      i++;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** The whole title, without markup. A figure in a title keeps its description. */
export function plainTitle(title: string | null | undefined): string {
  return inlineLeaves(title)
    .map((l) => (l.kind === 'math' ? plainMath(l.text) : l.text))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

const GREEK_NAMES = new Map(
  Object.entries(SYMBOLS).filter(([name, c]) => /[α-ωΑ-Ω]/.test(c) && !name.startsWith('var')).map(([name, c]) => [c, name.toLowerCase()]),
);

/** Signs the voice skips or misreads, as words. "-" in a formula is always minus. */
const SPOKEN_SIGNS: Record<string, string> = {
  '=': 'equals', '≠': 'is not equal to', '≈': 'is approximately', '≡': 'is equivalent to', '∼': 'is similar to',
  '<': 'is less than', '>': 'is greater than', '≤': 'is less than or equal to', '≥': 'is greater than or equal to',
  '+': 'plus', '-': 'minus', '−': 'minus', '±': 'plus or minus', '×': 'times', '·': 'times', '*': 'times',
  '÷': 'divided by', '/': 'over', '√': 'the square root of', '∞': 'infinity', '∑': 'the sum of',
  '∏': 'the product of', '∫': 'the integral of', '∂': 'partial', '∇': 'nabla', '∈': 'in',
  '→': 'to', '⇒': 'implies', '←': 'from', '′': 'prime', '°': 'degrees', '|': ' ', '{': ' ', '}': ' ',
};
const SIGN_RE = new RegExp(`[${Object.keys(SPOKEN_SIGNS).map((c) => (c === '-' ? '\\-' : '*+|/{}'.includes(c) ? `\\${c}` : c)).join('')}]`, 'g');

/** One formula as words: "x^2 + y_1 = \\beta" is "x squared plus y1 equals beta". */
export function spokenMath(latex: string): string {
  const cleaned = latex.replace(/\\(?:begin|end)\{[^}]*\}/g, ' ').replace(/(^|[^\\])&/g, '$1 ');
  return plainMath(cleaned, true)
    .replace(/²/g, ' squared ')
    .replace(/³/g, ' cubed ')
    .normalize('NFKC') // a ₂ or ᵦ already in the formula is 2 or β
    .replace(/[α-ωΑ-Ω]/g, (c) => ` ${GREEK_NAMES.get(c) ?? c} `)
    .replace(SIGN_RE, (c) => ` ${SPOKEN_SIGNS[c]} `)
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .trim();
}

/**
 * Text for read aloud (titles and the Reader's sentences): what the page shows, without markup.
 * Link labels stay and addresses go; formulas are words, short or long, since nothing on the page
 * is skipped ("$F_\\beta$" is "F beta", "$R^2$" "R squared"). Ordinary prose is unchanged.
 */
export function spokenText(text: string | null | undefined): string {
  return inlineLeaves(text)
    .map((l) => (l.kind === 'math' ? `\u0001${spokenMath(l.text)}\u0001` : l.text))
    .join('')
    // The space a formula needs, unless the page puts a sign or word right beside it.
    .replace(/\u0001(?=[,.;:!?)\]]|$)|(?<=^|[([])\u0001/g, '')
    .replace(/\u0001/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The title for read aloud. */
export const spokenTitle = spokenText;
