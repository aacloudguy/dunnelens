import React, { useState, useMemo, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Eye, Search, X } from '@/components/ui/icons';
import helpData from '../content/help.json';
import { HelpPills, QuickQuestion } from '../components/help/HelpPills';
import { HelpSidebar, HelpCategoryData, HelpItemData } from '../components/help/HelpSidebar';
import { HelpAccordion } from '../components/help/HelpAccordion';
import { IconButton, Input, ListRow } from '../components/ui';
import { useThemeStore } from '../store/useThemeStore';

export const HelpRoute: React.FC = () => {
  const categories = helpData.categories as HelpCategoryData[];
  const quickQuestions = helpData.quickQuestions as QuickQuestion[];

  const [activeCategoryId, setActiveCategoryId] = useState<string>(categories[0]?.id || 'getting-started');
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const activeCategory = useMemo(() => {
    return categories.find((c) => c.id === activeCategoryId) || categories[0];
  }, [categories, activeCategoryId]);

  // Filter items across all categories if searching, or active category otherwise
  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return activeCategory ? activeCategory.items : [];
    }

    const matched: HelpItemData[] = [];
    for (const cat of categories) {
      for (const item of cat.items) {
        if (
          item.question.toLowerCase().includes(q) ||
          item.answer.toLowerCase().includes(q)
        ) {
          matched.push(item);
        }
      }
    }
    return matched;
  }, [categories, activeCategory, searchQuery]);

  // When searching, expand first match if closed
  useEffect(() => {
    if (searchQuery.trim().length > 0 && filteredItems.length > 0) {
      setExpandedItemId(filteredItems[0].id);
    }
  }, [searchQuery, filteredItems]);

  const handleSelectQuickQuestion = (categoryId: string, itemId: string) => {
    setSearchQuery('');
    setActiveCategoryId(categoryId);
    setExpandedItemId(itemId);

    // Scroll to item after state update
    setTimeout(() => {
      const el = document.getElementById(`help-item-${itemId}`);
      if (el) {
        const still =
          useThemeStore.getState().reduceMotion || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' });
      }
    }, 50);
  };

  // Deep link: /help?topic=<item id> opens that item, so a setting can link to
  // the article that explains its trade-offs (UI standard §14).
  const [searchParams] = useSearchParams();
  const topic = searchParams.get('topic');
  useEffect(() => {
    if (!topic) return;
    const category = categories.find((c) => c.items.some((i) => i.id === topic));
    if (category) handleSelectQuickQuestion(category.id, topic);
    // Only when the requested topic changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic]);

  const handleToggleItem = (itemId: string) => {
    setExpandedItemId((prev) => (prev === itemId ? null : itemId));
  };

  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <header className="mb-6">
        <h1 className="font-head text-h1 font-extrabold text-ink tracking-tight">Help</h1>
        <p className="text-ui text-ink-muted mt-1 max-w-2xl">
          Start here for a step-by-step first Lens Reading. Then: importing, reading next to the source, editing, sharing, settings, and fixing common problems.
        </p>
      </header>

      {/* Top Quick-Question Jumping Pills */}
      <HelpPills questions={quickQuestions} onSelect={handleSelectQuickQuestion} />

      {/* Search Bar */}
      <div className="mb-8 relative max-w-xl">
        <Search className="w-4 h-4 text-ink-muted absolute z-10 start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
        <Input
          className="!ps-10 !pe-10"
          type="search"
          aria-label="Search help"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search help"
        />
        {searchQuery && (
          <IconButton icon={X} size="sm" label="Clear search" className="!absolute end-1.5 top-1/2 -translate-y-1/2" onClick={() => setSearchQuery('')} />
        )}
      </div>

      {/* Two-Column Layout */}
      <div className="grid grid-cols-1 gap-8 items-start lg:grid-cols-[16rem_minmax(0,1fr)]">
        {/* Left Column: Category Sidebar */}
        <div>
          <div className="lg:sticky lg:top-[calc(var(--shell-toolbar-h,0rem)+1rem)] space-y-4">
            <HelpSidebar
              categories={categories}
              activeCategoryId={activeCategoryId}
              onSelectCategory={(id) => {
                setSearchQuery('');
                setActiveCategoryId(id);
                setExpandedItemId(null);
              }}
              isSearching={Boolean(searchQuery.trim())}
            />
            <div className="border-t border-line pt-3">
              <ListRow
                to="/settings/accessibility"
                icon={Eye}
                title="Accessibility"
                meta="Guarantees, limits and keys"
                className="focus-inset"
              />
            </div>
          </div>
        </div>

        {/* Right Column: Content Pane */}
        <div className="min-w-0">
          <HelpAccordion
            items={filteredItems}
            expandedItemId={expandedItemId}
            onToggleItem={handleToggleItem}
            categoryLabel={searchQuery.trim() ? `Search results (${filteredItems.length})` : activeCategory?.label}
            categoryDescription={searchQuery.trim() ? `Questions in every category that mention "${searchQuery.trim()}".` : activeCategory?.description}
          />
        </div>
      </div>
    </div>
  );
};

export default HelpRoute;

