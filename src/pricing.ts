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

export function pluralDays(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "дня";
  return "дней";
}
