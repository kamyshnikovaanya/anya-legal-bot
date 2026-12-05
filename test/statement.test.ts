/**
 * Тест ручной сверки по выписке (запасной путь): CSV, TXT, XLSX, PDF.
 *
 * Проверяем, что бот сам разбирает файл выписки из СберБизнес и достаёт
 * суммы/даты/плательщиков для сопоставления с заказами.
 */

import { describe, expect, test } from "bun:test";
import * as XLSX from "xlsx";

process.env.DATA_DIR = "/tmp/legal-bot-statement-test";

const { parseStatementFile, addStatement, statementSummary } = await import("../src/statement");

const CSV = [
  "Дата;Сумма;Плательщик;Назначение",
  "03.04.2026;12 345,67;ИВАНОВ ИВАН;Перевод за услуги",
  "02.04.2026;5 000,00;ПЕТРОВ П.;Оплата договора",
].join("\n");

describe("разбор выписки", () => {
  test("CSV: находятся суммы, даты и плательщики", async () => {
    const rows = await parseStatementFile("statement.csv", Buffer.from(CSV, "utf8"));
    expect(rows.length).toBe(2);
    const amounts = rows.map((r) => r.amount).sort((a, b) => a - b);
    expect(amounts[0]).toBeCloseTo(5000, 2);
    expect(amounts[1]).toBeCloseTo(12345.67, 2);
    expect(rows.some((r) => r.payer.includes("ИВАНОВ"))).toBe(true);
    expect(rows.every((r) => r.ts > 0)).toBe(true);
  });

  test("TXT: тот же формат, что и CSV", async () => {
    const rows = await parseStatementFile("statement.txt", Buffer.from(CSV, "utf8"));
    expect(rows.length).toBe(2);
  });

  test("XLSX: читаются все листы книги", async () => {
    const wb = XLSX.utils.book_new();
    const sheet1 = XLSX.utils.aoa_to_sheet([
      ["Дата", "Сумма", "Плательщик"],
      ["03.04.2026", "12345,67", "ИВАНОВ ИВАН"],
    ]);
    const sheet2 = XLSX.utils.aoa_to_sheet([
      ["Дата", "Сумма", "Плательщик"],
      ["02.04.2026", "700,50", "СИДОРОВА"],
    ]);
    XLSX.utils.book_append_sheet(wb, sheet1, "Лист1");
    XLSX.utils.book_append_sheet(wb, sheet2, "Лист2");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const rows = await parseStatementFile("statement.xlsx", buf);
    expect(rows.length).toBe(2);
    const amounts = rows.map((r) => r.amount).sort((a, b) => a - b);
    expect(amounts[0]).toBeCloseTo(700.5, 2);
    expect(amounts[1]).toBeCloseTo(12345.67, 2);
  });

  test("пустой файл не роняет разбор", async () => {
    const rows = await parseStatementFile("empty.csv", Buffer.from("", "utf8"));
    expect(Array.isArray(rows)).toBe(true);
  });

  test("загруженные строки сохраняются в базе", async () => {
    const rows = await parseStatementFile("statement.csv", Buffer.from(CSV, "utf8"));
    addStatement(rows);
    const s = statementSummary();
    expect(s.count).toBeGreaterThanOrEqual(2);
  });
});
