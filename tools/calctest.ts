/**
 * Проверка калькулятора цены в двух ролях: клиент (рост 3 000 ₽/день ожидания)
 * и Анна (admin: всё бесплатно, роста нет).
 * Запуск: bun tools/calctest.ts
 */
import { calcStep } from "../src/calcroute";
import { calcQuote, moneyFmt } from "../src/pricing";
import { findService } from "../src/catalog";

function show(label: string, step: ReturnType<typeof calcStep>) {
  console.log(`\n--- ${label} ---`);
  if (step.kind === "menu") {
    console.log("(меню)");
    return;
  }
  console.log(step.text);
  if (step.keyboard) {
    console.log("кнопки:", step.keyboard.inline_keyboard.map((r) => r.map((b) => b.text).join(" | ")).join(" / "));
  }
}

for (const role of [
  { name: "КЛИЕНТ (ждёт 2 дня)", isAdmin: false, waitingDays: 2 },
  { name: "АННА (admin)", isAdmin: true, waitingDays: 2 },
]) {
  console.log(`\n======== ${role.name} ========`);
  const cat = calcStep({ ...role, data: "calc:cat:__all" });
  show("шаг 1: отрасли", cat);
  const catId = cat.kind === "text" ? cat.keyboard?.inline_keyboard[0]?.[0]?.callback_data ?? "" : "";
  const svcStep = calcStep({ ...role, data: catId });
  show("шаг 2: услуги", svcStep);
  const svcCb = svcStep.kind === "text" ? svcStep.keyboard?.inline_keyboard[0]?.[0]?.callback_data ?? "" : "";
  const res = calcStep({ ...role, data: svcCb });
  show("шаг 3: расчёт", res);
}

const svc = findService("consult30")!;
const q0 = calcQuote(svc.price, 0);
const q3 = calcQuote(svc.price, 3);
console.log("\nПроверки арифметики:");
console.log(" base:", q0.base, "total(0):", q0.total, "tomorrow(0):", q0.tomorrow);
console.log(" total(3) = base + 3*3000 ?", q3.total === svc.price + 3 * 3000, q3.total);
console.log(" tomorrow(3) = total(3) + 3000 ?", q3.tomorrow === q3.total + 3000, q3.tomorrow);
console.log(" moneyFmt:", moneyFmt(q3.total));
