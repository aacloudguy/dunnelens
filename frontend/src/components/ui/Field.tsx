import React, { forwardRef, useId } from 'react';
import { cx } from './cx';
import type { ControlSize } from './Button';

/**
 * Sunken form controls. Wrap a control in <Field> to get a linked label, hint
 * and error message (aria-describedby, aria-invalid) without wiring ids by hand.
 */

interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
}
const FieldContext = React.createContext<FieldContextValue | null>(null);

export interface FieldProps {
  label: React.ReactNode;
  /** Visually hide the label (it stays the accessible name). */
  hideLabel?: boolean;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export function Field({ label, hideLabel, hint, error, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className}>
      <label htmlFor={id} className={cx('ui-field-label', hideLabel && 'sr-only')}>
        {label}
      </label>
      <FieldContext.Provider value={{ id, describedBy, invalid: Boolean(error) }}>{children}</FieldContext.Provider>
      {hint ? <p id={hintId} className="ui-field-hint">{hint}</p> : null}
      {error ? <p id={errorId} className="ui-field-error" role="alert">{error}</p> : null}
    </div>
  );
}

function useFieldProps(props: { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: React.AriaAttributes['aria-invalid']; invalid?: boolean }) {
  const ctx = React.useContext(FieldContext);
  const invalid = props.invalid ?? ctx?.invalid ?? false;
  return {
    id: props.id ?? ctx?.id,
    'aria-describedby': [props['aria-describedby'], ctx?.describedBy].filter(Boolean).join(' ') || undefined,
    'aria-invalid': props['aria-invalid'] ?? (invalid || undefined),
  };
}

interface CommonFieldProps {
  size?: ControlSize;
  /** Marks the control invalid; inside <Field error>, this is automatic. */
  invalid?: boolean;
}

export type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> & CommonFieldProps;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ size = 'md', invalid, className, ...rest }, ref) {
  const field = useFieldProps({ ...rest, invalid });
  return <input ref={ref} className={cx('ui-field', className)} data-size={size} {...rest} {...field} />;
});

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement> & Omit<CommonFieldProps, 'size'>;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ invalid, className, rows = 4, ...rest }, ref) {
  const field = useFieldProps({ ...rest, invalid });
  return <textarea ref={ref} rows={rows} className={cx('ui-field', className)} {...rest} {...field} />;
});

export type SelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size'> & CommonFieldProps;

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ size = 'md', invalid, className, children, ...rest }, ref) {
  const field = useFieldProps({ ...rest, invalid });
  return (
    <select ref={ref} className={cx('ui-field', className)} data-size={size} {...rest} {...field}>
      {children}
    </select>
  );
});
