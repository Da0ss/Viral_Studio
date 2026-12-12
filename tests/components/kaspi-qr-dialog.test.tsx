// @vitest-environment jsdom
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { KaspiInstructions } from '@/components/pricing-actions';
import { LocaleProvider } from '@/components/locale-provider';
import { translate } from '@/lib/i18n/messages';

vi.mock('@/actions/billing', () => ({ requestKaspiPayment: vi.fn(), setRenewal: vi.fn(), startCardCheckout: vi.fn() }));
vi.mock('@/actions/billing-receipts', () => ({ uploadKaspiReceipt: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('next/image', () => ({ default: (props: { alt: string }) => <span role="img" aria-label={props.alt} /> }));

beforeAll(() => {
  // jsdom has no modal dialog support.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});
afterEach(() => cleanup());

const requestId = '11111111-1111-4111-8111-111111111111';

it('shows the receipt upload form inside the open Kaspi QR dialog', () => {
  const { container } = render(<LocaleProvider locale="en">
    <KaspiInstructions plan="pro" reference="VS-143596" requestId={requestId} amountKzt={5000} url="https://example.test/pay" openQr />
  </LocaleProvider>);
  const dialog = container.querySelector('dialog.kaspi-dialog') as HTMLElement;
  expect(dialog).toBeTruthy();
  const form = dialog.querySelector('form.kaspi-receipt') as HTMLFormElement;
  expect(form).toBeTruthy();
  expect(within(form).getByText(translate('en', 'pricing.receiptTitle'))).toBeTruthy();
  expect((form.querySelector('input[name="requestId"]') as HTMLInputElement).value).toBe(requestId);
  expect(form.querySelector('input[type="file"][name="file"]')).toBeTruthy();
});

it('shows no receipt form in the dialog without a request id', () => {
  const { container } = render(<LocaleProvider locale="en">
    <KaspiInstructions plan="pro" reference="VS-143596" amountKzt={5000} openQr />
  </LocaleProvider>);
  expect(container.querySelector('dialog.kaspi-dialog form.kaspi-receipt')).toBeNull();
});

it('shows the transfer and receipt as two numbered steps with the request code once', () => {
  const { container } = render(<LocaleProvider locale="en">
    <KaspiInstructions plan="pro" reference="VS-143596" requestId={requestId} amountKzt={5000} url="https://example.test/pay" />
  </LocaleProvider>);
  const section = container.querySelector('section.kaspi-request') as HTMLElement;
  expect(section.querySelectorAll('.kaspi-step')).toHaveLength(2);
  expect(within(section).getAllByText('VS-143596')).toHaveLength(1);
  expect(within(section).getByLabelText(translate('en', 'pricing.receiptComment')).tagName).toBe('TEXTAREA');
  expect(within(section).getByRole('link', { name: translate('en', 'pricing.kaspiOpen') }).getAttribute('href')).toBe('https://example.test/pay');
});

it('names the plan and amount and sends them with the receipt', () => {
  const { container } = render(<LocaleProvider locale="en">
    <KaspiInstructions plan="studio" reference="VS-143596" requestId={requestId} amountKzt={10000} />
  </LocaleProvider>);
  const section = container.querySelector('section.kaspi-request') as HTMLElement;
  expect(section.querySelector('.kaspi-request__plan')?.textContent).toBe(translate('en', 'pricing.kaspiFor', { plan: 'Studio', amount: new Intl.NumberFormat('ru-RU').format(10000) }));
  const form = section.querySelector('form.kaspi-receipt') as HTMLFormElement;
  expect((form.querySelector('input[name="plan"]') as HTMLInputElement).value).toBe('studio');
  expect((form.querySelector('input[name="amountKzt"]') as HTMLInputElement).value).toBe('10000');
});
