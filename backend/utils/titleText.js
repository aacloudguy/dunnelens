'use strict';
/**
 * Chapter titles as plain text, for the exports' contents lists, page names and link tooltips.
 * CommonJS copy of frontend/src/lib/titleText.ts (plainMath, plainTitle); plainTitle reads the
 * leaves of frontend/src/lib/inlineLeaves.ts the same way, keeping only their shown text.
 * backend/tests/chapter_title_text_test.js runs both copies on the same cases. Keep them in step.
 */

const { findMathSpans, maskMath } = require('./mathSpans');
const { emphasisSpans } = require('./emphasis');

const SUPER = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', '°': '°', '′': '′',
};
const SUB = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎',
  a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ',
  s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ', 'β': 'ᵦ', 'γ': 'ᵧ', 'ρ': 'ᵨ', 'φ': 'ᵩ', 'χ': 'ᵪ',
};

const SYMBOLS = {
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
function argAt(s, i) {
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

function script(inner, map, sign) {
  const chars = [...inner];
  if (chars.length > 0 && chars.every((c) => map[c])) return chars.map((c) => map[c]).join('');
  return chars.length > 1 ? `${sign}(${inner})` : sign + inner;
}

/** Short LaTeX in ordinary characters: "L_2" is L₂. What has no plain form keeps its words. */
function plainMath(latex) {
  let out = '';
  let i = 0;
  while (i < latex.length) {
    const c = latex[i];
    if (c === '^' || c === '_') {
      let at = i + 1;
      while (latex[at] === ' ') at++;
      const [arg, next] = argAt(latex, at);
      out += script(plainMath(arg), c === '^' ? SUPER : SUB, c);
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
        out += `${plainMath(a)}/${plainMath(b)}`;
        i = n2;
      } else if (name === 'sqrt') {
        const [a, n1] = argAt(latex, i);
        const inner = plainMath(a);
        out += [...inner].length > 1 ? `√(${inner})` : `√${inner}`;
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

/** Mathematics in ordinary characters; \$ is a dollar sign, as the Reader shows it. */
function mathText(text) {
  let out = '';
  let last = 0;
  for (const sp of findMathSpans(text)) {
    out += text.slice(last, sp.start).replace(/\\\$/g, '$') + plainMath(sp.body);
    last = sp.end;
  }
  return out + text.slice(last).replace(/\\\$/g, '$');
}

/** Emphasis is found in the masked text, so a "*" inside a formula never opens it. */
function emphasisText(str, masked, from, to) {
  let out = '';
  let last = from;
  for (const sp of emphasisSpans(masked, from, to)) {
    out += mathText(str.slice(last, sp.start));
    out += sp.kind === 'code' ? str.slice(sp.start + 1, sp.end - 1) : emphasisText(str, masked, sp.start + sp.open, sp.end - sp.open);
    last = sp.end;
  }
  return out + mathText(str.slice(last, to));
}

function emphasis(text) {
  if (!text) return '';
  if (!/[*`~]/.test(text)) return mathText(text);
  return emphasisText(text, maskMath(text), 0, text.length);
}

const MD_LINK = /(!?)\[([^\]\n]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\s*\)/g;
const MD_LINK_STICKY = new RegExp(MD_LINK.source, 'y');

/** A link whose label is empty shows its target, if it is one the Reader would open. */
function webTarget(url) {
  if (/^mailto:\S+$/i.test(url)) return true;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    return /^https?:$/.test(new URL(url.trim()).protocol);
  } catch {
    return false;
  }
}

/** The whole title, without markup. A figure in a title keeps its description. */
function plainTitle(title) {
  const text = String(title ?? '');
  let out = '';
  if (!text.includes('](')) out = emphasis(text);
  else {
    let last = 0;
    for (const mm of maskMath(text).matchAll(MD_LINK)) {
      const at = mm.index;
      // Mathematics inside the link: the masked match gives the shape, the original the words.
      MD_LINK_STICKY.lastIndex = at;
      const m = MD_LINK_STICKY.exec(text);
      const whole = m && m[0].length === mm[0].length;
      const labelStart = at + mm[1].length + 1;
      const label = whole ? m[2] : text.slice(labelStart, labelStart + mm[2].length);
      const url = whole ? m[3] : mm[3];
      out += emphasis(text.slice(last, at));
      if (mm[1]) out += label.replace(/[*_`~]/g, '').trim();
      else out += emphasis(webTarget(url) ? label || url : label);
      last = at + mm[0].length;
    }
    out += emphasis(text.slice(last));
  }
  return out.replace(/\s+/g, ' ').trim();
}

module.exports = { plainMath, plainTitle };
