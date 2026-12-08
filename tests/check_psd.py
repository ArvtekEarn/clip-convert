"""Open our PSDs with psd-tools (an independent reader), decode every channel, and compare:
- the merged image with the preview stored in the .clip (out.preview.png next to the PSD), mean abs diff per channel;
- layer names (in order) with the reference converter's PSD (REF dir, clip_to_psd output), if given.
Usage: python3 -I tests/check_psd.py [--ref REFDIR] out/*.psd   (prints one line per file, fails on errors)"""
import sys, site, os, json
sys.path.append(site.getusersitepackages())
from psd_tools import PSDImage
from PIL import Image, ImageChops, ImageStat
args = sys.argv[1:]
ref = None
if args[:1] == ['--ref']: ref, args = args[1], args[2:]
def names(psd):
    out = []
    def walk(g):
        for l in g:
            out.append(('+' if l.is_group() else '') + l.name)
            if l.is_group(): walk(l)
    walk(psd)
    return out
fail = 0
for f in args:
    psd = PSDImage.open(f)
    layers = [l for l in psd.descendants() if not l.is_group()]
    groups = [l for l in psd.descendants() if l.is_group()]
    masks = sum(1 for l in psd.descendants() if l.has_mask())
    for l in layers: l.numpy()
    merged = psd.topil(apply_icc=False).convert('RGB')
    assert merged.size == psd.size
    line = f"{os.path.basename(f)} {psd.size[0]}x{psd.size[1]} {len(layers)} layers {len(groups)} groups {masks} masks"
    pv = f[:-4] + '.preview.png'
    if os.path.exists(pv):
        p = Image.open(pv).convert('RGBA'); w = Image.new('RGBA', p.size, (255, 255, 255, 255)); w.alpha_composite(p)
        m = merged.resize(p.size, Image.BILINEAR) if p.size != merged.size else merged
        d = sum(ImageStat.Stat(ImageChops.difference(m, w.convert('RGB'))).mean) / 3
        line += f" | merged vs stored preview {p.size[0]}x{p.size[1]}: mean diff {d:.2f}/255"
    if ref:
        rf = os.path.join(ref, os.path.basename(f))
        if os.path.exists(rf):
            a, b = names(psd), names(PSDImage.open(rf))
            # the reference adds a second (vector) record for text and gradient layers, and writes flat fills as vector
            dedup = [x for i, x in enumerate(b) if i == 0 or x != b[i - 1]]
            same = a == dedup
            line += f" | names vs reference: {'same' if same else 'DIFFERENT'} ({len(a)} / {len(b)} records)"
            # pixels: every layer of ours against the reference layer of the same name (canvas area, mask not applied)
            import numpy as np
            W, H = psd.size
            def canvas(l):
                out = np.zeros((H, W, 4), np.uint8)
                if l.width and l.height and l.kind == 'pixel':
                    a = l.numpy(channel=None)
                    if a.shape[2] == 3: a = np.dstack([a, np.ones(a.shape[:2])])
                    a = (a * 255 + 0.5).astype(np.uint8)
                    x0, y0 = max(0, l.left), max(0, l.top); x1, y1 = min(W, l.left + l.width), min(H, l.top + l.height)
                    if x1 > x0 and y1 > y0: out[y0:y1, x0:x1] = a[y0 - l.top:y1 - l.top, x0 - l.left:x1 - l.left, :4]
                return out
            theirs = [l for l in PSDImage.open(rf).descendants() if not l.is_group()]
            j = 0; compared = 0; bad = []
            for l in layers:
                k = j
                while k < len(theirs) and theirs[k].name != l.name: k += 1
                if k == len(theirs): continue
                j = k + 1
                if theirs[k].kind != 'pixel' or not (theirs[k].width and theirs[k].height): continue
                A, B = canvas(l), canvas(theirs[k])
                vis = (A[..., 3] > 0) & (B[..., 3] > 0)
                da = np.abs(A[..., 3].astype(int) - B[..., 3]).max()
                dc = np.abs(A[..., :3].astype(int) - B[..., :3])[vis].max() if vis.any() else 0
                compared += 1
                if da > 1 or dc > 1: bad.append((l.name, int(da), int(dc)))
            line += f" | pixels vs reference: {compared - len(bad)}/{compared} layers identical"
            if bad: fail = 1; print('pixel differences', bad[:10])
            if not same:
                fail = 1
                import difflib
                print('\n'.join(list(difflib.unified_diff(dedup, a, 'reference', 'ours', lineterm=''))[:30]))
    print(line)
sys.exit(fail)
