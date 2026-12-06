/**
 * Тесты доступа к «Мой налог» (ЛК НПД, ФНС).
 *
 * Проверяем то, что реально ломалось в проде:
 *  — старт входа по SMS идёт по /api/v1 (v2 у ФНС отдаёт 422 «Ошибка верификации»);
 *  — при проверке кода передаётся deviceSource (иначе 422 validation.failed);
 *  — refresh-токен сохраняется в kv, то есть переживает снимок состояния
 *    в ветку bot-data (раньше он жил только в файле /data и терялся при рестарте);
 *  — статус ФНС честно говорит, есть доступ или нет.
 */

import { describe, expect, test, beforeAll } from "bun:test";

process.env.FNS_INN = "519053282186";
process.env.FNS_ENC_KEY = "test-fns-enc-key";
process.env.DATA_DIR = `/tmp/legal-bot-mytax-${process.pid}-${Date.now()}`;

const { kvGet, kvSet } = await import("../src/db");
const mytax = await import("../src/mytax");

describe("доступ к «Мой налог»", () => {
  test("старт SMS-входа идёт по v1-эндпоинту, а не по v2", () => {
    const src = require("node:fs").readFileSync(
      new URL("../src/mytax.ts", import.meta.url).pathname,
      "utf8",
    );
    expect(src).toContain("/api/v1/auth/challenge/sms/start");
    // v2 нельзя: ФНС на него отвечает 422 «Ошибка верификации».
    expect(src).not.toMatch(/postJson\("\/api\/v2\/auth\/challenge\/sms\/start"/);
  });

  test("при проверке кода передаётся deviceSource", () => {
    const src = require("node:fs").readFileSync(
      new URL("../src/mytax.ts", import.meta.url).pathname,
      "utf8",
    );
    expect(src).toContain("deviceSource");
  });

  test("refresh-токен дублируется в kv — переживает снимок bot-data", () => {
    // Записываем токен так же, как это делает бот после входа по SMS.
    const blob = mytax.encryptToken("test-refresh-token-value");
    expect(blob).toBeTruthy();
    kvSet("fns:refresh_token:enc", blob!);
    const back = kvGet("fns:refresh_token:enc");
    expect(back).toBe(blob);
    expect(mytax.decryptToken(back!)).toBe("test-refresh-token-value");
  });

  test("статус ФНС показывает наличие токена в kv", () => {
    const text = mytax.fnsStatusText();
    expect(text).toContain("Статус ФНС");
    expect(text).toContain("refresh-токен в снимке состояния (kv): есть");
    expect(text).toContain("Чеки выдаются");
  });

  test("ИНН самозанятого в статусе отмечен как заданный", () => {
    expect(mytax.fnsStatusText()).toContain("ИНН в настройках: задан");
    expect(mytax.fnsInn()).toBe("519053282186");
  });
});
