"""Browser test: serve dist/, open the French page, load a bad file, the fixture (+ CORPUS/test_export_all_features.clip
if CORPUS is set), download PSD, PNG and the layers ZIP, check them with psd-tools / Pillow, check the other languages.
Usage: python3 build.py && python3 -I tests/e2e.py   (E2E_URL=https://arvtekearn.github.io/clip-convert/ to test the live site)"""
import sys, site; sys.path.append(site.getusersitepackages())
import os, threading, http.server, functools, zipfile, tempfile
from playwright.sync_api import sync_playwright
from psd_tools import PSDImage
from PIL import Image, ImageChops, ImageStat
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.join(here, '..', 'dist')
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=root))
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
url = os.environ.get('E2E_URL') or f'http://127.0.0.1:{port}/'
fx = [os.path.join(here, 'fixtures', 'kazuhito_test.clip')]
corpus = os.environ.get('CORPUS')
if corpus: fx.append(os.path.join(corpus, 'test_export_all_features.clip'))
bad = os.path.join(tempfile.mkdtemp(), 'drawing.clip'); open(bad, 'wb').write(b'CSFCHUNK' + b'\0' * 500)
errors = []
def diff(a, b):
    def white(i):
        i = i.convert('RGBA'); w = Image.new('RGBA', i.size, (255, 255, 255, 255)); w.alpha_composite(i); return w.convert('RGB')
    a = white(a); b = white(b).resize(a.size)
    return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3
with sync_playwright() as p:
    br = p.chromium.launch(); pg = br.new_page(accept_downloads=True)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(url + 'fr/')
    assert 'Clip Studio' in pg.title() and pg.locator('html').get_attribute('lang') == 'fr'
    assert 'Sans lien avec Celsys' in pg.locator('footer').inner_text()
    pg.set_input_files('#pick', [bad] + fx)
    pg.wait_for_selector(f'.file >> nth={len(fx)}')
    pg.wait_for_function(f"document.querySelectorAll('.file button[data-k=psd]').length === {len(fx)}")
    files = pg.locator('.file')
    assert 'Impossible de lire' in files.nth(0).inner_text()
    f = files.nth(1)
    assert '400 × 566 px' in f.inner_text() and '3 calques' in f.inner_text(), f.inner_text()
    def get(k, file=f, timeout=180000):
        with pg.expect_download(timeout=timeout) as d: file.locator(f'button[data-k={k}]').click()
        return d.value
    d = get('psd'); assert d.suggested_filename == 'kazuhito_test.psd'
    psd = PSDImage.open(d.path())
    names = [l.name for l in psd.descendants()]
    assert psd.size == (400, 566) and names == ['用紙', 'レイヤー （緑単色）', 'レイヤー （グラデーション）'], (psd.size, names)
    d = get('png'); png = Image.open(d.path()); assert png.size == (400, 566), png.size
    assert diff(png, psd.topil(apply_icc=False)) < 0.5
    d = get('zip'); z = zipfile.ZipFile(d.path()); assert z.testzip() is None
    assert sorted(z.namelist()) == ['001 レイヤー （グラデーション）.png', '002 レイヤー （緑単色）.png', '003 用紙.png'], z.namelist()
    assert Image.open(z.open('003 用紙.png')).size == (400, 566)
    n = 1
    if corpus:
        g = files.nth(2); n = 2
        t = g.inner_text()
        assert '117 calques' in t and 'Calques de correction' in t and 'Calques de texte' in t, t
        psd = PSDImage.open(get('psd', g).path())
        assert psd.size == (928, 647) and len([l for l in psd.descendants() if l.is_group()]) == 12
        assert sum(1 for l in psd.descendants() if l.has_mask()) == 28
        png = Image.open(get('png', g).path()); assert png.size == (928, 647)
        assert diff(png, psd.topil(apply_icc=False)) < 0.5, diff(png, psd.topil(apply_icc=False))
        z = zipfile.ZipFile(get('zip', g).path()); assert len(z.namelist()) == 117, len(z.namelist())
    pg.goto(url); assert pg.locator('html').get_attribute('lang') == 'en'
    assert 'Not affiliated with Celsys. Clip Studio Paint is their trademark.' in pg.locator('footer').inner_text()
    for l in ('de', 'it', 'nl'): pg.goto(url + l + '/'); assert pg.locator('html').get_attribute('lang') == l
    # a guide page carries the same widget and the guides nav
    pg.goto(url + 'fr/convertir-clip-en-psd/'); assert pg.locator('h1').inner_text() == 'Convertir un fichier .clip en PSD'
    assert pg.locator('nav.guides a').count() >= 5 and pg.locator('#pick').count() == 1
    pg.set_input_files('#pick', fx[:1]); pg.wait_for_selector('.file button[data-k=psd]')
    d = get('psd', pg.locator('.file').nth(0)); assert PSDImage.open(d.path()).size == (400, 566)
    br.close()
assert not errors, errors
print('e2e ok', n, 'files + bad file + guide page', 'at', url)
