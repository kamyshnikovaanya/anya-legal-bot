/**
 * HTTP-маршруты приёма оплаты: /pay/webhook/<provider> и /pay/notify.
 * Вынесены отдельно от index.ts, чтобы тестировать без Telegram и без сети.
 */

import { Hono } from "hono";
import { PROVIDERS, safeEqual, type RawWebhook } from "./paywebhook";
import { handlePaymentWebhook, type PayDeps } from "./payflow";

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

  return app;
}
