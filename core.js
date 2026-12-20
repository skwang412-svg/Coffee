/* Shot Coach core: seven-segment display reader, reading filters and the shot tracker.
   Plain functions with no browser APIs, so the same file runs in the app and in tests. */
(function (root) {
'use strict';

// ---------- seven-segment patterns, bits a b c d e f g (a = 64 ... g = 1) ----------
const PAT = [
  ['0', 0b1111110], ['1', 0b0110000], ['2', 0b1101101], ['3', 0b1111001], ['4', 0b0110011],
  ['5', 0b1011011], ['6', 0b1011111], ['6', 0b0011111], ['7', 0b1110000], ['7', 0b1110010],
  ['8', 0b1111111], ['9', 0b1111011], ['9', 0b1110011], ['-', 0b0000001]
];
const SEGS = [ // name, x0, x1, y0, y1 inside the digit cell, horizontal?
  ['a', .33, .67, .00, .22, 1], ['b', .68, 1.0, .18, .42, 0], ['c', .68, 1.0, .58, .82, 0],
  ['d', .33, .67, .78, 1.0, 1], ['e', .00, .32, .58, .82, 0], ['f', .00, .32, .18, .42, 0],
  ['g', .33, .67, .40, .60, 1]
];

function otsu(g) {
  const hist = new Uint32Array(256); for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = -1, th = 128; const n = g.length;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, b = wB * wF * (mB - mF) * (mB - mF);
    if (b > best) { best = b; th = i; }
  }
  return th;
}
function pct(g, p) {
  const hist = new Uint32Array(256); for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let acc = 0; const lim = g.length * p; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= lim) return i; }
  return 255;
}

// Resize a grayscale image (box filter) so its height is H.
function resize(g, w, h, H) {
  if (h === H) return { g, w, h };
  const s = h / H, W = Math.max(8, Math.round(w / s)), out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.floor(y * s), y1 = Math.max(y0 + 1, Math.floor((y + 1) * s));
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor(x * w / W), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / W));
      let t = 0, c = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) for (let xx = x0; xx < x1 && xx < w; xx++) { t += g[yy * w + xx]; c++; }
      out[y * W + x] = c ? t / c : 0;
    }
  }
  return { g: out, w: W, h: H };
}

// Foreground = the lit (or dark) digit strokes. Local mean threshold so glare across the display doesn't break it.
function binarize(g, w, h, style) {
  const T = otsu(g);
  let lit;
  if (style === 'lit') lit = true; else if (style === 'dark') lit = false;
  else { let bright = 0; for (let i = 0; i < g.length; i++) if (g[i] > T) bright++; lit = bright < g.length / 2; }
  const lo = pct(g, .02), hi = pct(g, .98), C = Math.max(10, (hi - lo) * .35);
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
  const r = Math.max(6, Math.round(h * .4)), bin = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(w, x + r + 1);
      const m = (I[yb * (w + 1) + xb] - I[ya * (w + 1) + xb] - I[yb * (w + 1) + xa] + I[ya * (w + 1) + xa]) / ((yb - ya) * (xb - xa));
      const v = g[y * w + x];
      bin[y * w + x] = lit ? (v > m + C && v > T - C * .5 ? 1 : 0) : (v < m - C && v < T + C * .5 ? 1 : 0);
    }
  }
  return { bin, lit };
}

function shear(bin, w, h, s) {
  if (!s) return { bin, w };
  const off = Math.ceil(Math.abs(s) * h), W = w + off, out = new Uint8Array(W * h);
  for (let y = 0; y < h; y++) {
    const dx = Math.round(s * (y - h)) + (s > 0 ? off : 0);
    for (let x = 0; x < w; x++) if (bin[y * w + x]) { const xx = x + dx; if (xx >= 0 && xx < W) out[y * W + xx] = 1; }
  }
  return { bin: out, w: W };
}

// Italic digits: pick the shear that gives the sharpest vertical strokes (most empty columns plus tallest column runs).
function bestSkew(bin, w, h) {
  let best = 0, bestScore = -1;
  for (let k = -8; k <= 8; k++) {
    const s = k * .04, r = shear(bin, w, h, s); let peak = 0, ink = 0;
    for (let x = 0; x < r.w; x++) { let c = 0; for (let y = 0; y < h; y++) c += r.bin[y * r.w + x]; peak += c * c; ink += c; }
    const score = peak / Math.max(1, ink) * (1 - Math.abs(k) * .004);
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return best;
}

function components(bin, w, h) {
  const lab = new Int32Array(w * h), out = [], st = [];
  let id = 0;
  for (let i = 0; i < w * h; i++) {
    if (!bin[i] || lab[i]) continue;
    id++; let x0 = w, x1 = -1, y0 = h, y1 = -1, area = 0; st.push(i); lab[i] = id;
    while (st.length) {
      const p = st.pop(), x = p % w, y = (p - x) / w; area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx; if (bin[q] && !lab[q]) { lab[q] = id; st.push(q); }
      }
    }
    out.push({ x0, x1, y0, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, area });
  }
  return out;
}

function groupByX(comps, tol) {
  const s = comps.slice().sort((a, b) => a.x0 - b.x0), groups = [];
  for (const c of s) {
    const g = groups[groups.length - 1];
    if (g && c.x0 <= g.x1 + tol) { g.x1 = Math.max(g.x1, c.x1); g.y0 = Math.min(g.y0, c.y0); g.y1 = Math.max(g.y1, c.y1); g.parts.push(c); }
    else groups.push({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, parts: [c] });
  }
  groups.forEach(g => { g.w = g.x1 - g.x0 + 1; g.h = g.y1 - g.y0 + 1; });
  return groups;
}

function segScore(bin, W, cx, cy, cw, ch, seg) {
  const [, rx0, rx1, ry0, ry1, horiz] = seg;
  const xa = Math.round(cx + rx0 * cw), xb = Math.round(cx + rx1 * cw), ya = Math.round(cy + ry0 * ch), yb = Math.round(cy + ry1 * ch);
  let hit = 0, n = 0;
  if (horiz) { // share of columns crossing a horizontal bar
    for (let x = xa; x < xb; x++) { n++; for (let y = ya; y < yb; y++) if (bin[y * W + x]) { hit++; break; } }
  } else { // share of rows crossing a vertical bar
    for (let y = ya; y < yb; y++) { n++; for (let x = xa; x < xb; x++) if (bin[y * W + x]) { hit++; break; } }
  }
  return n ? hit / n : 0;
}

function decode(scores) {
  let bits = 0, margin = 1;
  scores.forEach((s, i) => { const th = SEGS[i][5] ? .58 : .5; if (s >= th) bits |= 1 << (6 - i); margin = Math.min(margin, Math.abs(s - th) * 2); });
  let best = null, bestD = 9;
  for (const [ch, p] of PAT) { let d = 0, x = bits ^ p; while (x) { d += x & 1; x >>= 1; } if (d < bestD) { bestD = d; best = ch; } }
  if (bestD === 0) return { ch: best, conf: .5 + margin * .5 };
  if (bestD === 1) return { ch: best, conf: .25 + margin * .2 };
  return { ch: '?', conf: 0 };
}

/* Read a seven-segment number from a grayscale crop.
   opts.style: 'auto' | 'lit' (glowing digits on dark) | 'dark' (dark digits on light LCD)
   opts.skew: number or 'auto' */
function readOnce(r, H, opts) {
  const { bin: b0, lit } = binarize(r.g, r.w, H, opts.style || 'auto');
  const skew = typeof opts.skew === 'number' ? opts.skew : bestSkew(b0, r.w, H);
  const { bin, w: W } = shear(b0, r.w, H, skew);
  const minArea = H * H * .004;
  let comps = components(bin, W, H).filter(c => c.area >= minArea && !(c.h > H * .95 && c.w > H * 1.5));
  if (!comps.length) return { text: '', value: null, conf: 0, lit, skew, bin, w: W, h: H };
  // Digit height from the tallest group of overlapping pieces.
  let groups = groupByX(comps, H * .02);
  const Hd = Math.max(...groups.map(g => g.h));
  if (Hd < H * .25) return { text: '', value: null, conf: 0, lit, skew, bin, w: W, h: H };
  groups = groupByX(comps, Hd * .06);
  const tall = groups.filter(g => g.h >= Hd * .62);
  if (!tall.length) return { text: '', value: null, conf: 0, lit, skew, bin, w: W, h: H };
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
  const top = med(tall.map(g => g.y0)), bot = med(tall.map(g => g.y1)), ch = bot - top + 1;
  // Find digits from the upper 70% of the band only, so decimal points (which sit on the baseline)
  // can't glue two digits together or widen a digit.
  // Small round blobs are decimal points or colon dots: take them out before finding digits.
  const isDot = c => c.w < ch * .26 && c.h < ch * .26 && c.w < c.h * 2.5 && c.h < c.w * 2.5;
  const dotItems = [];
  for (const c of comps) if (isDot(c)) {
    const cy = (c.y0 + c.y1) / 2;
    if (c.y1 >= top + ch * .78 && c.y0 <= bot + ch * .1) dotItems.push({ x: (c.x0 + c.x1) / 2, ch: '.' });
    else if (cy > top + ch * .15 && cy < top + ch * .85 && comps.some(o => o !== c && isDot(o) && Math.abs((o.x0 + o.x1) / 2 - (c.x0 + c.x1) / 2) < ch * .15 && Math.abs((o.y0 + o.y1) / 2 - cy) > ch * .2)) dotItems.push({ x: (c.x0 + c.x1) / 2, ch: ':' });
    else continue;
    for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) bin[y * W + x] = 0;
  }
  const upTo = Math.round(top + ch * .7), runs = [];
  let inRun = false, rs = 0, lastInk = -99;
  for (let x = 0; x <= W; x++) {
    let ink = false;
    if (x < W) for (let y = top; y <= upTo; y++) if (bin[y * W + x]) { ink = true; break; }
    if (ink) { if (!inRun) { if (runs.length && x - lastInk <= Math.max(1, ch * .05)) { rs = runs.pop()[0]; } else rs = x; inRun = true; } lastInk = x; }
    else if (inRun) { runs.push([rs, x - 1]); inRun = false; }
  }
  const digits = [], colon = [];
  for (const [x0, x1] of runs) {
    let y0 = H, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = x0; x <= x1; x++) if (bin[y * W + x]) { if (y < y0) y0 = y; if (y > y1) y1 = y; break; }
    const hh = y1 - y0 + 1;
    if (hh >= ch * .6) digits.push({ x0, x1, w: x1 - x0 + 1 });
    else if (x1 - x0 < ch * .3) colon.push({ x: (x0 + x1) / 2 });
  }
  if (!digits.length) return { text: '', value: null, conf: 0, lit, skew, bin, w: W, h: H };
  const sane = digits.filter(g => g.w < ch * .8);
  const cw = Math.max(ch * .48, sane.length ? Math.max(...sane.map(g => g.w)) : 0);
  const items = [];
  let conf = 1;
  // Two digits that touch (small gap on the display) come out as one wide blob: cut it into equal parts.
  for (let i = digits.length - 1; i >= 0; i--) {
    const g = digits[i], n = Math.round(g.w / (cw * 1.12));
    if (g.w > cw * 1.6 && n >= 2) {
      const part = g.w / n, pieces = [];
      for (let k = 0; k < n; k++) { const a = Math.round(g.x0 + k * part), b = Math.round(g.x0 + (k + 1) * part) - 1; pieces.push({ x0: a, x1: b, w: b - a + 1 }); }
      digits.splice(i, 1, ...pieces);
    }
  }
  for (const g of digits) {
    let x0 = g.x0, w0 = g.w;
    if (g.w < cw * .95) { x0 = g.x1 - cw + 1; w0 = cw; } // 1, 3 and 7 have no left-hand segments
    x0 = Math.max(0, x0); w0 = Math.min(w0, W - x0);
    const scores = SEGS.map(s => segScore(bin, W, x0, top, w0, ch, s));
    const d = decode(scores);
    items.push({ x: (g.x0 + g.x1) / 2, x0: g.x0, x1: g.x1, ch: d.ch, scores });
  }
  // Decimal point: ink on the baseline in a gap between digits.
  const covered = new Uint8Array(W);
  for (const g of digits) {
    const a0 = g.w < cw * .6 ? Math.max(0, g.x1 - cw * .6) : g.x0;
    for (let x = Math.max(0, a0 - 1); x <= Math.min(W - 1, g.x1 + 1); x++) covered[x] = 1;
  }
  let ds = -1;
  for (let x = 0; x <= W; x++) { // a decimal point that blur glued to a neighbour: baseline-only ink in a gap
    let ink = false, above = false;
    if (x < W && !covered[x]) {
      for (let y = Math.round(top + ch * .74); y <= Math.min(H - 1, bot + 2); y++) if (bin[y * W + x]) { ink = true; break; }
      for (let y = Math.max(0, top - 2); y < Math.round(top + ch * .62); y++) if (bin[y * W + x]) { above = true; break; }
    }
    if (ink && !above && ds < 0) ds = x;
    if (!(ink && !above) && ds >= 0) {
      const xm = (ds + x - 1) / 2;
      if (x - ds >= ch * .05 && x - ds <= ch * .3 && !dotItems.some(d => Math.abs(d.x - xm) < cw * .4)) dotItems.push({ x: xm, ch: '.' });
      ds = -1;
    }
  }
  colon.forEach(c => dotItems.push({ x: c.x, ch: ':' }));
  items.sort((a, b) => a.x - b.x);
  const first = items[0].x, last = items[items.length - 1].x;
  dotItems.filter(d => d.x > first && d.x < last).forEach(d => items.push(d));
  items.sort((a, b) => a.x - b.x);
  // Unit letters or icons next to the number ("g", "s", a cup symbol) don't decode: drop them from the ends.
  // Only when set apart by a clear gap, so a digit that is merely hard to read is never dropped.
  const apart = (a, b) => a && b && a.x0 != null && b.x1 != null && a.x0 - b.x1 > cw * .45;
  for (;;) {
    const n = items.length, last = items[n - 1];
    if (!n) break;
    if (/[.:-]/.test(last.ch) || (last.ch === '?' && n > 1 && apart(last, items.filter(i => i.x1 != null && i !== last).pop()))) { items.pop(); continue; }
    break;
  }
  while (items.length && (/[.:]/.test(items[0].ch) || (items[0].ch === '?' && items.length > 1 && apart(items.find(i => i.x0 != null && i !== items[0]), items[0])))) items.shift();
  items.forEach(i => { if (i.scores) conf = Math.min(conf, decode(i.scores).conf); });
  if (!items.length) conf = 0;
  let text = items.map(i => i.ch).join('').replace(/:+/g, ':').replace(/\.+/g, '.').replace(/[.:](?=[.:])/g, '');
  let value = null;
  if (!/[?]/.test(text) && /\d/.test(text)) {
    const t = text.replace(/^-+/, '');
    if (t.includes(':')) { const [m, s] = t.split(':'); if (/^\d+$/.test(m) && /^\d+(\.\d+)?$/.test(s)) value = +m * 60 + parseFloat(s); }
    else if (/^\d+(\.\d+)?$/.test(t)) value = parseFloat(t);
    if (value != null && text.startsWith('-') && !t.includes(':')) value = -value;
  }
  if (value == null) conf = 0;
  return { text, value, conf, lit, skew, bin, w: W, h: H, items, cw, top, ch };
}

/* Read a seven-segment number from a grayscale crop. Tries a few ways (slant, light or dark digits)
   and keeps the most confident valid reading. */
function readDisplay(gray, w, h, opts) {
  opts = opts || {};
  const H = 64, r = resize(gray, w, h, H);
  const tries = [opts];
  if (typeof opts.skew !== 'number') tries.push(Object.assign({}, opts, { skew: 0 }));
  let best = null;
  for (const o of tries) {
    const res = readOnce(r, H, o);
    if (!best || (res.value != null && (best.value == null || res.conf > best.conf))) best = res;
    if (best.value != null && best.conf >= .6) return best;
  }
  if ((opts.style || 'auto') === 'auto') {
    for (const st of ['lit', 'dark']) {
      if (best.value != null && best.lit === (st === 'lit')) continue;
      const res = readOnce(r, H, Object.assign({}, opts, { style: st }));
      if (res.value != null && (best.value == null || res.conf > best.conf)) best = res;
    }
  }
  return best;
}

// ---------- filters that turn noisy reads into trustworthy numbers ----------
class TimerFilter {
  constructor() { this.reset(); }
  reset() { this.val = null; this.changed = 0; this.cand = null; this.candN = 0; }
  push(r, now) {
    if (r == null || !isFinite(r) || r < 0 || r > 600) {
      // Display went blank (machine idle) for a few seconds: forget the old number.
      if (this.val != null && now - (this.seen || 0) > 3000) { this.val = null; this.cand = null; this.candN = 0; }
      return this.val;
    }
    this.seen = now;
    if (this.val === r) { this.cand = null; this.candN = 0; return this.val; }
    const el = (now - this.changed) / 1000;
    const step = this.val != null && r > this.val && r - this.val <= Math.min(el + 1.5, 3);
    const reset = this.val != null && r < this.val && r <= 2;
    const quick = this.val != null && Math.abs(r - (this.val + 1)) < .01 && el > .5 && el < 1.9;
    if (this.val == null || step || reset) {
      if (quick) { this.val = r; this.changed = now; this.cand = null; this.candN = 0; return this.val; }
      if (this.cand === r) this.candN++; else { this.cand = r; this.candN = 1; }
      if (this.candN >= 2) { this.val = r; this.changed = now; this.cand = null; this.candN = 0; }
    } else {
      // Implausible jump. Only take it if it repeats many times (timer really was reset/changed).
      if (this.cand === r) this.candN++; else { this.cand = r; this.candN = 1; }
      if (this.candN >= 6) { this.val = r; this.changed = now; this.cand = null; this.candN = 0; }
    }
    return this.val;
  }
  running(now) { return this.val != null && this.val > 0 && (now - this.changed) < 1800; }
  stoppedFor(now) { return this.val == null ? 0 : (now - this.changed) / 1000; }
  smooth(now) { return this.val == null ? null : this.val + (this.running(now) ? Math.min(.95, (now - this.changed) / 1000) : 0); }
}

class ScaleFilter {
  constructor() { this.reset(); }
  reset() { this.val = null; this.at = 0; this.raw = []; this.hist = []; this.moved = 0; this.anchor = null; this.cand = null; this.candN = 0; }
  push(r, now) {
    if (r == null || !isFinite(r) || r < -50 || r > 400) return this.val;
    this.raw.push(r); if (this.raw.length > 3) this.raw.shift();
    if (this.raw.length < 3) return this.val;
    const s = this.raw.slice().sort((a, b) => a - b), m = s[1];
    const dt = Math.max(.1, (now - this.at) / 1000);
    // Espresso only adds weight, at most a few grams a second.
    const plausible = this.val != null && m >= this.val - .6 && m <= this.val + 7 * dt + .8;
    // Anything else (cup lifted, scale zeroed, a first reading) has to hold steady for about a second.
    if (this.cand != null && Math.abs(m - this.cand) <= .6) this.candN++; else { this.cand = m; this.candN = 1; }
    if (plausible || this.candN >= (this.val == null ? 3 : 7)) {
      if (this.anchor == null || Math.abs(m - this.anchor) > .3) { this.moved = now; this.anchor = m; }
      this.val = m; this.at = now; this.candN = 0; this.cand = null;
      this.hist.push([now, m]); while (this.hist.length && now - this.hist[0][0] > 2500) this.hist.shift();
    }
    return this.val;
  }
  slope() { // grams per second over the last ~2 s
    const h = this.hist; if (h.length < 3) return 0;
    const t0 = h[0][0]; let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [t, v] of h) { const x = (t - t0) / 1000; n++; sx += x; sy += v; sxx += x * x; sxy += x * v; }
    const d = n * sxx - sx * sx; return d > 1e-6 ? (n * sxy - sx * sy) / d : 0;
  }
  stableFor(now) { return this.val == null ? 0 : (now - this.moved) / 1000; }
}

/* Shot tracker. Feed it readings; it starts, alerts and finishes the shot by itself.
   cfg: { useTimer, useScale, target, flow, afterDrip, drip } */
class ShotTracker {
  constructor(cfg) { this.cfg = cfg; this.timer = new TimerFilter(); this.scale = new ScaleFilter(); this.state = 'idle'; this.armed = false; this.events = []; }
  emit(type, data) { this.events.push(Object.assign({ type }, data || {})); }
  take() { const e = this.events; this.events = []; return e; }
  flow() { const s = this.scale.slope(); return s > .4 ? s : (this.cfg.flow || 2.4); }
  leadGrams() { const f = this.flow(); return (this.cfg.afterDrip != null ? this.cfg.afterDrip : f * .7) + f * .3; }
  time(now) {
    if (this.cfg.useTimer && this.timer.val != null && this.state !== 'idle') return this.timer.smooth(now);
    return this.t0 ? (now - this.t0) / 1000 : 0;
  }
  weight(now) {
    if (this.cfg.useScale && this.scale.val != null) return Math.max(0, this.scale.val - (this.zero || 0));
    const t = this.time(now), d = this.cfg.drip || 5; return Math.max(0, (t - d) * (this.cfg.flow || 2.4));
  }
  start(now, why) {
    this.state = 'brew'; this.alerted = false; this.armed = false; this.wAtStop = null; this.endAt = null; this.dripT = null; this.liveTarget = this.cfg.target;
    const tv = this.cfg.useTimer ? this.timer.val : null;
    this.t0 = now - (tv != null && tv > 0 ? tv * 1000 : (why === 'scale' ? (this.cfg.drip || 5) * 1000 : 0));
    this.zero = 0;
    this.emit('start', { why });
  }
  stop(now, why) { // shot finished (pump off); now wait for the drips to settle
    if (this.state !== 'brew') return;
    this.state = 'settle'; this.stopT = this.time(now); this.wAtStop = this.weight(now); this.endAt = now;
    if (why === 'scale') this.stopT = Math.max(0, this.stopT - this.scale.stableFor(now)); // flow stopped a few seconds ago
    this.emit('stopped', { why, time: this.stopT, weight: this.wAtStop });
  }
  finish(now, why) {
    const w = this.weight(now);
    const out = { why, stopWhy: this.stopWhy, time: +this.stopT.toFixed(1), yield: +w.toFixed(1), afterDrip: this.stopWhy === 'timer' ? +(w - this.wAtStop).toFixed(1) : null, alerted: this.alerted,
      dripT: this.dripT != null ? +this.dripT.toFixed(1) : null, target: this.liveTarget != null ? +this.liveTarget.toFixed(1) : null };
    this.state = 'done'; this.emit('done', out);
  }
  feed(now, tr, sr) {
    if (this.cfg.useTimer) this.timer.push(tr, now);
    if (this.cfg.useScale) this.scale.push(sr, now);
    const tv = this.timer.val, sv = this.scale.val;
    if (this.state === 'idle' || this.state === 'done') {
      const timerReady = !this.cfg.useTimer || tv == null || tv <= 1;
      const scaleReady = !this.cfg.useScale || (sv != null && Math.abs(sv) < 1);
      if (timerReady && scaleReady) { if (!this.armed) this.emit('armed'); this.armed = true; if (this.state === 'done') this.state = 'idle'; }
      if (this.armed && this.state === 'idle') {
        if (this.cfg.useTimer && tv != null && tv >= 1 && tv <= 8 && this.timer.running(now)) this.start(now, 'timer');
        else if (this.cfg.useScale && sv != null && sv >= 1.5 && this.scale.slope() > .3) this.start(now, 'scale');
      }
      return;
    }
    const t = this.time(now), w = this.weight(now);
    if (this.state === 'brew') {
      if (this.dripT == null && w >= .5) this.dripT = t;
      const f = this.flow();
      this.liveTarget = this.cfg.targetFn ? this.cfg.targetFn(t, w, f, this.dripT) : this.cfg.target;
      if (!this.alerted && w > 3 && w + this.leadGrams() >= this.liveTarget) { this.alerted = true; this.alertW = w; this.emit('alert', { time: t, weight: w, target: this.liveTarget }); }
      if (this.cfg.useTimer && tv != null && tv > 3 && this.timer.stoppedFor(now) > 2.2) { this.stopWhy = 'timer'; this.stop(now, 'timer'); }
      else if (this.cfg.useTimer && tv != null && tv <= 1 && t > 5) { this.stopWhy = 'timer'; this.stop(now, 'timer'); } // timer reset to 0
      else if (this.cfg.useScale && w > 5 && t > 8 && this.scale.stableFor(now) > 3) { this.stopWhy = 'scale'; this.stop(now, 'scale'); }
      else if (t > 120) { this.stopWhy = 'limit'; this.stop(now, 'limit'); }
      return;
    }
    if (this.state === 'settle') {
      const waited = (now - this.endAt) / 1000;
      if (!this.cfg.useScale || (this.scale.stableFor(now) > 2.5 && waited > 1.5) || waited > 10) this.finish(now, 'settled');
    }
  }
}

const api = { readDisplay, TimerFilter, ScaleFilter, ShotTracker, otsu, resize };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ShotCore = api;
})(typeof self !== 'undefined' ? self : this);
