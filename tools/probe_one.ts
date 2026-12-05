import { loadLawbase, normsPrompt, relevantNorms } from "../src/lawbase";
import { lawyerSystem } from "../src/lawyer";

const q =
  "Увольнили за прогул, но я отсутствовал по уважительной причине и работодатель не запросил объяснение. Как оспорить увольнение и какие документы нужны?";
const norms = relevantNorms(q, 6);
console.log("норм в подборе:", norms.length);
const normsText = normsPrompt(q);

const groq = process.env.GROQ_API_KEY!;
const maxTokens = Number(process.env.MAXTOK || 6000);
const effort = process.env.EFFORT || "low";
const model = process.env.MODEL || "openai/gpt-oss-120b";

const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${groq}` },
  body: JSON.stringify({
    model,
    messages: [
      { role: "system", content: lawyerSystem("ru") },
      { role: "user", content: `${normsText}\n\nВАЖНО: объём ответа — не менее 900 слов и не более 1400 слов. Пиши развёрнуто, с пояснениями.\n\nВопрос клиента: ${q}` },
    ],
    temperature: 0.4,
    max_tokens: maxTokens,
    reasoning_effort: effort,
  }),
});
const j = await r.json();
if (!j?.choices) {
  console.log("ОШИБКА:", JSON.stringify(j).slice(0, 500));
  process.exit(1);
}
const msg = j.choices[0].message;
console.log("finish_reason:", j.choices[0].finish_reason);
console.log("usage:", JSON.stringify(j.usage));
console.log("content символов:", (msg.content || "").length, "reasoning символов:", (msg.reasoning || "").length);
const text: string = msg.content || "";
console.log("слов:", text.split(/\s+/).filter(Boolean).length);
for (const h of [
  "Вывод",
  "Правовое обоснование",
  "Пошаговый план",
  "Документы",
  "Куда обращаться",
  "Последствия",
  "Риски",
  "Как добиться результата",
  "Итог и услуга",
]) {
  console.log(`  ${text.includes(h) ? "✅" : "❌"} ${h}`);
}
await Bun.write("/tmp/probe_answer.txt", text);

// вторая попытка: явное требование объёма
