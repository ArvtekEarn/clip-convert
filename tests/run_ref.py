"""Run the reference converter (clip_to_psd.py, MIT, fetched by fetch_corpus.sh) in isolated mode with the user
site-packages (Pillow). Usage: python3 -I tests/run_ref.py /path/clip_to_psd.py in.clip -o out.psd"""
import sys, site, runpy
sys.path.append(site.getusersitepackages())
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
