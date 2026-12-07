# Kaspi payments with receipts (2026-12-08)

Kaspi transfers cannot carry a comment, so the user proves a payment by uploading a receipt and the operator
confirms it by hand. The feature was built in four stages; migrations apply in this order:

1. `20261208100000_billing_request_messages.sql`: private bucket `billing-receipts`, message table, upload RPC.
2. `20261208110000_billing_request_chat.sql`: chat, operator inbox, user pages.
3. `20261208120000_billing_decision_notices.sql`: decision message, notification and email outbox.
4. `20261208130000_billing_receipt_retention.sql`: 90 day retention, orphan cleanup, outbox pruning.

## User flow

1. On `/pricing` the user picks Pro or Studio with Kaspi and gets a payment reference `VS-XXXXXX` and a pending request.
2. They transfer the amount in Kaspi, then upload the receipt (image JPEG/PNG/WebP or PDF) with an optional comment,
   or write a message, on `/billing/requests/<id>` (also reachable from the profile and the header link).
3. The operator may ask for more information (the request shows "needs info"); the user answers in the same chat.
4. On approval the plan becomes active for one month; the user gets a chat message, an in-app notification and an
   email. Rejection does the same with the reason, if one was given.

## Operator flow

`/admin/billing` (needs the allowlist and a TOTP-verified session): pending requests with the receipt count, a link to
the latest receipt (short-lived signed URL, 404 for anyone who is not an admin) and the comment; an inbox of
conversations with unread counts; `/admin/billing/requests/<id>` for the thread, replies, "ask for info", approve,
reject (optional reason) and undo (within 7 days). Receipts of decided requests are deleted after 90 days.

## Statuses

`pending` (no receipt yet / under review / needs info), `approved`, `rejected`. Undo returns a decision to `pending`.

## Limits

- Receipt: 4 MiB per file, JPEG/PNG/WebP/PDF, at most 5 receipts per request.
- Messages: 10 user messages (receipts included) per request per hour; text up to 2000 characters.
- Operator: 20 actions (approve, reject, undo, message) per minute per operator.
- Retention: receipts 90 days after the decision; orphan uploads after 1 day; finished email rows after 90 days.

## Environment variables

| Variable | Stage | Purpose |
| --- | --- | --- |
| `BILLING_ADMIN_USER_IDS`, `BILLING_ADMIN_EMAILS` | 1 | Operator allowlist (both must match). |
| `SUPABASE_SERVICE_ROLE_KEY` | 1 | Server-only; all receipt and chat RPCs use it. |
| `BILLING_EMAIL_ENABLED`, `RESEND_API_KEY`, `BILLING_EMAIL_FROM` | 3 | Decision emails through Resend. |
| `BILLING_RECEIPT_CLEANUP_ENABLED` | 4 | Retention queue. |
| `CRON_SECRET` (bearer for `/api/internal/workers`) | 3, 4 | Shared with the other queues, see [background-jobs.md](background-jobs.md). |

## Deploy checklist

1. Apply the four migrations in order (`supabase db push`); check that bucket `billing-receipts` is private.
2. Set the environment variables above on the host (Vercel) and redeploy.
3. Enable TOTP MFA in Supabase (Authentication, Multi-Factor) and enroll each operator, see [auth.md](auth.md).
4. Create a Resend key with "Sending access", verify the sending domain and set `BILLING_EMAIL_FROM`.
5. Enable the queues: `BILLING_EMAIL_ENABLED=true` and `BILLING_RECEIPT_CLEANUP_ENABLED=true`, and make sure the
   scheduler calls `GET /api/internal/workers` with its bearer secret.
6. Smoke test: upload a receipt as a test user, open it as an operator, approve, check the email and the chat message.
