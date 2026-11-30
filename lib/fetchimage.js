// Safe download of a linked image (v2.11.0).
// Rules: https only, never an address inside the server's own network, at most 8 MB,
// at most 5 seconds, and the file itself must be JPEG, GIF or PNG (checked on the content).
const https = require('https');
const dns = require('dns');
const net = require('net');

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

// Addresses that must never be fetched: loopback, private, link-local, carrier NAT, multicast, reserved…
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]]) blocked.addSubnet(a, p, 'ipv6');

function isBlocked(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return blocked.check(ip, 'ipv4');
  if (fam === 6) {
    const m = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); // IPv4-mapped IPv6
    if (m) return blocked.check(m[1], 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return true;
}

class FetchImageError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

// What kind of image is this, judged by the first bytes?
function imageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  return null;
}

function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new FetchImageError('url'); }
  if (u.protocol !== 'https:' || u.username || u.password || raw.length > 500) throw new FetchImageError('https');
  return u;
}

// opts.allowPrivate / opts.ca exist only for the test suite; the server never passes them
function getOnce(u, opts, deadline) {
  return new Promise((resolve, reject) => {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !opts.allowPrivate && isBlocked(host)) return reject(new FetchImageError('blocked'));
    const req = https.get({
      host, port: u.port || 443, path: u.pathname + u.search, servername: net.isIP(host) ? undefined : host,
      headers: { 'User-Agent': 'SamMat/2 (+https://github.com/lyzio/SamMat)', Accept: 'image/jpeg,image/png,image/gif;q=0.9,*/*;q=0.1' },
      ca: opts.ca,
      // Check every address the name resolves to, at connection time (no DNS rebinding in between)
      lookup: (hostname, o, cb) => dns.lookup(hostname, { ...o, all: true }, (err, list) => {
        if (err) return cb(err);
        const ok = list.filter((x) => opts.allowPrivate || !isBlocked(x.address));
        if (!ok.length || ok.length !== list.length) return cb(new FetchImageError('blocked'));
        return o.all ? cb(null, ok) : cb(null, ok[0].address, ok[0].family);
      }),
      timeout: Math.max(1, deadline - Date.now())
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve({ redirect: new URL(res.headers.location, u).toString() });
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new FetchImageError('http', `HTTP ${res.statusCode}`)); }
      if (Number(res.headers['content-length']) > MAX_BYTES) { res.destroy(); return reject(new FetchImageError('toobig')); }
      const parts = []; let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) { res.destroy(); reject(new FetchImageError('toobig')); return; }
        parts.push(c);
      });
      res.on('end', () => resolve({ body: Buffer.concat(parts) }));
      res.on('error', (e) => reject(e instanceof FetchImageError ? e : new FetchImageError('http', e.message)));
    });
    req.on('timeout', () => req.destroy(new FetchImageError('timeout')));
    req.on('error', (e) => reject(e instanceof FetchImageError ? e : (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID' ? new FetchImageError('http', e.message) : (e.message === 'blocked' ? new FetchImageError('blocked') : new FetchImageError('http', e.message)))));
  });
}

// Returns { buffer, type } for a JPEG/GIF/PNG, or throws FetchImageError with code:
// url | https | blocked | http | timeout | toobig | type
async function fetchImage(raw, opts = {}) {
  const deadline = Date.now() + TIMEOUT_MS;
  let u = checkUrl(raw);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    if (Date.now() >= deadline) throw new FetchImageError('timeout');
    const timer = new Promise((_, rej) => setTimeout(() => rej(new FetchImageError('timeout')), Math.max(1, deadline - Date.now())).unref());
    const out = await Promise.race([getOnce(u, opts, deadline), timer]);
    if (out.redirect) { u = checkUrl(out.redirect); continue; }
    const type = imageType(out.body);
    if (!type) throw new FetchImageError('type');
    return { buffer: out.body, type };
  }
  throw new FetchImageError('http', 'too many redirects');
}

module.exports = { fetchImage, imageType, isBlocked, FetchImageError, MAX_BYTES };
