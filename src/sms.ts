/**
 * Разбор банковских SMS/push-уведомлений о входящем переводе.
 *
 * Зачем: у личной карты Сбера нет API. Но телефон Анны получает SMS/push от 900
 * на каждый перевод. Если пересылать их в бота (вручную или приложением-форвардером
 * на Android), бот сам находит заказ по уникальным копейкам и подтверждает оплату.
 *
 * Поддерживаемые формы (примеры реальных сообщений Сбера):
 *   «Перевод 5 000,01р. от ИВАН ИВАН ИВАНОВИЧ. Баланс: 12 000р.»
 *   «Перевод 5000.01 ₽ от И. И. Иванова»
 *   «Зачисление 13 000,00 RUB. Перевод от АННА К.»
 *   «Поступление 8000,37 руб от КЛИЕНТ»
 */

export type ParsedPayment = {
  /** Сумма в рублях с копейками. */
  amount: number;
  /** Плательщик, если удалось выделить. */
  payer: string;
  /** Исходный текст. */
  raw: string;
};

const AMOUNT_RE =
  /(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:₽|р\.?|руб\.?|RUB|рублей)/i;

const PAYER_RES = [
  /от\s+([А-ЯЁA-Z][А-ЯЁA-Z\s.]{1,60}?)(?:[.,]|\s+Баланс|\s*$)/i,
  /от\s+([А-ЯЁ][а-яё]+\s+[А-ЯЁ]\.\s?[А-ЯЁ]?\.?)/,
];

/** Текст похож на уведомление о входящем переводе? */
export function looksLikeBankNotice(text: string): boolean {
  const t = (text || "").trim();
  if (t.length < 8) return false;
  // Списания и покупки — не входящий перевод.
  if (/списан|покупк|оплата\s+услуг|перевод\s+с\s+карты/i.test(t)) return false;
  const hasWord = /(перевод|зачислен|поступлен|пополнен|получен\s+перевод|входящ)/i.test(t);
  const hasMoney = AMOUNT_RE.test(t);
  return hasWord && hasMoney;
}

/** Разбирает сумму и плательщика. Возвращает null, если это не похоже на платёж. */
export function parseBankNotice(text: string): ParsedPayment | null {
  const raw = (text || "").trim();
  if (!raw) return null;
  const m = raw.match(AMOUNT_RE);
  if (!m) return null;
  const intPart = m[1].replace(/[ \u00a0\u202f]/g, "");
  const frac = (m[2] || "").padEnd(2, "0").slice(0, 2);
  const amount = Math.round(Number(intPart) * 100 + Number(frac)) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  let payer = "";
  for (const re of PAYER_RES) {
    const p = raw.match(re);
    if (p && p[1]) {
      payer = p[1].replace(/\s+/g, " ").trim();
      break;
    }
  }
  return { amount, payer, raw };
}
