// Admin password (2.22.0): salted scrypt hash in the settings table. The version number ends old admin logins.
const crypto = require('crypto');

const MIN = 12;
const MAX = 128;
const norm = (v) => String(v ?? '').normalize('NFC'); // å typed on different keyboards must match
const length = (v) => [...norm(v)].length;

const get = (db, k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
const set = (db, k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

const hasPassword = (db) => Boolean(get(db, 'admin_pass'));
const version = (db) => Number(get(db, 'admin_pass_ver') || 0);

function save(db, password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(norm(password), salt, 32);
  db.transaction(() => {
    set(db, 'admin_pass', `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`);
    set(db, 'admin_pass_ver', String(version(db) + 1));
  }).immediate();
}

function verify(db, password) {
  const [kind, salt, hash] = String(get(db, 'admin_pass') || '').split('$');
  if (kind !== 'scrypt' || length(password) > MAX) return false;
  const want = Buffer.from(hash, 'base64');
  return crypto.timingSafeEqual(crypto.scryptSync(norm(password), Buffer.from(salt, 'base64'), want.length), want);
}

// 20 characters in groups of five, without look-alikes (0/O, 1/l/I)
function generate() {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const group = () => Array.from({ length: 5 }, () => abc[crypto.randomInt(abc.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}

module.exports = { MIN, MAX, length, hasPassword, version, save, verify, generate };
