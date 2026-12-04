/**
 * Тест интеграции со СберБизнес API (получение выписки по счёту).
 *
 * Живой банк здесь недоступен, поэтому поднимаем локальный сервер, который повторяет
 * протокол Sber API: OAuth-токен + постраничная выписка (statement/transactions).
 * Проверяем: client_credentials, постраничность, фильтрацию только зачислений (CREDIT),
 * нормализацию сумм и плательщика, поведение без настроек.
 */

import { describe, expect, test, beforeAll, afterAll } from "bun:test";

const DATA_DIR = "/tmp/legal-bot-sber-test";
process.env.DATA_DIR = DATA_DIR;

const { fetchIncoming, normalizeTransactions, sberConfig, sberConfigured } = await import("../src/sber");

let server: ReturnType<typeof Bun.serve>;
let base = "";
const tokenCalls: string[] = [];
const statementCalls: string[] = [];

const PAGE1 = {
  transactions: [
    {
      uuid: "uuid-1",
      operationId: "op-1",
      operationDate: "2026-04-03T10:15:00",
      documentDate: "2026-04-03",
      direction: "CREDIT",
      amount: { amount: 12345.67, currencyName: "RUB" },
      amountRub: { amount: 12345.67, currencyName: "RUB" },
      rurTransfer: { payerName: "ИВАНОВ ИВАН" },
      paymentPurpose: "Перевод за услугу",
    },
    {
      uuid: "uuid-2",
      operationDate: "2026-04-03T11:00:00",
      direction: "DEBIT",
      amount: { amount: 500, currencyName: "RUB" },
      rurTransfer: { payerName: "РАСХОД" },
    },
    {
      uuid: "uuid-3",
      operationDate: "2026-04-03T12:00:00",
      direction: "CREDIT",
      amount: { amount: 1000, currencyName: "USD" },
      rurTransfer: { payerName: "ВАЛЮТА" },
    },
  ],
  _links: [{ rel: "next", href: "?page=2" }],
};

const PAGE2 = {
  transactions: [
    {
      uuid: "uuid-4",
      operationDate: "2026-04-02T09:00:00",
      direction: "CREDIT",
      amount: { amount: 9900.01, currencyName: "RUB" },
      rurTransfer: { payerName: "ПЕТРОВ" },
    },
  ],
  _links: [],
};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname.endsWith("/token")) {
        tokenCalls.push(await req.text());
        return Response.json({ access_token: "tok-123", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/statement/transactions")) {
        statementCalls.push(url.search);
        const auth = req.headers.get("authorization") || "";
        if (auth !== "tok-123") return new Response("unauthorized", { status: 401 });
        const page = Number(url.searchParams.get("page") || "1");
        return Response.json(page === 1 ? PAGE1 : PAGE2);
      }
      return new Response("not found", { status: 404 });
    },
  });
  base = `http://localhost:${server.port}`;
  process.env.SBER_API_BASE = base;
  process.env.SBER_ACCOUNT_NUMBER = "40802810600000200000";
  process.env.SBER_CLIENT_ID = "client-id";
  process.env.SBER_CLIENT_SECRET = "client-secret";
  process.env.SBER_STATEMENT_DAYS = "2";
});

afterAll(() => {
  server.stop(true);
});

describe("СберБизнес API", () => {
  test("нормализация: только зачисления в рублях", () => {
    const rows = normalizeTransactions(PAGE1);
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe("uuid-1");
    expect(rows[0].amount).toBe(12345.67);
    expect(rows[0].payer).toBe("ИВАНОВ ИВАН");
    expect(rows[0].purpose).toBe("Перевод за услугу");
  });

  test("пустой ответ не ломает разбор", () => {
    expect(normalizeTransactions({})).toEqual([]);
    expect(normalizeTransactions(null)).toEqual([]);
  });

  test("client_credentials + постраничная выписка", async () => {
    const txns = await fetchIncoming();
    expect(txns).not.toBeNull();
    expect(txns!.length).toBeGreaterThanOrEqual(2);
    expect(txns!.some((t) => t.id === "uuid-1" && t.amount === 12345.67)).toBe(true);
    // Зачисление за предыдущий день (SBER_STATEMENT_DAYS=2).
    expect(txns!.some((t) => t.id === "uuid-4")).toBe(true);
    // Расход и валютная операция не попали.
    expect(txns!.some((t) => t.id === "uuid-2")).toBe(false);
    expect(txns!.some((t) => t.id === "uuid-3")).toBe(false);
    // Токен запрошен по client_credentials.
    expect(tokenCalls.length).toBeGreaterThan(0);
    expect(tokenCalls[0]).toContain("grant_type=client_credentials");
    // Счёт и дата переданы в запросе выписки.
    expect(statementCalls[0]).toContain("accountNumber=40802810600000200000");
    expect(statementCalls.some((q) => q.includes("page=2"))).toBe(true);
  });

  test("без настроек модуль молча возвращает null", async () => {
    const saved = { ...process.env };
    delete process.env.SBER_ACCOUNT_NUMBER;
    delete process.env.SBER_CLIENT_ID;
    delete process.env.SBER_CLIENT_SECRET;
    delete process.env.SBER_ACCESS_TOKEN;
    expect(sberConfigured()).toBe(false);
    expect(sberConfig()).toBeNull();
    expect(await fetchIncoming()).toBeNull();
    process.env = saved as any;
  });
});
