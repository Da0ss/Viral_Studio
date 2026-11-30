// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/components/locale-provider';
import { AuthForm } from '@/components/auth-form';
import type { AuthState } from '@/lib/auth/types';

afterEach(cleanup);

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

function setup(mode: 'login' | 'register' | 'forgot' | 'reset', action = vi.fn(async (): Promise<AuthState> => ({}))) {
  render(<LocaleProvider locale="en"><AuthForm action={action} submitLabel="Go" mode={mode} /></LocaleProvider>);
  const submit = () => fireEvent.submit(screen.getByRole('button', { name: 'Go' }).closest('form')!);
  return { action, submit };
}

it('shows an email error with aria attributes and focuses the email field', () => {
  const { action, submit } = setup('login');
  submit();
  const email = screen.getByLabelText('Email');
  expect(screen.getByText('Enter a valid email.')).toBeTruthy();
  expect(email.getAttribute('aria-invalid')).toBe('true');
  const id = email.getAttribute('aria-describedby')!;
  expect(document.getElementById(id)?.textContent).toBe('Enter a valid email.');
  expect(document.activeElement).toBe(email);
  expect(action).not.toHaveBeenCalled();
});

it('shows an error for a short password', () => {
  const { action, submit } = setup('login');
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
  submit();
  expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(screen.getByLabelText('Password'));
  expect(action).not.toHaveBeenCalled();
});

it('shows a mismatch error in register mode', () => {
  const { action, submit } = setup('register');
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
  fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'password124' } });
  submit();
  expect(screen.getByText('Passwords do not match')).toBeTruthy();
  expect(screen.getByLabelText('Repeat password').getAttribute('aria-invalid')).toBe('true');
  expect(action).not.toHaveBeenCalled();
});

it('has no confirm field in login mode', () => {
  setup('login');
  expect(screen.queryByLabelText('Repeat password')).toBeNull();
});

it('calls the action for valid register input', async () => {
  const { action, submit } = setup('register');
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'user@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
  fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'password123' } });
  submit();
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
});
