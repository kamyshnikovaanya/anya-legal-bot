import { describe, expect, test, beforeEach } from "bun:test";
import { db } from "../src/db";
import {
  GAID_TOUCH24_DELAY_MS,
  GAID_TOUCH72_DELAY_MS,
  gaidConfig,
  registerLeadIssued,
  type GaidConfig,
} from "../src/gaid";
import {
  handleGaidStart,
  handleGaidText,
  runGaidFollowups,
  sweepGaidPayments,
  type GaidDeps,
} from "../src/gaidbot";
import { kvSet } from "../src/db";

type Sent = { chatId: number; text: string };

function makeDeps(over: Partial<GaidDeps> = {}) {
  const sent: Sent[] = [];
  const admin: string[] = [];
  const docs: { name: string }[] = [];
  const deps: GaidDeps = {
    send: async (chatId, text) => {
      sent.push({ chatId, text });
    },
    sendDocument: async (_chatId, name) => {
      docs.push({ name });
    },
    sendButtons: async (chatId, text) => {
      sent.push({ chatId, text });
    },
    notifyAdmin: async (t) => {
      admin.push(t);
    },
    payPhone: () => "79999999999",
    payName: () => "Камышникова Анна Александровна",
    payBank: () => "",
    ...over,
  };
  return { deps, sent, admin, docs };
}

const cfg: GaidConfig = gaidConfig({});

beforeEach(() => {
  db.exec("DELETE FROM kv");
  db.exec("DELETE FROM statement");
});

describe("Telegram: кодовое слово", () => {
  test("«ГАЙД» → ссылка выдаётся сразу в том же сообщении", async () => {
    const { deps, sent } = makeDeps();
    const handled = await handleGaidText(deps, 101, 101, "гайд", cfg);
    expect(handled).toBe(true);
    expect(sent[0].text).toContain("https://bez-licza.spru.site/lead-5formats.pdf");
  });

  test("повторный «ГАЙД» → ссылка выдаётся ещё раз", async () => {
    const { deps, sent } = makeDeps();
    await handleGaidText(deps, 102, 102, "ГАЙД", cfg);
    await handleGaidText(deps, 102, 102, "ГАЙД", cfg);
    expect(sent.filter((s) => s.text.includes("lead-5formats.pdf")).length).toBe(2);
  });

  test("после выдачи гайда НЕТ уточняющих вопросов (прогрев выключен)", async () => {
    const { deps, sent } = makeDeps();
    await handleGaidText(deps, 103, 103, "ГАЙД", cfg);
    expect(sent.length).toBe(1);
    expect(sent[0].text).toContain("lead-5formats.pdf");
  });

  test("прогрев включается флагом GAID_WARM=1", async () => {
    const { deps, sent } = makeDeps();
    const warmCfg: GaidConfig = { ...cfg, warmEnabled: true };
    await handleGaidText(deps, 113, 113, "ГАЙД", warmCfg);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent[1].text).toContain("нишу");
  });

  test("слово «ПАРТНЁРКА» → честный текст, пока нет PARTNER_LINK", async () => {
    const { deps, sent } = makeDeps();
    const handled = await handleGaidText(deps, 114, 114, "партнёрка", cfg);
    expect(handled).toBe(true);
    expect(sent[0].text).toContain("партн");
    expect(sent[0].text).not.toContain("http");
  });

  test("слово «ПАРТНЁРКА» со ссылкой в конфиге", async () => {
    const { deps, sent } = makeDeps();
    const pCfg: GaidConfig = { ...cfg, partnerLink: "https://example.com/partners" };
    await handleGaidText(deps, 115, 115, "ПАРТНЕРКА", pCfg);
    expect(sent[0].text).toContain("https://example.com/partners");
  });

  test("«доступ» у не купившего → ссылка на лид-магнит", async () => {
    const { deps, sent } = makeDeps();
    await handleGaidText(deps, 116, 116, "доступ", cfg);
    expect(sent[0].text).toContain("lead-5formats.pdf");
  });
});

describe("Telegram: касания", () => {
  test("дожим 24 ч приходит ровно один раз и содержит страницу с ценой", async () => {
    const { deps, sent } = makeDeps();
    const t0 = Date.now() - GAID_TOUCH24_DELAY_MS - 1000;
    registerLeadIssued(104, cfg.leadMagnetUrl, t0);
    const n = await runGaidFollowups(deps, cfg, Date.now());
    expect(n).toBe(1);
    expect(sent[0].text).toContain("990 ₽");
    expect(sent[0].text).toContain(cfg.pricePage);
    const n2 = await runGaidFollowups(deps, cfg, Date.now() + 1000);
    expect(n2).toBe(0);
  });

  test("касание 72 ч приходит ровно один раз", async () => {
    const { deps, sent } = makeDeps();
    const t0 = Date.now() - GAID_TOUCH72_DELAY_MS - 1000;
    registerLeadIssued(105, cfg.leadMagnetUrl, t0);
    const n = await runGaidFollowups(deps, cfg, Date.now());
    expect(n).toBe(1);
    expect(sent[0].text).toContain(cfg.pricePage);
    expect(await runGaidFollowups(deps, cfg, Date.now() + 1000)).toBe(0);
  });

  test("«стоп» отключает дальнейшие напоминания", async () => {
    const { deps, sent } = makeDeps();
    await handleGaidText(deps, 106, 106, "ГАЙД", cfg);
    sent.length = 0;
    await handleGaidText(deps, 106, 106, "стоп", cfg);
    expect(sent[0].text).toContain("больше не пишу");
    const n = await runGaidFollowups(deps, cfg, Date.now() + GAID_TOUCH24_DELAY_MS + 1000);
    expect(n).toBe(0);
  });

  test("после покупки касания не приходят", async () => {
    const { deps } = makeDeps();
    const t0 = Date.now() - GAID_TOUCH24_DELAY_MS - 1000;
    registerLeadIssued(107, cfg.leadMagnetUrl, t0);
    kvSet(
      "gaid:order:107",
      JSON.stringify({ id: 1, user_id: 107, base_price: 990, amount: 990, created_at: t0, status: "issued", paid_at: t0, tier: "standard" }),
    );
    expect(await runGaidFollowups(deps, cfg, Date.now())).toBe(0);
  });
});

describe("Telegram: оплата внутри бота", () => {
  test("start=buy_faceless → СБП-реквизиты, сумма 990 ₽, оферта", async () => {
    const { deps, sent } = makeDeps();
    const handled = await handleGaidStart(deps, 201, 201, "buy_faceless", "u", cfg);
    expect(handled).toBe(true);
    const text = sent.map((s) => s.text).join("\n");
    expect(text).toContain("990 ₽");
    expect(text).toContain("СБП");
    expect(text).toContain("79999999999");
    expect(text).toContain(cfg.offerUrl);
  });

  test("оплата не подтверждена → услуга не выдаётся", async () => {
    const { deps, sent } = makeDeps();
    await handleGaidStart(deps, 202, 202, "buy_faceless", "u", cfg);
    sent.length = 0;
    const issued = await sweepGaidPayments(deps, cfg);
    expect(issued).toBe(0);
    expect(sent.filter((s) => s.text.includes("product.pdf")).length).toBe(0);
  });

  test("оплата подтверждена по выписке → выданы PDF, шаблоны и оферта", async () => {
    const { deps, sent } = makeDeps();
    await handleGaidStart(deps, 203, 203, "buy_faceless", "u", cfg);
    db.prepare("INSERT INTO statement (ts, amount, payer, raw, matched, created_at) VALUES (?,?,?,?,0,?)").run(
      Date.now(),
      990,
      "u",
      "перевод 990",
      Date.now(),
    );
    sent.length = 0;
    const issued = await sweepGaidPayments(deps, cfg);
    expect(issued).toBe(1);
    const text = sent.map((s) => s.text).join("\n");
    expect(text).toContain("https://bez-licza.spru.site/product.pdf");
    expect(text).toContain("https://bez-licza.spru.site/templates/");
    expect(text).toContain("https://bez-licza.spru.site/offer.html");
    expect(text).not.toContain("shablony-rilsy.tar.gz");
  });

  test("оплата подтверждена по чеку «Мой налог» → файлы выданы", async () => {
    const incomes = [{ uuid: "u1", amount: 990, ts: Date.now() }];
    const { deps, sent } = makeDeps({ listFnsIncomes: async () => incomes });
    await handleGaidStart(deps, 204, 204, "buy_faceless", "u", cfg);
    sent.length = 0;
    expect(await sweepGaidPayments(deps, cfg)).toBe(1);
    expect(sent.map((s) => s.text).join("\n")).toContain("product.pdf");
  });

  test("два одинаковых платежа → ручная сверка, ничего не выдаём", async () => {
    const { deps, sent, admin } = makeDeps();
    await handleGaidStart(deps, 205, 205, "buy_faceless", "u", cfg);
    const ins = db.prepare("INSERT INTO statement (ts, amount, payer, raw, matched, created_at) VALUES (?,?,?,?,0,?)");
    ins.run(Date.now(), 990, "u", "1", Date.now());
    ins.run(Date.now(), 990, "u", "2", Date.now());
    sent.length = 0;
    expect(await sweepGaidPayments(deps, cfg)).toBe(0);
    expect(admin.length).toBe(1);
    expect(sent.length).toBe(0);
  });

  test("без PAY_LINK — честный fallback со страницей продукта", async () => {
    const c = gaidConfig({ PAY_LINK_990: "", PAY_LINK: "" });
    const { deps, sent } = makeDeps();
    await handleGaidStart(deps, 206, 206, "buy_faceless", "u", c);
    const text = sent.map((s) => s.text).join("\n");
    expect(text).toContain("скоро станет доступна");
    expect(text).toContain("https://bez-licza.spru.site/");
    expect(text).not.toContain("undefined");
  });

  test("с PAY_LINK — платёжная ссылка показывается", async () => {
    const c = gaidConfig({ PAY_LINK_990: "https://pay.example/990" });
    const { deps, sent } = makeDeps();
    await handleGaidStart(deps, 207, 207, "buy_faceless", "u", c);
    expect(sent.map((s) => s.text).join("\n")).toContain("https://pay.example/990");
  });

  test("цена 1490 не показывается, если PAY_LINK_1490 не задан", async () => {
    const c = gaidConfig({ PAY_LINK_1490: "" });
    const { deps, sent } = makeDeps();
    await handleGaidStart(deps, 208, 208, "buy_faceless", "u", c);
    expect(sent.map((s) => s.text).join("\n")).not.toContain("1490");
  });
});

describe("Telegram: диплинки", () => {
  test("start=lead_magnet → ссылка на 5 форматов сразу", async () => {
    const { deps, sent } = makeDeps();
    expect(await handleGaidStart(deps, 301, 301, "lead_magnet", "", cfg)).toBe(true);
    expect(sent[0].text).toContain("lead-5formats.pdf");
  });

  test("start=buy_faceless → оплата внутри бота", async () => {
    const { deps, sent } = makeDeps();
    expect(await handleGaidStart(deps, 302, 302, "buy_faceless", "", cfg)).toBe(true);
    expect(sent.map((s) => s.text).join("\n")).toContain("СБП");
  });
});
