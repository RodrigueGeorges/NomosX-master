import hashlib, sys
p = "scripts/v18-note.md"
b = open(p, "rb").read()
def sha(x): return hashlib.sha256(x).hexdigest()
S12_OLD = b"Bahrain, the UAE, Morocco and Sudan moved before any of those terms were met [5]."
S12_NEW = b"They largely left the Palestinian question aside [5]."
S23_OLD = b"The UAE, Bahrain, Morocco and Sudan joined between September 2020 and January 2021 [5]. We found no other Arab state that has joined since."
S23_NEW = b"The UAE and Bahrain signed on 15 September 2020 [5]. Morocco established official ties with Israel in December 2020 [5]. Sudan signed an Accords declaration in January 2021 [5]. We found no other Arab state that has joined since."
S23_ALT = b"We found no Arab state that has joined since January 2021."
STEPS = {
 "A": [(S12_OLD, S12_NEW), (S23_OLD, S23_NEW)],
 "B": [(S23_NEW, S23_ALT)],
}
OK = {"A": "d33591edf6a0a973fa8c122ed60ee71c7b1de9666d5d1bc61a33abcf59b0792f", "B": "d596ff946b5098c9a99fa7b2a861530af769b47dadc3e15a8014fb4af4aeb91f"}
mode = sys.argv[1]
for old, new in STEPS[mode]:
    assert b.count(old) == 1, old
    b = b.replace(old, new)
assert sha(b) == OK[mode], sha(b)
open(p, "wb").write(b)
print("OK", mode, sha(b))
