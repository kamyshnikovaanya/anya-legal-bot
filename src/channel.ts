/**
 * Кабинет: работа с каналом «Юридическая помощь | Анна».
 *
 * Что умеет:
 * — публиковать посты с фото Анны по контент-плану (не чаще 1 поста в день);
 * — публиковать опросы (не чаще 1 опроса в 3 дня);
 * — принимать команды Анны обычным текстом: «сделай пост про …», «опрос …»;
 * — показывать статистику, план и статус;
 * — ставить автопосты на паузу и снимать с паузы.
 *
 * Ограничения: бот не удаляет сообщения и не правит чужие посты,
 * не публикует выдуманные кейсы, отзывы, цифры и обещания результата.
 */

import { Bot, InputFile } from "grammy";
import { kvGet, kvSet } from "./db";
import { sendPhotoFile } from "./upload";
import { detectCategory, type Category } from "./catalog";
import { splitPost } from "./posttext";
import { generateThemedImage, rememberImageHash, tooSimilar } from "./visual";
import { markImageUsed, pickImage } from "./pool";

export const CHANNEL_ID = Number(process.env.CHANNEL_ID || process.env.LEGAL_CHANNEL_ID || "-1005618898021");

export type PostPlanItem = { id: string; title: string; text: string };

/** Контент-план: честные посты без выдуманных кейсов и цифр. */
export const CONTENT_PLAN: PostPlanItem[] = [
  {
    id: "p1",
    title: "Диагностика бесплатно",
    text:
      "🤝 Бесплатная диагностика — 0 ₽.\n\n" +
      "Разберу вашу ситуацию по переписке: что произошло, какие документы понадобятся, в каком порядке действовать. " +
      "Без продажи в лоб и без обещаний «выиграем 100%».\n\n" +
      "Напишите в бот @anyakam_legal_bot — разберём вашу ситуацию.",
  },
  {
    id: "p2",
    title: "Договор под ключ",
    text:
      "📝 Договор или документ под вашу задачу — от 9 000 ₽.\n\n" +
      "Проверяю ваш документ и пишу под вашу ситуацию: предмет, сроки, оплата, ответственность, расторжение. " +
      "Показываю, что настораживает и что стоит изменить.\n\n" +
      "Оплата по СБП, чек выдаю сразу. Срок — 4–5 рабочих дней после брифа.",
  },
  {
    id: "p3",
    title: "Проверка договора",
    text:
      "🔍 Проверка договора — от 7 000 ₽.\n\n" +
      "Присылайте договор или фото страниц: разберу условия, найду риски и невыгодные пункты, скажу — подписывать, доработать или отказаться.\n\n" +
      "Никаких «гарантий»: решение зависит от фактов, документов и позиции другой стороны.",
  },
  {
    id: "p4",
    title: "Претензия и жалоба",
    text:
      "✉️ Претензия или жалоба — от 8 000 ₽.\n\n" +
      "Готовлю текст под вашу ситуацию и список приложений: что писать, куда подавать, в какие сроки, что делать при отказе.\n\n" +
      "Оплата по СБП, чек сразу. Срок — 3–4 рабочих дня после брифа.",
  },
  {
    id: "p5",
    title: "Трудовые вопросы",
    text:
      "💼 Трудовое право: увольнение, сокращение, договор — от 8 000 ₽.\n\n" +
      "Разберу, что произошло, какие доказательства нужны, куда и в какие сроки обращаться, подготовлю жалобу, если она нужна.\n\n" +
      "Обратиться → @anyakam_legal_bot",
  },
  {
    id: "p6",
    title: "Проверка контрагента",
    text:
      "🛡 Проверка контрагента — от 7 000 ₽.\n\n" +
      "Проверю по ИНН или названию: статус, руководитель, признаки риска — и подскажу, какие условия и документы усилить перед сделкой.\n\n" +
      "Не выдумываю сведения о компаниях: говорю, что подтверждается, а что стоит уточнить.",
  },
  {
    id: "p7",
    title: "Как я работаю",
    text:
      "🔎 Как устроена работа со мной:\n\n" +
      "1. Вы выбираете услугу и отвечаете на 3–5 вопросов по брифу.\n" +
      "2. Я называю полную сумму и срок.\n" +
      "3. Оплата по СБП, чек выдаю сразу.\n" +
      "4. Делаю работу и выдаю её в чат.\n\n" +
      "Если оплата не поступает в день заказа, к цене добавляется 3 000 ₽ за каждый полный день ожидания — сумму всегда называю сразу.",
  },
];

export type PollItem = { id: string; question: string; options: string[]; isAnonymous: boolean };

export const POLL_PLAN: PollItem[] = [
  {
    id: "q1",
    question: "С каким документом нужна помощь?",
    options: ["Договор", "Претензия / жалоба", "Трудовой вопрос", "Другое"],
    isAnonymous: true,
  },
  {
    id: "q2",
    question: "Что для вас сейчас главное?",
    options: ["Вернуть деньги", "Проверить договор", "Не потерять деньги в сделке", "Понять, есть ли перспективы"],
    isAnonymous: true,
  },
  {
    id: "q3",
    question: "Удобнее получить разбор письменно или на консультации?",
    options: ["Письменно", "На консультации", "Пока не решил"],
    isAnonymous: true,
  },
];

/* ---------- состояние расписания ---------- */

export function planState() {
  const raw = kvGet("channel:plan") || "";
  const s = raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const paused = kvGet("channel:paused") === "1";
  const postedIds = new Set((kvGet("channel:posted") || "").split(",").filter(Boolean));
  const pollIds = new Set((kvGet("channel:polls") || "").split(",").filter(Boolean));
  return { postedIds, pollIds, paused };
}

function setPosted(id: string) {
  const s = new Set((kvGet("channel:posted") || "").split(",").filter(Boolean));
  s.add(id);
  kvSet("channel:posted", [...s].join(","));
}
function setPoll(id: string) {
  const s = new Set((kvGet("channel:polls") || "").split(",").filter(Boolean));
  s.add(id);
  kvSet("channel:polls", [...s].join(","));
}

export function isPaused(): boolean {
  return kvGet("channel:paused") === "1";
}
export function pauseChannel() {
  kvSet("channel:paused", "1");
}
export function resumeChannel() {
  kvSet("channel:paused", "0");
}

/** Можно ли публиковать пост сегодня (не чаще 1 в день). */
export function canPostToday(): boolean {
  const last = kvGet("channel:last_post_day") || "";
  const today = new Date().toISOString().slice(0, 10);
  return last !== today;
}
export function canPollToday(): boolean {
  const last = Number(kvGet("channel:last_poll_day") || "0");
  return Date.now() - last > 3 * 86400000;
}

/* ---------- публикация ---------- */

/**
 * Картинка поста: бот сам придумывает оригинальный фон под тему и ставит в кадр Анну.
 * Одна и та же картинка в канале не повторяется — проверяем по отпечатку.
 */
async function uniqueImage(topic: string, cat: Category): Promise<string> {
  // 1. Сгенерированный кадр: свой фон под тему + Анна.
  const generated = await generateThemedImage(topic);
  if (generated) {
    markImageUsed(generated);
    await rememberImageHash(generated);
    return generated;
  }
  // 2. Генерация не вышла или кадр похож на недавний — берём свободный кадр из пула.
  let candidate = pickImage(topic, cat);
  if (await tooSimilar(candidate)) {
    const alt = pickImage(topic, cat, [candidate]);
    if (alt) candidate = alt;
  }
  markImageUsed(candidate);
  await rememberImageHash(candidate);
  return candidate;
}

async function photoPost(bot: Bot, caption: string, topic: string, cat: Category): Promise<number> {
  try {
    const image = await uniqueImage(topic, cat);
    return await sendPhotoFile(CHANNEL_ID, image, caption.slice(0, 1024));
  } catch {
    const msg = await bot.api.sendMessage(CHANNEL_ID, caption);
    return msg.message_id;
  }
}

export async function publishPost(bot: Bot, text: string, title?: string): Promise<number> {
  const topic = (text || title || "").replace(/\s+/g, " ").slice(0, 400);
  const cat = detectCategory(topic) || "consult";
  const { caption, rest } = splitPost(text || title || "");
  const id = await photoPost(bot, caption, topic, cat);
  // Продолжение поста — отдельным сообщением, без повтора текста под фото.
  if (rest) await bot.api.sendMessage(CHANNEL_ID, rest);
  kvSet("channel:last_post_day", new Date().toISOString().slice(0, 10));
  return id;
}

export async function publishPoll(bot: Bot, poll: PollItem): Promise<number> {
  const msg = await bot.api.sendPoll(CHANNEL_ID, poll.question, poll.options, {
    is_anonymous: poll.isAnonymous,
  });
  kvSet("channel:last_poll_day", String(Date.now()));
  setPoll(poll.id);
  return msg.message_id;
}

/** Автопост по плану: ближайший неопубликованный пост. */
export async function runAutoPost(bot: Bot): Promise<{ posted: boolean; title?: string; id?: number }> {
  if (isPaused()) return { posted: false };
  if (!canPostToday()) return { posted: false };
  const { postedIds } = planState();
  const item = CONTENT_PLAN.find((p) => !postedIds.has(p.id));
  if (!item) return { posted: false };
  const id = await publishPost(bot, item.text, item.title);
  setPosted(item.id);
  return { posted: true, title: item.title, id };
}

/** Автоопрос по плану. */
export async function runAutoPoll(bot: Bot): Promise<{ posted: boolean; question?: string; id?: number }> {
  if (isPaused()) return { posted: false };
  if (!canPollToday()) return { posted: false };
  const { pollIds } = planState();
  const item = POLL_PLAN.find((p) => !pollIds.has(p.id));
  if (!item) return { posted: false };
  const id = await publishPoll(bot, item);
  return { posted: true, question: item.question, id };
}

/* ---------- разбор команд Анны ---------- */

export type AdminIntent =
  | { kind: "post"; text: string }
  | { kind: "poll"; question: string; options: string[] }
  | { kind: "plan" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "status" }
  | { kind: "stats" }
  | { kind: "cabinet" }
  | { kind: "area_post" }
  | { kind: "area_poll" }
  | { kind: "post_all" }
  | { kind: "profile_posts" }
  | null;

/**
 * Понимание команд обычным текстом: «сделай пост про аренду», «опрос …»,
 * «пауза», «продолжай», «план постов», «статус».
 */
export function parseAdminIntent(text: string): AdminIntent {
  const low = (text || "").trim().toLowerCase();

  if (/(^|\s)(пауза|стоп|приостановить)\b/.test(low) && !low.includes("план")) return { kind: "pause" };
  if (/(продолжай|возобнови|запусти обратно|сними с паузы)/.test(low)) return { kind: "resume" };
  if (/(план постов|план публикаций|что постить|контент-план)/.test(low)) return { kind: "plan" };
  if (/(статус|состояние|что с каналом)/.test(low)) return { kind: "status" };
  if (/(статистика|статистику|стат)/.test(low)) return { kind: "stats" };
  if (/(кабинет|работа с каналом|контент)/.test(low)) return { kind: "cabinet" };
  if (/(пост по отрасли|пост по теме|пост про отрасль)/.test(low)) return { kind: "area_post" };
  if (/(опрос по отрасли|опрос про отрасль)/.test(low)) return { kind: "area_poll" };
  if (/(посты по всем|все посты|по всем отраслям)/.test(low)) return { kind: "post_all" };
  if (/(посты о канале|о канале посты|пост о канале|актуальность|аудитория|возражения|потребности|решение|закрыть потребности)/.test(low))
    return { kind: "profile_posts" };

  // опрос: «опрос: вопрос? | вариант1 | вариант2»
  const pollMatch = low.match(/опрос[:\s]+(.+)/);
  if (pollMatch) {
    const raw = pollMatch[1];
    const parts = raw.split("|").map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return { kind: "poll", question: parts[0], options: parts.slice(1) };
    }
    return { kind: "poll", question: parts[0] || "Ваш вопрос?", options: ["Да", "Нет"] };
  }

  // пост: «сделай пост про …», «опубликуй …», «пост: …»
  const postMatch = text.match(/(?:сделай|опубликуй|напиши|запости)\s+пост\s*(?:про|о|:)?\s*(.+)/i)
    || text.match(/^пост[:\s]+(.+)/i);
  if (postMatch) return { kind: "post", text: postMatch[1].trim() };
  if (/^(сделай|опубликуй|запости)\s+(пост|заметку)\b/i.test(text)) return { kind: "post", text: "" };

  return null;
}

/** Ссылка на канал — бот сам продвигает канал в ответах клиентам. */
export const CHANNEL_LINK = "https://t.me/anya_legal_help";

/** Приём статистики канала из обновлений Telegram. */
export function recordChannelPost(hasPoll: boolean, pollOptions?: string[]) {
  const posts = Number(kvGet("channel:posts_seen") || "0") + 1;
  kvSet("channel:posts_seen", String(posts));
  if (!hasPoll) return;
  const polls = Number(kvGet("channel:polls_seen") || "0") + 1;
  kvSet("channel:polls_seen", String(polls));
  if (pollOptions?.length) kvSet("channel:last_poll_options", pollOptions.join(" | "));
}

export function recordPollVote(optionIndex: number, total: number) {
  const key = `channel:poll_votes`;
  const cur = kvGet(key) || "";
  const parts = cur ? cur.split(",").map((x) => x.split(":")).filter((p) => p.length === 2) : [];
  const idx = parts.findIndex((p) => Number(p[0]) === optionIndex);
  if (idx >= 0) parts[idx][1] = String(Number(parts[idx][1]) + 1);
  else parts.push([String(optionIndex), "1"]);
  kvSet(key, parts.map((p) => p.join(":")).join(","));
  kvSet("channel:poll_votes_total", String(Number(kvGet("channel:poll_votes_total") || "0") + 1));
  void total;
}

/** Статистика канала: подписчики, посты, опросы, голоса. */
export async function channelStats(bot: Bot): Promise<string> {
  let subscribers = "—";
  try {
    const c = await bot.api.getChat(CHANNEL_ID);
    if (typeof (c as any).member_count === "number") subscribers = String((c as any).member_count);
  } catch {
    /* нет доступа к статистике */
  }
  const votes = (kvGet("channel:poll_votes") || "")
    .split(",").map((x) => x.split(":")).filter((p) => p.length === 2)
    .map((p) => `${Number(p[0]) + 1} — ${p[1]}`).join(", ");
  const { postedIds, pollIds } = planState();
  return [
    `📊 Канал: ${CHANNEL_ID}`,
    `Подписчиков: ${subscribers}`,
    `Сообщений в канале (учтено ботом): ${kvGet("channel:posts_seen") || "0"}`,
    `Опубликовано постов по плану: ${postedIds.size} из ${CONTENT_PLAN.length}`,
    `Опубликовано опросов: ${pollIds.size} из ${POLL_PLAN.length} (учтено: ${kvGet("channel:polls_seen") || "0"})`,
    `Голосов в опросах: ${kvGet("channel:poll_votes_total") || "0"}${votes ? ` (варианты: ${votes})` : ""}`,
    `Последний пост: ${kvGet("channel:last_post_day") || "—"}`,
    `Автопосты: ${isPaused() ? "на паузе" : "работают"}`,
  ].join("\n");
}

/** Краткая сводка для команды «статус». */
export function channelStatus(): string {
  const { postedIds, pollIds } = planState();
  return [
    `Канал: ${CHANNEL_ID}`,
    `Автопосты: ${isPaused() ? "на паузе" : "работают"}`,
    `Опубликовано постов по плану: ${postedIds.size} из ${CONTENT_PLAN.length}`,
    `Опубликовано опросов: ${pollIds.size} из ${POLL_PLAN.length}`,
    `Последний пост: ${kvGet("channel:last_post_day") || "—"}`,
  ].join("\n");
}

export function planText(): string {
  const { postedIds, pollIds } = planState();
  const posts = CONTENT_PLAN.map(
    (p) => `${postedIds.has(p.id) ? "✅" : "⬜️"} ${p.title}`,
  ).join("\n");
  const polls = POLL_PLAN.map(
    (p) => `${pollIds.has(p.id) ? "✅" : "⬜️"} ${p.question}`,
  ).join("\n");
  return `📋 Контент-план постов:\n${posts}\n\n📊 Опросы:\n${polls}`;
}
