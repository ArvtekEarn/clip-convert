// Clip Studio Paint .clip reader: CSFCHUNK container, CHNKExta tile chunks, CHNKSQLi database.
// Format knowledge from clip_to_psd (dobrokot, MIT), clip_studio_paint_tool (Kazuhito00, MIT), clipstudio.js (MIT).
import { SqliteDb, SqliteError } from './sqlite.js';

export class ClipError extends Error {}

const TILE = 256, TK = TILE * TILE;
const ascii = (b) => String.fromCharCode(...b);
const utf16be = (s) => { const o = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) o[2 * i + 1] = s.charCodeAt(i); return o; };
const BEGIN = utf16be('BlockDataBeginChunk'), END = utf16be('BlockDataEndChunk'), STATUS = utf16be('BlockStatus'), CHECK = utf16be('BlockCheckSum');
const eq = (b, p, pat) => { if (p + pat.length > b.length) return false; for (let i = 0; i < pat.length; i++) if (b[p + i] !== pat[i]) return false; return true; };

/** CSP blend mode id → [PSD key, English name]. */
export const BLEND = {
  0: ['norm', 'Normal'], 1: ['dark', 'Darken'], 2: ['mul ', 'Multiply'], 3: ['idiv', 'Color burn'], 4: ['lbrn', 'Linear burn'],
  5: ['fsub', 'Subtract'], 6: ['dkCl', 'Darker color'], 7: ['lite', 'Lighten'], 8: ['scrn', 'Screen'], 9: ['div ', 'Color dodge'],
  10: ['div ', 'Glow dodge'], 11: ['lddg', 'Add'], 12: ['lddg', 'Add (glow)'], 13: ['lgCl', 'Lighter color'], 14: ['over', 'Overlay'],
  15: ['sLit', 'Soft light'], 16: ['hLit', 'Hard light'], 17: ['vLit', 'Vivid light'], 18: ['lLit', 'Linear light'], 19: ['pLit', 'Pin light'],
  20: ['hMix', 'Hard mix'], 21: ['diff', 'Difference'], 22: ['smud', 'Exclusion'], 23: ['hue ', 'Hue'], 24: ['sat ', 'Saturation'],
  25: ['colr', 'Color'], 26: ['lum ', 'Brightness'], 30: ['pass', 'Through'], 36: ['fdiv', 'Divide'],
};

/** zlib inflate with the platform's DecompressionStream (browser, Node 18+). Throws ClipError on bad data. */
export async function inflate(bytes, expected) {
  let out;
  try {
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    out = new Uint8Array(await new Response(s).arrayBuffer());
  } catch (e) {
    throw new ClipError('damaged tile data (' + (e.message || e) + ')');
  }
  if (expected != null && out.length !== expected) throw new ClipError(`tile has ${out.length} bytes, expected ${expected}`);
  return out;
}

/** Split an Exta chunk body into tiles: array (row-major grid order) of compressed Uint8Array or null. */
export function parseBlocks(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const tiles = [];
  let p = 0;
  while (p < d.length) {
    if (p + 8 > d.length) throw new ClipError('tile list cut short');
    let size;
    if (dv.getUint32(p) === 11 && eq(d, p + 4, STATUS)) size = 4 + STATUS.length + 12 + dv.getUint32(p + 30) * 4;
    else if (dv.getUint32(p) === 13 && eq(d, p + 4, CHECK)) size = 4 + CHECK.length + 12 + tiles.length * 4;
    else if (eq(d, p + 8, BEGIN)) {
      size = dv.getUint32(p);
      if (size < 8 + BEGIN.length + 20 + 4 + END.length || p + size > d.length) throw new ClipError('bad tile block size');
      if (!eq(d, p + size - END.length, END)) throw new ClipError('tile block end mark missing');
      const b = p + 8 + BEGIN.length, e = p + size - 4 - END.length;
      const has = dv.getUint32(b + 16);
      if (has > 1) throw new ClipError('bad tile block flag');
      if (has) {
        const n = dv.getUint32(b + 20);
        if (e - b !== n + 24 || n < 4) throw new ClipError('bad tile length');
        tiles.push(d.subarray(b + 28, e));
      } else tiles.push(null);
    } else throw new ClipError('unknown record in tile data at ' + p);
    p += size;
  }
  return tiles;
}

/** Offscreen.Attribute blob → {width, height, gridW, gridH, packing:[a,b], bits, defaultFill}. */
export function parseOffscreenAttribute(a) {
  if (!(a instanceof Uint8Array) || a.length < 60) throw new ClipError('bad bitmap attributes');
  const dv = new DataView(a.buffer, a.byteOffset, a.byteLength);
  let p = 0;
  const int = () => { if (p + 4 > a.length) throw new ClipError('bitmap attributes cut short'); const v = dv.getUint32(p); p += 4; return v; };
  const str = (want) => {
    const n = int(); if (p + 2 * n > a.length) throw new ClipError('bitmap attributes cut short');
    let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint16(p + 2 * i)); p += 2 * n;
    if (s !== want) throw new ClipError(`bitmap attributes: expected ${want}, got ${s}`);
  };
  if (int() !== 16) throw new ClipError('bad bitmap attribute header');
  int(); int(); int();
  str('Parameter');
  const width = int(), height = int(), gridW = int(), gridH = int();
  const params = Array.from({ length: 16 }, int);
  str('InitColor');
  int();
  const defaultFill = int();
  return { width, height, gridW, gridH, packing: [params[1], params[2]], bits: params[8], defaultFill };
}

/** GradationFillInfo blob of a fill layer → [r,g,b] if it is a flat colour fill, else null (real gradient). */
export function flatFillColor(d) {
  if (!(d instanceof Uint8Array)) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let p = 8;
  const int = () => { if (p + 4 > d.length) throw new RangeError(); const v = dv.getUint32(p); p += 4; return v; };
  try {
    while (p + 4 <= d.length) {
      const n = int(); if (n > 256 || p + 2 * n > d.length) return null;
      let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint16(p + 2 * i)); p += 2 * n;
      if (s === 'GradationSetting') { p += 12 + 56; continue; }
      const size = int();
      if (s === 'GradationSettingAdd0001') return int() ? [int() >>> 24, int() >>> 24, int() >>> 24] : null;
      p += size;
    }
  } catch { /* fall through */ }
  return null;
}

/**
 * Open a .clip Blob. Returns a document:
 *  {width, height, dpi, layers (tree, top first), layerCount, notes, preview(): Promise<Blob>|null,
 *   pixels(layer): Promise<{data, rect}|null>, mask(layer): Promise<{data, rect, defaultColor}|null>}
 * rect = {x0,y0,x1,y1} in canvas pixels (clipped to the canvas), data = RGBA (straight) or gray covering rect.
 */
export async function openClip(blob) {
  const read = async (a, b) => {
    if (b > blob.size || a < 0 || b < a) throw new ClipError('file is cut short');
    return new Uint8Array(await blob.slice(a, b).arrayBuffer());
  };
  if (blob.size < 40) throw new ClipError('file too small to be a .clip file');
  const head = await read(0, 28);
  if (ascii(head.subarray(0, 8)) !== 'CSFCHUNK') throw new ClipError('not a Clip Studio Paint file (no CSFCHUNK header)');
  // chunk list
  const exta = new Map();
  let sqlBytes = null, off = 24, count = 0;
  while (off < blob.size) {
    if (off + 16 > blob.size) throw new ClipError('file is cut short (chunk header)');
    const h = await read(off, off + 16);
    if (ascii(h.subarray(0, 4)) !== 'CHNK') throw new ClipError('bad chunk at ' + off);
    const name = ascii(h.subarray(4, 8));
    const dv = new DataView(h.buffer);
    const size = dv.getUint32(8) * 2 ** 32 + dv.getUint32(12);
    const start = off + 16, end = start + size;
    if (end > blob.size) throw new ClipError(`file is cut short (chunk ${name} needs ${end - blob.size} more bytes)`);
    if (name === 'Exta') {
      const eh = await read(start, Math.min(end, start + 8 + 40 + 8));
      const edv = new DataView(eh.buffer);
      const idLen = edv.getUint32(4);
      if (idLen > 1024 || start + 8 + idLen + 8 > end) throw new ClipError('bad external chunk header');
      const id = ascii(await read(start + 8, start + 8 + idLen));
      exta.set(id, { start: start + 8 + idLen + 8, end });
    } else if (name === 'SQLi') sqlBytes = await read(start, end);
    if (++count > 1e6) throw new ClipError('too many chunks');
    off = end;
  }
  if (!sqlBytes) throw new ClipError('no layer database (CHNKSQLi) in this file');
  let db, L, canvas, offs, mip, mipInfo, preview;
  try {
    db = new SqliteDb(sqlBytes);
    canvas = db.rows('Canvas')[0];
    L = new Map(db.rows('Layer').map((r) => [r.MainId, r]));
    offs = new Map(db.rows('Offscreen').map((r) => [r.MainId, r]));
    mip = new Map(db.rows('Mipmap').map((r) => [r.MainId, r]));
    mipInfo = new Map(db.rows('MipmapInfo').map((r) => [r.MainId, r]));
    preview = db.rows('CanvasPreview').find((r) => r.ImageData instanceof Uint8Array);
  } catch (e) {
    if (e instanceof SqliteError) throw new ClipError('damaged layer database: ' + e.message);
    throw e;
  }
  if (!canvas) throw new ClipError('no canvas in the layer database');
  const width = Math.round(canvas.CanvasWidth), height = Math.round(canvas.CanvasHeight);
  if (!(width > 0 && height > 0 && width <= 100000 && height <= 100000)) throw new ClipError(`bad canvas size ${canvas.CanvasWidth} × ${canvas.CanvasHeight}`);

  const notes = [];
  const note = (k, name) => notes.push({ k, name });
  const bitmapOf = (mipmapId) => {
    const m = mip.get(mipmapId); if (!m) return null;
    const mi = mipInfo.get(m.BaseMipmapInfo); if (!mi) return null;
    const o = offs.get(mi.Offscreen); if (!o || o.BlockData == null) return null;
    const id = typeof o.BlockData === 'string' ? o.BlockData : ascii(o.BlockData);
    const ch = exta.get(id);
    return ch ? { chunk: ch, attr: o.Attribute } : null;
  };

  // layer tree: Canvas.CanvasRootFolder → LayerFirstChildIndex / LayerNextIndex, first child = bottom
  const seen = new Set();
  let layerCount = 0;
  const build = (folderId, depth) => {
    if (depth > 100) throw new ClipError('folders nested too deep');
    const out = [];
    let id = L.get(folderId)?.LayerFirstChildIndex;
    while (id) {
      if (seen.has(id)) throw new ClipError('layer list loops');
      seen.add(id);
      const r = L.get(id);
      if (!r) throw new ClipError('missing layer ' + id);
      const base = {
        id, name: r.LayerName ?? '', opacity: Math.max(0, Math.min(1, (r.LayerOpacity ?? 256) / 256)),
        hidden: !((r.LayerVisibility ?? 1) & 1), blend: r.LayerComposite ?? 0, clipped: !!r.LayerClip,
        alphaLocked: !!((r.LayerLock ?? 0) & 16), row: r, mask: null,
      };
      if (r.LayerLayerMaskMipmap) {
        const bm = bitmapOf(r.LayerLayerMaskMipmap);
        if (bm) base.mask = { ...bm, disabled: !((r.LayerVisibility ?? 0) & 2), linked: !!((r.LayerSelect ?? 0) & 256) };
      }
      if (!BLEND[base.blend]) { note('blend', base.name); base.blend = 0; }
      if (r.LayerFolder) {
        out.push({ ...base, kind: 'group', collapsed: !!(r.LayerFolder & 16), children: build(id, depth + 1) });
      } else {
        layerCount++;
        const l = { ...base, kind: 'layer', bitmap: r.LayerRenderMipmap ? bitmapOf(r.LayerRenderMipmap) : null };
        if (r.OutputAttribute) { l.hidden = true; l.draft = true; note('draft', l.name); }
        if (r.FilterLayerInfo) { l.kind = 'layer'; l.filter = true; l.bitmap = null; note('filter', l.name); }
        else if (r.DrawColorEnable) {
          const c = ['Red', 'Green', 'Blue'].map((k) => Math.round(((r['DrawColorMain' + k] ?? 0) / 4294967295) * 255));
          l.fill = c; l.bitmap = null;
        } else if (r.TextLayerString != null || r.TextLayerType != null) { l.text = true; note('text', l.name); }
        else if (r.GradationFillInfo) {
          const c = flatFillColor(r.GradationFillInfo);
          if (c) { l.fill = c; l.bitmap = null; } else { l.gradient = true; note('gradient', l.name); }
        }
        else if (r.VectorNormalType != null || (r.LayerType === 0 && l.bitmap)) { l.vector = true; note('vector', l.name); }
        if (l.bitmap) {
          const a = parseOffscreenAttribute(l.bitmap.attr);
          if (a.bits === 32 || a.packing[0] !== 1 || a.packing[1] !== 4) { l.bitmap = null; l.unsupported = true; note('mono', l.name); }
        }
        if (r.LayerEffectAttached || r.LayerEffectInfo) note('effect', l.name);
        if (!l.bitmap && !l.fill && !l.filter && !l.unsupported) note('empty', l.name);
        out.push(l);
      }
      id = r.LayerNextIndex;
    }
    return out.reverse(); // top first
  };
  const layers = build(canvas.CanvasRootFolder, 0);

  const toCanvasRect = (x, y, w, h) => {
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(width, x + w), y1 = Math.min(height, y + h);
    return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
  };

  /** Decode a tiled bitmap into a buffer over its used tiles (clipped to canvas). ch = 4 (RGBA) or 1 (gray). */
  async function decode(bm, dx, dy, ch) {
    const a = parseOffscreenAttribute(bm.attr);
    const [p1, p2] = a.packing;
    if (a.bits === 32) throw new ClipError('1-bit layers are not supported yet');
    if (ch === 4 && !(p1 === 1 && p2 === 4)) throw new ClipError(`layer colour type ${p1}+${p2} is not supported yet`);
    if (ch === 1 && p1 + p2 !== 1) throw new ClipError(`mask type ${p1}+${p2} is not supported`);
    const tiles = parseBlocks(await read(bm.chunk.start, bm.chunk.end));
    if (tiles.length !== a.gridW * a.gridH) throw new ClipError(`tile count ${tiles.length} ≠ ${a.gridW}×${a.gridH}`);
    let gx0 = Infinity, gy0 = Infinity, gx1 = -1, gy1 = -1;
    tiles.forEach((t, i) => { if (t) { const gx = i % a.gridW, gy = (i / a.gridW) | 0; gx0 = Math.min(gx0, gx); gx1 = Math.max(gx1, gx); gy0 = Math.min(gy0, gy); gy1 = Math.max(gy1, gy); } });
    const fill = a.defaultFill ? 255 : 0;
    if (gx1 < 0) return { data: null, rect: null, fill };
    const bx = gx0 * TILE, by = gy0 * TILE;
    const bw = Math.min((gx1 + 1) * TILE, a.width) - bx, bh = Math.min((gy1 + 1) * TILE, a.height) - by;
    const rect = toCanvasRect(bx + dx, by + dy, bw, bh);
    if (!rect) return { data: null, rect: null, fill };
    const rw = rect.x1 - rect.x0, rh = rect.y1 - rect.y0;
    const data = new Uint8ClampedArray(rw * rh * ch);
    if (fill) data.fill(255);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const t = tiles[gy * a.gridW + gx];
        if (!t) continue;
        // tile origin in rect coordinates
        const ox = gx * TILE + dx - rect.x0, oy = gy * TILE + dy - rect.y0;
        if (ox >= rw || oy >= rh || ox + TILE <= 0 || oy + TILE <= 0) continue;
        const px = await inflate(t, ch === 4 ? 5 * TK : TK);
        const sx0 = Math.max(0, -ox), sy0 = Math.max(0, -oy);
        const sx1 = Math.min(TILE, rw - ox, a.width - gx * TILE), sy1 = Math.min(TILE, rh - oy, a.height - gy * TILE);
        for (let sy = sy0; sy < sy1; sy++) {
          let o = ((oy + sy) * rw + ox + sx0) * ch, s = sy * TILE + sx0;
          if (ch === 1) { data.set(px.subarray(s, s + sx1 - sx0), o); continue; }
          for (let sx = sx0; sx < sx1; sx++, s++, o += 4) {
            const q = TK + s * 4; // alpha plane, then B G R x interleaved
            data[o] = px[q + 2]; data[o + 1] = px[q + 1]; data[o + 2] = px[q]; data[o + 3] = px[s];
          }
        }
      }
    }
    return { data, rect, fill };
  }

  async function pixels(l) {
    if (l.fill) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let p = 0; p < data.length; p += 4) { data[p] = l.fill[0]; data[p + 1] = l.fill[1]; data[p + 2] = l.fill[2]; data[p + 3] = 255; }
      return { data, rect: { x0: 0, y0: 0, x1: width, y1: height } };
    }
    if (!l.bitmap) return null;
    const r = l.row;
    const d = await decode(l.bitmap, (r.LayerOffsetX ?? 0) + (r.LayerRenderOffscrOffsetX ?? 0), (r.LayerOffsetY ?? 0) + (r.LayerRenderOffscrOffsetY ?? 0), 4);
    return d.rect ? { data: d.data, rect: d.rect } : null;
  }

  async function mask(l) {
    if (!l.mask) return null;
    const r = l.row;
    const d = await decode(l.mask, (r.LayerMaskOffsetX ?? 0) + (r.LayerOffsetX ?? 0) + (r.LayerMaskOffscrOffsetX ?? 0),
      (r.LayerMaskOffsetY ?? 0) + (r.LayerOffsetY ?? 0) + (r.LayerMaskOffscrOffsetY ?? 0), 1);
    return { data: d.data, rect: d.rect, defaultColor: d.fill };
  }

  return {
    width, height, dpi: canvas.CanvasResolution || null, layers, layerCount, notes, pixels, mask,
    preview: preview ? () => Promise.resolve(new Blob([preview.ImageData], { type: 'image/png' })) : null,
    previewSize: preview ? [preview.ImageWidth, preview.ImageHeight] : null,
  };
}
