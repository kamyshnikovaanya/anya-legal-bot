import { generate } from "../src/llm";
import { lawyerSystem } from "../src/lawyer";
import { normsPrompt, unverifiedCitations, extractCitations } from "../src/lawbase";

const q = "Как оспорить завещание, если наследник не ухаживал за мной в последние годы?";
const sys = lawyerSystem("ru") + normsPrompt(q);
const r = await generate(sys, "Вопрос клиента: " + q + "\n\nДай большой развёрнутый ответ по структуре.");
const bad = unverifiedCitations(r.text);
for (const b of bad) console.log("BADRAW:", JSON.stringify(b.raw), b.part);
console.log("----");
for (const line of r.text.split("\n")) {
  if (/ст\.|статья/i.test(line)) console.log("L:", line.slice(0, 220));
}
