// Generated cover artwork palettes, per look (artwork data, not UI colour; exempt from
// scripts/check-ui-literals.mjs). Titles on covers use --cover-ink (white), so both ends of every
// gradient stay dark enough for it (>= 4.5:1 at the top colour).
import type { Theme } from '../../types/domain';

export type CoverTheme = { name: string; gradient: string; spine: string };

export const COVER_THEMES_BY_THEME: Record<Theme, CoverTheme[]> = {
  day: [
    { name: 'day-harbour', gradient: 'from-[#2B6BB8] to-[#123E73]', spine: '#0B2A50' },
    { name: 'day-slate', gradient: 'from-[#4A5D78] to-[#1E2B3F]', spine: '#121B29' },
    { name: 'day-teal', gradient: 'from-[#1F6E7A] to-[#0E3940]', spine: '#08262B' },
    { name: 'day-forest', gradient: 'from-[#2E6B4F] to-[#123526]', spine: '#0A2419' },
    { name: 'day-plum', gradient: 'from-[#6A4C8C] to-[#2E1F44]', spine: '#1E142E' },
    { name: 'day-brick', gradient: 'from-[#A1453A] to-[#4E1C16]', spine: '#34120E' },
    { name: 'day-ochre', gradient: 'from-[#8A5A12] to-[#462C05]', spine: '#2E1D03' },
    { name: 'day-ink', gradient: 'from-[#2C3A4F] to-[#0A1526]', spine: '#050B14' },
  ],
  night: [
    { name: 'night-navy', gradient: 'from-[#2A4270] to-[#0C182B]', spine: '#060E1C' },
    { name: 'night-steel', gradient: 'from-[#3D5A80] to-[#13223A]', spine: '#0A1424' },
    { name: 'night-gold', gradient: 'from-[#8F6312] to-[#3A2C0D]', spine: '#241A06' },
    { name: 'night-pine', gradient: 'from-[#1F5A48] to-[#0B241D]', spine: '#061812' },
    { name: 'night-wine', gradient: 'from-[#7A3448] to-[#2E1019]', spine: '#1E0A10' },
    { name: 'night-violet', gradient: 'from-[#4E3E80] to-[#1A1433]', spine: '#110D22' },
    { name: 'night-abyss', gradient: 'from-[#134074] to-[#060E1C]', spine: '#03070F' },
    { name: 'night-ember', gradient: 'from-[#8C3A1E] to-[#33140A]', spine: '#220D06' },
  ],
  sepia: [
    { name: 'sepia-leather', gradient: 'from-[#7A4A1F] to-[#3A220C]', spine: '#261608' },
    { name: 'sepia-oxblood', gradient: 'from-[#7E2A1F] to-[#36100B]', spine: '#240A07' },
    { name: 'sepia-moss', gradient: 'from-[#4E6B2E] to-[#1F2E12]', spine: '#141F0B' },
    { name: 'sepia-pine', gradient: 'from-[#3D5A40] to-[#152618]', spine: '#0E1A10' },
    { name: 'sepia-walnut', gradient: 'from-[#5E4630] to-[#2A1D12]', spine: '#1C130B' },
    { name: 'sepia-plum', gradient: 'from-[#5E3A52] to-[#2A1522]', spine: '#1C0E17' },
    { name: 'sepia-ink', gradient: 'from-[#3A4A5E] to-[#161E29]', spine: '#0E141B' },
    { name: 'sepia-umber', gradient: 'from-[#8A5A12] to-[#3E2806]', spine: '#2A1B04' },
  ],
};

