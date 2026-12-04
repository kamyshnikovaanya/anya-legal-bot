#!/usr/bin/env python3
"""Собирает заголовки и начало текста статей для плана ссылок."""
import json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from acts import PLAN, EXTRA, ACTS
from fetch_norm import fetch

ARTS = json.load(open("/workspace/legal-bot/tmp/articles.json", encoding="utf-8"))
IDX = json.load(open("/tmp/index.json", encoding="utf-8"))
# garant id -> short
BYID = {}
for short, meta in ACTS.items():
    BYID[meta[3]] = short
EXTRAID = {"10104469": "Конвенция ООН 1980"}

def url_for(short, art):
    d = ARTS.get(short, {})
    if art in d:
        return d[art][0]
    gid = ACTS[short][3]
    blk = IDX.get(gid)
    if blk:
        e = blk["arts"].get(art)
        if e and e[1]:
            return "https://base.garant.ru" + e[1]
    return None

def h1_text(url):
    h = fetch(url)
    m = re.search(r"<h1[^>]*>(.*?)</h1>", h, re.S)
    title = re.sub(r"<[^>]+>", " ", m.group(1)) if m else ""
    title = re.sub(r"\s+", " ", title).strip()
    # текст статьи: между заголовком и следующим h1/ Поделиться
    i = h.find("Поделиться документом")
    body = h if i < 0 else h[:i]
    body = re.sub(r"<script.*?</script>", " ", body, flags=re.S)
    body = re.sub(r"<[^>]+>", " ", body)
    import html as H
    body = H.unescape(body)
    body = re.sub(r"\s+", " ", body).strip()
    j = body.find(title[:40]) if title else -1
    if j >= 0:
        body = body[j:]
    return title, body[:900], url

def main():
    pairs = []
    for plan in list(PLAN.values()) + [[e] for e in EXTRA]:
        for short, lst in plan:
            for art, part in lst:
                if art is None:
                    continue
                pairs.append((short, art, part))
    out = {}
    missing = []
    for short, art, part in pairs:
        key = f"{short}|{art}|{part or ''}"
        if key in out:
            continue
        u = url_for(short, art)
        if not u:
            missing.append(key)
            continue
        try:
            title, body, u = h1_text(u)
        except Exception as e:
            missing.append(key + " ERR " + str(e))
            continue
        out[key] = {"url": u, "title": title, "body": body}
        print(key, "|", title[:80], flush=True)
    json.dump(out, open("/workspace/legal-bot/tmp/artifacts.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("MISSING:", missing)

main()
