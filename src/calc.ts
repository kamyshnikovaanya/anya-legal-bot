/**
 * Калькулятор стоимости услуги (/calc).
 *
 * Клиент выбирает отрасль → услугу → бот показывает базовую цену,
 * текущую итоговую сумму с учётом полных дней ожидания (+3 000 ₽ за день
 * от базовой цены), сумму на завтра и предупреждение о росте.
 *
 * Все суммы считаются через pricing.ts (priceForOrder/payableTotal) —
 * отдельных формул роста здесь нет.
 */
import { SERVICES, servicesByCategory, ESCALATION_PER_DAY, type Category, type Service } from "./catalog";
import { calcQuote, moneyFmt, pluralDays } from "./pricing";

export type CalcSession = {
  /** Код выбранной услуги. */
  code: string;
  /** Сколько полных дней клиент ждёт (считает по его неоплаченным заказам). */
  days: number;
};

/** Клавиатура отраслей для калькулятора. */
export function calcCategoryKeyboard(): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const rows = servicesByCategory().map((c) => [
    { text: c.title.replace(" — услуги", ""), callback_data: `calc:cat:${c.category}` },
  ]);
  rows.push([{ text: "⬅️ К меню", callback_data: "calc:menu" }]);
  return { inline_keyboard: rows };
}

/** Клавиатура услуг выбранной отрасли. */
export function calcServiceKeyboard(cat: Category): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const rows = SERVICES.filter((s) => s.category === cat).map((s) => [
    { text: `${s.emoji} ${s.title} — ${s.price > 0 ? moneyFmt(s.price) : "бесплатно"}`, callback_data: `calc:svc:${s.code}` },
  ]);
  rows.push([{ text: "⬅️ К отраслям", callback_data: "calc:cat:__all" }]);
  return { inline_keyboard: rows };
}

/** Клавиатура: сколько дней ждёт клиент. Текущее число дней отмечено галочкой. */
export function calcDaysKeyboard(code: string, current?: number): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const opts = [...new Set([0, 1, 2, 3, 5, 10, ...(current && current > 0 ? [current] : [])])].sort(
    (a, b) => a - b,
  );
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < opts.length; i += 3) {
    rows.push(
      opts.slice(i, i + 3).map((d) => ({
        text: (current !== undefined && d === current ? "✅ " : "") + (d === 0 ? "0 дней" : `${d} ${pluralDays(d)}`),
        callback_data: `calc:days:${code}:${d}`,
      })),
    );
  }
  rows.push([{ text: "⬅️ К услугам", callback_data: `calc:svcback:${code}` }]);
  return { inline_keyboard: rows };
}

/** Текст расчёта. Для Анны (admin) всё бесплатно и цена не растёт. */
export function calcText(svc: Service, days: number, admin: boolean): string {
  if (admin) {
    return [
      `🧮 ${svc.emoji} ${svc.title}`,
      "",
      "Базовая цена для вас — 0 ₽: как владелец бота вы получаете услугу бесплатно.",
      "Рост цены не применяется: 0 ₽ + 0 ₽ = 0 ₽, и завтра столько же.",
      "",
      "Это тестовый режим. Обычные клиенты видят полный расчёт с ростом цены.",
    ].join("\n");
  }
  const q = calcQuote(svc.price, days);
  const lines = [
    `🧮 ${svc.emoji} ${svc.title}`,
    "",
    `Базовая цена: ${moneyFmt(q.base)}`,
    `Ждёте: ${days} ${pluralDays(days)}`.replace("Ждёте: 0 дней", "Ожидание ещё не началось (0 полных дней)"),
  ];
  if (svc.price > 0) {
    lines.push(
      `Рост за ожидание: +${moneyFmt(q.escalation)} (${moneyFmt(ESCALATION_PER_DAY)} за полный день)`,
      "",
      `К оплате сегодня: ${moneyFmt(q.total)}`,
      `Если не оплатить сегодня, завтра: ${moneyFmt(q.tomorrow)}`,
    );
  } else {
    lines.push("Рост за ожидание: +0 ₽ — услуга бесплатная.", "", "К оплате: 0 ₽ — оплата не требуется.");
  }
  lines.push("", q.notice, "", `Срок: ${svc.deadline}`);
  return lines.join("\n");
}
