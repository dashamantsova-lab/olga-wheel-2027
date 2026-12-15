# «Колесо года — 2027»: интеграция LeadConverter

Статус: Worker развёрнут, локальные проверки пройдены. Публикация клиента и фактический тест в Telegram ещё не завершены.

## Откат

Исходный main: `7086dfa46da6c206aab88aa834b3b1737d728d0e`.
Резервная ветка: `backup/before-worker-integration-20261215`.
Изменения: `integration/leadconverter-worker`. До успешного серверного теста main не менять.
Исходный Worker в Cloudflare: версия d3263749, 15.12.2026 00:09:37 UTC. Код Hello World сохранён как rollback-hello-world.js. После добавления привязки и переменных Cloudflare создаёт новые версии; исходный код остаётся воспроизводимым.
При проблемах отключить INTEGRATION_ENABLED; клиент откатить отдельным revert-коммитом к резервной версии. Учесть: исходный клиент возвращает прежнюю ссылку /start. Не удалять базу D1 и её записи при откате: они защищают от дублей.

## Документация и формат API

- https://docs.leadconverter.su/api-metody
- https://docs.leadconverter.su/api-metody/bot/startfromstage
- https://docs.leadconverter.su/faq/populyarnye-voprosy/obshie-voprosy/kak-uznat-id-kanala
- https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
- https://developers.cloudflare.com/d1/sql-api/sql-statements/

POST https://leadconverter.ru/api/v1/{TOKEN}/bot.startFromStage
Content-Type: application/x-www-form-urlencoded
Поля: user_id (из проверенного Telegram initData), channel_id, bot_stage_id, secret (если настроен).
Альтернатива документации — subscriber_id вместо user_id/channel_id. Здесь используется Telegram user_id.
Отдельный bot_id этому методу не нужен: шаг определяет сценарий.
forced не передаётся: запрет/отписку не обходим.
Документация содержит несоответствие типа bot_stage_id: integer в первом варианте и array во втором при том же описании. Используется одиночный ID согласно первому варианту; фактический формат должен быть подтверждён тестом.
Документированный ответ startFromStage: HTTP 200, пустое тело; дополнительно обработано буквальное ok, как у bot.start. Другие ответы считаются неопределёнными до проверки фактического API.

Подтверждено в интерфейсе taroincite.leadconverter.ru: канал «Колесо года 2027 Ольги Синициной» 9191346395, сценарий 293269, шаг 6751115 («Шаг 6»). Сохранена цена 1 999 ₽, товар «Предсказание на 2027 год», кнопка «Оплатить 1999 р.», Продамус; запуск бота после оплаты — Нет. Сценарий не изменён.

## Cloudflare

Worker: olga-wheel-api, https://olga-wheel-api.dashamantsova13.workers.dev
Код: index.mjs. Конфигурация развёртывания: wrangler.jsonc.
Нужен D1 olga-wheel-purchase-guard с binding PURCHASE_DB. Таблица: schema.sql. Обычная память Worker и eventually consistent KV здесь не подходят для атомарной защиты от дублей.
Ключи пользователь вводит непосредственно в Cloudflare Settings → Variables and Secrets → Secret:

- TELEGRAM_BOT_TOKEN — токен именно @kolesogoda2027_bot;
- LEADCONVERTER_API_TOKEN — API-токен нужного проекта;
- LEADCONVERTER_SECRET — дополнительный secret, только если он установлен в LeadConverter.

Не публиковать секреты в репозитории и не копировать в чат. Не включать запись исходящих URL, заголовков/тел запросов или исключений fetch: URL API LeadConverter неизбежно содержит токен согласно протоколу сервиса. observability в конфиге отключена.

Обычные переменные:
- LC_CHANNEL_ID — подтверждённый ID подключённого канала;
- LC_STAGE_ID — подтверждённый ID блока «Подробности и оплата»;
- TEST_TELEGRAM_USER_ID — ID тестирующего пользователя для ограниченного запуска;
- TEST_TELEGRAM_USERNAME — альтернатива для теста по подтверждённому подписью username (dariamants);
- INTEGRATION_ENABLED — сначала false; true только после проверки настроек.

## Безопасность и пределы

CORS разрешает только https://dashamantsova-lab.github.io — это origin данного Mini App. CORS не умеет ограничивать путь /olga-wheel-2027/; реальная авторизация обеспечена HMAC initData.
initData: проверка HMAC SHA-256, auth_date не старше часа, отклонение дублирующих параметров, валидный user.id. Непроверенный initDataUnsafe не используется для отправки.
Клиент не передаёт произвольный ID пользователя, сценария или канала. Сервер запускает только настроенный блок.
Каждая подписанная сессия обрабатывается один раз. При успехе новые сессии того же пользователя ограничены паузой 2 минуты. Повтор той же сессии возвращает подтверждение без нового вызова API. При неопределённом результате новые запросы блокируются на час; автоматических повторов нет.
API LeadConverter не документирует ключ идемпотентности и подтверждение доставки сообщения. Поэтому при обрыве после принятия запроса нельзя доказать доставку или безопасно автоматически повторить его. Пользователь получает понятное сообщение; фактическую доставку проверяют в Telegram. Успех API — принятие запроса, не подтверждение получения сообщения человеком.
При открытии вне Telegram или через способ запуска без initData кнопка показывает подсказку. Проверить реальный способ запуска Mini App из текущего бота; не подменять initData параметрами URL.

## Приёмка перед публикацией

1. Войти в Cloudflare и LeadConverter, сохранить текущую версию Worker.
2. Прочитать существующий блок; сверить 1 999 ₽ и текущую кнопку оплаты. Сценарий и платёжную ссылку не менять.
3. Установить секреты и подтверждённые ID; развернуть Worker с D1.
4. Ограничить TEST_TELEGRAM_USER_ID тестирующей Дарьи, включить обработчик.
5. Проверить POST без валидной подписи (401), чужой Origin (403), CORS preflight (204), отсутствие секретов в ответах.
6. Проверить кандидат index.html в Telegram с реальными initData и разрешённого GitHub Pages origin. Убедиться, что один клик отправляет существующий блок, приложение закрывается, /start отсутствует. При неожиданном ответе API скорректировать парсер по подтверждённому ответу, не печатая токен или персональные данные.
7. Проверить двойной клик, повтор запроса, повторный вход и оба CTA offer/limit-offer. Дубликатов сообщения быть не должно. Проверить отсутствие сброса текущей цепочки сверх предусмотренного запуска выбранного шага.
8. Открыть существующую кнопку оплаты только до страницы с 1 999 ₽, без проведения платежа; записать результат. Сам платёж не проверять без согласия.
9. После ограниченного теста перенести index.html в main, проверить Pages deployment и повторить тест на опубликованной версии. Удалить TEST_TELEGRAM_USER_ID для запуска всем пользователям после завершения проверок.

Локально: node --test worker/*.test.mjs (из корня репозитория).
Изменяется только обработчик покупки в index.html; карты, вращение, визуальные стили, localStorage лимит, коробочки не меняются.

## Выполнено в Cloudflare 15.12.2026
Создана D1 olga-wheel-purchase-guard (64b2066c-7de0-4dc9-ab5e-aeaed9c247db), SQL schema.sql применена успешно, binding PURCHASE_DB подключён. LC_CHANNEL_ID=9191346395, LC_STAGE_ID=6751115, INTEGRATION_ENABLED=false. Запись логов отключена. TELEGRAM_BOT_TOKEN и LEADCONVERTER_API_TOKEN сохранены как Secrets; дополнительный секрет в LeadConverter не установлен. Тест в Telegram ещё не выполнен.

Worker опубликован из 0e5b7ec, версия Cloudflare 1b7e5dd4. Реально проверены ответы 403 без разрешённого Origin, 405 для GET с разрешённым Origin, 415 без Content-Type. Входящие персональные записи CRM для интеграции не используются; тестовая личность может проверяться по username из валидированных initData.

## Текущее состояние тестового запуска
Worker Cloudflare: версия 2639b8d1, INTEGRATION_ENABLED=true, TEST_TELEGRAM_USERNAME=dariamants. Оба ключа сохранены как Secrets. В LeadConverter поле дополнительного секрета пустое. Неподписанный POST /purchase с разрешённым Origin фактически отклонён 401 auth.
Клиент опубликован в main коммитом fa30f8c9e7d71aaad848ffd028704538518a2104. GitHub Pages run 49431881414 завершился success. На опубликованной странице подтверждены Worker endpoint и отсутствие прежнего deep link /start в обработчике покупки.
Ожидается ручной тест аккаунтом @dariamants в Telegram. Агрегированный SQL-запрос статусов до теста вернул пустой результат; отправок не подтверждено. Не включать общий доступ до фактического теста сообщения, дублей и существующей страницы оплаты. Не запускать платежи.


## Diagnostic follow-up — 2026-12-15

The tester reported no bot message. D1 showed one unknown request created at 06:59:28 UTC, expiring at 07:59:13 UTC. No original upstream HTTP status was retained, so the cause is unconfirmed. Keep the claim to avoid blind retries.

Refreshed the LeadConverter Secret from the campaign API settings without exposing it. Read-only subscriber.has returned HTTP 200 and `no` for nonexistent subscriber 0, including form POST. This verifies API authorization and form transport only, not bot delivery.

Production Worker version c82765cb adds purchase_diagnostics with request hash, HTTP status, fixed response category, optional numeric JSON status, and timestamp. No upstream response body, tokens, initData, or user profiles are stored. Diagnostics expire after 48 hours. The existing unknown record has no diagnostics; a new authenticated attempt after its expiry is needed. Schema was applied in D1. 18 local tests pass. Origin-less requests still return 403. Test restriction to signed @dariamants remains enabled.

Telegram delivery and the existing payment checkout have not been verified. Do not declare the integration operational or remove the tester restriction before a successful Telegram test.


## Confirmed runtime fix — 2026-12-15 10:21 UTC

Tester attempt at 10:17:52 UTC recorded null HTTP status and exception. Reproduced the root cause in Cloudflare preview without a recipient: redirect:'error' throws TypeError, requiring the fetch_redirect_error compatibility flag. The same API request using redirect:'manual' returned the expected HTTP 422 for missing recipient arguments. A nonexistent subscriber returned 404. Preview-only probes were never deployed.

Changed the production outbound request to redirect:'manual'. Redirects are still not followed and are never acknowledged as success. Exception diagnostics now distinguish fixed categories timeout/type_error/exception without exception messages. All 19 tests pass, including redirect refusal and duplicate prevention. Deployed Worker version 38c70909; predecessor c82765cb remains available for rollback. Verified the protected handler still rejects origin-less requests.

Because the failed attempt never made an upstream call, expired ONLY the unknown claim matching diagnostics timestamp 10:17:52 UTC (one row verified), keeping the record and diagnostics. The previous morning claim already expired. Tester must fully close and reopen Mini App for a fresh signed session; no one-hour wait needed for this confirmed pre-dispatch failure. Normal protection remains unchanged for ambiguous errors.

Awaiting actual Telegram delivery confirmation after this fix; payment was not executed or changed. Keep signed tester allowlist until verification succeeds.


## Delivery confirmed; latency under investigation — 2026-12-15

Tester reports message delivery with a delay. D1 confirms a new request at 10:43:44 UTC (13:43:44 Moscow), status sent, upstream HTTP 200, response category ok. This establishes successful stage dispatch after the runtime fix. Actual API duration and Telegram delivery timestamp are not recorded, so the delay cannot be attributed to a component yet. The screenshot's upper offer message is timestamped 13:20 and corresponds to stage 6751107, not the direct API target.

Read-only inspection of funnel 293269 shows an existing 3-minute delay stage 6751113 in the normal offer sequence. The Mini App API directly targets stage 6751115 (full forecast/product payment), bypassing preceding stages. No separate delay was visible inside target stage; product, 1,999 RUB button, and Prodamus settings remain unchanged. Closed editor with Cancel. Do not remove the 3-minute sequence delay without a product decision; it does not establish the cause of the direct API latency.

Asked tester for approximate click-to-message duration and whether Mini App closed automatically or showed a warning. Duplicate absence, closing behavior, payment checkout, and unrestricted public launch are still not fully verified. Test allowlist remains enabled.


## Rollback baseline before reminder suppression — 2026-12-15

User authorized suppressing the 3-minute offer after a Mini App purchase click. Before edits: funnel 293269 action 6751105 -> delay 6751113 (0 days / 0 hours / 3 minutes / 0 seconds) -> stage 6751107 (Шаг 5); Worker 38c70909 directly starts 6751115 and sets no click variable. Restore delay's Next step to Шаг 5 and restore Worker version 38c70909 to roll back this feature. Keep all offer/payment blocks unchanged. Intended new variable: wheel_offer_clicked=1; retain this campaign-level marker across repeat app opens.


## Conditional reminder deployed — 2026-12-15

Authorized by user. Worker version 3c747442 now includes variable[wheel_offer_clicked]=1 in the existing bot.startFromStage form POST. The server-controlled value is applied by LeadConverter before the unchanged target stage 6751115. No extra API request, client UI, credentials, or schema changes. Same auth and duplicate guards retained. All 19 tests pass, with an assertion verifying the marker in the stage request.

Added condition stage 6753280 (currently titled Условие 2) in existing funnel 293269. Condition: arbitrary input {{wheel_offer_clicked}} equals 1. True branch has no next step (stop); false branch goes to stage 6751107 (Шаг 5). Rewired delay 6751113 Next step from Шаг 5 to Условие 2. Delay remains exactly 3 minutes. Verified persisted condition, branches and delay next step after page reload. All messages, payment/product settings and other steps unchanged. Marker persists across app reopens; it is not reset at game entry.

Rollback: restore delay 6751113 Next step to Шаг 5 and Worker version 38c70909; leave detached condition for review or remove via normal UI recovery policy. Existing pending jobs may have been scheduled before this change; test on a fresh scenario entry. A reminder already sent before clicking cannot be recalled. A timer check and click happening simultaneously can race; this design checks immediately before dispatch, without a cross-system transaction.

Production handler verified to remain origin-protected. End-to-end Telegram verification of BOTH marker branches is pending. Direct stage delivery without the new marker was previously confirmed. Tester allowlist remains @dariamants; do not claim public launch or actual payment verification.


## All-user access enabled — 2026-12-15 11:18 UTC

User explicitly requested enabling the integration for every user rather than just the tester. Removed the Production TEST_TELEGRAM_USERNAME binding via Delete & Deploy. TEST_TELEGRAM_USER_ID was not configured. Cloudflare confirms active version ef22d8c1 at 100% traffic, Ready, with message Deleted Variable binding TEST_TELEGRAM_USERNAME. Runtime vars verified: INTEGRATION_ENABLED=true, LC_CHANNEL_ID=9191346395, LC_STAGE_ID=6751115. Both encrypted API secrets and PURCHASE_DB binding remain configured. Worker source, Telegram signature/expiry checks, exact-origin CORS, SQL duplicate guards and click marker unchanged.

Rollback only this access change by restoring version 3c747442 or adding TEST_TELEGRAM_USERNAME=dariamants again and deploying. Public-account Telegram smoke test and the two reminder branches still need factual verification; actual payments remain unexecuted.


## /start entry investigation baseline — 2026-12-15

User reports no response to plain /start at 14:21 Moscow in screenshot. Read-only inspection: funnel 293269 active, repeat launches enabled, no start words, default trigger 6751093 next stage Шаг 1 (6751092). Other two funnels: 226992 has no start words; 226991 has Карта and Расклад only. Thus plain /start is unassigned campaign-wide. No token, channel connection, or scenario edits have been made during diagnosis.

Intended minimal fix: assign /start to existing Wheel funnel, add a channel condition at standard entry so only channel 9191346395 reaches Шаг 1, with nonmatching branch ending. No new bots, no old-funnel modifications. Rollback: remove /start start word, restore default trigger next step to Шаг 1, detach the new entry guard. Preserve direct payment stage API and reminder guard.


## Entry investigation paused at user request

Created detached channel-condition stage 6753359 (Условие 3), current channel equals Колесо года 2027 Ольги Синициной; true -> Шаг 1, false -> end. It has NOT been connected to the standard trigger. Trigger remains directly connected to Шаг 1. /start has NOT been assigned. User requested that all future LeadConverter changes be clarified first; do not change or delete even this detached stage without agreement. This supersedes the earlier entry-fix plan.

## Card image recovery — 2026-12-15

User reports successful bot flow but a blank Strength image. Verified card-1.webp directly loads on GitHub Pages (750x1536) and another card loads in the published app; the iOS-specific reported blank state was not reproduced. Previous code started image loading only after spin completion and had no load/error handling. Exact device/network failure remains unconfirmed.

Published main commit 24a29ab864d89b7f8a6289bcf6520a7f3dd663ca. Selected card now starts loading during wheel spin; showCard reuses the in-flight/cached request. On failure one automatic retry occurs; slow or failed loading displays a status and a retry-image button. Manual retry only reloads the already selected image, never writes the game attempt or draws another card. Successful loading hides the status. Existing crop/layout preserved. Texts and purchase handler compared unchanged; daily limit and selection logic preserved. 22 tests pass, including slow response/late success, cached reuse and retry without reroll. All inline JavaScript parses.

Rollback main using backup/before-card-image-loading-20261215 (previous index blob 33866badc7262f02f7d816735b57a0b8c3c4e8df). No LeadConverter or Worker changes for this fix. Fresh Telegram/iOS verification remains needed. Local browser preview server was not reachable from the remote cloud browser; do not claim that local preview was visually tested.
