#!/usr/bin/env python3
"""Скачивает страницу нормативного акта (base.garant.ru и др.) и печатает
заголовок и текст статьи. Кэш — /workspace/legal-bot/tmp/norms/."""
import hashlib
import html
import os
import re
import sys
import time
import urllib.request

CACHE = "/workspace/legal-bot/tmp/norms"
os.makedirs(CACHE, exist_ok=True)


def fetch(url: str) -> str:
    key = hashlib.sha1(url.encode()).hexdigest()
    p = os.path.join(CACHE, key + ".html")
    if os.path.exists(p) and os.path.getsize(p) > 2000:
        return open(p, "rb").read().decode("cp1251", errors="replace")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    raw = urllib.request.urlopen(req, timeout=60).read()
    open(p, "wb").write(raw)
    time.sleep(0.4)
    return raw.decode("cp1251", errors="replace")


def text_of(url: str) -> str:
    h = fetch(url)
    h = re.sub(r"<script.*?</script>", " ", h, flags=re.S)
    h = re.sub(r"<style.*?</style>", " ", h, flags=re.S)
    h = re.sub(r"<[^>]+>", " ", h)
    h = html.unescape(h)
    return re.sub(r"\s+", " ", h)


if __name__ == "__main__":
    for u in sys.argv[1:]:
        t = text_of(u)
        m = re.search(r"(Статья\s+[\d.]+[^.]{0,120}\.)", t)
        i = t.find("Статья")
        print("=" * 100)
        print(u)
        print(t[i : i + 1800] if i >= 0 else t[:1500])
