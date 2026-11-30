# Отчёт по багам — 2026-11-30

Детали code review: [code-review-2026-11-30.md](code-review-2026-11-30.md).

## 1. Результаты проверок

| Проверка | Результат |
|---|---|
| `pnpm lint` | PASS, 0 ошибок |
| `pnpm typecheck` | PASS |
| `pnpm test` (vitest) | PASS, 53 файла, 364 теста |
| `pnpm test:db` (PGlite) | PASS, 29 миграций, 21 acceptance-файл |
| `pnpm test:client-secrets` | PASS |
| `pnpm test:repository-secrets` | PASS |
| `pnpm build` | PASS |
| Playwright (`chromium` + `mobile-chromium`) | 48 passed, 0 failed, 20 skipped |
| `test:db:supabase`, `test:db:services`, `test:db:concurrency`, `test:e2e:supabase` | НЕ ЗАПУЩЕНЫ: нет Docker |

Пропуски Playwright:
- `tests/e2e/auth.spec.ts:16` — нет `E2E_EMAIL` / `E2E_PASSWORD`.
- `tests/e2e/authenticated.spec.ts:82` — нужен локальный Supabase (Docker).
- `tests/e2e/responsive.spec.ts:15` — 16 тестов идут только в `chromium` (по дизайну).

Исследовательский браузерный тест (18 маршрутов, 1280px и 390px):
- Нет ошибок консоли, нет горизонтального overflow, нет битых изображений.
- Все 10 API-маршрутов отдают JSON с `no-store`, без stack trace, без 500.
- Порядок Tab и видимый фокус — в норме.

## 2. Список багов

| ID | Severity | Файл | Суть |
|---|---|---|---|
| REV-1 | High | `src/lib/auth/redirect.ts:3-7` | Open redirect: `next=/.//evil.com` нормализуется в `//evil.com`. Подтверждено. |
| REV-2 | High | `src/app/api/generate-video/route.ts:74` | Любой зарегистрированный пользователь запускает платные FAL-задачи без лимита. `GENERATION_ENABLED` не действует. Нет проверки Origin. Подтверждено. |
| REV-3 | Medium | `src/app/api/generate-video/route.ts` | COMPLETED без URL даёт ложный 504. Нет проверки `res.ok`. Утечка `err.message`. Нет `req.signal`, нет `maxDuration`. Логи с промптами. |
| REV-4 | Medium | `src/lib/generation-worker.ts:14,88,100,108,124` | Ретраи без backoff и без лимита. При `attempt_count = 10000` очередь генераций останавливается целиком. |
| REV-5 | Medium | `src/actions/auth.ts:77-89` | Смена пароля через `/reset-password` по любой сессии. Нет проверки recovery-сессии. |
| EXP-1 | Medium | `next.config.ts` | Нет security headers (CSP, X-Frame-Options, nosniff, Referrer-Policy). Есть `X-Powered-By`. |
| EXP-2 | Medium | `src/actions/auth.ts:40,59` | Сбой сети при login/register показывает «неверный пароль». Supabase возвращает `error`, а не throw. |
| EXP-3 | Low | `src/app/login/page.tsx:9` | `/login?error=callback` не показывает сообщение. |
| EXP-4 | Low | `src/components/auth-form.tsx:22-27` | Только нативная валидация (англ. пузыри в рус. UI). Нет `aria-invalid` / `aria-describedby`. Нет поля «повторите пароль». |
| REV-6 | Low | `src/lib/media.ts:42`, `src/lib/generations.ts:130` | Истёкшая сессия даёт 503 вместо 401. |
| REV-7 | Low | `src/app/api/projects/[projectId]/media/finalize/route.ts:62` | Битый JSON даёт 502 вместо 400. Нет проверки Content-Type. |
| REV-8 | Low | `src/components/generation-status.tsx:30-40` | Поллинг не останавливается после 401/403/404. |
| REV-9 | Low | `src/lib/supabase/proxy.ts:75-79` | Авторизованный пользователь на `/login?next=...` теряет `next`. |
| E2E-1 | Low | `tests/e2e/media-api.spec.ts:11` | Тест foreign-origin не проверяет Origin: proxy отвечает 401 раньше. |

Требуют решения владельца (задачи не выданы):
- EXP-5: `/forgot-password` показывает «письмо отправлено» при сбое сети. Это защита от перебора email.
- EXP-6: гостю показываются защищённые пункты меню.
- EXP-7: у гостя нет переключателя языка.
- REV-5: нужна политика (recovery-claim или текущий пароль).

## 3. Пошаговый план исправления

Каждый шаг — отдельная сессия и отдельная ветка от `claude/charming-dijkstra-fp7485`.

1. **T1 — open redirect (REV-1, REV-9).** Проверять результат `safeInternalPath`, а не вход. Добавить unit-тесты. Применить `next` в proxy для авторизованных.
2. **T2 — защита `/api/generate-video` (REV-2, REV-3).** Добавить `GENERATION_ENABLED`, `hasTrustedOrigin`, проверку Content-Type, `getUser()`. Исправить поллинг и ошибки.
3. **T3 — ошибки сети в auth (EXP-2).** Различать сетевую ошибку и неверные данные.
4. **T4 — security headers (EXP-1).** Добавить `headers()` и `poweredByHeader: false`.
5. **T5 — сообщение `error=callback` (EXP-3).**
6. **T6 — backoff и лимит ретраев (REV-4).** Новая миграция + изменения воркера.
7. **T7 — коды ответа API и поллинг (REV-6, REV-7, REV-8).**
8. **T8 — клиентская валидация auth-формы (EXP-4).**
9. **T9 — e2e-тесты на найденные пробелы (E2E-1, гостевые API, internal workers).**

Порядок слияния: T1 → T2 → T6 → остальные. T3 и T8 меняют разные файлы, конфликта нет.
