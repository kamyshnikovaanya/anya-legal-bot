/**
 * Тесты новых цен и роста цены за ожидание оплаты.
 *
 * Время фиксированное (никакой «сегодняшней» даты): расчёт полных дней
 * проверяется на 0, 1 и нескольких сутках ожидания.
 */

import { describe, expect, test } from "bun:test";

const { SERVICES, PRICING, ESCALATION_PER_DAY, priceByTier } = await import("../src/catalog");
const { waitingDays, payableTotal, priceForOrder, quotedTotal, growthNotice, moneyFmt, escalationNotice } =
  await import("../src/pricing");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0); // 01.12.2026 12:00 UTC — фиксированная точка отсчёта

describe("цены каталога", () => {
  test("все платные услуги переоценены по лестнице, диапазон 15 000–150 000 ₽", () => {
    const paid = SERVICES.filter((s) => s.price > 0);
    expect(paid.length).toBeGreaterThan(30);
    for (const s of paid) {
      expect(s.price).toBeGreaterThanOrEqual(15_000);
      expect(s.price).toBeLessThanOrEqual(150_000);
    }
  });

  test("бесплатная диагностика осталась 0 ₽", () => {
    const diag = SERVICES.find((s) => s.code === "diag");
    expect(diag).toBeDefined();
    expect(diag!.price).toBe(0);
  });

  test("лестница цен соответствует таблице Анны", () => {
    const cases: [number, number][] = [
      [0, 0],
      [5_000, 15_000],
      [5_999, 15_000],
      [6_000, 20_000],
      [8_999, 20_000],
      [9_000, 25_000],
      [11_999, 25_000],
      [12_000, 30_000],
      [14_999, 30_000],
      [15_000, 40_000],
      [19_999, 40_000],
      [20_000, 50_000],
      [24_999, 50_000],
      [25_000, 70_000],
      [44_999, 70_000],
      [45_000, 90_000],
      [80_000, 150_000],
    ];
    for (const [old, now] of cases) {
      expect(priceByTier(old)).toBe(now);
    }
  });

  test("рост за день — 3 000 ₽ и вынесен в одно место (PRICING)", () => {
    expect(ESCALATION_PER_DAY).toBe(3_000);
    expect(PRICING.escalationPerDay).toBe(3_000);
  });
});

describe("рост цены за ожидание", () => {
  test("0 полных дней — роста нет", () => {
    expect(waitingDays(T0, T0 + 23 * 3600_000)).toBe(0);
    const o = { base_price: 20_000, created_at: T0, status: "awaiting", kopecks: 0 };
    expect(payableTotal(o, T0 + 23 * 3600_000)).toBe(20_000);
    expect(priceForOrder(o, T0 + 23 * 3600_000).escalation).toBe(0);
  });

  test("ровно 1 полный день — +3 000 ₽", () => {
    expect(waitingDays(T0, T0 + DAY)).toBe(1);
    const o = { base_price: 20_000, created_at: T0, status: "awaiting", kopecks: 0 };
    expect(payableTotal(o, T0 + DAY)).toBe(23_000);
  });

  test("3 полных дня — +9 000 ₽, частичные сутки вверх не округляются", () => {
    expect(waitingDays(T0, T0 + 3 * DAY + 3600_000)).toBe(3);
    const o = { base_price: 15_000, created_at: T0, status: "awaiting", kopecks: 0 };
    expect(payableTotal(o, T0 + 3 * DAY + 3600_000)).toBe(24_000);
    expect(quotedTotal(o, 3)).toBe(24_000);
  });

  test("сумма растёт монотонно на каждом дне", () => {
    const o = { base_price: 25_000, created_at: T0, status: "awaiting", kopecks: 0 };
    let prev = -1;
    for (let d = 0; d <= 10; d++) {
      const s = payableTotal(o, T0 + d * DAY);
      expect(s).toBe(25_000 + d * 3_000);
      expect(s).toBeGreaterThan(prev);
      prev = s;
    }
  });

  test("бесплатная услуга не дорожает", () => {
    const o = { base_price: 0, created_at: T0, status: "awaiting", kopecks: 0 };
    expect(payableTotal(o, T0 + 10 * DAY)).toBe(0);
    expect(growthNotice(o, T0 + 10 * DAY)).toContain("бесплатная");
  });

  test("после оплаты сумма фиксируется и рост прекращается", () => {
    const o = { base_price: 20_000, created_at: T0, status: "paid", paid_at: T0 + DAY, kopecks: 0 };
    const p = priceForOrder(o, T0 + 20 * DAY);
    expect(p.total).toBe(20_000);
    expect(p.locked).toBe(true);
    expect(p.escalation).toBe(0);
  });

  test("уведомление клиенту прямо говорит, на сколько выросла цена", () => {
    const o = { base_price: 20_000, created_at: T0, status: "awaiting", kopecks: 0 };
    const n = growthNotice(o, T0 + 2 * DAY);
    expect(n).toContain(`Цена выросла на ${moneyFmt(6_000)}`);
    expect(n).toContain("2 дня ожидания");
    expect(n).toContain(moneyFmt(26_000));
    // сумма в уведомлении совпадает с расчётом
    expect(n).toContain(moneyFmt(payableTotal(o, T0 + 2 * DAY)));
  });

  test("предупреждение о будущем росте осталось в каталоге услуг", () => {
    expect(escalationNotice(20_000)).toContain(moneyFmt(3_000));
  });
});
