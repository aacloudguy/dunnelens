import React from 'react';
import { ThemePreference } from '../../types/domain';
import { THEME_CATALOG, THEME_PREFERENCES } from '../../store/useThemeStore';
import { Tile } from '../ui';

interface StepThemeProps {
  selectedTheme: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
}

export const StepTheme: React.FC<StepThemeProps> = ({
  selectedTheme,
  onSelectTheme,
}) => {
  return (
    <div className="flex flex-col">
            {/* Theme Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 my-auto">
        {THEME_PREFERENCES.map((themeId) => {
          const meta = THEME_CATALOG[themeId];
          const isSelected = selectedTheme === themeId;

          return (
            <Tile
              key={themeId}
              selected={isSelected}
              onClick={() => onSelectTheme(themeId)}
              className="group h-full justify-between !p-3.5"
            >
              {/* Header inside card: Name + Indicator */}
              <div className="flex items-center justify-between w-full mb-2">
                <div className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded-full flex-shrink-0 shadow-sm"
                    style={{ backgroundColor: meta.accentColor }}
                  />
                  <span className="font-semibold text-xs sm:text-sm text-ink font-display">
                    {meta.name}
                  </span>
                </div>
              </div>

              {/* Tagline */}
              <p className="text-[11px] text-ink-muted line-clamp-2 leading-relaxed mb-3">
                {meta.tagline}
              </p>

              {/* Micro Palette Swatch */}
              <div
                className="w-full h-8 rounded-lg border border-line/40 p-1 flex items-center gap-1.5 overflow-hidden"
                style={{ backgroundColor: meta.previewBg }}
              >
                <div
                  className="w-5 h-full rounded shadow-xs border border-line-strong/20"
                  style={{ backgroundColor: meta.surfaceColor }}
                />
                <div
                  className="flex-1 h-2 rounded-full"
                  style={{ backgroundColor: meta.accentColor }}
                />
                <div
                  className="w-2 h-2 rounded-full opacity-60"
                  style={{ backgroundColor: meta.accentColor }}
                />
              </div>
            </Tile>
          );
        })}
      </div>

      <div className="text-center mt-3">
        <span className="text-[11px] text-ink-muted">
          Active theme: <strong className="text-accent">{THEME_CATALOG[selectedTheme]?.name ?? 'System'}</strong> — switches immediately across all surfaces
        </span>
      </div>
    </div>
  );
};
