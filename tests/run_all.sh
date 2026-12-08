#!/bin/sh
# Full check: unit tests; the fixture and every CORPUS file (sh tests/fetch_corpus.sh) to PSD, read back by psd-tools and
# compared with the preview stored in the file and, if REF is set (REF=dir sh tests/fetch_corpus.sh), with the
# reference converter clip_to_psd.py (layer names + pixels); then the browser test on the built FR page.
# Needs node 20, python3 with psd-tools, pillow, numpy, playwright. Untrusted inputs: Python runs with -I.
set -e
cd "$(dirname "$0")/.."
node --test tests/ >/dev/null && echo "unit ok"
out=$(mktemp -d)
for f in tests/fixtures/*.clip ${CORPUS:+$CORPUS/*.clip}; do
  b=$(basename "$f" .clip); [ -f "$out/$b.psd" ] && continue
  node tests/topsd.mjs "$f" "$out/$b.psd"
  if [ -n "$REF" ]; then mkdir -p "$out/ref"; python3 -I tests/run_ref.py "$REF/clip_to_psd.py" "$f" -o "$out/ref/$b.psd" --sqlite-file "$out/ref/$b.sqlite" --log-level ERROR; fi
done
python3 -I tests/check_psd.py ${REF:+--ref "$out/ref"} "$out"/*.psd
python3 build.py >/dev/null
python3 -I tests/e2e.py
