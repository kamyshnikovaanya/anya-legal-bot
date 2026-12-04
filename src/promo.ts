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
import { AREA_CATEGORIES, AREA_IMAGE, CHANNEL_ID, BOT_USERNAME } from "./areas";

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

const POOL_DIR = process.env.PROMO_POOL_DIR || "/data/pool";

/** Готовые 3D-изображения с Анной: файл + теги, по которым подбираем кадр под тему. */
const POOL: { file: string; tags: string[] }[] = [
  { file: POOL_DIR + "/contract.jpg", tags: ["договор", "контракт", "подпис", "аренда", "подряд", "купля", "проверка договора", "условия"] },
  { file: POOL_DIR + "/claim.jpg", tags: ["претензия", "жалоба", "досудебн", "письмо", "ответ", "возврат", "отказ"] },
  { file: POOL_DIR + "/bank.jpg", tags: ["банк", "кредит", "рассрочка", "займ", "счёт", "платёж", "финанс", "ипотек"] },
  { file: POOL_DIR + "/flat.jpg", tags: ["квартир", "жиль", "недвижим", "выселен", "прописк", "регистрац", "жкх", "управляющ"] },
  { file: POOL_DIR + "/car.jpg", tags: ["авто", "машин", "дтп", "гибдд", "штраф", "страхов", "осаго", "транспорт"] },
  { file: POOL_DIR + "/work.jpg", tags: ["работ", "увольнен", "зарплат", "труд", "коллектив", "ваканс", "больничн"] },
  { file: POOL_DIR + "/family.jpg", tags: ["семь", "развод", "алимент", "дет", "брак", "имуществ", "совместн"] },
  { file: POOL_DIR + "/inherit.jpg", tags: ["наслед", "завещан", "нотариус", "преемник", "доля"] },
  { file: POOL_DIR + "/business.jpg", tags: ["бизнес", "ооо", "компани", "учредител", "устав", "партнёр", "сделк", "корпоратив"] },
  { file: POOL_DIR + "/tax.jpg", tags: ["налог", "фнс", "декларац", "вычет", "проверк", "ндс", "усн"] },
  { file: POOL_DIR + "/docs.jpg", tags: ["документ", "шаблон", "заявлен", "иск", "образец", "оформлен", "бумаг"] },
  { file: POOL_DIR + "/consult.jpg", tags: ["консультац", "разбор", "вопрос", "совет", "диагностик", "бесплатн"] },
  { file: POOL_DIR + "/court.jpg", tags: ["суд", "исковое", "заседание", "решение", "апелляц", "жалоба в суд"] },
  { file: POOL_DIR + "/shop.jpg", tags: ["магазин", "покупк", "товар", "гаранти", "возврат товара", "потребител", "сервис"] },
  { file: POOL_DIR + "/medicine.jpg", tags: ["медиц", "врач", "клиник", "лечен", "операц", "здоровь"] },
  { file: POOL_DIR + "/land.jpg", tags: ["земл", "участок", "кадастр", "эколог", "природ", "дача"] },
  { file: POOL_DIR + "/ip.jpg", tags: ["авторск", "товарный знак", "бренд", "сайт", "контент", "лицензи", "интеллектуал"] },
  { file: POOL_DIR + "/intl.jpg", tags: ["международн", "иностран", "границ", "контрагент за рубежом", "юрисдикц"] },
  { file: POOL_DIR + "/criminal.jpg", tags: ["уголовн", "преступлен", "следств", "дознани", "подозр", "обвинен"] },
  { file: POOL_DIR + "/admin.jpg", tags: ["административн", "штраф", "государственн", "ведомств", "чиновник", "миграц", "лицензи"] },
  { file: POOL_DIR + "/check.jpg", tags: ["контрагент", "проверка компании", "выписк", "егрюл", "риск", "должник"] },
];

/** Подбирает кадр под тему поста. exclude — файлы, которые уже заняты в этом ролике. */
export function pickImage(topic: string, cat: Category, exclude: string[] = []): string {
  const low = (topic + " " + CATEGORY_TITLES[cat]).toLowerCase();
  let best = "";
  let bestScore = 0;
  for (const p of POOL) {
    if (exclude.includes(p.file)) continue;
    let score = 0;
    for (const t of p.tags) if (low.includes(t)) score += t.length;
    if (score > bestScore) {
      bestScore = score;
      best = p.file;
    }
  }
  if (best) return best;
  // Точного совпадения по словам нет — сначала берём кадр, который подходит самой отрасли
  // (он и по теме, и с Анной), и только если он уже использован — любой свободный из пула.
  const area = AREA_IMAGE[cat];
  if (area && !exclude.includes(area)) return area;
  const free = POOL.filter((p) => !exclude.includes(p.file));
  if (free.length) return free[exclude.length % free.length].file;
  return area;
}

/** Все кадры пула — для подбора разных кадров внутри одного ролика. */
export function poolFiles(): string[] {
  return POOL.map((p) => p.file);
}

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
  let id: number;
  try {
    const { caption, rest } = splitPost(text);
    id = await sendPhotoFile(CHANNEL_ID, idea.image, caption);
    // Только остаток текста, без повтора того, что уже под картинкой.
    if (rest) await bot.api.sendMessage(CHANNEL_ID, rest);
  } catch {
    const msg = await bot.api.sendMessage(CHANNEL_ID, text);
    id = msg.message_id;
  }
  rememberChannelText(text);
  pushTo(USED_POSTS, topic);
  kvSet("channel:last_post_day", new Date().toISOString().slice(0, 10));
  return { id, cat: idea.cat, topic };
}

/* ---------- опросы ---------- */

const POLL_KEY = "promo:poll_questions";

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
