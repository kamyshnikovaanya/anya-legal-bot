#!/usr/bin/env python3
"""Проверяет, что все запланированные статьи существуют и у них есть заголовок."""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from acts import ACTS, all_pairs  # noqa: E402
from resolve import act_index  # noqa: E402

out = {}
missing = []
for short, art, part in sorted(all_pairs(), key=lambda x: (x[0], x[1] or "")):
    if art is None:
        continue
    idx = act_index(short)
    if art not in idx:
        missing.append((short, art))
    else:
        out[f"{short}|{art}"] = idx[art]

print("MISSING:", len(missing))
for m in missing:
    print("  ", m)
json.dump(out, open("/workspace/legal-bot/tmp/verified_titles.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("verified:", len(out))
