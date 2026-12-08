"""Build tests/fixtures/small.sqlite (512-byte pages: interior pages, overflow chains, ALTER TABLE column) and
tests/fixtures/small.json (the rows as Python's sqlite3 reads them). Usage: python3 -I tests/make_sqlite_fixture.py"""
import sqlite3, os, json, base64
here = os.path.dirname(os.path.abspath(__file__))
db, js = os.path.join(here, 'fixtures', 'small.sqlite'), os.path.join(here, 'fixtures', 'small.json')
if os.path.exists(db): os.unlink(db)
c = sqlite3.connect(db)
c.execute('PRAGMA page_size=512'); c.execute('PRAGMA journal_mode=DELETE')
c.execute('CREATE TABLE T(_PW_ID INTEGER PRIMARY KEY AUTOINCREMENT, Name TEXT DEFAULT NULL, "Num" INTEGER, F REAL, B BLOB, CONSTRAINT x UNIQUE (Num))')
rows = []
for i in range(300):
    r = (f'row {i} ' + 'é漢' * (i % 7) + ('x' * (i * 13 % 3000) if i % 25 == 0 else ''), (-1) ** i * (i ** 5) * (1 if i % 3 else 2 ** 10), i / 7 if i % 4 else None,
         bytes((i * k) & 255 for k in range(i * 11 % 1700)) if i % 2 else None)
    c.execute('INSERT INTO T(Name, Num, F, B) VALUES (?,?,?,?)', r)
c.execute('ALTER TABLE T ADD COLUMN Late INTEGER DEFAULT NULL')
c.execute('UPDATE T SET Late = 1 WHERE _PW_ID % 50 = 0')
c.execute('CREATE TABLE Empty(a, b)')
c.commit()
out = [[v if not isinstance(v, bytes) else base64.b64encode(v).decode() for v in r] for r in c.execute('SELECT * FROM T ORDER BY _PW_ID')]
json.dump({'columns': ['_PW_ID', 'Name', 'Num', 'F', 'B', 'Late'], 'rows': out}, open(js, 'w'))
c.close()
print(os.path.getsize(db), 'bytes')
