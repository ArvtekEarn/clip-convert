// node tests/topsd.mjs in.clip out.psd : PSD + the file's stored preview (out.preview.png) + layer tree (out.json)
import { openAsBlob, writeFileSync } from 'node:fs';
import { openClip } from '../lib/clip.js';
import { toPsd } from '../lib/convert.js';
const t0 = Date.now();
const doc = await openClip(await openAsBlob(process.argv[2]));
const psd = await toPsd(doc);
const out = process.argv[3];
writeFileSync(out, Buffer.from(await psd.arrayBuffer()));
if (doc.preview) writeFileSync(out.replace(/\.psd$/, '.preview.png'), Buffer.from(await (await doc.preview()).arrayBuffer()));
const tree = (ls) => ls.map((l) => (l.kind === 'group' ? { name: l.name, children: tree(l.children) } : { name: l.name }));
writeFileSync(out.replace(/\.psd$/, '.json'), JSON.stringify({ layers: tree(doc.layers), notes: doc.notes }));
console.log(process.argv[2].split('/').pop(), `${doc.width}x${doc.height}`, doc.layerCount, 'layers', (psd.size / 1e6).toFixed(1) + ' MB', Date.now() - t0, 'ms');
