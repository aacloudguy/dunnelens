import React from 'react';
import { NavLink } from 'react-router-dom';
import { BookOpen, Compass, Upload, type IconComponent } from '@/components/ui/icons';
import { playUiSound } from '../../audio/soundPlayer';
import type { UiSoundEvent } from '../../audio/soundEvents';

export interface NavItem {
  to: string;
  label: string;
  icon: IconComponent;
  badge?: number;
  end?: boolean;
  sound?: UiSoundEvent;
}

export interface NavProps {
  items?: NavItem[];
  label?: string;
}

export const PRIMARY_NAV: NavItem[] = [
  { to: '/', label: 'Library', icon: BookOpen, end: true, sound: 'nav.primary.library' },
  { to: '/research', label: 'Research', icon: Compass, sound: 'nav.primary.research' },
  { to: '/import', label: 'Import', icon: Upload, sound: 'nav.primary.import' },
];

/** Vertical sidebar navigation. The active item gets aria-current="page" (NavLink). */
export const Nav: React.FC<NavProps> = ({ items = PRIMARY_NAV, label = 'Primary' }) => (
  <nav aria-label={label}>
    <ul className="shell-nav">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <li key={item.to}>
            <NavLink
              to={item.to}
              end={item.end}
              onClick={() => playUiSound(item.sound ?? 'ui.button.primary')}
              className="shell-nav-item"
            >
              <Icon aria-hidden="true" strokeWidth={2} />
              <span className="shell-nav-label truncate">{item.label}</span>
              {typeof item.badge === 'number' && item.badge > 0 ? (
                <span className="shell-nav-badge" aria-label={`${item.badge} pending`}>
                  {item.badge}
                </span>
              ) : null}
            </NavLink>
          </li>
        );
      })}
    </ul>
  </nav>
);
