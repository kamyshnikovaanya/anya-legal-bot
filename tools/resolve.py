#!/usr/bin/env python3
"""Резолвер статей: акт -> {номер статьи: (url, заголовок)}.

Обходит индекс акта и вложенные страницы глав/разделов/частей,
так как индекс перечисляет не все статьи.
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from acts import ACTS  # noqa: E402
from fetch_norm import fetch  # noqa: E402

MAP = "/workspace/legal-bot/tmp/act_index.json"
cache = json.load(open(MAP, encoding="utf-8")) if os.path.exists(MAP) else {}

ART_RE = r'<a[^>]+href="(/[0-9]{6,8}/[0-9a-f]{32}/)"[^>]*>(?:<[^>]+>\s*)*Статья\s+([\d.]+)\.?\s*([^<]{0,250})'
SUB_RE = r'<a[^>]+href="(/[0-9]{6,8}/[0-9a-f]{32}/)"[^>]*>(?:<[^>]+>\s*)*((?:Часть|Раздел|Глава|Подраздел)[^<]{0,120})'


def act_index(act: str, max_sub: int = 60):
    key = "A|" + act
    if key in cache:
        return cache[key]
    aid = ACTS[act][3]
    root = f"https://base.garant.ru/{aid}/"
    out = {}
    seen = set()
    queue = [root]
    sub_seen = 0
    while queue and sub_seen < max_sub:
        url = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        try:
            h = fetch(url)
        except Exception as e:
            print("skip", url, e, file=sys.stderr)
            continue
        for href, num, title in re.findall(ART_RE, h):
            title = re.sub(r"\s+", " ", title).strip()
            out.setdefault(num, (("https://base.garant.ru" + href), title))
        subs = re.findall(SUB_RE, h)
        for href, name in subs:
            if any(k in name for k in ("Часть ", "Раздел ", "Глава ", "Подраздел ")):
                u = "https://base.garant.ru" + href
                if u not in seen:
                    queue.append(u)
                    sub_seen += 1
    cache[key] = out
    json.dump(cache, open(MAP, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return out


if __name__ == "__main__":
    act = sys.argv[1]
    idx = act_index(act)
    for a in sys.argv[2:]:
        print(a, "->", idx.get(a))
