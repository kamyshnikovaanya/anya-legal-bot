# -*- coding: utf-8 -*-
"""Сборка assets/lawbase.json и строк basis для каталога.

Источники: tools/lawbase_data.py (реестр актов и планы), tools/lawbase_text.py
(краткие содержания статей), tmp/heads_all.json (официальные заголовки
статей, base.garant.ru).
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from lawbase_data import ACTS, PLAN, EXTRA, part_of, act_repr  # noqa: E402
from lawbase_text import SUMM  # noqa: E402

HEADS = {}
hp = os.path.join(ROOT, "tmp", "heads_all.json")
if not os.path.exists(hp):
    hp = "/workspace/legal-bot-tmp/tmp/heads_all.json"
if os.path.exists(hp):
    HEADS = json.load(open(hp, encoding="utf-8"))


def alias_list(act_id: str, part: str) -> list:
    a = ACTS[act_id]
    al = list(a.get("aliases", []))
    if a.get("date") and a.get("num"):
        al.append(f"от {a['date']} № {a['num']}")
    al.append(a["cite"] if isinstance(a["cite"], str) else a["cite"].get(part or "1", ""))
    return sorted(set(x for x in al if x), key=len, reverse=True)


def act_entry(act_id: str, art: str, pt: str) -> dict:
    part = part_of(act_id, art) if art else ""
    cite = act_repr(act_id, part)
    a = ACTS[act_id]
    if isinstance(a["cite"], dict):
        date, num = a["cite_dates"][part or "1"]
    else:
        date, num = a.get("date", ""), a.get("num", "")
    text = SUMM.get(f"{act_id}|{art}" if art else f"{act_id}|{pt}", "")
    head = ""
    if art:
        h = HEADS.get(act_id, {}).get(art)
        if h:
            head = re.sub(r"^Статья\s+[\d.]+\.\s*", "", h).strip()
    e = {
        "act": cite,
        "short": act_id,
        "date": date,
        "num": num,
        "article": art,
        "part": part,
        "point": pt,
        "text": text,
        "aliases": alias_list(act_id, part),
    }
    if head:
        e["heading"] = head
    return e


def all_pairs():
    pairs = []
    for code, groups in PLAN.items():
        for act_id, arts, points in groups:
            for art in arts:
                pairs.append((act_id, art, ""))
            for pt in points:
                pairs.append((act_id, "", pt))
    for act_id, arts, points in EXTRA:
        for art in arts:
            pairs.append((act_id, art, ""))
        for pt in points:
            pairs.append((act_id, "", pt))
    out, seen = [], set()
    for p in pairs:
        if p in seen:
            continue
        seen.add(p)
        out.append(p)
    return out


def label(act_id: str, art: str, pt: str) -> str:
    if art:
        h = HEADS.get(act_id, {}).get(art)
        if h:
            h = re.sub(r"^Статья\s+[\d.]+\.\s*", "", h).strip()
            return h[0].lower() + h[1:] if h else ""
    return SUMM.get(f"{act_id}|{art}" if art else f"{act_id}|{pt}", "")


def basis_lines(code: str) -> list:
    out = []
    for act_id, arts, points in PLAN[code]:
        for art in arts:
            part = part_of(act_id, art)
            s = f"{act_repr(act_id, part)}, ст. {art}"
            lab = label(act_id, art, "")
            if lab:
                s += f" — {lab}"
            out.append(s)
        for pt in points:
            s = f"{act_repr(act_id, '')}, п. {pt}"
            lab = label(act_id, "", pt)
            if lab:
                s += f" — {lab}"
            out.append(s)
    return out


if __name__ == "__main__":
    missing = []
    entries = []
    for act_id, art, pt in all_pairs():
        key = f"{act_id}|{art}" if art else f"{act_id}|{pt}"
        if key not in SUMM:
            missing.append(key)
        entries.append(act_entry(act_id, art, pt))
    if missing:
        print("НЕТ КРАТКОГО СОДЕРЖАНИЯ:", missing, file=sys.stderr)
    os.makedirs(os.path.join(ROOT, "assets"), exist_ok=True)
    path = os.path.join(ROOT, "assets", "lawbase.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(entries, f, ensure_ascii=False, indent=1)
    print("lawbase.json:", len(entries), "записей ->", path)

    bl = {code: basis_lines(code) for code in PLAN}
    bp = os.path.join(ROOT, "tmp", "basis_lines.json")
    os.makedirs(os.path.dirname(bp), exist_ok=True)
    json.dump(bl, open(bp, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("basis_lines.json:", len(bl), "услуг ->", bp)
