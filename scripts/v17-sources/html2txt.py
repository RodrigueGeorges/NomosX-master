import re, html as htmllib, sys, os

def extract(path):
    raw = open(path, encoding='utf8', errors='replace').read()
    raw = re.sub(r'<script[^>]*>.*?</script>', ' ', raw, flags=re.S | re.I)
    raw = re.sub(r'<style[^>]*>.*?</style>', ' ', raw, flags=re.S | re.I)
    raw = re.sub(r'<noscript[^>]*>.*?</noscript>', ' ', raw, flags=re.S | re.I)
    raw = re.sub(r'<!--.*?-->', ' ', raw, flags=re.S)
    txt = re.sub(r'<[^>]+>', ' ', raw)
    txt = htmllib.unescape(txt)
    txt = txt.replace('\u00a0', ' ')
    txt = re.sub(r'[ \t]+', ' ', txt)
    txt = re.sub(r'\n\s*\n+', '\n', txt)
    return txt

for name in sys.argv[1:]:
    out = extract(name + '.html')
    open(name + '.txt', 'w', encoding='utf8').write(out)
    print(name, len(out))
