// SamMat – sambeställning av mat med Swish
// Copyright (C) 2026 Oliver Sundström
// SPDX-License-Identifier: AGPL-3.0-or-later
// Source: https://github.com/lyzio/SamMat
'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
// sharp is only needed for the mail polaroid; if it can't load on this platform, the mail goes without it
let renderPolaroid = async () => null;
let renderNoPhoto = async () => null;
let sharpLib = null;
try { ({ renderPolaroid, renderNoPhoto } = require('./lib/polaroid')); sharpLib = require('sharp'); } catch (e) { console.error('Polaroid i mejl avstängt:', e.message); }
const { fetchImage } = require('./lib/fetchimage');
const { createTranslator } = require('./lib/translate');
const Database = require('better-sqlite3');
const QRCode = require('qrcode');
const webpush = require('web-push');
const adminPass = require('./lib/adminpass');
const nodemailer = require('nodemailer');

// ---------- Config ----------
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'sammat.db');
const ADMIN_PIN = String(process.env.ADMIN_PIN || process.env.ADMIN_PASSWORD || '').trim();
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, ''); // set this in production (links in mails)
const PURGE_DAYS = Number(process.env.PURGE_DAYS || 7); // rounds older than this are ended and deleted
const MAX_ACTIVE_ROUNDS = Number(process.env.MAX_ACTIVE_ROUNDS || 30);
const FAVORITE_DAYS = Number(process.env.FAVORITE_DAYS || 180);
const CREATE_PIN = String(process.env.CREATE_PIN || '').trim();
// Optional: Entra app (client credentials) for Teams Workflows / Power Automate triggers that only accept users in the tenant
const FLOW_AUTH = {
  tenant: String(process.env.FLOW_TENANT_ID || '').trim(),
  clientId: String(process.env.FLOW_CLIENT_ID || '').trim(),
  secret: String(process.env.FLOW_CLIENT_SECRET || '').trim(),
  scope: String(process.env.FLOW_SCOPE || 'https://service.flow.microsoft.com//.default').trim(),
  tokenUrl: String(process.env.FLOW_TOKEN_URL || '').trim() // optional override (other clouds)
};          // optional: PIN needed to start a round
const PHOTOS = !/^(0|false|off|no)$/i.test(String(process.env.PHOTOS ?? '1').trim()); // photo on the note (upload or link)
const BACKUP_DAYS = Number(process.env.BACKUP_DAYS ?? 7);                 // daily backup kept this many days; 0 = off // "same as last time" is kept this long after the last order
const SESSION_HOURS = 24;

// 2.22.0: the PIN is only used until an admin password has been chosen
const PIN_USABLE = ADMIN_PIN.length >= 4 && ADMIN_PIN !== 'CHANGE_ME';

// ---------- Mail ----------
const SMTP = {
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || 587),
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.MAIL_FROM || ''
};
const mailConfigured = Boolean(SMTP.host && SMTP.user && SMTP.pass && SMTP.from && !SMTP.pass.startsWith('PASTE_'));
const transporter = mailConfigured
  ? nodemailer.createTransport({
      host: SMTP.host, port: SMTP.port, secure: SMTP.port === 465,
      auth: { user: SMTP.user, pass: SMTP.pass }, pool: true, maxConnections: 2, rateLimit: 10
    })
  : null;
// v2.12.0: a new order must be accepted from a mail to the given address. Needs mail, so it is off without SMTP.
const VERIFY = mailConfigured && !/^(0|false|off|no)$/i.test(String(process.env.VERIFY_ORDERS ?? '1').trim());
console.log(`Mejlbekräftelse av beställningar: ${VERIFY ? 'på' : 'av'}`);
console.log(mailConfigured ? `Mejl: ${SMTP.host}:${SMTP.port} som ${SMTP.from}` : 'Mejl: ej konfigurerat (SMTP_* / MAIL_FROM saknas)');

// Every mail gets the logo as an inline image (web fonts don't work reliably in mail clients)
const LOGO = { filename: 'sammat.png', path: path.join(__dirname, 'public', 'img', 'logo-mail.png'), cid: 'sammatlogo', contentDisposition: 'inline' };
function sendMail(opts) {
  return transporter.sendMail({ from: SMTP.from, ...opts, attachments: [LOGO, ...(opts.attachments || [])] });
}

// ---------- Database ----------
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');
db.pragma('secure_delete = ON'); // deleted orders/e-mails are overwritten in the file

// v1.x had one global round (active_session) and orders without round_id – drop those (ephemeral data).
const oldOrders = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='orders'").get();
if (oldOrders && !db.prepare('PRAGMA table_info(orders)').all().some((c) => c.name === 'round_id')) {
  db.exec('DROP TABLE orders; DROP TABLE IF EXISTS active_session;');
  console.log('Migrering: gamla beställningar (v1) raderade.');
}

db.exec(`
  CREATE TABLE IF NOT EXISTS places (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS menu_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0)
  );
  CREATE TABLE IF NOT EXISTS place_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('addon', 'removal')),
    name TEXT NOT NULL,
    price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0)
  );
  CREATE TABLE IF NOT EXISTS rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    pin TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    place_id INTEGER NOT NULL REFERENCES places(id),
    swish_number TEXT NOT NULL,
    creator_name TEXT NOT NULL DEFAULT '',
    creator_email TEXT NOT NULL DEFAULT '',
    food_eta TEXT NOT NULL DEFAULT '',      -- "HH:MM", shown only
    close_at TEXT,                          -- ISO, orders close automatically
    is_open INTEGER NOT NULL DEFAULT 1,
    mail_orders INTEGER NOT NULL DEFAULT 0, -- mail the order list to the creator when closed
    orders_mailed_at TEXT,
    next_nr INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    nr INTEGER NOT NULL,
    customer_name TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    item_name TEXT NOT NULL,
    base_price INTEGER NOT NULL,
    addons_text TEXT NOT NULL DEFAULT '',
    removals_text TEXT NOT NULL DEFAULT '',
    total_price INTEGER NOT NULL,
    final_price INTEGER,
    paid INTEGER NOT NULL DEFAULT 0,
    pay_token TEXT NOT NULL UNIQUE,
    food_mail_at TEXT,
    pay_mail_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (round_id, nr)
  );
`);

// Columns added in v2.1 (dated rounds, reminders, confirm/cancel)
function addCols(table, cols) {
  const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  for (const [col, def] of cols) if (!have.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addCols('rounds', [
  ['event_date', 'TEXT'],          // YYYY-MM-DD the food is for
  ['reminder_at', 'TEXT'],         // ISO, reminder mail to everyone who ordered
  ['reminder_sent_at', 'TEXT'],
  ['confirm', 'INTEGER NOT NULL DEFAULT 0'], // reminder asks people to confirm or cancel
  ['pay_mode', "TEXT NOT NULL DEFAULT 'after'"] // 'after' = payment mail after the food, 'before' = Swish right after ordering
]);
addCols('orders', [['confirmed_at', 'TEXT'], ['cancelled_at', 'TEXT'], ['reminder_mail_at', 'TEXT']]);

// v2.2: shared cost, paid amounts, automatic payment reminder
addCols('rounds', [
  ['shared_cost', 'INTEGER NOT NULL DEFAULT 0'],       // e.g. delivery fee, split equally over active orders
  ['shared_label', "TEXT NOT NULL DEFAULT ''"],
  ['pay_remind_hours', 'INTEGER NOT NULL DEFAULT 0']   // 0 = off; else one reminder this many hours after the payment mail
]);
addCols('orders', [['paid_amount', 'INTEGER NOT NULL DEFAULT 0'], ['pay_remind_at', 'TEXT']]);
db.exec('UPDATE orders SET paid_amount = COALESCE(final_price, total_price) WHERE paid = 1 AND paid_amount = 0');

// v2.2: "same as last time" (opt-in) and settings (webhooks, hash salt)
db.exec(`
  CREATE TABLE IF NOT EXISTS favorites (
    email_hash TEXT NOT NULL,          -- HMAC of the e-mail, the address itself is not stored
    place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    name_lc TEXT NOT NULL,             -- lookup needs name + e-mail
    item_name TEXT NOT NULL,
    addons TEXT NOT NULL DEFAULT '[]', -- JSON array of names
    removals TEXT NOT NULL DEFAULT '[]',
    custom TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (email_hash, place_id)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
// v2.4: locations (offices/cities). A place belongs to one location, or none = shown everywhere.
db.exec('CREATE TABLE IF NOT EXISTS locations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)');
addCols('places', [['location_id', 'INTEGER REFERENCES locations(id) ON DELETE SET NULL']]);
const listLocations = () => db.prepare('SELECT id, name FROM locations ORDER BY name COLLATE NOCASE').all();

// v2.5: companies (e.g. an office hotel). A round is for one company, or none = everyone in the building.
db.exec('CREATE TABLE IF NOT EXISTS companies (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)');
addCols('rounds', [['company_id', 'INTEGER REFERENCES companies(id) ON DELETE SET NULL']]);
addCols('companies', [['domains', "TEXT NOT NULL DEFAULT ''"]]); // v2.10: "acme.se,acme.com" – only these e-mails may order in the company's rounds
// v2.6: drinks (own category, with quantity), add-ons per dish, editable orders
addCols('menu_items', [['category', "TEXT NOT NULL DEFAULT 'main'"]]);   // 'main' | 'drink'
addCols('place_options', [['applies_to', 'TEXT']]);                      // JSON array of menu item ids; NULL = all dishes
addCols('orders', [
  ['extras_text', "TEXT NOT NULL DEFAULT ''"],   // "2× Coca-Cola, 1× Loka"
  ['extras', "TEXT NOT NULL DEFAULT '[]'"],      // JSON [{name, qty, price}]
  ['selection', 'TEXT'],                          // JSON of what was picked (ids), to prefill the edit form
  ['lang', "TEXT NOT NULL DEFAULT 'sv'"],
  ['updated_at', 'TEXT']
]);
addCols('favorites', [['extras', "TEXT NOT NULL DEFAULT '[]'"]]);
addCols('orders', [['photo', 'TEXT']]); // v2.8: <hex>.jpg in PHOTO_DIR, or an https:// link
addCols('rounds', [['lang', "TEXT NOT NULL DEFAULT 'sv'"]]); // language of the creator (their mails)
// v2.6: contact info per place (shown to everyone in a round: phone, address, menu link, note)
addCols('places', [['phone', "TEXT NOT NULL DEFAULT ''"], ['address', "TEXT NOT NULL DEFAULT ''"], ['url', "TEXT NOT NULL DEFAULT ''"], ['note', "TEXT NOT NULL DEFAULT ''"]]);

// v2.12.0: verified_at = accepted by mail (or approved by the organiser). verify_token is only ever sent by mail:
// pay_token is known by the orderer's browser, so it must not be able to confirm.
const hadVerified = db.prepare('PRAGMA table_info(orders)').all().some((c) => c.name === 'verified_at');
addCols('orders', [['verified_at', 'TEXT'], ['verify_token', 'TEXT'], ['verify_mail_at', 'TEXT'], ['verify_mail_count', 'INTEGER NOT NULL DEFAULT 0']]);
if (!hadVerified) db.exec('UPDATE orders SET verified_at = created_at'); // orders from before the upgrade count as confirmed
if (!VERIFY) db.prepare('UPDATE orders SET verified_at = ? WHERE verified_at IS NULL').run(new Date().toISOString());
// 2.23.0: an order deleted by the organiser and an ended round are only marked, so they can be restored until the normal clean-up.
// swish_changed_at: the Swish number was changed, so everyone who is asked to pay gets a warning.
addCols('orders', [['deleted_at', 'TEXT']]);
addCols('rounds', [['ended_at', 'TEXT'], ['swish_changed_at', 'TEXT']]);
// An order that counts: not deleted, not cancelled and confirmed
const LIVE = 'deleted_at IS NULL AND cancelled_at IS NULL AND verified_at IS NOT NULL';

// v2.14.0: nr = internal arrival number (never shown, stable); num = the number people see, given when ordering closes
const hadNum = db.prepare('PRAGMA table_info(orders)').all().some((c) => c.name === 'num');
addCols('orders', [['num', 'INTEGER'], ['size_text', "TEXT NOT NULL DEFAULT ''"]]);
if (!hadNum) db.exec('UPDATE orders SET num = nr'); // orders from before keep the numbers they have
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS orders_num ON orders (round_id, num) WHERE num IS NOT NULL');
addCols('rounds', [['max_orders', 'INTEGER']]);
db.exec(`CREATE TABLE IF NOT EXISTS place_sizes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  place_id INTEGER NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
  is_default INTEGER NOT NULL DEFAULT 0,
  applies_to TEXT
)`);
addCols('favorites', [['size', "TEXT NOT NULL DEFAULT ''"]]);

// v2.15.0: notification channels. Order keeps the choice (channel id, number, locked price) and whether sending failed.
addCols('orders', [['notify_channel', 'INTEGER'], ['notify_number', 'TEXT'], ['notify_price', 'INTEGER NOT NULL DEFAULT 0'], ['notify_failed_at', 'TEXT'], ['notify_push', 'TEXT'], ['code', 'TEXT'], ['notify_list', 'TEXT']]);
addCols('rounds', [['off_channels', 'TEXT']]);
// 2.19.0: an order keeps a list of chosen notification channels [{c: channel id, p: price when chosen, f: failed-at or null}]. Orders from before get it here.
for (const o of db.prepare("SELECT id, notify_channel, notify_price, notify_failed_at FROM orders WHERE notify_list IS NULL").all()) {
  db.prepare('UPDATE orders SET notify_list = ? WHERE id = ?').run(JSON.stringify(o.notify_channel ? [{ c: o.notify_channel, p: o.notify_price || 0, f: o.notify_failed_at || null }] : []), o.id);
}
addCols('rounds', [['free_notify', 'INTEGER NOT NULL DEFAULT 0'], ['fee_mail_at', 'TEXT'], ['fee_auto_at', 'TEXT']]);
// v2.17.0: a six-digit code per order, unique within its round. Lets a person open their order on another device.
function newCode(roundId) {
  const used = new Set(db.prepare('SELECT code FROM orders WHERE round_id = ? AND code IS NOT NULL').all(roundId).map((x) => x.code));
  for (;;) { const c = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); if (!used.has(c)) return c; }
}
for (const x of db.prepare('SELECT id, round_id FROM orders WHERE code IS NULL').all()) db.prepare('UPDATE orders SET code = ? WHERE id = ?').run(newCode(x.round_id), x.id);

// v2.21.0: test rounds, anonymous statistics (no link to a round, order or person) and the notice of new lunch rounds
addCols('rounds', [['is_test', 'INTEGER NOT NULL DEFAULT 0'], ['stats_at', 'TEXT']]);
db.exec(`
  CREATE TABLE IF NOT EXISTS stats (
    event_date TEXT NOT NULL,   -- the round's date
    restaurant TEXT NOT NULL,
    item TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dish', 'drink')),
    qty INTEGER NOT NULL,
    PRIMARY KEY (event_date, restaurant, item, kind)
  );
  CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY,
    sub TEXT NOT NULL,          -- the browser's notification address and keys
    location_id INTEGER,        -- the start page's filter; NULL = all
    company_id INTEGER,
    lang TEXT NOT NULL DEFAULT 'sv',
    seen_at TEXT NOT NULL,      -- last time the app was opened
    sent_at TEXT,               -- last notice, for at most one an hour
    pending TEXT NOT NULL DEFAULT '[]'  -- round ids waiting for the hour to pass
  );
`);

const splitDomains = (s) => String(s || '').split(',').map((d) => d.trim()).filter(Boolean);
const listCompanies = () => db.prepare('SELECT id, name, domains FROM companies ORDER BY name COLLATE NOCASE').all()
  .map((c) => ({ ...c, domains: splitDomains(c.domains) }));
// "@Acme.se, acme.com ; sub.acme.se" → "acme.se,acme.com,sub.acme.se" (or an error for anything that isn't a domain)
function parseDomains(v) {
  const list = String(Array.isArray(v) ? v.join(',') : v || '').split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  const bad = list.find((d) => !/^(?=.{3,120}$)([a-z0-9](-*[a-z0-9])*\.)+[a-z]{2,}$/.test(d));
  if (bad) return { error: bad };
  return { value: [...new Set(list)].slice(0, 10).join(',') };
}
// An e-mail fits if its domain is one of the list, or a subdomain of one (mail.acme.se fits acme.se)
const emailFitsDomains = (email, domains) => {
  if (!domains.length) return true;
  const d = String(email).split('@').pop().toLowerCase();
  return domains.some((x) => d === x || d.endsWith('.' + x));
};
const companyIdOr = (v) => { const id = v ? toInt(v) : null; return id && db.prepare('SELECT 1 FROM companies WHERE id = ?').get(id) ? id : null; };

const getSetting = (k, d = null) => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : d; };
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
if (!getSetting('hash_salt')) setSetting('hash_salt', crypto.randomBytes(32).toString('hex'));
// New install without a PIN: make a password and show it once in the log
if (!adminPass.hasPassword(db) && !PIN_USABLE) {
  const first = adminPass.generate();
  adminPass.save(db, first);
  console.log(`SamMat: admin password for /admin: ${first}  (change it after logging in)`);
}
const emailHash = (email) => crypto.createHmac('sha256', getSetting('hash_salt')).update(String(email).trim().toLowerCase()).digest('hex');
db.exec("UPDATE rounds SET event_date = substr(created_at, 1, 10) WHERE event_date IS NULL");

// ---------- Optional translation of typed texts (v2.13.0) ----------
const tr = createTranslator(db);

// ---------- Language (sv default, en) ----------
const langOf = (req) => (String(req.get('x-lang') || '').toLowerCase() === 'en' ? 'en' : 'sv');
const T = (req, sv, en) => (langOf(req) === 'en' ? en : sv);

// ---------- Helpers ----------
const clean = (v, max = 80) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
const toInt = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : NaN; };
const isEmail = (s) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(s);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// ---------- Notification channels (v2.15.0) ----------
// Admin-defined channels sent through an Apprise API. Mail is always there, free, and the default (it is not in this list).
const MAX_CHANNELS = 5;
// Types (2.15.1): apprise (as in 2.15.0, the default for older channels), signal (direct to signal-cli-rest-api), ntfy, json
const CHANNEL_TYPES = ['signal', 'ntfy', 'json', 'apprise', 'webpush']; // webpush (2.17.0): browser notification, always in addition to the mail
const getChannels = () => { try { return JSON.parse(getSetting('channels', '[]')).map((c) => ({ ...c, type: CHANNEL_TYPES.includes(c.type) ? c.type : 'apprise' })); } catch { return []; } };
const channelById = (id) => getChannels().find((c) => c.id === id);
const needsNumber = (c) => ['apprise', 'signal'].includes(c.type) && String(c.target || '').includes('{number}');
// "070-123 45 67" -> "+46701234567"; "0046…" -> "+46…"; returns null if not plausible
function normNumber(v) {
  let s = String(v ?? '').replace(/[\s\-().]/g, '');
  if (/^00\d/.test(s)) s = '+' + s.slice(2); else if (/^0\d/.test(s)) s = '+46' + s.slice(1);
  return /^\+\d{8,15}$/.test(s) ? s : null;
}
const chosen = (o) => { try { const l = JSON.parse(o.notify_list || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const offIds = (r) => { try { const l = JSON.parse(r.off_channels || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
// A channel with a price can be switched off by the organiser for the round (free ways always stay)
const channelOn = (c, r) => c.active && !(c.price > 0 && offIds(r).includes(c.id));
// The ids of paid channels the organiser switched off, as JSON for the round
// 'after' = payment mail after the food, 'before' = Swish right after ordering, 'organiser' = the organiser pays (2.20.0)
const payModeOf = (v) => (v === 'before' || v === 'organiser' ? v : 'after');
const offList = (v) => JSON.stringify([...new Set((Array.isArray(v) ? v : []).map(toInt).filter((id) => { const c = getChannels().find((x) => x.id === id); return c && c.price > 0; }))]);
const channelsFor = (r) => getChannels().filter((c) => channelOn(c, r)).map((c) => ({
  id: c.id, name: c.name, nameEn: c.nameEn || '', hint: c.hint || '', hintEn: c.hintEn || '',
  price: c.price, needsNumber: needsNumber(c), push: c.type === 'webpush'
}));
// The orderer's choice from the request. { channel: null } = mail. Price is locked when the choice is made.
// A browser push subscription from the client, checked and cut down to what we need; null if it is not acceptable
function pushSubOk(sub) {
  try {
    const u = new URL(sub.endpoint);
    if (u.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(u.hostname))) return null;
    if (!sub.keys || !sub.keys.p256dh || !sub.keys.auth) return null;
    const out = { endpoint: String(sub.endpoint), keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } };
    return JSON.stringify(out).length < 1500 ? out : null;
  } catch { return null; }
}
function notifyChoice(b, r, req, old) {
  let ids = Array.isArray(b.notifyChannels) ? b.notifyChannels : (b.notifyChannel ? [b.notifyChannel] : []);
  ids = [...new Set(ids.map(toInt).filter(Boolean))];
  const had = old ? chosen(old).map((e) => e.c) : [];
  let number = null; let push = null; const list = [];
  for (const id of ids) {
    const c = getChannels().find((x) => x.id === id && channelOn(x, r));
    if (!c) return { error: T(req, 'Aviseringssättet finns inte längre – välj om.', 'That notification option is no longer available – please choose again.') };
    if (c.type === 'webpush') {
      const sub = pushSubOk(b.notifyPush);
      if (sub) push = JSON.stringify(sub);
      else if (old && old.notify_push && had.includes(c.id)) push = old.notify_push; // keep what is already switched on
      else return { error: T(req, 'Slå på notiser i appen först (SamMat måste ligga på hemskärmen), eller avmarkera webbnotisen.', 'Turn on notifications in the app first (SamMat must be on the Home Screen), or untick web notification.') };
    } else if (needsNumber(c)) {
      number = normNumber(b.notifyNumber);
      if (!number) return { error: T(req, 'Ange ett giltigt telefonnummer (t.ex. 070-123 45 67).', 'Enter a valid phone number (e.g. 070-123 45 67).') };
    }
    list.push({ c: c.id, p: c.price, f: null });
  }
  return { list: JSON.stringify(list), number, push };
}
const notifyView = (o, r) => { const l = chosen(o); return { channels: channelsFor(r), channelIds: l.map((e) => e.c), channelId: l.length ? l[0].c : null, failedIds: l.filter((e) => e.f).map((e) => e.c), number: o.notify_number || '', failed: l.some((e) => e.f), hasPush: Boolean(o.notify_push) }; };

// ---------- Money ----------
// Shared cost (e.g. delivery) split equally over active orders in whole kronor; the first orders take the remainder.
function sharesFor(roundId) {
  const r = db.prepare('SELECT shared_cost, free_notify, pay_mode FROM rounds WHERE id = ?').get(roundId);
  const active = db.prepare(`SELECT id FROM orders WHERE round_id = ? AND ${LIVE} ORDER BY nr`).all(roundId);
  const m = new Map();
  m.orgPays = Boolean(r && r.pay_mode === 'organiser'); // read by money(): nothing is asked from the people
  const cost = r ? r.shared_cost : 0;
  if (!cost || !active.length) return m;
  const base = Math.floor(cost / active.length);
  let rest = cost - base * active.length;
  for (const { id } of active) { m.set(id, base + (rest > 0 ? 1 : 0)); if (rest > 0) rest -= 1; }
  return m;
}
// food = menu or receipt price; owed = food + share; outstanding = owed - already paid
function money(o, shares) {
  const food = o.final_price ?? o.total_price;
  const out = o.cancelled_at || !o.verified_at; // cancelled or not yet confirmed: nothing to pay
  const share = out ? 0 : (shares.get(o.id) || 0);
  // Notification fee: its own line; none in a free round, and none if the sending failed (the person got a mail instead)
  const notifyCost = out ? 0 : chosen(o).reduce((sum, e) => sum + (e.f ? 0 : e.p || 0), 0); // what the notifications cost (the organiser forwards it)
  const orgPays = Boolean(shares.orgPays); // "organiser pays": the person owes nothing, not even the notification fee
  const fee = orgPays ? 0 : notifyCost;
  const owed = out || orgPays ? 0 : food + share + fee;
  const paid = o.paid_amount || 0;
  return { food, share, fee, notifyCost, owed, paid, outstanding: Math.max(0, owed - paid), isPaid: owed > 0 && paid >= owed };
}
// For the restaurant: dish, add-ons, removals. Drinks are listed separately at the bottom of the order list.
// Size is only written when it is not the standard one (size_text is empty for the standard size)
const orderText = (o) => [o.item_name, o.size_text, o.addons_text, o.removals_text].filter(Boolean).join(' - ');
// "#3 " once the round has been numbered, otherwise nothing
const tag = (o) => (o.num ? `#${o.num} ` : '');
const who = (o) => (o.num ? `#${o.num}` : o.customer_name);
// For the person: everything, drinks included
const orderTextFull = (o) => orderText(o) + (o.extras_text ? ` + ${o.extras_text}` : '');
// "3× Coca-Cola (#1, #4×2)" – drinks summed over orders
function drinkLines(orders) {
  const m = new Map();
  for (const o of orders) {
    for (const x of JSON.parse(o.extras || '[]')) {
      const g = m.get(x.name) || { n: 0, who: [] };
      g.n += x.qty; g.who.push(`${who(o)}${x.qty > 1 ? '×' + x.qty : ''}`);
      m.set(x.name, g);
    }
  }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'sv')).map(([name, g]) => `${g.n}× ${name} (${g.who.join(', ')})`);
}
const orderLine = (o) => `${tag(o)}(${o.customer_name}) ${orderText(o)}`;
const swishDigits = (n) => String(n).replace(/\D/g, '');
const cleanSwish = (v) => clean(v, 20).replace(/[^\d+ ]/g, '').trim();
const cleanEta = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : '');
const newToken = (bytes = 16) => crypto.randomBytes(bytes).toString('hex');
const newPin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0'); // 2.23.0: six digits (older rounds keep their four)
// 2.23.0: whoever manages a round sees only a hidden form of the orderers' addresses (at most the first two characters, never the whole local part)
const maskEmail = (e) => {
  const s = String(e || ''); const at = s.lastIndexOf('@');
  return at < 1 ? '' : `${s.slice(0, Math.min(2, at - 1))}•••${s.slice(at)}`;
};
// Mail errors often quote the recipient: hide that address, and anything else that looks like one
const hideAddresses = (text, own) => {
  let t = String(text);
  if (own) t = t.replace(new RegExp(own.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), maskEmail(own));
  return t.replace(/[^\s<>()\[\]",;:]+@[^\s<>()\[\]",;:]+/g, (m) => (m.includes('•••') ? m : maskEmail(m)));
};
// The same number written with +46 or 0046 is not a change
const swishKey = (n) => String(n).replace(/[\s-]/g, '').replace(/^(\+46|0046)0?/, '0').replace(/\D/g, '');
const swishWarning = (lang) => (lang === 'en' ? 'Note: the Swish number has been changed. Check with the organiser before you pay.'
  : 'Obs! Swish-numret har ändrats. Kontrollera med arrangören innan du betalar.');
const SLUG_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const newSlug = () => Array.from({ length: 6 }, () => SLUG_CHARS[crypto.randomInt(0, SLUG_CHARS.length)]).join('');
const roundTitle = (r) => r.name || r.place_name;
const timeSv = (iso) => new Date(iso).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Stockholm' });

const MAX_DAYS_AHEAD = 60;
const TZ = 'Europe/Stockholm';
const todayStr = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ }); // YYYY-MM-DD
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const locOf = (lang) => (lang === 'en' ? 'en-GB' : 'sv-SE');
const dateL = (ymd, lang = 'sv') => new Date(ymd + 'T12:00:00Z').toLocaleDateString(locOf(lang), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayTimeL = (iso, lang = 'sv') => new Date(iso).toLocaleString(locOf(lang), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dateSv = (ymd) => dateL(ymd, 'sv');
const dayTimeSv = (iso) => dayTimeL(iso, 'sv');

// A future point in time (ISO from the browser), at most MAX_DAYS_AHEAD (+1) away
function parseFuture(v, label) {
  if (v === null || v === undefined || v === '') return { value: null };
  const t = Date.parse(v);
  if (Number.isNaN(t)) return { error: `Ogiltig ${label}.` };
  if (t < Date.now() - 60000) return { error: `${label[0].toUpperCase() + label.slice(1)} har redan passerat.` };
  if (t > Date.now() + (MAX_DAYS_AHEAD + 1) * 86400000) return { error: `${label[0].toUpperCase() + label.slice(1)} ligger för långt fram.` };
  return { value: new Date(t).toISOString() };
}
const parseCloseAt = (v) => parseFuture(v, 'stopptid');

function parseEventDate(v) {
  if (!v) return { value: todayStr() };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return { error: 'Ogiltigt datum.' };
  if (v < todayStr()) return { error: 'Datumet har redan passerat.' };
  if (v > addDays(todayStr(), MAX_DAYS_AHEAD)) return { error: `Max ${MAX_DAYS_AHEAD} dagar fram.` };
  return { value: String(v) };
}

// Swish messages allow a limited character set (max 50). ';' would also break the QR string.
function swishMessage(text) {
  return String(text).replace(/[^0-9A-Za-zÅÄÖåäöÉéÜü .,:!?()\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 50);
}

function swishFor(order, round, amount) {
  const message = swishMessage(`${round.place_name} - ${order.customer_name}`);
  const payee = swishDigits(round.swish_number);
  return {
    message, amount,
    qrText: `C${payee};${amount};${message};0`, // 0 = nothing editable
    appUrl: 'swish://payment?data=' + encodeURIComponent(JSON.stringify({
      version: 1, payee: { value: payee }, amount: { value: amount }, message: { value: message, editable: false }
    }))
  };
}

const ROUND_SELECT = `SELECT r.*, p.name AS place_name, p.location_id, l.name AS location_name, co.name AS company_name, co.domains AS company_domains,
  p.phone AS place_phone, p.address AS place_address, p.url AS place_url, p.note AS place_note
  FROM rounds r JOIN places p ON p.id = r.place_id LEFT JOIN locations l ON l.id = p.location_id
  LEFT JOIN companies co ON co.id = r.company_id`;
// An ended round behaves as gone. Only the organiser's page, its login and the restore use getAnyRound.
const getAnyRound = (slug) => db.prepare(`${ROUND_SELECT} WHERE r.slug = ?`).get(clean(slug, 12).toLowerCase());
const getRoundBySlug = (slug) => { const r = getAnyRound(slug); return r && !r.ended_at ? r : undefined; };
const getRoundById = (id) => db.prepare(`${ROUND_SELECT} WHERE r.id = ? AND r.ended_at IS NULL`).get(id);
// A deleted order behaves as gone too
const orderByToken = (t) => db.prepare('SELECT * FROM orders WHERE pay_token = ? AND deleted_at IS NULL').get(clean(t, 64));
// The day an ended round or deleted order is removed for good (the clean-up counts from the round's date)
const deleteOn = (r) => addDays(r.event_date, PURGE_DAYS + 1);
const BY_NUM = 'ORDER BY (num IS NULL), num, nr';
const ordersOf = (roundId) => db.prepare(`SELECT * FROM orders WHERE round_id = ? AND ${LIVE} ${BY_NUM}`).all(roundId);

// Numbers are given when ordering closes: live orders without a number get the next free ones, identical orders next to each other
// (dish, size, add-ons, removals, name). Numbers already given never change.
const sv = (a, b) => String(a).localeCompare(String(b), 'sv');
function numberOrders(roundId) {
  const rows = db.prepare(`SELECT * FROM orders WHERE round_id = ? AND ${LIVE} AND num IS NULL`).all(roundId);
  if (!rows.length) return;
  rows.sort((a, b) => sv(a.item_name, b.item_name) || sv(a.size_text, b.size_text) || sv(a.addons_text, b.addons_text)
    || sv(a.removals_text, b.removals_text) || sv(a.customer_name, b.customer_name) || a.nr - b.nr);
  db.transaction(() => {
    let n = (db.prepare('SELECT MAX(num) AS m FROM orders WHERE round_id = ?').get(roundId).m || 0) + 1;
    for (const o of rows) db.prepare('UPDATE orders SET num = ? WHERE id = ?').run(n++, o.id);
  })();
}
const numberIfClosed = (r) => { if (!r.is_open) numberOrders(r.id); };
const allOrdersOf = (roundId) => db.prepare(`SELECT * FROM orders WHERE round_id = ? AND deleted_at IS NULL ${BY_NUM}`).all(roundId);
const deletedOrdersOf = (roundId) => db.prepare('SELECT * FROM orders WHERE round_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, nr DESC').all(roundId);

function menuFor(placeId) {
  const options = db.prepare('SELECT id, kind, name, price, applies_to FROM place_options WHERE place_id = ? ORDER BY id').all(placeId)
    .map((o) => ({ id: o.id, kind: o.kind, name: o.name, price: o.price, appliesTo: o.applies_to ? JSON.parse(o.applies_to) : null }));
  const items = db.prepare('SELECT id, name, price, category FROM menu_items WHERE place_id = ? ORDER BY name COLLATE NOCASE').all(placeId);
  return {
    sizes: db.prepare('SELECT id, name, price, is_default, applies_to FROM place_sizes WHERE place_id = ? ORDER BY id').all(placeId)
      .map((s) => ({ id: s.id, name: s.name, price: s.price, isDefault: Boolean(s.is_default), appliesTo: s.applies_to ? JSON.parse(s.applies_to) : null })),
    menu: items.filter((m) => m.category !== 'drink').map(({ id, name, price }) => ({ id, name, price })),
    drinks: items.filter((m) => m.category === 'drink').map(({ id, name, price }) => ({ id, name, price })),
    addons: options.filter((o) => o.kind === 'addon'),
    removals: options.filter((o) => o.kind === 'removal')
  };
}
const optionFits = (o, itemId) => !o.appliesTo || o.appliesTo.includes(itemId);

// Orders that take a place: everything not cancelled (also unconfirmed ones)
const countActive = (roundId) => db.prepare('SELECT COUNT(*) AS n FROM orders WHERE round_id = ? AND deleted_at IS NULL AND cancelled_at IS NULL').get(roundId).n;
function parseMax(v) {
  if (v === null || v === undefined || v === '') return { value: null };
  const n = toInt(v);
  return n >= 1 && n <= 500 ? { value: n } : { error: 'Ogiltigt maxantal.' };
}

// Public view of a round (no PIN, no Swish number)
function publicRound(r) {
  return {
    slug: r.slug,
    title: roundTitle(r),
    name: r.name,
    placeName: r.place_name,
    locationId: r.location_id ?? null,
    locationName: r.location_name || '',
    companyId: r.company_id ?? null,
    companyDomains: splitDomains(r.company_domains),
    place: { phone: r.place_phone || '', address: r.place_address || '', url: r.place_url || '', note: r.place_note || '' },
    companyName: r.company_name || '',
    creatorName: r.creator_name,
    eventDate: r.event_date,
    isToday: r.event_date === todayStr(),
    foodEta: r.food_eta,
    closeAt: r.close_at,
    isOpen: Boolean(r.is_open),
    test: Boolean(r.is_test),
    reminderAt: r.reminder_at,
    reminderSentAt: r.reminder_sent_at,
    confirm: Boolean(r.confirm),
    payMode: payModeOf(r.pay_mode),
    sharedCost: r.shared_cost,
    sharedLabel: r.shared_label,
    orderCount: db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE round_id = ? AND ${LIVE}`).get(r.id).n,
    maxOrders: r.max_orders || null,
    channels: channelsFor(r),
    full: Boolean(r.max_orders && countActive(r.id) >= r.max_orders),
    createdAt: r.created_at
  };
}

// Full view for whoever manages the round
function manageRound(r) {
  return {
    ...publicRound(r),
    freeNotify: Boolean(r.free_notify),
    offChannels: offIds(r),
    paidChannels: getChannels().filter((c) => c.active && c.price > 0).map((c) => ({ id: c.id, name: c.name, nameEn: c.nameEn || '', price: c.price })),
    id: r.id,
    pin: r.pin,
    placeId: r.place_id,
    swishNumber: r.swish_number,
    creatorEmail: r.creator_email,
    mailOrders: Boolean(r.mail_orders),
    payRemindHours: r.pay_remind_hours,
    ordersMailedAt: r.orders_mailed_at,
    swishChanged: Boolean(r.swish_changed_at),
    deleteOn: deleteOn(r),
    link: `${PUBLIC_URL}/r/${r.slug}`,
    manageLink: `${PUBLIC_URL}/r/${r.slug}/admin`
  };
}

// ---------- Showing texts in the viewer's language (v2.13.0) ----------
// Only what the viewer sees. Stored orders, the restaurant's list and everything orderers type stay as written.
function locRound(r, lang, flags) {
  if (!tr.on) return r;
  return { ...r, name: tr.pick('round', r.id, 'name', r.name, lang, flags),
    shared_label: tr.pick('round', r.id, 'shared_label', r.shared_label, lang, flags),
    place_note: tr.pick('place', r.place_id, 'note', r.place_note, lang, flags) };
}
// A copy of the order with menu texts translated. The orderer's own "removal" text is left untouched.
function locOrder(o, placeId, lang, flags) {
  if (!tr.on) return o;
  const items = new Map(db.prepare('SELECT id, name FROM menu_items WHERE place_id = ?').all(placeId).map((x) => [x.name, x.id]));
  const opts = new Map(db.prepare('SELECT id, name FROM place_options WHERE place_id = ?').all(placeId).map((x) => [x.name, x.id]));
  const sizesM = new Map(db.prepare('SELECT id, name FROM place_sizes WHERE place_id = ?').all(placeId).map((x) => [x.name, x.id]));
  const size = (n) => (n && sizesM.has(n) ? tr.pick('size', sizesM.get(n), 'name', n, lang, flags) : n);
  const item = (n) => (items.has(n) ? tr.pick('item', items.get(n), 'name', n, lang, flags) : n);
  const opt = (n) => (opts.has(n) ? tr.pick('option', opts.get(n), 'name', n, lang, flags) : n);
  const parts = (s) => (s ? s.split(', ').map(opt).join(', ') : '');
  let own = '';
  try { own = JSON.parse(o.selection || '{}').customRemoval || ''; } catch { /* old order */ }
  let removals = o.removals_text || '';
  if (own && removals.endsWith(own)) removals = removals.slice(0, -own.length).replace(/, $/, '');
  else own = '';
  const extras = JSON.parse(o.extras || '[]').map((x) => ({ ...x, name: item(x.name) }));
  return { ...o, item_name: item(o.item_name), size_text: size(o.size_text), addons_text: parts(o.addons_text),
    removals_text: [parts(removals), own].filter(Boolean).join(', '),
    extras_text: extras.length ? extras.map((x) => `${x.qty}× ${x.name}`).join(', ') : o.extras_text };
}
const autoFlag = (flags) => (flags.auto ? { autoTranslated: true } : {});

// ---------- Photos on notes (v2.8) ----------
const PHOTO_DIR = path.join(path.dirname(DB_PATH), 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });
const PHOTO_FILE = /^[a-f0-9]{32}\.jpg$/;
const photoSrc = (p) => (!p ? null : PHOTO_FILE.test(p) ? `/photos/${p}` : p);
function dropPhoto(p) {
  if (p && PHOTO_FILE.test(p)) fs.rm(path.join(PHOTO_DIR, p), { force: true }, () => {});
}
// Remove files no order points to (after purges, crashes, replaced photos)
function sweepPhotos() {
  const used = new Set(db.prepare('SELECT photo FROM orders WHERE photo IS NOT NULL').all().map((x) => x.photo));
  for (const f of fs.readdirSync(PHOTO_DIR)) {
    if (!used.has(f)) {
      const age = Date.now() - fs.statSync(path.join(PHOTO_DIR, f)).mtimeMs;
      if (age > 10 * 60 * 1000) fs.rmSync(path.join(PHOTO_DIR, f), { force: true });
    }
  }
}

// End a round: hidden from everyone, but kept until the clean-up so it can be restored
function endRound(id) {
  countStats(id); // only does something if the round's date has passed and it is not yet counted
  db.prepare('UPDATE rounds SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(new Date().toISOString(), id);
}
// Delete a round and all its orders (names, e-mails, prices, photos) for good
function deleteRound(id) {
  countStats(id); // (an ended round was counted, if due, when it was ended)
  for (const o of db.prepare('SELECT photo FROM orders WHERE round_id = ? AND photo IS NOT NULL').all(id)) dropPhoto(o.photo);
  db.transaction(() => {
    db.prepare('DELETE FROM orders WHERE round_id = ?').run(id);
    db.prepare('DELETE FROM rounds WHERE id = ?').run(id);
    db.prepare("DELETE FROM translations WHERE kind = 'round' AND ref = ?").run(id);
  })();
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) { console.error('checkpoint:', e.message); }
}

// ---------- App ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // Caddy on the host
// Photo upload needs a bigger body (a JPEG the browser has already shrunk); registered before the 20 kB parser
// A linked image is downloaded once and stored like an upload (v2.11.0). Max 10 downloads per IP per 10 minutes.
const linkFetches = new Map();
function linkFetchOk(ip) {
  const now = Date.now();
  const list = (linkFetches.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (list.length >= 10) return false;
  list.push(now); linkFetches.set(ip, list);
  return true;
}
// Any JPEG/GIF/PNG → upright JPEG of at most 900 px (first frame of a GIF)
async function toStoredJpeg(buf, type) {
  if (sharpLib) {
    return sharpLib(buf, { animated: false, limitInputPixels: 50e6 }).rotate()
      .resize(900, 900, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
  }
  if (type === 'jpeg') return buf;
  throw Object.assign(new Error('no converter'), { code: 'type' });
}
function fetchErrorText(req, code) {
  const base = T(req, 'Kunde inte hämta bilden', "Couldn't fetch the image");
  const why = {
    type: T(req, ' – bara JPG, GIF eller PNG fungerar.', ' – only JPG, GIF or PNG work.'),
    toobig: T(req, ' – den är större än 8 MB.', ' – it is larger than 8 MB.'),
    timeout: T(req, ' – det tog för lång tid.', ' – it took too long.'),
    https: T(req, ' – länken måste börja med https://.', ' – the link must start with https://.'),
    url: T(req, ' – länken ser inte ut som en webbadress.', " – the link doesn't look like a web address."),
    blocked: T(req, ' – den adressen är inte tillåten.', ' – that address is not allowed.')
  }[code] || '.';
  return `${base}${why} ${T(req, 'Ladda upp den i stället.', 'Upload it instead.')}`;
}

app.put('/api/order/:token/photo', express.json({ limit: '900kb' }), async (req, res) => {
  if (!PHOTOS) return res.status(404).json({ error: T(req, 'Bilder är avstängda.', 'Photos are turned off.') });
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: T(req, 'Beställningen hittades inte.', 'Order not found.') });
  if (!r.is_open) return res.status(400).json({ error: T(req, 'Beställningen är stängd.', 'Ordering is closed.') });
  const b = req.body || {};
  let photo = null;
  // v2.12.0: a new picture needs the responsibility box ticked (removing one does not)
  if ((b.data || (typeof b.url === 'string' && b.url.trim())) && b.consent !== true) {
    return res.status(400).json({ error: T(req, 'Kryssa i att du ansvarar för bilden.', 'Tick the box to take responsibility for the picture.'), code: 'consent' });
  }
  if (typeof b.data === 'string' && b.data) {
    const m = b.data.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    const buf = m ? Buffer.from(m[1], 'base64') : null;
    if (!buf || buf.length < 100 || buf.length > 650 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
      return res.status(400).json({ error: T(req, 'Bilden kunde inte sparas. Prova en annan bild.', 'The photo could not be saved. Try another one.') });
    }
    photo = crypto.randomBytes(16).toString('hex') + '.jpg';
    fs.writeFileSync(path.join(PHOTO_DIR, photo), buf, { mode: 0o600 });
  } else if (typeof b.url === 'string' && b.url.trim()) {
    if (!linkFetchOk(req.ip)) return res.status(429).json({ error: T(req, 'För många bildlänkar på kort tid. Vänta en stund.', 'Too many image links in a short time. Please wait a moment.') });
    try {
      const img = await fetchImage(b.url.trim());
      const jpeg = await toStoredJpeg(img.buffer, img.type);
      photo = crypto.randomBytes(16).toString('hex') + '.jpg';
      fs.writeFileSync(path.join(PHOTO_DIR, photo), jpeg, { mode: 0o600 });
    } catch (e) {
      return res.status(400).json({ error: fetchErrorText(req, e.code), code: e.code || 'http' });
    }
  }
  dropPhoto(o.photo);
  db.prepare('UPDATE orders SET photo = ?, updated_at = ? WHERE id = ?').run(photo, new Date().toISOString(), o.id);
  res.json({ ok: true, photo: photoSrc(photo) });
});
app.use(express.json({ limit: '20kb' }));

// Error messages are written in Swedish; English clients (X-Lang: en) get them translated here
const ERR_EN = {
  'Sambeställningen finns inte (längre).': 'This group order no longer exists.',
  'Det namnet finns redan.': 'That name already exists.',
  'Ogiltig e-postadress.': 'Invalid e-mail address.',
  'Namn och pris krävs.': 'Name and price are required.',
  'Beställningen hittades inte. Rundan kan vara avslutad.': 'Order not found. The round may have ended.',
  'Ange ställets namn.': "Enter the place's name.",
  'Ange ortens namn.': "Enter the location's name.",
  'Ange företagets namn.': "Enter the company's name.",
  'Välj ett ställe.': 'Choose a place.',
  'Stället finns redan.': 'The place already exists.',
  'Stället används i en aktiv runda.': 'The place is used in an active round.',
  'Orten finns redan.': 'The location already exists.',
  'Orten finns inte.': 'The location does not exist.',
  'Okänt svar.': 'Unknown answer.',
  'Okänd adress.': 'Unknown address.',
  'Ogiltigt pris.': 'Invalid price.',
  'Ogiltigt datum.': 'Invalid date.',
  'Mejl är inte konfigurerat.': 'Mail is not configured.',
  'Mejl är inte konfigurerat – påminnelser går inte att skicka.': 'Mail is not configured – reminders cannot be sent.',
  'Mejl är inte konfigurerat på servern.': 'Mail is not configured on the server.',
  'Logga in med adminlösenordet.': 'Log in with the admin password.',
  'Fel lösenord.': 'Wrong password.',
  'Fel nuvarande lösenord.': 'Wrong current password.',
  'Lösenordet måste ha minst 12 tecken.': 'The password must be at least 12 characters.',
  'Lösenordet får ha högst 128 tecken.': 'The password can be at most 128 characters.',
  'Ingen e-post angiven för rundan. Lägg till den under Inställningar.': 'No e-mail set for the round. Add it under Settings.',
  'Företaget finns redan.': 'The company already exists.',
  'För många felaktiga försök. Vänta 15 minuter.': 'Too many wrong attempts. Wait 15 minutes.',
  'För många aktiva rundor just nu.': 'Too many active rounds right now.',
  'Finns inte.': 'Not found.',
  'Fel PIN-kod.': 'Wrong PIN code.',
  'Ett utskick pågår redan.': 'A mail-out is already running.',
  'Du har startat många rundor den senaste timmen. Vänta lite.': 'You have started many rounds in the last hour. Please wait a bit.',
  'Datumet har redan passerat.': 'The date has already passed.',
  'Betalningen hittades inte. Rundan kan vara avslutad.': 'Payment not found. The round may have ended.',
  'Beställningen finns inte.': 'The order does not exist.',
  'Ange rundans PIN-kod.': "Enter the round's PIN code.",
  'Ange namn.': 'Enter a name.',
  'Ange ett giltigt Swish-nummer.': 'Enter a valid Swish number.',
  'Ange en giltig e-postadress.': 'Enter a valid e-mail address.',
  'Ange en giltig adress.': 'Enter a valid address.',
  'Ange e-post för att få orderlistan mejlad.': 'Enter an e-mail to get the order list.',
  'Ange ditt namn.': 'Enter your name.',
  'Ange ditt Swish-nummer.': 'Enter your Swish number.',
  'Ange din e-post för att få orderlistan mejlad.': 'Enter your e-mail to get the order list.',
  'Stopptid har redan passerat.': 'The closing time has already passed.',
  'Stopptid ligger för långt fram.': 'The closing time is too far ahead.',
  'Ogiltig stopptid.': 'Invalid closing time.',
  'Påminnelsetid har redan passerat.': 'The reminder time has already passed.',
  'Påminnelsetid ligger för långt fram.': 'The reminder time is too far ahead.',
  'Ogiltig påminnelsetid.': 'Invalid reminder time.',
  'Beställningen är stängd.': 'Ordering is closed.',
  'Ogiltigt maxantal.': 'Invalid maximum.'
};
function errorToEn(msg) {
  if (ERR_EN[msg]) return ERR_EN[msg];
  let m;
  if ((m = msg.match(/^Max (\d+) dagar fram\.$/))) return `At most ${m[1]} days ahead.`;
  if ((m = msg.match(/^Beställningen är redan stängd – kontakta (.+)\.$/))) return `Ordering is already closed – contact ${m[1]}.`;
  if ((m = msg.match(/^Ogiltig adress \(måste börja med http:\/\/ eller https:\/\/\): (.*)$/))) return `Invalid address (must start with http:// or https://): ${m[1]}`;
  if ((m = msg.match(/^Kunde inte skicka: (.*)$/))) return `Could not send: ${m[1]}`;
  if ((m = msg.match(/^Misslyckades: (.*)$/))) return `Failed: ${m[1]}`;
  return msg;
}
app.use((req, res, next) => {
  if (langOf(req) === 'en') {
    const json = res.json.bind(res);
    res.json = (b) => json(b && typeof b.error === 'string' ? { ...b, error: errorToEn(b.error) } : b);
  }
  next();
});

// ---------- Auth: one cookie, server-side scopes ('admin' and/or 'round:<id>') ----------
const sessions = new Map(); // token -> { exp, scopes:Set }
const ipFails = new Map(); // ip -> { count, until }
const roundFails = new Map(); // roundId -> { count, until }
const adminFails = new Map(); // ip -> { count, until }, admin password only
const COOKIE = 'sammat_auth';

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ } }
  }
  return out;
}

function getSession(req) {
  const t = parseCookies(req)[COOKIE];
  const s = t && sessions.get(t);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(t); return null; }
  return s;
}

function grant(req, res, scope) {
  let token = parseCookies(req)[COOKIE];
  let s = token && sessions.get(token);
  if (!s || s.exp < Date.now()) {
    token = newToken(32);
    s = { exp: 0, scopes: new Set() };
    sessions.set(token, s);
  }
  s.scopes.add(scope);
  if (scope === 'admin') s.adminVer = adminPass.version(db);
  s.exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_HOURS * 3600 * 1000, path: '/'
  });
}

// An admin login ends when the password is changed or reset (also by reset-password.js, another process)
const adminSession = (s) => Boolean(s?.scopes.has('admin') && s.adminVer === adminPass.version(db));
const setupSession = (s) => Boolean(s?.scopes.has('admin-setup') && !adminPass.hasPassword(db));
const isAdmin = (req) => adminSession(getSession(req));
const canManage = (req, r) => { const s = getSession(req); return Boolean(s && (adminSession(s) || s.scopes.has(`round:${r.id}`))); };

function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Logga in med adminlösenordet.' });
  next();
}

// Loads req.round from :slug and checks access
function requireRound(req, res, next) {
  const r = getRoundBySlug(req.params.slug);
  if (!r) return res.status(404).json({ error: 'Sambeställningen finns inte (längre).' });
  if (!canManage(req, r)) return res.status(401).json({ error: 'Ange rundans PIN-kod.' });
  req.round = r;
  next();
}

const safeEqual = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(String(a)).digest(),
  crypto.createHash('sha256').update(String(b)).digest()
);
const locked = (map, key) => { const f = map.get(key); return f && f.until > Date.now() && f.count >= f.max; };
function fail(map, key, max) {
  const f = map.get(key);
  const cur = f && f.until > Date.now() ? f : { count: 0, until: Date.now() + 15 * 60 * 1000, max };
  cur.count += 1;
  map.set(key, cur);
}

// Checks a PIN with lockout per IP (10 tries / 15 min) and per round (20 tries / 15 min)
function pinOk(req, res, expected, roundId) {
  if (locked(ipFails, req.ip) || (roundId && locked(roundFails, roundId))) {
    res.status(429).json({ error: 'För många felaktiga försök. Vänta 15 minuter.' });
    return false;
  }
  if (!safeEqual(clean(req.body.pin, 20), expected)) {
    fail(ipFails, req.ip, 10);
    if (roundId) fail(roundFails, roundId, 20);
    res.status(401).json({ error: 'Fel PIN-kod.' });
    return false;
  }
  ipFails.delete(req.ip);
  return true;
}

// Checks the admin password with its own lock: 5 wrong tries per IP block 15 minutes
function adminTry(req, res, ok, wrong = 'Fel lösenord.') {
  if (locked(adminFails, req.ip)) {
    res.status(429).json({ error: 'För många felaktiga försök. Vänta 15 minuter.' });
    return false;
  }
  if (!ok()) {
    fail(adminFails, req.ip, 5);
    res.status(401).json({ error: wrong });
    return false;
  }
  adminFails.delete(req.ip);
  return true;
}

app.get('/healthz', (req, res) => res.type('text').send('ok'));

app.get('/api/auth', (req, res) => {
  const s = getSession(req);
  res.json({ admin: adminSession(s), setup: setupSession(s) });
});

app.post('/api/logout', (req, res) => {
  const t = parseCookies(req)[COOKIE];
  if (t) sessions.delete(t);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

// ---------- Pages ----------
const page = (file) => (req, res) => res.sendFile(path.join(__dirname, 'public', file));
app.get('/admin', page('admin.html'));
app.get('/ny', page('new.html'));
app.get('/r/:slug', page('round.html'));
app.get('/r/:slug/admin', page('manage.html'));
app.get('/r/:slug/andra/:token', page('round.html'));
app.get('/pay/:token', page('pay.html'));
app.get('/svar/:token', page('svar.html'));
app.get('/bekrafta/:token', page('bekrafta.html'));
app.get('/integritet', page('integritet.html'));
app.get('/pushtest', page('pushtest.html'));
app.get('/guide/app', page('guide-app.html'));
app.get('/aret', page('aret.html'));
app.get('/photos/:file', (req, res) => {
  if (!PHOTO_FILE.test(req.params.file)) return res.status(404).end();
  if (!db.prepare('SELECT 1 FROM orders o JOIN rounds r ON r.id = o.round_id WHERE o.photo = ? AND o.deleted_at IS NULL AND r.ended_at IS NULL').get(req.params.file)) return res.status(404).end();
  res.set({ 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
  res.type('jpg').sendFile(path.join(PHOTO_DIR, req.params.file), (e) => { if (e && !res.headersSent) res.status(404).end(); });
});
app.use('/fonts', express.static(path.join(__dirname, 'node_modules', '@fontsource'), { maxAge: '30d', immutable: true }));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html' }));

// ---------- Public API ----------
app.get('/api/places', (req, res) => {
  const flags = {};
  const list = db.prepare(`
    SELECT p.id, p.name, p.location_id AS locationId, l.name AS locationName, p.phone, p.address, p.url, p.note,
           (SELECT COUNT(*) FROM menu_items m WHERE m.place_id = p.id) AS items
    FROM places p LEFT JOIN locations l ON l.id = p.location_id ORDER BY p.name COLLATE NOCASE
  `).all().filter((p) => p.items > 0).map((p) => ({ ...p, note: tr.pick('place', p.id, 'note', p.note, langOf(req), flags) }));
  if (flags.auto) res.set('X-Auto-Translated', '1');
  res.json(list);
});

app.get('/api/rounds', (req, res) => {
  const rounds = db.prepare(`${ROUND_SELECT} WHERE r.ended_at IS NULL ORDER BY r.event_date, r.is_open DESC, r.created_at DESC`).all();
  const flags = {};
  const list = rounds.map((r) => publicRound({ ...r, name: tr.pick('round', r.id, 'name', r.name, langOf(req), flags) }));
  // 2.18.0: open Signal group invitations (from Signal webhooks) for the start page; the page filters them by location/company
  const invites = getHooks().filter((h) => h.format === 'signal' && h.invite).map((h) => ({ invite: h.invite, name: h.groupName || '', locations: h.locations || [], companies: h.companies || [] }));
  res.json({ mailConfigured, review: reviewYear(), newRoundNotice: noticeOn(), locations: listLocations(), companies: listCompanies(), invites, rounds: list, ...autoFlag(flags) });
});

const createLog = new Map(); // ip -> [timestamps]
app.post('/api/rounds', async (req, res) => {
  const now = Date.now();
  const recent = (createLog.get(req.ip) || []).filter((t) => t > now - 3600000);
  if (recent.length >= 5) return res.status(429).json({ error: 'Du har startat många rundor den senaste timmen. Vänta lite.' });
  if (db.prepare('SELECT COUNT(*) AS n FROM rounds WHERE ended_at IS NULL').get().n >= MAX_ACTIVE_ROUNDS) {
    return res.status(429).json({ error: 'För många aktiva rundor just nu.' });
  }

  // Optional install-wide PIN for starting rounds (CREATE_PIN), with the same lockout as other PINs
  if (CREATE_PIN) {
    if (locked(ipFails, req.ip)) return res.status(429).json({ error: T(req, 'För många felaktiga försök. Vänta 15 minuter.', 'Too many wrong attempts. Wait 15 minutes.') });
    if (!safeEqual(clean(req.body.createPin, 20), CREATE_PIN)) {
      fail(ipFails, req.ip, 10);
      return res.status(401).json({ error: T(req, 'Fel PIN för att starta en runda.', 'Wrong PIN for starting a round.'), needPin: true });
    }
  }
  const placeId = toInt(req.body.placeId);
  const place = db.prepare('SELECT id FROM places WHERE id = ?').get(placeId);
  const name = clean(req.body.name, 50);
  const creatorName = clean(req.body.creatorName, 40);
  const creatorEmail = clean(req.body.creatorEmail, 120).toLowerCase();
  const swishNumber = cleanSwish(req.body.swishNumber);
  const foodEta = cleanEta(req.body.foodEta);
  const close = parseCloseAt(req.body.closeAt);
  const mailOrders = Boolean(req.body.mailOrders);
  const eventDate = parseEventDate(req.body.eventDate);
  const reminder = parseFuture(req.body.reminderAt, 'påminnelsetid');
  const confirm = Boolean(req.body.confirm) && Boolean(reminder.value);
  const payMode = payModeOf(req.body.payMode);
  const companyId = companyIdOr(req.body.companyId);
  const sharedCost = Math.max(0, Math.min(100000, toInt(req.body.sharedCost) || 0));
  const sharedLabel = clean(req.body.sharedLabel, 40);
  const payRemindHours = [0, 2, 4, 24, 48].includes(toInt(req.body.payRemindHours)) ? toInt(req.body.payRemindHours) : 0;
  const maxOrders = parseMax(req.body.maxOrders);
  const offChannels = offList(req.body.offChannels);

  if (!place) return res.status(400).json({ error: 'Välj ett ställe.' });
  if (!creatorName) return res.status(400).json({ error: 'Ange ditt namn.' });
  if (payMode !== 'organiser' && swishDigits(swishNumber).length < 8) return res.status(400).json({ error: 'Ange ditt Swish-nummer.' });
  if (creatorEmail && !isEmail(creatorEmail)) return res.status(400).json({ error: 'Ogiltig e-postadress.' });
  if (mailOrders && !creatorEmail) return res.status(400).json({ error: 'Ange din e-post för att få orderlistan mejlad.' });
  if (maxOrders.error) return res.status(400).json({ error: maxOrders.error });
  if (close.error) return res.status(400).json({ error: close.error });
  if (eventDate.error) return res.status(400).json({ error: eventDate.error });
  if (reminder.error) return res.status(400).json({ error: reminder.error });
  if (reminder.value && !mailConfigured) return res.status(400).json({ error: 'Mejl är inte konfigurerat – påminnelser går inte att skicka.' });

  // Test round (2.21.0): needs the admin password
  const test = Boolean(req.body.test);
  if (test) {
    if (!adminPass.hasPassword(db)) return res.status(400).json({ error: T(req, 'Välj först ett adminlösenord i /admin.', 'Choose an admin password in /admin first.') });
    const given = String(req.body.adminPassword ?? '');
    if (!given) return res.status(401).json({ error: T(req, 'Ange adminlösenordet för en testrunda.', 'Enter the admin password for a test round.') });
    if (!adminTry(req, res, () => adminPass.verify(db, given))) return;
  }

  let slug;
  do { slug = newSlug(); } while (db.prepare('SELECT 1 FROM rounds WHERE slug = ?').get(slug));
  const pin = newPin();
  const info = db.prepare(`
    INSERT INTO rounds (slug, pin, name, place_id, swish_number, creator_name, creator_email, food_eta, close_at, mail_orders,
                        event_date, reminder_at, confirm, pay_mode, shared_cost, shared_label, pay_remind_hours, company_id, lang, max_orders, off_channels, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(slug, pin, name, placeId, swishNumber, creatorName, creatorEmail, foodEta, close.value, mailOrders ? 1 : 0,
    eventDate.value, reminder.value, confirm ? 1 : 0, payMode, sharedCost, sharedLabel, payRemindHours, companyId, langOf(req), maxOrders.value, offChannels, new Date().toISOString());
  if (test) db.prepare('UPDATE rounds SET is_test = 1 WHERE id = ?').run(info.lastInsertRowid);
  recent.push(now);
  createLog.set(req.ip, recent);

  const r = getRoundById(Number(info.lastInsertRowid));
  tr.sync({ roundId: r.id });
  grant(req, res, `round:${r.id}`);
  emit('round.created', r);
  setImmediate(() => announceRound(r)); // never delays or breaks creating the round
  if (creatorEmail && mailConfigured) {
    const m = createdMail(r);
    sendMail({ to: creatorEmail, ...m }).catch((e) => console.error('Startmejl:', e.message));
  }
  res.status(201).json(manageRound(r));
});

app.get('/api/rounds/:slug', (req, res) => {
  const r = getRoundBySlug(req.params.slug);
  if (!r) return res.status(404).json({ error: 'Sambeställningen finns inte (längre).' });
  // "board": name + dish only, for the sticky notes behind the form (no e-mail, no price)
  const board = db.prepare(`SELECT nr, customer_name AS name, item_name AS item, photo FROM orders WHERE round_id = ? AND ${LIVE} ORDER BY nr`).all(r.id)
    .map((x) => ({ ...x, photo: PHOTOS ? photoSrc(x.photo) : null }));
  const flags = {};
  const lang = langOf(req);
  const m = menuFor(r.place_id);
  const items = (list) => list.map((x) => ({ ...x, name: tr.pick('item', x.id, 'name', x.name, lang, flags) }));
  const opts = (list) => list.map((x) => ({ ...x, name: tr.pick('option', x.id, 'name', x.name, lang, flags) }));
  const menu = { menu: items(m.menu), drinks: items(m.drinks), addons: opts(m.addons), removals: opts(m.removals),
    sizes: m.sizes.map((x) => ({ ...x, name: tr.pick('size', x.id, 'name', x.name, lang, flags) })) };
  const names = new Map([...m.menu].map((x, i) => [x.name, menu.menu[i].name]));
  res.json({ ...publicRound(locRound(r, lang, flags)), ...menu, board: board.map((b) => ({ ...b, item: names.get(b.item) || b.item })),
    canManage: canManage(req, r), ...autoFlag(flags) });
});

// ---------- 2.16.3: web push test (nothing is stored; the subscription lives only in the browser) ----------
// VAPID keys are created once and kept in the database.
if (!getSetting('vapid')) setSetting('vapid', JSON.stringify(webpush.generateVAPIDKeys()));
const VAPID = JSON.parse(getSetting('vapid'));
webpush.setVapidDetails(PUBLIC_URL.startsWith('https://') ? PUBLIC_URL : 'mailto:sammat@example.invalid', VAPID.publicKey, VAPID.privateKey);
// Only the push services of the browsers are allowed as destinations (the browser sends us the address)
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /^updates-autopush\.(stage\.)?mozaws\.net$/];
const pushLog = new Map();
app.get('/api/pushtest/key', (req, res) => res.json({ publicKey: VAPID.publicKey }));
app.post('/api/pushtest/send', async (req, res) => {
  const now = Date.now(); const list = (pushLog.get(req.ip) || []).filter((t) => t > now - 600000);
  if (list.length >= 10) return res.status(429).json({ error: 'För många försök. Vänta en stund.' });
  list.push(now); pushLog.set(req.ip, list);
  const sub = req.body && req.body.subscription;
  let host = '';
  try { const u = new URL(sub.endpoint); if (u.protocol !== 'https:') throw new Error('no'); host = u.hostname; } catch { return res.status(400).json({ error: 'Ogiltig notisadress.' }); }
  if (!PUSH_HOSTS.some((re) => re.test(host))) return res.status(400).json({ error: `Okänd notistjänst: ${host}` });
  if (!sub.keys || !sub.keys.p256dh || !sub.keys.auth) return res.status(400).json({ error: 'Notisadressen saknar nycklar.' });
  const lang = req.body.lang === 'en' ? 'en' : 'sv';
  try {
    const r = await webpush.sendNotification(sub, JSON.stringify({ title: 'SamMat', body: M(lang, '🍽️ Testnotis: maten är här!', '🍽️ Test notification: the food is here!'), url: '/pushtest' }), { TTL: 60, timeout: 8000 });
    res.json({ ok: true, status: r.statusCode, host });
  } catch (e) { res.status(502).json({ error: `Notistjänsten svarade ${e.statusCode || ''} ${String(e.body || e.message || '').slice(0, 160)}`.trim(), host }); }
});

// ---------- 2.21.0: anonymous statistics ----------
// Saved once per round, when its date has passed (and always before it is deleted). No name, e-mail, company, location or free text.
const statsOn = () => getSetting('stats_on', '1') === '1';
function countStats(roundId) {
  const r = getRoundById(roundId);
  if (!r || r.stats_at || !r.event_date || r.event_date >= todayStr()) return;
  const add = db.prepare(`INSERT INTO stats (event_date, restaurant, item, kind, qty) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(event_date, restaurant, item, kind) DO UPDATE SET qty = qty + excluded.qty`);
  db.transaction(() => {
    // Switched off or a test round: the round is marked as counted and nothing is saved
    if (statsOn() && !r.is_test) {
      for (const o of db.prepare(`SELECT item_name, extras FROM orders WHERE round_id = ? AND ${LIVE}`).all(r.id)) {
        if (o.item_name) add.run(r.event_date, r.place_name, o.item_name, 'dish', 1);
        let drinks = []; try { drinks = JSON.parse(o.extras || '[]'); } catch { /* ignore */ }
        for (const d of drinks) if (d.name && d.qty > 0) add.run(r.event_date, r.place_name, d.name, 'drink', d.qty);
      }
    }
    db.prepare('UPDATE rounds SET stats_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
  })();
}
function countPastRounds() {
  for (const { id } of db.prepare('SELECT id FROM rounds WHERE ended_at IS NULL AND stats_at IS NULL AND event_date < ?').all(todayStr())) {
    try { countStats(id); } catch (e) { console.error('Statistik:', e.message); }
  }
}

// ---------- 2.21.0: Year in review, open 20 December to 30 January ----------
const REVIEW_PARTS = ['dishes', 'places', 'when', 'drinks'];
const reviewParts = () => { try { const l = JSON.parse(getSetting('review_parts', 'null')); return Array.isArray(l) ? l : REVIEW_PARTS; } catch { return REVIEW_PARTS; } };
// The year being shown today, or null outside the period
function reviewYear(today = todayStr()) {
  const [y, m, d] = today.split('-').map(Number);
  if (m === 12 && d >= 20) return y;
  if (m === 1 && d <= 30) return y - 1;
  return null;
}
app.get('/api/review', (req, res) => {
  const year = reviewYear();
  if (!year) return res.status(404).json({ error: T(req, 'Årets sammanfattning är öppen 20 december–30 januari.', 'The Year in review is open 20 December to 30 January.') });
  countPastRounds();
  const rows = db.prepare('SELECT * FROM stats WHERE event_date BETWEEN ? AND ?').all(`${year}-01-01`, `${year}-12-31`);
  const top = (list, keyOf, n = 5) => {
    const sum = new Map();
    for (const x of list) { const k = JSON.stringify(keyOf(x)); sum.set(k, (sum.get(k) || 0) + x.qty); }
    return [...sum].map(([k, qty]) => ({ ...JSON.parse(k), qty })).sort((a, b) => b.qty - a.qty || sv(a.name ?? a.key, b.name ?? b.key)).slice(0, n);
  };
  const dishes = rows.filter((x) => x.kind === 'dish');
  const parts = reviewParts();
  res.json({
    year,
    total: rows.reduce((n, x) => n + x.qty, 0),
    ...(parts.includes('dishes') ? { dishes: top(dishes, (x) => ({ name: x.item, restaurant: x.restaurant })) } : {}),
    ...(parts.includes('places') ? { places: top(rows, (x) => ({ name: x.restaurant })) } : {}),
    // weekday 0 = Sunday, month 1-12
    ...(parts.includes('when') && rows.length ? { weekday: top(rows, (x) => ({ key: new Date(x.event_date + 'T12:00:00Z').getUTCDay() }), 1)[0],
      month: top(rows, (x) => ({ key: Number(x.event_date.slice(5, 7)) }), 1)[0] } : {}),
    ...(parts.includes('drinks') ? { drinks: top(rows.filter((x) => x.kind === 'drink'), (x) => ({ name: x.item })) } : {})
  });
});

// ---------- 2.21.0: notice of new lunch rounds (web push, no order or account needed) ----------
const MAX_PUSH_SUBS = 2000;
const NOTICE_GAP_MS = 3600000; // at most one notice per phone and hour
const noticeOn = () => getSetting('newround_on', '0') === '1';
const idIn = (table, v) => { const id = v ? toInt(v) : null; return id && db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) ? id : null; };
const noticeLog = new Map();
function noticeRateOk(req) {
  const now = Date.now(); const list = (noticeLog.get(req.ip) || []).filter((t) => t > now - 600000);
  if (list.length >= 60) return false;
  list.push(now); noticeLog.set(req.ip, list);
  return true;
}
// Switch on, change the filter, or just "the app was opened" (renew = true: never creates a removed subscription again)
app.post('/api/newround/subscribe', (req, res) => {
  if (!noticeOn()) return res.status(403).json({ error: T(req, 'Notiser om nya rundor är avstängda.', 'Notices of new rounds are switched off.') });
  if (!noticeRateOk(req)) return res.status(429).json({ error: T(req, 'För många försök. Vänta en stund.', 'Too many attempts. Wait a moment.') });
  const sub = pushSubOk(req.body.subscription);
  if (!sub) return res.status(400).json({ error: T(req, 'Notisadressen kan inte användas.', 'The notification address cannot be used.') });
  const known = db.prepare('SELECT 1 FROM push_subs WHERE endpoint = ?').get(sub.endpoint);
  if (!known && db.prepare('SELECT COUNT(*) AS n FROM push_subs').get().n >= MAX_PUSH_SUBS) return res.status(429).json({ error: T(req, 'Det går inte att lägga till fler just nu.', 'No more can be added right now.') });
  db.prepare(`INSERT INTO push_subs (endpoint, sub, location_id, company_id, lang, seen_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET sub = excluded.sub, location_id = excluded.location_id, company_id = excluded.company_id, lang = excluded.lang, seen_at = excluded.seen_at`)
    .run(sub.endpoint, JSON.stringify(sub), idIn('locations', req.body.locationId), idIn('companies', req.body.companyId), langOf(req), new Date().toISOString());
  res.json({ ok: true });
});
app.post('/api/newround/unsubscribe', (req, res) => {
  db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(clean(req.body.endpoint, 1500));
  res.json({ ok: true });
});
// Same matching as the start page: no filter = every round; a round without location/company is for everyone
const noticeFits = (s, r) => (!s.location_id || !r.location_id || s.location_id === r.location_id) && (!s.company_id || !r.company_id || s.company_id === r.company_id);
function announceRound(r) {
  try {
    if (!noticeOn() || r.is_test) return;
    const add = db.prepare('UPDATE push_subs SET pending = ? WHERE endpoint = ?');
    db.transaction(() => {
      for (const s of db.prepare('SELECT * FROM push_subs').all()) {
        if (noticeFits(s, r)) add.run(JSON.stringify([...JSON.parse(s.pending), r.id]), s.endpoint);
      }
    })();
    flushNotices().catch((e) => console.error('Rundnotis:', e.message));
  } catch (e) { console.error('Rundnotis:', e.message); }
}
// Sends what is waiting to everyone whose hour has passed. Called at once for a new round and once a minute.
async function flushNotices() {
  if (!noticeOn()) return;
  const cutoff = new Date(Date.now() - NOTICE_GAP_MS).toISOString();
  const due = db.prepare("SELECT * FROM push_subs WHERE pending != '[]' AND (sent_at IS NULL OR sent_at <= ?)").all(cutoff);
  const jobs = [];
  for (const s of due) {
    // Rounds that are gone, closed or turned into test rounds while waiting are not announced
    const rounds = JSON.parse(s.pending).map(getRoundById).filter((r) => r && r.is_open && !r.is_test && noticeFits(s, r));
    // Claimed before anything is sent, so the same round is never announced twice
    db.prepare("UPDATE push_subs SET pending = '[]', sent_at = ? WHERE endpoint = ?").run(rounds.length ? new Date().toISOString() : s.sent_at, s.endpoint);
    if (rounds.length) jobs.push({ s, rounds });
  }
  for (let i = 0; i < jobs.length; i += 20) {
    await Promise.all(jobs.slice(i, i + 20).map(async ({ s, rounds }) => {
      const one = rounds.length === 1 ? rounds[0] : null;
      const body = one ? [one.name, one.place_name].filter(Boolean).join(' – ') : M(s.lang, `${rounds.length} nya lunchrundor`, `${rounds.length} new lunch rounds`);
      try {
        await pushTo({ notify_push: s.sub }, 'SamMat', body, one ? `/r/${one.slug}` : '/');
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(s.endpoint);
        else console.error('Rundnotis:', e.statusCode || '', e.message);
      }
    }));
  }
}

// Per-IP limit on new orders (spam protection): ORDER_LIMIT per 10 minutes, default 20
const ORDER_LIMIT = Number(process.env.ORDER_LIMIT || 20);
const orderLog = new Map();
function orderRateOk(req) {
  const now = Date.now();
  const list = (orderLog.get(req.ip) || []).filter((t) => t > now - 600000);
  if (list.length >= ORDER_LIMIT) return false;
  list.push(now);
  orderLog.set(req.ip, list);
  return true;
}

// Validates an order body against the round's menu. Returns { error } or the order fields.
function buildOrder(req, r, old) {
  const { menu, drinks, addons: allAddons, removals: allRemovals, sizes: allSizes } = menuFor(r.place_id);
  const b = req.body;
  const customerName = clean(b.customerName, 40);
  const email = clean(b.email, 120).toLowerCase();
  const menuItemId = toInt(b.menuItemId);
  const addonIds = Array.isArray(b.addonIds) ? b.addonIds.map(toInt) : [];
  const removalIds = Array.isArray(b.removalIds) ? b.removalIds.map(toInt) : [];
  const customRemoval = clean(b.customRemoval, 120);
  if (!customerName) return { error: T(req, 'Ange ditt namn.', 'Enter your name.') };
  if (!isEmail(email)) return { error: T(req, 'Ange en giltig e-postadress.', 'Enter a valid e-mail address.') };
  const domains = splitDomains(r.company_domains);
  if (!emailFitsDomains(email, domains)) {
    const list = domains.map((d) => '@' + d).join(', ');
    return { error: T(req, `Den här beställningen är bara för ${r.company_name} – använd din e-post som slutar på ${list}.`,
      `This order is only for ${r.company_name} – use your e-mail ending in ${list}.`) };
  }
  const item = menu.find((m) => m.id === menuItemId);
  if (!item) return { error: T(req, 'Välj en rätt.', 'Choose a dish.') };

  const addons = allAddons.filter((a) => addonIds.includes(a.id) && optionFits(a, item.id));
  const removals = allRemovals.filter((x) => removalIds.includes(x.id) && optionFits(x, item.id));
  // Size: one per dish if the dish has sizes; the standard one if none is chosen
  const sizes = allSizes.filter((x) => optionFits(x, item.id));
  const size = sizes.length ? (sizes.find((x) => x.id === toInt(b.sizeId)) || sizes.find((x) => x.isDefault) || sizes[0]) : null;
  // Drinks: [{ id, qty }], 1–10 each
  const extras = [];
  for (const e of Array.isArray(b.extras) ? b.extras : []) {
    const d = drinks.find((x) => x.id === toInt(e.id));
    const qty = Math.max(0, Math.min(10, toInt(e.qty) || 0));
    if (d && qty) extras.push({ id: d.id, name: d.name, qty, price: d.price });
  }
  const notify = notifyChoice(b, r, req, old);
  if (notify.error) return { error: notify.error };
  const totalPrice = item.price + (size ? size.price : 0) + addons.reduce((s2, a) => s2 + a.price, 0) + extras.reduce((s2, x) => s2 + x.price * x.qty, 0);
  return {
    customerName, email, item, addons, removals, customRemoval, extras, totalPrice, size, notify,
    sizeText: size && !(size.isDefault || size === sizes[0] && !sizes.some((x) => x.isDefault)) ? size.name : '',
    addonsText: addons.map((a) => a.name).join(', '),
    removalsText: [...removals.map((x) => x.name), ...(customRemoval ? [customRemoval] : [])].join(', '),
    extrasText: extras.map((x) => `${x.qty}× ${x.name}`).join(', '),
    extrasJson: JSON.stringify(extras.map(({ name, qty, price }) => ({ name, qty, price }))),
    selection: JSON.stringify({ menuItemId: item.id, sizeId: size ? size.id : null, addonIds: addons.map((a) => a.id), removalIds: removals.map((x) => x.id),
      extras: extras.map(({ id, qty }) => ({ id, qty })), customRemoval })
  };
}

// "Same as last time": opt-in, keyed on e-mail (hashed) + place, needs the name too when read back
function saveFavorite(r, o, remember) {
  const ek = emailHash(o.email);
  if (remember) {
    db.prepare(`
      INSERT INTO favorites (email_hash, place_id, name_lc, item_name, addons, removals, custom, extras, updated_at, size)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email_hash, place_id) DO UPDATE SET name_lc = excluded.name_lc, item_name = excluded.item_name, size = excluded.size,
        addons = excluded.addons, removals = excluded.removals, custom = excluded.custom, extras = excluded.extras, updated_at = excluded.updated_at
    `).run(ek, r.place_id, o.customerName.toLowerCase(), o.item.name, JSON.stringify(o.addons.map((a) => a.name)),
      JSON.stringify(o.removals.map((x) => x.name)), o.customRemoval, JSON.stringify(o.extras.map(({ name, qty }) => ({ name, qty }))), new Date().toISOString(), o.size ? o.size.name : '');
  } else {
    db.prepare('DELETE FROM favorites WHERE email_hash = ? AND place_id = ?').run(ek, r.place_id);
  }
}

// ---------- Confirm the order by mail (v2.12.0) ----------
const VERIFY_MAX_MAILS = 6; // per order and address
async function sendVerify(id) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const r = o && getRoundById(o.round_id);
  if (!o || !r || o.verified_at || o.deleted_at) return false;
  db.prepare('UPDATE orders SET verify_mail_at = ?, verify_mail_count = verify_mail_count + 1 WHERE id = ?').run(new Date().toISOString(), o.id);
  try {
    await sendMail({ to: o.email, ...verifyMail(o, r) });
    return true;
  } catch (e) {
    console.error(`Bekräftelsemejl #${o.nr}:`, e.message);
    return false;
  }
}

// The payment mail that goes with "pay when ordering"
function sendPayNow(id) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const r = row && getRoundById(row.round_id);
  if (!row || !r || row.deleted_at || r.pay_mode !== 'before' || !mailConfigured || row.pay_mail_at) return;
  payMail(row, r, '')
    .then((m) => sendMail({ to: row.email, subject: m.subject, text: m.text, html: m.html, attachments: m.attachments }))
    .then(() => db.prepare('UPDATE orders SET pay_mail_at = ? WHERE id = ?').run(new Date().toISOString(), row.id))
    .catch((e) => console.error(`Betalmejl #${row.nr}:`, e.message));
}

function markVerified(o) {
  db.prepare('UPDATE orders SET verified_at = ? WHERE id = ?').run(new Date().toISOString(), o.id);
  sendPayNow(o.id);
}

app.post('/api/rounds/:slug/orders', async (req, res) => {
  const r = getRoundBySlug(req.params.slug);
  if (!r) return res.status(404).json({ error: T(req, 'Sambeställningen finns inte (längre).', 'This group order no longer exists.') });
  if (!r.is_open) return res.status(400).json({ error: T(req, 'Beställningen är stängd.', 'Ordering is closed.') });
  if (!orderRateOk(req)) return res.status(429).json({ error: T(req, 'För många beställningar på kort tid. Vänta en stund.', 'Too many orders in a short time. Please wait a moment.') });
  const o = buildOrder(req, r);
  if (o.error) return res.status(400).json({ error: o.error });
  if (r.max_orders && countActive(r.id) >= r.max_orders) {
    return res.status(400).json({ error: T(req, `Rundan är full (${r.max_orders} beställningar).`, `The round is full (${r.max_orders} orders).`), full: true });
  }

  // Internal arrival number per round, never reused (the number people see is given when ordering closes)
  const payToken = newToken();
  let nr, orderId;
  db.transaction(() => {
    nr = db.prepare('SELECT next_nr FROM rounds WHERE id = ?').get(r.id).next_nr;
    db.prepare('UPDATE rounds SET next_nr = next_nr + 1 WHERE id = ?').run(r.id);
    const now = new Date().toISOString();
    orderId = Number(db.prepare(`
      INSERT INTO orders (round_id, nr, customer_name, email, item_name, base_price, addons_text, removals_text, extras_text, extras,
                          selection, lang, total_price, pay_token, confirmed_at, created_at, verified_at, verify_token, size_text, notify_list, notify_number, notify_push, code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(r.id, nr, o.customerName, o.email, o.item.name, o.item.price, o.addonsText, o.removalsText, o.extrasText, o.extrasJson,
      o.selection, langOf(req), o.totalPrice, payToken, r.reminder_sent_at ? now : null, now, VERIFY ? null : now, VERIFY ? newToken() : null, o.sizeText, o.notify.list, o.notify.number, o.notify.push, newCode(r.id)).lastInsertRowid);
  })();
  saveFavorite(r, o, req.body.remember);

  // Pay before: the order page shows Swish right away, and the same payment info is mailed.
  // With mail confirmation on, both wait until the order is confirmed.
  let verifySent = false;
  if (VERIFY) verifySent = await sendVerify(orderId);
  else sendPayNow(orderId);

  const flags = {};
  const lang = langOf(req);
  const shown = locOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId), r.place_id, lang, flags);
  const title = roundTitle(locRound(r, lang, flags));
  res.status(201).json({
    ...autoFlag(flags),
    nr: null, editToken: payToken, code: db.prepare('SELECT code FROM orders WHERE id = ?').get(orderId).code, closeAt: r.close_at, needsVerify: VERIFY, verifySent,
    payMode: r.pay_mode, payToken: r.pay_mode === 'before' && !VERIFY ? payToken : undefined, mailConfigured,
    customerName: o.customerName, creatorName: r.creator_name, email: o.email, title, foodEta: r.food_eta, eventDate: r.event_date,
    isToday: r.event_date === todayStr(), reminderAt: r.reminder_sent_at ? null : r.reminder_at, confirm: Boolean(r.confirm),
    itemName: shown.item_name, addonsText: shown.addons_text, removalsText: shown.removals_text, extrasText: shown.extras_text, totalPrice: o.totalPrice
  });
});

// ---------- Edit / cancel own order (link shown after ordering; works while the round is open) ----------
function ownOrderView(o, r, lang) {
  const flags = {};
  const shown = locOrder(o, r.place_id, lang, flags);
  return {
    ...autoFlag(flags),
    nr: o.num, cancelled: Boolean(o.cancelled_at), verified: Boolean(o.verified_at), canEdit: Boolean(r.is_open), closeAt: r.close_at, slug: r.slug,
    customerName: o.customer_name, email: o.email, text: orderTextFull(shown), totalPrice: o.total_price,
    selection: o.selection ? JSON.parse(o.selection) : null, creatorName: r.creator_name, photo: photoSrc(o.photo), notify: notifyView(o, r), code: o.code
  };
}
app.get('/api/order/:token', (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: T(req, 'Beställningen hittades inte. Rundan kan vara avslutad.', 'Order not found. The round may have ended.') });
  res.json(ownOrderView(o, r, langOf(req)));
});
app.put('/api/order/:token', async (req, res) => {
  const old = orderByToken(req.params.token);
  const r = old && getRoundById(old.round_id);
  if (!old || !r) return res.status(404).json({ error: T(req, 'Beställningen hittades inte.', 'Order not found.') });
  if (!r.is_open) return res.status(400).json({ error: T(req, `Beställningen är stängd – kontakta ${r.creator_name}.`, `Ordering is closed – contact ${r.creator_name}.`) });
  const o = buildOrder(req, r, old);
  if (o.error) return res.status(400).json({ error: o.error });
  if (old.cancelled_at && r.max_orders && countActive(r.id) >= r.max_orders) {
    return res.status(400).json({ error: T(req, `Rundan är full (${r.max_orders} beställningar).`, `The round is full (${r.max_orders} orders).`), full: true });
  }
  db.prepare(`
    UPDATE orders SET customer_name = ?, email = ?, item_name = ?, base_price = ?, addons_text = ?, removals_text = ?, extras_text = ?,
      extras = ?, selection = ?, total_price = ?, final_price = NULL, cancelled_at = NULL, lang = ?, updated_at = ?, size_text = ?, notify_list = ?, notify_number = ?, notify_push = ?, notify_failed_at = NULL WHERE id = ?
  `).run(o.customerName, o.email, o.item.name, o.item.price, o.addonsText, o.removalsText, o.extrasText, o.extrasJson, o.selection,
    o.totalPrice, langOf(req), new Date().toISOString(), o.sizeText, o.notify.list, o.notify.number, o.notify.push, old.id);
  saveFavorite(r, o, req.body.remember);
  // A new address has to be confirmed again; other changes keep the status
  let verifySent;
  if (VERIFY && o.email !== old.email) {
    db.prepare('UPDATE orders SET verified_at = NULL, verify_token = ?, verify_mail_count = 0, pay_mail_at = NULL WHERE id = ?').run(newToken(), old.id);
    verifySent = orderRateOk(req) ? await sendVerify(old.id) : false;
  }
  res.json({ ...ownOrderView(orderByToken(req.params.token), r, langOf(req)), verifySent });
});
// 2.17.0: the six-digit order code opens the order's edit page (same rights as the edit link) while the round is open.
// Five wrong codes in a row from one address block further tries from it for 15 minutes.
const codeFails = new Map();
app.post('/api/rounds/:slug/code', (req, res) => {
  const f = codeFails.get(req.ip);
  if (f && f.until > Date.now()) return res.status(429).json({ error: T(req, 'För många felaktiga koder. Försök igen om en stund.', 'Too many wrong codes. Try again in a while.') });
  const r = getRoundBySlug(req.params.slug);
  const code = String(req.body.code || '').replace(/\D/g, '');
  const o = r && r.is_open && code.length === 6 ? db.prepare('SELECT pay_token, code FROM orders WHERE round_id = ? AND code = ? AND deleted_at IS NULL').get(r.id, code) : null;
  if (!o) {
    const n = (f && (f.until === 0 || f.until > Date.now()) ? f.n : 0) + 1; // a finished lock starts counting again
    codeFails.set(req.ip, { n, until: n >= 5 ? Date.now() + 15 * 60000 : 0 });
    return res.status(400).json({ error: T(req, 'Koden stämmer inte, eller beställningen är stängd.', 'The code is wrong, or ordering is closed.') });
  }
  codeFails.delete(req.ip);
  res.json({ ok: true, token: o.pay_token });
});
app.post('/api/order/:token/resend', async (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: T(req, 'Beställningen hittades inte.', 'Order not found.') });
  if (!VERIFY || o.verified_at) return res.status(400).json({ error: T(req, 'Beställningen är redan bekräftad.', 'The order is already confirmed.') });
  if (!r.is_open) return res.status(400).json({ error: T(req, `Beställningen är stängd – kontakta ${r.creator_name}.`, `Ordering is closed – contact ${r.creator_name}.`) });
  if (o.verify_mail_count >= VERIFY_MAX_MAILS) return res.status(429).json({ error: T(req, `Mejlet har skickats för många gånger. Kontakta ${r.creator_name}.`, `The mail has been sent too many times. Contact ${r.creator_name}.`) });
  if (o.verify_mail_at && Date.now() - Date.parse(o.verify_mail_at) < 60000) return res.status(429).json({ error: T(req, 'Vänta en minut innan du skickar igen.', 'Wait a minute before sending again.') });
  if (!(await sendVerify(o.id))) return res.status(502).json({ error: T(req, 'Mejlet gick inte att skicka. Försök igen senare.', 'The mail could not be sent. Please try again later.') });
  res.json({ ok: true });
});

// Page behind the link in the confirmation mail. GET only reads: mail scanners open links.
function verifyView(order, round, lang) {
  const flags = {};
  const r = locRound(round, lang, flags);
  const o = locOrder(order, round.place_id, lang, flags);
  return {
    ...autoFlag(flags),
    orderNumber: o.num, customerName: o.customer_name, title: roundTitle(r), placeName: r.place_name, orderText: orderTextFull(o),
    verified: Boolean(o.verified_at), cancelled: Boolean(o.cancelled_at), canChange: Boolean(r.is_open), creatorName: r.creator_name,
    roundLink: `/r/${r.slug}`, editLink: `/r/${r.slug}/andra/${o.pay_token}`,
    payLink: r.pay_mode === 'before' && o.verified_at && !o.cancelled_at ? `/pay/${o.pay_token}` : null,
    notify: notifyView(order, round)
  };
}
const orderByVerify = (t) => { const v = clean(t, 64); return /^[a-f0-9]{32}$/.test(v) ? db.prepare('SELECT * FROM orders WHERE verify_token = ? AND deleted_at IS NULL').get(v) : undefined; };
const VERIFY_GONE = (req) => T(req, 'Länken gäller inte (längre). Rundan kan vara avslutad eller adressen ändrad.', "This link isn't valid (any more). The round may have ended or the address was changed.");
app.get('/api/verify/:token', (req, res) => {
  const o = orderByVerify(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: VERIFY_GONE(req) });
  res.json(verifyView(o, r, langOf(req)));
});
app.post('/api/verify/:token', (req, res) => {
  const o = orderByVerify(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: VERIFY_GONE(req) });
  if (!r.is_open) return res.status(400).json({ error: T(req, `Beställningen är redan stängd – kontakta ${r.creator_name}.`, `Ordering is already closed – contact ${r.creator_name}.`) });
  if (req.body.answer === 'yes') {
    db.prepare('UPDATE orders SET cancelled_at = NULL WHERE id = ?').run(o.id);
    if (!o.verified_at) markVerified(o);
  } else if (req.body.answer === 'no') {
    db.prepare('UPDATE orders SET cancelled_at = ?, confirmed_at = NULL WHERE id = ?').run(new Date().toISOString(), o.id);
  } else return res.status(400).json({ error: 'Okänt svar.' });
  res.json(verifyView(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id), r, langOf(req)));
});
app.post('/api/order/:token/cancel', (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: T(req, 'Beställningen hittades inte.', 'Order not found.') });
  if (!r.is_open) return res.status(400).json({ error: T(req, `Beställningen är stängd – kontakta ${r.creator_name}.`, `Ordering is closed – contact ${r.creator_name}.`) });
  db.prepare('UPDATE orders SET cancelled_at = ?, confirmed_at = NULL WHERE id = ?').run(new Date().toISOString(), o.id);
  res.json(ownOrderView(orderByToken(req.params.token), r, langOf(req)));
});

// "Same as last time" – needs e-mail AND name, mapped onto the place's current menu
app.post('/api/rounds/:slug/last', (req, res) => {
  const r = getRoundBySlug(req.params.slug);
  if (!r) return res.status(404).json({ error: 'Sambeställningen finns inte (längre).' });
  const email = clean(req.body.email, 120).toLowerCase();
  const name = clean(req.body.name, 40).toLowerCase();
  if (!isEmail(email) || !name) return res.json({ found: false });
  const f = db.prepare('SELECT * FROM favorites WHERE email_hash = ? AND place_id = ? AND name_lc = ?').get(emailHash(email), r.place_id, name);
  if (!f) return res.json({ found: false });
  const { menu, drinks, addons, removals, sizes } = menuFor(r.place_id);
  const item = menu.find((m) => m.name === f.item_name);
  const favSize = sizes.find((x) => x.name === f.size && optionFits(x, item?.id));
  if (!item) return res.json({ found: false });
  const pick = (list, names) => list.filter((x) => JSON.parse(names).includes(x.name) && optionFits(x, item.id)).map((x) => x.id);
  const favExtras = JSON.parse(f.extras || '[]').map((e) => ({ d: drinks.find((x) => x.name === e.name), qty: e.qty })).filter((e) => e.d);
  const flags = {};
  const shown = locOrder({ item_name: f.item_name, size_text: favSize && !favSize.isDefault ? favSize.name : '', addons_text: JSON.parse(f.addons).join(', '),
    removals_text: [...JSON.parse(f.removals), ...(f.custom ? [f.custom] : [])].join(', '), selection: JSON.stringify({ customRemoval: f.custom }),
    extras: JSON.stringify(favExtras.map((e) => ({ name: e.d.name, qty: e.qty }))), extras_text: favExtras.map((e) => `${e.qty}× ${e.d.name}`).join(', ') },
  r.place_id, langOf(req), flags);
  res.json({
    ...autoFlag(flags),
    found: true, itemName: shown.item_name, menuItemId: item.id, sizeId: favSize ? favSize.id : null,
    addonIds: pick(addons, f.addons), removalIds: pick(removals, f.removals), custom: f.custom, updatedAt: f.updated_at,
    extras: favExtras.map((e) => ({ id: e.d.id, qty: e.qty })),
    label: orderTextFull(shown)
  });
});

// Forget everything remembered for an e-mail (all places)
app.post('/api/forget', (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const endpoint = clean(req.body.endpoint, 1500); // 2.21.0: this phone's notice of new rounds
  if (!isEmail(email) && (email || !endpoint)) return res.status(400).json({ error: 'Ange en giltig e-postadress.' });
  const removed = email ? db.prepare('DELETE FROM favorites WHERE email_hash = ?').run(emailHash(email)).changes : 0;
  const notice = endpoint ? db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint).changes : 0;
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  res.json({ ok: true, removed, notice });
});

app.get('/api/info', (req, res) => res.json({ statsOn: statsOn(), newRoundNotice: noticeOn(), paidChannels: getChannels().filter((c) => c.active && c.price > 0).map((c) => ({ id: c.id, name: c.name, nameEn: c.nameEn || '', price: c.price })), notifyChannels: getChannels().some((c) => c.active), notifyNumbers: getChannels().some((c) => c.active && needsNumber(c)), favoriteDays: FAVORITE_DAYS, purgeDays: PURGE_DAYS, backupDays: BACKUP_DAYS, mailConfigured, createPin: Boolean(CREATE_PIN), verifyOrders: VERIFY, translate: tr.provider, hookPeople: getHooks().some((h) => h.people), photos: PHOTOS,
  createPinDigits: /^\d{4,8}$/.test(CREATE_PIN) ? CREATE_PIN.length : 0 }));

// Check the start-a-round PIN before the form is filled in (same lockout as other PINs)
app.post('/api/create-pin', (req, res) => {
  if (!CREATE_PIN) return res.json({ ok: true });
  if (!pinOk(req, res, CREATE_PIN)) return;
  res.json({ ok: true });
});

const notifyLabel = (o, L) => `${M(L, 'Avisering', 'Notification')} – ${chosen(o).filter((e) => !e.f && e.p > 0).map((e) => { const c = channelById(e.c); return c ? (L === 'en' && c.nameEn ? c.nameEn : c.name) : ''; }).filter(Boolean).join(', ')}`;
// Payment page data (link from the payment mail)
app.get('/api/pay/:token', async (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: 'Betalningen hittades inte. Rundan kan vara avslutad.' });
  if (!o.verified_at) return res.status(400).json({ error: T(req, 'Bekräfta beställningen via mejlet först.', 'Confirm the order from the e-mail first.') });
  if (r.pay_mode === 'organiser') return res.status(400).json({ error: T(req, `${r.creator_name} bjuder – du behöver inte betala något.`, `${r.creator_name} is paying – you do not need to pay anything.`) });
  const mo = money(o, sharesFor(r.id));
  const sw = swishFor(o, r, mo.outstanding);
  let qrSvg = '';
  try { qrSvg = await QRCode.toString(sw.qrText, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }); } catch { /* ignore */ }
  const flags = {};
  const rl = locRound(r, langOf(req), flags);
  const ol = locOrder(o, r.place_id, langOf(req), flags);
  res.json({
    ...autoFlag(flags),
    orderNumber: o.num, customerName: o.customer_name, placeName: r.place_name, title: roundTitle(rl),
    orderText: orderTextFull(ol), amount: sw.amount, estimated: o.total_price, paid: mo.isPaid || o.cancelled_at != null,
    food: mo.food, share: mo.share, sharedLabel: rl.shared_label, alreadyPaid: mo.paid, owed: mo.owed,
    fee: mo.fee, feeLabel: mo.fee ? notifyLabel(o, langOf(req)) : '',
    swishNumber: r.swish_number, swishMessage: sw.message, swishAppUrl: sw.appUrl, qrSvg,
    swishChanged: Boolean(r.swish_changed_at)
  });
});

// Confirm / cancel page (link in the reminder). GET only reads; the change needs a POST from the page,
// so mail scanners that open links can't confirm or cancel anyone.
function answerView(order, round, lang) {
  const flags = {};
  const r = locRound(round, lang, flags);
  const o = locOrder(order, round.place_id, lang, flags);
  return {
    ...autoFlag(flags),
    orderNumber: o.num, customerName: o.customer_name, title: roundTitle(r), placeName: r.place_name,
    eventDate: r.event_date, foodEta: r.food_eta, orderText: orderTextFull(o), editLink: `/r/${r.slug}/andra/${o.pay_token}`,
    confirmed: Boolean(o.confirmed_at), cancelled: Boolean(o.cancelled_at), canChange: Boolean(r.is_open),
    creatorName: r.creator_name, roundLink: `/r/${r.slug}`, payMode: r.pay_mode, paid: (o.paid_amount || 0) > 0,
    notify: notifyView(order, round)
  };
}
// Change only the notification choice (from the confirm page and the reminder page), while ordering is open
function setNotify(o, r, req, res, viewOf) {
  if (!r.is_open) return res.status(400).json({ error: T(req, `Beställningen är redan stängd – kontakta ${r.creator_name}.`, `Ordering is already closed – contact ${r.creator_name}.`) });
  const n = notifyChoice(req.body, r, req, o);
  if (n.error) return res.status(400).json({ error: n.error });
  db.prepare('UPDATE orders SET notify_list = ?, notify_number = ?, notify_push = ?, notify_failed_at = NULL WHERE id = ?').run(n.list, n.number, n.push, o.id);
  res.json(viewOf(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)));
}
app.patch('/api/answer/:token/notify', (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: T(req, 'Beställningen hittades inte. Rundan kan vara avslutad.', 'Order not found. The round may have ended.') });
  setNotify(o, r, req, res, (x) => answerView(x, r, langOf(req)));
});
app.patch('/api/verify/:token/notify', (req, res) => {
  const o = orderByVerify(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: VERIFY_GONE(req) });
  setNotify(o, r, req, res, (x) => verifyView(x, r, langOf(req)));
});
app.get('/api/answer/:token', (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: 'Beställningen hittades inte. Rundan kan vara avslutad.' });
  res.json(answerView(o, r, langOf(req)));
});
app.post('/api/answer/:token', (req, res) => {
  const o = orderByToken(req.params.token);
  const r = o && getRoundById(o.round_id);
  if (!o || !r) return res.status(404).json({ error: 'Beställningen hittades inte. Rundan kan vara avslutad.' });
  if (!r.is_open) return res.status(400).json({ error: `Beställningen är redan stängd – kontakta ${r.creator_name}.` });
  const now = new Date().toISOString();
  if (req.body.answer === 'yes') db.prepare('UPDATE orders SET confirmed_at = ?, cancelled_at = NULL WHERE id = ?').run(now, o.id);
  else if (req.body.answer === 'no') db.prepare('UPDATE orders SET cancelled_at = ?, confirmed_at = NULL WHERE id = ?').run(now, o.id);
  else return res.status(400).json({ error: 'Okänt svar.' });
  res.json(answerView(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id), r, langOf(req)));
});

// ---------- Round management (round PIN or site admin) ----------
app.post('/api/rounds/:slug/login', (req, res) => {
  const r = getAnyRound(req.params.slug); // also an ended round, so it can be restored
  if (!r) return res.status(404).json({ error: 'Sambeställningen finns inte (längre).' });
  if (!pinOk(req, res, r.pin, r.id)) return;
  roundFails.delete(r.id);
  grant(req, res, `round:${r.id}`);
  res.json({ ok: true });
});

// v2.16.0: the sum of the notification fees the organiser has collected and should forward to the admin (Swish number in settings)
async function feeBoxFor(r, opts = {}) {
  if (r.free_notify) return null;
  const sh = sharesFor(r.id);
  const by = new Map(); let total = 0;
  for (const o of ordersOf(r.id)) {
    if (money(o, sh).notifyCost <= 0) continue; // cancelled or not confirmed
    for (const e of chosen(o)) {
      if (e.f || !(e.p > 0)) continue;
      const name = (channelById(e.c) || {}).name || '?';
      const g = by.get(name) || { name, count: 0, fee: 0 };
      g.count += 1; g.fee += e.p; total += e.p; by.set(name, g);
    }
  }
  if (!total) return null;
  const number = getSetting('fee_swish', '');
  const box = { total, channels: [...by.values()], swishNumber: number || null, mailedAt: r.fee_mail_at || null };
  if (number) {
    const payee = swishDigits(number);
    const message = swishMessage(`SamMat avisering - ${roundTitle(r)}`);
    box.swishMessage = message;
    box.swishAppUrl = 'swish://payment?data=' + encodeURIComponent(JSON.stringify({ version: 1, payee: { value: payee }, amount: { value: total }, message: { value: message, editable: false } }));
    try { box.qrSvg = await QRCode.toString(`C${payee};${total};${message};0`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }); } catch { box.qrSvg = ''; }
    if (opts.png) box.qrPng = await QRCode.toBuffer(`C${payee};${total};${message};0`, { type: 'png', width: 360, margin: 2, errorCorrectionLevel: 'M' });
  }
  return box;
}
// v2.16.1: the same box by mail to the organiser (automatically once after "Maten är här", and by a button)
function feeMail(r, box) {
  const L = r.lang || 'sv';
  const subject = `${M(L, 'Aviseringsavgifter att föra vidare', 'Notification fees to forward')}: ${box.total} kr – ${roundTitle(r)}`;
  const rows = box.channels.map((c) => [`${c.name} × ${c.count}`, `${c.fee} kr`]);
  const text = [
    M(L, `Hej ${r.creator_name}!`, `Hi ${r.creator_name}!`), '',
    M(L, `Avgifterna för aviseringar i ${roundTitle(r)} ligger redan i beloppen som folk betalar till dig. Skicka summan vidare till den som driver sidan.`,
      `The notification fees in ${roundTitle(r)} are already inside the amounts people pay you. Forward the sum to whoever runs the site.`), '',
    ...rows.map(([a, b]) => `  ${a}: ${b}`), `  ${M(L, 'Summa', 'Total')}: ${box.total} kr`, '',
    ...(box.swishNumber ? [`${M(L, 'Swisha till', 'Swish to')}: ${box.swishNumber}`, `${M(L, 'Meddelande', 'Message')}: ${box.swishMessage}`]
      : [M(L, 'Den som driver sidan har inte lagt in något Swish-nummer för avgifterna än.', 'Whoever runs the site has not entered a Swish number for the fees yet.')]), '', M(L, 'Tack!', 'Thanks!')
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0 0 6px">${M(L, 'Hej', 'Hi')} ${escHtml(r.creator_name)}!</p>
    <p style="margin:0 0 10px">${M(L, 'Avgifterna för aviseringar ligger redan i beloppen som folk betalar till dig. Skicka summan vidare till den som driver sidan.', 'The notification fees are already inside the amounts people pay you. Forward the sum to whoever runs the site.')}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 10px;font-size:14px;color:#5b6570">
      ${rows.map(([a, b]) => `<tr><td style="padding:2px 16px 2px 0">${escHtml(a)}</td><td style="padding:2px 0;text-align:right">${escHtml(b)}</td></tr>`).join('')}
      <tr><td style="padding:4px 16px 2px 0;color:#1d2530"><strong>${M(L, 'Summa', 'Total')}</strong></td><td style="padding:4px 0 2px;text-align:right;color:#1d2530"><strong>${box.total} kr</strong></td></tr></table>
    ${box.swishNumber ? `<div style="margin:6px 0"><img src="cid:feeqr" width="180" height="180" alt="Swish QR" style="display:block;border:0;width:180px;height:180px"></div>
      <div style="margin:8px 0">${btn(box.swishAppUrl, `${M(L, 'Öppna Swish', 'Open Swish')} · ${box.total} kr`, '#05c46b')}</div>
      <p style="margin:6px 0;font-size:14px;color:#5b6570">${M(L, 'Swish till', 'Swish to')} <strong>${escHtml(box.swishNumber)}</strong><br>${M(L, 'Meddelande', 'Message')}: ${escHtml(box.swishMessage)}</p>`
      : `<p style="margin:6px 0;color:#5b6570">${M(L, 'Den som driver sidan har inte lagt in något Swish-nummer för avgifterna än.', 'Whoever runs the site has not entered a Swish number for the fees yet.')}</p>`}
    <p style="margin:14px 0 0">${M(L, 'Tack!', 'Thanks!')}</p>`, L);
  return { subject, text, html, attachments: box.qrPng ? [{ filename: 'swish-avgift.png', content: box.qrPng, contentType: 'image/png', cid: 'feeqr', contentDisposition: 'inline' }] : [] };
}
// Returns the total sent, or null if there is nothing to send (no fees, "no fee" round, no mail)
async function sendFeeMail(roundId) {
  const r = getRoundById(roundId);
  if (!r || !mailConfigured || !r.creator_email) return null;
  const box = await feeBoxFor(r, { png: true });
  if (!box) return null;
  await sendMail({ to: r.creator_email, ...feeMail(r, box) });
  db.prepare('UPDATE rounds SET fee_mail_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
  return box.total;
}
const autoFeeMail = async (roundId) => {
  const r = getRoundById(roundId);
  if (!r || r.fee_auto_at) return; // automatically only once per round (a manual send does not count)
  try { if (await sendFeeMail(roundId) !== null) db.prepare('UPDATE rounds SET fee_auto_at = ? WHERE id = ?').run(new Date().toISOString(), roundId); } catch (e) { console.error('Avgiftsmejl till arrangören misslyckades:', e.message); }
};
app.post('/api/rounds/:slug/mail/fee', requireRound, async (req, res) => {
  if (!mailConfigured) return res.status(400).json({ error: 'Mejl är inte konfigurerat på servern.' });
  try {
    const total = await sendFeeMail(req.round.id);
    if (total === null) return res.status(400).json({ error: 'Det finns inga aviseringsavgifter att föra vidare i den här rundan.' });
    res.json({ ok: true, total, sentAt: getRoundById(req.round.id).fee_mail_at });
  } catch (e) { res.status(502).json({ error: 'Mejlet kunde inte skickas: ' + e.message }); }
});
app.get('/api/rounds/:slug/manage', async (req, res) => {
  const any = getAnyRound(req.params.slug);
  if (any && any.ended_at && canManage(req, any)) { // only what is needed to offer the restore
    return res.json({ ended: true, round: { title: roundTitle(any), slug: any.slug, endedAt: any.ended_at, deleteOn: deleteOn(any),
      orderCount: db.prepare('SELECT COUNT(*) AS n FROM orders WHERE round_id = ? AND deleted_at IS NULL').get(any.id).n } });
  }
  if (any && any.ended_at) return res.status(401).json({ error: 'Ange rundans PIN-kod.' });
  let passed = false;
  requireRound(req, res, () => { passed = true; });
  if (!passed) return;
  const admin = isAdmin(req); // only the site admin sees whole addresses
  res.json({
    mailConfigured,
    feeBox: await feeBoxFor(req.round),
    round: manageRound(req.round),
    orders: (() => { const sh = sharesFor(req.round.id); return allOrdersOf(req.round.id).map((o) => ({ ...money(o, sh),
      order_number: o.num, ref: o.nr, size_text: o.size_text, notify_channel: chosen(o).map((e) => (channelById(e.c) || {}).name).filter(Boolean).join(', ') || null, notify_failed: chosen(o).some((e) => e.f), customer_name: o.customer_name, email: admin ? o.email : maskEmail(o.email), item_name: o.item_name,
      addons_text: o.addons_text, removals_text: o.removals_text, extras_text: o.extras_text, extras: JSON.parse(o.extras || '[]'),
      updated_at: o.updated_at, total_price: o.total_price,
      final_price: o.final_price, paid_amount: o.paid_amount, food_mail_at: o.food_mail_at, pay_mail_at: o.pay_mail_at, created_at: o.created_at,
      confirmed_at: o.confirmed_at, verified_at: o.verified_at, cancelled_at: o.cancelled_at, reminder_mail_at: o.reminder_mail_at, pay_remind_at: o.pay_remind_at
    })); })(),
    deleted: deletedOrdersOf(req.round.id).map((o) => ({ ref: o.nr, order_number: o.num, customer_name: o.customer_name, item_name: o.item_name,
      total_price: o.total_price, paid_amount: o.paid_amount, deleted_at: o.deleted_at }))
  });
});

app.patch('/api/rounds/:slug', requireRound, (req, res) => {
  const r = req.round;
  const b = req.body;
  const set = {};
  if ('name' in b) set.name = clean(b.name, 50);
  if ('swishNumber' in b) {
    const n = cleanSwish(b.swishNumber);
    if (swishDigits(n).length < 8) return res.status(400).json({ error: 'Ange ett giltigt Swish-nummer.' });
    set.swish_number = n;
    if (r.swish_number && swishKey(n) !== swishKey(r.swish_number)) set.swish_changed_at = new Date().toISOString(); // stays for the rest of the round
  }
  if ('foodEta' in b) set.food_eta = cleanEta(b.foodEta);
  if ('closeAt' in b && !(b.closeAt && r.close_at && Date.parse(b.closeAt) === Date.parse(r.close_at))) {
    const c = parseCloseAt(b.closeAt);
    if (c.error) return res.status(400).json({ error: c.error });
    set.close_at = c.value;
  }
  if ('creatorEmail' in b) {
    const e = clean(b.creatorEmail, 120).toLowerCase();
    if (e && !isEmail(e)) return res.status(400).json({ error: 'Ogiltig e-postadress.' });
    set.creator_email = e;
  }
  if ('mailOrders' in b) set.mail_orders = b.mailOrders ? 1 : 0;
  if ('eventDate' in b && b.eventDate !== r.event_date) {
    const d = parseEventDate(b.eventDate);
    if (d.error) return res.status(400).json({ error: d.error });
    set.event_date = d.value;
  }
  if ('reminderAt' in b) {
    const same = b.reminderAt && r.reminder_at && Date.parse(b.reminderAt) === Date.parse(r.reminder_at);
    if (!same) {
      const m = parseFuture(b.reminderAt, 'påminnelsetid');
      if (m.error) return res.status(400).json({ error: m.error });
      set.reminder_at = m.value;
      set.reminder_sent_at = null; // a new time means it goes out again
    }
  }
  if ('confirm' in b) set.confirm = b.confirm ? 1 : 0;
  if ('payMode' in b) set.pay_mode = payModeOf(b.payMode);
  if ('companyId' in b) set.company_id = companyIdOr(b.companyId);
  if ('maxOrders' in b) {
    const m = parseMax(b.maxOrders);
    if (m.error) return res.status(400).json({ error: m.error });
    set.max_orders = m.value;
  }
  if ('offChannels' in b) set.off_channels = offList(b.offChannels);
  if ('sharedCost' in b) set.shared_cost = Math.max(0, Math.min(100000, toInt(b.sharedCost) || 0));
  if ('sharedLabel' in b) set.shared_label = clean(b.sharedLabel, 40);
  if ('payRemindHours' in b) set.pay_remind_hours = [0, 2, 4, 24, 48].includes(toInt(b.payRemindHours)) ? toInt(b.payRemindHours) : 0;
  if ('isOpen' in b) {
    set.is_open = b.isOpen ? 1 : 0;
    if (b.isOpen && r.close_at && Date.parse(r.close_at) <= Date.now() && !('closeAt' in b)) set.close_at = null; // reopened after auto close
  }
  const mailFlag = 'mailOrders' in b ? set.mail_orders : r.mail_orders;
  const mailTo = 'creatorEmail' in b ? set.creator_email : r.creator_email;
  if (mailFlag && !mailTo) return res.status(400).json({ error: 'Ange e-post för att få orderlistan mejlad.' });

  const keys = Object.keys(set);
  if (keys.length) {
    db.prepare(`UPDATE rounds SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => set[k]), r.id);
  }
  const updated = getRoundById(r.id);
  if ('offChannels' in b) { // a way that was switched off is removed from the orders already made (they keep the mail, and lose that fee)
    const off = offIds(updated);
    for (const o of db.prepare('SELECT id, notify_list FROM orders WHERE round_id = ?').all(r.id)) {
      const l = chosen(o); const keep = l.filter((e) => !off.includes(e.c));
      if (keep.length !== l.length) db.prepare('UPDATE orders SET notify_list = ? WHERE id = ?').run(JSON.stringify(keep), o.id);
    }
  }
  if ('name' in b || 'sharedLabel' in b) tr.sync({ roundId: r.id });
  if (r.is_open && !updated.is_open) { numberOrders(r.id); onClosed(getRoundById(r.id)).catch(() => {}); emit('round.closed', updated); }
  res.json({ ok: true, round: manageRound(updated) });
});

app.get('/api/rounds/:slug/translations', requireRound, (req, res) => {
  res.json({ on: tr.on, rows: tr.on ? tr.list({ roundId: req.round.id }) : [] });
});
app.put('/api/rounds/:slug/translations', requireRound, (req, res) => {
  const w = tr.on && tr.wanted({ roundId: req.round.id }).find((x) => x.field === req.body.field);
  if (!w) return res.status(404).json({ error: 'Finns inte.' });
  const value = clean(req.body.value, 80);
  if (!tr.correct(w, req.body.lang, value)) return res.status(404).json({ error: 'Finns inte.' });
  if (!value) tr.sync({ roundId: req.round.id });
  res.json({ ok: true });
});

app.post('/api/rounds/:slug/end', requireRound, (req, res) => {
  endRound(req.round.id);
  res.json({ ok: true });
});
// 2.23.0: bring an ended round back (round PIN or site admin)
app.post('/api/rounds/:slug/restore', (req, res) => {
  const r = getAnyRound(req.params.slug);
  if (!r) return res.status(404).json({ error: 'Sambeställningen finns inte (längre).' });
  if (!canManage(req, r)) return res.status(401).json({ error: 'Ange rundans PIN-kod.' });
  if (r.ended_at) {
    db.prepare('UPDATE rounds SET ended_at = NULL WHERE id = ?').run(r.id);
    // A reminder that fell due while the round was ended is not sent for food on a day that has passed
    if (r.reminder_at && !r.reminder_sent_at && r.event_date < todayStr()) db.prepare('UPDATE rounds SET reminder_at = NULL WHERE id = ?').run(r.id);
  }
  res.json({ ok: true });
});

const findOrder = (r, nr) => db.prepare('SELECT * FROM orders WHERE round_id = ? AND nr = ? AND deleted_at IS NULL').get(r.id, toInt(nr));

app.patch('/api/rounds/:slug/orders/:nr/paid', requireRound, (req, res) => {
  // Ticking "Swishat" records what they owe right now; a later shared cost or price change leaves a remainder
  const o = findOrder(req.round, req.params.nr);
  if (!o) return res.status(404).json({ error: 'Beställningen finns inte.' });
  const owed = money(o, sharesFor(req.round.id)).owed;
  db.prepare('UPDATE orders SET paid_amount = ?, paid = ? WHERE id = ?').run(req.body.paid ? owed : 0, req.body.paid ? 1 : 0, o.id);
  res.json({ ok: true });
});

// Actual price from the receipt. Empty / null = back to the menu price.
app.patch('/api/rounds/:slug/orders/:nr/price', requireRound, (req, res) => {
  const raw = req.body.price;
  const price = raw === null || raw === '' || raw === undefined ? null : toInt(raw);
  if (price !== null && (Number.isNaN(price) || price < 0 || price > 100000)) return res.status(400).json({ error: 'Ogiltigt pris.' });
  db.prepare('UPDATE orders SET final_price = ? WHERE round_id = ? AND nr = ? AND deleted_at IS NULL').run(price, req.round.id, toInt(req.params.nr));
  res.json({ ok: true });
});

app.patch('/api/rounds/:slug/orders/:nr/restore', requireRound, (req, res) => {
  db.prepare('UPDATE orders SET cancelled_at = NULL WHERE round_id = ? AND nr = ? AND deleted_at IS NULL').run(req.round.id, toInt(req.params.nr));
  numberIfClosed(req.round);
  res.json({ ok: true });
});

// The organiser accepts an order that was never confirmed by mail (also after ordering has closed)
app.patch('/api/rounds/:slug/orders/:nr/approve', requireRound, (req, res) => {
  const o = findOrder(req.round, req.params.nr);
  if (!o) return res.status(404).json({ error: 'Beställningen finns inte.' });
  if (!o.verified_at) markVerified(o);
  numberIfClosed(req.round);
  res.json({ ok: true });
});

// Delete = mark. The order keeps its number, code and photo, and can be restored until the clean-up.
app.delete('/api/rounds/:slug/orders/:nr', requireRound, (req, res) => {
  db.prepare('UPDATE orders SET deleted_at = ? WHERE round_id = ? AND nr = ? AND deleted_at IS NULL').run(new Date().toISOString(), req.round.id, toInt(req.params.nr));
  res.json({ ok: true });
});
app.patch('/api/rounds/:slug/orders/:nr/undelete', requireRound, (req, res) => {
  const r = req.round;
  const o = db.prepare('SELECT * FROM orders WHERE round_id = ? AND nr = ? AND deleted_at IS NOT NULL').get(r.id, toInt(req.params.nr));
  if (!o) return res.status(404).json({ error: 'Beställningen finns inte.' });
  if (!o.cancelled_at && r.max_orders && countActive(r.id) >= r.max_orders) {
    return res.status(400).json({ error: T(req, `Rundan är full (${r.max_orders} beställningar). Höj maxantalet för att återställa.`, `The round is full (${r.max_orders} orders). Raise the maximum to restore.`) });
  }
  db.prepare('UPDATE orders SET deleted_at = NULL WHERE id = ?').run(o.id);
  numberIfClosed(r);
  res.json({ ok: true });
});

// ---------- Mail templates: plain white, logo image, just the facts. Swedish or English per recipient. ----------
const FONT = "'Nunito Sans',Helvetica,Arial,sans-serif";
const SLAB = "Bitter,Rockwell,Georgia,'Times New Roman',serif";
const M = (lang, sv, en) => (lang === 'en' ? en : sv);

function mailLayout(bodyHtml, lang = 'sv') {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#ffffff;color:#1e272e;font-family:${FONT};font-size:15px;line-height:1.5">
  <div style="max-width:480px;margin:0 auto;padding:28px 20px">
    <div style="margin-bottom:20px"><img src="cid:sammatlogo" width="122" height="36" alt="SamMat"
      style="display:block;border:0;width:122px;height:36px;font-family:Impact,'Arial Black',sans-serif;font-size:26px;color:#f53b57"></div>
    ${bodyHtml}
    <div style="margin-top:28px;padding-top:12px;border-top:1px solid #e6e8eb;color:#8a929b;font-size:12px">
      ${escHtml(PUBLIC_URL.replace(/^https?:\/\//, ''))}
    </div>
  </div>
</body></html>`;
}

const box = (inner) => `<div style="margin:14px 0;padding:10px 14px;border-left:3px solid #f53b57;background:#f7f8f9">${inner}</div>`;
const orderBox = (o) => box(`${o.num ? `<strong>#${o.num}</strong> ` : ''}${escHtml(orderTextFull(o))}`);
const extraHtml = (extra) => (extra ? `<p style="margin:14px 0">${escHtml(extra).replace(/\n/g, '<br>')}</p>` : '');
const link = (href, text) => `<a href="${escHtml(href)}" style="color:#f53b57;font-weight:700">${escHtml(text)}</a>`;
const btn = (href, text, bg) => `<a href="${escHtml(href)}" style="display:inline-block;background:${bg};color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:700;margin:0 8px 8px 0">${escHtml(text)}</a>`;
const editLink = (o, r) => `${PUBLIC_URL}/r/${r.slug}/andra/${o.pay_token}`;

function createdMail(r) {
  const L = r.lang || 'sv';
  const m = manageRound(r);
  const subject = M(L, `Din sambeställning: ${roundTitle(r)} (PIN ${r.pin})`, `Your group order: ${roundTitle(r)} (PIN ${r.pin})`);
  const text = [
    M(L, `Hej ${r.creator_name}!`, `Hi ${r.creator_name}!`), '',
    M(L, `Din sambeställning "${roundTitle(r)}" (${r.place_name}) är igång.`, `Your group order "${roundTitle(r)}" (${r.place_name}) is up.`), '',
    M(L, `Dela länken: ${m.link}`, `Share the link: ${m.link}`),
    M(L, `Hantera: ${m.manageLink}`, `Manage: ${m.manageLink}`),
    `PIN: ${r.pin}`,
    ...(r.event_date !== todayStr() ? ['', `${M(L, 'Datum', 'Date')}: ${dateL(r.event_date, L)}`] : []),
    ...(r.close_at ? ['', M(L, `Beställningen stängs automatiskt ${dayTimeL(r.close_at, L)}.`, `Ordering closes automatically ${dayTimeL(r.close_at, L)}.`)] : []),
    ...(r.reminder_at ? [M(L, `Påminnelse${r.confirm ? ' (med bekräfta/avboka)' : ''} skickas ${dayTimeL(r.reminder_at, L)}.`,
      `Reminder${r.confirm ? ' (with confirm/cancel)' : ''} is sent ${dayTimeL(r.reminder_at, L)}.`)] : []),
    ...(r.mail_orders ? [M(L, 'Du får orderlistan mejlad när den stängs.', 'You get the order list by mail when it closes.')] : [])
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0 0 6px">${M(L, 'Hej', 'Hi')} ${escHtml(r.creator_name)}!</p>
    <p style="margin:0">${M(L, 'Din sambeställning', 'Your group order')} <strong>${escHtml(roundTitle(r))}</strong> (${escHtml(r.place_name)}) ${M(L, 'är igång.', 'is up.')}</p>
    ${box(`${M(L, 'Dela länken', 'Share the link')}:<br>${link(m.link, m.link)}`)}
    <p style="margin:6px 0">${M(L, 'Hantera rundan', 'Manage the round')}: ${link(m.manageLink, M(L, 'öppna admin', 'open admin'))}<br>
      PIN: <strong style="font-family:${SLAB};font-size:20px;letter-spacing:2px">${escHtml(r.pin)}</strong></p>
    ${r.event_date !== todayStr() ? `<p style="margin:10px 0 0">${M(L, 'Datum', 'Date')}: <strong>${escHtml(dateL(r.event_date, L))}</strong></p>` : ''}
    ${r.close_at ? `<p style="margin:10px 0 0">${M(L, 'Beställningen stängs automatiskt', 'Ordering closes automatically')} <strong>${escHtml(dayTimeL(r.close_at, L))}</strong>.</p>` : ''}
    ${r.reminder_at ? `<p style="margin:4px 0 0">${M(L, `Påminnelse${r.confirm ? ' (med bekräfta/avboka)' : ''} skickas`, `Reminder${r.confirm ? ' (with confirm/cancel)' : ''} is sent`)} ${escHtml(dayTimeL(r.reminder_at, L))}.</p>` : ''}
    ${r.mail_orders ? `<p style="margin:4px 0 0">${M(L, 'Du får orderlistan mejlad när den stängs.', 'You get the order list by mail when it closes.')}</p>` : ''}`, L);
  return { subject, text, html };
}

function groupLines(orders) {
  const groups = new Map();
  for (const o of orders) {
    const t = orderText(o);
    const g = groups.get(t) || { n: 0, t, nrs: [] };
    g.n += 1; g.nrs.push(who(o));
    groups.set(t, g);
  }
  return [...groups.values()].sort((a, b) => a.t.localeCompare(b.t, 'sv')).map((g) => `${g.n}× ${g.t} (${g.nrs.join(', ')})`);
}

// To the creator. The lines are what the restaurant gets, so they stay as typed in the menu.
function orderListMail(r, orders) {
  const L = r.lang || 'sv';
  const m = manageRound(r);
  const subject = M(L, `Orderlista: ${roundTitle(r)} (${orders.length} st)`, `Order list: ${roundTitle(r)} (${orders.length})`);
  const lines = orders.map(orderLine);
  const groups = groupLines(orders);
  const drinks = drinkLines(orders);
  const drinkHead = M(L, 'Dricka (hämtas själv)', 'Drinks (pick up yourself)');
  const text = [
    `${M(L, 'Orderlista', 'Order list')} – ${roundTitle(r)} (${r.place_name})`, '',
    ...(lines.length ? lines : [M(L, 'Inga beställningar.', 'No orders.')]),
    ...(drinks.length ? ['', `${drinkHead}:`, ...drinks] : []),
    ...(groups.length ? ['', `${M(L, 'Sammanställt', 'Summary')}:`, ...groups] : []),
    '', `${M(L, 'Hantera', 'Manage')}: ${m.manageLink}  (PIN ${r.pin})`
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0">${M(L, 'Beställningen', 'The order')} <strong>${escHtml(roundTitle(r))}</strong> (${escHtml(r.place_name)}) ${M(L, 'är stängd', 'is closed')} – ${orders.length} ${M(L, 'st', 'orders')}.</p>
    ${box(lines.length ? lines.map(escHtml).join('<br>') : M(L, 'Inga beställningar.', 'No orders.'))}
    ${drinks.length ? `<p style="margin:14px 0 4px;color:#5b6570">${drinkHead}</p>${box(drinks.map(escHtml).join('<br>'))}` : ''}
    ${groups.length ? `<p style="margin:14px 0 4px;color:#5b6570">${M(L, 'Sammanställt', 'Summary')}</p>${box(groups.map(escHtml).join('<br>'))}` : ''}
    <p style="margin:14px 0 0">${link(m.manageLink, M(L, 'Hantera rundan', 'Manage the round'))} · PIN ${escHtml(r.pin)}</p>`, L);
  return { subject, text, html };
}

function reminderMail(order, round) {
  const L = order.lang || 'sv';
  const o = locOrder(order, round.place_id, L);
  const r = locRound(round, L);
  const answer = `${PUBLIC_URL}/svar/${o.pay_token}`;
  const when = r.event_date === todayStr() ? M(L, 'idag', 'today') : dateL(r.event_date, L);
  const subject = `${r.confirm ? M(L, 'Bekräfta: ', 'Confirm: ') : M(L, 'Påminnelse: ', 'Reminder: ')}${roundTitle(r)} ${when}`;
  const text = [
    M(L, `Hej ${o.customer_name}!`, `Hi ${o.customer_name}!`), '',
    M(L, `Påminnelse: du har beställt mat från ${r.place_name} ${when}`, `Reminder: you have ordered food from ${r.place_name} ${when}`) + (r.food_eta ? ` (${M(L, 'ca', 'approx.')} ${r.food_eta}).` : '.'),
    `${tag(o)}${orderTextFull(o)}`, '',
    ...(r.confirm
      ? [M(L, `Bekräfta eller avboka här: ${answer}`, `Confirm or cancel here: ${answer}`),
        ...(r.close_at ? [M(L, `Svara senast ${dayTimeL(r.close_at, L)}.`, `Answer by ${dayTimeL(r.close_at, L)}.`)] : [])]
      : [M(L, `Kan du inte? Avboka här: ${answer}`, `Can't make it? Cancel here: ${answer}`)]),
    `${M(L, 'Ändra beställningen', 'Change your order')}: ${editLink(o, r)}`,
    '', `/${r.creator_name}`
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0 0 6px">${M(L, 'Hej', 'Hi')} ${escHtml(o.customer_name)}!</p>
    <p style="margin:0">${M(L, 'Påminnelse: du har beställt mat från', 'Reminder: you have ordered food from')} <strong>${escHtml(r.place_name)}</strong> <strong>${escHtml(when)}</strong>${r.food_eta ? ` (${M(L, 'ca', 'approx.')} ${escHtml(r.food_eta)})` : ''}.</p>
    ${orderBox(o)}
    ${r.confirm
      ? `<p style="margin:14px 0 10px">${M(L, 'Står du fast vid beställningen?', 'Still want it?')}${r.close_at ? ` ${M(L, 'Svara senast', 'Answer by')} <strong>${escHtml(dayTimeL(r.close_at, L))}</strong>.` : ''}</p>
         <div>${btn(answer + '?a=ja', M(L, 'Bekräfta', 'Confirm'), '#05c46b')}${btn(answer + '?a=nej', M(L, 'Avboka', 'Cancel'), '#f53b57')}</div>`
      : `<p style="margin:14px 0 0;color:#5b6570">${M(L, 'Kan du inte?', "Can't make it?")} ${link(answer + '?a=nej', M(L, 'Avboka här', 'Cancel here'))}.</p>`}
    <p style="margin:10px 0 0;color:#5b6570">${link(editLink(o, r), M(L, 'Ändra beställningen', 'Change your order'))}</p>
    <p style="margin:14px 0 0">/${escHtml(r.creator_name)}</p>`, L);
  return { subject, text, html };
}

// Confirm or cancel a new order, like the reminder
function verifyMail(order, round) {
  const L = order.lang || 'sv';
  const o = locOrder(order, round.place_id, L);
  const r = locRound(round, L);
  const page = `${PUBLIC_URL}/bekrafta/${o.verify_token}`;
  const subject = `${M(L, 'Bekräfta din beställning', 'Confirm your order')}: ${roundTitle(r)}`;
  const info = M(L, 'Beställningen räknas först när du har bekräftat den.', "The order doesn't count until you have confirmed it.");
  const text = [
    M(L, `Hej ${o.customer_name}!`, `Hi ${o.customer_name}!`), '',
    M(L, `Du har beställt mat från ${r.place_name}.`, `You have ordered food from ${r.place_name}.`), `${tag(o)}${orderTextFull(o)}`, '',
    info, M(L, `Bekräfta eller avbryt här: ${page}`, `Confirm or cancel here: ${page}`),
    ...(r.close_at ? [M(L, `Svara senast ${dayTimeL(r.close_at, L)}.`, `Answer by ${dayTimeL(r.close_at, L)}.`)] : []),
    ...(order.code ? ['', M(L, `Din kod: ${order.code} (för att ändra beställningen eller slå på notiser på en annan enhet, så länge beställningen är öppen).`, `Your code: ${order.code} (to change your order or turn on notifications on another device while ordering is open).`)] : []),
    '', M(L, 'Har du inte beställt? Då kan du strunta i mejlet.', "Didn't order? Then just ignore this mail."), '', `/${r.creator_name}`
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0 0 6px">${M(L, 'Hej', 'Hi')} ${escHtml(o.customer_name)}!</p>
    <p style="margin:0">${M(L, 'Du har beställt mat från', 'You have ordered food from')} <strong>${escHtml(r.place_name)}</strong>.</p>
    ${orderBox(o)}
    <p style="margin:14px 0 10px">${info}${r.close_at ? ` ${M(L, 'Svara senast', 'Answer by')} <strong>${escHtml(dayTimeL(r.close_at, L))}</strong>.` : ''}</p>
    <div>${btn(page + '?a=ja', M(L, 'Bekräfta', 'Confirm'), '#05c46b')}${btn(page + '?a=nej', M(L, 'Avbryt', 'Cancel'), '#f53b57')}</div>
    ${order.code ? `<p style="margin:12px 0 0;color:#5b6570;font-size:13px">${M(L, 'Din kod', 'Your code')}: <strong style="font-size:16px;letter-spacing:2px;color:#1d2530">${escHtml(order.code)}</strong><br>${M(L, 'Använd den för att ändra beställningen eller slå på notiser på en annan enhet, så länge beställningen är öppen.', 'Use it to change your order or turn on notifications on another device while ordering is open.')}</p>` : ''}
    <p style="margin:10px 0 0;color:#5b6570;font-size:13px">${M(L, 'Har du inte beställt? Då kan du strunta i mejlet.', "Didn't order? Then just ignore this mail.")}</p>
    <p style="margin:14px 0 0">/${escHtml(r.creator_name)}</p>`, L);
  return { subject, text, html, priority: 'high' };
}

function foodMail(order, round, extraBoth) {
  const L = order.lang || 'sv';
  const o = locOrder(order, round.place_id, L);
  const r = locRound(round, L);
  const extra = extraBoth[L === 'en' ? 'en' : 'sv'];
  const subject = `${M(L, 'Maten är här!', 'The food is here!')} – ${roundTitle(r)}`;
  const text = [
    M(L, `Hej ${o.customer_name}!`, `Hi ${o.customer_name}!`), '',
    M(L, `Maten från ${r.place_name} har kommit.`, `The food from ${r.place_name} has arrived.`), `${tag(o)}${orderTextFull(o)}`,
    ...(extra ? ['', extra] : []), '', M(L, 'Smaklig måltid!', 'Enjoy your meal!')
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0 0 6px">${M(L, 'Hej', 'Hi')} ${escHtml(o.customer_name)}!</p>
    <p style="margin:0">${M(L, 'Maten från', 'The food from')} <strong>${escHtml(r.place_name)}</strong> ${M(L, 'har kommit.', 'has arrived.')}</p>
    ${orderBox(o)}
    ${extraHtml(extra)}
    <p style="margin:14px 0 0">${M(L, 'Smaklig måltid!', 'Enjoy your meal!')}</p>`, L);
  return { subject, text, html, priority: 'high' };
}

async function payMail(order, round, extra, isReminder = false) {
  const L = order.lang || 'sv';
  const o = locOrder(order, round.place_id, L);
  const r = locRound(round, L);
  const mo = money(o, sharesFor(r.id));
  pushPay(order, round, mo.outstanding);
  const sw = swishFor(o, r, mo.outstanding);
  const payLink = `${PUBLIC_URL}/pay/${o.pay_token}`;
  const changed = o.final_price != null && o.final_price !== o.total_price;
  const subject = `${isReminder ? M(L, 'Påminnelse – ', 'Reminder – ') : ''}${M(L, 'Att betala', 'To pay')}: ${sw.amount} kr – ${roundTitle(r)}`;
  const label = r.shared_label || M(L, 'Gemensam kostnad', 'Shared cost');
  const parts = [
    ...(mo.share || mo.paid || mo.fee ? [[`${M(L, 'Mat', 'Food')}${changed ? M(L, ' (enligt kvittot)', ' (per receipt)') : ''}`, `${mo.food} kr`]] : []),
    ...(mo.share ? [[`${label} (${M(L, 'din del', 'your share')})`, `${mo.share} kr`]] : []),
    ...(mo.fee ? [[notifyLabel(o, L), `${mo.fee} kr`]] : []),
    ...(mo.paid ? [[M(L, 'Redan betalt', 'Already paid'), `−${mo.paid} kr`]] : [])
  ];
  const changedTxt = M(L, `Justerat efter kvittot – menypriset var ${o.total_price} kr.`, `Adjusted to the receipt – the menu price was ${o.total_price} kr.`);
  const qrPng = await QRCode.toBuffer(sw.qrText, { type: 'png', width: 360, margin: 2, errorCorrectionLevel: 'M' });
  // A keepsake: the order's polaroid, if they uploaded a photo
  // Keepsake: the polaroid postcard if there is a photo; otherwise the "no keepsake" post-it (v2.11.0)
  let photoSource = null;
  if (PHOTOS && o.photo) {
    if (PHOTO_FILE.test(o.photo)) {
      const f = path.join(PHOTO_DIR, o.photo);
      if (fs.existsSync(f)) photoSource = f;
    } else {
      // A link saved before 2.11.0: fetched now, with the same rules, and not kept
      try { photoSource = (await fetchImage(o.photo)).buffer; } catch (e) { console.error(`Bildlänk #${o.nr}:`, e.code || e.message); }
    }
  }
  const polaroid = photoSource
    ? await renderPolaroid({ file: photoSource, nr: o.nr, name: o.customer_name, dish: o.item_name,
      date: new Date(r.event_date + 'T12:00:00Z').toLocaleDateString(locOf(L), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) }) : null;
  const noPhotoText = M(L, 'Tyvärr valde du inte en bild, så därför kan ingen se dig och du får inget minne',
    "Sorry, you didn't pick a picture, so nobody can see you and you get no keepsake");
  const noPhoto = PHOTOS && !polaroid ? await renderNoPhoto({ nr: o.nr, name: o.customer_name, text: noPhotoText }) : null;
  const text = [
    M(L, `Hej ${o.customer_name}!`, `Hi ${o.customer_name}!`), '',
    ...(isReminder ? [M(L, 'Påminnelse: vi har inte fått din betalning än.', "Reminder: we haven't received your payment yet."), ''] : []),
    M(L, `Att betala för maten från ${r.place_name}: ${sw.amount} kr`, `To pay for the food from ${r.place_name}: ${sw.amount} kr`),
    `${tag(o)}${orderTextFull(o)}`,
    ...parts.map(([a, b]) => `  ${a}: ${b}`),
    ...(changed ? [`(${changedTxt})`] : []),
    ...(round.swish_changed_at ? ['', swishWarning(L)] : []),
    '', `${M(L, 'Swisha till', 'Swish to')}: ${r.swish_number}`, `${M(L, 'Meddelande', 'Message')}: ${sw.message}`, '',
    `${M(L, 'QR-kod och Swish-knapp', 'QR code and Swish button')}: ${payLink}`,
    ...(extra ? ['', extra] : []), '', M(L, 'Tack!', 'Thanks!')
  ].join('\n');
  const html = mailLayout(`
    <p style="margin:0 0 6px">${M(L, 'Hej', 'Hi')} ${escHtml(o.customer_name)}!</p>
    <p style="margin:0">${isReminder ? M(L, 'Påminnelse – vi har inte fått din betalning än. ', "Reminder – we haven't received your payment yet. ") : ''}${M(L, 'Här är vad du ska betala för maten från', 'Here is what you owe for the food from')} <strong>${escHtml(r.place_name)}</strong>.</p>
    ${orderBox(o)}
    ${parts.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 6px;font-size:14px;color:#5b6570">
      ${parts.map(([a, b]) => `<tr><td style="padding:2px 16px 2px 0">${escHtml(a)}</td><td style="padding:2px 0;text-align:right">${escHtml(b)}</td></tr>`).join('')}</table>` : ''}
    ${round.swish_changed_at ? `<div style="margin:12px 0;padding:10px 14px;border:2px solid #f53b57;border-radius:8px;font-weight:700">${escHtml(swishWarning(L))}</div>` : ''}
    <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:6px 0 4px;font-size:15px">
      <tr><td style="padding:3px 16px 3px 0;color:#5b6570">${M(L, 'Belopp', 'Amount')}</td>
          <td style="padding:3px 0;font-family:${SLAB};font-weight:700;font-size:22px">${sw.amount} kr</td></tr>
      <tr><td style="padding:3px 16px 3px 0;color:#5b6570">${M(L, 'Swish till', 'Swish to')}</td><td style="padding:3px 0"><strong>${escHtml(r.swish_number)}</strong></td></tr>
      <tr><td style="padding:3px 16px 3px 0;color:#5b6570">${M(L, 'Meddelande', 'Message')}</td><td style="padding:3px 0">${escHtml(sw.message)}</td></tr>
    </table>
    ${changed ? `<p style="margin:2px 0 0;color:#5b6570;font-size:13px">${changedTxt}</p>` : ''}
    <div style="margin:22px 0 6px">
      <img src="cid:swishqr" width="180" height="180" alt="Swish QR" style="display:block;border:0;width:180px;height:180px">
      <div style="color:#5b6570;font-size:13px;margin-top:4px">${M(L, 'Skanna med Swish-appen', 'Scan with the Swish app')}</div>
    </div>
    <p style="margin:16px 0">${M(L, 'På mobilen', 'On your phone')}: ${link(payLink, M(L, 'öppna betalningssidan', 'open the payment page'))} ${M(L, 'och tryck på "Öppna Swish".', 'and tap "Open Swish".')}</p>
    ${extraHtml(extra)}
    <p style="margin:14px 0 0">${M(L, 'Tack!', 'Thanks!')}</p>
    ${polaroid ? `<div style="margin:26px 0 0;text-align:center">
      <img src="cid:polaroid" width="240" height="355" alt="${escHtml(M(L, 'Din polaroid', 'Your polaroid'))}" style="display:inline-block;border:0;width:240px;max-width:100%;height:auto;box-shadow:0 4px 14px rgba(0,0,0,.18)">
      <div style="color:#5b6570;font-size:13px;margin-top:8px">${M(L, 'Ett minne av lunchen 📸 – bilden är i vykortsformat (hagaki, 100 × 148 mm) och bifogad, så du kan skriva ut den.', 'A keepsake from lunch 📸 – the picture is postcard size (hagaki, 100 × 148 mm) and attached, so you can print it.')}</div></div>` : ''}
    ${noPhoto ? `<div style="margin:26px 0 0;text-align:center">
      <img src="cid:nophoto" width="220" alt="${escHtml(noPhotoText)}" style="display:inline-block;border:0;width:220px;max-width:100%;height:auto"></div>` : ''}`, L);
  return {
    subject, text, html,
    attachments: [
      { filename: 'swish-qr.png', content: qrPng, contentType: 'image/png', cid: 'swishqr', contentDisposition: 'inline' },
      ...(polaroid ? [{ filename: `sammat-${r.event_date}-${o.nr}.jpg`, content: polaroid, contentType: 'image/jpeg', cid: 'polaroid', contentDisposition: 'inline' }] : []),
      ...(noPhoto ? [{ filename: 'ingen-bild.png', content: noPhoto, contentType: 'image/png', cid: 'nophoto', contentDisposition: 'inline' }] : [])
    ]
  };
}

// ---------- Sending ----------
const sendingRounds = new Set();
// "The food is here" through the person's chosen channel (Apprise). Failure or a switched-off channel: the person gets the mail
// instead and the fee is removed (notify_failed_at). Reuses the webhook helper for credentials in the address.
async function sendViaChannel(c, o, r, extra) {
  const L = o.lang === 'en' ? 'en' : 'sv';
  const body = `🍽️ ${M(L, `Maten från ${r.place_name} är här!`, `The food from ${r.place_name} is here!`)} ${M(L, 'Din beställning', 'Your order')}: ${tag(o)}${orderTextFull(o)}${extra ? `. ${extra}` : ''}`;
  const title = `SamMat – ${roundTitle(r)}`;
  const target = String(c.target || '').replace('{number}', o.notify_number || '');
  let { u, headers } = hookTarget(c.address); let payload;
  if (c.type === 'signal') {
    // signal-cli-rest-api: POST /v2/send { message, number (sender), recipients: [number or group.<id>] }
    if (!/\/v2\/send\/?$/.test(u.pathname)) u = new URL(`${u.origin}${u.pathname.replace(/\/+$/, '')}/v2/send`);
    payload = { message: body, number: c.sender, recipients: [target] };
  } else if (c.type === 'ntfy') {
    const parts = u.pathname.split('/').filter(Boolean);
    const topic = parts.pop();
    if (!topic) throw new Error('ntfy: adressen måste sluta med ämnet');
    payload = { topic, title, message: body, click: `${PUBLIC_URL}/r/${r.slug}`, tags: ['fork_and_knife'] };
    u = new URL(`${u.origin}/${parts.join('/')}`);
  } else if (c.type === 'json') {
    payload = { event: 'food.arrived', text: body, order: { name: o.customer_name, number: o.num || null, text: orderTextFull(o), lang: L }, round: { slug: r.slug, title: roundTitle(r), place: r.place_name }, link: `${PUBLIC_URL}/r/${r.slug}` };
  } else { // apprise
    payload = { title, body, type: 'info', format: 'text' };
    if (target) payload.urls = target;
  }
  const res = await fetch(u, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    // 2.16.2: include what the service said (shortened), e.g. "Invalid identifier group.…"
    let why = ''; try { const t = await res.text(); try { const j = JSON.parse(t); why = String(j.error || j.message || j.detail || t); } catch { why = t; } } catch { /* ignore */ }
    why = why.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`HTTP ${res.status}${why ? ': ' + why : ''}`);
  }
}
// 2.17.0: a web notification to the browser that switched it on. A dead address (404/410) or any refusal counts as a failure.
async function pushTo(o, title, body, url) {
  const sub = JSON.parse(o.notify_push);
  await webpush.sendNotification(sub, JSON.stringify({ title, body, url }), { TTL: 3600, timeout: 8000 });
}
// Payment: a notification that opens the payment page. Best effort; a failure does not change any fee.
function pushPay(order, round, outstanding) {
  const e = chosen(order).find((x) => { const cc = channelById(x.c); return cc && cc.type === 'webpush'; });
  const c = e ? channelById(e.c) : null;
  if (!c || !c.active || !order.notify_push || e.f || !outstanding) return;
  const L = order.lang === 'en' ? 'en' : 'sv';
  pushTo(order, 'SamMat', M(L, `Dags att betala ${outstanding} kr till ${round.creator_name}`, `Time to pay ${outstanding} kr to ${round.creator_name}`), `/pay/${order.pay_token}`)
    .catch((e) => console.error(`Betalnotis #${order.nr}:`, e.statusCode || '', e.message));
}
// "The food is here": the mail always goes to everyone; every extra way the person ticked is sent too. A way that fails loses its own fee.
async function sendChannels(r, orders, both) {
  let viaChannel = 0; let fellBack = 0; let pushed = 0;
  for (const o of orders) {
    const list = chosen(o); let changed = false;
    for (const e of list) {
      if (e.f) continue;
      const c = channelById(e.c);
      try {
        if (c && c.type === 'webpush') {
          if (!c.active || !o.notify_push) throw new Error('kanalen är avstängd');
          const L = o.lang === 'en' ? 'en' : 'sv';
          await pushTo(o, 'SamMat', `🍽️ ${M(L, `Maten från ${r.place_name} är här!`, `The food from ${r.place_name} is here!`)} ${M(L, 'Din beställning', 'Your order')}: ${tag(o)}${orderTextFull(o)}`, `/r/${r.slug}`);
          pushed += 1;
        } else {
          if (!c || !c.active || (needsNumber(c) && !o.notify_number)) throw new Error('kanalen är avstängd');
          await sendViaChannel(c, o, r, both ? both[o.lang === 'en' ? 'en' : 'sv'] : '');
          viaChannel += 1;
        }
      } catch (err) {
        console.error(`Avisering (${(c && c.name) || e.c}) till ${o.num ? '#' + o.num : o.customer_name} misslyckades:`, err.statusCode || '', err.message);
        e.f = new Date().toISOString(); changed = true; fellBack += 1;
      }
    }
    if (changed) db.prepare('UPDATE orders SET notify_list = ? WHERE id = ?').run(JSON.stringify(list), o.id);
  }
  return { rest: orders, viaChannel, fellBack, pushed };
}

async function sendBatch(orders, build, stampCol, hide) {
  const result = { sent: 0, failed: [], skipped: 0 };
  for (const o of orders) {
    if (!o.email) { result.skipped += 1; continue; }
    try {
      const m = await build(o);
      await sendMail({ to: o.email, subject: m.subject, text: m.text, html: m.html, attachments: m.attachments, priority: m.priority });
      db.prepare(`UPDATE orders SET ${stampCol} = ? WHERE id = ?`).run(new Date().toISOString(), o.id);
      result.sent += 1;
    } catch (e) {
      console.error(`Mejl till #${o.nr} misslyckades:`, e.message);
      result.failed.push(`#${o.nr} ${o.customer_name}: ${hide ? hideAddresses(e.message, o.email) : e.message}`);
    }
  }
  return result;
}

function mailGuard(req, res) {
  if (!mailConfigured) { res.status(400).json({ error: 'Mejl är inte konfigurerat på servern.' }); return false; }
  if (sendingRounds.has(req.round.id)) { res.status(409).json({ error: 'Ett utskick pågår redan.' }); return false; }
  return true;
}

app.post('/api/rounds/:slug/mail/food', requireRound, async (req, res) => {
  const r = req.round;
  const extra = clean(req.body.extra, 500);
  if (!mailConfigured) {
    emit('food.arrived', r, { extra });
    if (sendingRounds.has(r.id)) return res.status(409).json({ error: 'Ett utskick pågår redan.' });
    sendingRounds.add(r.id);
    try {
      const ch = await sendChannels(r, ordersOf(r.id).filter((o) => chosen(o).length), await tr.once(extra));
      return res.json({ sent: ch.viaChannel + ch.pushed, failed: 0, viaChannel: ch.viaChannel, pushed: ch.pushed, fellBack: ch.fellBack, webhookOnly: !ch.viaChannel && !ch.pushed });
    } finally { sendingRounds.delete(r.id); }
  }
  if (!mailGuard(req, res)) return;
  sendingRounds.add(r.id);
  emit('food.arrived', r, { extra });
  try {
    const both = await tr.once(extra);
    const ch = await sendChannels(r, ordersOf(r.id), both);
    const out = await sendBatch(ch.rest, (o) => foodMail(o, r, both), 'food_mail_at', !isAdmin(req));
    await autoFeeMail(r.id);
    res.json({ ...out, viaChannel: ch.viaChannel, pushed: ch.pushed, fellBack: ch.fellBack });
  } finally { sendingRounds.delete(r.id); }
});

app.post('/api/rounds/:slug/mail/pay', requireRound, async (req, res) => {
  if (req.round.pay_mode === 'organiser') return res.status(400).json({ error: 'Arrangören betalar i den här rundan – det finns inget att mejla om betalning.' });
  if (!mailGuard(req, res)) return;
  const r = req.round;
  const extra = clean(req.body.extra, 500);
  sendingRounds.add(r.id);
  try {
    const sh = sharesFor(r.id);
    const both = await tr.once(extra);
    res.json(await sendBatch(ordersOf(r.id).filter((o) => money(o, sh).outstanding > 0), (o) => payMail(o, r, both[o.lang === 'en' ? 'en' : 'sv']), 'pay_mail_at', !isAdmin(req)));
  } finally { sendingRounds.delete(r.id); }
});

async function sendReminders(r, hide) {
  db.prepare('UPDATE rounds SET reminder_sent_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
  const fresh = getRoundById(r.id);
  return sendBatch(ordersOf(r.id), (o) => reminderMail(o, fresh), 'reminder_mail_at', hide);
}

app.post('/api/rounds/:slug/mail/reminder', requireRound, async (req, res) => {
  if (!mailGuard(req, res)) return;
  const r = req.round;
  sendingRounds.add(r.id);
  try { res.json(await sendReminders(r, !isAdmin(req))); } finally { sendingRounds.delete(r.id); }
});

// Order list to the creator, on demand
app.post('/api/rounds/:slug/mail/orders', requireRound, async (req, res) => {
  if (!mailGuard(req, res)) return;
  const r = req.round;
  if (!r.creator_email) return res.status(400).json({ error: 'Ingen e-post angiven för rundan. Lägg till den under Inställningar.' });
  try {
    await sendMail({ to: r.creator_email, ...orderListMail(r, ordersOf(r.id)) });
    db.prepare('UPDATE rounds SET orders_mailed_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
    res.json({ ok: true, to: r.creator_email });
  } catch (e) {
    res.status(502).json({ error: 'Kunde inte skicka: ' + e.message });
  }
});

// When a round closes (automatically or by hand): mail the order list once, if the creator asked for it
async function onClosed(r) {
  if (!r.mail_orders || !r.creator_email || r.orders_mailed_at || !mailConfigured) return;
  db.prepare('UPDATE rounds SET orders_mailed_at = ? WHERE id = ?').run(new Date().toISOString(), r.id);
  try {
    await sendMail({ to: r.creator_email, ...orderListMail(r, ordersOf(r.id)) });
    console.log(`Orderlista mejlad till skaparen av ${r.slug}.`);
  } catch (e) {
    db.prepare('UPDATE rounds SET orders_mailed_at = NULL WHERE id = ?').run(r.id);
    console.error(`Orderlista ${r.slug}:`, e.message);
  }
}

// ---------- Webhooks: Teams (Workflows), Slack, Discord, ntfy, Apprise or plain JSON ----------
// Webhook texts, per hook language (L = 'sv' | 'en')
const EVENT_TEXT = {
  'round.created': (r, x, L = 'sv') => `🍕 ${r.creator_name} ${M(L, 'startar en sambeställning', 'is starting a group order')}: ${roundTitle(r)}` +
    `${r.name ? ` (${[r.place_name, r.location_name].filter(Boolean).join(', ')})` : r.location_name ? ` (${r.location_name})` : ''}` +
    `${r.company_name ? ` ${M(L, 'för', 'for')} ${r.company_name}` : ''}` +
    `${r.event_date !== todayStr() ? ` ${M(L, 'för', 'for')} ${dateL(r.event_date, L)}` : ''}${r.close_at ? ` – ${M(L, 'beställ senast', 'order by')} ${dayTimeL(r.close_at, L)}` : ''}`,
  'round.closed': (r, x, L = 'sv') => {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE round_id = ? AND ${LIVE}`).get(r.id).n;
    return `🔒 ${roundTitle(r)} ${M(L, `är stängd – ${n} beställningar.`, `is closed – ${n} orders.`)}`;
  },
  'food.arrived': (r, x, L = 'sv') => `🍽️ ${M(L, `Maten från ${r.place_name} är här!`, `The food from ${r.place_name} is here!`)} (${roundTitle(r)})${x && x.extra ? ` ${x.extra}` : ''}`
};
const getHooks = () => { try { return JSON.parse(getSetting('webhooks', '[]')); } catch { return []; } };

function hookPayload(format, event, r, text, lang = 'sv') {
  const link = `${PUBLIC_URL}/r/${r.slug}`;
  if (format === 'slack') return { text: `${text}\n${link}` };
  if (format === 'discord') return { content: `${text}\n${link}` };
  // Apprise API (stateful /notify/<key> or stateless /notify with urls in its config)
  if (format === 'apprise') return { title: `SamMat – ${roundTitle(r)}`, body: `${text}\n${link}`, type: 'info', format: 'text' };
  if (format === 'teams') {
    return {
      type: 'message',
      attachments: [{
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
          body: [{ type: 'TextBlock', text, wrap: true, weight: 'Bolder' }],
          actions: event === 'food.arrived' ? [] : [{ type: 'Action.OpenUrl', title: M(lang, 'Öppna sambeställningen', 'Open the group order'), url: link }]
        }
      }]
    };
  }
  return { // json
    event, text, link,
    round: { slug: r.slug, title: roundTitle(r), place: r.place_name, location: r.location_name || null, company: r.company_name || null, creator: r.creator_name, date: r.event_date,
      closeAt: r.close_at, foodEta: r.food_eta, isOpen: Boolean(r.is_open) }
  };
}

// Credentials may be written in the URL (https://user:pass@host/… or https://:token@host/…);
// fetch() refuses such URLs, so move them to an Authorization header.
function hookTarget(raw) {
  const u = new URL(raw); const headers = { 'Content-Type': 'application/json' };
  if (u.username || u.password) {
    const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
    headers.Authorization = user ? `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` : `Bearer ${pass}`;
    u.username = ''; u.password = '';
  }
  return { u, headers };
}

// Optional per hook ("people"): everyone who ordered, with a ready message in their own language,
// so e.g. a Teams workflow can loop over them and message each person privately.
const PEOPLE_EVENTS = ['food.arrived', 'round.closed'];
function peopleOf(r, event, extra) {
  return ordersOf(r.id).map((o) => {
    const L = o.lang === 'en' ? 'en' : 'sv';
    const mine = `${tag(o)}${orderTextFull(o)}`;
    const message = event === 'food.arrived'
      ? `🍽️ ${M(L, `Maten från ${r.place_name} är här!`, `The food from ${r.place_name} is here!`)} ${M(L, 'Din beställning', 'Your order')}: ${mine}${extra && extra.extra ? `. ${extra.extra}` : ''}`
      : `🔒 ${M(L, `Beställningen till ${r.place_name} är stängd.`, `Ordering from ${r.place_name} is closed.`)} ${M(L, 'Du har beställt', 'You ordered')}: ${mine}`;
    return { nr: o.num, name: o.customer_name, email: o.email, order: orderTextFull(o), lang: L, message };
  });
}

// Bearer token for Power Automate (cached until a minute before it expires)
let flowToken = null;
const isFlowHost = (host) => /powerplatform\.com$|logic\.azure\.com$|flow\.microsoft\.com$/i.test(host) || (process.env.FLOW_TEST_HOST && host === process.env.FLOW_TEST_HOST);
async function getFlowToken() {
  if (flowToken && flowToken.exp > Date.now() + 60000) return flowToken.value;
  const res = await fetch(FLOW_AUTH.tokenUrl || `https://login.microsoftonline.com/${encodeURIComponent(FLOW_AUTH.tenant)}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: FLOW_AUTH.clientId, client_secret: FLOW_AUTH.secret, scope: FLOW_AUTH.scope })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.access_token) throw new Error(`Entra: ${out.error_description ? out.error_description.split('\r\n')[0] : 'HTTP ' + res.status}`);
  flowToken = { value: out.access_token, exp: Date.now() + (Number(out.expires_in) || 3600) * 1000 };
  return flowToken.value;
}
const flowAuthConfigured = () => Boolean(FLOW_AUTH.tenant && FLOW_AUTH.clientId && FLOW_AUTH.secret);

async function postHook(h, event, r, extra) {
  const text = EVENT_TEXT[event](r, extra, h.lang === 'en' ? 'en' : 'sv');
  let { u, headers } = hookTarget(h.url); let payload;
  if (h.format === 'signal') {
    if (!/\/v2\/send\/?$/.test(u.pathname)) u = new URL(`${u.origin}${u.pathname.replace(/\/+$/, '')}/v2/send`);
    payload = { message: text, number: h.sender, recipients: [h.target] };
  } else if (h.format === 'ntfy') {
    // ntfy JSON publishing: POST to the server root with the topic in the body (handles å/ä/ö and emoji)
    const parts = u.pathname.split('/').filter(Boolean);
    const topic = parts.pop();
    if (!topic) throw new Error('ntfy: URL must end with the topic, e.g. https://ntfy.sh/lunch');
    payload = { topic, title: `SamMat – ${roundTitle(r)}`, message: text, click: `${PUBLIC_URL}/r/${r.slug}`, tags: ['fork_and_knife'] };
    u = new URL(`${u.origin}/${parts.join('/')}`);
  } else {
    payload = hookPayload(h.format, event, r, text, h.lang);
    if (h.people && ['teams', 'json'].includes(h.format) && PEOPLE_EVENTS.includes(event)) {
      payload.people = extra && extra.testPeople ? extra.testPeople : peopleOf(r, event, extra);
    }
  }
  if (!headers.Authorization && flowAuthConfigured() && isFlowHost(u.hostname)) headers.Authorization = `Bearer ${await getFlowToken()}`;
  const res = await fetch(u, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    // Teams Workflows (Power Automate) answers 401/403 when the trigger only allows signed-in users
    const pa = /powerplatform\.com|logic\.azure\.com|powerautomate/i.test(u.hostname);
    if (pa && (res.status === 401 || res.status === 403)) {
      throw new Error(`HTTP ${res.status} – ${flowAuthConfigured()
        ? (h.lang === 'en' ? 'SamMat sent an Entra token but the workflow refused it. Check that the app is allowed in the trigger (Specific users: the service principal\'s object ID).'
          : 'SamMat skickade en Entra-token men arbetsflödet nekade. Kontrollera att appen är tillåten i utlösaren (Specifika användare: tjänstens objekt-ID).')
        : (h.lang === 'en' ? 'the workflow only accepts signed-in users. Set "Who can trigger the flow?" to "Anyone", or set FLOW_TENANT_ID/FLOW_CLIENT_ID/FLOW_CLIENT_SECRET (see the docs).'
          : 'arbetsflödet tar bara emot inloggade användare. Ändra "Vem kan utlösa arbetsflödet?" till "Vem som helst", eller sätt FLOW_TENANT_ID/FLOW_CLIENT_ID/FLOW_CLIENT_SECRET (se dokumentationen).')}`);
    }
    let why = ''; if (h.format === 'signal') { try { const t = await res.text(); try { const j = JSON.parse(t); why = String(j.error || j.message || t); } catch { why = t; } } catch { /* ignore */ } why = why.replace(/\s+/g, ' ').trim().slice(0, 200); }
    throw new Error(`HTTP ${res.status}${why ? ': ' + why : ''}`);
  }
}

function emit(event, r, extra) {
  if (r.is_test) return; // test rounds send nothing to webhooks
  for (const h of getHooks()) {
    if (h.events && !h.events.includes(event)) continue;
    // Location filter: empty = all. Places without a location go to every hook.
    if (h.locations && h.locations.length && r.location_id && !h.locations.includes(r.location_id)) continue;
    // Company filter: empty = all. Rounds for "everyone in the building" go to every hook.
    if (h.companies && h.companies.length && r.company_id && !h.companies.includes(r.company_id)) continue;
    postHook(h, event, r, extra).catch((e) => console.error(`Webhook ${event} → ${h.url.slice(0, 40)}…:`, e.message));
  }
}

// ---------- Site admin: places, menus, all rounds ----------
// New or changed menu texts and place notes are translated after the save
app.use('/api/admin', (req, res, next) => {
  if (req.method !== 'GET' && /^\/(places|menu|options|sizes)(\/|$)/.test(req.path)) {
    res.on('finish', () => { if (res.statusCode < 300 && !req.body?.dryRun) tr.sync(); });
  }
  next();
});

// Corrections: both languages for every menu text and place note
app.get('/api/admin/translations', requireAdmin, (req, res) => {
  const places = new Map(db.prepare('SELECT id, name FROM places').all().map((p) => [p.id, p.name]));
  const rows = tr.on ? tr.list().filter((x) => x.kind !== 'round').map((x) => ({ ...x, placeName: places.get(x.placeId) || '' })) : [];
  const missing = tr.on ? tr.list().filter((x) => x.missing).length : 0;
  res.json({ on: tr.on, provider: tr.provider, missing, lastError: tr.lastError(), rows });
});
app.put('/api/admin/translations', requireAdmin, (req, res) => {
  const { kind, field, lang } = req.body;
  const w = tr.on && ['item', 'option', 'size', 'place'].includes(kind) && tr.wanted().find((x) => x.kind === kind && x.ref === toInt(req.body.ref) && x.field === field);
  if (!w) return res.status(404).json({ error: 'Finns inte.' });
  const value = clean(req.body.value, 300);
  if (!tr.correct(w, lang, value)) return res.status(404).json({ error: 'Finns inte.' });
  if (!value) tr.sync({ placeId: w.place_id });
  res.json({ ok: true });
});
app.post('/api/admin/translations/all', requireAdmin, async (req, res) => {
  res.json(await tr.sync()); // menus and running rounds
});
// Until a password is chosen the PIN logs in, but only to choose one
app.post('/api/admin/login', (req, res) => {
  const given = String(req.body.password ?? '');
  const setup = !adminPass.hasPassword(db);
  if (!adminTry(req, res, () => (setup ? PIN_USABLE && safeEqual(clean(given, 128), ADMIN_PIN) : adminPass.verify(db, given)))) return;
  grant(req, res, setup ? 'admin-setup' : 'admin');
  res.json({ ok: true, setup });
});

app.post('/api/admin/password', (req, res) => {
  const s = getSession(req);
  const setup = setupSession(s);
  if (!setup && !adminSession(s)) return res.status(401).json({ error: 'Logga in med adminlösenordet.' });
  if (!setup && !adminTry(req, res, () => adminPass.verify(db, String(req.body.current ?? '')), 'Fel nuvarande lösenord.')) return;
  const next = String(req.body.password ?? '');
  if (adminPass.length(next) < adminPass.MIN) return res.status(400).json({ error: 'Lösenordet måste ha minst 12 tecken.' });
  if (adminPass.length(next) > adminPass.MAX) return res.status(400).json({ error: 'Lösenordet får ha högst 128 tecken.' });
  adminPass.save(db, next); // new version: every other admin login ends
  s.scopes.delete('admin-setup');
  grant(req, res, 'admin');
  res.json({ ok: true });
});

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  res.json({
    mailConfigured,
    channels: getChannels().map((c) => ({ id: c.id, name: c.name, price: c.price, active: c.active })),
    feeSwish: getSetting('fee_swish', ''),
    locations: listLocations(),
    companies: listCompanies(),
    places: db.prepare('SELECT id, name, location_id, phone, address, url, note FROM places ORDER BY name COLLATE NOCASE').all(),
    menuItems: db.prepare('SELECT id, place_id, name, price, category FROM menu_items ORDER BY name COLLATE NOCASE').all(),
    sizes: db.prepare('SELECT id, place_id, name, price, is_default, applies_to FROM place_sizes ORDER BY id').all()
      .map((s) => ({ ...s, applies_to: s.applies_to ? JSON.parse(s.applies_to) : null })),
    options: db.prepare('SELECT id, place_id, kind, name, price, applies_to FROM place_options ORDER BY kind, id').all()
      .map((o) => ({ ...o, applies_to: o.applies_to ? JSON.parse(o.applies_to) : null })),
    rounds: db.prepare(`${ROUND_SELECT} WHERE r.ended_at IS NULL ORDER BY r.created_at DESC`).all().map(manageRound),
    endedRounds: db.prepare(`${ROUND_SELECT} WHERE r.ended_at IS NOT NULL ORDER BY r.ended_at DESC`).all().map((r) => ({ id: r.id, slug: r.slug, title: roundTitle(r), placeId: r.place_id,
      creatorName: r.creator_name, eventDate: r.event_date, endedAt: r.ended_at, deleteOn: deleteOn(r),
      orderCount: db.prepare('SELECT COUNT(*) AS n FROM orders WHERE round_id = ? AND deleted_at IS NULL').get(r.id).n }))
  });
});

app.post('/api/admin/places', requireAdmin, (req, res) => {
  const name = clean(req.body.name, 60);
  if (!name) return res.status(400).json({ error: 'Ange ställets namn.' });
  try {
    const loc = req.body.locationId ? toInt(req.body.locationId) : null;
    const info = db.prepare('INSERT INTO places (name, location_id) VALUES (?, ?)').run(name, loc && db.prepare('SELECT 1 FROM locations WHERE id = ?').get(loc) ? loc : null);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch {
    res.status(400).json({ error: 'Stället finns redan.' });
  }
});

app.patch('/api/admin/places/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  try {
    if ('name' in req.body) {
      const name = clean(req.body.name, 60);
      if (!name) return res.status(400).json({ error: 'Ange ställets namn.' });
      db.prepare('UPDATE places SET name = ? WHERE id = ?').run(name, id);
    }
    const cleanUrl = (u) => { const v = clean(u, 300); return !v || /^https?:\/\//i.test(v) ? v : 'https://' + v; };
    for (const [k, max] of [['phone', 40], ['address', 120], ['note', 200]]) {
      if (k in req.body) db.prepare(`UPDATE places SET ${k} = ? WHERE id = ?`).run(clean(req.body[k], max), id);
    }
    if ('url' in req.body) db.prepare('UPDATE places SET url = ? WHERE id = ?').run(cleanUrl(req.body.url), id);
    if ('locationId' in req.body) {
      const loc = req.body.locationId ? toInt(req.body.locationId) : null;
      if (loc && !db.prepare('SELECT 1 FROM locations WHERE id = ?').get(loc)) return res.status(400).json({ error: 'Orten finns inte.' });
      db.prepare('UPDATE places SET location_id = ? WHERE id = ?').run(loc, id);
    }
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: 'Det namnet finns redan.' });
  }
});

app.delete('/api/admin/places/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  if (db.prepare('SELECT 1 FROM rounds WHERE place_id = ? AND ended_at IS NULL').get(id)) {
    return res.status(400).json({ error: 'Stället används i en aktiv runda.' });
  }
  // Ended rounds from this place cannot be restored without it, so they are removed for good
  for (const x of db.prepare('SELECT id FROM rounds WHERE place_id = ?').all(id)) deleteRound(x.id);
  db.prepare('DELETE FROM places WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/admin/locations', requireAdmin, (req, res) => {
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: 'Ange ortens namn.' });
  try {
    const info = db.prepare('INSERT INTO locations (name) VALUES (?)').run(name);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch {
    res.status(400).json({ error: 'Orten finns redan.' });
  }
});
app.patch('/api/admin/locations/:id', requireAdmin, (req, res) => {
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: 'Ange ortens namn.' });
  try {
    db.prepare('UPDATE locations SET name = ? WHERE id = ?').run(name, toInt(req.params.id));
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: 'Det namnet finns redan.' });
  }
});
// Deleting a location keeps its places; they become "all locations"
app.delete('/api/admin/locations/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  db.transaction(() => {
    db.prepare('UPDATE places SET location_id = NULL WHERE location_id = ?').run(id);
    db.prepare('UPDATE push_subs SET location_id = NULL WHERE location_id = ?').run(id);
    db.prepare('DELETE FROM locations WHERE id = ?').run(id);
  })();
  const hooks = getHooks().map((h) => ({ ...h, locations: (h.locations || []).filter((l) => l !== id) }));
  setSetting('webhooks', JSON.stringify(hooks));
  res.json({ ok: true });
});

app.post('/api/admin/companies', requireAdmin, (req, res) => {
  const name = clean(req.body.name, 50);
  if (!name) return res.status(400).json({ error: 'Ange företagets namn.' });
  try {
    const dom = parseDomains(req.body.domains);
    if (dom.error) return res.status(400).json({ error: T(req, `Ogiltig domän: ${dom.error}`, `Invalid domain: ${dom.error}`) });
    const info = db.prepare('INSERT INTO companies (name, domains) VALUES (?, ?)').run(name, dom.value);
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch {
    res.status(400).json({ error: 'Företaget finns redan.' });
  }
});
app.patch('/api/admin/companies/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  if (req.body.domains !== undefined) {
    const dom = parseDomains(req.body.domains);
    if (dom.error) return res.status(400).json({ error: T(req, `Ogiltig domän: ${dom.error}`, `Invalid domain: ${dom.error}`) });
    db.prepare('UPDATE companies SET domains = ? WHERE id = ?').run(dom.value, id);
    if (req.body.name === undefined) return res.json({ ok: true, domains: splitDomains(dom.value) });
  }
  const name = clean(req.body.name, 50);
  if (!name) return res.status(400).json({ error: 'Ange företagets namn.' });
  try {
    db.prepare('UPDATE companies SET name = ? WHERE id = ?').run(name, id);
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: 'Det namnet finns redan.' });
  }
});
// Deleting a company keeps its rounds; they become "everyone in the building"
app.delete('/api/admin/companies/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  db.transaction(() => {
    db.prepare('UPDATE rounds SET company_id = NULL WHERE company_id = ?').run(id);
    db.prepare('UPDATE push_subs SET company_id = NULL WHERE company_id = ?').run(id);
    db.prepare('DELETE FROM companies WHERE id = ?').run(id);
  })();
  setSetting('webhooks', JSON.stringify(getHooks().map((h) => ({ ...h, companies: (h.companies || []).filter((c) => c !== id) }))));
  res.json({ ok: true });
});

// ---------- Paste a menu ----------
// Sections: [Rätter] [Dricka] [Tillval] [Bortval] (or English). Lines: "Vesuvio 115", "Coca-Cola 33 cl – 25 kr".
// Without a section: "+Extra ost 15" = add-on, "-Utan lök" = removal, otherwise a dish. The price is the last number.
const SECTIONS = {
  main: /^(rätter|rätt|mat|meny|huvudrätter|dishes|food|mains?)$/i,
  drink: /^(dricka|drycker|dryck|drinks?|beverages?)$/i,
  addon: /^(tillval|extra|add-?ons?|extras)$/i,
  removal: /^(bortval|utan|remove|removals|leave out)$/i,
  size: /^(storlek|storlekar|size|sizes)$/i
};
function parseMenu(text) {
  let section = 'main';
  const out = { main: [], drink: [], addon: [], removal: [], size: [], skipped: [] };
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    const head = line.match(/^\[?\s*([^\]]+?)\s*\]?\s*:?$/);
    if (/^\[.*\]$/.test(line) || (head && Object.values(SECTIONS).some((re) => re.test(head[1])) && !/\d/.test(line))) {
      const name = head ? head[1] : line;
      const hit = Object.entries(SECTIONS).find(([, re]) => re.test(name));
      if (hit) { section = hit[0]; continue; }
    }
    let kind = section;
    let isDefault = false;
    if (kind === 'size') {
      if (/^\*/.test(line)) { isDefault = true; line = line.replace(/^\*\s*/, ''); }
      line = line.replace(/\+\s*(\d)/, '$1');
    }
    if (section === 'main' && /^\+/.test(line)) { kind = 'addon'; line = line.slice(1).trim(); }
    else if (section === 'main' && /^[-–]\s*\D/.test(line)) { kind = 'removal'; line = line.replace(/^[-–]\s*/, ''); }
    // last number (115 / 115 kr / 115:- / 115,00)
    const m = line.match(/^(.*?)[\s.;:,–\-|]*?(\d+)(?:[.,]\d{1,2})?\s*(?:kr|sek|:-|-)?\s*$/i);
    let name = line, price = null;
    if (m && m[1].trim()) { name = m[1].replace(/[\s.;:,–\-|]+$/, '').trim(); price = Number(m[2]); }
    name = name.slice(0, 80);
    if (!name) { out.skipped.push(raw.trim()); continue; }
    if ((kind === 'main' || kind === 'drink') && price === null) { out.skipped.push(raw.trim()); continue; }
    out[kind].push({ name, price: kind === 'removal' ? 0 : (price ?? 0), ...(kind === 'size' ? { isDefault } : {}) });
  }
  return out;
}
app.post('/api/admin/places/:id/import', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  if (!db.prepare('SELECT 1 FROM places WHERE id = ?').get(id)) return res.status(404).json({ error: T(req, 'Stället finns inte.', 'Place not found.') });
  const parsed = parseMenu(req.body.text);
  if (req.body.dryRun) return res.json(parsed);
  db.transaction(() => {
    if (req.body.replace) {
      db.prepare('DELETE FROM menu_items WHERE place_id = ?').run(id);
      db.prepare('DELETE FROM place_options WHERE place_id = ?').run(id);
      db.prepare('DELETE FROM place_sizes WHERE place_id = ?').run(id);
    }
    for (const k of ['main', 'drink']) for (const x of parsed[k]) db.prepare('INSERT INTO menu_items (place_id, name, price, category) VALUES (?, ?, ?, ?)').run(id, x.name, x.price, k);
    for (const x of parsed.size) db.prepare('INSERT INTO place_sizes (place_id, name, price, is_default) VALUES (?, ?, ?, ?)').run(id, x.name, x.price, x.isDefault ? 1 : 0);
    for (const k of ['addon', 'removal']) for (const x of parsed[k]) db.prepare('INSERT INTO place_options (place_id, kind, name, price) VALUES (?, ?, ?, ?)').run(id, k, x.name, x.price);
  })();
  res.json({ ok: true, ...parsed });
});

app.post('/api/admin/menu', requireAdmin, (req, res) => {
  const placeId = toInt(req.body.placeId);
  const name = clean(req.body.name, 80);
  const price = toInt(req.body.price);
  if (!placeId || !name || Number.isNaN(price) || price < 0) return res.status(400).json({ error: 'Namn och pris krävs.' });
  const category = req.body.category === 'drink' ? 'drink' : 'main';
  const info = db.prepare('INSERT INTO menu_items (place_id, name, price, category) VALUES (?, ?, ?, ?)').run(placeId, name, price, category);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

app.patch('/api/admin/menu/:id', requireAdmin, (req, res) => {
  const name = clean(req.body.name, 80);
  const price = toInt(req.body.price);
  if (!name || Number.isNaN(price) || price < 0) return res.status(400).json({ error: 'Namn och pris krävs.' });
  db.prepare('UPDATE menu_items SET name = ?, price = ? WHERE id = ?').run(name, price, toInt(req.params.id));
  if ('category' in req.body) db.prepare('UPDATE menu_items SET category = ? WHERE id = ?').run(req.body.category === 'drink' ? 'drink' : 'main', toInt(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/admin/menu/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM menu_items WHERE id = ?').run(toInt(req.params.id));
  res.json({ ok: true });
});

app.post('/api/admin/options', requireAdmin, (req, res) => {
  const placeId = toInt(req.body.placeId);
  const kind = req.body.kind === 'removal' ? 'removal' : 'addon';
  const name = clean(req.body.name, 60);
  const price = kind === 'removal' ? 0 : Math.max(0, toInt(req.body.price || 0) || 0);
  if (!placeId || !name) return res.status(400).json({ error: 'Ange namn.' });
  const info = db.prepare('INSERT INTO place_options (place_id, kind, name, price) VALUES (?, ?, ?, ?)').run(placeId, kind, name, price);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

// Which dishes an add-on/removal applies to: list of menu item ids, or null/[] = all dishes
app.patch('/api/admin/options/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  const opt = db.prepare('SELECT place_id FROM place_options WHERE id = ?').get(id);
  if (!opt) return res.status(404).json({ error: 'Finns inte.' });
  const ids = Array.isArray(req.body.appliesTo) ? req.body.appliesTo.map(toInt)
    .filter((x) => db.prepare("SELECT 1 FROM menu_items WHERE id = ? AND place_id = ? AND category = 'main'").get(x, opt.place_id)) : [];
  db.prepare('UPDATE place_options SET applies_to = ? WHERE id = ?').run(ids.length ? JSON.stringify(ids) : null, id);
  res.json({ ok: true });
});

// Sizes: one standard per set of dishes, price is a supplement to the dish price
app.post('/api/admin/sizes', requireAdmin, (req, res) => {
  const placeId = toInt(req.body.placeId);
  const name = clean(req.body.name, 40);
  const price = Math.max(0, toInt(req.body.price || 0) || 0);
  if (!db.prepare('SELECT 1 FROM places WHERE id = ?').get(placeId) || !name) return res.status(400).json({ error: 'Ange namn.' });
  const first = !db.prepare('SELECT 1 FROM place_sizes WHERE place_id = ?').get(placeId);
  const info = db.prepare('INSERT INTO place_sizes (place_id, name, price, is_default) VALUES (?, ?, ?, ?)').run(placeId, name, price, first ? 1 : 0);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});
app.patch('/api/admin/sizes/:id', requireAdmin, (req, res) => {
  const id = toInt(req.params.id);
  const s = db.prepare('SELECT * FROM place_sizes WHERE id = ?').get(id);
  if (!s) return res.status(404).json({ error: 'Finns inte.' });
  if (Array.isArray(req.body.appliesTo)) {
    const ids = req.body.appliesTo.map(toInt).filter((x) => db.prepare("SELECT 1 FROM menu_items WHERE id = ? AND place_id = ? AND category = 'main'").get(x, s.place_id));
    db.prepare('UPDATE place_sizes SET applies_to = ? WHERE id = ?').run(ids.length ? JSON.stringify(ids) : null, id);
  }
  if (req.body.isDefault) {
    const same = db.prepare('SELECT id, applies_to FROM place_sizes WHERE place_id = ?').all(s.place_id).filter((x) => (x.applies_to || null) === (s.applies_to || null));
    db.transaction(() => { for (const x of same) db.prepare('UPDATE place_sizes SET is_default = ? WHERE id = ?').run(x.id === id ? 1 : 0, x.id); })();
  }
  res.json({ ok: true });
});
app.delete('/api/admin/sizes/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM place_sizes WHERE id = ?').run(toInt(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/admin/options/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM place_options WHERE id = ?').run(toInt(req.params.id));
  res.json({ ok: true });
});

app.post('/api/admin/rounds/:id/end', requireAdmin, (req, res) => {
  endRound(toInt(req.params.id));
  res.json({ ok: true });
});

// Channels (Apprise): fixed target or {number} template, price per notification, max 5
app.get('/api/admin/channels', requireAdmin, (req, res) => res.json({ channels: getChannels(), max: MAX_CHANNELS }));
app.put('/api/admin/channels', requireAdmin, (req, res) => {
  const list = Array.isArray(req.body.channels) ? req.body.channels.slice(0, MAX_CHANNELS) : [];
  const old = getChannels();
  let next = Math.max(0, ...old.map((c) => c.id)) + 1;
  const out = [];
  for (const c of list) {
    const type = CHANNEL_TYPES.includes(c.type) ? c.type : 'apprise';
    const name = clean(c.name, 40), address = cleanChannelAddress(type, clean(c.address, 1000)), sender = clean(c.sender, 20);
    const target = ['apprise', 'signal'].includes(type) ? clean(c.target, 1000) : '';
    if (!name) return res.status(400).json({ error: 'Ange ett namn på aviseringssättet.' });
    if (type !== 'webpush' && !/^https?:\/\/\S+$/.test(address)) return res.status(400).json({ error: `Ogiltig adress (måste börja med http:// eller https://): ${address.slice(0, 50)}` });
    if (type === 'signal') {
      if (!/^\+?\d{6,15}$/.test(sender.replace(/[\s-]/g, ''))) return res.status(400).json({ error: `Ange avsändarnumret för Signal (t.ex. +46701234567): ${name}` });
      if (!target) return res.status(400).json({ error: `Ange mottagare för Signal (ett nummer, group.… eller {number}): ${name}` });
      const tp = signalTargetProblem(target); if (tp) return res.status(400).json({ error: `${tp} (${name})` });
    }
    if (type === 'ntfy' && !new URL(address).pathname.split('/').filter(Boolean).length) return res.status(400).json({ error: `ntfy-adressen måste sluta med ämnet, t.ex. https://ntfy.sh/lunch: ${name}` });
    const price = Math.max(0, Math.min(100, toInt(c.price) || 0));
    const id = old.some((x) => x.id === toInt(c.id)) ? toInt(c.id) : next++;
    out.push({ id, type, sender: type === 'signal' ? sender.replace(/[\s-]/g, '') : '', name, nameEn: clean(c.nameEn, 40), hint: clean(c.hint, 160), hintEn: clean(c.hintEn, 160), address, target, price, active: c.active !== false });
  }
  setSetting('channels', JSON.stringify(out));
  res.json({ ok: true, channels: out });
});
app.post('/api/admin/channels/test', requireAdmin, async (req, res) => {
  const type = CHANNEL_TYPES.includes(req.body.type) ? req.body.type : 'apprise';
  const c = { type, address: cleanChannelAddress(type, clean(req.body.address, 1000)), target: ['apprise', 'signal'].includes(type) ? clean(req.body.target, 1000) : '', sender: clean(req.body.sender, 20).replace(/[\s-]/g, '') };
  if (type === 'webpush') return res.status(400).json({ error: 'Webbnotiser provas på sidan /pushtest.' });
  if (!/^https?:\/\/\S+$/.test(c.address)) return res.status(400).json({ error: 'Ogiltig adress (måste börja med http:// eller https://).' });
  if (type === 'signal') { const tp = signalTargetProblem(c.target); if (tp) return res.status(400).json({ error: tp }); }
  let number = '';
  if (needsNumber(c)) { number = normNumber(req.body.number); if (!number) return res.status(400).json({ error: 'Ange ett giltigt testnummer.' }); }
  const fake = { slug: 'test', name: 'Testrunda', place_name: 'Pizzeria Test', creator_name: 'SamMat', event_date: todayStr(), close_at: null, food_eta: '12:00', is_open: 1 };
  try {
    await sendViaChannel(c, { lang: 'sv', num: 1, item_name: 'Vesuvio', size_text: '', addons_text: '', removals_text: '', extras_text: '', notify_number: number }, fake, '');
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: 'Misslyckades: ' + e.message }); }
});
// The admin's Swish number for forwarded notification fees (optional)
app.put('/api/admin/fee-swish', requireAdmin, (req, res) => {
  const n = cleanSwish(req.body.number || '');
  if (n && swishDigits(n).length < 8) return res.status(400).json({ error: 'Ange ett giltigt Swish-nummer.' });
  setSetting('fee_swish', n);
  res.json({ ok: true, number: n });
});
// The owner marks a round as free: no notification fee there
app.post('/api/admin/rounds/:id/free', requireAdmin, (req, res) => {
  db.prepare('UPDATE rounds SET free_notify = ? WHERE id = ?').run(req.body.free ? 1 : 0, toInt(req.params.id));
  res.json({ ok: true });
});

// 2.21.0: test mark on an existing round
app.post('/api/admin/rounds/:id/test', requireAdmin, (req, res) => {
  db.prepare('UPDATE rounds SET is_test = ? WHERE id = ?').run(req.body.test ? 1 : 0, toInt(req.params.id));
  res.json({ ok: true });
});
// 2.21.0: statistics, Year in review and the notice of new rounds
const featureSettings = () => ({ statsOn: statsOn(), reviewParts: reviewParts(), reviewYear: reviewYear(), noticeOn: noticeOn(),
  noticeCount: db.prepare('SELECT COUNT(*) AS n FROM push_subs').get().n });
app.get('/api/admin/features', requireAdmin, (req, res) => res.json(featureSettings()));
app.put('/api/admin/features', requireAdmin, (req, res) => {
  const b = req.body;
  if ('statsOn' in b) {
    countPastRounds(); // rounds whose date passed under the old setting are handled by that setting
    setSetting('stats_on', b.statsOn ? '1' : '0');
  }
  if (Array.isArray(b.reviewParts)) setSetting('review_parts', JSON.stringify(REVIEW_PARTS.filter((p) => b.reviewParts.includes(p))));
  if ('noticeOn' in b) {
    setSetting('newround_on', b.noticeOn ? '1' : '0');
    if (!b.noticeOn) db.prepare("UPDATE push_subs SET pending = '[]'").run(); // subscriptions are kept, nothing old is sent later
  }
  res.json(featureSettings());
});
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  countPastRounds();
  const years = db.prepare('SELECT DISTINCT substr(event_date, 1, 4) AS y FROM stats ORDER BY y DESC').all().map((x) => x.y);
  const year = years.includes(String(req.query.year)) ? String(req.query.year) : (years[0] || null);
  const rows = year ? db.prepare('SELECT event_date AS date, restaurant, item, kind, qty FROM stats WHERE event_date LIKE ? ORDER BY event_date').all(`${year}-%`) : [];
  res.json({ years, year, rows });
});

// 2.16.2: an Apprise-style address (signal://host:port/...) is turned into http://host:port; only the origin counts for Signal
function cleanChannelAddress(type, a) {
  a = String(a || '').trim();
  if (type === 'signal') { const m = a.match(/^signals?:\/\/([^\s/?#]+)/i); if (m) return `${/^signals:/i.test(a) ? 'https' : 'http'}://${m[1]}`; }
  return a;
}
// A cut-off group id (base64 must be padded with "=" to a multiple of 4)
function signalTargetProblem(target) {
  const m = /^group\.([A-Za-z0-9+/=_-]+)$/.exec(String(target || '').trim());
  if (!m) return String(target || '').startsWith('group.') ? 'Gruppens id får bara innehålla bokstäver, siffror och tecknen + / = _ -.' : null;
  if (m[1].length % 4 !== 0) return 'Gruppens id ser avkortat ut. Det ska vara hela texten från group. till och med ett eventuellt = på slutet.';
  return null;
}
const HOOK_FORMATS = ['teams', 'slack', 'discord', 'ntfy', 'apprise', 'json', 'signal'];
// 2.18.0: a Signal group as a webhook: API address, sender number, group id, name and an optional open invitation link
function signalHookFields(h) {
  const sender = clean(h.sender, 30); const target = clean(h.target, 200); const invite = clean(h.invite, 300); const groupName = clean(h.groupName, 80);
  if (!sender) return { error: 'Ange avsändarnumret för Signal-webhooken.' };
  if (!/^group\./.test(target)) return { error: 'Signal-webhooken kan bara skicka till en grupp (group.…).' };
  const tp = signalTargetProblem(target); if (tp) return { error: tp };
  if (invite && !/^https:\/\/\S+$/.test(invite)) return { error: 'Inbjudningslänken måste börja med https://' };
  return { sender, target, invite, groupName };
}
const HOOK_EVENTS = Object.keys(EVENT_TEXT);
app.get('/api/admin/webhooks', requireAdmin, (req, res) => res.json({ hooks: getHooks(), formats: HOOK_FORMATS, events: HOOK_EVENTS, locations: listLocations(), companies: listCompanies() }));
app.put('/api/admin/webhooks', requireAdmin, (req, res) => {
  const list = Array.isArray(req.body.hooks) ? req.body.hooks : [];
  const hooks = [];
  for (const h of list.slice(0, 10)) {
    const isSignal = h.format === 'signal';
    const url = isSignal ? cleanChannelAddress('signal', clean(h.url, 1000)) : clean(h.url, 1000);
    if (!/^https?:\/\/\S+$/.test(url)) return res.status(400).json({ error: `Ogiltig adress (måste börja med http:// eller https://): ${url.slice(0, 50)}` });
    let sig = {}; if (isSignal) { sig = signalHookFields(h); if (sig.error) return res.status(400).json({ error: sig.error }); }
    hooks.push({
      ...sig, url, format: HOOK_FORMATS.includes(h.format) ? h.format : 'json', lang: h.lang === 'en' ? 'en' : 'sv', people: Boolean(h.people),
      events: Array.isArray(h.events) ? h.events.filter((e) => HOOK_EVENTS.includes(e)) : HOOK_EVENTS,
      locations: Array.isArray(h.locations) ? h.locations.map(toInt).filter((l) => db.prepare('SELECT 1 FROM locations WHERE id = ?').get(l)) : [],
      companies: Array.isArray(h.companies) ? h.companies.map(toInt).filter((c) => db.prepare('SELECT 1 FROM companies WHERE id = ?').get(c)) : []
    });
  }
  setSetting('webhooks', JSON.stringify(hooks));
  res.json({ ok: true, hooks });
});
app.post('/api/admin/webhooks/test', requireAdmin, async (req, res) => {
  const url = clean(req.body.url, 1000);
  if (!/^https?:\/\/\S+$/.test(url)) return res.status(400).json({ error: "Ogiltig adress." });
  const fake = { slug: 'test', name: 'Testrunda', place_name: 'Pizzeria Test', creator_name: 'SamMat', event_date: todayStr(),
    close_at: null, food_eta: '12:00', is_open: 1 };
  try {
    const h = { url: req.body.format === 'signal' ? cleanChannelAddress('signal', url) : url, format: HOOK_FORMATS.includes(req.body.format) ? req.body.format : 'json', lang: req.body.lang === 'en' ? 'en' : 'sv', people: Boolean(req.body.people) };
    if (h.format === 'signal') { const sg = signalHookFields(req.body); if (sg.error) return res.status(400).json({ error: sg.error }); Object.assign(h, sg); }
    if (h.people && ['teams', 'json'].includes(h.format)) {
      // Test the per-person loop: "food is here" with one example person (the address given in the test, or a placeholder)
      const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(req.body.testEmail || '')) ? String(req.body.testEmail) : 'test@example.com';
      const message = `🍽️ ${M(h.lang, 'Maten från Pizzeria Test är här! Din beställning', 'The food from Pizzeria Test is here! Your order')}: #1 Vesuvio`;
      await postHook(h, 'food.arrived', fake, { testPeople: [{ nr: 1, name: 'Test', email, order: 'Vesuvio', lang: h.lang, message }] });
    } else {
      await postHook(h, 'round.created', fake);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ error: 'Misslyckades: ' + e.message });
  }
});

app.post('/api/admin/mail/test', requireAdmin, async (req, res) => {
  if (!mailConfigured) return res.status(400).json({ error: 'Mejl är inte konfigurerat.' });
  const to = clean(req.body.to, 120);
  if (!isEmail(to)) return res.status(400).json({ error: 'Ange en giltig adress.' });
  try {
    await sendMail({
      to, subject: 'SamMat – testmejl',
      text: 'Det här är ett testmejl från SamMat. SMTP fungerar!',
      html: mailLayout('<p style="margin:0">Det här är ett testmejl från SamMat. SMTP fungerar!</p>')
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ error: 'Kunde inte skicka: ' + e.message });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Okänd adress.' }));

// ---------- Timers: auto close (every 20 s) and clean-up of old rounds (hourly) ----------
// Optional: one payment reminder per unpaid order, pay_remind_hours after its payment mail
async function autoPayRemind() {
  if (!mailConfigured) return;
  const rounds = db.prepare(`${ROUND_SELECT} WHERE r.pay_remind_hours > 0 AND r.ended_at IS NULL`).all();
  for (const r of rounds) {
    if (sendingRounds.has(r.id)) continue;
    const cutoff = new Date(Date.now() - r.pay_remind_hours * 3600000).toISOString();
    const sh = sharesFor(r.id);
    const due = ordersOf(r.id).filter((o) => o.email && o.pay_mail_at && o.pay_mail_at <= cutoff && !o.pay_remind_at && money(o, sh).outstanding > 0);
    if (!due.length) continue;
    sendingRounds.add(r.id);
    try {
      const out = await sendBatch(due, (o) => payMail(o, r, '', true), 'pay_remind_at');
      console.log(`Betalpåminnelse ${r.slug}: ${out.sent} skickade.`);
    } finally { sendingRounds.delete(r.id); }
  }
}

async function autoRemind() {
  if (!mailConfigured) return;
  const due = db.prepare('SELECT id FROM rounds WHERE ended_at IS NULL AND reminder_at IS NOT NULL AND reminder_sent_at IS NULL AND reminder_at <= ?').all(new Date().toISOString());
  for (const { id } of due) {
    if (sendingRounds.has(id)) continue;
    const r = getRoundById(id);
    sendingRounds.add(id);
    try {
      const out = await sendReminders(r);
      console.log(`Påminnelse ${r.slug}: ${out.sent} skickade, ${out.failed.length} misslyckades.`);
    } catch (e) {
      console.error(`Påminnelse ${r.slug}:`, e.message);
    } finally { sendingRounds.delete(id); }
  }
}

function autoClose() {
  const due = db.prepare('SELECT id FROM rounds WHERE ended_at IS NULL AND is_open = 1 AND close_at IS NOT NULL AND close_at <= ?').all(new Date().toISOString());
  for (const { id } of due) {
    db.prepare('UPDATE rounds SET is_open = 0 WHERE id = ?').run(id);
    numberOrders(id);
    const r = getRoundById(id);
    console.log(`Runda ${r.slug} stängd automatiskt.`);
    emit('round.closed', r);
    onClosed(r).catch(() => {});
  }
}

function autoPurge() {
  countPastRounds(); // statistics first, then the clean-up
  // Counted from the round's date, so a round set up weeks ahead isn't deleted early
  const cutoff = addDays(todayStr(), -PURGE_DAYS);
  for (const { id, slug } of db.prepare('SELECT id, slug FROM rounds WHERE event_date < ?').all(cutoff)) {
    deleteRound(id);
    console.log(`Rensning: runda ${slug} (mer än ${PURGE_DAYS} dagar efter datumet) raderad.`);
  }
  const favCut = new Date(Date.now() - FAVORITE_DAYS * 86400000).toISOString();
  const fav = db.prepare('DELETE FROM favorites WHERE updated_at < ?').run(favCut);
  if (fav.changes) console.log(`Rensning: ${fav.changes} sparade beställningar äldre än ${FAVORITE_DAYS} dagar raderade.`);
  const subs = db.prepare('DELETE FROM push_subs WHERE seen_at < ?').run(favCut);
  if (subs.changes) console.log(`Rensning: ${subs.changes} rundnotiser utan öppnad app på ${FAVORITE_DAYS} dagar raderade.`);
  tr.cleanup();
  const now = Date.now();
  for (const [t, s] of sessions) if (s.exp < now) sessions.delete(t);
}

// ---------- Daily backup into <data>/backups, kept BACKUP_DAYS days ----------
const BACKUP_DIR = path.join(path.dirname(DB_PATH), 'backups');
async function autoBackup() {
  if (!BACKUP_DAYS) return;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const file = path.join(BACKUP_DIR, `sammat-${todayStr()}.db`);
  if (!fs.existsSync(file)) {
    await db.backup(file);
    fs.chmodSync(file, 0o600);
    console.log(`Backup: ${file}`);
  }
  const cutoff = addDays(todayStr(), -BACKUP_DAYS);
  for (const f of fs.readdirSync(BACKUP_DIR)) {
    const m = f.match(/^sammat-(\d{4}-\d{2}-\d{2})\.db$/);
    if (m && m[1] <= cutoff) fs.unlinkSync(path.join(BACKUP_DIR, f));
  }
}

autoClose();
autoPurge();
autoBackup().catch((e) => console.error('Backup:', e.message));
setInterval(() => autoBackup().catch((e) => console.error('Backup:', e.message)), 3600 * 1000).unref();
setInterval(autoClose, 20 * 1000).unref();
flushNotices().catch((e) => console.error('Rundnotis:', e.message));
setInterval(() => flushNotices().catch((e) => console.error('Rundnotis:', e.message)), 60 * 1000).unref();
setInterval(() => autoRemind().catch(() => {}), 30 * 1000).unref();
setInterval(() => autoPayRemind().catch((e) => console.error('Betalpåminnelse:', e.message)), 60 * 1000).unref();
setInterval(autoPurge, 3600 * 1000).unref();
sweepPhotos();
setInterval(() => { try { sweepPhotos(); } catch (e) { console.error('Photos:', e.message); } }, 3600 * 1000).unref();

// ---------- Start / stop ----------
const server = app.listen(PORT, '0.0.0.0', () => console.log(`SamMat kör på port ${PORT}`));

function shutdown() {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => { db.close(); process.exit(0); }, 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
