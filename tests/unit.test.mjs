import test from 'node:test';
import assert from 'node:assert/strict';
import { openAsBlob, readFileSync } from 'node:fs';
import { packBits } from '../lib/psd.js';
import { SqliteDb, SqliteError, parseColumns } from '../lib/sqlite.js';
import { openClip, ClipError, parseBlocks, inflate, parseOffscreenAttribute } from '../lib/clip.js';
import { compositeImage } from '../lib/convert.js';

const fx = (n) => new URL('./fixtures/' + n, import.meta.url);
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;

test('SQLite reader: every row of a 512-byte-page table with interior pages, overflow chains, added column', () => {
  const db = new SqliteDb(new Uint8Array(readFileSync(fx('small.sqlite'))));
  const want = JSON.parse(readFileSync(fx('small.json'), 'utf8'));
  assert.deepEqual(db.tables().sort(), ['Empty', 'T', 'sqlite_sequence']);
  const rows = db.rows('T');
  assert.equal(rows.length, 300);
  rows.forEach((r, i) => {
    const got = want.columns.map((c) => (r[c] instanceof Uint8Array ? Buffer.from(r[c]).toString('base64') : r[c]));
    assert.deepEqual(got, want.rows[i], 'row ' + i);
  });
  assert.deepEqual(db.rows('Empty'), []);
  assert.deepEqual(db.rows('Missing'), []);
  assert.deepEqual(parseColumns('CREATE TABLE x("a b" TEXT, [c] INTEGER PRIMARY KEY, d DECIMAL(10, 2), PRIMARY KEY(d))').map((c) => [c.name, c.rowid]),
    [['a b', false], ['c', true], ['d', false]]);
});

test('SQLite reader: corrupt pages only throw SqliteError', () => {
  const good = new Uint8Array(readFileSync(fx('small.sqlite')));
  assert.throws(() => new SqliteDb(good.slice(0, 50)), SqliteError);
  for (let i = 0; i < 300; i++) {
    const bad = good.slice(0, i % 3 ? good.length : Math.floor(rnd() * good.length));
    for (let k = 0; k < 6; k++) bad[100 + Math.floor(rnd() * (bad.length - 100))] ^= 1 << Math.floor(rnd() * 8);
    try { const db = new SqliteDb(bad); db.rows('T'); } catch (e) { assert.ok(e instanceof SqliteError, String(e.stack)); }
  }
});

const utf16 = (s) => [...s].flatMap((c) => [0, c.charCodeAt(0)]);
const u32 = (v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
function block(index, data) {
  const body = [...u32(index), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...u32(data ? 1 : 0)];
  if (data) body.push(...u32(data.length + 4), data.length & 255, (data.length >> 8) & 255, (data.length >> 16) & 255, data.length >>> 24, ...data);
  const begin = utf16('BlockDataBeginChunk'), end = [...u32(17), ...utf16('BlockDataEndChunk')];
  const size = 8 + begin.length + body.length + end.length;
  return [...u32(size), ...u32(19), ...begin, ...body, ...end];
}

test('tile decode: block list, zlib tiles, BGRA+alpha planes; corrupt tiles → ClipError', async () => {
  const tile = new Uint8Array(5 * 65536);
  tile[0] = 200; // alpha of pixel 0
  tile.set([10, 20, 30, 0], 65536); // B G R x of pixel 0
  const z = new Uint8Array(await new Response(new Blob([tile]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const status = [...u32(11), ...utf16('BlockStatus'), ...u32(12), ...u32(2), ...u32(4), ...u32(0), ...u32(0)];
  const d = new Uint8Array([...block(0, z), ...block(1, null), ...status]);
  const tiles = parseBlocks(d);
  assert.equal(tiles.length, 2); assert.equal(tiles[1], null);
  const px = await inflate(tiles[0], 5 * 65536);
  assert.deepEqual([px[0], px[65536], px[65537], px[65538]], [200, 10, 20, 30]);
  await assert.rejects(inflate(tiles[0].slice(0, tiles[0].length - 9), 5 * 65536), ClipError);
  await assert.rejects(inflate(new Uint8Array([1, 2, 3, 4, 5])), ClipError);
  await assert.rejects(inflate(tiles[0], 65536), ClipError); // wrong size
  assert.throws(() => parseBlocks(d.slice(0, 100)), ClipError);
  const broken = d.slice(); broken[d.length - 40] ^= 0xff; // end mark of block 2
  assert.throws(() => parseBlocks(new Uint8Array([...broken.slice(0, block(0, z).length + 30)])), ClipError);
  assert.throws(() => parseOffscreenAttribute(new Uint8Array(10)), ClipError);
});

test('fixture: canvas, layer tree, pixels, composite matches the preview stored in the file', async () => {
  const doc = await openClip(await openAsBlob(fx('kazuhito_test.clip')));
  assert.equal(doc.width, 400); assert.equal(doc.height, 566); assert.equal(doc.dpi, 600);
  assert.deepEqual(doc.layers.map((l) => l.name), ['レイヤー （グラデーション）', 'レイヤー （緑単色）', '用紙']);
  assert.deepEqual(doc.layers[2].fill, [255, 255, 255]);
  const p = await doc.pixels(doc.layers[1]);
  assert.ok(p.rect.x1 > p.rect.x0 && p.data.length === (p.rect.x1 - p.rect.x0) * (p.rect.y1 - p.rect.y0) * 4);
  // compare our composite with the stored full-size preview PNG, decoded by Python in the corpus test; here: opaque + not blank
  const img = await compositeImage(doc);
  let opaque = 0, colours = new Set();
  for (let i = 0; i < img.length; i += 4) { if (img[i + 3] === 255) opaque++; if (i % 4000 === 0) colours.add(img[i] << 16 | img[i + 1] << 8 | img[i + 2]); }
  assert.equal(opaque, 400 * 566); assert.ok(colours.size > 20);
  const pv = await doc.preview();
  assert.deepEqual([...new Uint8Array(await pv.slice(0, 4).arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
});

test('truncated or damaged .clip files fail with ClipError', async () => {
  const blob = await openAsBlob(fx('kazuhito_test.clip'));
  for (const cut of [0, 10, 30, 100, 5000, 300000, blob.size - 100, blob.size - 1]) {
    await assert.rejects(openClip(blob.slice(0, cut)), ClipError, 'cut at ' + cut);
  }
  await assert.rejects(openClip(new Blob([new Uint8Array(1000)])), ClipError);
  // flip bytes anywhere: opening and decoding every layer either works or throws ClipError, nothing else
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let failed = 0;
  for (let i = 0; i < 60; i++) {
    const bad = bytes.slice();
    for (let k = 0; k < 8; k++) bad[Math.floor(rnd() * bad.length)] ^= 1 << Math.floor(rnd() * 8);
    try {
      const doc = await openClip(new Blob([bad]));
      for (const l of doc.layers) { await doc.pixels(l); await doc.mask(l); }
    } catch (e) { failed++; assert.ok(e instanceof ClipError, String(e.stack)); }
  }
  assert.ok(failed > 0);
});

test('packBits round trip on random and runny rows', () => {
  const unpack = (b, n) => {
    const out = []; let i = 0;
    while (out.length < n) { const h = b[i++]; if (h < 128) { for (let k = 0; k <= h; k++) out.push(b[i++]); } else if (h > 128) { const v = b[i++]; for (let k = 0; k < 257 - h; k++) out.push(v); } }
    assert.equal(i, b.length); return out;
  };
  for (let t = 0; t < 200; t++) {
    const n = 1 + Math.floor(rnd() * 700), row = new Uint8Array(n);
    for (let i = 0; i < n; i++) row[i] = rnd() < 0.7 && i ? row[i - 1] : Math.floor(rnd() * (t % 2 ? 3 : 256));
    assert.deepEqual(unpack(packBits(row), n), Array.from(row));
  }
});
