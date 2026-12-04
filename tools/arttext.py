#!/usr/bin/env python3
"""Достаёт заголовок и первые абзацы текста статьи со страницы ГАРАНТ."""
import json, re, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from fetch_norm import fetch

def clean(h):
    h = re.sub(r"<script.*?</script>", " ", h, flags=re.S)
    h = re.sub(r"<style.*?</style>", " ", h, flags=re.S)
    h = re.sub(r"<br\s*/?>", "\n", h)
    h = re.sub(r"</p>", "\n", h)
    h = re.sub(r"<[^>]+>", "", h)
    import html as H
    h = H.unescape(h)
    h = re.sub(r"[ \t\xa0]+", " ", h)
    h = re.sub(r"\n\s*\n+", "\n", h)
    return h.strip()

def extract(url):
    h = fetch(url)
    m = re.search(r"<h1[^>]*>(.*?)</h1>", h, re.S)
    title = clean(m.group(1)) if m else ""
    # содержимое статьи: блоки <div class="block s_..."> с <p>
    paras = []
    for pm in re.finditer(r'<p id="p_[^"]*" class="s_[^"]*"[^>]*>(.*?)</p>', h, re.S):
        t = clean(pm.group(1))
        if t:
            paras.append(t)
    return title, paras[:6], url

if __name__ == "__main__":
    arts = json.load(open("tmp/artifacts.json", encoding="utf-8"))
    out = {}
    for k, v in arts.items():
        try:
            title, paras, u = extract(v["url"])
            out[k] = {"title": title, "paras": paras, "url": u}
            print(k, "|", title[:70], "|", (paras[0][:90] if paras else "NO-PARA"), flush=True)
        except Exception as e:
            print(k, "ERR", e, flush=True)
    json.dump(out, open("tmp/arttext.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
