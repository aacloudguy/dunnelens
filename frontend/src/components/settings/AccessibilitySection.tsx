import React from 'react';
import { Check, Eye, Info } from '@/components/ui/icons';
import { SettingsSection } from './SettingsSection';

/**
 * Settings → Accessibility (DunneFlow design rule 7: limits are documented, not apologised for).
 * What DunneLens guarantees, its known limits, and the keyboard map. Keep the shortcut list to
 * keys that have a handler in the code; the sources are noted next to each entry.
 */

const GUARANTEES: { title: string; body: string }[] = [
  {
    title: 'Contrast is checked by a test, for every look',
    body: 'An automated test measures Day, Night and Sepia: text 4.5:1, controls and the focus ring 3:1, and text 7:1 with Contrast set to More. A look that misses a bar fails the test suite.',
  },
  {
    title: 'Text size scales the whole window',
    body: 'Standard, Large and Larger (×1, ×1.15, ×1.3) resize text, controls and spacing together, under Appearance.',
  },
  {
    title: 'Reduce motion',
    body: 'Turns off animations and smooth scrolling. DunneLens also follows the reduce-motion setting of your system.',
  },
  {
    title: 'Everything is reachable by keyboard',
    body: 'Every control can be reached with Tab and used without a mouse. Focus is shown by a ring that never looks like selection. A "Skip to main content" link comes first.',
  },
  {
    title: 'Colour is never the only signal',
    body: 'Status, selection and errors always carry an icon, a word or a shape as well as a colour.',
  },
  {
    title: 'Lens Reading and original text are told apart in words',
    body: 'The Lens Reading is derived text. Its header carries the Lens Reading icon and label; the original text carries the source icon and "Original text". Sentences with no source paragraph are marked with a dotted underline and say so in the source preview.',
  },
];

const LIMITS: { title: string; body: string }[] = [
  {
    title: 'Mathematics',
    body: 'Formulas are drawn by KaTeX. Some screen readers read them poorly or skip them.',
  },
  {
    title: 'Sepia look',
    body: 'Sepia is a reading look, and the contrast rules allow it documented exceptions. It has none at present: every checked Sepia pair meets the same bars as Day and Night.',
  },
  {
    title: 'Generated book covers',
    body: 'Covers drawn for books without one are decorative. The title and author are always given as text as well.',
  },
];

interface Shortcut {
  keys: React.ReactNode;
  action: string;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const Kbd = ({ children }: { children: React.ReactNode }) => (
  <kbd className="inline-block min-w-[1.5rem] text-center font-mono text-micro font-semibold text-ink px-1.5 py-0.5 rounded border border-line-strong bg-subtle">
    {children}
  </kbd>
);

/** ⌘ X on macOS, Ctrl+X elsewhere (as the sidebar key above). */
const mod = (key: string) => (isMac ? `⌘ ${key}` : `Ctrl+${key}`);

const SHORTCUT_GROUPS: { title: string; items: Shortcut[] }[] = [
  {
    title: 'Everywhere',
    items: [
      // components/layout/Layout.tsx
      {
        keys: isMac ? <Kbd>⌘ \</Kbd> : <Kbd>Ctrl+\</Kbd>,
        action: 'Show or hide the sidebar',
      },
      // Layout.tsx, shared/Modal.tsx, reader/ProvenancePreview.tsx, reader/ChapterNav.tsx, book/ChapterSynthesisButton.tsx
      { keys: <Kbd>Escape</Kbd>, action: 'Close a dialog, popup, menu or the narrow-window sidebar' },
      { keys: <><Kbd>Tab</Kbd> <Kbd>Shift+Tab</Kbd></>, action: 'Move to the next or previous control' },
      // components/ui/Segmented.tsx
      { keys: <><Kbd>←</Kbd> <Kbd>→</Kbd> <Kbd>Home</Kbd> <Kbd>End</Kbd></>, action: 'Choose an option in a set of options, such as Theme or Text size' },
      // components/layout/Sidebar.tsx
      { keys: <><Kbd>←</Kbd> <Kbd>→</Kbd></>, action: 'Resize the sidebar, with its edge focused' },
      { keys: <Kbd>Enter</Kbd>, action: 'Hide the sidebar, with its edge focused' },
    ],
  },
  {
    title: 'Reading',
    items: [
      // routes/ReaderRoute.tsx (outside text fields)
      { keys: <><Kbd>←</Kbd> <Kbd>→</Kbd></>, action: 'Previous or next chapter in the Reader (not while a dialog, popup or menu is open)' },
      // ui/Menu.tsx, reader/ChapterPicker.tsx
      { keys: <><Kbd>↑</Kbd> <Kbd>↓</Kbd> <Kbd>Home</Kbd> <Kbd>End</Kbd> <Kbd>Enter</Kbd></>, action: 'Move through a menu or the chapter picker and choose' },
      // ui/Menu.tsx
      { keys: <span className="text-caption text-ink-muted">A letter</span>, action: 'In a menu, jump to the item that starts with it' },
      // reader/ChapterPicker.tsx
      { keys: <><Kbd>0</Kbd>–<Kbd>9</Kbd></>, action: 'In the chapter picker, move to the chapter with that number (Enter opens it)' },
      // reader/ComparePane.tsx
      { keys: <Kbd>Escape</Kbd>, action: 'Close the original text opened with Compare' },
      { keys: <><Kbd>←</Kbd> <Kbd>→</Kbd> <Kbd>↑</Kbd> <Kbd>↓</Kbd></>, action: 'Resize the original text, with its divider focused (Enter hides the Lens Reading)' },
      // hooks/useFullscreen.ts (Reader)
      { keys: <Kbd>F11</Kbd>, action: 'Full screen on or off' },
      // reader/useLensAnnotator.tsx
      { keys: <Kbd>Shift+arrows</Kbd>, action: 'Select words, which opens the Highlight card' },
      // reader/SelectionPopover.tsx
      { keys: <Kbd>{mod('Enter')}</Kbd>, action: 'Save a note' },
    ],
  },
  {
    title: 'Read aloud (in the Reader, outside buttons and text fields)',
    items: [
      // reader/ReaderView.tsx (isOwnKeyTarget)
      { keys: <Kbd>Space</Kbd>, action: 'Start reading aloud (from the marked sentence, if there is one), or pause (outside a button, text field, dialog or menu)' },
      { keys: <><Kbd>[</Kbd> <Kbd>]</Kbd></>, action: 'Previous or next sentence, while the player is showing' },
      // reader/ReaderView.tsx (chapter title)
      { keys: <Kbd>Enter</Kbd>, action: 'On the chapter title: read from the title' },
    ],
  },
  {
    title: 'Editing a chapter',
    items: [
      // reader/LensEditor.tsx
      { keys: <Kbd>Enter</Kbd>, action: 'Open the focused passage for editing' },
      { keys: <Kbd>{mod('Enter')}</Kbd>, action: 'Finish the passage' },
      { keys: <Kbd>{mod('X')}</Kbd>, action: 'Cut the passage' },
      { keys: <Kbd>{mod('V')}</Kbd>, action: 'Paste a cut passage below' },
      { keys: <Kbd>Escape</Kbd>, action: 'Stop editing the passage, or cancel a drag' },
    ],
  },
];

function ItemList({ items, icon: Icon }: { items: { title: string; body: string }[]; icon: typeof Check }) {
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item.title} className="flex items-start gap-2.5">
          <Icon className="w-4 h-4 mt-1 shrink-0 text-ink-muted" />
          <div className="min-w-0">
            <p className="text-ui font-semibold text-ink">{item.title}</p>
            <p className="text-caption text-ink-muted mt-0.5">{item.body}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AccessibilitySection({ id = 'accessibility' }: { id?: string }) {
  return (
    <SettingsSection
      id={id}
      icon={Eye}
      title="Accessibility"
      description="What DunneLens guarantees, what it does not yet do, and the keys it answers to."
    >
      <div className="py-4 space-y-3">
        <h3 className="text-ui font-bold text-ink">What DunneLens guarantees</h3>
        <ItemList items={GUARANTEES} icon={Check} />
      </div>

      <div className="py-4 space-y-3">
        <h3 className="text-ui font-bold text-ink">Known limits</h3>
        <ItemList items={LIMITS} icon={Info} />
      </div>

      <div className="pt-4 space-y-4">
        <h3 className="text-ui font-bold text-ink">Keyboard</h3>
        {SHORTCUT_GROUPS.map((group) => (
          <div key={group.title} className="space-y-1.5">
            <h4 className="text-caption font-semibold text-ink-muted">{group.title}</h4>
            <dl className="divide-y divide-line rounded-md border border-line">
              {group.items.map((s) => (
                <div key={s.action} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:gap-4">
                  <dt className="sm:w-48 shrink-0 flex flex-wrap items-center gap-1">{s.keys}</dt>
                  <dd className="text-ui-sm text-ink">{s.action}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </SettingsSection>
  );
}
