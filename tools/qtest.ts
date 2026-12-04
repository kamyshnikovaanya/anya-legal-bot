import { generate } from "../src/llm";
import { lawyerSystem } from "../src/lawyer";
import { normsPrompt, unverifiedCitations, extractCitations } from "../src/lawbase";

const QS: [string, string][] = [
  ["удержание", "Сколько могут удержать из зарплаты за недостачу на работе? Какие нормы это регулируют?"],
  ["возврат", "Вернули деньги за бракованный товар, но продавец тянет с возвратом. Что делать?"],
  ["завещание", "Как оспорить завещание, если наследник не ухаживал за мной в последние годы?"],
  ["сокращение", "Меня увольняют по сокращению численности. Какие выплаты положены и как защититься?"],
];

for (const [tag, q] of QS) {
  try {
    const sys = lawyerSystem("ru") + normsPrompt(q);
    const r = await generate(sys, "Вопрос клиента: " + q + "\n\nДай большой развёрнутый ответ по структуре.");
    const cites = extractCitations(r.text);
    const bad = unverifiedCitations(r.text);
    console.log(`### ${tag}: provider=${r.provider} len=${r.text.length} cites=${cites.length} bad=${bad.length}`);
    if (bad.length) console.log("BAD:", bad.map((b) => `${b.act} ст.${b.article} п.${b.point || ""}`).join("; "));
    console.log("LIST:", cites.map((c) => `${c.act} ${c.article ? "ст." + c.article : "п." + c.point}`).join(" | "));
  } catch (e) {
    console.log(`### ${tag}: ERROR ${String(e).slice(0, 120)}`);
  }
}
