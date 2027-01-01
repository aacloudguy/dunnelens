import React from 'react';

interface BookCoverArtProps {
  bookId: string;
  contentType?: string;
}

/**
 * Generated book cover art (Phase 4, DunneCorp house style): a drawing plate in which something
 * technical overlaps something historical and architectural. Line-work only, in --cover-ink for the
 * architecture and --cover-accent (brand gold) for the technical drawing, over the cover gradient.
 * Each book gets a stable plate from a hash of its id. Decorative: hidden from assistive technology.
 *
 * Coordinates are a 100 x 140 plate; the architecture stands on a ground line at y = 128.
 */

/** Small deterministic PRNG (mulberry32), seeded from the book id. */
function rng(seedText: string): () => number {
  let a = 0;
  for (let i = 0; i < seedText.length; i++) a = (Math.imul(a, 31) + seedText.charCodeAt(i)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ROMAN: Array<[number, string]> = [[40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
function roman(n: number): string {
  let out = '';
  for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v; }
  return out;
}

const f = (n: number) => Number(n.toFixed(2));

/* ── Historical and architectural elevations (each returns its drawing and a focal point) ── */

type Elevation = { draw: React.ReactNode; focus: [number, number]; reach: number };

function romanArch(): Elevation {
  const voussoirs = Array.from({ length: 9 }, (_, i) => {
    const a = Math.PI - (i * Math.PI) / 8;
    return <line key={i} x1={f(50 + 14 * Math.cos(a))} y1={f(80 - 14 * Math.sin(a))} x2={f(50 + 21 * Math.cos(a))} y2={f(80 - 21 * Math.sin(a))} />;
  });
  return {
    focus: [50, 80],
    reach: 24,
    draw: (
      <>
        <path d="M22 128V80M29 128V80M71 128V80M78 128V80" />
        <path d="M29 80a21 21 0 0 1 42 0" />
        <path d="M36 80a14 14 0 0 1 28 0" />
        {voussoirs}
        <path d="M46 59h8l-1 7h-6z" />
        <path d="M16 54h68M16 50h68M18 50v-4h64v4" />
        <path d="M22 80h7M71 80h7" />
      </>
    ),
  };
}

function templeFront(): Elevation {
  const cols = [24, 38, 52, 66].map((x) => (
    <g key={x}>
      <path d={`M${x} 116V72M${x + 8} 116V72`} />
      <path d={`M${x - 1} 72h10M${x - 1} 116h10`} />
      <path d={`M${x + 2.7} 114V74M${x + 5.3} 114V74`} strokeDasharray="1 1.5" />
    </g>
  ));
  return {
    focus: [50, 52],
    reach: 26,
    draw: (
      <>
        <path d="M12 128h76M14 122h72v6M16 116h68v6" />
        {cols}
        <path d="M18 72h64v-8H18z" />
        <path d="M16 64L50 44l34 20z" />
        <path d="M24 61L50 47l26 14z" />
        <circle cx="50" cy="56" r="2.5" />
      </>
    ),
  };
}

function domeSection(): Elevation {
  const windows = [32, 46, 60].map((x) => <path key={x} d={`M${x} 118v-14a4 4 0 0 1 8 0v14`} />);
  return {
    focus: [50, 92],
    reach: 30,
    draw: (
      <>
        <path d="M20 128h60M24 128V92h52v36" />
        {windows}
        <path d="M22 92h56" />
        <path d="M24 92a26 26 0 0 1 52 0" />
        <path d="M28 92a22 22 0 0 1 44 0" strokeDasharray="1.5 1.5" />
        <path d="M50 66v-8M45 66h10v-6H45z" />
        <path d="M46 60a4 4 0 0 1 8 0M50 56v-4" />
        {[0.35, 0.6, 0.85].map((t, i) => (
          <path key={i} d={`M${f(50 - 26 * Math.cos(t * 1.6))} ${f(92 - 26 * Math.sin(t * 1.6))}L50 92`} strokeDasharray="0.8 2" />
        ))}
      </>
    ),
  };
}

function gothicWindow(): Elevation {
  const spokes = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    return <line key={i} x1="50" y1="70" x2={f(50 + 9 * Math.cos(a))} y2={f(70 + 9 * Math.sin(a))} />;
  });
  return {
    focus: [50, 70],
    reach: 22,
    draw: (
      <>
        <path d="M20 128V86A30 30 0 0 1 50 52A30 30 0 0 1 80 86V128" />
        <path d="M25 128V86A25 25 0 0 1 50 57A25 25 0 0 1 75 86V128" />
        <path d="M50 82V128" />
        <path d="M29 128V96a10.5 10.5 0 0 1 21 0M50 96a10.5 10.5 0 0 1 21 0V128" />
        <circle cx="50" cy="70" r="9" />
        <circle cx="50" cy="70" r="3" />
        {spokes}
        <path d="M16 128h68" />
      </>
    ),
  };
}

function viaduct(): Elevation {
  const piers = [4, 34, 64, 94].map((x) => <path key={x} d={`M${x} 128V82M${x + 6} 128V82`} />);
  const arches = [10, 40, 70].map((x) => <path key={x} d={`M${x} 104a12 12 0 0 1 24 0`} />);
  return {
    focus: [52, 104],
    reach: 26,
    draw: (
      <>
        <path d="M0 82h100M0 78h100" />
        {piers}
        {arches}
        <path d="M10 104v24M34 104v24M40 104v24M64 104v24M70 104v24M94 104v24" strokeDasharray="1 2" />
        <path d="M0 128h100" />
        {[12, 26, 42, 56, 72, 86].map((x) => <path key={x} d={`M${x} 82v-4`} />)}
      </>
    ),
  };
}

const ELEVATIONS = [romanArch, templeFront, domeSection, gothicWindow, viaduct];

/* ── Technical drawings (overlap the architecture) ── */

function gear(cx: number, cy: number, r: number, teeth: number): React.ReactNode {
  const pts: string[] = [];
  for (let i = 0; i < teeth * 2; i++) {
    const a0 = (i * Math.PI) / teeth;
    const a1 = ((i + 1) * Math.PI) / teeth;
    const rr = i % 2 === 0 ? r : r * 0.82;
    pts.push(`${f(cx + rr * Math.cos(a0))},${f(cy + rr * Math.sin(a0))}`, `${f(cx + rr * Math.cos(a1))},${f(cy + rr * Math.sin(a1))}`);
  }
  return (
    <>
      <polygon points={pts.join(' ')} />
      <circle cx={cx} cy={cy} r={f(r * 0.32)} />
      <circle cx={cx} cy={cy} r={f(r * 0.6)} strokeDasharray="1 1.5" />
      <path d={`M${f(cx - r - 3)} ${cy}h${f(2 * r + 6)}M${cx} ${f(cy - r - 3)}v${f(2 * r + 6)}`} strokeDasharray="3 1 0.6 1" />
    </>
  );
}

function protractor(cx: number, cy: number, r: number): React.ReactNode {
  const ticks = Array.from({ length: 19 }, (_, i) => {
    const a = Math.PI + (i * Math.PI) / 18;
    const len = i % 3 === 0 ? 3.5 : 1.8;
    return <line key={i} x1={f(cx + r * Math.cos(a))} y1={f(cy + r * Math.sin(a))} x2={f(cx + (r - len) * Math.cos(a))} y2={f(cy + (r - len) * Math.sin(a))} />;
  });
  return (
    <>
      <path d={`M${f(cx - r)} ${cy}a${r} ${r} 0 0 1 ${f(2 * r)} 0z`} />
      <path d={`M${f(cx - r * 0.55)} ${cy}a${f(r * 0.55)} ${f(r * 0.55)} 0 0 1 ${f(r * 1.1)} 0`} />
      {ticks}
      <path d={`M${cx} ${cy}L${f(cx + r * 0.9 * Math.cos(-0.9))} ${f(cy + r * 0.9 * Math.sin(-0.9))}`} />
      <circle cx={cx} cy={cy} r="1" />
    </>
  );
}

function circuit(x: number, y: number, next: () => number): React.ReactNode {
  const traces = Array.from({ length: 4 }, (_, i) => {
    const y0 = y + i * 7;
    const run = 14 + Math.round(next() * 18);
    const jog = Math.round(next() * 10) - 5;
    return (
      <g key={i}>
        <path d={`M${x} ${y0}h${run}l5 ${jog}h${12 + i * 3}`} />
        <circle cx={x} cy={y0} r="1.3" />
        <circle cx={f(x + run + 17 + i * 3)} cy={y0 + jog} r="1.3" />
      </g>
    );
  });
  return (
    <>
      {traces}
      <rect x={x + 8} y={y - 6} width="14" height="9" rx="1" />
      <path d={`M${x + 10} ${y - 6}v-2M${x + 14} ${y - 6}v-2M${x + 18} ${y - 6}v-2`} />
    </>
  );
}

export function BookCoverArt({ bookId, contentType }: BookCoverArtProps) {
  const next = rng(`${bookId}|${contentType || ''}`);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length) % list.length];

  const elevation = pick(ELEVATIONS)();
  const [fx, fy] = elevation.focus;
  const techKind = pick(['gear', 'protractor', 'circuit'] as const);
  // The technical drawing sits up and to one side, overlapping the building's upper part.
  const side = next() < 0.5 ? -1 : 1;
  const tx = f(50 + side * (14 + next() * 10));
  const ty = f(30 + next() * 22);
  const technical =
    techKind === 'gear'
      ? gear(tx, ty, 13 + next() * 7, 10 + Math.floor(next() * 6))
      : techKind === 'protractor'
        ? protractor(tx, ty + 10, 18 + next() * 6)
        : circuit(f(tx - 22), ty, next);
  const dimY = f(18 + next() * 8);
  const plate = roman(1 + Math.floor(next() * 39));
  const ratio = (0.5 + next() * 9.5).toFixed(1);
  // Mask ids must be unique per cover on the page.
  const maskId = `cover-mask-${bookId.replace(/[^A-Za-z0-9_-]/g, '')}`;

  return (
    <svg className="book-cover-art" viewBox="0 0 100 140" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      {/* The title sits in the middle band: the drawing fades there so the title stays clear. */}
      <defs>
        <linearGradient id={`${maskId}-g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="white" />
          <stop offset="0.22" stopColor="white" />
          <stop offset="0.36" stopColor="white" stopOpacity="0.33" />
          <stop offset="0.64" stopColor="white" stopOpacity="0.33" />
          <stop offset="0.8" stopColor="white" />
          <stop offset="1" stopColor="white" />
        </linearGradient>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="140">
          <rect width="100" height="140" fill={`url(#${maskId}-g)`} />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
      {/* Blueprint grid */}
      <g className="book-cover-grid" strokeWidth="0.15">
        {Array.from({ length: 9 }, (_, i) => <line key={`v${i}`} x1={(i + 1) * 10} y1="0" x2={(i + 1) * 10} y2="140" />)}
        {Array.from({ length: 13 }, (_, i) => <line key={`h${i}`} x1="0" y1={(i + 1) * 10} x2="100" y2={(i + 1) * 10} />)}
      </g>

      {/* Historical / architectural elevation */}
      <g className="book-cover-arch" fill="none" strokeWidth="0.55" strokeLinecap="round" strokeLinejoin="round">
        {elevation.draw}
      </g>

      {/* Technical drawing, construction lines and dimensions */}
      <g className="book-cover-tech" fill="none" strokeWidth="0.45" strokeLinecap="round" strokeLinejoin="round">
        {technical}
        <circle cx={fx} cy={fy} r={elevation.reach} strokeDasharray="2 1.5" />
        <path d={`M${fx - 3} ${fy}h6M${fx} ${fy - 3}v6`} />
        <path d={`M12 ${dimY}h76M12 ${dimY - 2}v4M88 ${dimY - 2}v4M12 ${dimY}l2.5 -1M12 ${dimY}l2.5 1M88 ${dimY}l-2.5 -1M88 ${dimY}l-2.5 1`} />
        <text x="50" y={dimY - 1.6} textAnchor="middle" className="book-cover-label">{ratio}</text>
        <path d="M4 7h5M6.5 4.5v5M91 7h5M93.5 4.5v5M4 133h5M6.5 130.5v5M91 133h5M93.5 130.5v5" />
      </g>
      </g>
      <text x="95" y="128" textAnchor="end" className="book-cover-label book-cover-plate">PL. {plate}</text>
    </svg>
  );
}
