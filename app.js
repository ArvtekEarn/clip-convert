import { openClip, ClipError } from './lib/clip.js';
import { toPsd, compositeImage, layerImages } from './lib/convert.js';
import { writeZip } from './lib/zip.js';

const T = window.T;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
let busy = Promise.resolve(); // one heavy job at a time (memory)

function canvasFor(rgba, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
  return c;
}
const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error(T.err_mem))), type, q));
function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function job(div, fn) {
  const run = async () => {
    const bar = div.querySelector('progress'), msg = div.querySelector('.msg');
    div.querySelectorAll('button').forEach((b) => (b.disabled = true));
    bar.hidden = false; bar.removeAttribute('value'); msg.textContent = T.working;
    try { await fn((d, t) => { bar.max = t; bar.value = d; }); msg.textContent = ''; }
    catch (e) { console.error(e); msg.textContent = (e instanceof RangeError ? T.err_mem : T.err_bad) + ' (' + e.message + ')'; }
    bar.hidden = true;
    div.querySelectorAll('button').forEach((b) => (b.disabled = false));
  };
  busy = busy.then(run, run);
}

const NOTE_KEYS = ['mono', 'filter', 'text', 'vector', 'gradient', 'effect', 'draft'];

async function add(file) {
  const div = document.createElement('div');
  div.className = 'file';
  div.innerHTML = `<h3>${esc(file.name)}</h3><p class="small msg">${esc(T.working)}</p>`;
  $('files').appendChild(div);
  let doc;
  try { doc = await openClip(file); }
  catch (e) {
    div.querySelector('.msg').outerHTML = `<p class="err">${esc(T.err_bad)}</p><p class="small">${esc(e instanceof ClipError ? e.message : String(e))}</p>`;
    return;
  }
  const base = file.name.replace(/\.clip$/i, '') || 'artwork';
  const list = [];
  const walk = (ls, d) => ls.forEach((l) => {
    list.push('&nbsp;'.repeat(d * 3) + (l.kind === 'group' ? '▾ ' : '') + esc(l.name || '—') + (l.hidden ? ' <i>(' + esc(T.hidden) + ')</i>' : ''));
    if (l.kind === 'group') walk(l.children, d + 1);
  });
  walk(doc.layers, 0);
  const notes = NOTE_KEYS.map((k) => {
    const names = doc.notes.filter((n) => n.k === k).map((n) => n.name || '—');
    return names.length ? `<li>${esc(T['note_' + k])} <span class="small">(${names.length}: ${esc(names.slice(0, 4).join(', ').slice(0, 160))}${names.length > 4 ? ', …' : ''})</span></li>` : '';
  }).join('');
  div.innerHTML = `<h3>${esc(file.name)}</h3>
    <p class="small">${doc.width} × ${doc.height} px · ${doc.layerCount} ${esc(T.layers_n)}${doc.dpi ? ` · ${Math.round(doc.dpi)} dpi` : ''}</p>
    <div class="pv"><figure><img alt=""><figcaption>${esc(T.preview)}</figcaption></figure></div>
    <details class="layers"><summary>${esc(T.layer_list)}</summary>${list.join('<br>')}</details>
    ${notes ? `<ul class="notes warn">${notes}</ul>` : ''}
    <button class="btn" data-k="psd">PSD ${esc(T.layered)}</button>
    <button class="btn alt" data-k="png">PNG</button>
    <button class="btn alt" data-k="zip">${esc(T.layers_zip)}</button>
    <progress hidden></progress><p class="small msg"></p>`;
  if (doc.preview) doc.preview().then((b) => { div.querySelector('img').src = URL.createObjectURL(b); }).catch(() => {});
  else div.querySelector('.pv').remove();
  const enc = (rgba, w, h) => toBlob(canvasFor(rgba, w, h), 'image/png');
  const actions = {
    psd: (prog) => toPsd(doc, prog).then((b) => save(b, base + '.psd')),
    png: async (prog) => save(await enc(await compositeImage(doc, false, prog), doc.width, doc.height), base + '.png'),
    zip: async (prog) => save(await writeZip(await layerImages(doc, enc, prog)), base + ' layers.zip'),
  };
  div.querySelectorAll('button[data-k]').forEach((b) => b.addEventListener('click', () => job(div, actions[b.dataset.k])));
}

const addAll = (fl) => { for (const f of fl) add(f); };
$('pick').addEventListener('change', (e) => addAll(e.target.files));
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addAll(e.dataTransfer.files); });
