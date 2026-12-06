# План отладки: баги и заглушки (2026-12-06)

Исполнители: **Sonnet** (сложные шаги: логика, безопасность, деньги) и **Haiku** (простые механические шаги).
Источник: аудит кода ветки `main` (коммит `fa2a4ec`). Код в аудите не менялся.

## 0. Метод

Метод systematic debugging: сначала доказательство, потом гипотеза, потом тест, потом исправление.

1. Воспроизведите проблему тестом. Тест должен упасть до исправления.
2. Найдите корневую причину. Не исправляйте симптом.
3. Внесите одно минимальное изменение.
4. Запустите тест. Тест должен пройти.
5. Запустите полную проверку (раздел 0.2).
6. Если три попытки не помогли — остановитесь и опишите проблему владельцу.

### 0.1 Правила для исполнителя

- Один шаг = одна ветка изменений = один коммит.
- Не меняйте миграции, которые уже есть. Для изменений БД создайте новую миграцию.
- Не трогайте hosted Supabase и Vercel без согласия владельца.
- Не логируйте prompt, тела ответов провайдеров и секреты.
- Перед фактом о библиотеке (Fal, Stripe, Supabase, Next.js) проверьте документацию через Context7.
- Метка **[ГИПОТЕЗА]** значит: сначала докажите проблему. Если доказательства нет — закройте шаг с отчётом «не подтверждено».

### 0.2 Базовая проверка (результат аудита)

| Команда | Результат 2026-12-06 |
| --- | --- |
| `pnpm lint` | проходит |
| `pnpm typecheck` | проходит |
| `pnpm test` | 64 файла, 557 тестов, все проходят (после S5: 61 файл, 545 тестов) |
| `pnpm test:db` | 34 миграции, 25 SQL-файлов acceptance, все проходят |
| `pnpm build` | проходит (с тестовыми `NEXT_PUBLIC_SUPABASE_*`) |

Вывод: статические проверки зелёные. Найденные баги — логические, их тесты не покрывают.

---

## 1. Сводка находок

### Баги

| ID | Приоритет | Статус | Кратко | Исполнитель |
| --- | --- | --- | --- | --- |
| B1 | P1 | [ГИПОТЕЗА] | Отмена генерации после завершения у провайдера зацикливается | Sonnet |
| B2 | P3 | риск закрыт настройкой hosted | Админ Kaspi определяется по email без проверки подтверждения email | Sonnet |
| B3 | P1 | подтверждено | UI показывает цену модели `~$0.02`, БД резервирует `$0.05` | Haiku |
| B4 | P2 | подтверждено | Stripe Checkout без Idempotency-Key: две вкладки = две подписки | Sonnet |
| B5 | P2 | подтверждено | `setRenewal` игнорирует ошибку RPC и отвечает `ok: true` | Haiku |
| B6 | P2 | подтверждено | `updatePassword` меняет пароль без повторной аутентификации | Sonnet |
| B7 | P2 | подтверждено | Route `advance` возвращает статус job до продвижения | Haiku |
| B8 | P2 | [ГИПОТЕЗА] | Один «непродвинутый» job делает весь cron-ответ 503 | Sonnet |
| B9 | P3 | подтверждено | Server Actions профиля не ловят сетевые ошибки | Haiku |
| B10 | P3 | подтверждено | Ошибки вторичных запросов молча скрываются (роли проектов, решения Kaspi) | Haiku |
| B11 | — | ошибка аудита | ~~Скрипт `legacy:dev` ссылается на несуществующий `server.mjs`~~ Файл был. Скрипт удалён вместе с прототипом (S6) | — |

### Заглушки и мёртвый код

| ID | Кратко | Исполнитель |
| --- | --- | --- |
| S1 | `src/lib/mock-data.ts` — фикстуры, не используются | Haiku |
| S2 | `src/components/route-intro.tsx` — не используется, жёсткая дата «15 сентября 2026» | Haiku |
| S3 | `GenerationForm` и `submitGeneration` — старый путь HF, не используются | Sonnet |
| S4 | Дубликат `getGenerationProjects` в `src/lib/projects.ts` | Haiku |
| S5 | API `/api/generations` и `/api/media/[assetId]/versions` — нет потребителя в UI | **сделано** в ветке `claude/remove-unused-api-and-prototype` |
| S6 | Старый статический прототип в корне репозитория (13 МБ `assets/`) | **сделано** в ветке `claude/remove-unused-api-and-prototype` |
| S7 | Неиспользуемые экспорты | Haiku |
| S8 | Модели `kling` и `seedance` выключены (`priced: false`, цена `null`) | владелец |
| S9 | Инлайн-стили в `/create` противоречат аудиту 2026-11-17, п. 10 | Haiku |
| S10 | Документация устарела (числа тестов, статусы) | Haiku |

---

## 2. Фаза A — базовая линия (Haiku)

### A1. Зафиксируйте базовую линию

1. Выполните `pnpm install --frozen-lockfile`.
2. Выполните `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db`.
3. Сравните результат с таблицей 0.2.
4. Если результат другой — остановитесь и сообщите владельцу.

**Готово:** все команды проходят. Числа совпадают с таблицей 0.2.

---

## 3. Фаза B — баги P1

### B1. Зацикливание отмены генерации — Sonnet [ГИПОТЕЗА]

**Файлы:**
- `src/lib/fal-video.ts:135-146` (`cancelFalVideo`)
- `src/lib/huggingface-video.ts:125-130` (`cancelVideo`)
- `src/lib/generation-worker.ts:98-107` (ветка `cancelling`)

**Наблюдение:** `cancelFalVideo` бросает `temporary` на любой ответ не 2xx. Worker на `temporary` вызывает `retry_generation_poll` с кодом `cancel_retry`. Ветка cancel не проверяет статус запроса у провайдера.

**Гипотеза:** пользователь нажал «Отмена» после завершения генерации у Fal. Fal отвечает не 2xx (например, 400 «already completed»). Job бесконечно повторяет cancel. Job не завершается. Резерв бюджета не освобождается.

**Шаги:**
1. Через Context7 проверьте коды ответа `PUT .../requests/{id}/cancel` в документации Fal queue API.
2. Напишите unit-тест для `advance` (по образцу тестов worker в `tests/unit/`): job в `cancelling`, `cancel` бросает `temporary`, затем `poll` возвращает `completed`.
3. Запустите тест. Убедитесь: worker выбирает `retry_generation_poll` бесконечно.
4. Если гипотеза подтверждена — спроектируйте исправление:
   - различайте «отмена невозможна, запрос завершён» (4xx от провайдера) и «временная ошибка» (5xx, сеть);
   - при «запрос завершён» выполните `poll` и завершите job как успешный (`finish_generation_success`) или как отменённый по правилам биллинга;
   - добавьте предел числа повторов `cancel_retry` с переходом в `uncertain`.
5. Правило списания (решение владельца, 2026-12-06): если провайдер уже сделал видео — **списывайте деньги**. Сохраните видео и завершите job через `finish_generation_success`. Не завершайте такой job как отменённый без списания.
6. Добавьте тесты на каждую ветку:
   - cancel вернул 4xx, `poll` вернул `completed` → видео сохранено, job `completed`, деньги списаны;
   - cancel вернул 5xx или сетевую ошибку → `retry_generation_poll`;
   - число повторов `cancel_retry` превысило предел → `mark_generation_uncertain`.

**Готово:** тест воспроизводит проблему до исправления и проходит после. `pnpm test` проходит.

### B2. Админ Kaspi по неподтверждённому email — Sonnet (понижено до P3)

**Решение владельца (2026-12-06):** в hosted Supabase подтверждение email включено для регистрации. Сброс пароля тоже идёт через почту. Пользователь без подтверждённого email не входит в систему. Поэтому риск в hosted закрыт. Шаг остаётся как защита в глубину: код не должен зависеть только от настройки дашборда. Локальный `supabase/config.toml` по-прежнему имеет `enable_confirmations = false`.

**Файлы:**
- `src/lib/billing.ts:42-46` (`isBillingAdmin`)
- `src/actions/billing.ts:83-86` (`requireAdmin`)
- `src/app/admin/billing/page.tsx:16`
- `supabase/config.toml:228` — `enable_confirmations = false`

**Наблюдение:** права оператора зависят только от `user.email`. Локально подтверждение email выключено. Пользователь может зарегистрироваться с email из `BILLING_ADMIN_EMAILS`, если этот email ещё не зарегистрирован. Тогда он подтверждает оплаты Kaspi сам себе.

**Шаги:**
1. Настройку hosted не меняйте. Она уже правильная.
2. Напишите unit-тест: пользователь с email из списка и `email_confirmed_at = null` не получает доступ.
3. Исправьте `isBillingAdmin`: принимайте объект пользователя. Требуйте `email_confirmed_at` не `null`.
4. Обновите все три места вызова.
5. Не меняйте `supabase/config.toml` без согласия владельца: локальные тесты могут зависеть от `enable_confirmations = false`.

**Готово:** неподтверждённый email не открывает `/admin/billing` и не выполняет решения. Тесты проходят.

### B3. Цена модели в UI не равна резерву — Haiku

**Файлы:**
- `src/lib/video-models.ts:6-7` — `ltx` и `minimax`: `cost: '~$0.02'`
- `supabase/migrations/20261118090000_multimodel_generation_jobs.sql:55-56` — `cost_micro_usd = 50000` ($0.05)
- `src/lib/billing-plans.ts:24` — `generationReserveUsd = 0.05`

**Шаги:**
1. Измените `cost` для `ltx` и `minimax` на `'~$0.05'`.
2. Добавьте тест в `tests/unit/`: `cost` каждой модели с `priced: true` равен `$0.05`. Значение возьмите из константы `generationReserveUsd`.
3. Выполните `pnpm test`.

**Готово:** UI показывает ту же сумму, что резервирует БД.

---

## 4. Фаза C — баги P2

### B4. Двойная подписка Stripe — Sonnet

**Файлы:** `src/lib/stripe.ts:14-49`, `src/actions/billing.ts:29-44`.

**Наблюдение:** `startCardCheckout` проверяет только `status.plan !== 'free'`. Две вкладки создают две Checkout Session. Пользователь может оплатить обе. Webhook применит обе подписки к одному пользователю.

**Шаги:**
1. Через Context7 проверьте заголовок `Idempotency-Key` и поле `expires_at` для Checkout Sessions в Stripe API.
2. Добавьте в `stripeRequest` необязательный параметр `idempotencyKey`.
3. Для Checkout используйте ключ `user.id + plan + текущий час` (или ключ из БД).
4. В webhook: если у пользователя уже есть активная подписка с другим `subscription_id` — запишите событие в лог и не перезаписывайте молча. Решение владельца (2026-12-06): вторую подписку оператор отменяет **вручную**. Код вторую подписку не отменяет и деньги не возвращает. Покажите конфликт оператору (лог с `user_id` и обоими `subscription_id`; при желании — строка на `/admin/billing`).
5. Добавьте unit-тесты на заголовок и на конфликт подписок.

**Готово:** повторный вызов за тот же период возвращает ту же сессию. Тесты проходят.

### B5. `setRenewal` скрывает ошибку — Haiku

**Файл:** `src/actions/billing.ts:73-74`.

**Шаги:**
1. Прочитайте `error` из `admin.rpc('billing_apply_stripe_subscription', args)`.
2. При ошибке запишите в лог `console.error('[billing] renewal apply failed', { code })`. Верните `{ ok: true }`: Stripe уже изменил подписку, webhook догонит БД.
3. Добавьте тест: RPC вернул ошибку → лог вызван, ответ `ok: true`.

**Готово:** ошибка видна в логах. Тест проходит.

### B6. Смена пароля без повторной аутентификации — Sonnet

**Файлы:** `src/actions/auth.ts:82-94`, `supabase/config.toml:230` (`secure_password_change = false`).

**Наблюдение:** любая активная сессия меняет пароль. Украденная сессия = захват аккаунта.

**Шаги:**
1. Через Context7 проверьте `secure_password_change` и `reauthenticate()` в Supabase Auth.
2. Ограничьте `updatePassword` сессией восстановления (вход через `/auth/callback?next=/reset-password`) или требуйте текущий пароль.
3. Предложите владельцу включить `secure_password_change` в hosted.
4. Добавьте тесты на оба пути.

**Готово:** обычная сессия без повторной аутентификации не меняет пароль.

### B7. Устаревший статус в ответе `advance` — Haiku

**Файл:** `src/app/api/generations/[id]/advance/route.ts:19-25`.

**Наблюдение:** route читает `job.status` до `advanceGenerationJob`. Ответ содержит старый статус. Клиент (`generation-status.tsx:40-43`) читает только `response.ok`, поэтому вред сейчас малый.

**Шаги:**
1. После `advanceGenerationJob` прочитайте статус job снова через тот же `supabase`.
2. Используйте новый статус для поля `status` и для кода 202/200.
3. Обновите тест `tests/unit/generation-advance-route.test.ts`.

**Готово:** ответ содержит статус после продвижения.

### B8. Один неудачный job ломает cron — Sonnet [ГИПОТЕЗА]

**Файлы:** `src/lib/scheduled-worker.ts:16-22`, `src/lib/generation-worker.ts:190-200`, `src/app/api/internal/workers/route.ts:51`.

**Наблюдение:** `outcomeConfirmed` считает `advanced !== claimed` ошибкой. Очередь `generation` выходит из цикла. Route отвечает 503. GitHub Actions помечает запуск как упавший.

**Шаги:**
1. Найдите все пути `advance(...) === false` в `generation-worker.ts`. Отметьте ожидаемые (потеря lease, гонка) и аварийные.
2. Если ожидаемые пути дают `false` — это ложная тревога. Предложите отдельный счётчик `skipped` вместо `failed`.
3. Согласуйте с владельцем, какой сигнал нужен мониторингу.
4. Обновите тесты `scheduled-worker`.

**Готово:** ожидаемая гонка не даёт 503. Реальная ошибка даёт 503.

---

## 5. Фаза D — баги P3 (Haiku)

### B9. Сетевые ошибки в Server Actions профиля

**Файл:** `src/actions/profile.ts:25-71` (`uploadAvatar`), `:73-106` (`updateProfile`).

1. Оберните вызовы `createClient`, `getUser`, Storage и БД в `try/catch`.
2. В `catch` верните `{ status: 'error', message: 'msg.profile.saveFailed' }` (или существующий ключ сетевой ошибки).
3. Добавьте тест: `getUser` бросает исключение → action возвращает ошибку, не бросает.

### B10. Скрытые ошибки вторичных запросов

1. `src/lib/projects.ts:50` — ошибка запроса `project_members` игнорируется. При ошибке верните `error: 'msg.projects.loadFailed'`.
2. `src/app/admin/billing/page.tsx:25` — `recent.error` игнорируется. Передайте флаг ошибки в `BillingAdminView` и покажите сообщение.
3. Добавьте тест на каждый случай.

### B11. Закрыто: ошибка аудита

Файл `server.mjs` существовал. Аудит прочитал список файлов не полностью. Скрипты `legacy:*` удалены вместе с прототипом (S6). Действий нет.

---

## 6. Фаза E — заглушки и мёртвый код

Для каждого шага: удалите код → `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.

### S1. `src/lib/mock-data.ts` — Haiku
1. Убедитесь: `grep -rn "mock-data" src tests` ничего не находит.
2. Удалите файл.
3. Проверьте тип `ProjectSummary` в `src/types/studio.ts`. Если его никто больше не использует — удалите тип.

### S2. `src/components/route-intro.tsx` — Haiku
1. Убедитесь: `grep -rn "RouteIntro" src tests` находит только сам файл.
2. Удалите файл.

### S3. Старый путь генерации HF — Sonnet
**Файлы:** `src/components/generation-form.tsx`, `src/actions/generation.ts:9-34` (`submitGeneration`).

Проверено: `submitGeneration` нет в бандле Server Actions сборки (только в `.map`). Код недостижим.
1. Удалите `generation-form.tsx` и функцию `submitGeneration`. `cancelGeneration` оставьте.
2. Удалите неиспользуемые ключи i18n этой формы (`generation.queuedNotice`, `generation.noWritableProjects`, `generation.selectProject`, `generation.disabled`), если их нет в других местах.
3. Не удаляйте `huggingface-video.ts`: его использует worker для старых job (решение владельца, аудит 2026-11-17, п. 7).
4. Не удаляйте SQL-функцию `create_generation_job(uuid,uuid,text)` без новой миграции и согласия владельца.

### S4. Дубликат `getGenerationProjects` — Haiku
1. `src/lib/projects.ts:37-49` не используется. Копия живёт в `src/app/create/page.tsx:10-23`.
2. Удалите версию в `src/lib/projects.ts`.

### S5. API без потребителя — СДЕЛАНО

Ветка `claude/remove-unused-api-and-prototype`, коммит `7cb0b20`. Решение владельца: endpoint не нужны.

Исходный план:
**Файлы:** `src/app/api/generations/route.ts` + `getGenerationHistory` (`src/lib/generations.ts:73-153`); `src/app/api/media/[assetId]/versions/route.ts` + `getMediaVersions` (`src/lib/media.ts:11-63`).
1. Спросите владельца: нужны ли эти endpoint для внешних клиентов.
2. Если нет — удалите route, reader-функции и их тесты.
3. Если да — опишите их в `docs/architecture.md`.

### S6. Старый статический прототип — СДЕЛАНО

Ветка `claude/remove-unused-api-and-prototype`, коммит `7cb0b20`.
- Удалены: `app.js`, `main.js`, `index.html`, `build.mjs`, `server.mjs`, `qa-profile-comparison.html`, `product-campaign.png` (корень), `assets/`, скрипты `legacy:*`.
- Оставлены: `style.css`, `local.css`, `polish.css`. Их импортирует `src/styles/globals.css`.
- Импорт шрифтов в `globals.css` переведён на `public/assets/fonts/` — побайтовую копию `assets/`.
- `MIGRATION.md` и `design-qa.md` упоминают прототип как историю. Их не меняли.

Исходный план:
**Файлы в корне:** `app.js`, `index.html`, `style.css`, `local.css`, `polish.css`, `build.mjs`, `qa-profile-comparison.html`, `assets/` (13 МБ, копия `public/assets/`).
1. Спросите владельца перед удалением.
2. После согласия удалите файлы и скрипты `legacy:*` из `package.json`.
3. Удалите упоминание прототипа из `README.md`.

### S7. Неиспользуемые экспорты — Haiku
Экспорты без ссылок в `src` и `tests`:
- `src/types/projects.ts`: `projectRoles`, `ProjectInput`
- `src/lib/billing-plans.ts`: `paidPlanIds`
- `src/lib/huggingface-video.ts`: `VIDEO_COST_MICRO_USD`, `VIDEO_DAILY_BUDGET_MICRO_USD`
- `src/lib/i18n/server.ts`: `getServerLocale`
- `src/lib/i18n/messages.ts`: `getMessages`
- `src/lib/analytics-events.ts`: `analyticsEvents`
- `src/lib/billing-notice.ts`: `billingNoticeKinds` (используется внутри файла — уберите только `export`)

1. Для каждого имени выполните `grep -rnw "<имя>" src tests`.
2. Если ссылок нет — удалите экспорт. Если имя нужно внутри файла — уберите только слово `export`.

### S8. Выключенные модели `kling` и `seedance` — владелец
Модели видны в каталоге `src/lib/video-models.ts:8-9`, но `priced: false`. В БД `cost_micro_usd = null`, `enabled = false`. Это осознанная заглушка (аудит 2026-11-17, п. 5). Действие: владелец сверяет цены Fal. Исполнитель ничего не меняет.

### S9. Инлайн-стили в `/create` — Haiku
**Файлы:** `src/components/create-video-page.tsx:15, 73-103`; `src/app/generations/[id]/page.tsx:56`.
1. Перенесите `fieldStyle` и все `style={{...}}` в классы в `src/styles/globals.css`.
2. Используйте токены `var(--line)`, `var(--ink)`, `var(--lime)`, `var(--muted)`.
3. Обновите тесты компонента, если они проверяют стили.

### S10. Устаревшая документация — Haiku
1. `docs/audit-2026-11-17.md`: число тестов 59/523 → фактическое число после всех шагов.
2. `docs/audit-2026-11-17.md`, п. 10: статус «сделано» неверен (см. S9). Исправьте после S9.
3. `docs/implementation-progress.md`: добавьте запись о результатах этого плана.

---

## 7. Фаза F — финальная проверка (Haiku)

1. Выполните `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db`.
2. Выполните `pnpm build` с тестовыми `NEXT_PUBLIC_SUPABASE_URL` и `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
3. Выполните `pnpm test:client-secrets` и `pnpm test:repository-secrets`.
4. Заполните таблицу ниже.

| ID | Статус (исправлено / не подтверждено / ждёт владельца) | Коммит |
| --- | --- | --- |
| B1 | | |
| B2 | | |
| B3 | | |
| B4 | | |
| B5 | | |
| B6 | | |
| B7 | | |
| B8 | | |
| B9 | | |
| B10 | | |
| B11 | | |
| S1–S10 | | |

## 8. Вопросы к владельцу

1. ~~Включено ли «Confirm email» в hosted Supabase Auth? (B2)~~ Ответ: да, для регистрации и сброса пароля.
2. ~~Списывать ли деньги, если пользователь отменил генерацию после её завершения у провайдера? (B1)~~ Ответ: да, списывать.
3. ~~Как поступать со второй подпиской Stripe? (B4)~~ Ответ: вручную.
4. ~~Нужны ли `/api/generations` и `/api/media/[assetId]/versions`? (S5)~~ Ответ: нет. Удалено.
5. ~~Можно ли удалить статический прототип и `assets/`? (S6)~~ Ответ: да. Удалено в отдельной ветке.

## 9. Не проверено в этом аудите

- Hosted Supabase: схема, история миграций, настройки Auth.
- `pnpm test:db:supabase`, `test:db:services`, `test:db:concurrency`, `test:e2e`: нужен Docker.
- Реальные ответы Fal и Stripe: платные вызовы не выполнялись.
- Логи Vercel.
