/**
 * Локальный стенд для проверки кнопок меню и команд.
 *
 * grammY ходит в Telegram через node-fetch, поэтому перехватываем его модуль:
 * getUpdates отдаёт сообщения из /tmp/stand_updates.json, sendMessage/sendPhoto
 * пишутся в /tmp/stand_log.jsonl. Так проверяется весь путь бота: разбор
 * команды → разбиение длинного текста → отправка (и видно, что ни одно
 * сообщение не длиннее 4096 символов).
 *
 * Запуск: DATA_DIR=/tmp/lbstand bun --preload ./tools/stand-preload.ts src/index.ts
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const UPDATES_FILE = "/tmp/stand_updates.json";
const LOG_FILE = "/tmp/stand_log.jsonl";

function fakeResponse(body: any) {
  return {
    ok: true,
    status: 200,
    headers: new Map(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as any;
}

const realFetch = (...args: any[]) => (require("node-fetch") as any)(...args);

const fakeFetch = async (url: any, init: any) => {
  const u = String(url);
  if (!u.includes("api.telegram.org")) return realFetch(url, init);
  const raw = init?.body ? String(init.body) : "";
  let parsed: any = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }
  if (u.includes("/getMe")) {
    return fakeResponse({ ok: true, result: { id: 1, username: "stand_bot", first_name: "Stand" } });
  }
  if (u.includes("/getWebhookInfo")) {
    return fakeResponse({ ok: true, result: { url: "", has_custom_certificate: false } });
  }
  if (u.includes("/getUpdates")) {
    const off = Number(parsed?.offset || 0);
    let all: any[] = [];
    if (existsSync(UPDATES_FILE)) {
      try {
        all = JSON.parse(readFileSync(UPDATES_FILE, "utf8"));
      } catch {
        all = [];
      }
    }
    // Имитируем long polling: держим соединение ~1.5 с, иначе бот
    // «крутит» getUpdates без пауз и не отвечает на HTTP-запросы.
    await new Promise((r) => setTimeout(r, 1500));
    return fakeResponse({ ok: true, result: all.filter((x) => x.update_id >= off) });
  }
  if (u.includes("/sendMessage")) {
    const text = String(parsed?.text || "");
    appendFileSync(
      LOG_FILE,
      JSON.stringify({ kind: "message", chat: parsed?.chat_id, len: text.length, text: text.slice(0, 200) }) + "\n",
    );
    return fakeResponse({ ok: true, result: { message_id: Date.now(), text } });
  }
  if (u.includes("/sendPhoto")) {
    // Multipart: chat_id и caption лежат в FormData, а не в JSON.
    let chatId: any = parsed?.chat_id;
    let caption: string = String(parsed?.caption || "");
    const body: any = init?.body;
    try {
      if (body && typeof body.get === "function") {
        chatId = body.get("chat_id") ?? chatId;
        caption = String(body.get("caption") ?? caption);
      } else if (typeof body === "string" && body.includes("chat_id")) {
        const m = body.match(/name="chat_id"\r\n\r\n([^\r]+)/);
        if (m) chatId = m[1];
      }
    } catch {}
    if (process.env.STAND_DEBUG) {
      console.error("[stand] sendPhoto body:", typeof body, body && body.constructor && body.constructor.name, "get:", typeof body?.get);
    }
    appendFileSync(
      LOG_FILE,
      JSON.stringify({ kind: "photo", chat: Number(chatId) || chatId, len: caption.length, text: caption }) + "\n",
    );
    return fakeResponse({ ok: true, result: { message_id: Date.now() } });
  }
  if (u.includes("/sendDocument")) {
    appendFileSync(LOG_FILE, JSON.stringify({ kind: "document", chat: parsed?.chat_id }) + "\n");
    return fakeResponse({ ok: true, result: { message_id: Date.now() } });
  }
  return fakeResponse({ ok: true, result: true });
};

const nf = require("node-fetch");
nf.default = fakeFetch;

export { fakeFetch };
