import { generate } from "../src/llm";
import { lawyerSystem } from "../src/lawyer";
import { normsPrompt, unverifiedCitations, extractCitations } from "../src/lawbase";

const q = "Вернули деньги за бракованный товар, но продавец тянет с возвратом. Что делать?";
const sys = lawyerSystem("ru") + normsPrompt(q);
const r = await generate(sys, "Вопрос клиента: " + q + "\n\nДай большой развёрнутый ответ по структуре.");
console.log("PROVIDER", r.provider, "len", r.text.length);
for (const line of r.text.split("\n")) {
  if (/ст\.|статья|закон|кодекс/i.test(line)) console.log("L:", line.slice(0, 260));
}
