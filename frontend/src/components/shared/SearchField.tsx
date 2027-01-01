import React, { useEffect, useId, useState } from 'react';
import { Search, X } from '@/components/ui/icons';
import { IconButton, Input } from '../ui';

export interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  debounceMs?: number;
}

export const SearchField: React.FC<SearchFieldProps> = ({
  value,
  onChange,
  placeholder = 'Search your library…',
  debounceMs = 250,
}) => {
  const [localVal, setLocalVal] = useState(value);

  useEffect(() => {
    setLocalVal(value);
  }, [value]);

  useEffect(() => {
    const handler = setTimeout(() => {
      if (localVal !== value) {
        onChange(localVal);
      }
    }, debounceMs);

    return () => {
      clearTimeout(handler);
    };
  }, [localVal, debounceMs, onChange, value]);

  const inputId = useId();

  const handleClear = () => {
    setLocalVal('');
    onChange('');
  };

  return (
    <search className="relative flex items-center w-full max-w-md">
      <label htmlFor={inputId} className="sr-only">
        {placeholder}
      </label>
      <div className="absolute left-3 z-10 text-ink-muted pointer-events-none flex items-center">
        <Search className="w-4 h-4" aria-hidden="true" />
      </div>
      <Input
        id={inputId}
        type="search"
        size="sm"
        value={localVal}
        onChange={(e) => setLocalVal(e.target.value)}
        placeholder={placeholder}
        className="!pl-9 !pr-9"
      />
      {localVal && (
        <IconButton icon={X} size="sm" label="Clear search" className="absolute right-1" onClick={handleClear} />
      )}
    </search>
  );
};