// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { PendingButton } from '@/components/pending-button';
import { translate } from '@/lib/i18n/messages';

afterEach(cleanup);

it('turns the button off while the form is sent, so a second tap sends nothing', async () => {
  let sends = 0;
  let finish: () => void = () => {};
  const action = async () => { sends += 1; await new Promise<void>(resolve => { finish = resolve; }); };
  render(<LocaleProvider locale="ru"><form action={action}><PendingButton className="ghost-button">Создать</PendingButton></form></LocaleProvider>);

  fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
  const busy = await screen.findByRole('button', { name: translate('ru', 'common.saving') });
  expect((busy as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(busy);
  expect(sends).toBe(1);

  await act(async () => { finish(); });
  const ready = await screen.findByRole('button', { name: 'Создать' });
  expect((ready as HTMLButtonElement).disabled).toBe(false);
});
