// Renders an order's photo as a polaroid image for the payment mail (mail clients can't do CSS filters).
// Same film look (order nr % 8) and the same handwriting (by name) as the note on the order page.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const woffToSfnt = require('./woff2ttf');

const FONT_SRC = path.join(__dirname, '..', 'node_modules', '@fontsource');
const FONT_DIR = path.join(os.tmpdir(), 'sammat-fonts');
// [family, package, name weight, text weight, size factor] – mirrors .hand0–3 in style.css
const HANDS = [
  ['Caveat', 'caveat', 700, 400, 1.32],
  ['Kalam', 'kalam', 700, 400, 1],
  ['Patrick Hand', 'patrick-hand', 400, 400, 1.12],
  ['Architects Daughter', 'architects-daughter', 400, 400, 0.98]
];
const fontCache = new Map();
function fontFile(pkg, weight) {
  const key = `${pkg}-${weight}`;
  if (fontCache.has(key)) return fontCache.get(key);
  fs.mkdirSync(FONT_DIR, { recursive: true });
  const out = path.join(FONT_DIR, `${key}.ttf`);
  if (!fs.existsSync(out)) {
    const woff = fs.readFileSync(path.join(FONT_SRC, pkg, 'files', `${pkg}-latin-${weight}-normal.woff`));
    fs.writeFileSync(out, woffToSfnt(woff));
  }
  fontCache.set(key, out);
  return out;
}

const handOf = (name) => {
  let h = 0;
  for (const ch of String(name).trim().toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 4;
};
const escXml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

const S = 432; // photo size
const sepia = (a) => {
  const m = [[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]];
  return m.map((row, i) => row.map((v, j) => (1 - a) * (i === j ? 1 : 0) + a * v));
};
const GRAY = [[0.299, 0.587, 0.114], [0.299, 0.587, 0.114], [0.299, 0.587, 0.114]];
const svg = (body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs>${body.defs || ''}</defs>${body.shapes}</svg>`);
const vignette = (op, color = '0,0,0', inner = 0.5) => svg({
  defs: `<radialGradient id="v" cx="50%" cy="50%" r="72%"><stop offset="${inner}" stop-color="rgb(${color})" stop-opacity="0"/><stop offset="1" stop-color="rgb(${color})" stop-opacity="${op}"/></radialGradient>`,
  shapes: '<rect width="100%" height="100%" fill="url(#v)"/>'
});
const wash = (rgba) => svg({ shapes: `<rect width="100%" height="100%" fill="rgba(${rgba})"/>` });
const leak = (cx, cy, rgba, r = '45%') => svg({
  defs: `<radialGradient id="l" cx="${cx}" cy="${cy}" r="${r}"><stop offset="0" stop-color="rgb(${rgba.slice(0, 3).join(',')})" stop-opacity="${rgba[3]}"/><stop offset="1" stop-color="rgb(${rgba.slice(0, 3).join(',')})" stop-opacity="0"/></radialGradient>`,
  shapes: '<rect width="100%" height="100%" fill="url(#l)"/>'
});
const scratches = svg({ shapes: `<g stroke="white" stroke-opacity=".5" fill="none"><path d="M60 0 L66 ${S}" stroke-width="1.2"/><path d="M260 0 Q255 200 270 ${S}" stroke-width=".8"/><path d="M360 40 L364 260" stroke-width="1"/><path d="M20 300 Q150 285 240 320" stroke-width=".7"/></g><g fill="white" fill-opacity=".7"><circle cx="40" cy="70" r="2"/><circle cx="200" cy="40" r="1.4"/><circle cx="310" cy="150" r="2.4"/><circle cx="130" cy="240" r="1.5"/><circle cx="260" cy="300" r="1.8"/></g>` });
const letterbox = svg({ shapes: `<rect width="${S}" height="${Math.round(S * 0.09)}" fill="#000"/><rect y="${Math.round(S * 0.91)}" width="${S}" height="${Math.round(S * 0.09)}" fill="#000"/>` });

// Each look: colour operations on the photo, then overlays [svg, blend]
const LOOKS = [
  { sepia: 0.28, mod: { saturation: 0.78, brightness: 1.04, hue: -6 }, contrast: 1.08, frame: '#fbf8ef',
    over: [[leak('18%', '12%', [255, 196, 120, 0.4]), 'screen'], [vignette(0.45, '40,20,0', 0.52), 'multiply']] },
  { sepia: 0.6, mod: { saturation: 0.55, brightness: 1.02 }, contrast: 1.12, frame: '#f3ead6',
    over: [[wash('255,215,150,.2'), 'soft-light'], [vignette(0.6, '50,25,0', 0.45), 'multiply'], [scratches, 'screen']] },
  { mod: { saturation: 1.25, brightness: 1.05, hue: 8 }, contrast: 1.15, frame: '#fbf8ef',
    over: [[wash('80,200,220,.12'), 'soft-light'], [leak('85%', '85%', [255, 90, 140, 0.3], '50%'), 'screen'], [vignette(0.45, '0,30,50', 0.55), 'multiply']] },
  { gray: true, contrast: 1.25, mod: { brightness: 1.05 }, frame: '#fbf8ef', grain: 0.22,
    over: [[vignette(0.5, '0,0,0', 0.5), 'multiply']] },
  { mod: { saturation: 0.7, brightness: 1.1, hue: -18 }, contrast: 0.92, frame: '#f7f1e1',
    over: [[wash('40,110,70,.22'), 'soft-light'], [vignette(0.35, '20,40,20', 0.6), 'multiply']] },
  { mod: { saturation: 1.5, brightness: 0.98 }, contrast: 1.3, frame: '#f7f1e1',
    over: [[leak('0%', '50%', [255, 110, 30, 0.55], '40%'), 'screen'], [vignette(0.7, '0,0,0', 0.35), 'multiply']] },
  { mod: { saturation: 0.6, brightness: 1.12 }, contrast: 0.85, blur: 0.6, frame: '#eef0f2',
    over: [[wash('150,175,210,.25'), 'screen']] },
  { sepia: 0.15, mod: { saturation: 1.1 }, contrast: 1.2, frame: '#fbf8ef',
    over: [[wash('0,120,140,.18'), 'soft-light'], [leak('100%', '100%', [255, 140, 40, 0.3], '70%'), 'screen'], [scratches, 'screen'], [letterbox, 'over']] }
];

async function photoWithLook(file, look) {
  let p = sharp(file).rotate().resize(S, S, { fit: 'cover' }).removeAlpha();
  if (look.gray) p = p.recomb(GRAY);
  else if (look.sepia) p = p.recomb(sepia(look.sepia));
  if (look.mod) p = p.modulate(look.mod);
  if (look.contrast) p = p.linear(look.contrast, 128 * (1 - look.contrast));
  if (look.blur) p = p.blur(look.blur);
  const base = await p.toBuffer();
  const noise = await sharp({ create: { width: S, height: S, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } })
    .ensureAlpha(look.grain || 0.1).png().toBuffer();
  return sharp(base).composite([...look.over.map(([input, blend]) => ({ input, blend })), { input: noise, blend: 'overlay' }]).toBuffer();
}

async function text(str, family, pkg, weight, sizePx, width, align) {
  const { data, info } = await sharp({
    text: { text: `<span foreground="#2b2b2b">${escXml(str)}</span>`, font: `${family} ${weight >= 700 ? 'Bold ' : ''}${sizePx}`,
      fontfile: fontFile(pkg, weight), rgba: true, dpi: 72, align, ...(width ? { width, wrap: 'word' } : {}) }
  }).png().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

// Hagaki postcard, 100 × 148 mm at 300 dpi = 1181 × 1748 px, portrait: a polaroid-style card ready to print.
// Caption in the person's handwriting: "date – name" and, under it, the dish only.
const HAGAKI = { w: 1181, h: 1748, dpi: 300 };
async function renderPolaroid({ file, nr, name, dish, date }) {
  try {
    const look = LOOKS[nr % 8];
    const [family, pkg, wName, wText, k] = HANDS[handOf(name)];
    const side = 78; // ~6.6 mm white border
    const P = HAGAKI.w - 2 * side; // photo is square, full width inside the border
    const photo = await sharp(await photoWithLook(file, look)).resize(P, P).toBuffer();
    const capTop = side + P;
    const capH = HAGAKI.h - capTop;
    // One line each: shrink the font until it fits the card's width
    const fit = async (str, weight, size) => {
      let img = await text(str, family, pkg, weight, size, undefined, 'centre');
      if (img.w > P) img = await text(str, family, pkg, weight, Math.floor(size * P / img.w * 0.97), undefined, 'centre');
      return img;
    };
    // Layout follows the name: short ones get "date – name" on one line, longer ones get
    // date / name (bold, biggest) / dish on three lines. The dish is always on its own line.
    const oneLine = await text(`${date} – ${name}`, family, pkg, wName, Math.round(100 * k), undefined, 'centre');
    const lines = oneLine.w <= P
      ? [oneLine, await fit(dish, wText, Math.round(80 * k))]
      : [await fit(date, wText, Math.round(60 * k)), await fit(name, wName, Math.round(118 * k)), await fit(dish, wText, Math.round(78 * k))];
    const gap = lines.length === 2 ? 26 : 14;
    const block = lines.reduce((h, l) => h + l.h, 0) + gap * (lines.length - 1);
    let y = capTop + Math.max(30, Math.round((capH - block) / 2) - 30);
    // Hands without a bold weight get a faux-bold name: the same text drawn twice, 2 px apart
    const nameLine = lines.length === 2 ? lines[0] : lines[1];
    const placed = lines.flatMap((l) => {
      const o = { input: l.data, top: y, left: Math.round((HAGAKI.w - l.w) / 2) };
      y += l.h + gap;
      return l === nameLine && wName < 700 ? [o, { ...o, left: o.left + 2 }] : [o];
    });
    return await sharp({ create: { width: HAGAKI.w, height: HAGAKI.h, channels: 3, background: look.frame } })
      .composite([
        { input: photo, top: side, left: side },
        ...placed
      ])
      .withMetadata({ density: HAGAKI.dpi })
      .jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  } catch (e) {
    console.error('Polaroid:', e.message);
    return null;
  }
}

// "No keepsake" post-it for people who added no photo (v2.11.0): a small picture for the mail, not a postcard.
// Same note colour (nr % 5) and handwriting (name hash) as on the order page, stuck on with brown packing tape.
const NOTE_COLORS = ['#ffd32a', '#ff8a8a', '#7bed9f', '#a29bfe', '#ffb26b'];
async function renderNoPhoto({ nr, name, text: msg }) {
  try {
    const [family, pkg, , wText, k] = HANDS[handOf(name)];
    const N = 400; // note size
    const color = NOTE_COLORS[nr % 5];
    // Note with a faint shading towards the bottom (a little curl)
    const noteSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset=".75" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".10"/></linearGradient></defs>
      <rect width="${N}" height="${N}" fill="${color}"/><rect width="${N}" height="${N}" fill="url(#g)"/></svg>`);
    const words = await text(msg, family, pkg, wText, Math.round(34 * k), N - 70, 'centre');
    const scale = words.h > N - 90 ? (N - 90) / words.h : 1; // very long hands: shrink to fit
    const wordsImg = scale < 1 ? await sharp(words.data).resize(Math.round(words.w * scale)).toBuffer() : words.data;
    const ww = Math.round(words.w * scale), wh = Math.round(words.h * scale);
    const note = await sharp(noteSvg).composite([{ input: wordsImg, top: Math.round((N - wh) / 2) + 14, left: Math.round((N - ww) / 2) }]).png().toBuffer();
    const angle = (nr % 2 ? 1 : -1) * (2 + (nr % 3));
    const tilted = await sharp(note).rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer({ resolveWithObject: true });
    const tw = tilted.info.width, th = tilted.info.height;
    const shadow = await sharp(tilted.data).ensureAlpha().linear([0, 0, 0, 0.32], [0, 0, 0, 0]).blur(8).png().toBuffer();
    // Brown packing tape with torn ends and a few lengthwise streaks
    const TW = 230, TH = 62;
    const tape = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${TW}" height="${TH}">
      <polygon fill="rgb(182,132,72)" fill-opacity=".82" points="0,6 6,0 ${TW - 5},4 ${TW},0 ${TW - 6},14 ${TW},26 ${TW - 5},40 ${TW},52 ${TW - 4},${TH} 5,${TH - 3} 0,${TH} 4,46 0,34 6,22 0,12"/>
      <g stroke="#fff" stroke-opacity=".16" stroke-width="2"><line x1="8" y1="15" x2="${TW - 8}" y2="17"/><line x1="8" y1="35" x2="${TW - 8}" y2="33"/><line x1="8" y1="48" x2="${TW - 8}" y2="49"/></g>
    </svg>`)).rotate(-angle * 1.5 - 2, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer({ resolveWithObject: true });
    const W = tw + 60, H = th + 70;
    return await sharp({ create: { width: W, height: H, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
      .composite([
        { input: shadow, top: 40 + 8, left: 30 + 5 },
        { input: tilted.data, top: 40, left: 30 },
        { input: tape.data, top: Math.max(0, 40 - Math.round(tape.info.height / 2) + 6), left: Math.round((W - tape.info.width) / 2) }
      ]).flatten({ background: '#ffffff' }).png({ compressionLevel: 9, palette: true, quality: 90 }).toBuffer();
  } catch (e) {
    console.error('No-photo note:', e.message);
    return null;
  }
}

module.exports = { renderPolaroid, renderNoPhoto, handOf };
