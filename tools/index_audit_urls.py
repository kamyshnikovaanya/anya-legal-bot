#!/usr/bin/env python3
"""Собирает все ссылки из bases-audit.md, скачивает их и строит индекс:
url -> акт, статья, заголовок, начало текста."""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
from fetch_norm import text_of  # noqa: E402

SRC = "/workspace/files/out/legal/bases-audit.md"
OUT = "/workspace/legal-bot/tmp/norms_index.json"

text = open(SRC, encoding="utf-8").read()
urls = []
for u in re.findall(r"https?://[^\s|)]+", text):
    u = u.rstrip(".,;")
    if u not in urls:
        urls.append(u)
print("urls:", len(urls), flush=True)

idx = {}
if os.path.exists(OUT):
    idx = json.load(open(OUT, encoding="utf-8"))

for n, u in enumerate(urls, 1):
    if u in idx:
        continue
    try:
        t = text_of(u)
    except Exception as e:  # noqa: BLE001
        idx[u] = {"error": str(e)}
        continue
    # акт из «хлебных крошек»
    m = re.search(r"Главная\s+(.{5,200}?)\s+(?:Часть|Раздел|Глава|Статья)", t)
    act = m.group(1) if m else ""
    i = t.find("Статья")
    # пропускаем оглавление: берём последнее вхождение «Статья N. Заголовок» перед «Поделиться документом»
    j = t.find("Поделиться документом")
    seg = t[j - 400 : j] if j > 0 else t[:400]
    head = re.findall(r"Статья\s+([\d.]+)\.\s+([^.]{3,150})", seg)
    art, title = (head[-1] if head else ("", ""))
    body = t[j + 16 : j + 2600] if j > 0 else t[i : i + 2600]
    idx[u] = {"act": act, "article": art, "title": title.strip(), "body": body.strip()}
    if n % 10 == 0:
        print(n, "/", len(urls), flush=True)
        json.dump(idx, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

json.dump(idx, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("done", len(idx))
