/**
 * HTTP-маршруты приёма оплаты: /pay/webhook/<provider> и /pay/notify.
 * Вынесены отдельно от index.ts, чтобы тестировать без Telegram и без сети.
 */

import { Hono } from "hono";
import { PROVIDERS, safeEqual, type RawWebhook } from "./paywebhook";
import { handlePaymentWebhook, type PayDeps } from "./payflow";
import { parseBankNotice } from "./sms";

export type RouteDeps = PayDeps & {
  /** Ручной внутренний путь: подтверждение по номеру заказа и секрету. */
  manualSecret: () => string;
  /** Есть ли уже оплата по заказу. */
  isPaid: (orderId: number) => boolean;
  /** Статус заказа (для ответа «уже оплачен»). */
  orderStatus: (orderId: number) => string;
};

export function createPayApp(deps: RouteDeps) {
  const app = new Hono();

  app.post("/pay/webhook/:provider", async (c) => {
    const provider = String(c.req.param("provider") || "").toLowerCase();
    if (!PROVIDERS.includes(provider as any)) {
      return c.json({ ok: false, error: "unknown_provider" }, 404);
    }
    const raw = await c.req.text();
    const contentType = (c.req.header("content-type") || "").toLowerCase();
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(c.req.query())) params[k] = String(v);
    let json: any;
    if (contentType.includes("application/json")) {
      try {
        json = JSON.parse(raw || "{}");
      } catch {
        return c.json({ ok: false, error: "bad_json" }, 400);
      }
      // Плоские поля JSON-тела тоже доступны как параметры (order_id, amount, ...).
      if (json && typeof json === "object" && !Array.isArray(json)) {
        for (const [k, v] of Object.entries(json)) {
          if (v === null || v === undefined) continue;
          if (typeof v === "object") continue;
          if (params[k] === undefined) params[k] = String(v);
        }
      }
    } else {
      new URLSearchParams(raw).forEach((v, k) => {
        params[k] = v;
      });
    }
    const payload: RawWebhook = { params, json, headers, raw };
    const out = await handlePaymentWebhook(provider, payload, deps);
    return c.json(out.body, out.status as any);
  });

  /**
   * ЮMoney-уведомление о входящем переводе. Провайдер присылает form-тело с
   * notification_type=p2p-incoming и подписью sign (HMAC-SHA256).
   * Адрес настраивается в кабинете ЮMoney — поэтому поддерживаем и /pay/webhook/yoomoney,
   * и этот путь.
   */
  app.post("/webhook/payment", async (c) => {
    const raw = await c.req.text();
    const contentType = (c.req.header("content-type") || "").toLowerCase();
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(c.req.query())) params[k] = String(v);
    let json: any;
    if (contentType.includes("application/json")) {
      try {
        json = JSON.parse(raw || "{}");
      } catch {
        return c.json({ ok: false, error: "bad_json" }, 400);
      }
      if (json && typeof json === "object" && !Array.isArray(json)) {
        for (const [k, v] of Object.entries(json)) {
          if (v === null || v === undefined || typeof v === "object") continue;
          if (params[k] === undefined) params[k] = String(v);
        }
      }
    } else {
      new URLSearchParams(raw).forEach((v, k) => {
        params[k] = v;
      });
    }
    const out = await handlePaymentWebhook("yoomoney", { params, json, headers, raw }, deps);
    return c.json(out.body, out.status as any);
  });

  /** Ручной/внутренний путь: общий для всех провайдеров. */
  app.post("/pay/notify", async (c) => {
    const secret = deps.manualSecret();
    if (!secret) return c.json({ ok: false, error: "not_configured" }, 403);
    const auth = c.req.header("x-pay-secret") || "";
    if (!safeEqual(auth, secret)) return c.json({ ok: false, error: "unauthorized" }, 403);
    try {
      const body: any = await c.req.json();
      const orderId = Number(body?.order_id ?? body?.orderId ?? body?.id);
      const amount = Number(body?.amount ?? body?.sum);
      if (!orderId || !Number.isFinite(amount)) return c.json({ ok: false, error: "bad_request" }, 400);
      const order = deps.getOrder(orderId);
      if (!order) return c.json({ ok: false, error: "order_not_found" }, 404);
      if (deps.isPaid(orderId)) {
        return c.json({ ok: true, order_id: orderId, status: deps.orderStatus(orderId), already_paid: true });
      }
      const expected = deps.currentTotal(orderId);
      if (Math.abs(amount - expected) > 0.011) {
        await deps.warn(
          `⚠️ Провайдер прислал оплату ${amount} ₽ по заказу #${orderId}, а к оплате ${expected} ₽. Сверьте вручную.`,
        );
        return c.json({ ok: false, error: "amount_mismatch", expected });
      }
      await deps.confirm(orderId, amount, "ручное уведомление провайдера");
      return c.json({ ok: true, order_id: orderId, status: "paid" });
    } catch (e) {
      console.error("pay notify", e);
      return c.json({ ok: false, error: "server_error" }, 500);
    }
  });

  /**
   * Уведомление о переводе на карту, присланное с телефона.
   * У личной карты Сбера нет API, но SMS/push от 900 приходит на каждый перевод.
   * Приложение-форвардер на Android (или ручная пересылка текста) отправляет его
   * сюда — бот находит заказ по уникальным копейкам и подтверждает оплату.
   *
   * Авторизация: ?key=ПАРАМЕТР или заголовок x-pay-secret со значением PAY_NOTIFY_SECRET.
   * Тело: {"text":"..."} или form/query text=...  (GET тоже работает: удобно для форвардеров).
   */
  app.all("/pay/sms", async (c) => {
    const secret = deps.manualSecret();
    if (!secret) return c.json({ ok: false, error: "not_configured" }, 403);
    const key = c.req.header("x-pay-secret") || c.req.query("key") || c.req.query("secret") || "";
    if (!safeEqual(key, secret)) return c.json({ ok: false, error: "unauthorized" }, 403);

    let text = c.req.query("text") || c.req.query("body") || "";
    const ct = (c.req.header("content-type") || "").toLowerCase();
    try {
      if (!text && ct.includes("application/json")) {
        const body: any = await c.req.json();
        text = String(body?.text ?? body?.message ?? body?.body ?? "");
      } else if (!text && ct.includes("form")) {
        const form = new URLSearchParams(await c.req.text());
        text = form.get("text") || form.get("message") || form.get("body") || "";
      } else if (!text) {
        text = await c.req.text();
      }
    } catch {
      /* пустое тело */
    }
    const parsed = parseBankNotice(String(text || ""));
    if (!parsed) return c.json({ ok: false, error: "not_a_bank_notice" }, 400);

    const order = deps.matchByAmount(parsed.amount);
    if (!order) {
      await deps.warn(
        `⚠️ Пришёл перевод ${parsed.amount} ₽${parsed.payer ? ` от ${parsed.payer}` : ""}, но ни один неоплаченный заказ на такую сумму не найден. Проверьте вручную.`,
      );
      return c.json({ ok: false, error: "no_matching_order", amount: parsed.amount });
    }
    if (deps.isPaid(order.id)) {
      return c.json({ ok: true, order_id: order.id, already_paid: true });
    }
    await deps.confirm(order.id, parsed.amount, "перевод на карту");
    return c.json({ ok: true, order_id: order.id, amount: parsed.amount, status: "paid" });
  });

  return app;
}
