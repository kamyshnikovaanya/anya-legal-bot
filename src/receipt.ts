import PDFDocument from "pdfkit";
import { findService } from "./catalog";
import type { Order } from "./db";
import { payConfig } from "./i18n";
import { priceForOrder } from "./pricing";

export type ReceiptData = {
  orderId: number;
  serviceTitle: string;
  base: number;
  days: number;
  surcharge: number;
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
 * Данные чека. После оплаты сумма зафиксирована: priceForOrder для оплаченного заказа
 * всегда возвращает базовую цену (см. pricing.ts).
 */
export function receiptData(o: Order): ReceiptData {
  const s = findService(o.service_code);
  const p = priceForOrder(o);
  const cfg = payConfig();
  return {
    orderId: o.id,
    serviceTitle: s?.title ?? o.service_code,
    base: p.base,
    days: p.escalationDays,
    surcharge: p.escalation,
    total: p.total,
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
  const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";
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
  row("Итого", money(d.total));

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
  const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";
  const rows = [
    `✔ Чек по заказу #${d.orderId}`,
    `Услуга: ${d.serviceTitle}`,
    `Стоимость: ${money(d.base)}`,
  ];
  if (d.surcharge > 0) rows.push(`Доплата за ожидание (${d.days} дн.): ${money(d.surcharge)}`);
  rows.push(
    `Итого: ${money(d.total)}`,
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
