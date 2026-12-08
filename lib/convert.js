// .clip document → layered PSD / flat image / every layer as PNG. Shared by the page and the tests.
import { BLEND } from './clip.js';
import { PsdWriter } from './psd.js';
import { composite } from './composite.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Flatten RGBA (straight) over an opaque colour [r,g,b] 0-255, in place. */
export function flatten(rgba, rgb = [255, 255, 255]) {
  for (let p = 0; p < rgba.length; p += 4) {
    const a = rgba[p + 3] / 255, k = 1 - a;
    rgba[p] = rgba[p] * a + rgb[0] * k + 0.5;
    rgba[p + 1] = rgba[p + 1] * a + rgb[1] * k + 0.5;
    rgba[p + 2] = rgba[p + 2] * a + rgb[2] * k + 0.5;
    rgba[p + 3] = 255;
  }
  return rgba;
}

/** Number of progress steps of a full composite (one per layer). */
export const steps = (doc) => doc.layerCount;

/** Our own full-size composite (RGBA straight). withBackground: flatten over white. */
export async function compositeImage(doc, withBackground = false, onProgress = () => {}) {
  let done = 0;
  const data = await composite(doc, () => onProgress(++done, doc.layerCount));
  return withBackground ? flatten(data) : data;
}

const maskRec = async (doc, l) => {
  if (!l.mask) return null;
  const m = await doc.mask(l);
  return { ...m, disabled: l.mask.disabled, linked: l.mask.linked };
};

/** Build the PSD. onProgress(done, total). Returns a Blob. */
export async function toPsd(doc, onProgress = () => {}) {
  const w = new PsdWriter(doc.width, doc.height);
  const total = doc.layerCount * 2;
  let done = 0;
  async function add(list) { // list is top first; PSD wants bottom first
    for (const l of [...list].reverse()) {
      if (l.kind === 'group') {
        w.add({ type: 'groupEnd' });
        await add(l.children);
        w.add({ type: 'group', name: l.name, opacity: l.opacity, hidden: l.hidden, collapsed: l.collapsed,
          blend: BLEND[l.blend][0], mask: await maskRec(doc, l) });
      } else {
        w.add({ type: 'layer', name: l.name, opacity: l.opacity, hidden: l.hidden, blend: BLEND[l.blend][0], clipped: l.clipped,
          alphaLocked: l.alphaLocked, pixels: l.filter ? null : await doc.pixels(l), mask: await maskRec(doc, l) });
        onProgress(++done, total);
        await tick();
      }
    }
  }
  await add(doc.layers);
  const merged = await compositeImage(doc, true, () => onProgress(++done, total));
  const blob = w.finish(merged, { dpi: doc.dpi });
  onProgress(total, total);
  return blob;
}

/**
 * Every layer as its own full-canvas PNG (mask applied, opacity and blend mode not), named "001 Folder - Layer.png"
 * top to bottom. encodePng(rgba, w, h) → Promise<Blob>. Returns [{name, blob}].
 */
export async function layerImages(doc, encodePng, onProgress = () => {}) {
  const files = [], used = new Set();
  let n = 0, done = 0;
  const clean = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  const fileName = (path) => {
    const b = path.map(clean).filter(Boolean).join(' - ').slice(0, 120) || 'Layer';
    let s = b, i = 2;
    while (used.has(s.toLowerCase())) s = `${b} (${i++})`;
    used.add(s.toLowerCase());
    return s;
  };
  async function walk(list, path) {
    for (const l of list) {
      if (l.kind === 'group') { await walk(l.children, [...path, l.name]); continue; }
      onProgress(++done, doc.layerCount);
      const px = l.filter ? null : await doc.pixels(l);
      const full = new Uint8ClampedArray(doc.width * doc.height * 4);
      if (px) {
        const { x0, y0, x1, y1 } = px.rect, rw = x1 - x0;
        for (let y = y0; y < y1; y++) full.set(px.data.subarray((y - y0) * rw * 4, (y - y0 + 1) * rw * 4), (y * doc.width + x0) * 4);
        if (l.mask && !l.mask.disabled) {
          const m = await doc.mask(l), r = m.rect;
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const v = r && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1 ? m.data[(y - r.y0) * (r.x1 - r.x0) + x - r.x0] : m.defaultColor;
              if (v !== 255) { const i = (y * doc.width + x) * 4 + 3; full[i] = (full[i] * v + 127) / 255; }
            }
          }
        }
      }
      const name = `${String(++n).padStart(3, '0')} ${fileName([...path, l.name])}.png`;
      files.push({ name, blob: await encodePng(full, doc.width, doc.height) });
      await tick();
    }
  }
  await walk(doc.layers, []);
  return files;
}
