#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Собирает новые записи базы норм из официальных страниц ГАРАНТ (base.garant.ru),
которые лежат в tmp/norm2/pages/*.html и tmp/norm2/12148567_*.html.

Для каждой статьи разбираются блоки с текстом: части статьи («1. …») и пункты
статьи («1) …», «2.1) …»). Из них формируются записи базы с точными
реквизитами: название акта, дата, номер, статья, часть статьи, пункт,
каноническая ссылка на официальный текст.

Запуск: python3 tools/build_norm_entries.py
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = os.path.join(ROOT, "tmp", "norm2", "pages")
PAGES152 = os.path.join(ROOT, "tmp", "norm2")
OUT = os.path.join(ROOT, "tmp", "norm2", "new_entries.json")

# doc id -> (act, short, date, num, code_part, aliases)
DOCS = {
    "10164072": (
        "Гражданский кодекс Российской Федерации (часть вторая) от 26.01.1996 № 14-ФЗ",
        "ГК РФ", "26.01.1996", "14-ФЗ", "2",
        ["Гражданский кодекс Российской Федерации (часть вторая) от 26.01.1996 № 14-ФЗ",
         "Гражданский кодекс Российской Федерации", "ГК РФ"],
    ),
    "10900200": (
        "Налоговый кодекс Российской Федерации (часть первая) от 31.07.1998 № 146-ФЗ",
        "НК РФ", "31.07.1998", "146-ФЗ", "1",
        ["Налоговый кодекс Российской Федерации (часть первая) от 31.07.1998 № 146-ФЗ",
         "Налоговый кодекс Российской Федерации", "НК РФ"],
    ),
    "10105807": (
        "Семейный кодекс Российской Федерации от 29.12.1995 № 223-ФЗ",
        "СК РФ", "29.12.1995", "223-ФЗ", "",
        ["Семейный кодекс Российской Федерации от 29.12.1995 № 223-ФЗ",
         "Семейный кодекс Российской Федерации", "СК РФ"],
    ),
    "12138291": (
        "Жилищный кодекс Российской Федерации от 29.12.2004 № 188-ФЗ",
        "ЖК РФ", "29.12.2004", "188-ФЗ", "",
        ["Жилищный кодекс Российской Федерации от 29.12.2004 № 188-ФЗ",
         "Жилищный кодекс Российской Федерации", "ЖК РФ"],
    ),
    "12125268": (
        "Трудовой кодекс Российской Федерации от 30.12.2001 № 197-ФЗ",
        "ТК РФ", "30.12.2001", "197-ФЗ", "",
        ["Трудовой кодекс Российской Федерации от 30.12.2001 № 197-ФЗ",
         "Трудовой кодекс Российской Федерации", "ТК РФ"],
    ),
    "12128809": (
        "Гражданский процессуальный кодекс Российской Федерации от 14.11.2002 № 138-ФЗ",
        "ГПК РФ", "14.11.2002", "138-ФЗ", "",
        ["Гражданский процессуальный кодекс Российской Федерации от 14.11.2002 № 138-ФЗ",
         "Гражданский процессуальный кодекс Российской Федерации", "ГПК РФ"],
    ),
    "12148567": (
        "Федеральный закон от 27.07.2006 № 152-ФЗ «О персональных данных»",
        "ФЗ № 152-ФЗ", "27.07.2006", "152-ФЗ", "",
        ["Федеральный закон от 27.07.2006 № 152-ФЗ «О персональных данных»",
         "Федеральный закон «О персональных данных»",
         "Федеральный закон о персональных данных",
         "152-ФЗ", "ФЗ № 152-ФЗ"],
    ),
}

# НК РФ: глава 23 — ст. 207…217 в части первой, ст. 218…232 в части второй.
NK_PART2 = {"224", "228", "229"}
NK_ACT2 = (
    "Налоговый кодекс Российской Федерации (часть вторая) от 05.08.2000 № 117-ФЗ",
    "НК РФ", "05.08.2000", "117-ФЗ", "2",
    ["Налоговый кодекс Российской Федерации (часть вторая) от 05.08.2000 № 117-ФЗ",
     "Налоговый кодекс Российской Федерации", "НК РФ"],
)

PART_RE = re.compile(r"^(\d+)\.\s+(.*)$", re.S)
POINT_RE = re.compile(r"^(\d+(?:\.\d+)?)\)\s+(.*)$", re.S)
NOISE = re.compile(
    r"(Информация об изменениях:|См\. предыдущую редакцию|См\. также предыдущую редакцию|"
    r"ГАРАНТ:|Изменения вступают в силу)",
    re.I,
)


def strip_tags(html):
    txt = re.sub(r"<[^>]+>", " ", html)
    for a, b in (("&nbsp;", " "), ("&laquo;", "«"), ("&raquo;", "»"),
                 ("&quot;", '"'), ("&amp;", "&"), ("&#39;", "'")):
        txt = txt.replace(a, b)
    return re.sub(r"\s+", " ", txt).strip()


def load(path):
    with open(path, "rb") as f:
        raw = f.read()
    try:
        return raw.decode("cp1251")
    except UnicodeDecodeError:
        return raw.decode("utf-8", "replace")


def article_blocks(html):
    i = html.find('id="doc_content"')
    if i == -1:
        return []
    seg = html[i:]
    parts = re.split(r'(<div id="block_[^"]+"[^>]*>)', seg)
    out = []
    for j in range(1, len(parts), 2):
        bid = re.search(r'id="block_([^"]+)"', parts[j])
        if not bid:
            continue
        body = parts[j + 1] if j + 1 < len(parts) else ""
        out.append((bid.group(1), strip_tags(body)))
    return out


def canonical(html):
    m = re.search(r'<link rel="canonical" href="([^"]+)"', html)
    return m.group(1) if m else ""


def heading_of(html):
    t = re.search(r"<title>(.*?)</title>", html, re.S)
    title = strip_tags(t.group(1)) if t else ""
    m = re.match(r"Статья\s+[\d.]+\.\s*(.*?)\.\s", title)
    if m:
        return m.group(1).strip()
    m = re.match(r"Статья\s+[\d.]+\.\s*(.*)$", title)
    return m.group(1).split(". ")[0].strip() if m else title[:120]


def clean_unit(text):
    return re.sub(r"\s+", " ", NOISE.sub(" ", text)).strip()


def article_paragraphs(html, article):
    """Тексты абзацев статьи: блоки, у которых заголовок — «Статья N. …»."""
    i = html.find('id="doc_content"')
    if i == -1:
        return []
    seg = html[i:]
    blocks = re.split(r'(<div id="block_[^"]+"[^>]*>)', seg)
    out = []
    inside = False
    for j in range(1, len(blocks), 2):
        head = blocks[j]
        body = blocks[j + 1] if j + 1 < len(blocks) else ""
        gtitle = re.search(r'gtitle="([^"]*)"', head)
        title = gtitle.group(1) if gtitle else ""
        m = re.match(r"Статья\s+([\d.]+)", title)
        num = m.group(1).rstrip(".") if m else None
        if num is not None:
            if num == article:
                inside = True
            else:
                if inside:
                    break
                continue
        if not inside:
            continue
        for mm in re.finditer(r'<p[^>]*id="p_[^"]*"[^>]*>(.*?)</p>', body, re.S):
            t = clean_unit(strip_tags(mm.group(1)))
            if t:
                out.append(t)
    return out


def units_for(html, article):
    """Части статьи («1. …») и пункты статьи («1) …», «2.1) …»)."""
    paras = article_paragraphs(html, article)
    if not paras:
        return False, []
    # первая содержательная абзац — заголовок статьи
    head_i = 0
    for i, t in enumerate(paras):
        if re.match(r"Статья\s+" + re.escape(article) + r"\b", t):
            head_i = i
            break
    body = paras[head_i + 1:]
    parts = []
    current_part = ""
    for text in body:
        if NOISE.search(text) or re.match(r"(См\.|ГАРАНТ:|Изменения вступают)", text):
            continue
        mp = PART_RE.match(text)
        if mp:
            current_part = mp.group(1)
            parts.append({"apart": current_part, "point": "", "text": mp.group(2).strip()})
            continue
        mq = POINT_RE.match(text)
        if mq:
            parts.append({"apart": current_part, "point": mq.group(1), "text": mq.group(2).strip()})
            continue
        if not current_part and not any(p["point"] for p in parts):
            parts.append({"apart": "", "point": "", "text": text})
    return True, parts


def main():
    entries = []
    files = []
    for name in sorted(os.listdir(PAGES)):
        if name.endswith(".html"):
            files.append(os.path.join(PAGES, name))
    for name in sorted(os.listdir(PAGES152)):
        if name.startswith("12148567_") and name.endswith(".html"):
            files.append(os.path.join(PAGES152, name))

    for path in files:
        base = os.path.basename(path)[:-5]
        doc, _, art = base.partition("_")
        html = load(path)
        ok, units = units_for(html, art)
        if not ok or not units:
            print("SKIP:", base)
            continue
        act, short, date, num, part, aliases = DOCS[doc]
        if doc == "10900200" and art in NK_PART2:
            act, short, date, num, part, aliases = NK_ACT2
        head = heading_of(html)
        url = canonical(html)
        art_text = ""
        for u in units:
            if not u["apart"] and not u["point"]:
                art_text = u["text"]
                break
        if not art_text:
            art_text = units[0]["text"]
        base_entry = {
            "act": act, "short": short, "date": date, "num": num,
            "article": art, "part": part, "apart": "", "point": "",
            "text": art_text[:220], "heading": head, "aliases": aliases, "url": url,
        }
        entries.append(base_entry)
        for u in units:
            if not u["apart"] and not u["point"]:
                continue
            e = dict(base_entry)
            e["apart"] = u["apart"]
            e["point"] = u["point"]
            e["text"] = u["text"][:220]
            entries.append(e)

    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(entries, f, ensure_ascii=False, indent=1)
    print("entries:", len(entries), "->", OUT)


if __name__ == "__main__":
    main()
