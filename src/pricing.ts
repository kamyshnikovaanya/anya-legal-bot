import { ESCALATION_PER_DAY } from "./catalog";

export type PriceBreakdown = {
  base: number;
  escalationDays: number;
  escalation: number;
  total: number;
  paid: boolean;
  locked: boolean;
};

const DAY = 24 * 60 * 60 * 1000;

/** Полные дни ожидания: floor((now - createdAt) / 24h). */
export function waitingDays(createdAt: number, now: number): number {
  return Math.max(0, Math.floor((now - createdAt) / DAY));
}

/**
 * Пересчёт суммы заказа.
 * Оплаченные и выданные заказы не меняются никогда: сумма фиксируется в момент оплаты.
 */
export function priceForOrder(
  order: { base_price: number; created_at: number; paid_at?: number | null; status: string },
  now: number = Date.now(),
): PriceBreakdown {
  const paid = !!order.paid_at || order.status === "paid" || order.status === "issued";
  const base = order.base_price;
  if (paid) {
    return { base, escalationDays: 0, escalation: 0, total: base, paid: true, locked: true };
  }
  const days = waitingDays(order.created_at, now);
  const escalation = days * ESCALATION_PER_DAY;
  return { base, escalationDays: days, escalation, total: base + escalation, paid: false, locked: false };
}

/** Текстовая разбивка суммы для клиента: «5 000 ₽ + 3 000 ₽ (2 дня ожидания) = 11 000 ₽». */
export function formatBreakdown(p: PriceBreakdown): string {
  const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";
  if (p.paid) return `${money(p.base)} — оплачено. Сумма зафиксирована.`;
  if (p.escalationDays === 0) return `${money(p.base)} (базовая цена)`;
  const days = `${p.escalationDays} ${pluralDays(p.escalationDays)} ожидания`;
  return `${money(p.base)} + ${money(p.escalation)} (${days}) = ${money(p.total)}`;
}

export function pluralDays(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "дня";
  return "дней";
}
