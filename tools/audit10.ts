/**
 * Повторный аудит по 10 пунктам Анны: 10 юридических вопросов через полный
 * конвейер (LLM → сверка цитат → вычистка выдуманных актов → качество →
 * источники → ссылки). Печатает таблицу: вопрос → выдуманные акты, обе ссылки,
 * отраслевые нормы, блоки (куда обращаться / документы / последствия / как добиться).
 *
 * Запуск: GROQ_API_KEY=... bun tools/audit10.ts
 */
import { writeFileSync } from "node:fs";
import { generateLong } from "../src/llm";
import { lawyerSystem, checkQuality, qualityFixPrompt } from "../src/lawyer";
import {
  normsPrompt,
  citationWarning,
  inventedActs,
  inventedActsPrompt,
  stripInventedActs,
  citationFixPrompt,
  duplicateFixPrompt,
  duplicateCitations,
  unverifiedCitations,
  attachSources,
  sourcesBlock,
  loadLawbase,
  relevantNorms,
  detectIndustry,
} from "../src/lawbase";
import { sanitizePost } from "../src/posttext";
import { fillMissingBlocks, degradedLegalAnswer } from "../src/degrade";

/** Добираем недостающие блоки по нормам из базы — ровно как в боте. */
function fillBlocks(ans: string, topic: string): string {
  return fillMissingBlocks(ans, topic, (a) => {
    const q = checkQuality(a);
    return {
      hasDocuments: q.hasDocuments,
      hasAppeal: q.hasAppeal,
      hasConsequences: q.hasConsequences,
      hasRisks: q.hasRisks,
      hasResult: q.hasResult,
      hasPrice: q.hasPrice,
    };
  });
}

const QUESTIONS: [string, string, string[][]][] = [
  ["Труд", "Меня уволили по статье за прогул, хотя прогула я не совершал. Как оспорить увольнение и восстановиться на работе?", [["ТК РФ", "197-ФЗ"]]],
  ["Возврат товара", "Купил смартфон, через месяц он сломался, магазин отказывается менять товар. Какие нормы применить и что делать по закону о защите прав потребителей?", [["ЗоЗПП", "2300-1"]]],
  ["Расписка", "Должник написал расписку о долге 150 000 рублей и не возвращает. Какие нормы применить, как взыскать долг?", [["ГК РФ", "51-ФЗ"]]],
  ["Алименты", "Муж не платит алименты 8 месяцев. Как взыскать алименты на ребёнка через суд и что для этого нужно?", [["СК РФ", "223-ФЗ"]]],
  ["ЖКХ", "Сосед сверху делает ремонт ночью и громко сверлит, шумит до утра. Какие нормы ЖКХ применить и куда жаловаться?", [["ЖК РФ", "188-ФЗ"]]],
  ["Подрядчик", "Подрядчик взял предоплату за ремонт кухни 40 000 рублей и пропал, работу не начал. Какие нормы о подряде применить и как вернуть деньги?", [["ГК РФ", "14-ФЗ"]]],
  ["Наследство", "Умерла мама, есть завещание в пользу младшего брата, а я был наследником по закону. Могу ли оспорить завещание?", [["ГК РФ", "51-ФЗ"]]],
  ["IP", "Фотограф опубликовал мои фотографии в интернете без спроса и использует их в рекламе. Как защитить авторские права?", [["ГК РФ", "51-ФЗ"]]],
  ["Налоги", "Сдаю квартиру в аренду как самозанятый, плачу налог. Нужно ли регистрировать доход у ИП и какие налоги положены по НК РФ?", [["НК РФ", "146-ФЗ", "117-ФЗ"]]],
  ["Персональные данные", "Интернет-магазин передал мои персональные данные третьему лицу без согласия. Какие нормы о персональных данных применить и куда обратиться?", [["152-ФЗ"]]],
];

const base = loadLawbase();
const hasAct = (num: string) => base.filter((n) => n.num === num).length;

/** Нормы своей отрасли: в подборе должны быть акты отрасли вопроса. */
function industryOk(q: string, want: string[][]): boolean {
  const ind = detectIndustry(q);
  if (!ind) return false;
  const picked = relevantNorms(q);
  if (!picked.length) return false;
  const shorts = new Set(picked.map((n) => n.short));
  const nums = new Set(picked.map((n) => n.num));
  // want — группы синонимов одного акта: достаточно совпадения любого из них.
  return want.every((group) =>
    group.some(
      (w) =>
        shorts.has(w) ||
        nums.has(w) ||
        [...shorts].some((sh) => sh.startsWith(w)) ||
        [...nums].some((n) => n.startsWith(w)),
    ),
  );
}

/** Текст до добирания блоков — чтобы видеть, что дала сама модель. */
let lastModelText = "";

async function answer(q: string) {
  const sys = lawyerSystem("ru" as any) + normsPrompt(q);
  const user = "Вопрос клиента:\n" + q;
  const t0 = Date.now();
  let ans = "";
  const res = await generateLong(sys, user, 150_000, 3000);
  ans = sanitizePost(res?.text || "");
  const bad = unverifiedCitations(ans);
  const dups = duplicateCitations(ans);
  const inv = inventedActs(ans);
  if ((bad.length || dups.length || inv.length) && Date.now() - t0 < 100_000) {
    try {
      const fixed = await generateLong(
        sys + citationFixPrompt(bad) + duplicateFixPrompt(dups) + inventedActsPrompt(inv),
        user,
        90_000,
        3000,
      );
      const cand = sanitizePost(fixed?.text || "");
      if (
        cand.trim().length >= 200 &&
        (unverifiedCitations(cand).length < bad.length ||
          inventedActs(cand).length < inv.length ||
          (duplicateCitations(cand).length < dups.length && !unverifiedCitations(cand).length))
      ) {
        ans = cand;
      }
    } catch {}
  }
  ans = stripInventedActs(ans);
  let quality = checkQuality(ans);
  for (let i = 0; i < 2 && quality.issues.length && Date.now() - t0 < 220_000; i++) {
    try {
      const fixed = await generateLong(sys + qualityFixPrompt(quality), user, 120_000, 3000);
      const cand = stripInventedActs(sanitizePost(fixed?.text || ""));
      if (!cand || cand.length < 200) continue;
      if (unverifiedCitations(cand).length || inventedActs(cand).length) continue;
      const candQ = checkQuality(cand);
      if (candQ.issues.length < quality.issues.length) {
        ans = cand;
        quality = candQ;
      }
    } catch {}
  }
  lastModelText = ans;
  // Как в боте: если модель не ответила (лимит/сбой) — разбор по нормам из базы.
  if (!ans || ans.length < 40) {
    ans = degradedLegalAnswer({
      topic: q,
      source: "вашему обращению",
      note: "Подробную правовую оценку соберу, когда уточните детали: какие документы есть, что именно сделала другая сторона и какой результат вам нужен.",
    });
  }
  // Недостающие обязательные блоки добираем по нормам из базы (как в боте).
  ans = fillBlocks(ans, q);
  ans = attachSources(ans);
  const sb = sourcesBlock(ans);
  if (sb) ans += sb;
  ans = citationWarning(ans);
  ans +=
    "\n\nПроверить актуальную редакцию норм: https://pravo.gov.ru/proxy/ips/?\n" +
    "Поиск КонсультантПлюс: https://www.consultant.ru/search/?q=";
  return ans;
}

const rows: any[] = [];
const only = (process.argv[2] || "").split(",").map((x) => x.trim()).filter(Boolean);
for (const [area, q, want] of QUESTIONS) {
  if (only.length && !only.includes(area)) continue;
  let ans = "";
  let err = "";
  try {
    ans = await answer(q);
  } catch (e) {
    err = String(e).slice(0, 120);
  }
  const inv = inventedActs(ans);
  const pravo = ans.includes("pravo.gov.ru/proxy/ips/");
  const cons = ans.includes("consultant.ru/search/");
  const q2 = checkQuality(ans);
  const qm = checkQuality(lastModelText);
  // латиница без ссылок: в ответе не должно быть английских рассуждений
  const ansNoUrls = ans.replace(/https?:\/\/\S+/g, "");
  const latin = (ansNoUrls.match(/[A-Za-z]/g) || []).length;
  const cyr = (ansNoUrls.match(/[а-яёА-ЯЁ]/g) || []).length;
  const hasCoT = /(^|\n)\s*(we need|let me|i need to|think|reasoning)/i.test(ans);
  const ind = detectIndustry(q);
  const normCount = q2.norms;
  writeFileSync(`/tmp/audit10_${area}.txt`, ans);
  rows.push({
    area,
    industry: ind?.id || "-",
    industryOk: industryOk(q, want),
    invented: inv.length,
    invList: inv.join(", "),
    pravo,
    cons,
    both: pravo && cons,
    normCount,
    docs: q2.hasDocuments,
    where: q2.hasAppeal,
    conseq: q2.hasConsequences,
    result: q2.hasResult,
    risks: q2.hasRisks,
    modelBlocks: {
      documents: qm.hasDocuments,
      where: qm.hasAppeal,
      conseq: qm.hasConsequences,
      result: qm.hasResult,
    },
    latinRatio: cyr ? latin / (latin + cyr) : 1,
    hasCoT,
    price: q2.hasPrice,
    words: q2.words,
    issues: q2.issues,
    err,
  });
  // Пауза между вопросами: лимит Groq — 8000 токенов в минуту.
  await new Promise((r) => setTimeout(r, 70_000));
  const r = rows[rows.length - 1];
  console.log(
    `${area}: отрасль=${r.industry} отраслевыеНормы=${r.industryOk} выдуманных=${r.invented} pravo=${pravo} cons=${cons} норм=${normCount} документы=${r.docs} обращения=${r.where} последствия=${r.conseq} результат=${r.result} риски=${r.risks} цена=${r.price} слов=${r.words} ${err}`,
  );
}

console.log("\nИТОГ:");
console.log(
  `выдуманных актов всего: ${rows.reduce((s, r) => s + r.invented, 0)}; ` +
    `обе ссылки: ${rows.filter((r) => r.both).length}/10; ` +
    `отраслевые нормы: ${rows.filter((r) => r.industryOk).length}/10; ` +
    `документы: ${rows.filter((r) => r.docs).length}/10; ` +
    `обращения: ${rows.filter((r) => r.where).length}/10; ` +
    `последствия: ${rows.filter((r) => r.conseq).length}/10; ` +
    `результат: ${rows.filter((r) => r.result).length}/10; ` +
    `800–1500 слов: ${rows.filter((r) => r.words >= 800 && r.words <= 1500).length}/10; ` +
    `без CoT: ${rows.filter((r) => !r.hasCoT).length}/10; ` +
    `русский (доля латиницы < 5%): ${rows.filter((r) => r.latinRatio < 0.05).length}/10; ` +
    `блоки дала сама модель (все 4): ${rows.filter((r) => r.modelBlocks.documents && r.modelBlocks.where && r.modelBlocks.conseq && r.modelBlocks.result).length}/10`,
);
writeFileSync("/tmp/audit10.json", JSON.stringify(rows, null, 2));
