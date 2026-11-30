# Code review: auth, API, actions, workers, client components, e2e

Scope: src/proxy.ts, src/lib/supabase/*, src/lib/auth/redirect.ts, src/app/auth/callback/route.ts,
src/actions/*, src/app/api/**, the listed client components, the workers, and tests/e2e.
Every finding below was checked again against the code. RLS policies in supabase/migrations were
checked wherever an action depends on them. Areas that showed no concrete defect (tenant isolation
in actions, the timing-safe secret compare, idempotency of the media intent/finalize flow, chat
dedupe) are not listed.

---

## REV-1 (High): open redirect after login or registration through dot-segment normalization
**File:** src/lib/auth/redirect.ts:3-7 (used by src/actions/auth.ts:29-31,43,63 and src/app/auth/callback/route.ts:8,19)

`safeInternalPath` rejects inputs that start with `//`, but it checks the *raw* input. It then
returns the *normalized* `pathname`. WHATWG URL parsing collapses dot segments, so the result can
start with `//`. This was verified with node:

```
"/.//evil.com"     -> "//evil.com" -> new URL(r, app) = https://evil.com/
"/a/..//evil.com"  -> "//evil.com"
"/%2e//evil.com"   -> "//evil.com"
"/./\t/evil.com"   -> "//evil.com"
```

**Scenario:** an attacker sends `https://app/login?next=/.//evil.com`. The victim logs in.
`login()` then calls `redirect('//evil.com')`, and the browser treats that as a protocol-relative
URL, so the victim lands on evil.com right after entering real credentials (phishing). The same
value goes through `register()` into `emailRedirectTo`. The callback route then resolves it with
`new URL(next, appUrl)` and gets `https://evil.com/`. The unit test (tests/unit/validation.test.ts:17-22)
covers only the raw `//` form.

**Fix:** validate the *output*, not the input:
```ts
const result = `${target.pathname}${target.search}${target.hash}`;
return target.origin === base.origin && !result.startsWith('//') && !result.startsWith('/\\') ? result : fallback;
```
Add the four inputs above as unit test cases.

---

## REV-2 (High): `/api/generate-video` skips every generation control and allows unlimited paid FAL spend
**File:** src/app/api/generate-video/route.ts:74-157 (used by src/components/create-video-page.tsx:35, which is the `/create` page)

The only gate on this route is the proxy's "has a session" check. Registration is open
(`register()`), so any self-registered account can call it. The route:
- does not check `GENERATION_ENABLED`, so the kill switch used by `submitGeneration` and the
  workers has no effect here;
- skips `create_generation_job`, which means no budget reservation, no personal daily limit, no
  project or organization membership check and no idempotency key;
- has no `hasTrustedOrigin` check and no Content-Type check (`req.json()` also parses `text/plain`),
  unlike every other mutating route;
- has no rate limiting. Each request can start a "seedance" job (~$1.20, per the code comment) on
  `FAL_KEY`.

**Scenario:** a user registers and runs a loop of `fetch('/api/generate-video',{method:'POST',body:'{"prompt":"xxx","model":"seedance"}'})`.
Each call bills the operator's FAL account, with no ceiling. Setting `GENERATION_ENABLED=false`
does not stop it.

**Fix:** remove the route, or put it behind the same controls: `hasTrustedOrigin`, a JSON
Content-Type check, `GENERATION_ENABLED === 'true'`, `supabase.auth.getUser()`, and a budgeted job
record via `create_generation_job` with a project id and idempotency key. The provider call should
run in the worker, not in the request.

---

## REV-3 (Medium): `/api/generate-video` polling and error handling defects
**File:** src/app/api/generate-video/route.ts
1. **Lines 124-142:** if the status is `COMPLETED` but no URL is found in the result (a different
   response shape, or a non-2xx `resultRes`), the loop keeps going. It re-polls for up to 180 s and
   then returns a misleading 504 "timeout", even though the video was generated and billed.
   Fix: return a 502 at once when the status is COMPLETED and there is no URL.
2. **Lines 102, 121, 128:** `submitRes.json()`, `statusRes.json()` and `resultRes.json()` are called
   without checking `res.ok` or the content type. An HTML 502/429 from the upstream throws, and the
   handler at line 155 returns `Внутренний сбой сервера: ${err.message}`, which leaks parser and
   network internals. A non-OK `statusRes` (401/429) is ignored silently, and the loop retries 45
   times. Fix: check `ok` first, parse inside try, and return a fixed error string.
3. **No `req.signal`:** when the client disconnects, the server still polls for up to 3 minutes.
   Fix: pass `req.signal` to the fetches and check it in the loop.
4. **No `export const maxDuration`:** the loop needs at least 180 s, but every other long route in
   the repo declares `maxDuration = 120`. If the platform limit is below about 185 s, the function is
   killed mid-poll. The client then gets a non-JSON platform error, and
   `create-video-page.tsx:41` `res.json()` throws a SyntaxError that is shown to the user.
5. **Lines 90 and 103:** user prompts and the full upstream payloads are logged with console.log
   (PII and noise).

---

## REV-4 (Medium): generation retries never back off or stop, and one stuck job eventually halts the whole generation queue
**Files:** src/lib/generation-worker.ts:14,88,100,108,124 and
supabase/migrations/20261005201745_generation_lifecycle.sql:15,225,251,339-347

`backoffSeconds(attempt)` is only ever called with the constants `1` or `2`, so the delay is always
5 s (pending) or 10 s (temporary error or cancel retry). `ClaimedJob` does not carry
`attempt_count`, and `retry_generation_poll` has no attempt or age cap. A job whose provider keeps
returning `temporary` (or keeps answering `pending`) is retried forever. It also keeps its budget
reservation. Each claim (by the cron worker and by every open detail tab through
`/api/generations/[id]/advance`) runs `attempt_count = attempt_count + 1`, and the column has
`check (attempt_count between 0 and 10000)`.

**Scenario:** once a job reaches 10 000 attempts, the `claimed` CTE in `claim_generation_jobs`
violates the check constraint. The whole RPC raises, and the worker throws "Could not claim
generation jobs." on every run. That job sorts first by `next_attempt_at`, so all generation
processing stops for every tenant.

**Fix:**
- Return `attempt_count` from both claim RPCs.
- Use `backoffSeconds(job.attempt_count)`.
- Call `finish_generation_failure` (or mark the job uncertain) once a maximum number of attempts or
  a maximum job age is exceeded.
- In SQL, exclude rows at the cap from `candidates` (or use `least(attempt_count+1, 10000)`), so a
  single row can never make the claim raise.

---

## REV-5 (Medium): password change accepts any session, with no recovery proof or re-authentication
**File:** src/actions/auth.ts:77-89; `/reset-password` is a public path (src/lib/supabase/proxy.ts:5)

`updatePassword` only requires `getUser()` to succeed. A normal password-login session therefore
works just like a recovery session. A logged-in user (or anyone holding a stolen session cookie, or
someone at an unattended device) can open `/reset-password` and set a new password without knowing
the current one. That locks out the real owner. Other sessions are also not revoked after the
change.

**Fix:** require proof of recovery. Read `getClaims()` and accept the change only when `claims.amr`
contains `method: 'recovery'` (or `'otp'`) with a recent timestamp. Otherwise, require the current
password (`signInWithPassword` check) or a `reauthenticate()` nonce. After success, call
`supabase.auth.signOut({ scope: 'others' })`.

---

## REV-6 (Low): read APIs return 503 instead of 401 when the session is revoked or expired
**Files:** src/lib/media.ts:42 and src/lib/generations.ts:130, which feed
src/app/api/media/[assetId]/versions/route.ts:26-29 and src/app/api/generations/route.ts:32-33

When `getUser()` returns an error, which is the normal result for a revoked or expired session
(`AuthApiError` / `AuthSessionMissingError`), these helpers return `status:'error'`. The routes then
send 503 "Temporarily unavailable". The proxy's `getClaims()` can still accept a revoked JWT until
it expires (local verification with asymmetric keys), so this path is reachable. Clients show a
transient error and keep retrying instead of asking the user to sign in again. The advance route
(`authError || !user -> 401`) behaves differently.

**Fix:** map `authError` to `unauthenticated` (401). Keep 503 only for network or 5xx auth failures
(check `authError.status >= 500` or `isAuthRetryableFetchError`).

---

## REV-7 (Low): malformed JSON in finalize returns 502, and there is no Content-Type check
**File:** src/app/api/projects/[projectId]/media/finalize/route.ts:62

`JSON.parse` throws on a bad body. The outer catch then returns `502 msg.upload.confirmFailed`,
which is a retryable server error, for what is really a client 400. The sibling route
(media/route.ts:39,59) checks the Content-Type and returns 415 or 400.

**Fix:** wrap the parse in try and return `reply('msg.common.badRequest', 400)`. Require
`application/json`.

---

## REV-8 (Low): generation status poller never stops on 401/403/404
**File:** src/components/generation-status.tsx:30-33,40

Any non-OK response just sets `connectionError` and the interval keeps running. After the session
expires, the page shows a generic "connection error" and POSTs every 15 s forever. It never asks the
user to sign in again.

**Fix:** if `response.status` is 401, 403 or 404, clear the interval (`stopped = true`) and show a
sign-in or not-found message.

---

## REV-9 (Low): authenticated visit to /login drops `next`
**File:** src/lib/supabase/proxy.ts:75-79

A user who already has a session and opens `/login?next=/team/accept?token=…` (for example from an
old tab or a shared link) is always redirected to `/create`. The invitation target is lost.

**Fix:** `appUrl.pathname = '/create'` → redirect to
`safeInternalPath(request.nextUrl.searchParams.get('next'))` (after the REV-1 fix), and clear the
search params.

---

## E2E coverage gaps

The current e2e suite covers four things: guest redirects for pages, a JSON 401 for one API route,
one large happy path (owner + editor: project create, invitation, profile and locale, media upload,
download and delete, chat with reconnect, notifications, password recovery), and layout of the
guest pages.

Weak assertions found in the existing tests:
- **tests/e2e/media-api.spec.ts:11-16:** "foreign-origin guest request…" sends no session, so the
  proxy returns 401 before `hasTrustedOrigin` runs. The test never exercises the origin check.
  Assert 403 `msg.common.forbidden` with an **authenticated** request context and
  `Origin: https://attacker.invalid`.
- **tests/e2e/authenticated.spec.ts:130-137:** `performOwnerAction` asserts HTTP 200. Server Actions
  return 200 for error states too, so this check adds nothing. The real assertion is the message
  that follows.
- **auth.spec.ts:21:** only checks the URL after login. It does not check that a protected API (for
  example `/api/generations`) now returns 200.
- **Password recovery (authenticated.spec.ts:356-372):** does not check that the *old* password is
  rejected, or that the reset link cannot be used twice.
- **Media delete (authenticated.spec.ts:346-353):** checks only that the DB row is gone. It does not
  check that the object is enqueued in `media_deletion_outbox` or that the download URL stops
  working.

Missing tests, with a suggested title and steps for each:

1. **"login never redirects off-site via next"** (REV-1): for each of
   `/.//evil.example`, `/a/..//evil.example`, `/%2e//evil.example`, `//evil.example` and
   `https://evil.example`, go to `/login?next=<v>`, log in, and assert that the final URL origin
   equals the app origin and the path is `/create`. Repeat for `/auth/callback?next=<v>` with a
   valid code.
2. **"login honours a safe next path"**: go to `/projects` as a guest, check the redirect to
   `/login?next=%2Fprojects`, log in, and assert the URL is `/projects`. Do the same with a query
   (`/projects?status=active`).
3. **"logout clears session"**: log in, click logout, assert `/login`. Then `page.goto('/projects')`
   must redirect to login, and `request.get('/api/generations')` must return 401 JSON.
4. **"authenticated user visiting /login or /register is redirected"**: assert `/create` (or `next`
   after REV-9).
5. **"viewer/commenter cannot mutate"**: invite with role `viewer`. Assert the chat composer shows
   read-only text, the media upload or delete controls are missing, a direct server action or
   `POST /api/projects/:id/media` with a valid origin returns 403, and there is no project
   edit/delete button.
6. **"cross-tenant isolation"**: user B, who is not a member, opens `/projects/<A's id>/chat`,
   `GET /api/media/<A's asset>/versions`, and `prepareMediaDownload` for A's asset. Assert a
   not-found or denied result with no data leak.
7. **"project edit and delete by owner; editor can edit but not delete"**: open the edit dialog,
   change the name and status, assert the card updates. Delete with `confirm` accepted and assert
   the card is gone. Dismissing `confirm` must keep the card.
8. **"team role change, member removal, invitation revoke"**: the owner changes the editor to
   viewer, and the editor's chat becomes read-only after reload. Removing the member revokes access
   to the project (redirect or not-found). A revoked invitation link shows `inviteInvalid`.
   Demoting the last owner shows the `ownerInvariant` error.
9. **"media new version upload and version list"**: upload a version through `versionTarget`.
   Assert `GET /api/media/:id/versions` lists 2 items with descending `version_number`, and that
   downloading the old version works.
10. **"media upload rejects mismatched content"**: upload a `.png` whose bytes are not a PNG. Assert
    finalize returns 422 and the UI shows the verification error. Also upload a file over the size
    limit and assert the client-side error.
11. **"generation submit, status polling and cancel"** (with a stubbed provider or
    `GENERATION_ENABLED`): submit a prompt, land on `/generations/:id`, check the status moves
    queued→running, click cancel, check the cancelled state. With the flag off, check that the
    `disabled` error appears.
12. **"generate-video endpoint requires origin and is disabled with the generation kill switch"**
    (REV-2): `POST /api/generate-video` with a foreign Origin must return 403. With
    `GENERATION_ENABLED=false` it must return 503, and no outbound provider call should happen (use
    a route mock).
13. **"internal worker endpoints reject missing/invalid bearer"**: `GET /api/internal/workers` and
    `/api/internal/worker-metrics`, and `POST /api/internal/media-cleanup`, with no auth header and
    with a wrong token. Expect 401 or 503 JSON, `no-store`, and no redirect to `/login`.
14. **"guest API routes return JSON 401, not HTML"**: for `/api/generations`,
    `/api/media/<uuid>/versions` and `/api/generations/<uuid>/advance`, assert 401 JSON with
    `Cache-Control: no-store`.
15. **"reset-password without recovery session"**: a guest submits the `/reset-password` form and
    must see `resetSessionExpired`. After REV-5, a logged-in (non-recovery) session must be refused
    too.
16. **"registration with email confirmation"**: register a new email, assert the `confirmEmail`
    message, open the Mailpit link, and assert landing on `next` with a session.
17. **"chat history pagination"**: seed 150 messages, assert 100 are shown, click "previous", and
    assert all 150 appear in order with no duplicates.
