# Authentication and authorization

Supabase Auth handles registration, password login, password-reset email and
password update. The browser never stores credentials in application state.

- Login redirects only to a validated internal `next` path.
- `/auth/callback` exchanges an Auth code, then applies the same redirect rule.
- Password reset has a generic response to avoid account enumeration.
- Password update checks `auth.getUser()` before calling `updateUser`.
- The proxy protects non-public routes. Server Actions independently check the
  authenticated user; do not rely on the proxy alone.

Authorization is implemented twice by design: an action gives a readable error
for an expected role failure, while Postgres RLS protects against forged action
requests. Roles are organization `owner/admin/member` and project
`owner/editor/commenter/viewer`.

## Billing admin two-factor authentication

`/admin/billing` and its Server Actions (approve, reject, undo) require a
TOTP-verified session (assurance level `aal2`) on top of the
`BILLING_ADMIN_USER_IDS` / `BILLING_ADMIN_EMAILS` allowlist.

- `getBillingAdminAccess()` (`src/lib/billing-admin-auth.ts`) reads the user with
  `auth.getUser()` and the `aal` claim with `auth.getClaims()`, which verifies
  the JWT. Anything other than a verified `aal2` claim for that same user is not
  access.
- An admin without `aal2` is sent from `/admin/billing` to `/admin/mfa`. There
  they enroll an authenticator app (QR code and secret) or, if a verified TOTP
  factor exists, just enter the 6-digit code. Abandoned unverified factors are
  removed before a new enrollment.
- Server Actions return before any database call when the session is not `aal2`.
- The hosted Supabase project must have TOTP MFA enabled (Authentication →
  Multi-Factor; locally `[auth.mfa.totp]` in `supabase/config.toml`).
- Lost device: delete the factor in the Supabase dashboard (Authentication →
  Users → the user → MFA factors), then sign in again and enroll a new one.
