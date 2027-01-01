import { Monitor, Moon, Coffee, Sun, Type } from '@/components/ui/icons';
import { Segmented, Switch, type SegmentedOption } from '../ui';
import { SettingRow, SettingsSection } from './SettingsSection';
import { TEXT_SIZES, THEME_CATALOG, THEME_PREFERENCES, useThemeStore } from '../../store/useThemeStore';
import type { ContrastPreference, TextSize, ThemePreference } from '../../types/domain';
import { isReaderOnly } from '../../lib/shell';
import { useLayoutStore, type CopiedTextLayout } from '../../store/useLayoutStore';

const THEME_ICONS = { system: Monitor, day: Sun, night: Moon, sepia: Coffee } as const;

const THEME_OPTIONS: SegmentedOption<ThemePreference>[] = THEME_PREFERENCES.map((id) => ({
  value: id,
  label: THEME_CATALOG[id].name,
  icon: THEME_ICONS[id],
}));

const CONTRAST_OPTIONS: SegmentedOption<ContrastPreference>[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'standard', label: 'Standard' },
  { value: 'more', label: 'More' },
];

const TEXT_SIZE_OPTIONS: SegmentedOption<TextSize>[] = TEXT_SIZES.map((s) => ({
  value: s.id,
  label: `${s.label} (×${s.scale})`,
}));

const COPIED_TEXT_OPTIONS: SegmentedOption<CopiedTextLayout>[] = [
  { value: 'below', label: 'Below' },
  { value: 'beside', label: 'Beside' },
];

/**
 * Settings → Appearance. Applies at once and is stored on this device only
 * (useThemeStore, localStorage `dl.appearance`); the Save button below does
 * not cover it.
 */
export function AppearanceSection({ id = 'appearance' }: { id?: string }) {
  const {
    preference,
    theme,
    contrast,
    contrastMore,
    textSize,
    reduceMotion,
    reduceTransparency,
    setTheme,
    setContrast,
    setTextSize,
    setReduceMotion,
    setReduceTransparency,
  } = useThemeStore();
  const copiedTextLayout = useLayoutStore((st) => st.copiedTextLayout);
  const sidebarNames = useLayoutStore((st) => st.sidebarNames);
  const sidebarNamesContrast = useLayoutStore((st) => st.sidebarNamesContrast);
  const setSidebarNames = useLayoutStore((st) => st.setSidebarNames);
  const setSidebarNamesContrast = useLayoutStore((st) => st.setSidebarNamesContrast);
  const setCopiedTextLayout = useLayoutStore((st) => st.setCopiedTextLayout);

  return (
    <SettingsSection
      id={id}
      icon={Type}
      title="Appearance"
      description="Kept on this device only."
    >
      <SettingRow
        label="Theme"
        description={
          preference === 'system'
            ? `Follows your device: ${THEME_CATALOG[theme].name} right now.`
            : THEME_CATALOG[preference].tagline
        }
      >
        <Segmented label="Theme" value={preference} onChange={setTheme} options={THEME_OPTIONS} />
      </SettingRow>

      <SettingRow
        label="Contrast"
        description={
          contrast === 'auto'
            ? `Follows your device's Increase Contrast setting (${contrastMore ? 'on' : 'off'}).`
            : contrast === 'more'
              ? 'Stronger text and borders, a plain top band and solid selections (WCAG AAA).'
              : 'Standard contrast (WCAG AA).'
        }
      >
        <Segmented label="Contrast" value={contrast} onChange={setContrast} options={CONTRAST_OPTIONS} />
      </SettingRow>

      <SettingRow label="Text size" description="Scales all text and controls.">
        <Segmented label="Text size" value={textSize} onChange={setTextSize} options={TEXT_SIZE_OPTIONS} />
      </SettingRow>

      {/* Touch has no hover to show a name, so the tablet and phone reader always shows them. */}
      {isReaderOnly() ? null : (
        <>
          <SettingRow
            label="Names in the sidebar"
            labelId="sidebar-names-label"
            description="Off leaves a narrow strip of icons. Each shows its name when you point at it or reach it with Tab. Recent books and folders are then only in the Library."
          >
            <Switch checked={sidebarNames} onCheckedChange={setSidebarNames} aria-labelledby="sidebar-names-label" />
          </SettingRow>
          <SettingRow
            label="Names in the sidebar with more contrast"
            labelId="sidebar-names-contrast-label"
            description={`The same choice, kept separately for when contrast is on (${contrastMore ? 'on' : 'off'} right now).`}
          >
            <Switch checked={sidebarNamesContrast} onCheckedChange={setSidebarNamesContrast} aria-labelledby="sidebar-names-contrast-label" />
          </SettingRow>
        </>
      )}

      <SettingRow
        label="Copied text in the Lens Reading"
        description="Where text you copied from the original appears: below the paragraph it belongs with, or beside it in the margin, like an annotated edition. Beside needs a wide window; with less room, or with the Notes panel open, it shows below."
      >
        <Segmented label="Copied text in the Lens Reading" value={copiedTextLayout} onChange={setCopiedTextLayout} options={COPIED_TEXT_OPTIONS} />
      </SettingRow>

      <SettingRow label="Reduce motion" labelId="reduce-motion-label" description="Turns off animations and smooth scrolling.">
        <Switch checked={reduceMotion} onCheckedChange={setReduceMotion} aria-labelledby="reduce-motion-label" />
      </SettingRow>

      <SettingRow
        label="Reduce transparency"
        labelId="reduce-transparency-label"
        description="Solid sidebar and toolbar instead of the translucent window material."
      >
        <Switch
          checked={reduceTransparency}
          onCheckedChange={setReduceTransparency}
          aria-labelledby="reduce-transparency-label"
        />
      </SettingRow>
    </SettingsSection>
  );
}
