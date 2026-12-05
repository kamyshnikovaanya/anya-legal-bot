/**
 * Интеграционный тест платёжного пути с «боевыми» зависимостями.
 *
 * Здесь маршруты собираются ровно как в index.ts: сопоставление по уникальным копейкам
 * (ordermatch) и допустимые суммы заказа (acceptableAmounts, в рублях).
 * Проверяем, что платёж на правильную сумму засчитывается, а на чужую — отклоняется.
 */

import { describe, expect, test, beforeAll } from "bun:test";
import { createHmac } from "node:crypto";

const DATA_DIR = "/tmp/legal-bot-prod-test";
process.env.DATA_DIR = DATA_DIR;
process.env.PAY_NOTIFY_SECRET = "prod-secret";

const { createOrder, getOrder, updateOrder } = await import("../src/db");
const { createPayApp } = await import("../src/payroutes");
const { matchOrderByAmount, acceptableAmounts } = await import("../src/ordermatch");
const { payableTotal } = await import("../src/pricing");
const { isProcessed, markProcessed, payKey } = await import("../src/idempotency");

const confirmed: number[] = [];
const warned: string[] = [];

const app = createPayApp({
  getOrder: (id) => getOrder(id),
  matchByAmount: (amount) => matchOrderByAmount(amount),
  allowedAmounts: (id) => {
    const o = getOrder(id);
    return o ? acceptableAmounts(o) : [];
  },
  currentTotal: (id) => {
    const o = getOrder(id);
    return o ? payableTotal(o) : 0;
  },
  isPaid: (id) => !!getOrder(id)?.paid_at,
  orderStatus: (id) => getOrder(id)?.status ?? "unknown",
  manualSecret: () => process.env.PAY_NOTIFY_SECRET || "",
  confirm: async (orderId, amount) => {
    updateOrder(orderId, { paid_at: Date.now(), status: "paid", price: amount });
    confirmed.push(orderId);
  },
  warn: async (t) => {
    warned.push(t);
  },
  isProcessed: (key) => isProcessed(key),
  markProcessed: (key) => markProcessed(key),
  payKey: (provider, externalId, orderId, amount) => payKey(provider, externalId, orderId, amount),
});

function signed(body: string): string {
  return createHmac("sha256", process.env.PAY_NOTIFY_SECRET!).update(body).digest("hex");
}

describe("боевой платёжный путь", () => {
  let order: any;
  let amount = 0;

  beforeAll(() => {
    order = createOrder(8001, "prod", "contract_review", 10000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    amount = payableTotal(order);
  });

  test("допустимые суммы заказа — в рублях и содержат текущую сумму", () => {
    const allowed = acceptableAmounts(order);
    expect(allowed.some((a) => Math.abs(a - amount) < 0.005)).toBe(true);
  });

  test("оплата на правильную сумму: заказ оплачен", async () => {
    const body = JSON.stringify({ order_id: order.id, amount, payment_id: "prod-1" });
    const res = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": signed(body) },
      body,
    });
    expect(res.status).toBe(200);
    const j: any = await res.json();
    expect(j.ok).toBe(true);
    expect(j.order_id).toBe(order.id);
    expect(getOrder(order.id)!.status).toBe("paid");
    expect(confirmed).toContain(order.id);
  });

  test("оплата на чужую сумму: 409, заказ не оплачен, Анна предупреждена", async () => {
    const other = createOrder(8002, "prod2", "contract_review", 20000, "ru");
    updateOrder(other.id, { status: "awaiting" });
    const body = JSON.stringify({ order_id: other.id, amount: payableTotal(other) + 500, payment_id: "prod-2" });
    const res = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": signed(body) },
      body,
    });
    expect(res.status).toBe(409);
    const j: any = await res.json();
    expect(j.error).toBe("amount_mismatch");
    expect(getOrder(other.id)!.paid_at).toBeFalsy();
    expect(warned.length).toBeGreaterThan(0);
  });

  test("повтор оплаченного уведомления: второй раз не подтверждаем", async () => {
    const before = confirmed.filter((id) => id === order.id).length;
    const body = JSON.stringify({ order_id: order.id, amount, payment_id: "prod-1" });
    const res = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": signed(body) },
      body,
    });
    expect(res.status).toBe(200);
    expect(confirmed.filter((id) => id === order.id).length).toBe(before);
  });
});
