# Three gifts — secure selection and separate PDF delivery

## Deployment

The additive handler is `boxes-worker-addon.js`. `worker.mjs` is the complete merged script based on the actual Cloudflare version ef22d8c1, read on 2026-12-16. Its only change to the original handler is routing `/boxes/*` before the existing origin guard. Original `/purchase` code remains byte-identical.

1. Run `boxes-schema.sql` in the existing `PURCHASE_DB` D1 database. No purchase tables are changed. This migration is for an installation with no prior box_orders table; migrate deliberately if a previous schema was actually deployed.
2. Activate R2 in the Cloudflare dashboard. At audit time it was inactive and requested payment details and acceptance of billing terms; this needs the account owner's participation.
3. Create a PRIVATE bucket, e.g. `olga-wheel-guides-2027`. Keep r2.dev and custom-domain public access disabled. Add binding `BOXES_GUIDES` to the existing Worker.
4. Upload the three original PDFs unchanged: `guides/variant-1.pdf`, `guides/variant-2.pdf`, `guides/variant-3.pdf`. Code verifies each SHA-256 before sending. No PDF belongs in GitHub or Pages.
5. Deploy `worker.mjs` without changing current secrets or `PURCHASE_DB` binding. Existing secret `TELEGRAM_BOT_TOKEN` is reused. No new bot or Telegram webhook is created.

## LeadConverter — only the existing post-payment flow

Verified product: «Предсказание на 2027 год», 1 999 ₽, existing successful-payment flow «Выдача гайдов 2027 ТГ», funnel 293446. Its existing group action 6755221 adds «оплатил гайд колесо года». Do not change the product, payment confirmation, subscription check or pre-purchase messages.

Immediately after the verified paid entry, before the gift button, add a server webhook:

- POST `https://olga-wheel-api.dashamantsova13.workers.dev/boxes/activate`
- Content-Type: application/json
- Authorization: `Bearer ({channel.token})` (existing bot-token variable, rendered SERVER SIDE by LeadConverter; never copy its value into code or logs)
- JSON: `{"telegram_id":"{{user_id}}"}`
- Continue only after `{ok:true,activated:true}`; otherwise retry or display a support message. Do not attach the activation to a public button or start keyword.

Existing guide-selection message must use a Telegram WebApp button, not an ordinary URL or /start link:

`{"inline_keyboard":[[{"text":"🎁 Выбрать коробочку","web_app":{"url":"https://dashamantsova-lab.github.io/olga-wheel-2027/?mode=boxes"}}]]}`

Saved in the actual LC UI on 2026-12-16: added JSON POST activation to existing action 6755221, keeping its group action and next step. Filled the previously empty reply_markup in existing action 6755713 with the WebApp button. Payment configuration was not changed. Real execution is unverified until R2 activation, file upload and end-to-end test. Variable syntax `{{user_id}}` and existing channel-token syntax were observed in the current scenario.

## Contract

- `/boxes/status`: fresh signed Telegram initData, requires activated paid access. Restores immutable choice.
- `/boxes/choose`: signed initData + integer choice 1/2/3. Atomic choice only, NEVER sends a PDF.
- `/boxes/deliver`: signed initData only. Sends the server-owned variant as a Telegram document with the exact requested caption and actual signed first name. Ignores any client-provided destination/variant.
- `/boxes/activate`: server-only bearer authentication and Telegram ID; idempotent, does not reset choice or delivery.

Only the Pages origin is allowed for browser operations. `mode=boxes` is never proof of payment. The original Telegram validation retains all parameters except hash, including signature, and rejects duplicate keys and expired sessions.

## Delivery and retries

Atomic D1 claim prevents simultaneous sends. Confirmed delivery stores Telegram message_id and a row in `box_delivery_events` for future upsell tracking. No upsell is created.

An explicit Telegram `{ok:false}` allows retry with the same choice. A network timeout or malformed response is ambiguous: Telegram may already have sent the document. This state is held as `uncertain`, and the client asks the user to check the chat/contact Olga. It must NOT automatically resend. Telegram sendDocument has no application idempotency key, so exactly-once delivery plus blind retry after an unknown outcome cannot both be guaranteed. Review the actual chat before resolving an uncertain record: if sent, mark delivered and record its message_id; if definitely not sent, set delivery_state to retry. Never do this for other buyers without authorization.

## Preview and verification

`?mode=boxes-preview` and `boxes-preview.html` allow visual interactions without server requests, paid documents or production attempts. They expose only original first-page covers (all three source PDFs have the same author-designed cover).

Run `node --test tests/client.test.mjs tests/boxes.test.mjs`. PDF-dependent backend tests require original private PDFs under `private/` or `BOXES_FIXTURE_DIR`; those tests are skipped without fixtures. Never commit fixtures. Tests use in-memory SQLite and mocked Telegram. They are not a substitute for a real Telegram/payment test.

Rollback: `backup/before-boxes-delivery-20261216`, original main commit `2e7c2b616164dfbf47bebdc56f0d7f65b6ce8895`; original Worker version ef22d8c1. Added D1 tables can remain without affecting /purchase.

## Deployment observed on 2026-12-16

Worker deployed as active version `a6e9942e`, source copied back from editor and compared before deployment. D1 additive schema executed successfully. An unsigned live POST to `/boxes/status` returned 401 auth. R2 is still awaiting owner billing setup; no PDFs have been uploaded to Cloudflare yet. No real Telegram delivery or paid order was tested.

Mobile layout checked in published Chrome preview at 320/375/390/430px: no horizontal overflow. Physical iPhone Telegram test remains pending.
