/**
 * Оплата внутри бота для автосценария «ГАЙД» (продукт 990 ₽).
 *
 * Правила:
 *  — никаких карт и новых способов оплаты: только СБП по реквизитам самозанятого
 *    и (если Анна создала) платёжная ссылка PAY_LINK_990;
 *  — подтверждение оплаты независимое: сверка по выписке и по чекам «Мой налог»
 *    по сумме и времени, а не «клиент сказал, что оплатил»;
 *  — сумму считает бот: 990 ₽ база + 3 000 ₽ за каждый полный день неоплаты
 *    (та же лестница, что в основном боте);
 *  — после подтверждённой оплаты бот сам отдаёт три ссылки: PDF, шаблоны, оферту;
 *  — письмо после оплаты — по шаблону access-email.md, без вложений.
 *
 * Модуль не знает про Telegram: тексты и ссылки возвращаются наружу.
 */

import { kvGet, kvSet, db } from "./db";
import { accessEmail, bumpCount, gaidConfig, type GaidConfig } from "./gaid";

/** Заказ автосценария в kv (отдельные ключи, чтобы не путать с живыми заказами). */
const ORDER_KEY = (uid: number) => `gaid:order:${uid}`;

const DAY = 24 * 60 * 60 * 1000;

export type GaidOrder = {
  id: number;
  user_id: number;
  username: string;
  /** Базовая цена гайда — 990 ₽, без роста. */
  base_price: number;
  /** Сумма к оплате на момент создания (база + рост). */
  amount: number;
  created_at: number;
  status: "awaiting" | "paid" | "issued";
  paid_at: number | null;
  /** Фактически оплаченная сумма. */
  paid_amount?: number;
  /** Версия продукта: 990 или 1490. */
  tier: "standard" | "niche";
};

/** Полные дни ожидания — как в основном боте. */
export function waitingDays(createdAt: number, now = Date.now()): number {
  return Math.max(0, Math.floor((now - createdAt) / DAY));
}

/** Сумма к оплате: база + рост за полные дни ожидания. */
export function gaidTotal(order: { base_price: number; created_at: number }, now = Date.now()): number {
  const days = waitingDays(order.created_at, now);
  return Math.round((order.base_price + days * 3000) * 100) / 100;
}

/** Создаёт (или возвращает существующий) заказ автосценария. */
export function createGaidOrder(
  userId: number,
  username: string,
  now = Date.now(),
  cfg: GaidConfig = gaidConfig(),
  tier: "standard" | "niche" = "standard",
): GaidOrder {
  const raw = kvGet(ORDER_KEY(userId));
  if (raw) {
    try {
      const o = JSON.parse(raw) as GaidOrder;
      if (o.status === "awaiting") return o;
    } catch {
      /* повреждённое состояние — создаём заново */
    }
  }
  const base = tier === "niche" ? cfg.nichePrice : cfg.price;
  const order: GaidOrder = {
    id: nextGaidOrderId(now),
    user_id: userId,
    username,
    base_price: base,
    amount: base,
    created_at: now,
    status: "awaiting",
    paid_at: null,
    tier,
  };
  writeGaidOrder(order);
  bumpCount("order");
  return order;
}

export function writeGaidOrder(order: GaidOrder): void {
  kvSet(ORDER_KEY(order.user_id), JSON.stringify(order));
}

export function readGaidOrder(userId: number): GaidOrder | null {
  const raw = kvGet(ORDER_KEY(userId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GaidOrder;
  } catch {
    return null;
  }
}

function nextGaidOrderId(now: number): number {
  const row = db
    .query("SELECT value FROM kv WHERE key LIKE 'gaid:orderid:%' ORDER BY key DESC LIMIT 1")
    .get() as { value: string } | null;
  const last = Number(row?.value || "0");
  const id = Math.max(last + 1, Math.floor(now / 1000) % 100000);
  kvSet(`gaid:orderid:${id}`, String(id));
  return id;
}

/* ---------- тексты оплаты ---------- */

/** Сумма словами: «990 ₽», «3 990 ₽». */
export function moneyRu(n: number): string {
  return n.toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ₽";
}

/**
 * Реквизиты СБП: тот же текст, что в основном боте, никаких карт.
 * Пустые реквизиты не выдумываются — тогда бот предлагает платёжную ссылку.
 */
export function gaidPaymentText(
  order: GaidOrder,
  phone: string,
  name: string,
  bank = "",
  now = Date.now(),
  cfg: GaidConfig = gaidConfig(),
): string {
  const total = gaidTotal(order, now);
  const lines: string[] = [];
  lines.push(
    `Гайд «Без лица. 30 форматов рилс» — ${moneyRu(total)}.`,
  );
  if (phone && name) {
    lines.push("");
    lines.push(
      `Переведите ${moneyRu(total)} через СБП на номер ${phone}, получатель ${name}` + (bank ? `, ${bank}` : "") + ".",
    );
  }
  if (cfg.offerUrl) {
    lines.push("");
    lines.push(`Оферта: ${cfg.offerUrl}`);
  }
  lines.push("");
  lines.push(
    "Оплата подтверждается автоматически по выписке или чеку «Мой налог» — как только увижу перевод, " +
      "пришлю PDF-гайд и ссылки на шаблоны сюда, в чат.",
  );
  // Лестница роста касается только перевода по СБП: у платёжной ссылки своя сумма.
  if (!cfg.payLink990 && order.base_price > 0 && gaidTotal(order, now + DAY) > total) {
    lines.push("");
    lines.push(
      `⚠️ Если сегодня не оплатите, завтра цена вырастет на 3 000 ₽ за каждый полный день ожидания ` +
        `(завтра к оплате — ${moneyRu(gaidTotal(order, now + DAY))}).`,
    );
  }
  return lines.join("\n");
}

/**
 * Fallback, когда платёжная ссылка не настроена (PAY_LINK_990 пуст).
 * Бот не притворяется, что ссылка есть.
 */
export function gaidPaymentFallbackText(cfg: GaidConfig = gaidConfig()): string {
  return (
    `Оплата прямо в боте скоро станет доступна. Пока гайд за ${cfg.price} ₽ — на странице: ${cfg.pricePage}` +
    (cfg.offerUrl ? `\n\nОферта: ${cfg.offerUrl}` : "")
  );
}

/* ---------- независимое подтверждение оплаты ---------- */

type StmtRow = { id: number; amount: number; ts: number; matched: number };

/**
 * Допустимые суммы заказа: база + рост за 0..N полных дней ожидания.
 * Клиент мог перевести в любой из этих дней.
 */
export function acceptableGaidAmounts(order: GaidOrder, now = Date.now()): number[] {
  const days = waitingDays(order.created_at, now);
  const out: number[] = [];
  for (let k = days; k >= 0; k--) {
    out.push(Math.round((order.base_price + k * 3000) * 100) / 100);
  }
  return out;
}

/**
 * Ищет неподтверждённую оплату по выписке: сумма заказа (с учётом роста)
 * и время не раньше заказа. При двух и более подходящих платежах решение
 * не принимается автоматически — это ручная сверка Анны.
 */
export function matchGaidPayment(
  order: GaidOrder,
  now = Date.now(),
): { row: StmtRow | null; ambiguous: boolean } {
  const acceptable = acceptableGaidAmounts(order, now).map((a) => Math.round(a * 100));
  const dayStart = new Date(order.created_at);
  dayStart.setHours(0, 0, 0, 0);
  const rows = db
    .query("SELECT id, amount, ts, matched FROM statement WHERE matched=0 AND ts>=? ORDER BY ts DESC LIMIT 300")
    .all(dayStart.getTime()) as StmtRow[];
  const hits = rows.filter((r) => {
    const c = Math.round(r.amount * 100);
    return acceptable.some((a) => Math.abs(c - a) <= 1);
  });
  if (hits.length === 0) return { row: null, ambiguous: false };
  if (hits.length > 1) return { row: null, ambiguous: true };
  return { row: hits[0], ambiguous: false };
}

/** Пометить заказ оплаченным. */
export function markGaidPaid(order: GaidOrder, amount: number, now = Date.now()): GaidOrder {
  const paid: GaidOrder = { ...order, status: "paid", paid_at: now, paid_amount: amount };
  writeGaidOrder(paid);
  if (order.status !== "paid" && order.status !== "issued") {
    bumpCount("paid");
    bumpCount("revenue", Math.round(amount * 100) / 100);
  }
  return paid;
}

/** Пометить заказ выданным (ссылки отправлены). */
export function markGaidIssued(order: GaidOrder): GaidOrder {
  const issued: GaidOrder = { ...order, status: "issued" };
  writeGaidOrder(issued);
  return issued;
}

/* ---------- выдача после оплаты ---------- */

/** Три ссылки, которые бот отдаёт после подтверждённой оплаты. */
export type GaidDelivery = {
  /** Ссылка на PDF-гайд. */
  productUrl: string;
  /** Ссылка на страницу с шаблонами. */
  templatesUrl: string;
  /** Ссылка на оферту. */
  offerUrl: string;
  /** Чего не хватает (пусто — всё настроено). */
  missing: string[];
};

/**
 * Собирает выдачу: три ссылки. Если ссылки не заданы — честно перечисляем,
 * чего не хватает, ничего не выдумывая.
 */
export function collectGaidDelivery(cfg: GaidConfig = gaidConfig()): GaidDelivery {
  const missing: string[] = [];
  if (!cfg.productUrl) missing.push("PRODUCT_URL");
  if (!cfg.templatesUrl) missing.push("TEMPLATES_URL");
  if (!cfg.offerUrl) missing.push("OFFER_URL");
  return {
    productUrl: cfg.productUrl,
    templatesUrl: cfg.templatesUrl,
    offerUrl: cfg.offerUrl,
    missing,
  };
}

/** Текст выдачи: три ссылки, без вложений. */
export function gaidDeliveryText(delivery: GaidDelivery): string {
  const lines = ["Готово — оплата подтверждена. Вот всё, что нужно:", ""];
  lines.push(`📄 PDF-гайд «Без лица. 30 форматов рилс»: ${delivery.productUrl}`);
  lines.push(`🧩 Шаблоны Canva/CapCut (30 файлов): ${delivery.templatesUrl}`);
  lines.push(`📄 Оферта: ${delivery.offerUrl}`);
  lines.push("");
  lines.push("Начните со страницы 3 — там 5 форматов, которые можно снять сегодня.");
  return lines.join("\n");
}

/** Письмо после оплаты: три подстановки, вложений нет. */
export function gaidAccessLetter(cfg: GaidConfig = gaidConfig(), name = ""): { subject: string; body: string } {
  return accessEmail(cfg, name);
}
