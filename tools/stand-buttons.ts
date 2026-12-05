/**
 * Проверка кнопок меню и команд на локальном стенде.
 *
 * Готовит 13 сообщений (команды + подписи кнопок), запускает бота со
 * стендовым перехватом Telegram API и проверяет: на каждое сообщение есть
 * ответ, ни один ответ не длиннее 4096 символов (иначе Telegram отвечает
 * 400 «message is too long»).
 */
import { writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";

const CASES: [string, string][] = [
  ["/price", "команда /price"],
  ["/help", "команда /help"],
  ["❓ Помощь", "кнопка «❓ Помощь»"],
  ["💰 Все цены и правила", "кнопка «💰 Все цены и правила»"],
  ["⚖️ Уголовное право — услуги", "кнопка отрасли «Уголовное право»"],
  ["📋 Мои заказы", "кнопка «📋 Мои заказы»"],
  ["👩‍⚖️ Обо мне", "кнопка «👩‍⚖️ Обо мне»"],
  ["🌐 Язык", "кнопка «🌐 Язык»"],
  ["📢 Канал блога", "кнопка «📢 Канал блога»"],
  ["🔎 Найти юриста в моём городе", "кнопка «🔎 Найти юриста в моём городе»"],
  ["🏠 Меню", "кнопка «🏠 Меню»"],
  ["⚖️ Выбрать услугу", "кнопка «⚖️ Выбрать услугу»"],
  ["Привет", "обычный текст клиента"],
  ["/about", "команда /about (селфи)"],
];

const updates = CASES.map(([text], i) => {
  const chat = 424242 + i;
  return {
    update_id: 100 + i,
    message: {
      message_id: 100 + i,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chat, type: "private" },
      from: { id: chat, is_bot: false, first_name: "Тест", language_code: "ru" },
      text,
      entities: text.startsWith("/")
        ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }]
        : [],
    },
  };
});

writeFileSync("/tmp/stand_updates.json", JSON.stringify(updates));
if (existsSync("/tmp/stand_log.jsonl")) rmSync("/tmp/stand_log.jsonl");

// Ждём, пока бот обработает все обновления.
const proc = Bun.spawn(
  ["bun", "--preload", "./tools/stand-preload.ts", "src/index.ts"],
  {
    cwd: "/workspace/legal-bot",
    env: {
      ...process.env,
      DATA_DIR: "/tmp/lbstand",
      BOT_TOKEN: "123456:stand",
      ADMIN_CHAT_ID: "0",
      LONG_POLLING: "1",
      FISCAL_DISABLED: "1",
      PORT: "3999",
      GROQ_API_KEY: "",
      ANNA_SELFIE: "/workspace/legal-bot/assets/anna_selfie.jpg",
    },
    stdout: "pipe",
    stderr: "pipe",
  },
);

const deadline = Date.now() + 90_000;
let lines: any[] = [];
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 2000));
  if (!existsSync("/tmp/stand_log.jsonl")) continue;
  lines = readFileSync("/tmp/stand_log.jsonl", "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const answered = new Set(lines.map((l) => l.chat));
  if (CASES.every((_, i) => answered.has(424242 + i))) break;
}
proc.kill();

console.log("ответов получено:", lines.length, "из кейсов:", CASES.length);
let tooLong = 0;
let noAnswer = 0;
for (let i = 0; i < CASES.length; i++) {
  const [text, label] = CASES[i];
  const chat = 424242 + i;
  const mine = lines.filter((l) => l.chat === chat);
  const maxLen = mine.length ? Math.max(...mine.map((l) => l.len || 0)) : 0;
  if (maxLen > 4096) tooLong++;
  if (mine.length === 0) noAnswer++;
  console.log(
    `${label}: ответов=${mine.length} максимум=${maxLen} симв. ${
      mine.length === 0 ? "❌ НЕТ ОТВЕТА" : maxLen > 4096 ? "❌ БОЛЬШЕ 4096" : "✅"
    }`,
  );
}
console.log(`\nкейсов без ответа: ${noAnswer}`);
console.log(`случаев с ответом длиннее 4096 символов: ${tooLong}`);
for (const [text, label] of CASES) {
  if (!text.includes("about")) continue;
  const chat = 424242 + CASES.findIndex((c) => c[0] === text);
  const mine = lines.filter((l) => l.chat === chat);
  const photos = mine.filter((l) => l.kind === "photo");
  console.log(
    `/about: отправлено фото = ${photos.length ? "✅ " + photos.length : "❌ 0"}, подпись: ${JSON.stringify(photos[0]?.text || "")}`,
  );
}
// Атрибуция селфи: отдельный прогон только с /about и отдельный — без /about.
async function photoRun(text: string, label: string): Promise<number> {
  const u = {
    update_id: 900,
    message: {
      message_id: 900,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 999001, type: "private" },
      from: { id: 999001, is_bot: false, first_name: "Тест", language_code: "ru" },
      text,
      entities: text.startsWith("/") ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] : [],
    },
  };
  writeFileSync("/tmp/stand_updates.json", JSON.stringify([u]));
  if (existsSync("/tmp/stand_log.jsonl")) rmSync("/tmp/stand_log.jsonl");
  const p2 = Bun.spawn(
    ["bun", "--preload", "./tools/stand-preload.ts", "src/index.ts"],
    {
      cwd: "/workspace/legal-bot",
      env: {
        ...process.env,
        DATA_DIR: "/tmp/lbstand",
        BOT_TOKEN: "123456:stand",
        ADMIN_CHAT_ID: "0",
        LONG_POLLING: "1",
        FISCAL_DISABLED: "1",
        PORT: "3995",
        GROQ_API_KEY: "",
        ANNA_SELFIE: "/workspace/legal-bot/assets/anna_selfie.jpg",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const dl = Date.now() + 40_000;
  let photos = 0;
  while (Date.now() < dl) {
    await new Promise((r) => setTimeout(r, 2000));
    if (!existsSync("/tmp/stand_log.jsonl")) continue;
    const ls = readFileSync("/tmp/stand_log.jsonl", "utf8").split("\n").filter(Boolean);
    photos = ls.filter((l) => JSON.parse(l).kind === "photo").length;
    if (photos) break;
  }
  p2.kill();
  console.log(`${label}: фото отправлено = ${photos}`);
  return photos;
}
const pAbout = await photoRun("/about", "только /about");
const pOther = await photoRun("Привет", "обычный текст");
console.log(`проверка селфи: /about → ${pAbout ? "✅ фото" : "❌ нет фото"}; обычный текст → ${pOther === 0 ? "✅ фото не отправляется" : "❌ лишнее фото"}`);
console.log("первые ответы:");
for (const l of lines.slice(0, 8)) console.log(" -", l.kind, l.chat, l.len, JSON.stringify(l.text?.slice(0, 60)));
process.exit(tooLong === 0 && noAnswer === 0 ? 0 : 1);
