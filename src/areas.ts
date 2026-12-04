/**
 * Посты по отраслям права: у каждой отрасли своя картинка с Анной,
 * свой текст со ссылкой на закон и статью и ссылка на бота.
 *
 * Правила:
 * — тема не повторяется: отработанные темы хранятся в kv и выбираются новые;
 * — цены берутся только из каталога, ничего не выдумывается;
 * — никаких выдуманных кейсов, отзывов, цифр и обещаний результата;
 * — пост публикуется с картинкой отрасли и подписью с ботом.
 */

import { Bot, InputFile } from "grammy";
import { kvGet, kvSet } from "./db";
import { CATEGORY_TITLES, SERVICES, type Category } from "./catalog";
import { generate, generateFast, generateQuick } from "./llm";
import { sendPhotoFile } from "./upload";
import { splitPost, sanitizePost } from "./posttext";

export const CHANNEL_ID = Number(process.env.CHANNEL_ID || "-1005618898021");
export const BOT_USERNAME = process.env.BOT_USERNAME || "anyakam_legal_bot";

/** Папка с картинками отраслей (3D-стиль). */
export const AREA_IMAGE_DIR = process.env.AREA_IMAGE_DIR || "/data/areas3d";

/** Картинка отрасли (лежит в /data/areas3d/<код>.jpg). */
export const AREA_IMAGE: Record<Category, string> = {
  diag: AREA_IMAGE_DIR + "/diag.jpg",
  criminal: AREA_IMAGE_DIR + "/criminal.jpg",
  admin: AREA_IMAGE_DIR + "/admin.jpg",
  family: AREA_IMAGE_DIR + "/family.jpg",
  housing: AREA_IMAGE_DIR + "/housing.jpg",
  labor: AREA_IMAGE_DIR + "/labor.jpg",
  inherit: AREA_IMAGE_DIR + "/inherit.jpg",
  consumer: AREA_IMAGE_DIR + "/consumer.jpg",
  corporate: AREA_IMAGE_DIR + "/corporate.jpg",
  tax: AREA_IMAGE_DIR + "/tax.jpg",
  finance: AREA_IMAGE_DIR + "/finance.jpg",
  land: AREA_IMAGE_DIR + "/land.jpg",
  ip: AREA_IMAGE_DIR + "/ip.jpg",
  traffic: AREA_IMAGE_DIR + "/traffic.jpg",
  medical: AREA_IMAGE_DIR + "/medical.jpg",
  intl: AREA_IMAGE_DIR + "/intl.jpg",
  docs: AREA_IMAGE_DIR + "/docs.jpg",
  check: AREA_IMAGE_DIR + "/check.jpg",
  consult: AREA_IMAGE_DIR + "/consult.jpg",
};

const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";

export const AREA_CATEGORIES = (Object.keys(CATEGORY_TITLES) as Category[]).filter((c) =>
  SERVICES.some((s) => s.category === c),
);

/** Темы, которые уже использованы по отрасли. */
function usedTopics(cat: Category): string[] {
  return (kvGet(`area:topics:${cat}`) || "").split("|||").filter(Boolean);
}

function markTopic(cat: Category, topic: string) {
  const list = usedTopics(cat);
  list.push(topic);
  kvSet(`area:topics:${cat}`, list.slice(-40).join("|||"));
  kvSet(`area:last_topic:${cat}`, topic);
}

/** Какая тема по отрасли последней — чтобы не повторять. */
export function lastTopic(cat: Category): string {
  return kvGet(`area:last_topic:${cat}`) || "";
}

/** Отрасли, по которым ещё не было поста. */
export function areasWithoutPost(): Category[] {
  return AREA_CATEGORIES.filter((c) => !kvGet(`area:posted:${c}`));
}

/** Список отраслей для кабинета: код, название и отметка «пост уже был». */
export function areaList(): { cat: Category; title: string; note: string }[] {
  return AREA_CATEGORIES.map((c) => ({
    cat: c,
    title: CATEGORY_TITLES[c].replace(" — услуги", ""),
    note: kvGet(`area:posted:${c}`) ? "✅ пост уже был" : "🆕 поста ещё не было",
  }));
}

/**
 * Текст поста по отрасли: LLM пишет на основе каталога (цены и нормы),
 * тема выбирается новая, тема проходит проверку на выдумку.
 */
export async function areaPostText(cat: Category): Promise<{ text: string; topic: string }> {
  const items = SERVICES.filter((s) => s.category === cat);
  const title = CATEGORY_TITLES[cat].replace(" — услуги", "");
  const done = usedTopics(cat).join("; ");

  const sys = [
    "Ты — Анна, практикующий юрист, ведёшь канал «Юридическая помощь | Анна».",
    "Пиши один пост на русском для Telegram, живым человеческим языком, без канцелярита и без рекламных штампов.",
    "Обязательно: начни с названия отрасли; объясни типичную ситуацию;",
    "не перечисляй цены и не выдумывай услуги — список услуг и цен добавится автоматически;",
    "назови, в каких именно отраслях права я работаю — перечисли все отрасли из списка «Все отрасли» ниже;",
    "для своей отрасли приведи 2–3 типичные ситуации клиентов;",
    "напиши, какие документы клиенту нужно подготовить;",
    `в конце — призыв написать боту @${BOT_USERNAME} (можно один раз).`,
    "Запрещено: выдумывать кейсы, отзывы, цифры, сроки суда, обещать результат, упоминать суд как представительство.",
    "Не выходи за 700 символов. Цены и список услуг добавляются автоматически — не выдумывай их.",
  ].join(" ");

  const user = [
    `Отрасль: ${title}.`,
    "",
    "Все отрасли права, в которых я работаю:",
    ...AREA_CATEGORIES.map((c) => `- ${CATEGORY_TITLES[c].replace(" — услуги", "")}`),
    "",
    "Услуги отрасли (название — цена — правовое основание):",
    ...items.map(
      (s) =>
        `- ${s.title} — от ${money(s.price)} — ${s.basis.slice(0, 2).join("; ")} — что входит: ${s.includes.slice(0, 3).join(", ")}`,
    ),
    "",
    done ? `Уже были темы: ${done}. Придумай НОВУЮ тему, не повторяй их.` : "Темы ещё не использовались.",
  ].join("\n");

  let text = "";
  try {
    const r = await generateFast(sys, user, 30000, 900);
    const raw = (r?.text || "").trim();
    text = /Free limit reached|get unlimited replies|enter\.pollinations/i.test(raw) ? "" : raw;
  } catch {
    text = "";
  }
  if (!text) {
    text =
      `${title}\n\n` +
      items.slice(0, 3).map((s) => `• ${s.title} — от ${money(s.price)}`).join("\n") +
      `\n\nНапишите боту @${BOT_USERNAME} — подберём услугу под вашу ситуацию.`;
  }
  text = sanitizePost(text);
  if (!text.includes(BOT_USERNAME)) {
    text += `\n\nПодробнее и по вашей ситуации — бот @${BOT_USERNAME}.`;
  }
  // Список услуг отрасли добавляем сами — цены и нормы должны быть точными.
  const list = items
    .map((s) => `• ${s.title} — от ${money(s.price)}\n   Основание: ${s.basis.slice(0, 2).join("; ")}\n   Что входит: ${s.includes.slice(0, 3).join(", ")}`)
    .join("\n");
  const block = `\n\n— Услуги по отрасли «${title}» —\n${list}`;
  text = text.replace(/\n*— Услуги по отрасли[^\n]*\n[\s\S]*$/, "") + block;
  if (text.length > 3500) text = text.slice(0, 3490) + "…";

  const topicMatch = text.match(/^\s*([^\n]{4,80})/);
  const topic = topicMatch ? topicMatch[1].trim() : title;
  return { text, topic };
}

/** Публикация поста по отрасли с картинкой. */
export async function publishAreaPost(bot: Bot, cat: Category): Promise<{ id: number; topic: string }> {
  const { text, topic } = await areaPostText(cat);
  const file = AREA_IMAGE[cat];
  let id: number;
  try {
    const { caption, rest } = splitPost(text);
    id = await sendPhotoFile(CHANNEL_ID, file, caption);
    // Только остаток текста — без повтора того, что уже под картинкой.
    if (rest) await bot.api.sendMessage(CHANNEL_ID, rest);
  } catch {
    const msg = await bot.api.sendMessage(CHANNEL_ID, text);
    id = msg.message_id;
  }
  markTopic(cat, topic);
  kvSet(`area:posted:${cat}`, "1");
  kvSet("channel:last_post_day", new Date().toISOString().slice(0, 10));
  return { id, topic };
}

/** Опрос по отрасли: варианты — реальные услуги отрасли. */
export async function publishAreaPoll(bot: Bot, cat: Category): Promise<{ id: number; question: string }> {
  const items = SERVICES.filter((s) => s.category === cat);
  const title = CATEGORY_TITLES[cat].replace(" — услуги", "");
  const options = items.slice(0, 4).map((s) => s.title);
  const fallback = ["Консультация", "Проверка документа", "Составление документа", "Иное"];
  const opts = options.length >= 2 ? options : fallback;
  const question = `Что по ${title.toLowerCase()} вам нужно сейчас?`;
  const msg = await bot.api.sendPoll(CHANNEL_ID, question, opts, { is_anonymous: true });
  kvSet("channel:last_poll_day", String(Date.now()));
  kvSet(`area:poll:${cat}`, "1");
  return { id: msg.message_id, question };
}
