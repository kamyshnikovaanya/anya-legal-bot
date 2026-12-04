import PDFDocument from "pdfkit";
import { findService } from "./catalog";
import type { Order } from "./db";
import { payConfig } from "./i18n";
import { priceForOrder, waitingDays, moneyFmt } from "./pricing";
import { ESCALATION_PER_DAY } from "./catalog";

export type ReceiptData = {
  orderId: number;
  serviceTitle: string;
  base: number;
  days: number;
  surcharge: number;
  /** Уникальные копейки заказа — входят в итоговую сумму. */
  kopecks: number;
  total: number;
  paidAt: Date;
  recipientName: string;
  recipientPhone: string;
  recipientBank: string;
  clientUsername: string;
  /** Есть ли подтверждённый ИНН/самозанятость (в текущей версии — нет). */
  inn?: string;
};

/**
 * Данные чека. В чеке — фактически оплаченная сумма (включая доплату за дни ожидания),
 * а не базовая цена услуги: в order.price хранится сумма, которую реально перевели.
 */
export function receiptData(o: Order): ReceiptData {
  const s = findService(o.service_code);
  const p = priceForOrder(o);
  const cfg = payConfig();
  const paidTotal = o.price > 0 ? o.price : p.base;
  const days = o.paid_at ? waitingDays(o.created_at, o.paid_at) : p.escalationDays;
  const kop = Math.max(0, Math.min(99, o.kopecks ?? 0));
  return {
    orderId: o.id,
    serviceTitle: s?.title ?? o.service_code,
    base: p.base,
    days,
    surcharge: Math.max(0, Math.round((paidTotal - p.base - kop / 100) * 100) / 100),
    kopecks: kop,
    total: paidTotal,
    paidAt: new Date(o.paid_at ?? Date.now()),
    recipientName: cfg.name,
    recipientPhone: cfg.phone,
    recipientBank: cfg.bank,
    clientUsername: o.username || `id${o.user_id}`,
    inn: process.env.PAY_INN?.trim() || undefined,
  };
}

const FONT_PATH = `${process.env.DATA_DIR || "/data"}/DejaVuSans.ttf`;
const FONT_FALLBACK = new URL("../assets/DejaVuSans.ttf", import.meta.url).pathname;

export async function buildReceiptPdf(d: ReceiptData): Promise<Uint8Array> {
  const money = (n: number) => moneyFmt(n);
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  for (const p of [FONT_PATH, FONT_FALLBACK]) {
    try {
      doc.registerFont("ru", p);
      doc.font("ru");
      break;
    } catch {
      /* пробуем следующий путь */
    }
  }

  doc.fillColor("#2a5a92").fontSize(22).text("ЧЕК");
  doc.moveDown(0.2);
  doc.fillColor("#333").fontSize(12).text(`Заказ #${d.orderId}`);
  doc.moveDown(0.8);

  const row = (k: string, v: string) => {
    doc.fillColor("#555").fontSize(10).text(k);
    doc.fillColor("#111").fontSize(12).text(v);
    doc.moveDown(0.4);
  };

  row("Услуга", d.serviceTitle);
  row("Стоимость", money(d.base));
  if (d.surcharge > 0) row(`Доплата за ожидание (${d.days} дн.)`, money(d.surcharge));
  if (d.kopecks > 0) row("Код платежа (копейки)", `${d.kopecks} коп.`);
  row("Итого", money(d.total));
  row(
    "Рост цены",
    `Сумма зафиксирована в момент оплаты: рост на ${money(ESCALATION_PER_DAY)} за каждый полный день ожидания к этому заказу больше не применяется.`,
  );

  doc.moveDown(0.4);
  doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor("#d7e1ee").stroke();
  doc.moveDown(0.6);

  row("Дата оплаты", d.paidAt.toLocaleString("ru-RU"));
  row("Получатель", d.recipientName);
  row("Телефон для перевода (СБП)", d.recipientPhone);
  if (d.recipientBank) row("Банк получателя", d.recipientBank);
  row("Заказчик", d.clientUsername);
  if (d.inn) row("ИНН получателя", d.inn);

  doc.moveDown(0.6);
  doc.fillColor("#666").fontSize(9).text(
    "Оплата переводом по номеру телефона (СБП). Чек подтверждает оплату услуги. " +
      "Юридическая помощь не гарантирует решение спора: результат зависит от фактов, документов и позиции другой стороны."
  );
  doc.end();
  return new Uint8Array(await done);
}

export function receiptText(d: ReceiptData): string {
  const money = (n: number) => moneyFmt(n);
  const rows = [
    `✔ Чек по заказу #${d.orderId}`,
    `Услуга: ${d.serviceTitle}`,
    `Стоимость: ${money(d.base)}`,
  ];
  if (d.surcharge > 0) rows.push(`Доплата за ожидание (${d.days} дн.): ${money(d.surcharge)}`);
  if (d.kopecks > 0) rows.push(`Код платежа: ${d.kopecks} коп.`);
  rows.push(
    `Итого: ${money(d.total)}`,
    `Сумма зафиксирована в момент оплаты: рост на ${money(ESCALATION_PER_DAY)} за каждый полный день ожидания к этому заказу больше не применяется.`,
    `Получатель: ${d.recipientName}`,
    `Телефон для перевода (СБП): ${d.recipientPhone}`
  );
  if (d.recipientBank) rows.push(`Банк получателя: ${d.recipientBank}`);
  rows.push(`Дата: ${d.paidAt.toLocaleString("ru-RU")}`);
  if (d.inn) rows.push(`ИНН получателя: ${d.inn}`);
  rows.push(
    "",
    "Юридическая помощь не гарантирует решение спора: результат зависит от фактов, документов и позиции другой стороны."
  );
  return rows.join("\n");
}
