import type { ChangeEvent } from 'react';
import type { SortOption } from '@/utils/sorting';

export interface SortDropdownProps {
  value: string;
  onChange: (value: string) => void;
  options: SortOption[];
  ariaLabel?: string;
  id?: string;
  className?: string;
}

export function SortDropdown({
  value,
  onChange,
  options,
  ariaLabel = 'Sort order',
  id = 'sort-select',
  className = '',
}: SortDropdownProps) {
  const handleChange = (e: ChangeEvent<HTMLSelectElement>) => {
    onChange(e.target.value);
  };

  return (
    <div className={`sort-dropdown-wrap ${className}`}>
      <label htmlFor={id} className="sort-dropdown-label">
        Sort:
      </label>
      <select
        id={id}
        value={value}
        onChange={handleChange}
        aria-label={ariaLabel}
        className="sort-dropdown-select"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
