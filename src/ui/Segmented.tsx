/**
 * A labelled segmented control: a native radio group, so arrow keys, focus and
 * fieldset `disabled` all come from the browser.
 *
 * For short value sets (two to four) every choice stays visible, which beats a
 * dropdown that hides them behind a click.
 */

import { useId, type ReactNode } from 'react';

export interface SegmentedOption<V extends string | number> {
  value: V;
  label: string;
}

export function SegmentedField<V extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: ReactNode;
  value: V;
  options: readonly SegmentedOption<V>[];
  onChange: (value: V) => void;
}) {
  const id = useId();
  return (
    <div className="fv-field">
      <span id={`${id}-label`}>{label}</span>
      <div className="fv-segmented" role="radiogroup" aria-labelledby={`${id}-label`}>
        {options.map((o) => (
          <label key={String(o.value)}>
            <input
              type="radio"
              name={id}
              value={String(o.value)}
              checked={o.value === value}
              onChange={() => onChange(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
