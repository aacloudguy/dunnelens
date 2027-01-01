import typography from '@tailwindcss/typography';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'rgb(var(--bg) / <alpha-value>)',
        surface: 'rgb(var(--surface) / var(--surface-alpha, 1))',
        card: 'rgb(var(--surface) / var(--surface-alpha, 1))',
        panel: 'rgb(var(--panel) / var(--panel-alpha, 1))',
        subtle: 'rgb(var(--subtle) / var(--subtle-alpha, 1))',
        line: 'rgb(var(--line) / <alpha-value>)',
        'line-strong': 'rgb(var(--line-strong) / <alpha-value>)',
        ink: 'rgb(var(--ink) / <alpha-value>)',
        'ink-muted': 'rgb(var(--ink-muted) / <alpha-value>)',
        'ink-light': 'rgb(var(--ink-light) / <alpha-value>)',
        // Aliases screens used before they were defined: faint text is ink-light, paper is the app background.
        'ink-faint': 'rgb(var(--ink-light) / <alpha-value>)',
        paper: 'rgb(var(--bg) / <alpha-value>)',
        brand: 'rgb(var(--brand) / <alpha-value>)',
        accent: 'rgb(var(--accent) / <alpha-value>)',
        'accent-ink': 'rgb(var(--accent-ink) / <alpha-value>)',
        'accent-wash': 'rgb(var(--accent-wash) / var(--accent-wash-alpha, 1))',
        'select-wash': 'rgb(var(--select-wash) / <alpha-value>)',
        'cover-ink': 'rgb(var(--cover-ink) / <alpha-value>)',
        'cover-scrim': 'rgb(var(--cover-scrim) / <alpha-value>)',
        // A pale area that is not a selection (a tool bar, a drop target): stays pale in high contrast.
        tint: 'rgb(var(--tint) / <alpha-value>)',
        'select-bar': 'rgb(var(--select-bar) / <alpha-value>)',
        'select-ink': 'rgb(var(--select-ink) / <alpha-value>)',
        ok: 'rgb(var(--ok) / <alpha-value>)',
        warn: 'rgb(var(--warn) / <alpha-value>)',
        err: 'rgb(var(--err) / <alpha-value>)',
        'on-brand': 'rgb(var(--on-brand) / <alpha-value>)',
        'on-accent': 'rgb(var(--on-accent) / <alpha-value>)',
        'on-status': 'rgb(var(--on-status) / <alpha-value>)',
        'chip-bg': 'rgb(var(--chip-bg) / <alpha-value>)',
        'chip-ink': 'rgb(var(--chip-ink) / <alpha-value>)',
        focus: 'rgb(var(--focus) / <alpha-value>)',
      },
      // emir type scale (emir-tokens.json "type.scalePx"), in rem so the
      // Appearance text-size steps (x1 / x1.15 / x1.3 on :root) scale everything.
      fontSize: {
        display: ['3.125rem', { lineHeight: '1.15' }],
        h1: ['2.25rem', { lineHeight: '1.15' }],
        h2: ['1.625rem', { lineHeight: '1.15' }],
        h3: ['1.25rem', { lineHeight: '1.2' }],
        h4: ['1.0625rem', { lineHeight: '1.3' }],
        body: ['1rem', { lineHeight: '1.5' }],
        ui: ['0.9375rem', { lineHeight: '1.4' }],
        'ui-sm': ['0.875rem', { lineHeight: '1.4' }],
        caption: ['0.8125rem', { lineHeight: '1.35' }],
        // Smallest text (badges, meta lines). Was used before it was defined.
        micro: ['0.75rem', { lineHeight: '1.3' }],
      },
      fontFamily: {
        ui: ['var(--font-ui)'],
        head: ['var(--font-head)'],
        display: ['var(--font-head)'],
        reading: ['var(--font-reading)'],
        title: ['var(--font-title)'],
        mono: ['var(--font-mono)'],
      },
      borderRadius: {
        control: '14px',
        tile: '18px',
        card: '18px',
        pill: '999px',
        checkbox: '7px',
      },
      boxShadow: {
        raised: 'inset 0 1px 0 var(--btn-steel-rim), 0 0 0 var(--bw) var(--btn-steel-line), 0 4px 0 var(--edge), 0 12px 20px var(--drop)',
        'raised-main': 'inset 0 1px 0 var(--btn-main-rim), 0 4px 0 var(--btn-main-edge), 0 12px 20px var(--drop)',
        pressed: 'inset 0 1px 0 var(--btn-steel-rim), 0 0 0 var(--bw) var(--btn-steel-line), 0 1px 0 var(--edge), 0 3px 6px var(--drop)',
        'pressed-main': 'inset 0 1px 0 var(--btn-main-rim), 0 1px 0 var(--btn-main-edge), 0 3px 6px var(--drop)',
        tile: 'inset 0 1px 0 var(--rim), 0 0 0 var(--bw) var(--tile-line), 0 3px 0 var(--edge), 0 14px 24px var(--drop)',
        well: 'inset 0 3px 6px var(--well-in)',
      },
      // emir space scale: 4 8 12 16 20 24 32 48 64 px, named by step.
      spacing: {
        'e1': '4px', 'e2': '8px', 'e3': '12px', 'e4': '16px', 'e5': '20px',
        'e6': '24px', 'e7': '32px', 'e8': '48px', 'e9': '64px',
      },
      transitionDuration: { fast: '120ms', base: '200ms', slow: '320ms' },
      maxWidth: { content: '1120px', reading: '760px' },
      keyframes: {
        'page-turn': {
          '0%': { transform: 'rotateY(0deg)', opacity: '1' },
          '50%': { transform: 'rotateY(-8deg)', opacity: '0.7' },
          '100%': { transform: 'rotateY(0deg)', opacity: '1' },
        },
        'chapter-card-in': {
          '0%': { transform: 'translateY(8px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        'chunk-gather': {
          '0%': { transform: 'scale(0.8) translate(var(--tw-translate-x, 0), var(--tw-translate-y, 0))', opacity: '0' },
          '100%': { transform: 'scale(1) translate(0, 0)', opacity: '1' },
        },
        'tag-fade-in': {
          '0%': { transform: 'scale(0.9)', opacity: '0' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        'pulse-dot-glow': {
          '0%, 100%': { boxShadow: '0 0 0 0 rgb(var(--brand) / 0.4)' },
          '50%': { boxShadow: '0 0 0 6px rgb(var(--brand) / 0)' },
        },
        'line-stream': {
          '0%': { width: '0%', opacity: '0' },
          '100%': { width: '100%', opacity: '1' },
        },
        'check-cascade': {
          '0%': { transform: 'scale(0.6)', opacity: '0' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        'button-glow': {
          '0%': { boxShadow: '0 0 0 0 rgb(var(--brand) / 0.5)' },
          '100%': { boxShadow: '0 0 0 8px rgb(var(--brand) / 0)' },
        },
      },
      animation: {
        'page-turn': 'page-turn 1.8s ease-in-out infinite',
        'chapter-card-in': 'chapter-card-in 0.4s ease-out forwards',
        'chunk-gather': 'chunk-gather 0.5s ease-out forwards',
        'tag-fade-in': 'tag-fade-in 0.3s ease-out forwards',
        'pulse-dot-glow': 'pulse-dot-glow 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'line-stream': 'line-stream 0.5s ease-out forwards',
        'check-cascade': 'check-cascade 0.3s ease-out forwards',
        'button-glow': 'button-glow 0.6s ease-out forwards',
      },
    },
  },
  plugins: [typography],
};