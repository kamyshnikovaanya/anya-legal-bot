/**
 * «Кабинет Анны» — продвижение канала.
 *
 * Схема работы: бот сам придумывает тему, которой ещё нет в канале,
 * показывает её Анне и публикует ТОЛЬКО после её подтверждения.
 *
 * Правила:
 * — темы и вопросы не повторяются: сверяемся с текстами, которые бот увидел
 *   в канале, со своей историей и с отклонёнными идеями;
 * — цены и нормы берём только из каталога, ничего не выдумываем;
 * — никаких кейсов, отзывов, цифр клиентов и обещаний результата.
 */

import { Bot } from "grammy";
import { kvGet, kvSet } from "./db";
import { CATEGORY_TITLES, SERVICES, type Category } from "./catalog";
import { generate, generateFast, generateQuick } from "./llm";
import { sendPhotoFile } from "./upload";
import { splitPost, sanitizePost } from "./posttext";
import { AREA_CATEGORIES, CHANNEL_ID, BOT_USERNAME } from "./areas";
import { generateThemedImage, rememberImageHash, tooSimilar } from "./visual";
import { pickImage, markImageUsed, poolFiles } from "./pool";

const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";

/* ---------- что уже есть в канале ---------- */

const SEEN_KEY = "promo:channel_texts";
const SEEN_MAX = 300;

/** Запоминаем текст поста/опроса, который пришёл из канала. */
export function rememberChannelText(text: string) {
  const t = (text || "").trim();
  if (t.length < 20) return;
  let list: string[] = [];
  try {
    list = JSON.parse(kvGet(SEEN_KEY) || "[]");
    if (!Array.isArray(list)) list = [];
  } catch {
    list = [];
  }
  list.push(t.slice(0, 400));
  if (list.length > SEEN_MAX) list = list.slice(-SEEN_MAX);
  kvSet(SEEN_KEY, JSON.stringify(list));
}

function seenTexts(): string[] {
  try {
    const list = JSON.parse(kvGet(SEEN_KEY) || "[]");
    return Array.isArray(list) ? (list as string[]) : [];
  } catch {
    return [];
  }
}

function seenHeadings(): string[] {
  return seenTexts()
    .map((t) => t.split("\n")[0].trim().slice(0, 90))
    .filter((h) => h.length > 3);
}

function seenBlob(): string {
  return seenTexts().join("\n").toLowerCase();
}

/* ---------- отклонённые и использованные идеи ---------- */

function listOf(key: string): string[] {
  return (kvGet(key) || "").split("|||").filter(Boolean);
}
function pushTo(key: string, value: string, max = 200) {
  const list = listOf(key).filter((v) => v !== value);
  list.push(value);
  kvSet(key, list.slice(-max).join("|||"));
}

const REJECTED_POSTS = "promo:rejected_posts";
const USED_POSTS = "promo:used_posts";
const REJECTED_POLLS = "promo:rejected_polls";

/* ---------- картинки: пул готовых 3D-кадров с Анной ---------- */



/* ---------- выбор отрасли ---------- */

const ROTATION_KEY = "promo:rotation";

/** Отрасль, по которой в канале меньше всего постов; при равенстве — по кругу. */
export function pickArea(): Category {
  const seen = seenBlob();
  const counts = AREA_CATEGORIES.map((cat) => {
    const base = CATEGORY_TITLES[cat]
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .replace(/ — услуги|услуги/g, "")
      .trim();
    const hits = base ? seen.split(base).length - 1 : 0;
    return { cat, hits };
  });
  const min = Math.min(...counts.map((c) => c.hits));
  const pool = counts.filter((c) => c.hits === min).map((c) => c.cat);
  const start = Number(kvGet(ROTATION_KEY) || "0");
  const cat = pool[start % pool.length];
  kvSet(ROTATION_KEY, String(start + 1));
  return cat;
}

/* ---------- идея поста ---------- */

export type PostIdea = { cat: Category; topic: string; summary: string; image: string };

const IDEA_SYS = `Ты — редактор Telegram-канала юриста Анны Камышниковой.
Придумай ОДНУ новую тему поста по заданной отрасли права. Тема должна быть конкретной, жизненной и понятной клиенту.
Верни строго три строки, без markdown и без кавычек:
ТЕМА: короткий заголовок с эмодзи (до 70 знаков)
О ЧЁМ: 1–2 предложения, какую ситуацию клиента разбирает пост (до 200 знаков)
Нельзя выдумывать кейсы, отзывы, цифры клиентов, статистику и обещать результат.`;

/** Предлагает тему поста, которой ещё нет в канале. */
export async function proposePostIdea(): Promise<PostIdea> {
  const cat = pickArea();
  const title = CATEGORY_TITLES[cat].replace(" — услуги", "");
  const used = listOf(USED_POSTS).concat(listOf(REJECTED_POSTS)).slice(-15);
  const headings = seenHeadings().slice(-15);
  const avoid = [...used, ...headings].filter(Boolean);
  const user =
    `Отрасль: «${title}».` +
    (avoid.length ? `\n\nЭти темы уже были или не понравились — не повторяй их и не бери похожие:\n${avoid.map((h) => `— ${h}`).join("\n")}` : "");

  let topic = "";
  let summary = "";
  try {
    const r = await generateFast(IDEA_SYS, user, 12000);
    const raw = (r?.text || "").trim();
    if (!/Free limit reached|get unlimited replies|enter\.pollinations/i.test(raw)) {
      const tm = raw.match(/ТЕМА:\s*(.+)/i);
      const sm = raw.match(/О ЧЁМ:\s*([\s\S]+)/i);
      topic = (tm?.[1] || "").trim().replace(/\*\*/g, "").slice(0, 80);
      summary = (sm?.[1] || "").trim().replace(/\*\*/g, "").split("\n")[0].slice(0, 220);
    }
  } catch {
    /* ниже — запасной вариант */
  }
  if (!topic) {
    const pool = SERVICES.filter((s) => s.category === cat);
    const svc = pool.length ? pool[Math.floor(Math.random() * pool.length)] : undefined;
    topic = svc ? svc.title : `${title}: разбор ситуации`;
    summary = "Разбираем частую ситуацию клиента, какие документы нужны и какие нормы закона применяются.";
  }
  if (!summary) summary = "Разбираем частую ситуацию клиента и даём понятный порядок действий.";
  return { cat, topic, summary, image: pickImage(topic, cat) };
}

/* ---------- текст поста ---------- */

const POST_SYS = `Ты — редактор Telegram-канала юриста Анны Камышниковой.
Пишешь один пост на русском языке, 700–900 знаков, живым человеческим языком, без воды.
Структура: заголовок с эмодзи, затем 2–3 типичные ситуации клиента, затем какие документы подготовить.
Нельзя: выдумывать кейсы, отзывы, цифры клиентов, статистику, номера дел, обещать результат или выигрыш, писать про представление в суде, называть цены и суммы в валюте.
Не используй markdown (**звёздочки**) и не ставь хэштеги.
Верни только текст поста, без пояснений.`;

/** Готовит текст поста по подтверждённой теме. */
export async function promoPostText(idea: PostIdea): Promise<{ text: string; topic: string }> {
  const items = SERVICES.filter((s) => s.category === idea.cat);
  const title = CATEGORY_TITLES[idea.cat].replace(" — услуги", "");
  const user =
    `Тема поста: «${idea.topic}». О чём: ${idea.summary}\nОтрасль: «${title}».` +
    `\n\nВ конце добавь одну строку: «Есть вопросы? Пишите боту @${BOT_USERNAME}.»`;

  let text = "";
  try {
    const r = await generateFast(POST_SYS, user, 30000, 900);
    const raw = (r?.text || "").trim();
    text = /Free limit reached|get unlimited replies|enter\.pollinations/i.test(raw) ? "" : raw;
  } catch {
    text = "";
  }
  if (!text) {
    text =
      `${idea.topic}\n\n` +
      `${idea.summary} Я разбираю ситуацию по нормам закона и готовлю документ или пошаговую схему — полностью онлайн.\n\n` +
      `Подготовьте то, что есть на руках: договоры, переписку, квитанции, ответы ведомств.`;
  }
  text = sanitizePost(text);
  if (!text.includes(BOT_USERNAME)) {
    text += `\n\nЕсть вопросы? Пишите боту @${BOT_USERNAME}.`;
  }

  const list = items
    .map(
      (s) =>
        `• ${s.title} — от ${money(s.price)}\n   Основание: ${s.basis.slice(0, 2).join("; ")}\n   Что входит: ${s.includes.slice(0, 3).join(", ")}`
    )
    .join("\n");
  text = text.replace(/\n*— Услуги по отрасли[^\n]*\n[\s\S]*$/, "") + `\n\n— Услуги по отрасли «${title}» —\n${list}`;
  if (text.length > 3500) text = text.slice(0, 3490) + "…";

  return { text, topic: idea.topic };
}

/** Публикует подтверждённый пост с картинкой Анны. */
export async function publishPromoPost(bot: Bot, idea: PostIdea): Promise<{ id: number; cat: Category; topic: string }> {
  const { text, topic } = await promoPostText(idea);
  // Сначала пробуем сгенерировать уникальную 3D-картинку под тему; если не вышло — берём кадр из пула.
  let image = idea.image;
  const generated = await generateThemedImage(topic);
  if (generated) image = generated;
  else if (await tooSimilar(image)) {
    // Кадр из пула похож на недавний — берём другой свободный, чтобы картинки в канале не повторялись.
    const alt = pickImage(topic, idea.cat, [image]);
    if (alt && alt !== image) image = alt;
  }
  let id: number;
  try {
    const { caption, rest } = splitPost(text);
    id = await sendPhotoFile(CHANNEL_ID, image, caption);
    // Только остаток текста, без повтора того, что уже под картинкой.
    if (rest) await bot.api.sendMessage(CHANNEL_ID, rest);
  } catch {
    const msg = await bot.api.sendMessage(CHANNEL_ID, text);
    id = msg.message_id;
  }
  rememberChannelText(text);
  markImageUsed(image);
  await rememberImageHash(image);
  pushTo(USED_POSTS, topic);
  kvSet("channel:last_post_day", new Date().toISOString().slice(0, 10));
  return { id, cat: idea.cat, topic };
}

/* ---------- опросы ---------- */

const POLL_KEY = "promo:poll_questions";
/** Недавно предложенные вопросы — чтобы подряд не повторяться. */
const PROPOSED_POLLS = "promo:proposed_polls";

const POLL_TOPICS: { q: string; opts: string[] }[] = [
  { q: "Что сейчас мешает вам решить юридический вопрос?", opts: ["Не понимаю своих прав", "Нет времени разбираться", "Не знаю, с чего начать", "Боюсь ошибиться в документах"] },
  { q: "Какая помощь вам нужна в первую очередь?", opts: ["Разбор ситуации", "Проверка договора", "Составить претензию", "Понять, что делать дальше"] },
  { q: "С какой отраслью права связан ваш вопрос?", opts: ["Семейное", "Трудовое", "Жилищное", "Другое — напишу в бота"] },
  { q: "Что для вас важнее при выборе юриста?", opts: ["Понятное объяснение", "Честная оценка рисков", "Скорость ответа", "Цена"] },
  { q: "Где вам удобнее общаться с юристом?", opts: ["В Telegram-боте", "Голосом", "Перепиской", "Мне всё равно"] },
  { q: "Есть ли у вас на руках документы по вопросу?", opts: ["Да, все", "Есть частично", "Нет, только переписка", "Не знаю, что нужно"] },
  { q: "Что вы хотите получить в итоге?", opts: ["План действий", "Готовый документ", "Понимание рисков", "Разбор со ссылками на закон"] },
  { q: "Как давно вы откладываете решение вопроса?", opts: ["Меньше недели", "Месяц", "Больше полугода", "Уже горит"] },
  { q: "Читаете ли вы договор перед подписанием?", opts: ["Всегда", "Иногда", "Только если торопят", "Нет, подписываю сразу"] },
  { q: "Знаете ли вы, что можно вернуть деньги за некачественный товар?", opts: ["Да, знаю", "Слышал, но не уверен", "Нет, не знал", "Уже возвращал"] },
  { q: "Что вам важнее в ответе юриста?", opts: ["Ссылки на закон", "Понятный план", "Готовый документ", "Честная оценка рисков"] },
  { q: "Пользовались ли вы бесплатной юридической диагностикой?", opts: ["Да", "Нет, не слышал", "Пользовался раньше", "Не знаю, что это"] },
  { q: "Увольняли ли вас когда-нибудь или грозили увольнением?", opts: ["Да", "Нет", "Грозили, но не уволили", "Не хочу отвечать"] },
  { q: "Сталкивались ли вы с задержкой зарплаты?", opts: ["Да, не раз", "Да, систематически", "Нет", "Не помню"] },
  { q: "Получали ли вы расчётные документы на руки?", opts: ["Да, все", "Да, но не все", "Нет", "Не знаю, что это"] },
  { q: "Что обычно беспокоит в споре с соседями?", opts: ["Шум", "Перепланировка", "Долги за коммуналку", "Общая площадь"] },
  { q: "Случались ли с вами проблемы с соседями в доме?", opts: ["Да", "Нет", "Было, но решилось", "Сейчас есть спор"] },
  { q: "Есть ли у вас спор с управляющей компанией?", opts: ["Да, по оплате", "Да, по качеству услуг", "Нет", "Планирую обратиться"] },
  { q: "Что вы делали при ДТП?", opts: ["Вызвал ГИБДД", "Оформил европротокол", "Ничего, договорились", "Не было ДТП"] },
  { q: "Знаете ли вы, какой срок дают на обращение по ДТП?", opts: ["Да", "Нет", "Слышал, что 10 дней", "Слышал, что 15 дней"] },
  { q: "Был ли у вас отказ в трудоустройстве или отказ в услуге?", opts: ["Да", "Нет", "Пока думаю", "Не хочу отвечать"] },
  { q: "Проверяли ли вы контрагента перед сделкой?", opts: ["Да, по ИНН", "Да, по отзывам", "Нет", "Не знаю, как"] },
  { q: "Что вы делаете с договором после подписания?", opts: ["Храню в бумаге", "Сканирую", "Теряю", "Не знаю, где он"] },
  { q: "Как часто вы пользуетесь услугами юриста?", opts: ["Первый раз", "Редко", "Регулярно", "Постоянно"] },
  { q: "Что вас обычно останавливает от обращения к юристу?", opts: ["Цена", "Не знаю, к кому идти", "Думаю, справлюсь сам", "Нет времени"] },
  { q: "Хотели бы вы разбор вашей ситуации прямо в чате?", opts: ["Да, пришлите текст", "Да, пришлю документ", "Пока думаю", "Уже обращался"] },
  { q: "О чём обычно спорите с наследниками?", opts: ["О долях", "О недвижимости", "О долгах", "Не делили имущество"] },
  { q: "Готовы ли вы отправить документы в чат?", opts: ["Да, фото", "Да, файл", "Нужно подсказать как", "Позже"] },
  { q: "Сколько времени вы обычно тратите на юридический вопрос?", opts: ["Минуты", "Час", "Несколько дней", "Несколько недель"] },
  { q: "Что для вас важнее: скорость или цена?", opts: ["Скорость", "Цена", "Качество разбора", "Полный план действий"] },
  { q: "Выписывали ли вы когда-нибудь штраф по законам РФ?", opts: ["Да", "Нет", "Не помню", "Сейчас пришёл"] },
  { q: "Как вы обычно решаете спор с владельцем квартиры?", opts: ["Переговорами", "Претензией", "Сразу в суд", "Никак"] },
  { q: "Что для вас важнее в разборе — цитаты закона или пошаговость?", opts: ["Ссылки на нормы", "Пошаговый план", "Оба одинаково", "Готовый документ"] },
  { q: "Покупали ли вы товар в интернете и спорили с продавцом?", opts: ["Да, вернули", "Да, не вернули", "Нет", "Сейчас спор"] },
  { q: "Пользуетесь ли вы услугами юриста по телефону?", opts: ["Да", "Нет", "Только перепиской", "Нужна консультация"] },
  { q: "Что вы обычно просите у юриста?", opts: ["Позвонить", "Написать", "Составить документ", "Разобрать ситуацию"] },
  { q: "Знаете ли вы свои права при оформлении кредита?", opts: ["Да", "Нет", "Частично", "Мне грозят звонками"] },
  { q: "Обращались ли вы в суд сами?", opts: ["Да", "Нет, не хочу", "Нет, боюсь", "Не знаю, с чего начать"] },
  { q: "Что могло бы помочь вам решить вопрос?", opts: ["Чёткий план действий", "Готовый документ", "Разбор рисков", "Ссылка на закон"] },
  { q: "Какой документ для вас самый срочный?", opts: ["Договор", "Претензия", "Иск", "Жалоба"] },
  { q: "Хотите ли вы узнать сроки по своему вопросу?", opts: ["Да", "Нет", "Уже знаю", "Нужно посчитать"] },
  { q: "Привыкли ли вы решать вопросы с документами сами?", opts: ["Да", "Нет", "Иногда", "Проще спросить"] },
  { q: "Что для вас главное в работе с юристом — скорость или глубина?", opts: ["Скорость", "Глубина", "Понятность", "Ответ по существу"] },
  { q: "Хотите ли вы разбор в формате «что делать по шагам»?", opts: ["Да", "Нет", "Мне нужен документ", "Пока думаю"] },
  { q: "Что вы предпочитаете: звонок или переписка?", opts: ["Звонок", "Переписка", "Голосовое сообщение", "Без разницы"] },
  { q: "Часто ли вы сталкиваетесь с вопросами по ЖКХ?", opts: ["Постоянно", "Иногда", "Нет", "Сейчас есть спор"] },
  { q: "На что смотрите в первую очередь в договоре?", opts: ["Сумму и сроки", "Ответственность сторон", "Расторжение", "Ни на что"] },
];

export type PollIdea = { q: string; opts: string[] };

/** Предлагает опрос, которого ещё не было в канале. */
export function proposePollIdea(): PollIdea {
  const asked = new Set(listOf(POLL_KEY).map((q) => q.toLowerCase()));
  const rejected = new Set(listOf(REJECTED_POLLS).map((q) => q.toLowerCase()));
  const seen = seenBlob();
  const fresh = POLL_TOPICS.find(
    (p) => !asked.has(p.q.toLowerCase()) && !rejected.has(p.q.toLowerCase()) && !seen.includes(p.q.toLowerCase()),
  );
  if (fresh) return fresh;
  // все вопросы уже были — берём самый давно заданный, но не отклонённый
  const order = listOf(POLL_KEY);
  const pool = POLL_TOPICS.filter((p) => !rejected.has(p.q.toLowerCase())).sort(
    (a, b) => order.indexOf(a.q) - order.indexOf(b.q),
  );
  return pool[0] || POLL_TOPICS[0];
}

/**
 * Новый вопрос для опроса, которого ещё не было. Если каталог исчерпан,
 * придумываем вопрос с помощью модели — тоже со сверкой по истории.
 */
export async function proposePollIdeaFresh(topic = ""): Promise<PollIdea> {
  const asked = new Set(listOf(POLL_KEY).map((q) => q.toLowerCase()));
  // Анна задала тему — спрашиваем модель именно про неё.
  if (topic.trim()) {
    const res0 = await generateQuick(
      `Придумай ОДИН вопрос для опроса в юридическом Telegram-канале практикующего юриста строго на тему: «${topic.trim()}».
Вопрос на русском, короткий (до 90 символов), про реальную проблему клиента, без обещаний результата.
Уже были вопросы: ${Array.from(asked).slice(-40).join("; ") || "(пусто)"}.
Ответ строго в формате:
Q: <вопрос>
A: <вариант 1>
B: <вариант 2>
C: <вариант 3>
D: <вариант 4>`,
      "Придумай вопрос.",
      25_000,
    );
    const t0 = res0?.text || "";
    const q0 = t0.match(/Q:\s*(.+)/)?.[1]?.trim() || "";
    const o0 = Array.from(t0.matchAll(/[ABCD]:\s*(.+)/g)).map((m) => m[1].trim()).filter(Boolean);
    if (q0 && o0.length >= 2) {
      pushTo(PROPOSED_POLLS, q0, 12);
      return { q: q0, opts: o0.slice(0, 4) };
    }
  }
  const rejected = new Set(listOf(REJECTED_POLLS).map((q) => q.toLowerCase()));
  const seen = seenBlob();
  const recent = new Set(listOf(PROPOSED_POLLS).map((q) => q.toLowerCase()));
  const unused = POLL_TOPICS.filter(
    (p) => !asked.has(p.q.toLowerCase()) && !rejected.has(p.q.toLowerCase()) && !seen.includes(p.q.toLowerCase()),
  );
  const fresh = unused.find((p) => !recent.has(p.q.toLowerCase())) || unused[0];
  if (fresh) {
    pushTo(PROPOSED_POLLS, fresh.q, 12);
    return fresh;
  }

  const askedList = Array.from(asked).slice(-40).join("; ");
  const res = await generateQuick(
    `Придумай ОДИН новый вопрос для опроса в юридическом Telegram-канале практикующего юриста.
Требования: вопрос на русском, чёткий, короткий (до 90 символов), про реальную проблему клиента, без повторов и без «общей» воды.
Уже были вопросы: ${askedList || "(пусто)"}.
Ответ строго в формате:
Q: <вопрос>
A: <вариант 1>
B: <вариант 2>
C: <вариант 3>
D: <вариант 4>`,
    "Придумай вопрос.",
    25_000,
  );
  const text = res?.text || "";
  const q = text.match(/Q:\s*(.+)/)?.[1]?.trim() || "";
  const opts = Array.from(text.matchAll(/[ABCD]:\s*(.+)/g)).map((m) => m[1].trim()).filter(Boolean);
  if (q && opts.length >= 2 && !asked.has(q.toLowerCase()) && !rejected.has(q.toLowerCase())) {
    return { q, opts: opts.slice(0, 4) };
  }
  // Фолбэк: самый давно заданный, но не отклонённый вопрос.
  const order = listOf(POLL_KEY);
  const pool = POLL_TOPICS.filter((p) => !rejected.has(p.q.toLowerCase())).sort(
    (a, b) => order.indexOf(a.q) - order.indexOf(b.q),
  );
  return pool[0] || POLL_TOPICS[0];
}

/** Публикует подтверждённый опрос. */
export async function publishPromoPoll(bot: Bot, idea: PollIdea): Promise<{ id: number; question: string }> {
  const msg = await bot.api.sendPoll(CHANNEL_ID, idea.q, idea.opts, { is_anonymous: true });
  pushTo(POLL_KEY, idea.q, 100);
  kvSet("channel:last_poll_day", String(Date.now()));
  rememberChannelText(idea.q + "\n" + idea.opts.join("\n"));
  return { id: msg.message_id, question: idea.q };
}

/* ---------- отклонённые идеи ---------- */

export function rejectPostIdea(topic: string) {
  pushTo(REJECTED_POSTS, topic);
}
export function rejectPollIdea(q: string) {
  pushTo(REJECTED_POLLS, q);
}
