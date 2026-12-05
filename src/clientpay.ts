/**
 * Определение оплаты по сообщению клиента.
 *
 * Клиент пишет «перевёл 8000», «оплатил 8 000 ₽», «сбросил 8 000 ₽», «оплатил по СБП» —
 * и присылает время перевода или файл/скрин выписки. Бот сверяет сумму с
 * неоплаченными заказами клиента (с учётом ежедневного роста цены) и, если
 * совпадение однозначное, подтверждает оплату.
 *
 * Важно: одних слов «я оплатил» недостаточно — нужна сумма (и, если указан,
 * время перевода). Никакие реквизиты не выдумываются: не совпало — значит
 * не подтверждено.
 */
import { acceptableAmounts } from "./ordermatch";
import { payableTotal, round2 } from "./pricing";
import type { Order } from "./db";

/** Сумма в тексте: «8 000 ₽», «8000,50 руб», «8000». */
const AMOUNT_RE = /(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:₽|р\.?|руб\.?|рублей|RUB)?/i;

/** Время перевода: «в 14:30», «в 19.05 в 12:05», «сегодня в 10:00». */
const TIME_RE = /(\d{1,2})[:.](\d{2})/;
const DATE_RE = /(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})/;

export type ClientClaim = {
  /** Сумма перевода, если названа. */
  amount: number | null;
  /** Время перевода в мс, если названо. */
  ts: number | null;
  /** Текст, из которого разобрано. */
  raw: string;
};

/** Разбирает сумму и время из сообщения клиента. */
export function parseClientClaim(text: string): ClientClaim {
  const raw = (text || "").trim();
  let amount: number | null = null;
  const m = raw.match(AMOUNT_RE);
  if (m) {
    const intPart = m[1].replace(/[ \u00a0\u202f]/g, "");
    const frac = (m[2] || "").padEnd(2, "0").slice(0, 2);
    const v = Math.round(Number(intPart) * 100 + Number(frac)) / 100;
    if (Number.isFinite(v) && v > 0) amount = v;
  }
  let ts: number | null = null;
  const dm = raw.match(DATE_RE);
  const tm = raw.match(TIME_RE);
  if (tm) {
    let hh = Number(tm[1]);
    const mm = Number(tm[2]);
    if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) {
      const now = new Date();
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
      if (dm) {
        const dd = Number(dm[1]);
        const mo = Number(dm[2]);
        const yy = dm[3].length === 2 ? 2000 + Number(dm[3]) : Number(dm[3]);
        d.setFullYear(yy, mo - 1, dd);
      }
      // Перевод «в будущем» (в пределах суток) — это сегодняшнее время.
      if (d.getTime() > now.getTime() + 12 * 3600_000) d.setTime(d.getTime() - 24 * 3600_000);
      ts = d.getTime();
    }
  }
  return { amount, ts, raw };
}

export type ClaimMatch = {
  order: Order;
  /** Какая сумма заказа совпала. */
  amount: number;
  /** Расхождение с текущей суммой заказа (заказ подорожал после сообщения). */
  stale: boolean;
  /** Насколько давний по времени перевод (мс). */
  ageMs: number | null;
  /** Проблема, если сумма не сошлась. */
  problem?: string;
};

/**
 * Сопоставляет сумму клиента с его неоплаченными заказами.
 * Учитывается рост цены: клиент мог назвать сумму за вчерашний день.
 */
export function matchClientClaim(
  orders: Order[],
  claim: ClientClaim,
  now: number = Date.now(),
): ClaimMatch | null {
  const pool = orders.filter((o) => !o.paid_at && o.status === "awaiting" && o.base_price > 0);
  if (!pool.length) return null;
  if (!claim.amount) {
    const o = pool[pool.length - 1];
    return {
      order: o,
      amount: payableTotal(o, now),
      stale: false,
      ageMs: claim.ts ? now - claim.ts : null,
      problem: "Сумма перевода не названа",
    };
  }
  const amount = round2(claim.amount);
  const hits = pool.filter((o) => acceptableAmounts(o, now).some((a) => round2(a) === amount));
  if (hits.length === 1) {
    const o = hits[0];
    const cur = round2(payableTotal(o, now));
    return {
      order: o,
      amount,
      stale: round2(cur) !== amount,
      ageMs: claim.ts ? now - claim.ts : null,
    };
  }
  if (hits.length > 1) {
    // Несколько заказов с такой же суммой — по сумме не разобрать.
    const o = hits[hits.length - 1];
    return {
      order: o,
      amount,
      stale: false,
      ageMs: claim.ts ? now - claim.ts : null,
      problem: "Такая сумма подходит нескольким заказам — уточните номер заказа",
    };
  }
  const o = pool[pool.length - 1];
  return {
    order: o,
    amount,
    stale: false,
    ageMs: claim.ts ? now - claim.ts : null,
    problem: `Сумма ${amount} ₽ не совпадает с неоплаченным заказом (сейчас ${round2(payableTotal(o, now))} ₽)`,
  };
}
