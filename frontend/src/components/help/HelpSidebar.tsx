import React from 'react';
import { BookOpen, Compass, Upload, FileText, AlertCircle, Zap, Feather, Folder, ListOrdered, Sliders, type IconComponent } from '@/components/ui/icons';
import { ListRow } from '../ui';

export interface HelpItemData {
  id: string;
  question: string;
  answer: string;
}

export interface HelpCategoryData {
  id: string;
  label: string;
  icon: string;
  description: string;
  items: HelpItemData[];
}

interface HelpSidebarProps {
  categories: HelpCategoryData[];
  activeCategoryId: string;
  onSelectCategory: (id: string) => void;
  isSearching: boolean;
}

const ICON_MAP: Record<string, IconComponent> = {
  BookOpen,
  Compass,
  Upload,
  FileText,
  AlertCircle,
  Zap,
  Feather,
  Folder,
  ListOrdered,
  Sliders,
};

/** Help categories as rows. The open category shows the selection fill, bar and bold (aria-current). */
export const HelpSidebar: React.FC<HelpSidebarProps> = ({
  categories,
  activeCategoryId,
  onSelectCategory,
  isSearching,
}) => {
  return (
    <nav aria-label="Help categories">
      <ul className="space-y-0.5">
        {categories.map((cat) => {
          const isActive = !isSearching && activeCategoryId === cat.id;
          return (
            <li key={cat.id}>
              <ListRow
                icon={ICON_MAP[cat.icon] || BookOpen}
                title={cat.label}
                selected={isActive}
                noChevron
                className="focus-inset"
                end={
                  <span className="text-micro text-ink-muted tabular-nums">
                    {cat.items.length}
                    <span className="sr-only"> questions</span>
                  </span>
                }
                onClick={() => onSelectCategory(cat.id)}
              />
            </li>
          );
        })}
      </ul>
    </nav>
  );
};
