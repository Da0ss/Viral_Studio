/**
 * `code` tells the form which way forward to offer next to the message:
 * - account_exists: sign-up hit an address that already has an account (offer sign-in and password reset);
 * - confirm_email: sign-up needs email confirmation (offer to send the email again);
 * - invalid_credentials: wrong email or password at sign-in (offer password reset).
 * `email` is the address the user typed, echoed back only for sending the confirmation email again.
 * `redirectTo` is a same-site path the code dialog opens after it shows the verified code.
 */
export type AuthState = { error?: string; success?: string; code?: 'account_exists' | 'confirm_email' | 'invalid_credentials'; email?: string; redirectTo?: string };
export const initialAuthState: AuthState = {};
