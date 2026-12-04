#!/usr/bin/env python3
"""Нормализованный индекс статей: short -> {article: (url, title)}"""
import json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from resolve import act_index

def norm(a):
    return a.strip().rstrip('.')

def get(short):
    idx = act_index(short)
    out = {}
    for k, v in idx.items():
        n = norm(k)
        if not n:
            continue
        url, title = v
        if not title:
            continue
        out.setdefault(n, (url, title))
    return out

if __name__ == "__main__":
    res = {}
    for short in sys.argv[1:]:
        res[short] = get(short)
        print(short, len(res[short]), file=sys.stderr)
    json.dump(res, open("/workspace/legal-bot/tmp/articles.json","w",encoding="utf-8"), ensure_ascii=False, indent=1)
