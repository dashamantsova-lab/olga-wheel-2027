# Winter redesign — 2026-12-15

Published interface: realistic snowy forest and burgundy velvet curtains, textured blue/silver pearl and wine wheel sectors, raised metallic rim, gold details, light reading panels and matching buttons. Decorative WebP assets total 145,766 bytes. All nine sectors remain generated SVG elements; spinning remains interactive.

Rollback: restore `index.html` from branch `backup/before-realistic-winter-redesign-20261215` (commit `e9e19990f074f57efa7d14443b449960d3bf1554`). New assets can remain unused.

Validation:

- Existing cards array (all complete readings and mappings) is byte identical to baseline.
- Code from `function dayKey()` through `const scene=` is byte identical: daily limit, randomness, rotation, handlers, image loader, purchase requests and back buttons.
- Seven existing client tests pass against the redesigned index: both purchase CTAs, missing initData, errors/timeouts, concurrent clicks, image preload, image retry, slow image recovery.
- Published isolated preview inspected in Chrome at 320, 375, 390, 430 and 540 CSS px: no horizontal overflow, nine labels, touch buttons at least 52px. Wheel and button both initiate rotation and reveal dummy reading. Preview card image loads.
- Wheel, reading, exhausted attempts and existing boxes screens share the new CSS. `prefers-reduced-motion` disables decorative motion and shortens wheel transition.

The preview at `preview.html` contains dummy readings, uses in-memory storage, has no Telegram SDK or usable initData and has its purchase endpoint disabled. It cannot consume real attempts, reveal real readings through preview or send production purchase events. Its card image is the card back.

Not verified: real iPhone Telegram WebView, actual bot-message delivery after this redesign, live payment completion. Worker and LeadConverter were not modified. Prices, payment process and all original card images remain unchanged. Physical-device testing must be done in Telegram, with no payment required.

Run client checks: `node --test tests/client.test.mjs`.
