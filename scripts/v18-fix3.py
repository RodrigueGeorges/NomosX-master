import hashlib
p = "scripts/v18-note.md"
b = open(p, "rb").read()
R = [
 (b"The 2002 Arab Peace Initiative offered Israel normal relations with the Arab states in return for full withdrawal, a Palestinian state with East Jerusalem as its capital, and an agreed solution for refugees [4].",
  b"The 2002 Arab Peace Initiative offered Israel normal relations with the Arab states. In return it asked for full withdrawal, an agreed solution for refugees, and a Palestinian state whose capital would be East Jerusalem [4]."),
 (b"During his campaign, Eisenkot pledged that no Palestinian state would be established under his leadership [7].",
  b"During his campaign, Eisenkot promised that he would not allow a Palestinian state while in office [7]."),
]
for old, new in R:
    assert b.count(old) == 1, old
    b = b.replace(old, new)
h = hashlib.sha256(b).hexdigest()
assert h == "dabc5378db2e9f3d94f612e5bc7a19dab33745a9fb18cf0794b0d01035a9d029", h
open(p, "wb").write(b)
print("OK", h)
