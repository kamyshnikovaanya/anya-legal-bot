/**
 * Тесты на «добивание» недостающих блоков: если модель ответила коротко
 * или частично, обязательные блоки всё равно доходят до клиента.
 */
import { describe, test, expect } from "bun:test";
import { fillMissingBlocks, degradedBlocks } from "../src/degrade";
import { checkQuality } from "../src/lawyer";

const topic = "Меня уволили за прогул, как оспорить увольнение";

describe("D8: обязательные блоки не теряются", () => {
  test("пустой ответ не меняется", () => {
    expect(fillMissingBlocks("", topic, () => ({} as any))).toBe("");
  });

  test("ответ без блоков получает все недостающие разделы", () => {
    const short = "Короткий ответ без разделов.";
    const out = fillMissingBlocks(short, topic, (a) => {
      const q = checkQuality(a);
      return {
        hasDocuments: q.hasDocuments,
        hasAppeal: q.hasAppeal,
        hasConsequences: q.hasConsequences,
        hasRisks: q.hasRisks,
        hasResult: q.hasResult,
        hasPrice: q.hasPrice,
      };
    });
    expect(out).toContain("Куда обращаться");
    expect(out).toContain("Последствия");
    expect(out).toContain("Как добиться результата");
    expect(out).toContain("Документы");
    expect(out).toContain("Риски и типичные ошибки");
    expect(out).toContain("Итог и услуга");
  });

  test("полный ответ не раздувается", () => {
    const full =
      "Куда обращаться: суд. Последствия: штраф. Как добиться результата: подать иск. " +
      "Документы: договор. Риски и типичные ошибки: риск. Итог и услуга: 5 000 ₽.";
    const out = fillMissingBlocks(full, topic, (a) => {
      const q = checkQuality(a);
      return {
        hasDocuments: q.hasDocuments,
        hasAppeal: q.hasAppeal,
        hasConsequences: q.hasConsequences,
        hasRisks: q.hasRisks,
        hasResult: q.hasResult,
        hasPrice: q.hasPrice,
      };
    });
    expect(out).toBe(full);
  });

  test("блоки по отрасли содержат орган и цену", () => {
    const b = degradedBlocks({ topic });
    expect(b.appeal.length).toBeGreaterThan(10);
    expect(b.service).toContain("₽");
  });
});
