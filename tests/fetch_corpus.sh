#!/bin/sh
# Download the public MIT sample .clip files into $1 (default /tmp/clip-corpus), pinned by commit and checked by sha256.
# With REF=dir also fetch the reference converter clip_to_psd.py into dir (run it with python3 -I, see run_all.sh).
set -e
out=${1:-/tmp/clip-corpus}; mkdir -p "$out"
get() { # url file sha256
  [ -f "$out/$2" ] && echo "$3  $out/$2" | sha256sum -c --quiet 2>/dev/null && return
  curl -sfL -o "$out/$2" "$1"
  echo "$3  $out/$2" | sha256sum -c --quiet
}
get https://raw.githubusercontent.com/dobrokot/clip_to_psd/e8db68c768f52ec91ba7530820f52537261cbad0/tests/test_export_all_features.clip \
  test_export_all_features.clip 5e342dd8b397ed6c915b701bf77151cccafd93cc684bbe09439b91d8102c4e8e
get https://raw.githubusercontent.com/Kazuhito00/clip_studio_paint_tool/385dbc76f17b6fc4847ab4788eff8d81a006c693/test.clip \
  kazuhito_test.clip a91f72dba007f4d12d82ee0f60d7b254bdd49eb6b227f2a0e6560b1e53127cc9
get https://raw.githubusercontent.com/saitolume/clipstudio.js/00760d15c7cf70ada3592daf6d440d1aec1b879c/test/sample.clip \
  clipstudiojs_sample.clip 7e5b47847693dc001c12e8aad82e673cd0916180e8bb2bf17c3d2ac3e2ffb085
if [ -n "$REF" ]; then
  mkdir -p "$REF"
  curl -sfL -o "$REF/clip_to_psd.py" https://raw.githubusercontent.com/dobrokot/clip_to_psd/e8db68c768f52ec91ba7530820f52537261cbad0/clip_to_psd.py
fi
ls -la "$out"
