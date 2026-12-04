# -*- coding: utf-8 -*-
"""Пересобирает src/basis.ts (дубль каталога) в актуальных формулировках."""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bl = json.load(open(os.path.join(ROOT, "tmp", "basis_lines.json"), encoding="utf-8"))
path = os.path.join(ROOT, "src", "basis.ts")
s = open(path, encoding="utf-8").read()

# соответствие ключей basis.ts кодам каталога
MAP = {
    "diag": "diag",
    "consult30": "consult30",
    "consult_doc": "consult_doc",
    "check": "check_basic",
    "claim": "docs_claim",
    "doc": "docs_template",
    "support": "admin_officer",
    "family": "family_divorce",
    "labor": "labor_dismiss",
    "housing": "housing_rent",
    "inherit": "inherit_will",
    "traffic": "traffic_accident",
    "consumer": "consumer_refund",
    "biz_contract": "corp_contract",
    "biz_debt": "corp_debt",
    "counterparty": "check_extended",
    "template": "docs_template",
    "contract_simple": "docs_custom",
    "claim_biz": "corp_debt",
    "claim_doc": "docs_claim",
    "intl_contract": "intl_contract",
    "corporate": "corp_registration",
    "registration": "corp_registration",
    "tax": "tax_consult",
    "debt": "corp_debt",
    "urgent": "urgent",
    "sub_start": "sub_start",
    "sub_business": "sub_business",
    "sub_premium": "sub_premium",
    "sub_year": "sub_premium",
}

# mna нет в каталоге — собираем вручную из проверенных норм
MNA = [
    "Гражданский кодекс Российской Федерации (часть первая) от 30.11.1994 № 51-ФЗ, ст. 421 — свобода договора",
    "Гражданский кодекс Российской Федерации (часть первая) от 30.11.1994 № 51-ФЗ, ст. 431 — толкование договора",
    "Гражданский кодекс Российской Федерации (часть первая) от 30.11.1994 № 51-ФЗ, ст. 432 — существенные условия договора",
    "Федеральный закон от 08.02.1998 № 14-ФЗ «Об обществах с ограниченной ответственностью», ст. 11 — порядок регистрации общества",
    "Федеральный закон от 26.12.1995 № 208-ФЗ «Об акционерных обществах», ст. 2 — правовое положение акционерного общества",
]


def block(key: str) -> str:
    if key == "mna":
        lines = MNA
    else:
        lines = bl[MAP[key]]
    body = "".join('\n    "%s",' % l.replace('"', '\\"') for l in lines)
    return "  %s: [%s\n  ]," % (key, body)


start = s.index("export const LEGAL_BASIS: Record<string, string[]> = {")
end = s.index("\n};", start) + len("\n};")
new = (
    "export const LEGAL_BASIS: Record<string, string[]> = {\n"
    + "\n".join(block(k) for k in MAP)
    + "\n  mna: ["
    + "".join('\n    "%s",' % l.replace('"', '\\"') for l in MNA)
    + "\n  ],\n};"
)
s = s[:start] + new + s[end:]
open(path, "w", encoding="utf-8").write(s)
print("basis.ts пересобран, ключей:", len(MAP) + 1)
