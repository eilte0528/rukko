#!/usr/bin/env python3
"""Build site/: the public guide and sandbox only (no server code)."""
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent
out = root / 'site'
out.mkdir(exist_ok=True)
read = lambda p: (root / p).read_text()
strip = lambda js: '\n'.join(l.strip() for l in re.sub(r'/\*\*.*?\*/', '', js, flags=re.S).splitlines()
                             if l.strip() and not l.strip().startswith('//'))

engine = read('src/engine.js')
a, b = engine.index('const MONTHS'), engine.index('export function pauseDay')
engine = engine[:a] + engine[b:]

def page(name):
    html = read(name).replace('server/app.css', 'app.css').replace('server/theme.js', 'theme.js').replace('icons/logo.svg', 'logo.svg')
    html = html.replace('href="index.html"', 'href="./"')
    return '\n'.join(l.strip() for l in html.splitlines() if l.strip())

(out / 'index.html').write_text(page('guide.html'))
(out / 'try.html').write_text(page('try.html').replace('href="guide.html"', 'href="./"'))
(out / 'try.js').write_text(strip(read('try.js').replace('./src/engine.js', './engine.js')))
(out / 'engine.js').write_text(strip(engine))
css = re.sub(r'/\*.*?\*/', '', read('server/app.css'), flags=re.S)
# Dashboard and sign-in rules are not used by the public pages.
css = re.sub(r'^\.(dash|auth|pitch|preview|chart|split)\b.*$|^@media\(max-width:(900|820)px\).*?^\}$|^@media\(max-width:900px\).*$|^@media print.*$', '', css, flags=re.M | re.S if False else re.M)
a = css.find('@media(max-width:820px){')
if a >= 0:
    b = css.index('\n}', a)
    css = css[:a] + '@media(max-width:820px){main{padding:18px 14px 48px}}' + css[b + 2:]
(out / 'app.css').write_text('\n'.join(l.strip() for l in css.splitlines() if l.strip()))
(out / 'theme.js').write_text(strip(read('server/theme.js')))
(out / 'logo.svg').write_text(read('icons/logo.svg').strip())
