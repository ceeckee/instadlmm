interface SegmentedControlProps<T extends number> {
  label: string;
  value: T;
  options: readonly T[];
  format?: (value: T) => string;
  onChange: (value: T) => void;
}

export function SegmentedControl<T extends number>({
  label,
  value,
  options,
  format = String,
  onChange
}: SegmentedControlProps<T>) {
  return (
    <fieldset className="field-group">
      <legend>{label}</legend>
      <div className="segments" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            className="segment"
            type="button"
            role="radio"
            aria-checked={value === option}
            data-selected={value === option || undefined}
            key={option}
            onClick={() => onChange(option)}
          >
            {format(option)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
