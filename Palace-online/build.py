"""Builds public/index.html from the page template, the solo game's stylesheet, the music engine and the client.
Run:  python3 build.py
"""
import re, pathlib

here = pathlib.Path(__file__).parent
solo = (here.parent / 'palace' / 'palace.src.html')
if not solo.exists():
    solo = here / 'solo.src.html'          # copy kept in this folder when the solo project isn't next door

css = re.search(r'<style>(.*?)</style>', solo.read_text(encoding='utf-8'), re.S).group(1)
tpl = (here / 'index.src.html').read_text(encoding='utf-8')
music = (here / 'music.js').read_text(encoding='utf-8')
client = (here / 'client.js').read_text(encoding='utf-8')

out = (tpl.replace('/*BASECSS*/', css)
          .replace('/*MUSIC*/', music)
          .replace('/*CLIENT*/', client))
for marker in ('/*BASECSS*/', '/*MUSIC*/', '/*CLIENT*/'):
    assert marker not in out, marker
(here / 'public').mkdir(exist_ok=True)
(here / 'public' / 'index.html').write_text(out, encoding='utf-8')
print('built public/index.html', len(out), 'bytes')
