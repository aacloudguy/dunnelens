import type { IconComponent } from '@/components/ui/icons';
import { ListRow } from '../ui';

export interface SettingsNavItem {
  id: string;
  label: string;
  icon: IconComponent;
  /** One muted line under the label: what the category holds. */
  meta: string;
}

/**
 * The list of Settings categories. Each row opens its own page (`/settings/<id>`). Beside the page
 * on a wide window, the open category is marked (fill plus inline-start bar, and aria-current).
 * On a narrow window this list is the Settings page itself, with each row's one-line description.
 */
export function SettingsNav({
  items,
  current,
  showMeta = false,
}: {
  items: SettingsNavItem[];
  current?: string;
  showMeta?: boolean;
}) {
  return (
    <nav aria-label="Settings categories">
      <ul className="grid grid-cols-1 gap-0.5">
        {items.map((item) => (
          <li key={item.id}>
            <ListRow
              to={`/settings/${item.id}`}
              icon={item.icon}
              title={item.label}
              meta={showMeta ? item.meta : undefined}
              noChevron={!showMeta}
              selected={current === item.id}
              className="focus-inset"
            />
          </li>
        ))}
      </ul>
    </nav>
  );
}
