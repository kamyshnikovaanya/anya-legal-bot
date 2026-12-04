/**
 * Сопоставление оплаты с заказом по уникальным копейкам.
 *
 * Сумма заказа уникальна: базовая цена + рост за полные дни ожидания + копейки заказа
 * (1–99 в пределах дня). Поэтому платёж однозначно принадлежит одному заказу.
 * Принимается и сумма, названная клиенту в предыдущие дни ожидания, — у неё те же копейки.
 */

import { awaitingOrders, openOrders, type Order } from "./db";
import { payableTotal, round2 } from "./pricing";
import { ESCALATION_PER_DAY } from "./catalog";

/** Допуск в 1 копейку (округление перевода). */
const TOL_CENTS = 1;

function cents(n: number): number {
  return Math.round(n * 100);
}

/**
 * Все суммы, которые клиент мог назвать для этого заказа (текущий день и предыдущие).
 * Возвращаются в рублях — в том же формате, что и сумма платежа.
 */
export function acceptableAmounts(order: Order, now: number = Date.now()): number[] {
  const base = order.base_price;
  const kop = Math.max(0, Math.min(99, order.kopecks ?? 0));
  if (base <= 0) return [];
  const days = Math.max(0, Math.floor((now - order.created_at) / 86400000));
  const out: number[] = [];
  for (let k = days; k >= 0; k--) {
    out.push(round2(base + k * ESCALATION_PER_DAY + kop / 100));
  }
  return out;
}

/**
 * Находит заказ, которому принадлежит платёж на сумму amount.
 * Сначала — точное совпадение до копейки, затем допуск в 1 копейку
 * (и только если эти копейки не принадлежат другому заказу).
 */
export function matchOrderByAmount(amount: number, now: number = Date.now(), orderId?: number): Order | null {
  const pool = awaitingOrders();
  if (!pool.length) return null;
  const amt = cents(amount);

  const exact = pool.filter((o) => acceptableAmounts(o, now).some((a) => cents(a) === amt));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    const byId = orderId ? exact.find((o) => o.id === orderId) : null;
    return byId ?? exact[0];
  }

  // Допуск в 1 копейку: берём только те заказы, у которых «лишние» копейки совпадают.
  for (const o of pool) {
    const kop = Math.max(0, Math.min(99, o.kopecks ?? 0));
    const days = Math.max(0, Math.floor((now - o.created_at) / 86400000));
    const expected = cents(o.base_price + days * ESCALATION_PER_DAY + kop / 100);
    if (Math.abs(amt - expected) > TOL_CENTS) continue;
    if (kop > 0) {
      const devKop = amt - cents(o.base_price + days * ESCALATION_PER_DAY);
      // Копейки платежа отличаются от копеек заказа — значит, платёж может быть чужим.
      // Берём, только если такие копейки не принадлежат другому открытому заказу.
      if (devKop >= 1 && devKop <= 99) {
        const other = openOrders().some((x) => x.id !== o.id && (x.kopecks ?? 0) === devKop);
        if (other) continue;
      }
    }
    return o;
  }
  return null;
}

/** Сумма, которую бот называет клиенту прямо сейчас. */
export function currentQuote(order: Order, now: number = Date.now()): number {
  return round2(payableTotal(order, now));
}
