import hashlib
src, dst = "scripts/v18-note.md", "scripts/v19-note.md"
b = open(src, "r", encoding="utf-8", newline="").read()
assert hashlib.sha256(b.encode()).hexdigest() == "dabc5378db2e9f3d94f612e5bc7a19dab33745a9fb18cf0794b0d01035a9d029"
R = [
 ("NomosX, 29 December 2026.", "NomosX, 30 December 2026."),
 ("The Accords rested on one bet: fear of Iran would bring Arab capitals and Israel into a shared security order. The year 2026 tested that bet. War came, and Riyadh turned to Ankara and Islamabad.",
  "The Accords carried a strategic hope, above all in Washington: fear of Iran would draw Gulf capitals and Israel into a shared security order. The year 2026 tested that hope. War came, and Riyadh deepened its ties with Islamabad and added Ankara."),
 ("- **Riyadh signed elsewhere.** On 7 August it concluded a joint defence agreement with Turkey and Pakistan. An armed attack on one party counts as an attack on all three [2].",
  "- **Riyadh signed elsewhere.** It already had a mutual-defence pact with Pakistan, signed in September 2025 [10]. On 7 August 2026 it concluded a joint defence agreement with Turkey and Pakistan. An armed attack on one party counts as an attack on all three [2]."),
 ("killed thirteen people [1].",
  "killed thirteen people [1].\n- **The new pact was used.** The three states activated it on 5 October [1]. Pakistan has since announced a troop deployment to Saudi Arabia, but has said its forces will not cross into Yemen [11]."),
 ("did not contain Trump's condition [9].",
  "did not contain Trump's condition [9]. A Saudi source told AFP that normalization was not part of the signed deal [12]."),
 ("| Untested in a major war |", "| Reluctance to fight in Yemen |"),
 ("The ranges are wide, and our estimate sits at the cautious end of the one for accession. Treat 80% as a judgement, not a measurement.",
  "The ranges are wide. Our 80% sits at the top of its range, and our 17% near the bottom of its own. Treat both as judgements, not measurements."),
]
for old, new in R:
    assert b.count(old) == 1, old
    b = b.replace(old, new)
b = b.rstrip("\n") + """
10. Al Jazeera and Reuters, 17 September 2025. Press. https://aljazeera.com/news/2025/9/17/saudi-arabia-signs-mutual-defence-pact-with-nuclear-armed-pakistan
11. Al Jazeera, 30 November 2026. Press. https://www.aljazeera.com/news-analysis/2026/11/30/will-pakistans-troops-be-drawn-into-saudi-arabias-conflict-in-yemen
12. The Times of Israel, citing AFP, 12 December 2026. Press. https://www.timesofisrael.com/trump-conditioning-authorization-of-saudi-nuclear-deal-on-israel-normalization-report/
"""
h = hashlib.sha256(b.encode()).hexdigest()
assert h == "09b823523e9db5e6697fd1b80478b1350ee25b56e040d432d4269774a772a226", h
open(dst, "w", encoding="utf-8", newline="").write(b)
print("OK", h)
