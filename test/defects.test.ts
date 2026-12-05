import { describe, expect, test } from "bun:test";
import { stripInventedActs, loadLawbase, sourcesBlock, unverifiedCitations } from "../src/lawbase";
import { payableTotal, priceForOrder, calcQuote } from "../src/pricing";
import { normalizeLabel, menuAction } from "../src/menu";
import { parseClientClaim, matchClientClaim } from "../src/clientpay";
import type { Order } from "../src/db";

describe("D2: выдуманные номера актов вычищаются", () => {
  const text = [
    "Согласно Федеральному закону от 27.07.2006 № 152-ФЗ «О персональных данных» оператор обязан уведомить.",
    "По закону от 10.01.2003 № 214‑ФЗ нужно подать жалобу.",
    "Также применимо № 1234-ФЗ от 01.02.2020.",
    "И настоящий Налоговый кодекс Российской Федерации (часть первая) от 31.07.1998 № 146-ФЗ, статья 207.",
  ].join("\n");

  const out = stripInventedActs(text);

  test("номера 152-ФЗ, 214‑ФЗ и 1234-ФЗ не попадают к клиенту", () => {
    expect(out).not.toContain("152-ФЗ");
    expect(out).not.toContain("214-ФЗ");
    expect(out).not.toContain("1234-ФЗ");
    expect(out).not.toContain("152‑ФЗ");
    expect(out).not.toContain("214‑ФЗ");
  });

  test("реальная норма из базы остаётся", () => {
    expect(out).toContain("146-ФЗ");
    expect(out).toContain("статья 207");
  });

  test("все номера из текста есть в базе", () => {
    const base = loadLawbase();
    const nums = new Set(base.map((n) => n.num));
    expect(nums.has("146-ФЗ")).toBe(true);
    expect(nums.has("152-ФЗ")).toBe(true);
  });
});

describe("D3: обе официальные ссылки в каждом ответе", () => {
  test("sourcesBlock содержит pravo.gov.ru и consultant.ru", () => {
    const answer = "По Налоговому кодексу Российской Федерации (часть первая) от 31.07.1998 № 146-ФЗ, статья 207.";
    const block = sourcesBlock(answer);
    expect(block).toContain("pravo.gov.ru/proxy/ips/");
    expect(block).toContain("consultant.ru/search/");
  });
});

describe("D4: отраслевые нормы в базе", () => {
  const base = loadLawbase();
  const has = (num: string, article: string) =>
    base.some((n) => n.num === num && n.article === article);

  test("есть нормы по приоритетным актам", () => {
    expect(has("152-ФЗ", "10")).toBe(true);
    expect(has("152-ФЗ", "19")).toBe(true);
    expect(has("146-ФЗ", "207")).toBe(true);
    expect(has("117-ФЗ", "224")).toBe(true);
    expect(has("188-ФЗ", "155")).toBe(true);
    expect(has("188-ФЗ", "159")).toBe(true);
    expect(has("14-ФЗ", "702")).toBe(true);
    expect(has("223-ФЗ", "98")).toBe(true);
    expect(has("138-ФЗ", "22")).toBe(true);
    expect(has("197-ФЗ", "392")).toBe(true);
  });

  test("у норм заполнены часть/пункт там, где это есть в официальном тексте", () => {
    const nk = base.find((n) => n.num === "146-ФЗ" && n.article === "207");
    expect(nk).toBeTruthy();
    const withApart = base.filter((n) => n.num === "146-ФЗ" && n.article === "207" && n.apart);
    expect(withApart.length).toBeGreaterThan(0);
  });

  test("сверка цитаты по части статьи не отбрасывает норму", () => {
    const cited = "Налоговый кодекс Российской Федерации (часть первая) от 31.07.1998 № 146-ФЗ, статья 207, часть 1.";
    const bad = unverifiedCitations(cited);
    expect(bad.length).toBe(0);
  });
});

describe("D6: бесплатная услуга не дорожает", () => {
  const order = {
    id: 1,
    user_id: 1,
    service_code: "diag",
    status: "awaiting",
    base_price: 0,
    kopecks: 0,
    created_at: Date.now() - 3 * 86400_000,
    paid_at: null,
  } as unknown as Order;

  test("payableTotal = 0", () => {
    expect(payableTotal(order)).toBe(0);
  });

  test("priceForOrder.total = 0", () => {
    expect(priceForOrder(order).total).toBe(0);
    expect(priceForOrder(order).escalation).toBe(0);
  });

  test("calcQuote для нулевой базы = 0", () => {
    expect(calcQuote(0, 3).total).toBe(0);
  });
});

describe("Кнопки меню: нормализация подписей", () => {
  test("эмодзи, регистр и «ё» не мешают", () => {
    expect(menuAction("❓ Помощь")?.kind).toBe("help");
    expect(menuAction("❓ помощь")?.kind).toBe("help");
    expect(menuAction("💰 Все цены и правила")?.kind).toBe("prices");
    expect(menuAction("🏠 Меню")?.kind).toBe("menu");
    expect(menuAction("🔎 Найти юриста в моём городе")?.kind).toBe("city_lawyer");
    expect(menuAction("👩‍⚖️ Обо мне")?.kind).toBe("about");
    expect(menuAction("🌐 Язык")?.kind).toBe("lang");
    expect(menuAction("📢 Канал блога")?.kind).toBe("channel");
    expect(menuAction("📋 Мои заказы")?.kind).toBe("orders");
    expect(menuAction("⚖️ Выбрать услугу")?.kind).toBe("services");
  });

  test("название отрасли из меню и из полного названия", () => {
    const a = menuAction("⚖️ Уголовное право — услуги");
    const b = menuAction("⚖️ Уголовное право");
    expect(a?.kind).toBe("category");
    expect(b?.kind).toBe("category");
    if (a?.kind === "category" && b?.kind === "category") {
      expect(a.category).toBe(b.category);
    }
  });

  test("нормализация убирает эмодзи и пунктуацию", () => {
    expect(normalizeLabel("❓ Помощь!")).toBe("помощь");
  });
});

describe("D1: оплата по сообщению клиента", () => {
  const order = {
    id: 7,
    user_id: 5,
    service_code: "consult30",
    status: "awaiting",
    base_price: 8000,
    kopecks: 37,
    created_at: Date.now(),
    paid_at: null,
  } as unknown as Order;

  test("сумма и время разбираются", () => {
    const c = parseClientClaim("перевёл 8 000,37 ₽ в 14:30");
    expect(c.amount).toBe(8000.37);
    expect(c.ts).toBeTruthy();
  });

  test("сумма совпадает с заказом", () => {
    const c = parseClientClaim("оплатил 8000.37");
    const m = matchClientClaim([order], c);
    expect(m?.problem).toBeUndefined();
    expect(m?.amount).toBe(8000.37);
  });

  test("чужая сумма не подтверждается", () => {
    const c = parseClientClaim("оплатил 5000");
    const m = matchClientClaim([order], c);
    expect(m?.problem).toBeTruthy();
  });

  test("без суммы — подтверждения нет", () => {
    const c = parseClientClaim("я оплатил");
    expect(c.amount).toBeNull();
  });
});
