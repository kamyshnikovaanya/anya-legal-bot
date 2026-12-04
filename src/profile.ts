/**
 * Посты о самом канале: актуальность, целевая аудитория, возражения,
 * потребности, решение и как закрыть потребности.
 *
 * У каждого поста своя 3D-картинка с Анной (/data/profile/<код>.jpg),
 * свой текст и ссылка на бота.
 */

import { Bot, InputFile } from "grammy";
import { kvGet, kvSet } from "./db";
import { generate, generateFast, generateQuick } from "./llm";
import { sendPhotoFile } from "./upload";
import { splitPost } from "./posttext";

export const CHANNEL_ID = Number(process.env.CHANNEL_ID || "-1005618898021");
export const BOT_USERNAME = process.env.BOT_USERNAME || "anyakam_legal_bot";
export const PROFILE_IMAGE_DIR = process.env.PROFILE_IMAGE_DIR || "/data/profile";

export type ProfileKind =
  | "actual"
  | "audience"
  | "objections"
  | "needs"
  | "solution"
  | "closing"
  | "closeobjections";

export const PROFILE_KINDS: ProfileKind[] = [
  "actual",
  "audience",
  "objections",
  "needs",
  "solution",
  "closing",
  "closeobjections",
];

export const PROFILE_IMAGES: Record<ProfileKind, string> = {
  actual: PROFILE_IMAGE_DIR + "/actual.jpg",
  audience: PROFILE_IMAGE_DIR + "/audience.jpg",
  objections: PROFILE_IMAGE_DIR + "/objections.jpg",
  needs: PROFILE_IMAGE_DIR + "/needs.jpg",
  solution: PROFILE_IMAGE_DIR + "/solution.jpg",
  closing: PROFILE_IMAGE_DIR + "/closing.jpg",
  closeobjections: PROFILE_IMAGE_DIR + "/closeobjections.jpg",
};

const BOT = `@${BOT_USERNAME}`;

const BRIEF: Record<ProfileKind, { title: string; image: string; prompt: string }> = {
  actual: {
    title: "Почему этот канал актуален",
    image: PROFILE_IMAGES.actual,
    prompt:
      "Почему юридическая помощь в Telegram-канале актуальна сегодня: люди боятся обращаться в офисы, не понимают, куда идти, теряют деньги и сроки. Назови 3–4 типичные бытовые ситуации, когда человек тянет с вопросом и потом получает худший результат.",
  },
  audience: {
    title: "Для кого этот канал",
    image: PROFILE_IMAGES.audience,
    prompt:
      "Опиши целевую аудиторию канала: обычные люди без юридического образования, которым нужна консультация по договору, претензии, наследству, жилью, увольнению, ДТП, возврату денег; предприниматели и самозанятые; люди с иностранными документами. Назови, какие у них задачи и что они хотят получить.",
  },
  objections: {
    title: "Возражения",
    image: PROFILE_IMAGES.objections,
    prompt:
      "Разбери типичные возражения: «у меня нет денег на юриста», «я сам разберусь по интернету», «это только для Москвы», «юрист ничего не гарантирует», «мне проще в офис». По каждому — спокойный честный ответ без обещаний результата.",
  },
  needs: {
    title: "Потребности клиента",
    image: PROFILE_IMAGES.needs,
    prompt:
      "Опиши потребности клиента: понять свою ситуацию за один разговор, узнать, какие документы нужны, получить готовый документ или пошаговый план действий, не тратить деньги на лишнее, иметь юриста рядом без похода в офис.",
  },
  solution: {
    title: "Решение",
    image: PROFILE_IMAGES.solution,
    prompt:
      "Опиши решение: я разбираю вашу ситуацию по отраслям права, даю конкретный план действий со ссылками на закон и статью, готовлю документы и жалобы, веду дела до результата. Подчеркни, что сначала идёт бесплатная диагностика.",
  },
  closing: {
    title: "Как закрыть потребность",
    image: PROFILE_IMAGES.closing,
    prompt:
      "Опиши, как именно закрывается потребность: бесплатная диагностика ситуации в боте, подбор услуги под вашу отрасль и бюджет, письменный ответ с законом и статьёй, готовый документ или пошаговая инструкция, и что делать, если сомневаетесь.",
  },
  closeobjections: {
    title: "Как закрыть возражения",
    image: PROFILE_IMAGES.closeobjections,
    prompt:
      "Покажи, как снимаются типичные возражения: «у меня нет денег на юриста» — начинаем с бесплатной диагностики; «я сам разберусь по интернету» — даём понятный план и ссылки на закон; «это только для Москвы» — работаем по всей России и с иностранными документами; «юрист ничего не гарантирует» — честно: гарантируем качество работы, а не результат суда; «мне проще в офис» — дистанционно и дешевле. Спокойно, без агрессии и без обещаний выигрыша.",
  },
};

export function profilePosted(kind: ProfileKind): boolean {
  return !!kvGet(`profile:posted:${kind}`);
}

export function profilePending(): ProfileKind[] {
  return PROFILE_KINDS.filter((k) => !profilePosted(k));
}

export function profileList(): { kind: ProfileKind; title: string; note: string }[] {
  return PROFILE_KINDS.map((k) => ({
    kind: k,
    title: BRIEF[k].title,
    note: profilePosted(k) ? "✅ пост уже был" : "🆕 поста ещё не было",
  }));
}

export async function profilePostText(kind: ProfileKind): Promise<{ text: string; topic: string }> {
  const b = BRIEF[kind];
  const sys = [
    "Ты — Анна, практикующий юрист, ведёшь канал «Юридическая помощь | Анна».",
    "Пиши один пост на русском для Telegram, живым человеческим языком, без канцелярита и рекламных штампов.",
    b.prompt,
    "Пиши от первого лица, обращайся к читателю на «вы».",
    "Запрещено: выдумывать кейсы, отзывы, цифры, проценты, сроки суда, гарантии результата и обещания выиграть дело.",
    "Не выходи за 900 символов.",
    `В конце — призыв написать боту ${BOT} (можно один раз).`,
  ].join(" ");

  let text = "";
  try {
    const r = await generateFast(sys, `Тема поста: ${b.title}.`, 30000, 900);
    const raw = (r?.text || "").trim();
    text = /Free limit reached|get unlimited replies|enter\.pollinations/i.test(raw) ? "" : raw;
  } catch {
    text = "";
  }
  if (!text) text = `${b.title}\n\nНапишите боту ${BOT} — разберём вашу ситуацию.`;
  if (!text.includes(BOT_USERNAME)) text += `\n\nПодробнее и по вашей ситуации — бот ${BOT}.`;
  if (text.length > 3500) text = text.slice(0, 3490) + "…";
  return { text, topic: b.title };
}

export async function publishProfilePost(
  bot: Bot,
  kind: ProfileKind,
): Promise<{ id: number; topic: string }> {
  const { text, topic } = await profilePostText(kind);
  const file = BRIEF[kind].image;
  let id: number;
  try {
    const { caption, rest } = splitPost(text);
    id = await sendPhotoFile(CHANNEL_ID, file, caption);
    // Только остаток текста — без повтора.
    if (rest) await bot.api.sendMessage(CHANNEL_ID, rest);
  } catch (e) {
    console.log("PROFILE_PHOTO_FAIL", kind, String(e).slice(0, 300));
    const msg = await bot.api.sendMessage(CHANNEL_ID, text);
    id = msg.message_id;
  }
  kvSet(`profile:posted:${kind}`, "1");
  kvSet("channel:last_post_day", new Date().toISOString().slice(0, 10));
  return { id, topic };
}
