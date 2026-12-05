import { readFileSync } from "node:fs";
import { checkQuality } from "../src/lawyer";
import { inventedActs, detectIndustry, relevantNorms, loadLawbase } from "../src/lawbase";

const WANT: Record<string, string[][]> = {
  "Труд": [["ТК РФ", "197-ФЗ"]],
  "Возврат товара": [["ЗоЗПП", "2300-1"]],
  "Расписка": [["ГК РФ", "51-ФЗ"]],
  "Алименты": [["СК РФ", "223-ФЗ"]],
  "ЖКХ": [["ЖК РФ", "188-ФЗ"]],
  "Подрядчик": [["ГК РФ", "14-ФЗ"]],
  "Наследство": [["ГК РФ", "51-ФЗ"]],
  "IP": [["ГК РФ", "51-ФЗ"]],
  "Налоги": [["НК РФ", "146-ФЗ", "117-ФЗ"]],
  "Персональные данные": [["152-ФЗ"]],
};
const base = loadLawbase();

const AREAS = ["Труд","Возврат товара","Расписка","Алименты","ЖКХ","Подрядчик","Наследство","IP","Налоги","Персональные данные"];
const out: any[] = [];
for (const a of AREAS) {
  const ans = readFileSync(`/tmp/audit10_${a}.txt`, "utf-8");
  const q = checkQuality(ans);
  const noUrls = ans.replace(/https?:\/\/\S+/g, "");
  const lat = (noUrls.match(/[A-Za-z]/g) || []).length;
  const cyr = (noUrls.match(/[а-яёА-ЯЁ]/g) || []).length;
  const ind = detectIndustry(a);
  const picked = relevantNorms(a);
  const shorts = new Set(picked.map((n) => n.short));
  const nums = new Set(picked.map((n) => n.num));
  const industryOk = (WANT[a] || []).every((g) =>
    g.some((w) => shorts.has(w) || nums.has(w) || [...shorts].some((sh) => sh.startsWith(w)) || [...nums].some((n) => n.startsWith(w))),
  );
  out.push({
    area: a,
    industry: ind?.id || "-",
    industryOk,
    normActs: [...new Set(picked.map((n) => n.short))].join(", "),
    invented: inventedActs(ans).length,
    pravo: ans.includes("pravo.gov.ru/proxy/ips/"),
    cons: ans.includes("consultant.ru/search/"),
    norms: q.norms,
    docs: q.hasDocuments,
    where: q.hasAppeal,
    conseq: q.hasConsequences,
    result: q.hasResult,
    risks: q.hasRisks,
    price: q.hasPrice,
    words: q.words,
    latin: +(cyr ? lat / (lat + cyr) : 1).toFixed(3),
    cot: /(^|\n)\s*(we need|let me|i need to|think|reasoning)/i.test(ans),
    issues: q.issues,
  });
}
console.log(JSON.stringify(out, null, 1));
const s = (k: string) => out.filter((r) => r[k]).length;
console.log("выдуманных:", out.reduce((a, r) => a + r.invented, 0),
  "| обе ссылки:", out.filter((r) => r.pravo && r.cons).length + "/10",
  "| документы:", s("docs") + "/10", "| обращения:", s("where") + "/10",
  "| последствия:", s("conseq") + "/10", "| результат:", s("result") + "/10",
  "| риски:", s("risks") + "/10", "| цена:", s("price") + "/10",
  "| 800-1500 слов:", out.filter((r) => r.words >= 800 && r.words <= 1500).length + "/10",
  "| латиница<5%:", out.filter((r) => r.latin < 0.05).length + "/10",
  "| отраслевые нормы:", out.filter((r) => r.industryOk).length + "/10",
  "| без CoT:", out.filter((r) => !r.cot).length + "/10");
