import React from 'react';
import { Chip } from '../ui';

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
}

export interface FilterChipsProps {
  options: FilterOption[];
  value: string | string[];
  onChange: (value: string | string[]) => void;
  multiple?: boolean;
  size?: 'sm' | 'md';
  /** Accessible name of the chip group. */
  label?: string;
}

/** A row of filter chips: one selected value, or several with `multiple`. */
export const FilterChips: React.FC<FilterChipsProps> = ({
  options,
  value,
  onChange,
  multiple = false,
  size = 'sm',
  label = 'Filter content',
}) => {
  const isSelected = (val: string) => (multiple && Array.isArray(value) ? value.includes(val) : value === val);

  const handleClick = (val: string) => {
    if (!multiple) {
      onChange(val);
      return;
    }
    const arr = Array.isArray(value) ? value : [];
    onChange(arr.includes(val) ? arr.filter((v) => v !== val) : [...arr, val]);
  };

  return (
    <div role="group" aria-label={label} className="flex items-center gap-2 overflow-x-auto py-1 scrollbar-none min-h-[44px]">
      {options.map((opt) => (
        <Chip key={opt.value} size={size} pressed={isSelected(opt.value)} count={opt.count} onClick={() => handleClick(opt.value)}>
          {opt.label}
        </Chip>
      ))}
    </div>
  );
};
