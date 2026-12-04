/**
 * Тест вебхуков платёжных провайдеров.
 *
 * Проверяем:
 *  - корректная подпись → заказ переходит в «оплачен», клиент и Анна получают уведомления,
 *    чек формируется;
 *  - неверная подпись → 403, заказ остаётся неоплаченным;
 *  - повтор того же уведомления (ретрай провайдера) → оплата не засчитывается дважды;
 *  - подмена номера заказа в подписанном уведомлении → 403;
 *  - универсальный путь: HMAC-подпись тела принимается, подделка — нет.
 */

import { describe, expect, test, beforeAll } from "bun:test";
import { createHash, createHmac } from "node:crypto";

const DATA_DIR = "/tmp/legal-bot-test";
process.env.DATA_DIR = DATA_DIR;
process.env.ROBOKASSA_LOGIN = "testlogin";
process.env.ROBOKASSA_PASSWORD = "pass1";
process.env.ROBOKASSA_PASSWORD2 = "pass2";
process.env.ROBOKASSA_HASH_ALGO = "md5";
process.env.PAY_NOTIFY_SECRET = "manual-secret";

const { createOrder, getOrder, updateOrder } = await import("../src/db");
const { createPayApp } = await import("../src/payroutes");
const { isProcessed, markProcessed, payKey } = await import("../src/idempotency");

const notified: string[] = [];
const adminWarn: string[] = [];
const receipts: number[] = [];
const started: number[] = [];
const fiscal: number[] = [];

const app = createPayApp({
  getOrder: (id) => getOrder(id),
  matchByAmount: (amount) => {
    const { awaitingOrders } = require("../src/db");
    for (const o of awaitingOrders()) {
      const days = Math.floor((Date.now() - o.created_at) / 86400000);
      const expected = o.base_price + days * 3000 + (o.kopecks ?? 0) / 100;
      if (Math.abs(expected - amount) < 0.011) return o;
    }
    return null;
  },
  allowedAmounts: (id) => {
    const o = getOrder(id)!;
    const days = Math.floor((Date.now() - o.created_at) / 86400000);
    const out: number[] = [];
    for (let k = days; k >= 0; k--) out.push(Math.round((o.base_price + k * 3000 + (o.kopecks ?? 0) / 100) * 100) / 100);
    return out;
  },
  currentTotal: (id) => {
    const o = getOrder(id)!;
    const days = Math.floor((Date.now() - o.created_at) / 86400000);
    return Math.round((o.base_price + days * 3000 + (o.kopecks ?? 0) / 100) * 100) / 100;
  },
  isPaid: (id) => !!getOrder(id)?.paid_at,
  orderStatus: (id) => getOrder(id)?.status ?? "unknown",
  manualSecret: () => process.env.PAY_NOTIFY_SECRET || "",
  confirm: async (orderId, amount, source) => {
    updateOrder(orderId, { paid_at: Date.now(), status: "paid", price: amount });
    notified.push(`client#${orderId}:${amount}`);
    receipts.push(orderId);
    started.push(orderId);
    fiscal.push(orderId);
    adminWarn.push(`admin:${source}`);
  },
  warn: async (t) => {
    adminWarn.push(t);
  },
  isProcessed: (key) => isProcessed(key),
  markProcessed: (key) => markProcessed(key),
  payKey: (provider, externalId, orderId, amount) => payKey(provider, externalId, orderId, amount),
});

/** Подпись Robokassa по документации: MD5(Login:OutSum:InvId:Password2[:Shp_x=value]). */
function robokassaBody(
  outSum: string,
  invId: string,
  opts: { password2?: string; orderId?: string; algo?: "md5" | "sha256" } = {},
) {
  const password2 = opts.password2 ?? "pass2";
  const orderId = opts.orderId ?? invId;
  const shp = `Shp_order_id=${orderId}`;
  const base = `${process.env.ROBOKASSA_LOGIN}:${outSum}:${invId}:${password2}:${shp}`;
  const algo = opts.algo ?? "md5";
  const sig =
    algo === "md5"
      ? createHash("md5").update(base).digest("hex")
      : createHash("sha256").update(base).digest("hex");
  return new URLSearchParams({
    OutSum: outSum,
    InvId: invId,
    SignatureValue: sig,
    Shp_order_id: orderId,
  }).toString();
}

describe("вебхук Robokassa", () => {
  let orderId = 0;
  let amount = 0;

  beforeAll(() => {
    const order = createOrder(555, "tester", "contract_review", 10000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    orderId = order.id;
    amount = 10000 + (order.kopecks ?? 0) / 100;
  });

  test("корректная подпись: заказ оплачен, уведомления и чек", async () => {
    const res = await app.request(`/pay/webhook/robokassa`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: robokassaBody(amount.toFixed(2), String(orderId)),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.order_id).toBe(orderId);
    expect(body.status).toBe("paid");
    const order = getOrder(orderId)!;
    expect(order.paid_at).toBeTruthy();
    expect(order.status).toBe("paid");
    expect(order.price).toBeCloseTo(amount, 2);
    expect(notified.some((n) => n.startsWith(`client#${orderId}`))).toBe(true);
    expect(adminWarn.some((n) => n.startsWith("admin:"))).toBe(true);
    expect(receipts).toContain(orderId);
    expect(started).toContain(orderId);
    expect(fiscal).toContain(orderId);
  });

  test("неверная подпись: 403 и заказ не оплачен", async () => {
    const order = createOrder(556, "tester2", "contract_review", 20000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    const sum = (20000 + (order.kopecks ?? 0) / 100).toFixed(2);
    const res = await app.request(`/pay/webhook/robokassa`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: robokassaBody(sum, String(order.id), { password2: "wrong-password" }),
    });
    expect(res.status).toBe(403);
    const body: any = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("bad_signature");
    expect(getOrder(order.id)!.paid_at).toBeFalsy();
    expect(getOrder(order.id)!.status).toBe("awaiting");
  });

  test("повтор того же уведомления: оплата не засчитывается дважды", async () => {
    const before = notified.filter((n) => n.startsWith(`client#${orderId}`)).length;
    const res = await app.request(`/pay/webhook/robokassa`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: robokassaBody(amount.toFixed(2), String(orderId)),
    });
    expect(res.status).toBe(200);
    const after = notified.filter((n) => n.startsWith(`client#${orderId}`)).length;
    expect(after).toBe(before);
    expect(notified.filter((n) => n.startsWith(`client#${orderId}`)).length).toBe(1);
    // Третий раз — уже как «повтор» (ключ обработки помечен).
    const res3 = await app.request(`/pay/webhook/robokassa`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: robokassaBody(amount.toFixed(2), String(orderId)),
    });
    expect(res3.status).toBe(200);
    const b3: any = await res3.json();
    expect(b3.duplicate).toBe(true);
    expect(notified.filter((n) => n.startsWith(`client#${orderId}`)).length).toBe(1);
  });

  test("подмена номера заказа в подписанном уведомлении отклоняется", async () => {
    const victim = createOrder(558, "victim", "contract_review", 40000, "ru");
    updateOrder(victim.id, { status: "awaiting" });
    const sum = (40000 + (victim.kopecks ?? 0) / 100).toFixed(2);
    // Подпись посчитана для заказа victim, а в теле указан другой номер.
    const signed = robokassaBody(sum, String(victim.id), { orderId: String(victim.id) });
    const tampered = new URLSearchParams(signed);
    tampered.set("Shp_order_id", String(victim.id + 1000));
    const res = await app.request(`/pay/webhook/robokassa`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: tampered.toString(),
    });
    expect(res.status).toBe(403);
    expect(getOrder(victim.id)!.paid_at).toBeFalsy();
  });

  test("неизвестный провайдер: 404", async () => {
    const res = await app.request("/pay/webhook/unknown", { method: "POST", body: "" });
    expect(res.status).toBe(404);
  });

  test("ручной путь /pay/notify с секретом", async () => {
    const order = createOrder(557, "tester3", "contract_review", 30000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    const sum = Math.round((30000 + (order.kopecks ?? 0) / 100) * 100) / 100;
    const bad = await app.request("/pay/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-secret": "nope" },
      body: JSON.stringify({ order_id: order.id, amount: sum }),
    });
    expect(bad.status).toBe(403);
    const ok = await app.request("/pay/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-secret": "manual-secret" },
      body: JSON.stringify({ order_id: order.id, amount: sum }),
    });
    expect(ok.status).toBe(200);
    expect(getOrder(order.id)!.status).toBe("paid");
    // Повтор /pay/notify не должен слать второе подтверждение.
    const before = notified.filter((n) => n.startsWith(`client#${order.id}`)).length;
    const again = await app.request("/pay/notify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-secret": "manual-secret" },
      body: JSON.stringify({ order_id: order.id, amount: sum }),
    });
    expect(again.status).toBe(200);
    const b: any = await again.json();
    expect(b.already_paid).toBe(true);
    expect(notified.filter((n) => n.startsWith(`client#${order.id}`)).length).toBe(before);
  });
});

describe("универсальный вебхук (СБП/эквайринг)", () => {
  test("валидная HMAC-подпись тела: заказ оплачен", async () => {
    const order = createOrder(559, "sbp", "contract_review", 50000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    const sum = Math.round((50000 + (order.kopecks ?? 0) / 100) * 100) / 100;
    const body = JSON.stringify({ order_id: order.id, amount: sum, payment_id: "sbp-777" });
    const sig = createHmac("sha256", process.env.PAY_NOTIFY_SECRET!).update(body).digest("hex");
    const res = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": sig },
      body,
    });
    expect(res.status).toBe(200);
    const j: any = await res.json();
    expect(j.ok).toBe(true);
    expect(getOrder(order.id)!.status).toBe("paid");
  });

  test("невалидная подпись: 403, заказ не оплачен", async () => {
    const order = createOrder(560, "sbp2", "contract_review", 60000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    const sum = Math.round((60000 + (order.kopecks ?? 0) / 100) * 100) / 100;
    const body = JSON.stringify({ order_id: order.id, amount: sum, payment_id: "sbp-778" });
    const res = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": "deadbeef" },
      body,
    });
    expect(res.status).toBe(403);
    const j: any = await res.json();
    expect(j.error).toBe("bad_signature");
    expect(getOrder(order.id)!.paid_at).toBeFalsy();
  });

  test("тело изменено после подписи (подмена суммы): 403", async () => {
    const order = createOrder(561, "sbp3", "contract_review", 70000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    const sum = Math.round((70000 + (order.kopecks ?? 0) / 100) * 100) / 100;
    const signed = JSON.stringify({ order_id: order.id, amount: sum, payment_id: "sbp-779" });
    const sig = createHmac("sha256", process.env.PAY_NOTIFY_SECRET!).update(signed).digest("hex");
    const tampered = JSON.stringify({ order_id: order.id, amount: sum + 1, payment_id: "sbp-779" });
    const res = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": sig },
      body: tampered,
    });
    expect(res.status).toBe(403);
    expect(getOrder(order.id)!.paid_at).toBeFalsy();
  });

  test("повтор уведомления: оплата не засчитывается дважды", async () => {
    const order = createOrder(562, "sbp4", "contract_review", 80000, "ru");
    updateOrder(order.id, { status: "awaiting" });
    const sum = Math.round((80000 + (order.kopecks ?? 0) / 100) * 100) / 100;
    const body = JSON.stringify({ order_id: order.id, amount: sum, payment_id: "sbp-780" });
    const sig = createHmac("sha256", process.env.PAY_NOTIFY_SECRET!).update(body).digest("hex");
    const first = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": sig },
      body,
    });
    expect(first.status).toBe(200);
    const second = await app.request("/pay/webhook/generic", {
      method: "POST",
      headers: { "content-type": "application/json", "x-pay-signature": sig },
      body,
    });
    expect(second.status).toBe(200);
    const j: any = await second.json();
    expect(j.duplicate).toBe(true);
    expect(notified.filter((n) => n.startsWith(`client#${order.id}`)).length).toBe(1);
  });
});
