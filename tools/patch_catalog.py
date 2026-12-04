# -*- coding: utf-8 -*-
"""Заменяет блоки basis в src/catalog.ts на полные формулировки из tmp/basis_lines.json."""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bl = json.load(open(os.path.join(ROOT, "tmp", "basis_lines.json"), encoding="utf-8"))
path = os.path.join(ROOT, "src", "catalog.ts")
s = open(path, encoding="utf-8").read()

count = 0
out = s
for code, lines in bl.items():
    pat = re.compile(r'(code: "%s",.*?basis: \[)(.*?)(\n    \],)' % re.escape(code), re.S)
    m = pat.search(out)
    if not m:
        print("!! не найден basis для", code)
        continue
    body = "".join('\n      "%s",' % l.replace('"', '\\"') for l in lines)
    out = out[: m.start(2)] + body + out[m.end(2) :]
    count += 1

open(path, "w", encoding="utf-8").write(out)
print("заменено блоков basis:", count)
