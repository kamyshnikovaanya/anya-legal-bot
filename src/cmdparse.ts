/**
 * Разбор команд Анны: понимаем и «сделай пост про аренду», и «аренда — сделай пост».
 *
 * Важно: в JS `\b` не работает с кириллицей (это ASCII-граница), поэтому
 * вместо `\b` используем `(?![а-яёa-z])` — иначе «да» и «сделай пост» не распознавались.
 */

const POST_VERB = "(?:сделай|создай|напиши|опубликуй|запости|подготовь|сгенерируй)";
const POLL_VERB = "(?:сделай|создай|опубликуй|давай|запусти|проведи)";
const NOUN = "(?:пост|заметку|публикацию)";
const POLL_NOUN = "(?:опрос|голосование)";
const NOT_TOPIC = /^(по отрасли|о канале|новый|нет|да|не|другой|другую|а|ну|ок|хорошо|ладно|не надо)[,.!?\s]*$/i;

function clean(t: string): string {
  return t
    .trim()
    .replace(/^[«"'\s]+|[»"'\s]+$/g, "")
    .replace(/^(про|об|о|на тему|насчёт|насчет)\s+/i, "")
    .replace(/[.,;:!?—–\-\s]+$/, "")
    .trim();
}

function valid(t: string): string | null {
  const v = clean(t);
  if (v.length < 3) return null;
  if (NOT_TOPIC.test(v)) return null;
  return v.slice(0, 90);
}

/** Тема поста из команды: сначала «глагол → пост → тема», потом «тема → глагол → пост». */
export function postTopicFrom(text: string): string | null {
  const t = (text || "").trim();
  const forward = t.match(
    new RegExp(`${POST_VERB}\\s+(?:мне\\s+)?${NOUN}\\s*(?:про|о|об|на тему|на|:)?\\s*(.+)`, "i"),
  );
  if (forward) {
    const v = valid(forward[1]);
    if (v) return v;
  }
  const backward = t.match(
    new RegExp(
      `^(?:тема\\s*[:—–-]?\\s*)?(.{3,120}?)\\s*[:—–-]?\\s*${POST_VERB}\\s+(?:мне\\s+)?${NOUN}(?![а-яёa-z])`,
      "i",
    ),
  );
  if (backward) return valid(backward[1]);
  return null;
}

/** Тема опроса из команды, в обоих порядках слов. */
export function pollTopicFrom(text: string): string | null {
  const t = (text || "").trim();
  const forward = t.match(
    new RegExp(`${POLL_VERB}\\s+(?:мне\\s+)?${POLL_NOUN}\\s*(?:про|о|об|на тему|на|:)?\\s*(.+)`, "i"),
  );
  if (forward) {
    const v = valid(forward[1]);
    if (v) return v;
  }
  const backward = t.match(
    new RegExp(
      `^(?:тема\\s*[:—–-]?\\s*)?(.{3,120}?)\\s*[:—–-]?\\s*${POLL_VERB}\\s+(?:мне\\s+)?${POLL_NOUN}(?![а-яёa-z])`,
      "i",
    ),
  );
  if (backward) return valid(backward[1]);
  return null;
}

/** Это команда «сделай пост» без темы — тему придумываем сами. */
export function isBarePostCommand(text: string): boolean {
  const t = (text || "").trim();
  // «Голый» пост — только когда после слова «пост» ничего нет:
  // «сделай пост» да, «сделай пост про аренду» нет (это тема, её разбирает postTopicFrom).
  return new RegExp(
    `^(?:сделай|создай|напиши|опубликуй|запости|давай|подготовь|сгенерируй)\\s+(?:мне\\s+)?${NOUN}\\s*[.!?]*\\s*$`,
    "i",
  ).test(t);
}

/** Это команда «сделай опрос» без темы. */
export function isBarePollCommand(text: string): boolean {
  const t = (text || "").trim();
  return new RegExp(
    `^(?:сделай|создай|опубликуй|давай|запусти|проведи)\\s+(?:мне\\s+)?${POLL_NOUN}\\s*[.!?]*\\s*$`,
    "i",
  ).test(t);
}

/** Короткое «да / публикуй» и «нет / другая тема». */
export function isYes(text: string): boolean {
  return /^(да|давай|ок|окей|хорошо|публикуй|опубликуй|опубликовать|публикуем|печатай|поехали|согласна|верно|yes)(?![а-яёa-z])/.test(
    (text || "").toLowerCase().trim(),
  );
}

export function isNo(text: string): boolean {
  return /^(нет|не|другая|другую|другой|другое|ещё|еще|иначе|поменяй|смени|next)(?![а-яёa-z])/.test(
    (text || "").toLowerCase().trim(),
  );
}
