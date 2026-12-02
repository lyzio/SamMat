// Optional machine translation sv <-> en of texts typed by the admin and organisers (v2.13.0).
// Each text is translated once when saved and stored in both languages. What orderers type is never sent.
'use strict';

const LANGS = ['sv', 'en'];

function createTranslator(db, env = process.env) {
  const provider = String(env.TRANSLATE_PROVIDER || 'none').trim().toLowerCase();
  const url = String(env.TRANSLATE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.TRANSLATE_KEY || '').trim();
  const on = ['libretranslate', 'deepl'].includes(provider) && /^https?:\/\//.test(url);
  if (provider !== 'none' && provider && !on) console.error('Översättning avstängd: kontrollera TRANSLATE_PROVIDER och TRANSLATE_URL.');
  console.log(`Översättning: ${on ? provider : 'av'}`);

  db.exec(`CREATE TABLE IF NOT EXISTS translations (
    kind TEXT NOT NULL,          -- item | option | place | round
    ref INTEGER NOT NULL,
    field TEXT NOT NULL,         -- name | note | shared_label
    source TEXT NOT NULL,
    source_lang TEXT,            -- 'sv' | 'en', NULL until translated
    sv TEXT,
    en TEXT,
    manual_sv INTEGER NOT NULL DEFAULT 0,
    manual_en INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, ref, field)
  )`);
  let lastError = '';

  // One call to the provider: translate text to target ('sv'|'en'), from = null means detect
  async function call(text, target, from) {
    let res;
    const signal = AbortSignal.timeout(5000);
    if (provider === 'deepl') {
      res = await fetch(`${url}/v2/translate`, { method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `DeepL-Auth-Key ${key}` } : {}) },
        body: JSON.stringify({ text: [text], target_lang: target === 'en' ? 'EN-GB' : 'SV', ...(from ? { source_lang: from.toUpperCase() } : {}) }) });
    } else {
      res = await fetch(`${url}/translate`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: text, source: from || 'auto', target, format: 'text', ...(key ? { api_key: key } : {}) }) });
    }
    if (!res.ok) throw new Error(res.status === 456 ? 'Kvoten är slut / quota used up (HTTP 456)' : `HTTP ${res.status}`);
    const out = await res.json();
    const t = provider === 'deepl' ? out.translations?.[0]?.text : out.translatedText;
    const detected = provider === 'deepl' ? out.translations?.[0]?.detected_source_language : out.detectedLanguage?.language;
    if (typeof t !== 'string' || !t.trim()) throw new Error('Tomt svar / empty answer');
    return { text: t.trim().slice(0, 300), detected: String(detected || '').toLowerCase().slice(0, 2) };
  }

  // Detects English; everything else is treated as Swedish (short dish names are often guessed as other languages)
  async function both(source) {
    const first = await call(source, 'en');
    if (first.detected === 'en') return { source_lang: 'en', en: source, sv: (await call(source, 'sv', 'en')).text };
    const en = first.detected === 'sv' || !first.detected ? first.text : (await call(source, 'en', 'sv')).text;
    return { source_lang: 'sv', sv: source, en };
  }

  // All texts that should have a translation
  const WANTED = `
    SELECT 'item' AS kind, id AS ref, 'name' AS field, name AS source, place_id AS place_id, NULL AS round_id FROM menu_items
    UNION ALL SELECT 'option', id, 'name', name, place_id, NULL FROM place_options
    UNION ALL SELECT 'size', id, 'name', name, place_id, NULL FROM place_sizes
    UNION ALL SELECT 'place', id, 'note', note, id, NULL FROM places WHERE note != ''
    UNION ALL SELECT 'round', id, 'name', name, NULL, id FROM rounds WHERE name != ''
    UNION ALL SELECT 'round', id, 'shared_label', shared_label, NULL, id FROM rounds WHERE shared_label != ''`;
  const wanted = (scope = {}) => db.prepare(`SELECT * FROM (${WANTED})`).all().filter((w) =>
    (scope.roundId ? w.round_id === scope.roundId : true) && (scope.placeId ? w.place_id === scope.placeId : true));

  const getRow = (kind, ref, field) => db.prepare('SELECT * FROM translations WHERE kind = ? AND ref = ? AND field = ?').get(kind, ref, field);
  const complete = (row, source) => Boolean(row && row.source === source && row.sv !== null && row.en !== null);

  // A row for the current source text. A changed text starts over; the same text elsewhere
  // (e.g. a re-imported menu) is reused, including manual corrections.
  function ensureRow(w) {
    let row = getRow(w.kind, w.ref, w.field);
    if (row && row.source === w.source) return row;
    const twin = db.prepare('SELECT * FROM translations WHERE kind = ? AND field = ? AND source = ? AND sv IS NOT NULL AND en IS NOT NULL ORDER BY manual_sv + manual_en DESC LIMIT 1')
      .get(w.kind, w.field, w.source);
    db.prepare('INSERT OR REPLACE INTO translations (kind, ref, field, source, source_lang, sv, en, manual_sv, manual_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(w.kind, w.ref, w.field, w.source, twin?.source_lang ?? null, twin?.sv ?? null, twin?.en ?? null, twin?.manual_sv ?? 0, twin?.manual_en ?? 0);
    return getRow(w.kind, w.ref, w.field);
  }

  // Texts that are gone (deleted rounds, dishes, places)
  function cleanup() {
    db.prepare(`DELETE FROM translations WHERE NOT EXISTS (SELECT 1 FROM (${WANTED}) w
      WHERE w.kind = translations.kind AND w.ref = translations.ref AND w.field = translations.field)`).run();
  }

  async function run(scope) {
    let done = 0, failed = 0, streak = 0;
    const list = wanted(scope).map((w) => ({ w, row: ensureRow(w) }));
    cleanup();
    for (const { w, row } of list) {
      if (complete(row, w.source)) continue;
      if (streak >= 3) { failed += 1; continue; } // service is down: don't wait for every text
      try {
        const t = await both(w.source);
        // never overwrite a manual correction; skip if the text changed meanwhile
        db.prepare(`UPDATE translations SET source_lang = ?, sv = CASE WHEN manual_sv = 1 THEN sv ELSE ? END, en = CASE WHEN manual_en = 1 THEN en ELSE ? END
          WHERE kind = ? AND ref = ? AND field = ? AND source = ?`).run(t.source_lang, t.sv, t.en, w.kind, w.ref, w.field, w.source);
        done += 1; streak = 0; lastError = '';
      } catch (e) {
        failed += 1; streak += 1;
        lastError = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: ${e.name === 'TimeoutError' ? 'timeout' : e.cause?.code || e.message}`;
        console.error('Översättning:', lastError);
      }
    }
    return { done, failed };
  }

  // One run at a time. Called after every save; returns a promise for those who want to wait.
  let queue = Promise.resolve();
  function sync(scope) {
    if (!on) return Promise.resolve({ done: 0, failed: 0 });
    queue = queue.then(() => run(scope)).catch((e) => { console.error('Översättning:', e.message); return { done: 0, failed: 0 }; });
    return queue;
  }

  // The text a viewer should see. flags.auto is set when machine-translated text is actually shown.
  function pick(kind, ref, field, original, lang, flags) {
    if (!on || !original) return original;
    const row = getRow(kind, ref, field);
    if (!row || row.source !== original) return original;
    const l = lang === 'en' ? 'en' : 'sv';
    const text = row[l];
    if (!text) return original;
    if (flags && text !== original && !row[`manual_${l}`]) flags.auto = true;
    return text;
  }

  // Both languages of every text in a scope, for the correction forms
  function list(scope) {
    return wanted(scope).map((w) => {
      const row = getRow(w.kind, w.ref, w.field);
      const cur = row && row.source === w.source ? row : null;
      return { kind: w.kind, ref: w.ref, field: w.field, placeId: w.place_id, source: w.source, sv: cur?.sv ?? '', en: cur?.en ?? '',
        manualSv: Boolean(cur?.manual_sv), manualEn: Boolean(cur?.manual_en), missing: !complete(cur, w.source) };
    });
  }

  // Manual correction. An empty value goes back to the machine translation.
  function correct(w, lang, value) {
    if (!LANGS.includes(lang)) return false;
    ensureRow(w);
    if (value) {
      db.prepare(`UPDATE translations SET ${lang} = ?, manual_${lang} = 1 WHERE kind = ? AND ref = ? AND field = ?`).run(value, w.kind, w.ref, w.field);
    } else {
      db.prepare(`UPDATE translations SET ${lang} = NULL, manual_${lang} = 0 WHERE kind = ? AND ref = ? AND field = ?`).run(w.kind, w.ref, w.field);
    }
    return true;
  }

  // For texts that are not saved (the organiser's extra line in a mail): both languages, or the original on failure
  async function once(text) {
    if (!on || !text) return { sv: text, en: text };
    try { const t = await both(text); return { sv: t.sv, en: t.en }; } catch (e) { console.error('Översättning:', e.message); return { sv: text, en: text }; }
  }

  return { on, provider: on ? provider : '', sync, pick, list, wanted, correct, once, cleanup, lastError: () => lastError };
}

module.exports = { createTranslator };
