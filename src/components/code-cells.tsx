'use client';

import { Fragment, useId, useState, type CSSProperties, type Ref } from 'react';

export type CodeCellsStatus = 'idle' | 'checking' | 'success' | 'error';

interface CodeCellsProps {
  value: string;
  onChange: (digits: string) => void;
  /** Called once the last cell is filled, typed or pasted. */
  onComplete?: () => void;
  length: number;
  status: CodeCellsStatus;
  /** The input's accessible name. */
  label: string;
  /** Shown under the cells and read with the input. */
  hint: string;
  /** The answer line under the cells, with a dot in the status colour: an alert on error, a status otherwise. */
  statusText?: string;
  name?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Changes on every wrong answer, so the shake plays again. */
  attempt?: number;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * One real text input over a row of cells. The input does the typing, Backspace, paste and the phone's
 * one-time-code autofill; the cells only draw its digits. Pasted text keeps its digits only ("1234-5678" fills all cells).
 */
export function CodeCells({ value, onChange, onComplete, length, status, label, hint, statusText, name = 'code', disabled, autoFocus, attempt = 0, inputRef }: CodeCellsProps) {
  const hintId = useId();
  const [focused, setFocused] = useState(false);
  const split = Math.ceil(length / 2);
  const active = Math.min(value.length, length - 1);
  return (
    <div className={`code-cells code-cells--${status}`}>
      <div className="code-cells__field">
        <input ref={inputRef} className="code-cells__input" name={name} type="text" inputMode="numeric" autoComplete="one-time-code"
          aria-label={label} aria-describedby={hintId} aria-invalid={status === 'error' || undefined} spellCheck={false}
          autoFocus={autoFocus} disabled={disabled} value={value}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onChange={(event) => {
            const digits = event.target.value.replace(/\D/g, '').slice(0, length);
            onChange(digits);
            if (digits.length === length && digits !== value) onComplete?.();
          }}
          // The cells show no caret inside the code, so typing always goes to the end.
          onSelect={(event) => {
            const input = event.currentTarget;
            const end = input.value.length;
            if (input.selectionStart === input.selectionEnd && input.selectionStart !== end) input.setSelectionRange(end, end);
          }} />
        <div className="code-cells__row" key={attempt} aria-hidden="true">
          {Array.from({ length }, (_, index) => (
            <Fragment key={index}>
              {index === split && <span className="code-cells__dash" />}
              <span className={`code-cells__cell${value[index] ? ' is-filled' : ''}${focused && status === 'idle' && index === active ? ' is-active' : ''}`}
                style={{ '--cell': index } as CSSProperties}>
                {status === 'success' ? <i className="ph ph-check" /> : value[index] ?? ''}
              </span>
            </Fragment>
          ))}
        </div>
      </div>
      {statusText && <p className="code-cells__status" role={status === 'error' ? 'alert' : 'status'}><span className="code-cells__dot" aria-hidden="true" />{statusText}</p>}
      <p className="code-cells__hint" id={hintId}>{hint}</p>
    </div>
  );
}
