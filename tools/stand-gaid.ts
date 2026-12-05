import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";

const CASES: [string, string][] = [
  ["/price", "команда /price"],
  ["/help", "команда /help"],
  ["/about", "команда /about"],
  ["/stats", "команда /stats"],
  ["❓ Помощь", "кнопка «❓ Помощь»"],
  ["💰 Все цены и правила", "кнопка «💰 Все цены и правила»"],
  ["⚖️ Уголовное право — услуги", "кнопка отрасли"],
  ["📋 Мои заказы", "кнопка «📋 Мои заказы»"],
  ["👩‍⚖️ Обо мне", "кнопка «👩‍⚖️ Обо мне»"],
  ["🌐 Язык", "кнопка «🌐 Язык»"],
  ["📢 Канал блога", "кнопка «📢 Канал блога»"],
  ["🔎 Найти юриста в моём городе", "кнопка «🔎 Найти юриста»"],
  ["🏠 Меню", "кнопка «🏠 Меню»"],
  ["⚖️ Выбрать услугу", "кнопка «⚖️ Выбрать услугу»"],
  ["ГАЙД", "кодовое слово ГАЙД"],
  ["гайд", "кодовое слово гайд (нижний регистр)"],
  ["ГАЙД!!!", "кодовое слово ГАЙД!!! (пунктуация)"],
  ["дайте гайд пожалуйста", "кодовое слово внутри фразы"],
  ["ДОСТУП", "кодовое слово ДОСТУП"],
  ["доступ", "кодовое слово доступ"],
  ["ПАРТНЁРКА", "слово ПАРТНЁРКА"],
  ["партнерка", "слово партнерка"],
  ["/start lead_magnet", "диплинк start=lead_magnet"],
  ["/start buy_faceless", "диплинк start=buy_faceless"],
  ["Привет", "обычный текст клиента"],
  ["выписка", "легальный вопрос (не должно срабатывать)"],
];

const updates = CASES.map(([text], i) => {
  const chat = 424242 + i;
  const isCmd = text.startsWith("/");
  return {
    update_id: 100 + i,
    message: {
      message_id: 100 + i,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chat, type: "private" },
      from: { id: chat, is_bot: false, first_name: "Тест", language_code: "ru" },
      text,
      entities: isCmd
        ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }]
        : [],
    },
  };
});
// Повтор кодового слова в том же чате (должна прийти ссылка снова).
updates.push({
  update_id: 900,
  message: {
    message_id: 900,
    date: Math.floor(Date.now() / 1000),
    chat: { id: 424242 + 14, type: "private" },
    from: { id: 424242 + 14, is_bot: false, first_name: "Тест", language_code: "ru" },
    text: "ГАЙД",
  },
});

writeFileSync("/tmp/stand_updates.json", JSON.stringify(updates));
if (existsSync("/tmp/stand_log.jsonl")) rmSync("/tmp/stand_log.jsonl");

const proc = Bun.spawn(
  ["bun", "--preload", "./tools/stand-preload.ts", "src/index.ts"],
  {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATA_DIR: "/tmp/lbstand2",
      BOT_TOKEN: "123456:stand",
      ADMIN_CHAT_ID: "0",
      LONG_POLLING: "1",
      FISCAL_DISABLED: "1",
      PORT: "3997",
      GROQ_API_KEY: "",
      ANNA_SELFIE: "assets/anna_selfie.jpg",
      PRICE_PAGE: "https://bez-licza.spru.site/",
      LEAD_MAGNET_URL: "https://bez-licza.spru.site/lead-5formats.pdf",
      PRODUCT_URL: "https://bez-licza.spru.site/product.pdf",
      TEMPLATES_URL: "https://bez-licza.spru.site/templates/",
      OFFER_URL: "https://bez-licza.spru.site/offer.html",
    },
    stdout: "pipe",
    stderr: "pipe",
  },
);

const deadline = Date.now() + 120_000;
let lines: any[] = [];
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 2000));
  if (!existsSync("/tmp/stand_log.jsonl")) continue;
  lines = readFileSync("/tmp/stand_log.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const answered = new Set(lines.map((l) => l.chat));
  if (CASES.every((_, i) => answered.has(424242 + i))) break;
}
proc.kill();
await proc.exited;

for (let i = 0; i < CASES.length; i++) {
  const [text, label] = CASES[i];
  const chat = 424242 + i;
  const mine = lines.filter((l) => l.chat === chat);
  const joined = mine.map((l) => l.text || "").join("\n");
  console.log(`${label}: ответов=${mine.length} lead=${joined.includes("lead-5formats.pdf")} 990=${joined.includes("990")}`);
}
const rep = lines.filter((l) => l.chat === 424242 + 14);
console.log(`ПОВТОР ГАЙД: ответов=${rep.length} ссылка снова=${rep.some((l) => (l.text || "").includes("lead-5formats.pdf"))}`);
