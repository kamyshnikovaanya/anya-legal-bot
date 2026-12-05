/**
 * Маршрут калькулятора цены: логика сценария «отрасль → услуга → расчёт»
 * вынесена отдельно от Telegram, чтобы её можно было проверить тестом
 * в двух ролях: клиент (цена растёт по дням ожидания) и Анна (всё бесплатно).
 */
import { findService, servicesByCategory } from "./catalog";
import { calcCategoryKeyboard, calcServiceKeyboard, calcDaysKeyboard, calcText } from "./calc";

export type InlineKeyboard = { inline_keyboard: { text: string; callback_data: string }[][] };

export type CalcStep =
  | { kind: "menu" }
  | { kind: "text"; text: string; keyboard?: InlineKeyboard };

const INTRO = "🧮 Калькулятор цены: выберите отрасль права.";

function catTitle(category: string): string {
  const info = servicesByCategory().find((c) => c.category === category);
  return info ? info.title : category;
}

/** Клавиатура Анны: без выбора дней — у неё всё бесплатно. */
function adminKeyboard(code: string): InlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: "⬅️ К услугам", callback_data: `calc:svcback:${code}` }],
      [{ text: "🏠 Меню", callback_data: "calc:menu" }],
    ],
  };
}

/**
 * Один шаг калькулятора по данным callback_query.
 * waitingDays — сколько полных дней клиент уже ждёт по своим неоплаченным заказам.
 */
export function calcStep(params: { isAdmin: boolean; waitingDays: number; data: string }): CalcStep {
  const { isAdmin, waitingDays } = params;
  const parts = (params.data || "").split(":");
  const kind = parts[0];
  const rawId = parts[1];
  const rest = parts.slice(2).join(":");

  if (kind !== "calc") return { kind: "menu" };
  if (!rawId || rawId === "menu") return { kind: "menu" };

  if (rawId === "cat") {
    if (!rest || rest === "__all") return { kind: "text", text: INTRO, keyboard: calcCategoryKeyboard() };
    const info = servicesByCategory().find((c) => c.category === rest);
    if (!info) return { kind: "text", text: INTRO, keyboard: calcCategoryKeyboard() };
    return { kind: "text", text: `▸ ${info.title}`, keyboard: calcServiceKeyboard(info.category) };
  }

  if (rawId === "svc" && rest) {
    const svc = findService(rest);
    if (!svc) return { kind: "text", text: INTRO, keyboard: calcCategoryKeyboard() };
    const days = waitingDays > 0 ? waitingDays : 0;
    return {
      kind: "text",
      text: calcText(svc, days, isAdmin),
      keyboard: isAdmin ? adminKeyboard(svc.code) : calcDaysKeyboard(svc.code, days),
    };
  }

  if (rawId === "svcback" && rest) {
    const svc = findService(rest);
    if (!svc) return { kind: "text", text: INTRO, keyboard: calcCategoryKeyboard() };
    return { kind: "text", text: `▸ ${catTitle(svc.category)}`, keyboard: calcServiceKeyboard(svc.category) };
  }

  if (rawId === "days" && rest) {
    const seg = rest.split(":");
    const svc = findService(seg[0]);
    if (!svc) return { kind: "text", text: INTRO, keyboard: calcCategoryKeyboard() };
    const d = Number(seg[1]);
    const days = Number.isFinite(d) && d >= 0 ? Math.floor(d) : 0;
    return {
      kind: "text",
      text: calcText(svc, days, isAdmin),
      keyboard: isAdmin ? adminKeyboard(svc.code) : calcDaysKeyboard(svc.code, days),
    };
  }

  return { kind: "text", text: INTRO, keyboard: calcCategoryKeyboard() };
}
