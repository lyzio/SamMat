// Shared helpers for all SamMat pages

// ---------- Storage ----------
const store = {
  get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
};

// ---------- Language: Swedish (default) or English ----------
// Chosen with the SV/EN toggle; first visit follows the browser (sv* → Swedish, anything else → English).
const LANG = (() => {
  const s = store.get('sammat_lang');
  if (s === 'sv' || s === 'en') return s;
  return /^sv|^nb|^nn|^da/i.test(navigator.language || 'sv') ? 'sv' : 'en';
})();
const L = (sv, en) => (LANG === 'en' ? en : sv);
const LOCALE = L('sv-SE', 'en-GB');
document.documentElement.lang = LANG;

function setLang(l) { store.set('sammat_lang', l); location.reload(); }

// Adds the SV | EN toggle to the page's top bar
document.addEventListener('DOMContentLoaded', () => {
  const bar = document.querySelector('.topbar');
  if (!bar || bar.querySelector('.lang')) return;
  const el = document.createElement('div');
  el.className = 'lang';
  el.innerHTML = `<button type="button" data-l="sv" class="${LANG === 'sv' ? 'on' : ''}" aria-label="Svenska">SV</button><button type="button" data-l="en" class="${LANG === 'en' ? 'on' : ''}" aria-label="English">EN</button>`;
  el.querySelectorAll('button').forEach((b) => { b.onclick = () => b.dataset.l !== LANG && setLang(b.dataset.l); });
  // Keep the right-hand side together: [whatever was last] [SV|EN]
  const last = bar.lastElementChild;
  if (last && last !== bar.firstElementChild) {
    const grp = document.createElement('div');
    grp.className = 'topbar-right';
    bar.insertBefore(grp, last);
    grp.appendChild(last);
    grp.appendChild(el);
  } else {
    bar.appendChild(el);
  }
  // Static texts marked in the HTML: <span data-sv="…" data-en="…">
  document.querySelectorAll('[data-en]').forEach((n) => { if (LANG === 'en') n.textContent = n.dataset.en; });
});

// ---------- Basics ----------
// Footer on every page: about/docs + where to report bugs
const PROJECT_DOCS = 'https://lyzio.github.io/SamMat/';
const PROJECT_ISSUES = 'https://github.com/lyzio/SamMat/issues';
document.addEventListener('DOMContentLoaded', () => {
  const host = document.querySelector('.wrap') || document.body;
  const info = document.createElement('div');
  info.className = 'foot foot-project';
  info.innerHTML = `<a href="${PROJECT_DOCS}" target="_blank" rel="noopener">${L('Om SamMat', 'About SamMat')}</a> · ` +
    `${L('Hittar du en bugg? <a href="' + PROJECT_ISSUES + '" target="_blank" rel="noopener">Rapportera den på GitHub</a>', 'Found a bug? <a href="' + PROJECT_ISSUES + '" target="_blank" rel="noopener">Report it on GitHub</a>')}`;
  const existing = host.querySelector(':scope > .foot');
  if (existing) existing.after(info); else host.appendChild(info);
});

// 2.23.0: shown wherever payment is asked after the organiser has changed the Swish number
const swishChangedBox = (changed) => (changed ? `<div class="error"><strong>${L('Obs! Swish-numret har ändrats. Kontrollera med arrangören innan du betalar.', 'Note: the Swish number has been changed. Check with the organiser before you pay.')}</strong></div>` : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Shown once per page, only when the page actually has machine-translated text
function autoHint() {
  if (document.getElementById('autoHint')) return;
  const el = document.createElement('p');
  el.id = 'autoHint';
  el.className = 'muted center auto-hint';
  el.textContent = L('Menyn är automatiskt översatt', 'Menu auto-translated');
  const wrap = document.querySelector('.wrap') || document.body;
  const foot = wrap.querySelector(':scope > .foot');
  if (foot) foot.before(el); else wrap.appendChild(el);
}

class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data || {}; }
}

async function api(url, method = 'GET', body) {
  const headers = { 'X-Lang': LANG };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => ({}));
  if (res.ok && (out.autoTranslated || res.headers.get('x-auto-translated'))) autoHint();
  if (!res.ok) throw new ApiError(out.error || L('Något gick fel.', 'Something went wrong.'), res.status, out);
  return out;
}

// Wrap an async handler: errors become an alert instead of an unhandled rejection
const act = (fn) => async (...a) => { try { await fn(...a); } catch (e) { if (e.status !== 401) alert(e.message); } };

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  if (btn) { const old = btn.textContent; btn.textContent = L('Kopierat ✓', 'Copied ✓'); setTimeout(() => (btn.textContent = old), 1500); }
}

// Pin login card; calls onOk() after a successful login
function pinLogin(container, { title, hint, url, onOk }) {
  container.innerHTML = `
    <div class="card pin-card">
      <h1>${esc(title)}</h1>
      ${hint ? `<p class="muted">${hint}</p>` : ''}
      <form id="pinForm">
        <label for="pin">${L('PIN-kod', 'PIN code')}</label>
        <input id="pin" type="password" inputmode="numeric" autocomplete="off" required maxlength="20" class="pin-input" />
        <div id="pinErr"></div>
        <button type="submit" class="primary">${L('Logga in', 'Log in')}</button>
      </form>
    </div>`;
  const input = container.querySelector('#pin');
  input.focus();
  container.querySelector('#pinForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(url, 'POST', { pin: input.value });
      onOk();
    } catch (ex) {
      container.querySelector('#pinErr').innerHTML = `<div class="error">${esc(ex.message)}</div>`;
      input.select();
    }
  };
}

// ---------- Dates and times (browser local time, language-aware) ----------
const hm = (iso) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });

// "om 23 min" / "in 1 h 5 min"
function until(iso) {
  const min = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (min <= 0) return L('nu', 'now');
  const t = min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ' ' + (min % 60) + ' min' : ''}`;
  return L(`om ${t}`, `in ${t}`);
}

function timeToIso(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}
const isoToTime = (iso) => (iso ? hm(iso) : '');

const ymdLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDaysYmd = (ymd, n) => { const d = new Date(ymd + 'T12:00:00'); d.setDate(d.getDate() + n); return ymdLocal(d); };
function dateTimeToIso(ymd, hhmm) {
  if (!ymd || !hhmm) return null;
  return new Date(`${ymd}T${hhmm}:00`).toISOString();
}
const isoToYmd = (iso) => (iso ? ymdLocal(new Date(iso)) : '');
// "torsdag 3 december" / "Thursday 3 December"
const dateLong = (ymd) => new Date(ymd + 'T12:00:00').toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
function dayWord(ymd) {
  const t = ymdLocal();
  if (ymd === t) return L('idag', 'today');
  if (ymd === addDaysYmd(t, 1)) return L('imorgon', 'tomorrow');
  return dateLong(ymd);
}
// "idag 11:30" / "ons 2 dec 16:00"
function whenShort(iso) {
  const d = new Date(iso);
  const ymd = ymdLocal(d);
  if (ymd === ymdLocal()) return `${L('idag', 'today')} ${hm(iso)}`;
  if (ymd === addDaysYmd(ymdLocal(), 1)) return `${L('imorgon', 'tomorrow')} ${hm(iso)}`;
  return d.toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function reminderPreset(kind, eventYmd, closeIso) {
  if (kind === 'daybefore') return dateTimeToIso(addDaysYmd(eventYmd, -1), '16:00');
  if (kind === 'morning') return dateTimeToIso(eventYmd, '08:00');
  if (kind === 'beforeclose' && closeIso) return new Date(Date.parse(closeIso) - 2 * 3600000).toISOString();
  return null;
}
const isoToLocal = (iso) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

// ---------- TEST tag (2.21.0) ----------
const testTag = (r) => (r && r.test ? ' <span class="test-tag">TEST</span>' : '');

// ---------- Install as app (PWA) ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
let deferredInstall = null;
const installListeners = [];
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // show our own button instead of the browser's mini-infobar
  deferredInstall = e;
  installListeners.forEach((fn) => fn());
});
window.addEventListener('appinstalled', () => { store.set('sammat_install_hidden', '1'); document.querySelectorAll('.install').forEach((x) => x.remove()); });

function installHint() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const macSafari = !ios && /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox/.test(ua);
  if (ios) return L('Tryck på <strong>Dela</strong> <span aria-hidden="true">⎙</span> och välj <strong>Lägg till på hemskärmen</strong>.',
    'Tap <strong>Share</strong> <span aria-hidden="true">⎙</span> and choose <strong>Add to Home Screen</strong>.');
  if (macSafari) return L('Välj <strong>Arkiv → Lägg till i Dock</strong> i menyn.', 'Choose <strong>File → Add to Dock</strong> in the menu.');
  return '';
}

function renderInstall(el) {
  if (!el) return;
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone || store.get('sammat_install_hidden') === '1') { el.innerHTML = ''; return; }
  const draw = () => {
    const hint = deferredInstall ? '' : installHint();
    if (!deferredInstall && !hint) { el.innerHTML = ''; return; }
    el.innerHTML = `
      <div class="install">
        <img src="/img/icon-192.png" alt="" width="44" height="44" />
        <div class="install-text"><strong>${L('Spara SamMat som app', 'Save SamMat as an app')}</strong>
          <span>${deferredInstall ? L('Hamnar bland dina appar – snabbt att hitta nästa gång.', 'It sits with your apps – quick to find next time.') : hint}</span></div>
        ${deferredInstall ? `<button type="button" class="small" data-install>${L('Installera', 'Install')}</button>` : ''}
        <button type="button" class="install-x" data-install-hide title="${L('Visa inte igen', "Don't show again")}" aria-label="${L('Stäng', 'Close')}">✕</button>
      </div>`;
    const b = el.querySelector('[data-install]');
    if (b) b.onclick = async () => {
      deferredInstall.prompt();
      const { outcome } = await deferredInstall.userChoice;
      deferredInstall = null;
      if (outcome === 'accepted') store.set('sammat_install_hidden', '1');
      draw();
    };
    el.querySelector('[data-install-hide]').onclick = () => { store.set('sammat_install_hidden', '1'); el.innerHTML = ''; };
  };
  installListeners.push(draw);
  draw();
}

// ---------- My orders (edit links remembered in this browser, per round) ----------
const myOrders = {
  list: (slug) => { try { return JSON.parse(store.get('sammat_my_' + slug) || '[]'); } catch { return []; } },
  save: (slug, list) => store.set('sammat_my_' + slug, JSON.stringify(list.slice(-10))),
  add(slug, o) { this.save(slug, [...this.list(slug).filter((x) => x.token !== o.token), o]); },
  remove(slug, token) { this.save(slug, this.list(slug).filter((x) => x.token !== token)); }
};

// ---------- Notification choice (v2.15.0): "how do you want to know when the food is here?" ----------
// notifyHtml: radios for mail (free, default) + the admin's channels; a number field for channels that need one.
// 2.17.0: a "web notification" channel (push) needs the app on the Home Screen and a button; opts.noPush = pages that open from a mail
// (the notification address belongs to the browser or app where it was made, so it is not switched on there).
function notifyHtml(channels, choice, opts = {}) {
  if (!channels || !channels.length) return '';
  const cur = new Set(((choice && (choice.channelIds || (choice.channelId ? [choice.channelId] : []))) || []).map(String));
  const nm = (c) => L(c.name, c.nameEn || c.name);
  const row = (value, label, price, hint, number, push) => `<label class="opt-row" style="flex-wrap:wrap">
      <span><input type="checkbox" name="notify" value="${value}" ${push ? 'data-push="1"' : ''} ${push && opts.noPush ? 'data-nopush="1"' : ''}
        ${value === '' ? 'checked disabled' : ''} ${push && opts.noPush && !cur.has(String(value)) ? 'disabled' : ''} ${cur.has(String(value)) ? 'checked' : ''} /> ${esc(label)}</span>
      <span class="price">${price}</span>
      ${hint ? `<span class="muted" style="flex-basis:100%;font-size:.82rem;margin-left:24px">${esc(hint)}</span>` : ''}
      ${number ? `<input type="tel" class="notify-number" data-for="${value}" inputmode="tel" autocomplete="tel" maxlength="20" placeholder="${L('Telefonnummer', 'Phone number')}"
        value="${cur.has(String(value)) ? esc(choice.number || '') : ''}" style="flex-basis:100%;margin:6px 0 0 24px;max-width:240px" />` : ''}
    </label>`;
  const pushBox = (c) => `<div class="push-box muted" data-for="${c.id}" ${opts.noPush ? 'data-nopush="1"' : ''} style="margin:-2px 0 8px 24px;font-size:.82rem">
      ${L('Vid val av webbnotis behöver du först spara SamMat på telefonen som en app.', 'To use web notifications you first need to save SamMat to your phone as an app.')} <a href="/guide/app">${L('Guide', 'Guide')}</a>
      <div class="push-status" style="margin-top:4px"></div>
      ${opts.noPush ? `<div style="margin-top:4px">${L('Slå på notiser i appen med din kod.', 'Turn on notifications in the app with your code.')}</div>`
        : `<button type="button" class="secondary small push-enable" style="margin-top:4px">${L('Slå på notiser i den här webbläsaren', 'Turn on notifications in this browser')}</button>`}
    </div>`;
  const paid = channels.some((c) => c.price > 0);
  return `<div class="notify-box"><label>${L('Hur vill du få veta när maten är här?', 'How do you want to know when the food is here?')} <span class="muted" style="font-size:.8rem">(${L('mejl går alltid, välj fler om du vill', 'e-mail always goes out, pick more if you like')})</span></label>
    ${paid ? `<p class="muted" style="font-size:.8rem;margin:2px 0 6px">${L('Eventuella avgifter för aviseringar går till drift och underhåll av aviseringstjänsterna och till betalning av meddelanden som skickas.', 'Any notification fees go towards running and maintaining the notification services and paying for the messages sent.')}</p>` : ''}
    <div class="opt-list">
      ${row('', L('Mejl', 'E-mail'), L('gratis', 'free'), '', false, false)}
      ${channels.map((c) => row(c.id, nm(c), c.price > 0 ? `${c.price} kr` : L('gratis', 'free'), L(c.hint, c.hintEn || c.hint), c.needsNumber, c.push) + (c.push ? pushBox(c) : '')).join('')}
    </div>
    ${choice && choice.failed ? `<p class="muted" style="font-size:.82rem">${L('Förra försöket gick inte att skicka – du fick mejl i stället.', 'The last attempt could not be sent – you got an e-mail instead.')}</p>` : ''}</div>`;
}
function notifyRead(root = document) {
  const sel = [...root.querySelectorAll('input[name="notify"]:checked')].filter((x) => x.value);
  const ids = sel.map((x) => Number(x.value));
  const nums = ids.map((id) => root.querySelector(`.notify-number[data-for="${id}"]`)).filter(Boolean).map((n) => n.value.trim()).filter(Boolean);
  const isPush = sel.some((x) => x.dataset.push && !x.dataset.nopush);
  return { notifyChannels: ids, notifyNumber: nums[0] || '', notifyPush: isPush ? (window.__pushSub || null) : null };
}
// ---------- Web push (2.17.0) ----------
// 2.21.0: notice of new lunch rounds. The phone's notification address is shared with the order notifications,
// so switching this off only removes it on the server; the browser's own subscription is left alone.
const newRound = {
  on: () => store.get('sammat_newround') === '1',
  async subscription(create) {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub || !create) return sub;
    const { publicKey } = await api('/api/pushtest/key');
    return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushB64(publicKey) });
  },
  // Stores the address with the start page's current location/company filter
  async send() {
    const sub = await this.subscription(true);
    await api('/api/newround/subscribe', 'POST', { subscription: sub.toJSON(),
      locationId: Number(store.get('sammat_location')) || null, companyId: Number(store.get('sammat_company')) || null });
  },
  // Each time the app is opened, and when the filter changes
  async sync() {
    if (!this.on() || !pushSupported() || !pushStandalone() || Notification.permission !== 'granted') return;
    try { await this.send(); } catch { /* switched off by the admin, or offline */ }
  },
  async enable() {
    if ((await Notification.requestPermission()) !== 'granted') return;
    await this.send();
    store.set('sammat_newround', '1');
  },
  async disable() {
    const sub = pushSupported() ? await this.subscription(false) : null;
    if (sub) await api('/api/newround/unsubscribe', 'POST', { endpoint: sub.endpoint });
    store.set('sammat_newround', '0');
  }
};
window.addEventListener('load', () => newRound.sync());
window.__pushSub = null;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const pushB64 = (s) => { const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
async function pushRefresh() {
  const boxes = [...document.querySelectorAll('.push-box:not([data-nopush])')];
  if (!boxes.length) return;
  let text = '', on = false;
  if (!pushSupported()) text = /iPhone|iPad/.test(navigator.userAgent) && !pushStandalone()
    ? L('På iPhone: lägg SamMat på hemskärmen (Dela → Lägg till på hemskärmen) och öppna därifrån.', 'On iPhone: add SamMat to the Home Screen (Share → Add to Home Screen) and open it from there.')
    : L('Den här webbläsaren stödjer inte webbnotiser.', 'This browser does not support web notifications.');
  else if (Notification.permission === 'denied') text = L('Notiser är blockerade för SamMat i webbläsaren eller telefonens inställningar.', 'Notifications are blocked for SamMat in the browser or the phone settings.');
  else {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub && Notification.permission === 'granted') { window.__pushSub = sub.toJSON(); on = true; text = L('Notiser är på i den här webbläsaren ✓', 'Notifications are on in this browser ✓'); }
    } catch { /* ignore */ }
  }
  boxes.forEach((b) => {
    b.querySelector('.push-status').textContent = text;
    const btn = b.querySelector('.push-enable');
    if (btn) btn.hidden = on || !pushSupported() || Notification.permission === 'denied';
  });
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest && e.target.closest('.push-enable');
  if (!btn) return;
  btn.disabled = true;
  const st = btn.closest('.push-box').querySelector('.push-status');
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { st.textContent = L('Du tillät inte notiser.', 'You did not allow notifications.'); return; }
    const { publicKey } = await (await fetch('/api/pushtest/key')).json();
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushB64(publicKey) });
    window.__pushSub = sub.toJSON();
    const radio = btn.closest('.push-box').previousElementSibling && btn.closest('.push-box').previousElementSibling.querySelector('input[name="notify"]');
    if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
  } catch (ex) { st.textContent = L('Det gick inte att slå på notiser: ', 'Could not turn on notifications: ') + (ex && ex.message || ex); }
  finally { btn.disabled = false; pushRefresh(); }
});
new MutationObserver((muts) => { if (muts.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches('.push-box') || n.querySelector('.push-box'))))) pushRefresh(); })
  .observe(document.documentElement, { childList: true, subtree: true });
