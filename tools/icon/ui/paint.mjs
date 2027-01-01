// Paints an icon's shapes (shapes.mjs) in one of the four looks and returns a standalone SVG.
//   day, night         the standard look: bas-relief (three-step fill, cast shadow, highlight, engraved lines)
//   day-hc, night-hc   high contrast: solid ink, one blue accent, detail lines cut out with a mask,
//                      so the ground shows through whatever it is
// The recipe is the DunneNote mock-up's approved "refined5" / "bold" styles (2026-12-21).

export const LOOKS = ['day', 'night', 'day-hc', 'night-hc'];

// A drafting palette (the owner, 2026-12-21: professional, not traditional): paper, slate, Prussian blue, brass, oxide red.
const TONES = { pale: '#F2F4F5', steel: '#93A8BA', navy: '#30506E', gold: '#B8995C', red: '#A6534B' };
const DEEP = '#0F1B29';
const INK = '#1F3448';
const HC = {
  'day-hc': { ink: '#12233D', accent: '#2B6BB8' },
  'night-hc': { ink: '#F2F4F8', accent: '#7FB2F0' },
};

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => {
  const y = rgb(b);
  return `#${rgb(a).map((v, i) => Math.round(v * (1 - t) + y[i] * t).toString(16).padStart(2, '0')).join('')}`;
};
const tone = (name) => {
  if (!TONES[name]) throw new Error(`unknown tone "${name}"`);
  return TONES[name];
};
const path = (d, attrs) =>
  `<path d="${d}" ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
const stroke = (d, color, w, extra = {}) => path(d, { fill: 'none', stroke: color, 'stroke-width': w, ...extra });

// The relief lights every shape by its form, from the top left (the owner's direction, 2026-12-21:
// sleek, and three-dimensional inside the icon, not only at its outline):
//   plate     a flat piece with bevelled edges (the default)
//   dome      a convex button, with a gloss
//   rim       a raised metal ring; put a dish or glass on top of it
//   dish      a sunken face: shaded where the rim overhangs it, lit at the far side
//   glass     a lens: deep at the lit side, bright where the light comes through
//   cyl       a cylinder; `axis` runs across it (default left to right)
//   page-l, page-r   the left and right page of an open book, falling into the gutter
// `inner` shapes sit on another shape: no outline, only a contact line and a stronger cast shadow.
// Lines are drawn as on a technical drawing: fine, square-ended, with sharp joins.
// At 16 px that line is under half a pixel, too faint for 3:1, so small icons use a heavier one: outlines
// carry class "e", and each file switches by itself with a media query, which inside an image measures the image.
const EDGE_W = 0.6;
export const SMALL_PX = 18;
export const SMALL_CSS = '.e{stroke-width:1}';
const DIAGONAL = 'x1=".12" y1="0" x2=".88" y2="1"';

function relief(shapes, night, id) {
  const defs = new Map();
  const url = (key) => `url(#${id}-${key})`;
  const stopTags = (stops) => stops.map(([at, c, o]) =>
    `<stop offset="${at}" stop-color="${c}"${o === undefined ? '' : ` stop-opacity="${o}"`}/>`).join('');
  const linear = (key, stops, axis = DIAGONAL) => {
    defs.set(key, `<linearGradient id="${id}-${key}" ${axis}>${stopTags(stops)}</linearGradient>`);
    return url(key);
  };
  const radial = (key, stops, at) => {
    defs.set(key, `<radialGradient id="${id}-${key}" ${at}>${stopTags(stops)}</radialGradient>`);
    return url(key);
  };
  const fill = (s, i) => {
    const c = tone(s.tone);
    const pale = s.tone === 'pale';
    const up = (t) => mix(c, '#FFFFFF', t);
    const down = (t) => mix(c, DEEP, pale ? t * 0.72 : t);
    const key = `f${i}`;
    switch (s.form) {
      case 'dome': return radial(key, [[0, up(0.6)], [0.38, up(0.16)], [0.68, down(0.22)], [0.92, down(0.62)], [1, down(0.42)]], 'cx=".5" cy=".5" r=".53" fx=".33" fy=".24"');
      case 'rim': return linear(key, [[0, up(0.85)], [0.3, up(0.3)], [0.55, down(0.2)], [0.85, down(0.66)], [1, down(0.4)]]);
      case 'dish': return linear(key, [[0, down(0.5)], [0.35, down(0.14)], [0.7, up(0.5)], [1, up(0.95)]]);
      case 'glass': return radial(key, [[0, up(0.92)], [0.35, up(0.4)], [0.7, down(0.18)], [1, down(0.6)]], 'cx=".62" cy=".66" r=".72"');
      case 'cyl': return linear(key, [[0, down(0.5)], [0.1, down(0.22)], [0.3, up(0.92)], [0.52, c], [0.84, down(0.56)], [1, down(0.3)]], s.axis ?? 'x1="0" y1="0" x2="1" y2="0"');
      case 'page-l': return linear(key, [[0, down(0.16)], [0.3, up(0.95)], [0.62, down(0.1)], [1, down(0.62)]], 'x1="0" y1="0" x2="1" y2="0"');
      case 'page-r': return linear(key, [[0, down(0.5)], [0.22, down(0.08)], [0.5, up(0.95)], [1, down(0.34)]], 'x1="0" y1="0" x2="1" y2="0"');
      case undefined: return linear(key, [[0, up(0.72)], [0.5, c], [1, down(0.52)]]);
      default: throw new Error(`unknown form "${s.form}"`);
    }
  };
  // The outline is lit too: lighter at the top left, deeper at the bottom right.
  const edge = (name) => {
    const c = tone(name);
    // On dark grounds an edge that meets the ground must stay lighter than it, the navy band included.
    if (night) {
      const e = { navy: '#ABC0D2', pale: '#CBD2D8', steel: '#B4C5D3', gold: '#D3B981', red: '#DB9790' }[name];
      return linear(`${name}-e`, [[0, mix(e, '#FFFFFF', 0.35)], [1, e]]);
    }
    // Pale shapes rely on their edge alone against a light page, so theirs is deeper.
    const [from, to] = name === 'pale' ? [0.85, 1] : [0.6, 0.9];
    return linear(`${name}-e`, [[0, mix(c, DEEP, from)], [1, mix(c, DEEP, to)]]);
  };
  const shadow = (d, { w, inner } = {}) => {
    const color = night ? '#000000' : '#0A162C';
    const steps = inner ? [[0.34, '.3 .45'], [0.24, '.65 .95']] : night ? [[0.34, '.35 .55'], [0.26, '.75 1.2']] : [[0.2, '.35 .55'], [0.13, '.75 1.2']];
    return steps.map(([o, by]) => (w
      ? stroke(d, color, w, { 'stroke-opacity': o, transform: `translate(${by})` })
      : path(d, { fill: color, 'fill-opacity': o, transform: `translate(${by})` }))).join('');
  };
  const LIT = 'x1="0" y1="0" x2="1" y2="1"';

  const out = shapes.map((s, i) => {
    if (s.role === 'shade') {
      return path(s.d, { fill: s.light ? '#FFFFFF' : DEEP, 'fill-opacity': s.o });
    }
    if (s.role === 'body' || s.role === 'accent') {
      defs.set(`c${i}`, `<clipPath id="${id}-c${i}"><path d="${s.d}"/></clipPath>`);
      const sunken = s.form === 'dish' || s.form === 'glass';
      const hi = linear('hl', [[0, '#FFFFFF', 1], [0.5, '#FFFFFF', 0]], LIT);
      const lo = linear(s.tone === 'pale' ? 'sp' : 'sh', [[0.45, DEEP, 0], [1, DEEP, s.tone === 'pale' ? 0.38 : 0.6]], LIT);
      const rimWork = sunken
        // The rim overhangs a sunken face: a shadow inside the top left, a lit lip at the bottom right.
        ? stroke(s.d, linear('in', [[0, DEEP, 0.75], [0.6, DEEP, 0]], LIT), 2.6, { transform: 'translate(.25 .35)' })
          + stroke(s.d, linear('lip', [[0.55, '#FFFFFF', 0], [1, '#FFFFFF', 0.85]], LIT), 0.9)
        : s.form === 'dome' ? ''
          : stroke(s.d, lo, 3.4) + stroke(s.d, hi, 1, { transform: 'translate(.35 .4)' });
      const outline = s.inner
        ? stroke(s.d, DEEP, 0.4, { 'stroke-opacity': night ? 0.6 : 0.5 })
        : stroke(s.d, edge(s.tone), EDGE_W, { class: 'e' });
      return (sunken ? '' : shadow(s.d, { inner: s.inner })) + path(s.d, { fill: fill(s, i) })
        + (rimWork ? `<g clip-path="${url(`c${i}`)}">${rimWork}</g>` : '') + outline;
    }
    if (s.role === 'detail') {
      const w = s.w ?? 0.95;
      const cap = s.round ? { 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } : {};
      const pale = s.light || (night && s.out);
      const ink = pale ? '#FAFBFB' : INK;
      // A raised mark casts a shadow; an engraved line has a lit lower lip.
      const under = s.raised
        ? { color: '#000000', 'stroke-opacity': 0.5, transform: 'translate(.35 .6)' }
        : { color: pale ? '#000000' : '#FFFFFF', 'stroke-opacity': pale ? 0.45 : 0.95, transform: 'translate(.1 .5)' };
      const { color, ...place } = under;
      return stroke(s.d, color, w, { ...place, ...cap }) + stroke(s.d, ink, w, cap);
    }
    const c = night && s.tone === 'navy' ? '#C0CFDD' : tone(s.tone);
    return shadow(s.d, { w: s.w }) + stroke(s.d, c, s.w)
      + stroke(s.d, '#FFFFFF', +(s.w * 0.32).toFixed(2), { 'stroke-opacity': 0.6, transform: 'translate(-.25 -.35)' });
  });
  return { defs: [...defs.values()].join(''), body: out.join('') };
}

function solid(all, { ink, accent }, id) {
  // Shading and shapes that only add depth have no place in the flat, solid look.
  const shapes = all.filter((s) => s.role !== 'shade' && !s.depth);
  const defs = [];
  const out = shapes.map((s, i) => {
    if (s.role === 'line') return stroke(s.d, ink, +(s.w * 1.2).toFixed(2));
    if (s.role === 'detail') return s.out ? stroke(s.d, ink, 1.8) : '';
    // Everything drawn later cuts a gap in this shape: a shape by its outline, a detail by its line.
    const cuts = shapes.slice(i + 1).flatMap((t) => {
      if (t.role === 'detail') return t.out ? [] : [stroke(t.d, '#000', Math.max(1.5, t.w ?? 0), t.round ? { 'stroke-linecap': 'round' } : {})];
      if (t.role === 'line') return [];
      return [path(t.d, { fill: '#000', stroke: '#000', 'stroke-width': 1.7, 'stroke-linejoin': 'round' })];
    });
    const color = s.role === 'accent' ? accent : ink;
    if (!cuts.length) return path(s.d, { fill: color });
    defs.push(`<mask id="${id}-m${i}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">`
      + `<path d="M0 0H24V24H0Z" fill="#FFF"/>${cuts.join('')}</mask>`);
    return path(s.d, { fill: color, mask: `url(#${id}-m${i})` });
  });
  return { defs: defs.join(''), body: out.join('') };
}

/** One icon in one look. Ids start with `dl-<Name>-<look>`, so no two files share one. */
export function paint(name, shapes, look) {
  const id = `dl-${name}-${look}`;
  const { defs, body } = look.endsWith('-hc') ? solid(shapes, HC[look], id) : relief(shapes, look === 'night', id);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke-linecap="butt" stroke-linejoin="miter">`
    + (look.endsWith('-hc') ? '' : `<style>@media (max-width:${SMALL_PX}px){${SMALL_CSS}}</style>`)
    + `${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>\n`;
}
