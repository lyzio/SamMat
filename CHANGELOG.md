# Changelog

## 2.23.0 – 2026-12-05
- **Hidden e-mail addresses.** The organiser sees only a hidden form (`an•••@firma.se`), also in mail errors. A logged-in site admin sees whole addresses.
- **Swish number warning.** If the number is changed during a round, the payment page, payment mails and the pay-when-ordering view warn the payer.
- **Organiser PIN has 6 digits** for new rounds. Existing rounds keep 4.
- **Undo.** A deleted order and an ended round are hidden but kept, and can be restored by the organiser or the site admin until the clean-up (`PURGE_DAYS` after the round's date).
- Deleting a place now also removes its ended rounds for good.
- A reminder that fell due while a round was ended is not sent after a restore if the food date has passed.
- Optional guide: Authelia in front of the admin pages (README, docs, `deploy/sammat.caddy`).
- The database gets new columns at start. No new `.env` settings.

## 2.22.0 – 2026-12-04
- **Admin password instead of the admin PIN.** At least 12 characters, chosen in `/admin`, stored as a scrypt hash. `ADMIN_PIN` works until a password is chosen.
- **Reset:** `podman exec sammat node reset-password.js` writes a new password to the container log.
- A change or reset logs out all other admin logins.
- Five wrong admin password tries block an address for 15 minutes.
- `ADMIN_PIN` is now optional: a new install without it writes a random password to the log.
- Test rounds ask for the admin password.

## 2.21.0 – 2026-12-03
- **Anonymous statistics.** When a round's date has passed, SamMat saves how many of each dish and drink were ordered: date, restaurant, name, quantity. No personal data and no link to a person or order. Only confirmed, not cancelled orders. Rounds already in the database are counted too. On by default; switched off and viewed in `/admin`.
- **Year in review** at `/aret`, open 20 December to 30 January, with a link on the start page. The number of ordered items is always shown; the admin ticks which other parts to show.
- **Test rounds.** "Testrunda" when starting a round (needs the admin PIN) or in `/admin`. Shows a TEST tag, sends no webhooks or new-round notices and is not counted. Mails and notification ways to orderers work as usual.
- **Notice of new lunch rounds** in the installed app, without an order or account. Follows the location/company filter, at most one notice per phone and hour. Off by default; switched on in `/admin`.
- Privacy page and the app guide updated. "Forget me" also removes the phone's new-round notice.
- Fix: the organiser's page stopped loading halfway when mail was configured, so "The food is here", the payment mails and the settings were missing (since 2.20.0).
- No new `.env` settings.

## 2.20.1 – 2026-12-02
- Fix: the webhook "Add" button (and Save) in `/admin` did nothing once a notification channel existed, because the webhook list also picked up the channel rows. It now only reads the webhook rows. (The bug came with notification channels in 2.15.0.)

## 2.20.0 – 2026-12-02
- New way to pay: **"Arrangören betalar" / "Organiser pays"**, next to "after the food" and "when ordering". Use it to treat colleagues or to count who comes (for example a Christmas buffet). The form is the ordinary order, but nothing is asked from the people: no Swish, no payment page, no payment mail or reminder, and no Swish number is needed to start the round.
- Notification fees in such a round are free for the people, but the organiser owes them to the site owner as usual, so the "fees to forward" box and the fee mail still appear.
- The organiser's page says "Organiser pays", shows the number of people signed up, and hides the payment parts.

## 2.19.0 – 2026-12-02
- **Several ways to be notified.** The choice is now checkboxes: e-mail is always ticked (and cannot be unticked), and the person can add any of the other ways. Every paid way costs its own price and the prices are added. If one way fails, only that way's fee is removed; the others still count.
- **E-mail always goes out** for "Maten är här", and the extra ways are sent in addition (before, a chosen channel replaced the mail unless it failed).
- **The organiser can switch off the ways that cost money** in a round (when starting it, and later in the round settings). A way that is switched off is removed from orders already made, together with its fee. Free ways cannot be switched off.
- Orders made before now are converted when the server starts.

## 2.18.0 – 2026-12-02
- New webhook format **Signal (group, direct)**: SamMat sends straight to your Signal API (address, sender number, a `group.…` id), so Apprise is not needed. Groups only. Same checks as the Signal channel (cut-off group ids are refused, `signal://` addresses are accepted), and a failed test shows what the service answered.
- A Signal webhook can hold the group's name and its **open invitation link**. The start page then shows "Gå med i gruppen … för att få notiser om öppnade lunchrundor samt aviseringar" with the link, only when the webhook's location/company filter fits the chosen filter.

## 2.17.1 – 2026-12-02
- "No fee" on a round now means only that the organiser does not forward the notification fees to the site owner (the fee box and the fee mail are hidden). People still pay the notification price as usual. Before, the mark wrongly made notifications free for people.
- `/admin`: when you press "Add" under Webhooks, the new row is scrolled into view and focused.

## 2.17.0 – 2026-12-02
- New notification channel type **Web notification** (admin sets name, hint, price, active; no address needed). People who choose it must first save SamMat to their phone as an app; the form shows an info text, a link to the new guide `/guide/app` (Swedish/English, iPhone and Android) and a button to turn notifications on.
- The mail always goes out; the web notification is an extra. If the phone address is dead (404/410) or refused, the fee is removed and the mail is still sent.
- A web notification also goes with the payment mail (automatic reminder, organiser's payment mail, pay-now mail) and opens the payment page. A failure there has no effect on fees.
- **Order code**: every order gets a random six-digit code, unique within its round. It shows after ordering, on the change page and in the confirmation mail. Entering it under "Har du en kod?" on the round page opens the order with the same rights as the change link, while the round is open. Five wrong tries from one address block that address for 15 minutes. Existing orders get codes when the server starts.
- Web notifications can only be switched on in the order form and the change page (in the app); the confirm and reminder pages from mail say to turn it on in the app with the code.
- A short text under the notification choice explains that fees go to running the notification services and paying for messages (only when a channel has a price).
- Privacy page: the order code and the stored notification address are described.

## 2.16.3 – 2026-12-02
- A test page for web push notifications, `/pushtest`, reached from a small link in `/admin` (so it can be opened inside the Home Screen app). It asks for permission, creates a notification address in the browser and sends one test notification. Nothing is stored on the server and orders are not touched. Only the push services of the big browsers are accepted as destinations, with a limit of 10 tests per 10 minutes per address.
- The service worker now shows pushed notifications and opens the app when one is tapped. VAPID keys are created once and kept in the database.
- This is groundwork for a possible web-notification channel; it is not offered to orderers.

## 2.16.2 – 2026-12-02
- Clearer Signal setup: when a notification fails (and in the Test button) SamMat now shows what the service answered, e.g. "HTTP 400: Invalid identifier …".
- An Apprise-style address `signal://host:port/` is accepted for a Signal channel and saved as `http://host:port`. Other wrong addresses say they must start with `http://` or `https://`.
- A Signal group id that looks cut off (a missing final `=`) is refused with an explanation, in the form and in the Test button.
- `/admin`: no place is preselected any more ("– Choose a place –"), so a long menu no longer pushes the page down.

## 2.16.1 – 2026-12-02
- The organiser gets the notification-fee Swish QR by mail: automatically once per round after "Food is here", and a new "Email me this" button in the fee box resends it any time (shows when it was last sent). The mail is in the round's language and shows the total, count per channel, the QR, a Swish link, and number + message. Without an admin fee number it states the total and that the number is missing. Not sent for "No fee" rounds or rounds without fees; failed notifications are not counted.

## 2.16.0 – 2026-12-02
- Forwarding the notification fees: the admin enters a Swish number for the fees in `/admin`. The organiser's page shows a "Notification fees to forward" box (only when the round has fees and is not free): the total, a count per channel, and a Swish QR code and button to the admin's number. Orderers still pay one amount to the organiser. The total counts fees owed by live orders (paid or not); failed notifications carry no fee.
- The round's "Free" box in `/admin` is now called "No fee" and explained: no notification fee is added, so the organiser has nothing to forward.

## 2.15.1 – 2026-12-02
- A type per notification channel: **Signal (direct)** to a `bbernhard/signal-cli-rest-api` container (`POST /v2/send`; sender number, and a fixed recipient, a `group.<id>` or `{number}`), **ntfy** (direct), **JSON webhook** (direct) or **Apprise** (as before). Channels saved by 2.15.0 become Apprise automatically.
- Phone-number channels (`{number}`) are possible for Signal and Apprise. The admin page shows only the fields each type needs. The Test button works for every type.
- Everything else as in 2.15.0: price, free rounds, fallback to mail with the fee removed.

## 2.15.0 – 2026-12-02
- Notification channels with a price: "The food is here" can reach a person through a channel they choose. Channels are set up by the admin (max 5; name sv/en, hint sv/en, Apprise address, target, price per notification, active) and sent through Apprise, so Signal group, Signal to a number, SMS and anything else Apprise supports are just more channels. Mail is always there, free and the default.
- The target is either fixed (e.g. a group, nothing to fill in) or a template with `{number}` (the person gives a phone number; checked and normalised, 070… becomes +46…).
- Only "Maten är här" uses the chosen channel (one message per person naming their order). Confirmation, reminder and payment mails always go as mail.
- The price is added to the person's amount as its own line ("Avisering – SMS: 3 kr"), also in the payment mail and on the payment page. In `/admin` the owner can mark a round as free: no notification fee there.
- If sending fails (or the channel was switched off), the person gets the mail instead and the fee is removed.
- The choice can be changed in the order form, and on the confirm page and the reminder page while ordering is open.
- Phone numbers are stored only on the order, deleted with it, listed on the privacy page, and never sent to webhooks. Webhooks are unchanged.
- With no channels set up everything works as in 2.14.0.

## 2.14.0 – 2026-12-02
- Order numbers are given when ordering closes, not before. While the round is open there is no number; at close the live orders are numbered from #1, sorted by dish, size, add-ons, removals and name, so identical orders end up next to each other. On reopen the numbers already given stay and new orders get the next free ones; an order approved or restored after close also gets the next free number. Organiser routes use an internal reference, so nothing breaks.
- Optional maximum number of orders per round (set when creating or in the round settings). Counts every order that is not cancelled, enforced by the server. A full round shows a "full" message instead of the form.
- Size as its own category: sizes per place (and per dish), one standard, price is a supplement to the dish price. Only non-standard sizes are written in order lists and mails. Paste menu: `[Storlek]` / `[Size]` section, `*Normal` marks the standard size, `Stor +20` is a supplement. Sizes are translated like other menu texts and remembered in "same as last time".
- High-priority headers (X-Priority / Importance) on "Maten är här" and the confirmation mail. Note: headers help only a little with spam filters; the real fix is SPF/DKIM/DMARC for the sending domain.

## 2.13.0 – 2026-11-30
- Optional translation (sv <-> en) of menu texts, place notes, round names, shared-cost labels and the organiser's extra line in mails. Off by default; set `TRANSLATE_PROVIDER` (`libretranslate` or `deepl`), `TRANSLATE_URL` and `TRANSLATE_KEY`. Texts are translated once when saved. Pages and mails use the viewer's language, with a small "auto-translated" note on pages. The admin and the organiser can correct translations, and "Translate all now" fills in existing menus. Names, e-mails and what orderers type are never sent; the restaurant's order list shows the original.

## 2.12.0 – 2026-11-30
- Confirm the order by e-mail, on by default (`VERIFY_ORDERS=0` turns it off; always off without SMTP). The mail has Confirm and Cancel, and nothing changes until a button is pressed on the page. Until confirmed, the order is not shown on the page, is not in the order list, gets no share of the shared cost and no food or payment mails. With "pay when ordering", Swish details come after confirming. "Send again" button; a changed address must be confirmed again. The organiser sees unconfirmed orders and can approve or remove them, also after closing. Orders from before the upgrade count as confirmed.
- A required checkbox about rights, consent and content when adding a picture (upload or link), also enforced by the server.

## 2.11.0 – 2026-11-30
- A picture for everyone in the payment mail:
  - Linked photos are downloaded once when saved and stored like uploads, so they get the polaroid postcard too. Safety rules: https only, no addresses inside the server's own network (checked at connection time, also after redirects), at most 8 MB and 5 seconds, and the file must really be JPG/JPEG, GIF or PNG (checked on the content; an animated GIF becomes its first frame). Max 10 link downloads per IP per 10 minutes. On failure the person is told why and asked to upload instead; the order is still saved.
  - Links saved before this version are fetched with the same rules when the payment mail is sent.
  - No photo: a small post-it picture in the note's colour and handwriting, brown packing tape, saying "Tyvärr valde du inte en bild, så därför kan ingen se dig och du får inget minne" (English mails: "Sorry, you didn't pick a picture, so nobody can see you and you get no keepsake").
- The container image is built for amd64 only (2.10.3 decision): no more QEMU/arm64 build failures, and faster builds.

## 2.10.2 – 2026-11-30
- Postcard caption follows the name: if "date – name" fits on one line it stays one line, otherwise date / name (bold, biggest) / dish on three lines. Hands without a bold weight get a faux-bold name.

## 2.10.1 – 2026-11-30
- The polaroid in the payment mail is now a printable postcard: hagaki size, 100 × 148 mm at 300 dpi (1181 × 1748 px). The caption is "date – name" with only the dish below it (no add-ons or removals), and each line shrinks to fit on one row.

## 2.10.0 – 2026-11-27
- Companies can have e-mail domains (e.g. `acme.se, acme.com`). In that company's rounds only those addresses (and subdomains) can order or save changes. Empty = anyone. The order form shows which domains apply.

## 2.9.1 – 2026-11-27
- If sharp can't load on a platform, the server still starts and the payment mail goes out without the polaroid.

## 2.9.0 – 2026-11-27
- Uploaded a photo? The payment mail includes your polaroid as a keepsake, rendered on the server (sharp) with the same film look and handwriting as your note.

## 2.8.4 – 2026-11-27
- Notes: the name is centred and the order left-aligned. About a third of the plain notes are post-its without tape, with the bottom edge curling up.

## 2.8.3 – 2026-11-27
- Handwritten notes: Caveat, Kalam, Patrick Hand or Architects Daughter (served locally from @fontsource). The hand follows the person's name, so the same person always writes the same way. Name and dish are centred.

## 2.8.2 – 2026-11-27
- The tape on the notes varies per order: angle, position, length, tint (clear, frosted, brown packing tape, yellowed) and straight or torn edges.

## 2.8.1 – 2026-11-27
- Eight film looks on the polaroids instead of four: warm fade, old brown with scratches, 70s cyan-magenta, grainy black & white, expired film, lomo, yearbook and old cinema (letterbox + dust). Film grain on every photo.

## 2.8.0 – 2026-11-27
- Photo on your note: upload one (shrunk to a small JPEG in the browser, stored in `<data>/photos/`) or paste an https link. The note becomes a polaroid with an old film look, which varies between four looks. It can be changed or removed with the edit link, and is deleted with the order and the round. `PHOTOS=0` turns it off.
- Fix: the start page no longer jumps straight into the round when exactly one is open, so you can always start a new one.

## 2.7.0 – 2026-11-27
- Teams Workflows / Power Automate in tenants that do not allow "Anyone": set `FLOW_TENANT_ID`, `FLOW_CLIENT_ID` and `FLOW_CLIENT_SECRET` (an Entra app). SamMat then signs those webhook calls with a client-credentials token.
- Webhook option "Skicka med deltagarna" (teams/json): on "food is here" and "round closed" the payload gets `people` (name, email, order, language and a ready message in their language), for a private Teams message to each person. The privacy page mentions it when it is on.
- "Maten är här" works without mail configured (webhooks only).

## 2.6.4 – 2026-11-27
- Teams Workflows: clearer error on HTTP 401/403 (the trigger must allow "Anyone"), with a hint in `/admin`. README shows how to send to a person privately.

## 2.6.3 – 2026-11-26
- With `CREATE_PIN` set, `/ny` starts with a page holding only the PIN (one box per digit, paste works, submits when full). The form shows only after a correct PIN, and a remembered PIN skips the step. New endpoint `POST /api/create-pin`, with the same lockout as other PINs.

## 2.6.2 – 2026-11-26
- Footer on every page with a link to the docs site and to GitHub issues for bug reports.
- Docs: how to reach an unexposed Apprise/ntfy container over a shared network.

## 2.6.1 – 2026-11-26
- Webhook formats `ntfy` (topic URL) and `apprise` (Apprise API `/notify/<key>`). Credentials in the URL (`user:pass@` → Basic, `:token@` → Bearer) are sent as an Authorization header.
- Logo label "ADMIN" in the logo font, behind the logo. The drinks hint text is removed.

## 2.6.0 – 2026-11-26
- Drinks as their own category with quantity (+/−). They are summed at the bottom of the order list ("Dricka (hämtas själv)"), since everyone picks them up themselves.
- Add-ons and removals can be limited to certain dishes; the order form only shows what fits the chosen dish.
- Change or cancel your own order with a link shown after ordering (no mail needed), until ordering closes. The browser remembers it ("Dina beställningar här").
- Admin: paste a whole menu (`[Rätter]`, `[Dricka]`, `[Tillval]`, `[Bortval]`, `+…`, `-…`), with a preview. Contact details per place (phone, address, menu link, note), shown to whoever runs a round.
- Swedish/English: SV | EN toggle on every page (first visit follows the browser), server errors, and mails in each recipient's language. Webhooks have their own language setting.
- Optional `CREATE_PIN` to start rounds; per-IP order limit (`ORDER_LIMIT`, 20 per 10 min).
- Built-in daily backup to `<data>/backups/`, kept `BACKUP_DAYS` (7; 0 = off).
- Free-text field: "Valfri bortval eller allergier".

## 2.5.0 – 2026-11-26
- Companies (e.g. an office hotel): a round is for one company or "Alla i huset". Company picker on the start page next to the location picker, chosen when starting a round, changeable in the round settings.
- Webhooks can be limited to companies (each company's own Teams channel). Company shown in webhook text and JSON.
- It is a filter, not access control: "Alla företag" shows every round.

## 2.4.0 – 2026-11-26
- Locations (offices/cities): a place belongs to one location, or none (shown everywhere). Location picker on the start page and in "Starta en sambeställning", remembered per browser.
- Webhooks can be limited to certain locations, e.g. one Teams channel per office.
- Fixed duplicated place name in webhook text for rounds without their own name.

## 2.3.0 – 2026-11-26
- New look: "SamMat" logo in Bangers, headings in Bitter, text in Nunito Sans (all served locally via @fontsource).
- Logo as an inline image in every mail; favicon and app icon.
- Installable as an app (PWA): "Installera" button in Chrome/Edge/Android, instructions for Safari on iPhone/iPad/Mac. Shown on the start page and after ordering; can be dismissed.

## 2.2.0 – 2026-11-26
- Shared cost (e.g. delivery) split equally over everyone who ordered; payments are tracked as amounts, so a later change only asks for the difference.
- Optional automatic payment reminder (2 h / 4 h / 24 h / 48 h after the payment mail).
- "Samma som förra gången": opt-in, keyed on e-mail (HMAC, not stored in clear) + name + place; `/integritet` explains what is stored and has "Glöm mig".
- Webhooks for Teams (Workflows), Slack, Discord or plain JSON: new round, round closed, food is here.
- The free-text field is now "Valfri bortval eller allergier".
- No provider defaults in the code: SMTP and the public address come only from the env file.

## 2.1.0 – 2026-11-26
- Dated rounds (up to 60 days ahead), reminder mail (day before / same morning / custom) with optional confirm/cancel.
- Pay before (Swish right after ordering) or after (payment mail) – chosen per round.
- Rounds are purged a set number of days after their date.

## 2.0.0 – 2026-11-26
- Anyone can start a round; random PIN per round, admin PIN for places and menus.
- Several rounds at once, auto close, order list mailed to the creator.
- Note wall on the order page.

## 1.2.1 – 2026-11-25
- Plain white mails, Swish QR embedded in the payment mail.

## 1.2.0 – 2026-11-25
- Mail (food is here / payment), receipt price per order, Swish number per round, dark theme.

## 1.0.0 – 2026-11-25
- First version: one round, order list, Swish QR.
