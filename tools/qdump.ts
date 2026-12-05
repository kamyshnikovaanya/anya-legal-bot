import { generate } from "../src/llm";
import { lawyerSystem } from "../src/lawyer";
import { normsPrompt, unverifiedCitations, extractCitations } from "../src/lawbase";
const q = process.argv[2] || "Вернули деньги за бракованный товар, но продавец тянет с возвратом. Что делать?";
const sys = lawyerSystem("ru") + normsPrompt(q);
const r = await generate(sys, "Вопрос клиента: " + q + "\n\nДай большой развёрнутый ответ по структуре.");
console.log("PROVIDER", r.provider, "LEN", r.text.length);
console.log(r.text);
