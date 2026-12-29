import re
h = open('spa-mecca.html', encoding='utf8', errors='replace').read()
# body text lives near offset ~134k (second 'gracious invitation' occurrence)
i = h.rfind('gracious invitation')
seg = h[max(0, i-6000):i+20000]
seg = re.sub(r'\\u([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), seg)
seg = seg.replace('\\n', '\n').replace('\\"', '"').replace('\\u0026', '&')
seg = re.sub(r'<[^>]+>', ' ', seg)
seg = seg.replace('&rsquo;', '\u2019').replace('&amp;', '&')
seg = re.sub(r'[ \t]+', ' ', seg)
seg = re.sub(r'\n\s*\n+', '\n', seg)
open('spa-mecca.txt', 'w', encoding='utf8').write(seg)
print(seg[:8000])
