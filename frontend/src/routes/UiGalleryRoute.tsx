import { useState } from 'react';
import { BookOpen, Download, Moon, MoreHorizontal, Share, Plus, Settings, Sun, Trash2, Coffee, Search, Icon, ICON_NAMES, LensReading, Research, Ratio } from '@/components/ui/icons';
import { Badge, Button, Card, Field, IconButton, Input, ListRow, Menu, Rail, Segmented, Select, Switch, Textarea, Tile } from '../components/ui';
import { useThemeStore } from '../store/useThemeStore';
import type { ContrastPreference, ThemePreference } from '../types/domain';

/** Dev-only gallery of the UI primitives in the current theme (route /dev/ui, not in release builds). */
export default function UiGalleryRoute() {
  const { preference, setTheme, contrast, setContrast } = useThemeStore();
  const [sw, setSw] = useState(true);
  const [sw2, setSw2] = useState(false);
  const [mode, setMode] = useState<'original' | 'lens' | 'split'>('lens');
  const [picked, setPicked] = useState(1);
  const [menuPick, setMenuPick] = useState('');
  const [menuChecked, setMenuChecked] = useState(false);
  const [row, setRow] = useState(0);
  const [railOpen, setRailOpen] = useState(false);

  return (
    <div className="space-y-8 pb-16">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-h2 font-head font-extrabold">UI primitives</h1>
        <div className="flex flex-wrap gap-3">
          <Segmented<ThemePreference>
            label="Theme"
            value={preference}
            onChange={setTheme}
            options={[
              { value: 'system', label: 'System' },
              { value: 'day', label: 'Day', icon: Sun },
              { value: 'night', label: 'Night', icon: Moon },
              { value: 'sepia', label: 'Sepia', icon: Coffee },
            ]}
          />
          <Segmented<ContrastPreference>
            label="Contrast"
            value={contrast}
            onChange={setContrast}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'standard', label: 'Standard' },
              { value: 'more', label: 'More' },
            ]}
          />
        </div>
      </header>

      <Card as="section" aria-labelledby="g-buttons">
        <h2 id="g-buttons" className="text-h4 font-head font-bold mb-4">Buttons</h2>
        <div className="flex flex-wrap items-center gap-4 mb-4">
          <Button variant="main" icon={Plus}>Add book</Button>
          <Button variant="outline" icon={Download}>Export</Button>
          <Button variant="quiet">Cancel</Button>
          <Button variant="danger" icon={Trash2}>Delete</Button>
          <Button variant="main" loading>Saving</Button>
          <Button variant="outline" disabled>Disabled</Button>
          <Button variant="outline" pressed>Pressed</Button>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Button variant="main" size="sm">Small</Button>
          <Button variant="main" size="md">Medium</Button>
          <Button variant="main" size="lg">Large</Button>
          <IconButton icon={Settings} label="Settings" />
          <IconButton icon={Search} label="Search" variant="outline" />
          <IconButton icon={BookOpen} label="Open" variant="main" size="lg" />
          <IconButton icon={Trash2} label="Delete" variant="outline" size="sm" />
        </div>
        <div className="flex flex-wrap items-center gap-4 mt-4">
          <Menu
            label="Share and export"
            icon={Share}
            variant="outline"
            align="start"
            items={[
              { label: 'Send to tablet or phone…', onSelect: () => setMenuPick('Send') },
              { label: 'Export to DunneNote', onSelect: () => setMenuPick('DunneNote') },
              { label: 'Export Lens Reading…', hint: 'Markdown, PDF or EPUB', onSelect: () => setMenuPick('Export') },
            ]}
          />
          <Menu
            label="More"
            items={[
              { kind: 'check', label: 'Mark as read', checked: menuChecked, onSelect: () => setMenuChecked((v) => !v) },
              { label: 'Compress again…', onSelect: () => setMenuPick('Compress') },
              { label: 'Edit', disabled: true, hint: 'Not on this device', onSelect: () => setMenuPick('Edit') },
              { kind: 'separator' },
              { label: 'Delete…', icon: Trash2, danger: true, onSelect: () => setMenuPick('Delete') },
            ]}
          />
          <Menu label="More for this book" iconOnly icon={MoreHorizontal} items={[{ label: 'Move to folder…', onSelect: () => setMenuPick('Folder') }]} />
          <span className="text-caption text-ink-muted" role="status">{menuPick ? `Chose: ${menuPick}` : 'Menus: Enter, arrows, a letter, Escape'}</span>
        </div>
      </Card>

      <Card as="section" aria-labelledby="g-fields">
        <h2 id="g-fields" className="text-h4 font-head font-bold mb-4">Fields</h2>
        <div className="grid gap-5 md:grid-cols-2">
          <Field label="Title" hint="As it appears on the cover.">
            <Input placeholder="Les Misérables" />
          </Field>
          <Field label="API base URL" error="Enter a URL that starts with http:// or https://">
            <Input defaultValue="localhost:11434" />
          </Field>
          <Field label="Model">
            <Select defaultValue="b">
              <option value="a">llama3.1:8b</option>
              <option value="b">qwen2.5:14b</option>
            </Select>
          </Field>
          <Field label="Disabled">
            <Input disabled defaultValue="Read only" />
          </Field>
          <Field label="Notes" className="md:col-span-2">
            <Textarea placeholder="Anything to remember about this book…" />
          </Field>
        </div>
      </Card>

      <Card as="section" aria-labelledby="g-choice">
        <h2 id="g-choice" className="text-h4 font-head font-bold mb-4">Switches and segmented</h2>
        <div className="flex flex-col gap-4">
          <Switch checked={sw} onCheckedChange={setSw} label="Play interface sounds" />
          <Switch checked={sw2} onCheckedChange={setSw2} label="Reduce motion" />
          <Switch checked={false} onCheckedChange={() => {}} label="Disabled" disabled />
          <Segmented
            label="Reading mode"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'original', label: 'Original' },
              { value: 'lens', label: 'Lens Reading' },
              { value: 'split', label: 'Side by side', disabled: true },
            ]}
          />
        </div>
      </Card>

      <section aria-labelledby="g-tiles">
        <h2 id="g-tiles" className="text-h4 font-head font-bold mb-4">Tiles and badges</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {['Library', 'Research', 'Import'].map((t, i) => (
            <Tile key={t} selected={picked === i} onClick={() => setPicked(i)}>
              <span className="font-head font-bold text-h4">{t}</span>
              <span className="text-ui-sm text-ink-muted mt-1">Tile {i + 1}, selectable</span>
            </Tile>
          ))}
        </div>
        <div className="flex flex-wrap gap-3 mt-5">
          <Badge>Draft</Badge>
          <Badge tone="info">Novel</Badge>
          <Badge tone="ok">Synthesized</Badge>
          <Badge tone="warn">Queued</Badge>
          <Badge tone="err">Failed</Badge>
        </div>
      </section>

      <section aria-labelledby="g-rows">
        <h2 id="g-rows" className="text-h4 font-head font-bold mb-4">List rows and rail</h2>
        <div className="flex gap-4 items-stretch">
          {railOpen ? (
            <div id="g-pane" className="w-48 rounded-lg border border-line bg-surface p-2 text-caption">
              <p className="mb-2 font-bold">Outline pane</p>
              <Button size="sm" variant="quiet" onClick={() => setRailOpen(false)}>Collapse</Button>
            </div>
          ) : (
            <Rail label="Outline" icon={Research} onExpand={() => setRailOpen(true)} controls="g-pane" className="rounded-lg border border-line" />
          )}
          <ul className="flex-1 max-w-xl space-y-1">
            {['Les Misérables, Tome I', 'SWEBOK v4', 'A very long title that has to be truncated because rows never wrap their title'].map((t, i) => (
              <li key={t}>
                <ListRow
                  icon={LensReading}
                  title={t}
                  meta={i === 1 ? 'IEEE Computer Society · 14 chapters' : 'Victor Hugo · 8 chapters'}
                  end={<span className="inline-flex items-center gap-1"><Ratio className="w-4 h-4" />7.1:1</span>}
                  selected={row === i}
                  onClick={() => setRow(i)}
                />
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="g-icons">
        <h2 id="g-icons" className="text-h4 font-head font-bold mb-4">Icons</h2>
        <p className="text-caption text-ink-muted mb-4">
          Modelled icons, then flat marks in the text colour. Drawn in tools/icon/ui; see components/ui/icons/SOURCES.md.
        </p>
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
          {ICON_NAMES.map((n) => (
            <li key={n} className="flex flex-col items-center gap-1.5 rounded-lg border border-line bg-surface p-3">
              <Icon name={n} className="w-6 h-6" />
              <Icon name={n} className="w-4 h-4" />
              <span className="text-micro text-ink-muted break-all text-center">{n}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
