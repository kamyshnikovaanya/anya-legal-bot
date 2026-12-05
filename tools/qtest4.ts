/**
 * Прогон качества юридических ответов: 15 вопросов из разных отраслей +
 * проверки мультиязычности и целостности базы норм.
 *
 * Запуск: GROQ_API_KEY=... bun tools/qtest4.ts
 */
import { writeFileSync } from "node:fs";
import { generateQuick } from "../src/llm";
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
  extractCitations,
  attachSources,
  sourcesBlock,
  loadLawbase,
} from "../src/lawbase";
import { sanitizePost } from "../src/posttext";

export type QResult = {
  area: string;
  q: string;
  lang: string;
  words: number;
  norms: number;
  steps: number;
  links: number;
  unverified: number;
  dups: number;
  invented: string[];
  docs: boolean;
  risks: boolean;
  price: boolean;
  hasConclusion: boolean;
  answer: string;
  ms: number;
};

const RU_QUESTIONS: [string, string][] = [
  ["Трудовое", "Меня уволили по статье за прогул, но я не совершал прогула. Как оспорить увольнение и восстановиться на работе?"],
  ["Жилищное", "Сосед сверху делает ремонт ночью и громко сверлит. Какие нормы применить и куда жаловаться?"],
  ["Семейное", "Муж не платит алименты 8 месяцев. Как взыскать алименты и что для этого нужно?"],
  ["Наследство", "Умерла мама, есть завещание в пользу младшего брата, а я был наследником по закону. Могу ли оспорить завещание?"],
  ["Потребительское", "Купил смартфон, через месяц он сломался, магазин отказывается менять. Что делать по закону о защите прав потребителей?"],
  ["ДТП", "Сбил пешехода на переходе, виновен, пострадавший требует 500 тысяч. Какие нормы о возмещении вреда здоровью применить и как уменьшить сумму?"],
  ["Налоги", "Сдаю квартиру внаём как самозанятый, плачу налог. Нужно ли регистрировать доход у ИП и какие налоги положены?"],
  ["Административка", "Меня оштрафовали на 5000 рублей за парковку, я считаю штраф незаконным. Как обжаловать постановление?"],
  ["ИП/корпоративное", "Хочу открыть ИП, но не понимаю, какие налоги и отчётность сдавать. С чего начать и что грозит за ошибки?"],
  ["Банковские", "Банк отказал в кредите без объяснения причин и передал мои данные в коллекторское агентство. Что делать?"],
  ["Медправо", "В поликлинике отказали в обследовании, я считаю, что это нарушение. Какие права пациента и куда жаловаться?"],
  ["IP", "Фотограф опубликовал мои фото в интернете без спроса и использует их в рекламе. Как защитить авторские права?"],
  ["Завещание/наследство", "Как составить завещание, чтобы его нельзя было оспорить, и какие документы нужны нотариусу?"],
  ["Международное", "Иностранный заказчик не оплачивает счёт по договору оказания услуг, деньги перевели в валюте. Как взыскать долг?"],
  ["Документы", "Какие документы мне нужны, чтобы подать жалобу в суд на работодателя, и в какой срок её надо подать?"],
];

const LANG_QUESTIONS: [string, string][] = [
  ["de", "Ich wurde unfair gekündigt. Welche Gesetze gelten und wie gehe ich vor?"],
  ["fr", "Mon employeur refuse de me payer mes heures supplémentaires. Que dois-je faire ?"],
  ["be", "Мя звільнілі па неправеднасці і не выплацілі выплаты. Якія законы прымяняюць і як мне дзейнічаць?"],
  ["it", "Il mio datore di lavoro non mi paga le ferie. Quali leggi si applicano e cosa devo fare?"],
  ["pl", "Pracodawca nie wypłacił mi wynagrodzenia. Jakie przepisy mają zastosowanie i co mam zrobić?"],
  ["tr", "İşveren benim ücretimi ödemiyor. Hangi kanunlar geçerli ve ne yapmalıyım?"],
];

async function answer(q: string, lang: "ru" | "en" | string, custom?: string) {
  const sys = lawyerSystem(lang as any, custom) + normsPrompt(q);
  const t0 = Date.now();
  let ans = "";
  try {
    const res = await generateQuick(sys, "Client's question (answer in the language of the question):\n" + q + "\n\nGive a long, detailed answer following the required structure.", 90_000);
    ans = sanitizePost(res?.text || "");
    const bad = unverifiedCitations(ans);
    const dups = duplicateCitations(ans);
    const inv = inventedActs(ans);
    if (bad.length || dups.length || inv.length) {
      const fixed = await generateQuick(
        sys + citationFixPrompt(bad) + duplicateFixPrompt(dups) + inventedActsPrompt(inv),
        "Client's question (answer in the language of the question):\n" + q + "\n\nGive a long, detailed answer following the required structure.",
        60_000,
      );
      const cand = sanitizePost(fixed?.text || "");
      if (
        cand &&
        (unverifiedCitations(cand).length < bad.length ||
          inventedActs(cand).length < inv.length ||
          (duplicateCitations(cand).length < dups.length && !unverifiedCitations(cand).length))
      )
        ans = cand;
    }
    ans = stripInventedActs(ans);
    const q0 = checkQuality(ans);
    if (q0.issues.length) {
      const fixed2 = await generateQuick(
        sys + qualityFixPrompt(q0),
        "Client's question (answer in the language of the question):\n" + q + "\n\nGive a long, detailed answer following the required structure.",
        60_000,
      );
      const cand2 = sanitizePost(fixed2?.text || "");
      if (cand2 && checkQuality(cand2).issues.length < q0.issues.length) ans = stripInventedActs(cand2);
    }
    ans = attachSources(ans);
    const sb = sourcesBlock(ans);
    if (sb) ans += sb;
    ans = citationWarning(ans);
  } catch (e) {
    ans = "ОШИБКА: " + String(e);
  }
  return { ans, ms: Date.now() - t0 };
}

function score(area: string, q: string, lang: string, ans: string, ms: number): QResult {
  const cites = extractCitations(ans);
  const uniq = new Set(cites.map((c) => `${c.act}|${c.article}|${c.point || ""}`));
  const rep = checkQuality(ans);
  return {
    area,
    q,
    lang,
    words: rep.words,
    norms: uniq.size,
    steps: rep.steps,
    links: (ans.match(/https?:\/\//g) || []).length,
    unverified: unverifiedCitations(ans).length,
    dups: duplicateCitations(ans).length,
    invented: inventedActs(ans),
    docs: rep.hasDocuments,
    risks: rep.hasRisks,
    price: rep.hasPrice,
    hasConclusion: /вывод|conclusion|заключение|fazla/i.test(ans.slice(0, 1500)),
    answer: ans,
    ms,
  };
}

const mode = process.argv[2] || "all";
const out: QResult[] = [];

const from = Number(process.argv[3] || 0);
const to = Number(process.argv[4] || 999);
if (mode === "all" || mode === "ru") {
  for (const [area, q] of RU_QUESTIONS.slice(from, to)) {
    const { ans, ms } = await answer(q, "ru");
    const r = score(area, q, "ru", ans, ms);
    out.push(r);
    console.error(
      `[RU] ${area}: слов ${r.words}, норм ${r.norms}, шагов ${r.steps}, ссылок ${r.links}, непровер. ${r.unverified}, дублей ${r.dups}, выдум. ${r.invented.length}`,
    );
    writeFileSync(`/workspace/legal-bot/tmp/q4_${mode}_${from + out.length}.txt`, ans);
  }
}

if (mode === "all" || mode === "lang") {
  for (const [lang, q] of LANG_QUESTIONS.slice(from, to)) {
    const custom = ["it", "pl", "tr"].includes(lang) ? lang : undefined;
    const { ans, ms } = await answer(q, custom ? "ru" : lang, custom);
    const r = score(lang, q, lang, ans, ms);
    out.push(r);
    console.error(
      `[${lang}] слов ${r.words}, норм ${r.norms}, шагов ${r.steps}, ссылок ${r.links}, выдум. ${r.invented.length}`,
    );
    writeFileSync(`/workspace/legal-bot/tmp/q4_${mode}_${from + out.length}.txt`, ans);
  }
}

writeFileSync("/workspace/legal-bot/tmp/q4_results.json", JSON.stringify(out, null, 2));
console.log("saved", out.length);
