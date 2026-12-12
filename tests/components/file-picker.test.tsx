// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FilePicker } from '@/components/file-picker';
import { LocaleProvider } from '@/components/locale-provider';
import { translate } from '@/lib/i18n/messages';

afterEach(() => cleanup());

it('labels the native input, shows the chosen file name and clears it on form reset', () => {
  const { container } = render(<LocaleProvider locale="en"><form><FilePicker label="Receipt file" name="file" /></form></LocaleProvider>);
  const input = screen.getByLabelText('Receipt file') as HTMLInputElement;
  expect(input.type).toBe('file');
  expect(container.querySelector('.file-picker__name')?.textContent).toBe(translate('en', 'media.noFileChosen'));
  fireEvent.change(input, { target: { files: [new File(['x'], 'kaspi-check.png', { type: 'image/png' })] } });
  expect(container.querySelector('.file-picker__name')?.textContent).toBe('kaspi-check.png');
  fireEvent.reset(container.querySelector('form') as HTMLFormElement);
  expect(container.querySelector('.file-picker__name')?.textContent).toBe(translate('en', 'media.noFileChosen'));
});
