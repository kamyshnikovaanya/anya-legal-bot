/**
 * Вебхуки платёжных провайдеров: проверка подписи и разбор оплаты.
 *
 * Модуль не знает про Telegram и БД — всё важное передаётся зависимостями (deps),
 * поэтому его можно тестировать локально без бота.
 *
 * Поддерживаемые провайдеры (все ключи — только из переменных окружения):
 *  - robokassa  — Result URL, подпись SignatureValue = hash(OutSum:InvId:Пароль#2[:Shp_*])
 *  - yukassa    — уведомление payment.succeeded, подлинность по HTTP Basic (shop_id/secret)
 *  - tbank      — уведомление эквайринга, Token = SHA-256(значения по алфавиту + Password)
 *  - yoomoney   — HTTP-уведомление, sign = HMAC-SHA256(отсортированные параметры)
 *  - leadpay    — уведомление об оплате, hash = HMAC-SHA256(значения по алфавиту)
 *  - generic    — общий путь: заголовок x-pay-secret = PAY_NOTIFY_SECRET
 */

import { createHmac, createHash, timingSafeEqual } from "node:crypto";

export type ProviderName = "robokassa" | "yukassa" | "tbank" | "yoomoney" | "leadpay" | "generic";

export const PROVIDERS: ProviderName[] = ["robokassa", "yukassa", "tbank", "yoomoney", "leadpay", "generic"];

export type ParsedPayment = {
  /** Номер заказа в боте, если провайдер его прислал. */
  orderId?: number;
  /** Сумма в рублях. */
  amount?: number;
  /** Идентификатор платежа у провайдера (для дедупликации). */
  externalId?: string;
  /** Валюта, если провайдер её указал. */
  currency?: string;
};

export type VerifyResult =
  | { ok: true; payment: ParsedPayment }
  | { ok: false; error: string };

/* ---------- утилиты ---------- */

function hmacSha256Hex(key: string, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

function md5Hex(data: string): string {
  return createHash("md5").update(data, "utf8").digest("hex");
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
}

/** RFC 3986 кодирование, как требует ЮMoney. */
function enc(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Сравнение строк без утечки времени по символам. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  if (ba.length !== bb.length) {
    // Всё равно сравниваем что-то одинаковой длины, чтобы время не зависело от входа.
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

/** Сравнение hex-хэшей без утечки времени. */
function safeEqualHex(a: string, b: string): boolean {
  return safeEqual(a.toLowerCase(), b.toLowerCase());
}

/** Параметры запроса (query + form body) в виде плоского объекта. */
export function flattenParams(input: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/* ---------- Robokassa ---------- */

/**
 * База подписи Robokassa: Login:OutSum:InvId:Password2[:Shp_x=value:...].
 * Логин магазина — обязательная часть (по документации Robokassa),
 * Shp-параметры добавляются по алфавиту, если они есть в Result URL.
 */
function robokassaSignatureBases(p: Record<string, string>, password2: string, login: string): string[] {
  const shp = Object.keys(p)
    .filter((k) => k.toLowerCase().startsWith("shp_"))
    .sort()
    .map((k) => `${k}=${p[k]}`);
  const head = `${login}:${p.OutSum ?? ""}:${p.InvId ?? ""}:${password2}`;
  const bases = [head];
  if (shp.length) bases.push(`${head}:${shp.join(":")}`);
  return bases;
}

/**
 * Подпись Robokassa: метод хэширования выбирается в технических настройках магазина,
 * поэтому принимаем и MD5, и SHA-256 (регистр hex не важен).
 */
export function verifyRobokassa(p: Record<string, string>): VerifyResult {
  const password2 = process.env.ROBOKASSA_PASSWORD2 || process.env.ROBOKASSA_PASSWORD_2 || "";
  const login = process.env.ROBOKASSA_LOGIN || "";
  if (!password2) return { ok: false, error: "not_configured" };
  const sig = (p.SignatureValue || p.signature || "").trim();
  if (!sig) return { ok: false, error: "no_signature" };
  const candidates = robokassaSignatureBases(p, password2, login).flatMap((b) => [md5Hex(b), sha256Hex(b)]);
  if (!candidates.some((c) => safeEqualHex(c, sig))) {
    return { ok: false, error: "bad_signature" };
  }
  const amount = num(p.OutSum);
  if (amount === undefined) return { ok: false, error: "no_amount" };
  // Номер заказа в боте: сначала Shp_order_id, затем InvId (если это номер заказа).
  const shpOrder = Object.keys(p).find((k) => k.toLowerCase() === "shp_order_id");
  const invId = num(p.InvId);
  const orderId = num(shpOrder ? p[shpOrder] : undefined) ?? invId;
  return {
    ok: true,
    payment: {
      amount,
      orderId: orderId !== undefined ? Math.trunc(orderId) : undefined,
      externalId: p.InvId || undefined,
      currency: "RUB",
    },
  };
  void login;
}

/* ---------- ЮKassa ---------- */

export function verifyYukassa(body: any, headers: Record<string, string>): VerifyResult {
  const shopId = process.env.YOOKASSA_SHOP_ID || "";
  const secret = process.env.YOOKASSA_SECRET_KEY || "";
  if (!shopId || !secret) return { ok: false, error: "not_configured" };
  const auth = headers["authorization"] || "";
  if (!auth.toLowerCase().startsWith("basic ")) return { ok: false, error: "no_signature" };
  const raw = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
  const sep = raw.indexOf(":");
  const user = sep >= 0 ? raw.slice(0, sep) : raw;
  const pass = sep >= 0 ? raw.slice(sep + 1) : "";
  if (!safeEqual(user, shopId) || !safeEqual(pass, secret)) return { ok: false, error: "bad_signature" };
  const event = String(body?.event || "");
  if (event && event !== "payment.succeeded") return { ok: false, error: "event_ignored" };
  const amount = num(body?.object?.amount?.value);
  if (amount === undefined) return { ok: false, error: "no_amount" };
  const meta = body?.object?.metadata || {};
  const orderId = num(meta.order_id ?? meta.orderId ?? body?.object?.order_id);
  return {
    ok: true,
    payment: {
      amount,
      orderId: orderId !== undefined ? Math.trunc(orderId) : undefined,
      externalId: String(body?.object?.id || body?.object?.payment_id || "") || undefined,
      currency: String(body?.object?.amount?.currency || "RUB"),
    },
  };
}

/* ---------- Т-Банк ---------- */

export function verifyTbank(body: any): VerifyResult {
  const password = process.env.TBANK_PASSWORD || "";
  if (!password) return { ok: false, error: "not_configured" };
  const token = String(body?.Token || "").toLowerCase();
  if (!token) return { ok: false, error: "no_signature" };
  const parts: { k: string; v: string }[] = [];
  for (const [k, v] of Object.entries(body || {})) {
    if (k === "Token" || k === "Data" || k === "Receipt") continue;
    if (v === null || v === undefined) continue;
    if (typeof v === "object") continue;
    parts.push({ k, v: typeof v === "boolean" ? (v ? "true" : "false") : String(v) });
  }
  parts.push({ k: "Password", v: password });
  parts.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const calc = sha256Hex(parts.map((p) => p.v).join(""));
  if (!safeEqualHex(calc, token)) return { ok: false, error: "bad_signature" };
  const status = String(body?.Status || "");
  if (status && !["CONFIRMED", "AUTHORIZED", "COMPLETED"].includes(status)) {
    return { ok: false, error: "event_ignored" };
  }
  // В уведомлении Т-Банка сумма в копейках.
  const amountMinor = num(body?.Amount);
  if (amountMinor === undefined) return { ok: false, error: "no_amount" };
  const orderId = num(body?.OrderId);
  return {
    ok: true,
    payment: {
      amount: amountMinor / 100,
      orderId: orderId !== undefined ? Math.trunc(orderId) : undefined,
      externalId: String(body?.PaymentId || body?.TerminalKey || "") || undefined,
      currency: "RUB",
    },
  };
}

/* ---------- ЮMoney ---------- */

/** Подпись ЮMoney: HMAC-SHA256 по параметрам, отсортированным по алфавиту. */
export function verifyYoomoney(p: Record<string, string>): VerifyResult {
  const secret = process.env.YOOMONEY_NOTIFY_SECRET || process.env.YOOMONEY_SECRET_KEY || "";
  if (!secret) return { ok: false, error: "not_configured" };
  const sign = (p.sign || p.Sign || "").trim().toLowerCase();
  if (!sign) return { ok: false, error: "no_signature" };
  const keys = Object.keys(p)
    .filter((k) => k !== "sign" && k !== "Sign" && k !== "sha1_hash")
    .sort();
  // ЮMoney считает HMAC-SHA256 по URL-строке параметров. Встречаются две записи:
  // с закодированными ключами и только значениями — принимаем обе.
  const variants = [
    keys.map((k) => `${enc(k)}=${enc(p[k])}`).join("&"),
    keys.map((k) => `${k}=${enc(p[k])}`).join("&"),
    keys.map((k) => `${k}=${p[k]}`).join("&"),
  ];
  if (!variants.some((d) => safeEqualHex(hmacSha256Hex(secret, d), sign))) {
    return { ok: false, error: "bad_signature" };
  }
  // Тип уведомления: подтверждаем только входящие переводы.
  const ntype = String(p.notification_type || "").toLowerCase();
  if (ntype && ntype !== "p2p-incoming" && ntype !== "card-incoming") {
    return { ok: false, error: "event_ignored" };
  }
  const amount = num(p.amount);
  if (amount === undefined) return { ok: false, error: "no_amount" };
  const label = String(p.label || "");
  const m = label.match(/order[:= ]?(\d+)/i);
  const orderId = m ? Number(m[1]) : num(p.order_id);
  return {
    ok: true,
    payment: {
      amount,
      orderId: orderId !== undefined ? Math.trunc(orderId) : undefined,
      externalId: String(p.operation_id || "") || undefined,
      currency: String(p.currency || "RUB"),
    },
  };
}

/* ---------- LeadPay ---------- */

export function verifyLeadpay(p: Record<string, string>): VerifyResult {
  const token = process.env.LEADPAY_TOKEN || "";
  if (!token) return { ok: false, error: "not_configured" };
  const hash = (p.hash || "").trim().toLowerCase();
  if (!hash) return { ok: false, error: "no_signature" };
  const keys = Object.keys(p).filter((k) => k !== "hash").sort();
  const valuesConcat = keys.map((k) => p[k]).join("");
  const pairs = keys.map((k) => `${enc(k)}=${enc(p[k])}`).join("&");
  const variants = [hmacSha256Hex(token, valuesConcat), hmacSha256Hex(token, pairs)];
  if (!variants.some((v) => safeEqualHex(v, hash))) return { ok: false, error: "bad_signature" };
  const status = String(p.status || "").toLowerCase();
  if (status && status !== "success" && status !== "paid") return { ok: false, error: "event_ignored" };
  const amount = num(p.summa ?? p.amount);
  if (amount === undefined) return { ok: false, error: "no_amount" };
  const orderId = num(p.order_id ?? p.id);
  return {
    ok: true,
    payment: {
      amount,
      orderId: orderId !== undefined ? Math.trunc(orderId) : undefined,
      externalId: String(p.order_id || p.id || "") || undefined,
      currency: "RUB",
    },
  };
}

/* ---------- Общий путь ---------- */

/**
 * Универсальный приём вебхука (СБП/эквайринг с собственным шлюзом).
 *
 * Два способа подтвердить подлинность:
 *  1) x-pay-signature — HMAC-SHA256(PAY_NOTIFY_SECRET, тело запроса) в hex.
 *     Это подпись тела: подделать или изменить сумму/номер заказа нельзя.
 *  2) x-pay-secret — сам секрет заголовком (простой вариант, когда провайдер так умеет).
 *
 * Сравнение — постоянного времени, чтобы по задержке нельзя было подбирать секрет.
 */
export function verifyGeneric(
  p: Record<string, string>,
  headers: Record<string, string>,
  rawBody?: string,
): VerifyResult {
  const secret = process.env.PAY_NOTIFY_SECRET || "";
  if (!secret) return { ok: false, error: "not_configured" };

  const sig = String(headers["x-pay-signature"] || p.signature || "").trim();
  let authed = false;
  if (sig) {
    if (rawBody === undefined) return { ok: false, error: "no_body" };
    const calc = hmacSha256Hex(secret, rawBody);
    authed = safeEqualHex(calc, sig);
    // Некоторые шлюзы подписывают канонизированную строку параметров, а не тело.
    if (!authed) {
      const canonical = Object.keys(p)
        .filter((k) => k !== "signature")
        .sort()
        .map((k) => `${enc(k)}=${enc(p[k])}`)
        .join("&");
      authed = safeEqualHex(hmacSha256Hex(secret, canonical), sig);
    }
  } else {
    const provided = headers["x-pay-secret"] || p.pay_secret || "";
    authed = safeEqual(provided, secret);
  }
  if (!authed) return { ok: false, error: "bad_signature" };

  const orderId = num(p.order_id ?? p.orderId ?? p.id);
  const amount = num(p.amount ?? p.sum);
  if (amount === undefined) return { ok: false, error: "no_amount" };
  return {
    ok: true,
    payment: {
      amount,
      orderId: orderId !== undefined ? Math.trunc(orderId) : undefined,
      externalId: p.payment_id || p.provider_payment_id || p.transaction_id || p.id || undefined,
      currency: p.currency || "RUB",
    },
  };
}

/* ---------- Диспетчер ---------- */

export type RawWebhook = {
  /** Параметры query + form-тела (для form-провайдеров). */
  params: Record<string, string>;
  /** Разобранное JSON-тело (для JSON-провайдеров). */
  json?: any;
  headers: Record<string, string>;
  /** Исходное тело запроса как есть — нужно для проверки HMAC-подписи. */
  raw?: string;
};

export function verifyWebhook(provider: string, raw: RawWebhook): VerifyResult {
  const p = raw.params;
  switch (provider) {
    case "robokassa":
      return verifyRobokassa(p);
    case "yukassa":
      return verifyYukassa(raw.json, raw.headers);
    case "tbank":
      return verifyTbank(raw.json);
    case "yoomoney":
      return verifyYoomoney(p);
    case "leadpay":
      return verifyLeadpay(p);
    case "generic":
      return verifyGeneric(p, raw.headers, raw.raw);
    default:
      return { ok: false, error: "unknown_provider" };
  }
}
