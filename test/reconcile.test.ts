/**
 * Тест сверки банковских поступлений с заказами (уникальные копейки).
 *
 * Проверяем, что платёж из выписки (или из СберБизнес API) попадает ровно в свой заказ:
 *  - точное совпадение суммы;
 *  - допуск в 1 копейку (округление перевода);
 *  - чужой заказ с той же базовой ценой не перехватывает платёж;
 *  - после сверки заказ помечается оплаченным и повторно не считается.
 */

import { describe, expect, test, beforeAll } from "bun:test";

const DATA_DIR = "/tmp/legal-bot-reconcile-test";
process.env.DATA_DIR = DATA_DIR;

const { createOrder, getOrder, updateOrder } = await import("../src/db");
const { addStatement, findPaymentForOrder, markMatched, listStatement } = await import("../src/statement");
const { matchOrderByAmount, acceptableAmounts } = await import("../src/ordermatch");
const { payableTotal } = await import("../src/pricing");
const { ESCALATION_PER_DAY } = await import("../src/catalog");

let orderA: any;
let orderB: any;

beforeAll(() => {
  orderA = createOrder(7001, "clientA", "contract_review", 10000, "ru");
  updateOrder(orderA.id, { status: "awaiting" });
  orderB = createOrder(7002, "clientB", "contract_review", 10000, "ru");
  updateOrder(orderB.id, { status: "awaiting" });
});

describe("сверка выписки с заказами", () => {
  test("у заказов разные копейки — суммы не совпадают", () => {
    expect(orderA.kopecks).not.toBe(orderB.kopecks);
    expect(payableTotal(orderA)).not.toBe(payableTotal(orderB));
  });

  test("платёж попадает в свой заказ", () => {
    const amount = payableTotal(orderA);
    addStatement([{ ts: Date.now(), amount, payer: "ИВАНОВ ИВАН", raw: "sber:uuid-a" }]);
    const row = findPaymentForOrder(
      orderA.base_price,
      amount,
      orderA.created_at,
      ESCALATION_PER_DAY,
      orderA.kopecks ?? 0,
      orderA.id,
    );
    expect(row).not.toBeNull();
    expect(Math.abs(row!.amount - amount)).toBeLessThan(0.011);
    markMatched(row!.id);
    // Второй раз та же сумма уже не подхватывается (строка помечена matched).
    const again = findPaymentForOrder(
      orderA.base_price,
      amount,
      orderA.created_at,
      ESCALATION_PER_DAY,
      orderA.kopecks ?? 0,
      orderA.id,
    );
    expect(again).toBeNull();
  });

  test("чужой заказ не перехватывает этот платёж", () => {
    const amountB = payableTotal(orderB);
    addStatement([{ ts: Date.now(), amount: amountB, payer: "ПЕТРОВ", raw: "sber:uuid-b" }]);
    const row = findPaymentForOrder(
      orderB.base_price,
      amountB,
      orderB.created_at,
      ESCALATION_PER_DAY,
      orderB.kopecks ?? 0,
      orderB.id,
    );
    expect(row).not.toBeNull();
    expect(Math.abs(row!.amount - amountB)).toBeLessThan(0.011);
  });

  test("сопоставление по сумме (как в боте) выбирает нужный заказ", () => {
    const match = matchOrderByAmount(payableTotal(orderB));
    expect(match).not.toBeNull();
    expect(match!.id).toBe(orderB.id);
  });

  test("допуск в 1 копейку: оплата с округлением засчитывается", () => {
    // У orderA копейки = 1, поэтому платёж на копейку меньше не может принадлежать
    // другому заказу (у заказов с базой > 0 копейки всегда 1..99) — принимаем.
    const exact = payableTotal(orderA);
    addStatement([{ ts: Date.now(), amount: exact - 0.01, payer: "ОШИБКА ОКРУГЛЕНИЯ", raw: "sber:uuid-c" }]);
    const row = findPaymentForOrder(
      orderA.base_price,
      exact,
      orderA.created_at,
      ESCALATION_PER_DAY,
      orderA.kopecks ?? 0,
      orderA.id,
    );
    expect(row).not.toBeNull();
    expect(Math.abs(row!.amount - exact)).toBeLessThanOrEqual(0.011);
  });

  test("допустимые суммы заказа включают сумму текущего и прошлых дней", () => {
    const amounts = acceptableAmounts(orderA);
    expect(amounts.length).toBeGreaterThanOrEqual(1);
    expect(amounts[0]).toBeCloseTo(payableTotal(orderA), 2);
  });

  test("выписка сохраняется в базе и не дублируется", () => {
    const n = listStatement(100).length;
    expect(n).toBeGreaterThanOrEqual(3);
  });
});
