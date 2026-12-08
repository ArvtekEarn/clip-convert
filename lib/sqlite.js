// Small read-only SQLite reader: database header, table b-trees (interior + leaf pages), records, overflow pages.
// Enough to read the database a .clip file carries. No indexes, no WAL, no WITHOUT ROWID tables (CSP uses none).
// Every read is bounds-checked; bad input throws SqliteError.

export class SqliteError extends Error {}

const dec = new TextDecoder('utf-8');
const dec16le = new TextDecoder('utf-16le');
const dec16be = new TextDecoder('utf-16be');

export class SqliteDb {
  /** @param {Uint8Array} bytes the whole database file */
  constructor(bytes) {
    if (bytes.length < 100 || dec.decode(bytes.subarray(0, 15)) !== 'SQLite format 3') throw new SqliteError('not an SQLite database');
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let ps = this.dv.getUint16(16);
    if (ps === 1) ps = 65536;
    if (ps < 512 || ps & (ps - 1)) throw new SqliteError('bad page size ' + ps);
    this.pageSize = ps;
    this.usable = ps - bytes[20];
    if (this.usable < 480) throw new SqliteError('bad reserved size');
    this.pageCount = Math.floor(bytes.length / ps);
    const te = this.dv.getUint32(56);
    this.text = te === 2 ? dec16le : te === 3 ? dec16be : dec;
    this._schema = null;
  }

  page(n) {
    if (!Number.isInteger(n) || n < 1 || n > this.pageCount) throw new SqliteError('page out of range: ' + n);
    return (n - 1) * this.pageSize;
  }

  varint(p) { // returns [value (Number, exact up to 2^53), next offset]
    const b = this.b;
    let v = 0;
    for (let i = 0; i < 9; i++) {
      if (p + i >= b.length) throw new SqliteError('varint past end');
      const c = b[p + i];
      if (i === 8) return [v * 256 + c, p + 9];
      v = v * 128 + (c & 127);
      if (!(c & 128)) return [v, p + i + 1];
    }
    throw new SqliteError('bad varint');
  }

  /** Payload bytes of a leaf cell starting at `p` (after rowid), spilling into overflow pages. */
  payload(p, len) {
    const U = this.usable, X = U - 35;
    if (len > this.pageCount * U) throw new SqliteError('cell larger than the database');
    if (len <= X) {
      if (p + len > this.b.length) throw new SqliteError('cell past end');
      return this.b.subarray(p, p + len);
    }
    const M = Math.floor(((U - 12) * 32) / 255) - 23;
    let local = M + ((len - M) % (U - 4));
    if (local > X) local = M;
    if (p + local + 4 > this.b.length) throw new SqliteError('cell past end');
    const out = new Uint8Array(len);
    out.set(this.b.subarray(p, p + local), 0);
    let o = local, next = this.dv.getUint32(p + local);
    const seen = new Set();
    while (o < len) {
      if (seen.has(next)) throw new SqliteError('overflow loop');
      seen.add(next);
      const at = this.page(next);
      const n = Math.min(U - 4, len - o);
      out.set(this.b.subarray(at + 4, at + 4 + n), o);
      o += n;
      next = this.dv.getUint32(at);
    }
    return out;
  }

  record(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const vi = (p) => {
      let v = 0;
      for (let i = 0; i < 9; i++) {
        if (p + i >= buf.length) throw new SqliteError('record header past end');
        const c = buf[p + i];
        if (i === 8) return [v * 256 + c, p + 9];
        v = v * 128 + (c & 127);
        if (!(c & 128)) return [v, p + i + 1];
      }
    };
    let [hlen, p] = vi(0);
    if (hlen > buf.length) throw new SqliteError('record header too long');
    const types = [];
    while (p < hlen) { const [t, q] = vi(p); types.push(t); p = q; }
    let d = hlen;
    const out = [];
    for (const t of types) {
      let v, n;
      if (t === 0) { v = null; n = 0; } else if (t >= 1 && t <= 6) {
        n = [0, 1, 2, 3, 4, 6, 8][t];
        if (d + n > buf.length) throw new SqliteError('record past end');
        if (n === 8) v = Number(dv.getBigInt64(d));
        else {
          v = 0;
          for (let i = 0; i < n; i++) v = v * 256 + buf[d + i];
          if (buf[d] & 128) v -= 2 ** (8 * n); // two's complement
        }
      } else if (t === 7) { n = 8; if (d + 8 > buf.length) throw new SqliteError('record past end'); v = dv.getFloat64(d); } else if (t === 8 || t === 9) { v = t - 8; n = 0; } else if (t >= 12) {
        n = (t - 12) >> 1;
        if (d + n > buf.length) throw new SqliteError('record past end');
        v = t & 1 ? this.text.decode(buf.subarray(d, d + n)) : buf.slice(d, d + n);
      } else throw new SqliteError('bad serial type ' + t);
      out.push(v);
      d += n;
    }
    return out;
  }

  /** All rows of the table b-tree rooted at page `root`: [{rowid, values}] in rowid order. */
  scan(root) {
    const out = [], seen = new Set();
    const walk = (n, depth) => {
      if (depth > 40 || seen.has(n)) throw new SqliteError('b-tree loop');
      seen.add(n);
      const at = this.page(n), h = n === 1 ? at + 100 : at;
      const type = this.b[h], cells = this.dv.getUint16(h + 3);
      if (type !== 13 && type !== 5) throw new SqliteError('not a table b-tree page: ' + n);
      const hs = type === 5 ? 12 : 8;
      if (h + hs + 2 * cells > at + this.pageSize) throw new SqliteError('cell pointers past page');
      for (let i = 0; i < cells; i++) {
        const cp = at + this.dv.getUint16(h + hs + 2 * i);
        if (cp >= at + this.pageSize) throw new SqliteError('cell outside page');
        if (type === 5) walk(this.dv.getUint32(cp), depth + 1);
        else {
          const [len, p1] = this.varint(cp);
          const [rowid, p2] = this.varint(p1);
          out.push({ rowid, values: this.record(this.payload(p2, len)) });
        }
      }
      if (type === 5) walk(this.dv.getUint32(h + 8), depth + 1);
    };
    walk(root, 0);
    return out;
  }

  schema() {
    if (!this._schema) {
      this._schema = new Map();
      for (const { values: [type, name, , root, sql] } of this.scan(1)) {
        if (type === 'table' && typeof sql === 'string') this._schema.set(name, { root, columns: parseColumns(sql) });
      }
    }
    return this._schema;
  }

  tables() { return [...this.schema().keys()]; }

  /** Rows of a table as objects keyed by column name. Missing trailing values (ALTER TABLE ADD COLUMN) are null. */
  rows(table) {
    const t = this.schema().get(table);
    if (!t) return [];
    return this.scan(t.root).map(({ rowid, values }) => {
      const o = {};
      t.columns.forEach((c, i) => { o[c.name] = c.rowid ? rowid : values[i] ?? null; });
      return o;
    });
  }
}

/** Column names from CREATE TABLE sql (top-level comma split, constraints skipped). */
export function parseColumns(sql) {
  const a = sql.indexOf('('), z = sql.lastIndexOf(')');
  if (a < 0 || z < a) throw new SqliteError('bad CREATE TABLE');
  const body = sql.slice(a + 1, z), parts = [];
  let depth = 0, q = null, cur = '';
  for (const ch of body) {
    if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'" || ch === '`' || ch === '[') q = ch === '[' ? ']' : ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  const cols = [];
  for (let p of parts) {
    p = p.trim();
    if (/^(constraint|primary|unique|check|foreign)\b/i.test(p)) continue;
    const m = p.match(/^("([^"]*)"|\[([^\]]*)\]|`([^`]*)`|'([^']*)'|(\S+))\s*(.*)$/s);
    if (!m) continue;
    const name = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
    const rest = m[7] || '';
    cols.push({ name, rowid: /^integer\b/i.test(rest) && /\bprimary\s+key\b/i.test(rest) && !/\bdesc\b/i.test(rest) });
  }
  return cols;
}
