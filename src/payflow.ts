/**
 * Общая логика подтверждения оплаты для вебхуков провайдеров.
 * Вынесена отдельно от index.ts, чтобы её можно было тестировать без Telegram.
 */

import { verifyWebhook, type RawWebhook } from "./paywebhook";

export type PayDeps = {
  /** Найти заказ по номеру от провайдера. */
  getOrder: (id: number) => { id: number } | null;
  /** Найти заказ по сумме (уникальные копейки). */
  matchByAmount: (amount: number) => { id: number } | null;
  /** Допустимые суммы для заказа (текущая и ранее называвшиеся). */
  allowedAmounts: (orderId: number) => number[];
  /** Текущая сумма к оплате по заказу. */
  currentTotal: (orderId: number) => number;
  /** Уже оплачен ли заказ. */
  isPaid: (orderId: number) => boolean;
  /** Статус заказа (для ответа «уже оплачен»). */
  orderStatus: (orderId: number) => string;
  /** Отметить заказ оплаченным и разослать уведомления. */
  confirm: (orderId: number, amount: number, source: string) => Promise<void>;
  /** Уведомить Анну о проблеме (сумма не сошлась, заказ не найден). */
  warn: (text: string) => Promise<void>;
  /** Уже обрабатывали этот платёж? (защита от повторов). */
  isProcessed?: (key: string) => boolean;
  /** Пометить платёж обработанным. */
  markProcessed?: (key: string) => void;
  /** Ключ обработки для уведомления (провайдер + id платежа). */
  payKey?: (provider: string, externalId: string | undefined, orderId?: number, amount?: number) => string;
};

export type WebhookOutcome = {
  status: number;
  body: any;
};

export async function handlePaymentWebhook(
  provider: string,
  payload: RawWebhook,
  deps: PayDeps,
): Promise<WebhookOutcome> {
  const check = verifyWebhook(provider, payload);
  if (!check.ok) {
    if (check.error === "not_configured") {
      return { status: 403, body: { ok: false, error: "provider_not_configured", provider } };
    }
    return { status: 403, body: { ok: false, error: check.error } };
  }
  const { amount, orderId, externalId } = check.payment;
  if (amount === undefined) return { status: 400, body: { ok: false, error: "no_amount" } };

  // Повтор того же уведомления (ретрай провайдера или переотправка) — не обрабатываем заново.
  const key = deps.payKey ? deps.payKey(provider, externalId, orderId, amount) : "";
  if (key && deps.isProcessed?.(key)) {
    return { status: 200, body: { ok: true, duplicate: true, order_id: orderId, external_id: externalId } };
  }

  let order = orderId ? deps.getOrder(orderId) : null;
  if (!order) order = deps.matchByAmount(amount);
  if (!order) {
    await deps.warn(
      `⚠️ Провайдер ${provider} прислал оплату ${amount} ₽ — заказ по сумме не найден. Сверьте вручную.`,
    );
    return { status: 404, body: { ok: false, error: "order_not_found", amount } };
  }
  if (deps.isPaid(order.id)) {
    if (key) deps.markProcessed?.(key);
    return { status: 200, body: { ok: true, order_id: order.id, status: deps.orderStatus(order.id), already_paid: true } };
  }
  const paid = Math.round(amount * 100) / 100;
  const allowed = deps.allowedAmounts(order.id);
  if (!allowed.some((a) => Math.abs(a - paid) <= 0.011)) {
    await deps.warn(
      `⚠️ Провайдер ${provider}: оплата ${paid} ₽ по заказу #${order.id}, а к оплате ${deps.currentTotal(order.id)} ₽. Сверьте вручную.`,
    );
    return { status: 409, body: { ok: false, error: "amount_mismatch", expected: deps.currentTotal(order.id) } };
  }
  await deps.confirm(order.id, paid, `провайдер ${provider}${externalId ? `, платёж ${externalId}` : ""}`);
  if (key) deps.markProcessed?.(key);
  return { status: 200, body: { ok: true, order_id: order.id, status: "paid", amount: paid } };
}
