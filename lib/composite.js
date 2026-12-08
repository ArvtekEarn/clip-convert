// Flatten a .clip layer tree into one RGBA image: folders (isolated or "Through"), opacity, layer masks, clipping,
// the CSP blend modes (W3C compositing formulas; "glow" variants approximated by their plain versions).
// Adjustment (filter) layers are not applied. 8-bit straight-alpha buffers, work limited to each layer's rect.

const sep = {
  0: (b, s) => s,
  1: (b, s) => Math.min(b, s),
  2: (b, s) => b * s,
  3: (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  4: (b, s) => Math.max(0, b + s - 1),
  5: (b, s) => Math.max(0, b - s),
  7: (b, s) => Math.max(b, s),
  8: (b, s) => b + s - b * s,
  9: (b, s) => (b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  11: (b, s) => Math.min(1, b + s),
  14: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  15: (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  16: (b, s) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  17: (b, s) => (s <= 0.5 ? (s <= 0 ? (b >= 1 ? 1 : 0) : 1 - Math.min(1, (1 - b) / (2 * s))) : s >= 1 ? (b <= 0 ? 0 : 1) : Math.min(1, b / (2 * (1 - s)))),
  18: (b, s) => Math.max(0, Math.min(1, b + 2 * s - 1)),
  19: (b, s) => (s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1)),
  20: (b, s) => (b + s >= 1 ? 1 : 0),
  21: (b, s) => Math.abs(b - s),
  22: (b, s) => b + s - 2 * b * s,
  36: (b, s) => (s <= 0 ? (b <= 0 ? 0 : 1) : Math.min(1, b / s)),
};
sep[10] = sep[9]; // glow dodge
sep[12] = sep[11]; // add (glow)

const lum = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;
function clipColor(c) {
  const l = lum(c[0], c[1], c[2]), n = Math.min(c[0], c[1], c[2]), x = Math.max(c[0], c[1], c[2]);
  if (n < 0) for (let i = 0; i < 3; i++) c[i] = l + ((c[i] - l) * l) / (l - n);
  if (x > 1) for (let i = 0; i < 3; i++) c[i] = l + ((c[i] - l) * (1 - l)) / (x - l);
  return c;
}
const setLum = (c, l) => { const d = l - lum(c[0], c[1], c[2]); return clipColor([c[0] + d, c[1] + d, c[2] + d]); };
const sat = (c) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
function setSat(c, s) {
  const idx = [0, 1, 2].sort((a, b) => c[a] - c[b]), o = [0, 0, 0];
  const [mn, md, mx] = idx;
  if (c[mx] > c[mn]) { o[md] = ((c[md] - c[mn]) * s) / (c[mx] - c[mn]); o[mx] = s; }
  return o;
}
const nonsep = {
  6: (b, s) => (lum(...s) < lum(...b) ? s : b),
  13: (b, s) => (lum(...s) > lum(...b) ? s : b),
  23: (b, s) => setLum(setSat(s, sat(b)), lum(...b)),
  24: (b, s) => setLum(setSat(b, sat(s)), lum(...b)),
  25: (b, s) => setLum(s, lum(...b)),
  26: (b, s) => setLum(b, lum(...s)),
};

/**
 * Blend src (RGBA over srect) onto dst (RGBA W×H) with mode, opacity, optional mask {data, rect, defaultColor} and
 * optional clip alpha {data (Uint8 W×H-sized region), rect}.
 */
export function blend(dst, W, src, srect, mode, opacity, mask, clip) {
  const sw = srect.x1 - srect.x0;
  const f = sep[mode], g = nonsep[mode];
  const cb = [0, 0, 0], cs = [0, 0, 0];
  for (let y = srect.y0; y < srect.y1; y++) {
    for (let x = srect.x0; x < srect.x1; x++) {
      const si = ((y - srect.y0) * sw + (x - srect.x0)) * 4;
      let a = src[si + 3];
      if (!a) continue;
      a = (a / 255) * opacity;
      if (mask) {
        const r = mask.rect;
        a *= (r && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1 ? mask.data[(y - r.y0) * (r.x1 - r.x0) + x - r.x0] : mask.defaultColor) / 255;
      }
      if (clip) {
        const r = clip.rect;
        a *= (r && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1 ? clip.data[(y - r.y0) * (r.x1 - r.x0) + x - r.x0] : 0) / 255;
      }
      if (a <= 0) continue;
      const di = (y * W + x) * 4, ab = dst[di + 3] / 255;
      const ao = a + ab - a * ab;
      if (mode === 0 || ab === 0) {
        const k1 = a / ao, k2 = (ab * (1 - a)) / ao;
        dst[di] = src[si] * k1 + dst[di] * k2 + 0.5;
        dst[di + 1] = src[si + 1] * k1 + dst[di + 1] * k2 + 0.5;
        dst[di + 2] = src[si + 2] * k1 + dst[di + 2] * k2 + 0.5;
        dst[di + 3] = ao * 255 + 0.5;
        continue;
      }
      for (let c = 0; c < 3; c++) { cb[c] = dst[di + c] / 255; cs[c] = src[si + c] / 255; }
      let mix;
      if (f) mix = [f(cb[0], cs[0]), f(cb[1], cs[1]), f(cb[2], cs[2])];
      else mix = (g || sep[0])(cb, cs);
      for (let c = 0; c < 3; c++) {
        const co = a * (1 - ab) * cs[c] + a * ab * mix[c] + (1 - a) * ab * cb[c];
        dst[di + c] = (co / ao) * 255 + 0.5;
      }
      dst[di + 3] = ao * 255 + 0.5;
    }
  }
}

/** Smallest {data, rect} holding the non-transparent pixels of a W×H RGBA buffer, or null. */
function crop(buf, W, H) {
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let y = 0; y < H; y++) {
    let a = -1, b = -1;
    for (let x = 0, p = y * W * 4 + 3; x < W; x++, p += 4) if (buf[p]) { if (a < 0) a = x; b = x; }
    if (a < 0) continue;
    if (y < y0) y0 = y; y1 = y + 1;
    if (a < x0) x0 = a; if (b + 1 > x1) x1 = b + 1;
  }
  if (x1 <= x0) return null;
  if (x0 === 0 && y0 === 0 && x1 === W && y1 === H) return { data: buf, rect: { x0, y0, x1, y1 } };
  const w = x1 - x0, data = new Uint8ClampedArray(w * (y1 - y0) * 4);
  for (let y = y0; y < y1; y++) data.set(buf.subarray((y * W + x0) * 4, (y * W + x1) * 4), (y - y0) * w * 4);
  return { data, rect: { x0, y0, x1, y1 } };
}

/** Alpha (0-255) of a pixel buffer times its mask, over rect, as a gray map. */
function alphaMap(src, rect, mask) {
  const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0, out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = src[(y * w + x) * 4 + 3];
      if (mask && a) {
        const r = mask.rect, X = x + rect.x0, Y = y + rect.y0;
        a = (a * (r && X >= r.x0 && X < r.x1 && Y >= r.y0 && Y < r.y1 ? mask.data[(Y - r.y0) * (r.x1 - r.x0) + X - r.x0] : mask.defaultColor)) / 255;
      }
      out[y * w + x] = a;
    }
  }
  return { data: out, rect };
}

/**
 * Composite doc (from openClip) into a new RGBA Uint8ClampedArray (straight alpha, transparent where nothing is drawn).
 * onLayer() is called after each layer (progress).
 */
export async function composite(doc, onLayer = () => {}) {
  const W = doc.width, H = doc.height;
  const maskOf = async (l) => (l.mask && !l.mask.disabled ? doc.mask(l) : null);

  // returns {data, rect} (the item's own rendered pixels) for a layer or isolated folder, or null
  async function render(l) {
    if (l.kind === 'group') {
      const buf = new Uint8ClampedArray(W * H * 4);
      await draw(l.children, buf);
      return crop(buf, W, H);
    }
    onLayer();
    if (l.filter) return null;
    return doc.pixels(l);
  }

  async function draw(list, dst) {
    const items = [...list].reverse(); // bottom first
    let clip = null; // alpha map of the current clipping base, or 'skip'
    for (let i = 0; i < items.length; i++) {
      const l = items[i];
      if (!l.clipped || l.kind === 'group') clip = null;
      if (l.clipped && clip === 'skip') { if (l.kind === 'layer') onLayer(); continue; }
      const isBase = !l.clipped;
      if (l.hidden) { if (isBase) clip = 'skip'; if (l.kind === 'layer') onLayer(); continue; }
      const mask = await maskOf(l);
      if (l.kind === 'group' && l.blend === 30) { // Through: draw children onto dst, then fade by opacity × mask
        if (l.opacity >= 1 && !mask) await draw(l.children, dst);
        else {
          const before = dst.slice();
          await draw(l.children, dst);
          for (let i = 0, p = 0; p < dst.length; i++, p += 4) {
            let k = l.opacity;
            if (mask) {
              const r = mask.rect, x = i % W, y = (i / W) | 0;
              k *= (r && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1 ? mask.data[(y - r.y0) * (r.x1 - r.x0) + x - r.x0] : mask.defaultColor) / 255;
            }
            if (k >= 1) continue;
            for (let c = 0; c < 4; c++) dst[p + c] = before[p + c] + (dst[p + c] - before[p + c]) * k;
          }
        }
        if (isBase) clip = null;
        continue;
      }
      const px = await render(l);
      if (!px) { if (isBase) clip = 'skip'; continue; }
      const useClip = l.clipped && clip && clip !== 'skip' ? clip : null;
      if (l.clipped && !useClip) continue;
      blend(dst, W, px.data, px.rect, l.blend, l.opacity, mask, useClip);
      if (isBase) clip = items[i + 1]?.clipped ? alphaMap(px.data, px.rect, mask) : 'skip';
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const out = new Uint8ClampedArray(W * H * 4);
  await draw(doc.layers, out);
  return out;
}
