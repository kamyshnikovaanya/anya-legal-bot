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
import { proposeCartoonIdea, publishCartoon } from "./cartoon";

export const CHANNEL_ID = Number(process.env.CHANNEL_ID || process.env.LEGAL_CHANNEL_ID || "-1005618898021");

export type PostPlanItem = { id: string; title: string; text: string };

/** Контент-план: честные посты без выдуманных кейсов и цифр. */
export const CONTENT_PLAN: PostPlanItem[] = [
  {
    id: "p01",
    title: "Бесплатная диагностика — 0 ₽",
    text:
      "🤝 Бесплатная диагностика — 0 ₽" +
      "" +
      "Разберу вашу ситуацию по переписке: что произошло, какие документы понадобятся, в каком порядке действовать и куда обращаться." +
      "Цена диагностики — 0 ₽, она всегда бесплатная. Без продажи в лоб и без обещаний результата." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p02",
    title: "Консультация 30 минут — 15 000 ₽",
    text:
      "💬 Консультация 30 минут — 15 000 ₽" +
      "" +
      "Разберём вашу ситуацию голосом или в чате: отвечу на вопросы, намечу шаги и документы." +
      "Стоимость — 15 000 ₽. Оплата по СБП, чек выдаю сразу после поступления оплаты." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p03",
    title: "Письменная консультация по документу — 20 000 ₽",
    text:
      "📄 Письменная консультация по документу — 20 000 ₽" +
      "" +
      "Пришлите документ или фото страниц: разберу условия по существу, покажу риски и предложу правку." +
      "Стоимость — 20 000 ₽. Срок — 3–4 рабочих дня после брифа." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p04",
    title: "Срочная консультация, ответ в течение 24 часов — 20 000 ₽",
    text:
      "⚡ Срочная консультация, ответ в течение 24 часов — 20 000 ₽" +
      "" +
      "Если ситуация требует ответа сегодня: приоритетный разбор в течение 24 часов с момента оплаты." +
      "Стоимость — 20 000 ₽. Оплата по СБП, чек сразу." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p05",
    title: "Трудовое право: увольнение и задержка зарплаты — 20 000 ₽",
    text:
      "💼 Трудовое право: увольнение и задержка зарплаты — 20 000 ₽" +
      "" +
      "Разберу, что произошло, какие доказательства собрать, куда и в какие сроки подавать жалобу, и подготовлю документы." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p06",
    title: "Трудовой договор: что проверить до подписания — 20 000 ₽",
    text:
      "📑 Трудовой договор: что проверить до подписания — 20 000 ₽" +
      "" +
      "Проверю формулировки, сроки, оклад, обязанности и ответственность сторон; покажу, какие пункты стоит изменить." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p07",
    title: "Споры с управляющей компанией и коммунальные платежи — 20 000 ₽",
    text:
      "🏠 Споры с управляющей компанией и коммунальные платежи — 20 000 ₽" +
      "" +
      "Разберу начисления, тарифы и качество услуг, посчитаю, что и как обжаловать, подготовлю претензию или жалобу в жилищную инспекцию." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p08",
    title: "Аренда, выселение и вселение — 20 000 ₽",
    text:
      "🔑 Аренда, выселение и вселение — 20 000 ₽" +
      "" +
      "Разберу договор аренды, порядок выселения и защиту от незаконного заселения: что подписывать, что фиксировать, что делать при конфликте." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p09",
    title: "Наследство: как открыть наследство — 20 000 ₽",
    text:
      "🕯 Наследство: как открыть наследство — 20 000 ₽" +
      "" +
      "Покажу пошагово, куда обращаться нотариусу, какие документы собрать и в какие сроки подать заявление." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p10",
    title: "Завещание и споры о наследстве — 25 000 ₽",
    text:
      "📜 Завещание и споры о наследстве — 25 000 ₽" +
      "" +
      "Разберу, как составить завещание, что имеет силу и как действовать, если есть спор между наследниками." +
      "Стоимость — 25 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p11",
    title: "Развод и раздел имущества — 20 000 ₽",
    text:
      "💍 Развод и раздел имущества — 20 000 ₽" +
      "" +
      "Объясню, как распределяются имущество и долги, что относится к совместной собственности, какие документы нужны для соглашения или иска." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p12",
    title: "Алименты и брачный договор — 25 000 ₽",
    text:
      "👨‍👩‍👧 Алименты и брачный договор — 25 000 ₽" +
      "" +
      "Разберу, как рассчитываются алименты, как их взыскать и что стоит заранее урегулировать брачным договором." +
      "Стоимость — 25 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p13",
    title: "Возврат денег за товар — 20 000 ₽",
    text:
      "🛍 Возврат денег за товар — 20 000 ₽" +
      "" +
      "Помогу вернуть деньги: разберу, что писать в претензии, какие документы приложить и куда жаловаться, если отказали." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p14",
    title: "Претензия и иск по договору — 25 000 ₽",
    text:
      "✉️ Претензия и иск по договору — 25 000 ₽" +
      "" +
      "Готовлю текст претензии или иска под вашу ситуацию и список приложений: что писать, куда подавать, какие сроки соблюдать." +
      "Стоимость — 25 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p15",
    title: "ДТП и возмещение ущерба — 20 000 ₽",
    text:
      "🚗 ДТП и возмещение ущерба — 20 000 ₽" +
      "" +
      "Разберу, как оформить ДТП, какие документы собрать, как требовать возмещения и что делать, если виновник не признаёт свою вину." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p16",
    title: "Обжалование штрафа — 20 000 ₽",
    text:
      "🛡 Обжалование штрафа — 20 000 ₽" +
      "" +
      "Проверю постановление, сроки и порядок обжалования, подготовлю жалобу и подскажу, куда её подать." +
      "Стоимость — 20 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p17",
    title: "Налоги: консультация — 25 000 ₽",
    text:
      "🧾 Налоги: консультация — 25 000 ₽" +
      "" +
      "Разберу ваш вопрос по налогу: что можно учесть, какие документы подать, на что обратить внимание в требовании." +
      "Стоимость — 25 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p18",
    title: "Подготовка к налоговой проверке — 40 000 ₽",
    text:
      "🔍 Подготовка к налоговой проверке — 40 000 ₽" +
      "" +
      "Разберу, что проверяют, какие документы стоит подготовить, как отвечать на требования и на что обратить внимание." +
      "Стоимость — 40 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p19",
    title: "Договор для бизнеса — 30 000 ₽",
    text:
      "🤝 Договор для бизнеса — 30 000 ₽" +
      "" +
      "Составлю или проверю договор для вашей сделки: предмет, сроки, оплата, ответственность, расторжение." +
      "Стоимость — 30 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p20",
    title: "Взыскание долга с контрагента — 25 000 ₽",
    text:
      "💰 Взыскание долга с контрагента — 25 000 ₽" +
      "" +
      "Разберу, как взыскать задолженность: претензия, срок для ответа, судебный порядок и исполнительное производство." +
      "Стоимость — 25 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p21",
    title: "Регистрация бизнеса и учётные документы — 40 000 ₽",
    text:
      "🏢 Регистрация бизнеса и учётные документы — 40 000 ₽" +
      "" +
      "Покажу, какие документы нужны ИП или обществу, что проверить в договорах и как вести учёт без ошибок." +
      "Стоимость — 40 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p22",
    title: "Банкротство организации — 50 000 ₽",
    text:
      "🧯 Банкротство организации — 50 000 ₽" +
      "" +
      "Разберу признаки банкротства, процедуру, сроки и риски для должника и кредитора, а также альтернативы." +
      "Стоимость — 50 000 ₽." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p23",
    title: "Как считается цена и почему она растёт",
    text:
      "⏳ Как считается цена и почему она растёт" +
      "" +
      "Цена услуги указана точно, без «от» и скидок. Если заказ ждёт оплаты, к цене добавляется 3 000 ₽ за каждый полный день ожидания." +
      "Например: базовая цена 20 000 ₽, заказ создан 2 дня назад — к оплате 26 000 ₽. Напомню о росте заранее, до наступления нового дня." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  },
  {
    id: "p24",
    title: "Оплата и чек",
    text:
      "🧾 Оплата и чек" +
      "" +
      "Оплата по СБП или на карту. Бот сам сверяет поступление по данным «Мой налог», выписке или SMS банка." +
      "Услуга выдаётся только после поступления оплаты. Чек самозанятого формируется автоматически после подтверждения статуса в «Мой налог»." +
      "" +
      "@anyakam_legal_bot — бесплатная диагностика 0 ₽: https://t.me/anyakam_legal_bot",
  }
];

export type PollItem = { id: string; question: string; options: string[]; isAnonymous: boolean };

export const POLL_PLAN: PollItem[] = [
  {
    id: "q1",
    question: "Что делать, если работодатель задерживает зарплату больше месяца?",
    options: ["Писать в трудовую инспекцию", "Идти в суд", "Сначала договорённость", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q2",
    question: "Что делать, если УК начислила плату за отопление, которая кажется неверной?",
    options: ["Запросить расчёт", "Пожаловаться в жилищную инспекцию", "Подать в суд", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q3",
    question: "Что делать, если при аренде квартиры не возвращают залог?",
    options: ["Письменная претензия", "Обращение в суд", "Проверка условий договора", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q4",
    question: "Что делать, если наследодатель не оставил завещание и наследники спорят?",
    options: ["Нотариус", "Соглашение между наследниками", "Суд", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q5",
    question: "Что делать, если при разводе непонятно, как делить имущество?",
    options: ["Мировое соглашение", "Суд", "Оценка имущества", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q6",
    question: "Что делать, если магазин отказывается вернуть деньги за товар?",
    options: ["Претензия продавцу", "Роспотребнадзор", "Суд", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q7",
    question: "Что делать, если после ДТП другая сторона не признаёт свою вину?",
    options: ["Экспертиза", "Претензия страховой", "Суд", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q8",
    question: "Что делать, если пришло требование из налоговой о доплате?",
    options: ["Проверить расчёт", "Дать пояснения", "Обжаловать решение", "Пока не знаю"],
    isAnonymous: true,
  },
  {
    id: "q9",
    question: "Что делать, если предпринимателю пришла претензия по договору поставки?",
    options: ["Ответить в срок", "Проверить договор и учёт", "Досудебное соглашение", "Пока не знаю"],
    isAnonymous: true,
  }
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

/**
 * Автовидео (мультик) — 1 раз в день, без участия Анны.
 * Обложка ролика — неиспользованный кадр из пула (см. pickImage).
 */
export async function runAutoCartoon(): Promise<{ posted: boolean; id?: number; topic?: string }> {
  if (isPaused()) return { posted: false };
  const today = new Date().toISOString().slice(0, 10);
  if (kvGet("channel:last_cartoon_day") === today) return { posted: false };
  try {
    const idea = await proposeCartoonIdea();
    const r = await publishCartoon(idea);
    kvSet("channel:last_cartoon_day", today);
    return { posted: true, id: r.id, topic: r.topic };
  } catch (e) {
    console.error("autoCartoon", e);
    return { posted: false };
  }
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
  | { kind: "publish_video" }
  | { kind: "report" }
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
  if (/(опубликовать видео|опубликуй видео|видео в канал|опубликовать мультик|выложить мультик)/.test(low)) return { kind: "publish_video" };
  if (/(отчёт|отчет|сводка|итоги)/.test(low)) return { kind: "report" };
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
    `Ссылка: https://t.me/anna_legal_help`,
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
  return (
    `📋 Контент-план постов:\n${posts}\n\n📊 Опросы:\n${polls}\n\n` +
    `Канал: ${CHANNEL_ID} — https://t.me/anna_legal_help\n` +
    `Мультики: ${kvGet("channel:last_cartoon_day") || "—"}`
  );
}
