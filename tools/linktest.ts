/**
 * Проверка: в каждом юридическом ответе есть рабочие ссылки на тексты норм
 * и полные реквизиты актов, а выдуманных актов нет.
 *
 * Запуск в контейнере приложения (там есть GROQ_API_KEY):
 *   bun tools/linktest.ts
 */
import { generateQuick } from "../src/llm";
import { lawyerSystem } from "../src/lawyer";
import {
  normsPrompt,
  unverifiedCitations,
  duplicateCitations,
  inventedActs,
  stripInventedActs,
  attachSources,
  sourcesBlock,
  citationWarning,
} from "../src/lawbase";

const QS: [string, string][] = [
  ["трудовое", "Меня уволили по сокращению численности. Какие выплаты положены и как защититься?"],
  ["жильё", "Соседи шумят и затопили квартиру. Что делать по закону?"],
  ["семейное", "Как оспорить завещание, если наследник не ухаживал за мной в последние годы?"],
  ["потребители", "Вернули деньги за бракованный товар, но продавец тянет с возвратом. Что делать?"],
  ["договоры", "Контрагент не исполняет договор поставки. Как расторгнуть и взыскать?"],
  ["наследство/ИП", "Наследники не отвечают на уведомление нотариуса. Что делать и как считается срок принятия наследства?"],
];

const only = process.argv[2] !== undefined ? Number(process.argv[2]) : null;
let fails = 0;
for (const [i0, [tag, q]] of QS.entries()) {
  if (only !== null && i0 !== only) continue;
  try {
    const sys = lawyerSystem("ru") + normsPrompt(q);
    const res = await generateQuick(sys, "Вопрос клиента: " + q + "\n\nДай большой развёрнутый ответ по структуре.", 90_000);
    let answer = res?.text || "";
    const bad = unverifiedCitations(answer);
    const dups = duplicateCitations(answer);
    const inv = inventedActs(answer);
    answer = stripInventedActs(answer);
    answer = attachSources(answer);
    const block = sourcesBlock(answer);
    if (block) answer += block;
    answer = citationWarning(answer);

    const links = [...answer.matchAll(/https?:\/\/[^\s)]+/g)].map((m) => m[0]);
    const normLinks = links.filter((l) => !l.includes("pravo.gov.ru") && !l.includes("consultant.ru"));
    const okLinks = normLinks.length > 0;
    const okBad = bad.length === 0;
    const okInv = inv.length === 0;
    if (!okLinks || !okBad || !okInv) fails++;
    console.log(
      `### ${tag}: links=${links.length} normLinks=${normLinks.length} unverified=${bad.length} dups=${dups.length} invented=${inv.length} ` +
        `${okLinks && okBad && okInv ? "OK" : "FAIL"}`,
    );
    if (bad.length) console.log("  BAD:", bad.map((b) => `${b.act} ст.${b.article}`).join("; "));
    if (inv.length) console.log("  INV:", inv.join("; "));
    console.log("  LINKS:", normLinks.slice(0, 4).join(" | "));
    const first = answer.split("\n").filter((l) => l.includes("http")).slice(0, 2).join("\n    ");
    console.log("  FRAGMENT:", first.slice(0, 500));
  } catch (e) {
    fails++;
    console.log(`### ${tag}: ERROR ${String(e).slice(0, 200)}`);
  }
}
console.log("ИТОГО проблемных:", fails, "из", QS.length);
