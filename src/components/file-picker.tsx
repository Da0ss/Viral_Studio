'use client';

import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type RefObject } from 'react';
import { useI18n } from '@/components/locale-provider';

type FilePickerProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'id'> & { label: string; inputRef?: RefObject<HTMLInputElement | null> };

/**
 * A file field in the site's style. The native input sits invisibly over the
 * styled control, so clicks, keyboard use and form validation stay native.
 */
export function FilePicker({ label, className, onChange, inputRef, ...rest }: FilePickerProps) {
  const { t } = useI18n();
  const id = useId();
  const fallback = useRef<HTMLInputElement | null>(null);
  const input = inputRef ?? fallback;
  const [fileName, setFileName] = useState('');
  useEffect(() => {
    // form.reset() clears the input without a change event, so clear the name too.
    const form = input.current?.form;
    if (!form) return;
    const clear = () => setFileName('');
    form.addEventListener('reset', clear);
    return () => form.removeEventListener('reset', clear);
  }, [input]);
  return <div className={className ? `file-picker ${className}` : 'file-picker'}>
    <label htmlFor={id}>{label}</label>
    <span className="file-picker__control">
      <input {...rest} ref={input} id={id} type="file" onChange={event => { setFileName(event.currentTarget.files?.[0]?.name ?? ''); onChange?.(event); }} />
      <span className="file-picker__button" aria-hidden="true">{t('media.chooseFileButton')}</span>
      <span className="file-picker__name" aria-hidden="true">{fileName || t('media.noFileChosen')}</span>
    </span>
  </div>;
}
