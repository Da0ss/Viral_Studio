// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { AuthForm, EmailCodeForm } from '@/components/auth-form';
import type { AuthState } from '@/lib/auth/types';
import { navigateTo } from '@/lib/navigate';

vi.mock('@/lib/navigate', () => ({ navigateTo: vi.fn() }));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([
  ['en', 'Password', 'The email or password is incorrect.'],
  ['kk', 'Құпиясөз', 'Email немесе құпиясөз қате.'],
] as const)('renders labels and server action errors in %s', async (locale, passwordLabel, errorText) => {
  const action = async (): Promise<AuthState> => ({ error: 'msg.auth.invalidCredentials' });
  render(<LocaleProvider locale={locale}><AuthForm action={action} submitLabel="Go" mode="login" /></LocaleProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.invalid' } });
  fireEvent.change(screen.getByLabelText(passwordLabel), { target: { value: 'password123' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toBe(errorText);
});

it('password toggle shows and hides the typed password', () => {
  const noop = async (): Promise<AuthState> => ({});
  render(<LocaleProvider locale="en"><AuthForm action={noop} submitLabel="Go" mode="login" /></LocaleProvider>);
  const input = screen.getByLabelText('Password') as HTMLInputElement;
  expect(input.type).toBe('password');
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
  expect(input.type).toBe('text');
  fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
  expect(input.type).toBe('password');
});

it('change mode asks for the current and the new password, each with its own toggle, and no code', () => {
  const noop = async (): Promise<AuthState> => ({});
  render(<LocaleProvider locale="en"><AuthForm action={noop} submitLabel="Go" mode="change" /></LocaleProvider>);
  expect(screen.getByLabelText('Current password')).toBeTruthy();
  expect(screen.getByLabelText('New password')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Show password' })).toHaveLength(2);
  expect(screen.queryByLabelText('Emailed code')).toBeNull();
});

it('code form shows the code input only after the code is sent', async () => {
  const sendCode = vi.fn(async (): Promise<AuthState> => ({ success: 'msg.auth.codeSent' }));
  const verifyCode = vi.fn(async (): Promise<AuthState> => ({ error: 'msg.auth.codeInvalid' }));
  render(<LocaleProvider locale="en"><EmailCodeForm sendCode={sendCode} verifyCode={verifyCode} /></LocaleProvider>);
  expect(screen.queryByLabelText('Emailed code')).toBeNull();
  fireEvent.submit(screen.getByRole('button', { name: 'Send code' }).closest('form')!);
  const codeInput = await screen.findByLabelText('Emailed code');
  expect(sendCode).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Send the code again' })).toBeTruthy();
  fireEvent.change(codeInput, { target: { value: '000000' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Verify code' }).closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toBe('The code is wrong or expired. Request a new one.');
  expect(verifyCode).toHaveBeenCalledTimes(1);
});

it('forgot-password opens the code dialog over the page and sends the email with the code', async () => {
  const sendCode = vi.fn(async (): Promise<AuthState> => ({ success: 'msg.auth.resetSent' }));
  const verifyCode = vi.fn(async (): Promise<AuthState> => ({ error: 'msg.auth.codeInvalid' }));
  render(<LocaleProvider locale="ru"><EmailCodeForm withEmail sendCode={sendCode} verifyCode={verifyCode} /></LocaleProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.invalid' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Отправить код' }).closest('form')!);
  const dialog = await screen.findByRole('dialog', { name: 'Введите код' });
  expect(dialog.textContent).toContain('Введите код из письма на user@example.invalid');
  expect(screen.getByRole('status').textContent).toBe('Если аккаунт существует, мы отправили код на почту.');
  expect((screen.getByRole('button', { name: /Отправить ещё раз через \d+ с/ }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('user@example.invalid');
  // The last digit sends the code by itself.
  fireEvent.change(screen.getByLabelText('Код из письма'), { target: { value: '123456' } });
  expect((await screen.findByRole('alert')).textContent).toBe('Неверный код, попробуйте ещё раз');
  expect(verifyCode).toHaveBeenCalledTimes(1);
  const sent = (verifyCode.mock.calls[0] as unknown as [AuthState, FormData])[1];
  expect([sent.get('email'), sent.get('code')]).toEqual(['user@example.invalid', '123456']);
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ввести код из письма' }));
  expect(screen.getByRole('dialog', { name: 'Введите код' })).toBeTruthy();
});

it('forgot-password shows a send error on the page and opens no dialog', async () => {
  const sendCode = async (): Promise<AuthState> => ({ error: 'msg.auth.invalidEmail' });
  const noop = async (): Promise<AuthState> => ({});
  render(<LocaleProvider locale="en"><EmailCodeForm withEmail sendCode={sendCode} verifyCode={noop} /></LocaleProvider>);
  fireEvent.submit(screen.getByRole('button', { name: 'Send code' }).closest('form')!);
  await screen.findByRole('alert');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['reset', 'change'] as const)('%s mode shows the authenticator code field only when required', (mode) => {
  const noop = async (): Promise<AuthState> => ({});
  const { unmount } = render(<LocaleProvider locale="en"><AuthForm action={noop} submitLabel="Go" mode={mode} /></LocaleProvider>);
  expect(screen.queryByLabelText('Authenticator app code')).toBeNull();
  unmount();
  render(<LocaleProvider locale="en"><AuthForm action={noop} submitLabel="Go" mode={mode} requireTotp /></LocaleProvider>);
  const input = screen.getByLabelText('Authenticator app code') as HTMLInputElement;
  expect(input.name).toBe('totp');
  expect(input.required).toBe(true);
  expect(input.inputMode).toBe('numeric');
  expect(input.autocomplete).toBe('one-time-code');
  expect(input.pattern).toBe('[0-9]{6}');
});

it('offers sign-in and password reset when the address already has an account', async () => {
  const action = async (): Promise<AuthState> => ({ error: 'msg.auth.accountExists', code: 'account_exists' });
  render(<LocaleProvider locale="ru"><AuthForm action={action} submitLabel="Go" mode="register" next="/projects" /></LocaleProvider>);
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toBe('Аккаунт с этим адресом уже есть. Войдите или сбросьте пароль.');
  expect(screen.getByRole('link', { name: 'Войти' }).getAttribute('href')).toBe('/login?next=%2Fprojects');
  expect(screen.getByRole('link', { name: 'Сбросить пароль' }).getAttribute('href')).toBe('/forgot-password');
});

it('shows a forgot-password link right after a wrong password', async () => {
  const action = async (): Promise<AuthState> => ({ error: 'msg.auth.invalidCredentials', code: 'invalid_credentials' });
  render(<LocaleProvider locale="ru"><AuthForm action={action} submitLabel="Go" mode="login" /></LocaleProvider>);
  expect(screen.queryByRole('link', { name: 'Забыли пароль?' })).toBeNull();
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  expect((await screen.findByRole('link', { name: 'Забыли пароль?' })).getAttribute('href')).toBe('/forgot-password');
});

it('lets the user send the confirmation email again after 60 seconds', async () => {
  // Only the countdown interval is faked; the clock is moved by hand, so the test does not depend on how Date is faked.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let clock = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  const action = async (): Promise<AuthState> => ({ success: 'msg.auth.confirmEmail', code: 'confirm_email', email: 'user@example.invalid' });
  const resend = vi.fn(async (): Promise<AuthState> => ({ success: 'msg.auth.confirmResent' }));
  render(<LocaleProvider locale="en"><AuthForm action={action} resendAction={resend} submitLabel="Go" mode="register" /></LocaleProvider>);
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  const button = await screen.findByRole('button', { name: /Send again in \d+ s/ }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('We sent a confirmation code to your email.');
  clock += 61_000;
  await act(async () => { vi.advanceTimersByTime(1_000); });
  const ready = screen.getByRole('button', { name: 'Send the code again' }) as HTMLButtonElement;
  expect(ready.disabled).toBe(false);
  fireEvent.submit(ready.closest('form')!);
  expect(await screen.findByText('We sent the code again. Check your inbox.')).toBeTruthy();
  expect((resend.mock.calls[0] as unknown as [AuthState, FormData])[1].get('email')).toBe('user@example.invalid');
  expect((screen.getByRole('button', { name: /Send again in \d+ s/ }) as HTMLButtonElement).disabled).toBe(true);
});

it.each([
  ['register', { success: 'msg.auth.confirmEmail', code: 'confirm_email', email: 'user@example.invalid' }],
  ['register', { error: 'msg.auth.registerFailed' }],
  ['login', { error: 'msg.auth.invalidCredentials', code: 'invalid_credentials' }],
] as const)('%s form keeps the typed email and password after submit (%#)', async (mode, result) => {
  const action = vi.fn(async (): Promise<AuthState> => ({ ...result }));
  render(<LocaleProvider locale="en"><AuthForm action={action} resendAction={mode === 'register' ? action : undefined} submitLabel="Go" mode={mode} /></LocaleProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  await screen.findByRole(result.success ? 'status' : 'alert');
  expect((action.mock.calls[0] as unknown as [AuthState, FormData])[1].get('password')).toBe('password123');
  expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('user@example.invalid');
  expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('password123');
});

it.each(['reset', 'change'] as const)('%s form keeps the typed passwords after an error', async (mode) => {
  const action = async (): Promise<AuthState> => ({ error: 'msg.auth.passwordTooShort' });
  render(<LocaleProvider locale="en"><AuthForm action={action} submitLabel="Go" mode={mode} /></LocaleProvider>);
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'password123' } });
  if (mode === 'change') fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'oldpassword1' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  await screen.findByRole('alert');
  expect((screen.getByLabelText('New password') as HTMLInputElement).value).toBe('password123');
  if (mode === 'change') expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('oldpassword1');
});

it('opens the code dialog over the page after sign-up and sends the code with the email', async () => {
  const action = async (): Promise<AuthState> => ({ success: 'msg.auth.confirmEmail', code: 'confirm_email', email: 'user@example.invalid' });
  const resend = vi.fn(async (): Promise<AuthState> => ({ success: 'msg.auth.confirmResent' }));
  const verify = vi.fn(async (): Promise<AuthState> => ({ error: 'msg.auth.codeInvalid' }));
  render(<LocaleProvider locale="ru"><AuthForm action={action} resendAction={resend} verifyAction={verify} submitLabel="Go" mode="register" next="/projects" /></LocaleProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'password123' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  const dialog = await screen.findByRole('dialog', { name: 'Подтвердите почту' });
  expect(dialog.textContent).toContain('Мы отправили код на user@example.invalid');
  expect(dialog.textContent).toContain('Письма нет? Проверьте папку «Спам».');
  expect((screen.getByRole('button', { name: /Отправить ещё раз через \d+ с/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Код из письма'), { target: { value: '123456' } });
  expect((await screen.findByText('Неверный код, попробуйте ещё раз')).closest('[role]')?.getAttribute('role')).toBe('alert');
  expect(verify).toHaveBeenCalledTimes(1);
  const sent = (verify.mock.calls[0] as unknown as [AuthState, FormData])[1];
  expect([sent.get('email'), sent.get('code'), sent.get('next')]).toEqual(['user@example.invalid', '123456', '/projects']);
  expect((screen.getByLabelText('Код из письма') as HTMLInputElement).value).toBe('123456');
  expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('user@example.invalid');
});

it('closing the code dialog leaves a button that opens it again', async () => {
  const action = async (): Promise<AuthState> => ({ success: 'msg.auth.confirmEmail', code: 'confirm_email', email: 'user@example.invalid' });
  const noop = async (): Promise<AuthState> => ({});
  render(<LocaleProvider locale="ru"><AuthForm action={action} resendAction={noop} verifyAction={noop} submitLabel="Go" mode="register" /></LocaleProvider>);
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  await screen.findByRole('dialog', { name: 'Подтвердите почту' });
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ввести код из письма' }));
  expect(screen.getByRole('dialog', { name: 'Подтвердите почту' })).toBeTruthy();
});

async function openSignupDialog(verify: (state: AuthState, formData: FormData) => Promise<AuthState>) {
  const action = async (): Promise<AuthState> => ({ success: 'msg.auth.confirmEmail', code: 'confirm_email', email: 'user@example.invalid' });
  const noop = async (): Promise<AuthState> => ({});
  render(<LocaleProvider locale="ru"><AuthForm action={action} resendAction={noop} verifyAction={verify} submitLabel="Go" mode="register" next="/projects" /></LocaleProvider>);
  fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  const dialog = await screen.findByRole('dialog', { name: 'Подтвердите почту' });
  return { dialog, input: screen.getByLabelText('Код из письма') as HTMLInputElement };
}

const cellTexts = (dialog: HTMLElement) => [...dialog.querySelectorAll('.code-cells__cell')].map((cell) => cell.textContent);

it('draws six cells split three and three, with a caption and the paste hint', async () => {
  const { dialog, input } = await openSignupDialog(async () => ({}));
  expect(dialog.textContent).toContain('ПОДТВЕРЖДЕНИЕ ПОЧТЫ');
  expect(cellTexts(dialog)).toHaveLength(6);
  const row = dialog.querySelector('.code-cells__row')!;
  expect([...row.children].findIndex((child) => child.classList.contains('code-cells__dash'))).toBe(3);
  expect(input.autocomplete).toBe('one-time-code');
  expect(input.inputMode).toBe('numeric');
  expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('Можно вставить код целиком');
  fireEvent.change(input, { target: { value: '12' } });
  expect(cellTexts(dialog)).toEqual(['1', '2', '', '', '', '']);
  // Backspace is the input's own: one digit less clears the last cell.
  fireEvent.change(input, { target: { value: '1' } });
  expect(cellTexts(dialog)).toEqual(['1', '', '', '', '', '']);
});

it('a pasted code keeps its digits only, fills every cell and is sent once', async () => {
  const verify = vi.fn(async (): Promise<AuthState> => ({ error: 'msg.auth.codeInvalid' }));
  const { dialog, input } = await openSignupDialog(verify);
  fireEvent.change(input, { target: { value: ' 123-456 789' } });
  expect(input.value).toBe('123456');
  expect(cellTexts(dialog)).toEqual(['1', '2', '3', '4', '5', '6']);
  await screen.findByRole('alert');
  expect(verify).toHaveBeenCalledTimes(1);
  expect((verify.mock.calls[0] as unknown as [AuthState, FormData])[1].get('code')).toBe('123456');
});

it('a wrong code turns the cells red until the code changes, and other errors keep their own text', async () => {
  const verify = vi.fn(async (): Promise<AuthState> => ({ error: 'msg.auth.codeInvalid' }));
  const { dialog, input } = await openSignupDialog(verify);
  fireEvent.change(input, { target: { value: '111111' } });
  await screen.findByRole('alert');
  expect(dialog.querySelector('.code-cells--error')).toBeTruthy();
  expect(input.getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(input, { target: { value: '2' } });
  expect(dialog.querySelector('.code-cells--error')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  verify.mockResolvedValueOnce({ error: 'msg.auth.rateLimited' });
  fireEvent.change(input, { target: { value: '222222' } });
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).not.toBe('Неверный код, попробуйте ещё раз');
  expect(alert.textContent).toBeTruthy();
});

it('a verified code turns the cells green, says so and then opens the next page', async () => {
  vi.mocked(navigateTo).mockClear();
  const { dialog, input } = await openSignupDialog(async () => ({ success: 'msg.auth.codeVerified', redirectTo: '/projects' }));
  fireEvent.change(input, { target: { value: '123456' } });
  expect((await screen.findByText('Код подтверждён')).closest('[role]')?.getAttribute('role')).toBe('status');
  expect(dialog.querySelector('.code-cells--success')).toBeTruthy();
  expect(dialog.querySelectorAll('.code-cells__cell .ph-check')).toHaveLength(6);
  expect((screen.getByRole('button', { name: 'Подтвердить код' }) as HTMLButtonElement).disabled).toBe(true);
  expect(navigateTo).not.toHaveBeenCalled();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); });
  expect(navigateTo).toHaveBeenCalledWith('/projects');
});

it('never opens a path that leaves the site', async () => {
  vi.mocked(navigateTo).mockClear();
  const { dialog, input } = await openSignupDialog(async () => ({ success: 'msg.auth.codeVerified', redirectTo: '//evil.example' }));
  fireEvent.change(input, { target: { value: '123456' } });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); });
  expect(dialog.querySelector('.code-cells--success')).toBeNull();
  expect(navigateTo).not.toHaveBeenCalled();
});
