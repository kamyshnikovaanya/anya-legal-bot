import { describe, expect, test, beforeEach } from "bun:test";
import { existsSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import {
  GAID_TOUCH24_DELAY_MS,
  GAID_TOUCH72_DELAY_MS,
  accessEmail,
  dueTouches,
  gaidConfig,
  isGaidWord,
  isStopWord,
  leadMessage,
  leadReady,
  markTouched,
  markUserMessage,
  readLead,
  registerLeadIssued,
  setStopped,
  touch24Message,
  touch72Message,
  type GaidConfig,
} from "../src/gaid";
import { db } from "../src/db";

const TMP = "/tmp/legal-bot-gaid-test";
const PDF = `${TMP}/lead.pdf`;

function cfg(over: Partial<GaidConfig> = {}): GaidConfig {
  return { ...gaidConfig({}), ...over };
}

beforeEach(() => {
  db.exec("DELETE FROM kv");
  db.exec("DELETE FROM statement");
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});

describe("кодовое слово", () => {
  test("регистр и пунктуация не важны", () => {
    for (const w of ["ГАЙД", "гайд", "Гайд", "  гайд  ", "ГАЙД!", "5 форматов", "5 ФОРМАТОВ", "без лица", "форматы"]) {
      expect(isGaidWord(w)).toBe(true);
    }
  });

  test("посторонний текст не считается кодовым словом", () => {
    expect(isGaidWord("привет")).toBe(false);
    expect(isGaidWord("")).toBe(false);
  });

  test("«стоп» и «не присылай» распознаются как отписка", () => {
    expect(isStopWord("стоп")).toBe(true);
    expect(isStopWord("Не присылай, пожалуйста")).toBe(true);
    expect(isStopWord("перешли гайд")).toBe(false);
  });
});

describe("выдача лид-магнита", () => {
  test("файла нет — корректное сообщение, без активного ожидания", () => {
    const c = cfg({ leadMagnetUrl: "", leadMagnetFile: `${TMP}/missing.pdf` });
    expect(leadReady(c)).toBe(false);
    const msg = leadMessage(c);
    expect(msg).toContain("Файл готовится, пришлю в течение часа");
    expect(msg).not.toMatch(/https?:/);
  });

  test("файл есть — ссылка выдаётся сразу", () => {
    writeFileSync(PDF, "%PDF-1.4 test");
    const c = cfg({ leadMagnetUrl: "", leadMagnetFile: PDF });
    expect(leadReady(c)).toBe(true);
    expect(leadMessage(c)).toContain("Вот 5 форматов");
  });

  test("публичная ссылка выдаётся сразу", () => {
    const c = cfg({ leadMagnetUrl: "https://bez-licza.spru.site/lead-5formats.pdf" });
    expect(leadMessage(c)).toContain("https://bez-licza.spru.site/lead-5formats.pdf");
  });

  test("переключение на «7 ошибок» одной переменной", () => {
    const c = gaidConfig({ LEAD_MAGNET_VARIANT: "7errors", LEAD_MAGNET_URL: "" });
    expect(c.leadMagnetVariant).toBe("7errors");
    expect(c.leadMagnetAltFile).toContain("7errors");
  });
});

describe("касания по расписанию", () => {
  test("касание 24 часа: ровно одно сообщение со ссылкой на страницу с ценой", () => {
    const c = cfg();
    const t0 = 1_000_000;
    const { lead } = registerLeadIssued(1, "https://lead", t0);
    const text = touch24Message(c);
    expect(text).toContain("990 ₽");
    expect(text).toContain(c.pricePage);
    expect(text).toContain("стоп");

    const due = dueTouches(c, t0 + GAID_TOUCH24_DELAY_MS, [{ userId: 1, lead }]);
    expect(due.length).toBe(1);
    expect(due[0].which).toBe(24);

    const marked = markTouched(1, lead, 24);
    const again = dueTouches(c, t0 + GAID_TOUCH24_DELAY_MS + 1000, [{ userId: 1, lead: marked }]);
    expect(again.length).toBe(0);
  });

  test("до 24 часов касание не приходит", () => {
    const c = cfg();
    const t0 = 1_000_000;
    const { lead } = registerLeadIssued(2, "https://lead", t0);
    expect(dueTouches(c, t0 + GAID_TOUCH24_DELAY_MS - 1, [{ userId: 2, lead }]).length).toBe(0);
  });

  test("касание 72 часа приходит ровно один раз и содержит ссылку на страницу", () => {
    const c = cfg();
    const t0 = 1_000_000;
    const { lead } = registerLeadIssued(3, "https://lead", t0);
    const l24 = markTouched(3, lead, 24);
    const due = dueTouches(c, t0 + GAID_TOUCH72_DELAY_MS, [{ userId: 3, lead: l24 }]);
    expect(due.length).toBe(1);
    expect(due[0].which).toBe(72);
    const text = touch72Message(c);
    expect(text).toContain(c.pricePage);
    expect(text).toContain("990 ₽");
    const marked = markTouched(3, l24, 72);
    expect(dueTouches(c, t0 + GAID_TOUCH72_DELAY_MS + 5000, [{ userId: 3, lead: marked }]).length).toBe(0);
  });

  test("после ответа клиента касания не приходят", () => {
    const c = cfg();
    const t0 = 1_000_000;
    const { lead } = registerLeadIssued(4, "https://lead", t0);
    markUserMessage(4, t0 + 1000);
    expect(dueTouches(c, t0 + GAID_TOUCH24_DELAY_MS + 1, [{ userId: 4, lead }]).length).toBe(0);
  });

  test("«стоп» отключает напоминания", () => {
    const c = cfg();
    const t0 = 1_000_000;
    const { lead } = registerLeadIssued(5, "https://lead", t0);
    setStopped(5, true);
    const l = readLead(5)!;
    expect(l.stopped).toBe(true);
    expect(dueTouches(c, t0 + GAID_TOUCH72_DELAY_MS + 1, [{ userId: 5, lead: l }]).length).toBe(0);
  });

  test("после покупки касания не приходят", () => {
    const c = cfg();
    const t0 = 1_000_000;
    const { lead } = registerLeadIssued(6, "https://lead", t0);
    db.prepare(
      "INSERT INTO orders (user_id, username, service_code, lang, answers, status, base_price, price, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(6, "u6", c.productCode, "ru", "{}", "paid", 990, 990, t0);
    db.prepare("UPDATE orders SET paid_at=? WHERE user_id=?").run(t0 + 10, 6);
    expect(dueTouches(c, t0 + GAID_TOUCH72_DELAY_MS + 1, [{ userId: 6, lead }]).length).toBe(0);
  });
});

describe("письмо после оплаты", () => {
  test("подставляются ссылка, страница 3 и кодовое слово «доступ», вложений нет", () => {
    const c = cfg({ accessLink: "https://disk.example/d/xyz" });
    const { subject, body } = accessEmail(c, "Анна");
    expect(subject).toContain("Без лица. 30 форматов рилс");
    expect(body).toContain("https://disk.example/d/xyz");
    expect(body).toContain("страница 3");
    expect(body).toContain("**доступ**");
    expect(body).not.toMatch(/вложен/i);
  });
});
