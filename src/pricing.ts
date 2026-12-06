import { ESCALATION_PER_DAY } from "./catalog";

export type PriceBreakdown = {
  base: number;
  escalationDays: number;
  escalation: number;
  /** Уникальная копеечная часть суммы к оплате (0 — у заказов до 04.12.2026). */
  kopecks: number;
  total: number;
  paid: boolean;
  locked: boolean;
};

const DAY = 24 * 60 * 60 * 1000;

/** Полные дни ожидания: floor((now - createdAt) / 24h). Частичные сутки вверх не округляются. */
export function waitingDays(createdAt: number, now: number): number {
  return Math.max(0, Math.floor((now - createdAt) / DAY));
}

export type OrderLike = {
  base_price: number;
  created_at: number;
  paid_at?: number | null;
  status: string;
  kopecks?: number | null;
};

/**
 * Сумма к оплате: базовая цена + рост за полные дни ожидания + уникальные копейки заказа.
 * Рост всегда считается от БАЗОВОЙ цены, копейки прибавляются к итогу.
 */
export function payableTotal(order: OrderLike, now: number = Date.now()): number {
  // Бесплатная услуга (база 0): рост цены не начисляется никогда.
  if (!order.base_price || order.base_price <= 0) return 0;
  const days = waitingDays(order.created_at, now);
  const kop = Math.max(0, Math.min(99, order.kopecks ?? 0));
  return round2(order.base_price + days * ESCALATION_PER_DAY + kop / 100);
}

/** Сумма, названная клиенту в конкретный день ожидания (для приёма оплаты). */
export function quotedTotal(order: OrderLike, days: number): number {
  const kop = Math.max(0, Math.min(99, order.kopecks ?? 0));
  return round2(order.base_price + Math.max(0, days) * ESCALATION_PER_DAY + kop / 100);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Пересчёт суммы заказа.
 * Оплаченные и выданные заказы не меняются никогда: сумма фиксируется в момент оплаты.
 */
export function priceForOrder(order: OrderLike, now: number = Date.now()): PriceBreakdown {
  const paid = !!order.paid_at || order.status === "paid" || order.status === "issued";
  const base = order.base_price;
  if (!base || base <= 0) {
    // Бесплатная услуга: ни базы, ни роста, ни копеек.
    return { base, escalationDays: 0, escalation: 0, kopecks: 0, total: 0, paid, locked: paid };
  }
  const kop = Math.max(0, Math.min(99, order.kopecks ?? 0));
  if (paid) {
    return { base, escalationDays: 0, escalation: 0, kopecks: kop, total: round2(base + kop / 100), paid: true, locked: true };
  }
  const days = waitingDays(order.created_at, now);
  const escalation = days * ESCALATION_PER_DAY;
  return {
    base,
    escalationDays: days,
    escalation,
    kopecks: kop,
    total: round2(base + escalation + kop / 100),
    paid: false,
    locked: false,
  };
}

export type CalcQuote = {
  /** Базовая цена услуги (без роста). */
  base: number;
  /** Полные дни ожидания, заданные клиентом. */
  days: number;
  /** Начисленный рост за эти дни. */
  escalation: number;
  /** Итоговая сумма сегодня. */
  total: number;
  /** Итоговая сумма завтра (если не оплатить сегодня). */
  tomorrow: number;
  /** Разбивка суммы текстом. */
  breakdown: string;
  /** Предупреждение о росте цены. */
  notice: string;
};

/**
 * Калькулятор: услуга + сколько дней клиент уже ждёт.
 * Сумма считается ТОЛЬКО через единые priceForOrder/payableTotal —
 * отдельной формулы роста здесь нет, чтобы расхождений с заказами не было.
 */
export function calcQuote(base: number, days: number, now: number = Date.now()): CalcQuote {
  // Бесплатная услуга (база 0) недорожает: рост начисляется только от базовой цены.
  const d = base <= 0 ? 0 : Math.max(0, Math.floor(days));
  const order: OrderLike = {
    base_price: base,
    created_at: now - d * DAY,
    status: "draft",
    kopecks: 0,
  };
  const p = priceForOrder(order, now);
  const tomorrow = payableTotal(order, now + DAY);
  return {
    base: p.base,
    days: p.escalationDays,
    escalation: p.escalation,
    total: p.total,
    tomorrow,
    breakdown: formatBreakdown(p),
    notice: escalationNotice(p.total),
  };
}

/** Деньги с копейками: «5 000,37 ₽». */
export function moneyFmt(n: number): string {
  const v = round2(n);
  const hasKop = Math.abs(v - Math.trunc(v)) > 0.001;
  return v.toLocaleString("ru-RU", {
    minimumFractionDigits: hasKop ? 2 : 0,
    maximumFractionDigits: 2,
  }) + " ₽";
}

/** Текстовая разбивка суммы для клиента: «5 000 ₽ + 3 000 ₽ (2 дня ожидания) = 11 000,37 ₽». */
export function formatBreakdown(p: PriceBreakdown): string {
  if (p.paid) return `${moneyFmt(p.base)} — оплачено. Сумма зафиксирована.`;
  if (p.escalationDays === 0 && p.kopecks === 0) return `${moneyFmt(p.base)} (базовая цена)`;
  const parts = [moneyFmt(p.base)];
  if (p.escalationDays > 0) {
    parts.push(`${moneyFmt(p.escalation)} (${p.escalationDays} ${pluralDays(p.escalationDays)} ожидания)`);
  }
  if (p.kopecks > 0) parts.push(`${p.kopecks} коп. (код заказа)`);
  return `${parts.join(" + ")} = ${moneyFmt(p.total)}`;
}

/**
 * Единое предупреждение о росте цены. Используется ВЕЗДЕ, где клиенту показывают
 * сумму: при создании заказа, в чате без оплаты, в напоминаниях и в прайсе.
 * Рост считается от базовой цены за каждый ПОЛНЫЙ день неоплаты.
 */
export function escalationNotice(total: number): string {
  if (total <= 0) {
    return "✅ Эта услуга бесплатная — роста цены нет, сумма 0 ₽.";
  }
  return (
    `⚠️ Если сегодня не оплатите, завтра цена вырастет на ${moneyFmt(ESCALATION_PER_DAY)} ` +
    `за каждый полный день ожидания (завтра к оплате — ${moneyFmt(round2(total + ESCALATION_PER_DAY))}). ` +
    `Сейчас к оплате — ${moneyFmt(total)}.`
  );
}

/**
 * Лестница цены для клиента: сколько стоит сегодня, завтра и в следующие дни.
 * Считается той же формулой, что и заказы, — расхождений быть не может.
 */
export function priceLadder(base: number, days = 3): string {
  if (base <= 0) return "✅ Эта услуга бесплатная — роста цены нет.";
  const lines: string[] = [];
  for (let d = 0; d <= Math.max(0, days); d++) {
    const sum = quotedTotal({ base_price: base, created_at: 0, status: "draft", kopecks: 0 }, d);
    const when = d === 0 ? "сегодня" : d === 1 ? "завтра" : `через ${d} ${pluralDays(d)}`;
    lines.push(`• ${when}: ${moneyFmt(sum)}`);
  }
  return lines.join("\n");
}

/** Предупреждение о росте цены без указания суммы (для каталога услуг). */
export function escalationNoticeShort(): string {
  return (
    `⚠️ Если сегодня не оплатите, завтра цена вырастет на ${moneyFmt(ESCALATION_PER_DAY)} ` +
    `за каждый полный день ожидания.`
  );
}

/**
 * Полное уведомление о росте цены по конкретному заказу.
 * Показывает клиенту: базовую цену, НАЧИСЛЕННЫЙ рост за полные дни ожидания
 * («цена выросла на N ₽ за M дней») и итоговую сумму к оплате.
 */
export function growthNotice(order: OrderLike, now: number = Date.now()): string {
  const p = priceForOrder(order, now);
  if (p.base <= 0) return "✅ Эта услуга бесплатная — роста цены нет, сумма 0 ₽.";
  if (p.paid) return `✅ Оплачено ${moneyFmt(p.total)} — сумма зафиксирована.`;
  if (p.escalationDays <= 0) {
    return (
      `Сейчас к оплате — ${moneyFmt(p.total)} (базовая цена). ` +
      `Цена пока не выросла, но каждый полный день без оплаты добавляет ${moneyFmt(ESCALATION_PER_DAY)}.`
    );
  }
  return (
    `⚠️ Цена выросла на ${moneyFmt(p.escalation)} за ${p.escalationDays} ${pluralDays(p.escalationDays)} ожидания оплаты ` +
    `(по ${moneyFmt(ESCALATION_PER_DAY)} за полный день).\n` +
    `Сейчас к оплате — ${moneyFmt(p.total)} (базовая цена ${moneyFmt(p.base)} + рост ${moneyFmt(p.escalation)}). ` +
    `Сумма фиксируется в момент оплаты.`
  );
}

export function pluralDays(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "дня";
  return "дней";
}
