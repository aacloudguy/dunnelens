import React from 'react';
import { Chip } from '../ui';

export interface QuickQuestion {
  id: string;
  label: string;
  categoryId: string;
  itemId: string;
}

interface HelpPillsProps {
  questions: QuickQuestion[];
  onSelect: (categoryId: string, itemId: string) => void;
}

export const HelpPills: React.FC<HelpPillsProps> = ({ questions, onSelect }) => {
  return (
    <div className="mb-6" role="group" aria-labelledby="help-common-questions">
      <p id="help-common-questions" className="mb-2 text-ui-sm font-semibold text-ink">
        Common questions
      </p>
      <div className="flex flex-wrap gap-2">
        {questions.map((q) => (
          <Chip key={q.id} onClick={() => onSelect(q.categoryId, q.itemId)}>
            {q.label}
          </Chip>
        ))}
      </div>
    </div>
  );
};

