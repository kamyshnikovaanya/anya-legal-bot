/**
 * Чистые помощники для входящих сообщений: ответы на неподдерживаемые типы,
 * разбор подписи и определение «выписки».
 */

/** Ответы на типы сообщений, которые бот не умеет обрабатывать по существу. */
export const UNSUPPORTED_REPLIES: Record<string, string> = {
  sticker: "Стикер получила 🙂 Расскажите текстом, что нужно сделать — и я возьмусь.",
  location: "Ссылку на геолокацию вижу. Опишите текстом задачу — так я быстрее пойму, что нужно.",
  contact: "Контакт получил. Опишите текстом, что нужно сделать.",
  video: "Видео получила. Пока не могу разобрать его содержание — опишите задачу текстом или пришлите скрин.",
  animation: "Анимацию получила. Опишите задачу текстом — и я возьмусь.",
  unknown: "Сообщение получила, но не поняла формат. Напишите, пожалуйста, задачу обычным текстом.",
};

/** Текст ответа для типа сообщения. */
export function replyForKind(kind: string): string {
  return UNSUPPORTED_REPLIES[kind] || UNSUPPORTED_REPLIES.unknown;
}

/** Определяет тип входящего сообщения по ключам объекта message. */
export function detectKind(message: Record<string, unknown> | null | undefined): string {
  if (!message) return "unknown";
  if (typeof message.text === "string") return "text";
  if (message.voice) return "voice";
  if (message.video_note) return "video_note";
  if (message.audio) return "audio";
  if (message.animation) return "animation";
  if (message.video) return "video";
  if (message.photo) return "photo";
  if (message.document) return "document";
  if (message.sticker) return "sticker";
  if (message.location) return "location";
  if (message.contact) return "contact";
  return "unknown";
}

/** Расширение файла в нижнем регистре. */
export function fileExt(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

/**
 * Похож ли файл на банковскую выписку (только для режима администратора).
 * Возвращает true для типовых расширений выгрузок.
 */
export function looksLikeStatement(name: string): boolean {
  const ext = fileExt(name);
  return ["pdf", "csv", "txt", "xlsx", "xls"].includes(ext);
}

/** Есть ли в тексте признаки выписки (дата операции + сумма). */
export function textLooksLikeStatement(text: string): boolean {
  if (!text) return false;
  const hasDate = /\b\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}\b/.test(text) || /\d{4}-\d{2}-\d{2}/.test(text);
  const hasAmount = /\d[\d\s]*(?:[.,]\d{1,2})?\s*(?:₽|руб|rub|р\.)/i.test(text);
  return hasDate && hasAmount;
}

/** Собирает текст запроса из подписи и распознанного содержимого. */
export function buildRequestText(caption: string | undefined, recognized: string): string {
  const cap = (caption || "").trim();
  const rec = (recognized || "").trim();
  if (cap && rec) return `${cap}\n\n[Из медиа]: ${rec}`;
  if (cap) return cap;
  return rec;
}

/** Ограничивает длину текста для брифа. */
export function clipForBrief(text: string, limit = 3000): string {
  const t = (text || "").trim();
  return t.length <= limit ? t : t.slice(0, limit) + "…";
}

/** Тексты-подсказки, когда распознать не удалось. */
export const RECOGNIZE_FAILED = "Не смогла распознать голос. Напишите, пожалуйста, текстом или пришлите скрин — и я продолжу.";
export const IMAGE_FAILED = "Не смогла разобрать изображение. Опишите задачу текстом или пришлите скрин — продолжу.";
