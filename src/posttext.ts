/**
 * Приведение текстов постов к «живому» виду:
 * — убираем markdown-заглушки (**жирный**), лишние звёздочки и хвосты обрыва;
 * — отсекаем недописанное предложение (текст должен заканчиваться точкой);
 * — выкидываем обещания, которые противоречат политике бота
 *   (представление в суде, гарантии результата, выдуманные кейсы).
 */

const FORBIDDEN_CLAIMS: RegExp[] = [
  /представляю вас в[^.]*\bсуд\b[^.]*\./gi,
  /представляю вас в суде[^.]*\./gi,
  /окажу поддержку в суде[^.]*\./gi,
  /поддержк[ауи] в судебном процессе[^.]*\./gi,
  /вместе добь[её]мся[^.]*\./gi,
  /добьёмся восстановления[^.]*\./gi,
  /добьемся восстановления[^.]*\./gi,
  /работаю в суде\b[^.]*\./gi,
  /в судебном процессе я[^.]*\./gi,
  /гарантирую (получение )?результат[^.]*\./gi,
  /гарантирую выигрыш[^.]*\./gi,
  /100\s*% ?(процентов)? успех[^.]*\./gi,
  /мы выиграли[^.]*\./gi,
  /по нашим кейсам[^.]*\./gi,
  /десятки довольных клиентов[^.]*\./gi,
];

const ENDINGS = [".", "!", "?", "…", "»", "\"", ")", "₽"];

/** Убирает запрещённые обещания. */
export function stripClaims(text: string): string {
  let out = text;
  for (const re of FORBIDDEN_CLAIMS) out = out.replace(re, "");
  return out.replace(/\n{3,}/g, "\n\n");
}

/** Убирает markdown-мусор и лишние пробелы. */
export function cleanMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Отрезает недописанный хвост, чтобы текст заканчивался целой фразой. */
export function trimToSentence(text: string, max = 100000): string {
  let t = text.trim();
  if (t.length > max) {
    t = t.slice(0, max);
    const cut = t.lastIndexOf("\n");
    if (cut > max * 0.5) t = t.slice(0, cut);
  }
  t = t.trimEnd();
  if (!t) return t;
  const last = t[t.length - 1];
  if (!ENDINGS.includes(last) && !/[а-яёa-z0-9»)]/i.test(last)) return t;
  if (ENDINGS.includes(last)) return t;
  // последний символ — буква/цифра: ищем конец последней фразы
  const idx = Math.max(
    t.lastIndexOf(". "),
    t.lastIndexOf("! "),
    t.lastIndexOf("? "),
    t.lastIndexOf(".\n"),
    t.lastIndexOf("!\n"),
    t.lastIndexOf("?\n")
  );
  if (idx > 0) return t.slice(0, idx + 1).trim();
  const dot = t.lastIndexOf(".");
  if (dot > 40) return t.slice(0, dot + 1).trim();
  return t;
}

/**
 * Убирает «мысли модели» из начала текста.
 *
 * Некоторые модели (gpt-oss с reasoning) начинают ответ служебными
 * рассуждениями на английском («We need to…», «Let me check…»). Клиенту
 * это видеть нельзя: убираем ведущие абзацы, где почти нет кириллицы.
 */
export function stripMetaReasoning(text: string): string {
  let t = (text || "").trim();
  if (!t) return t;
  const paras = t.split(/\n{2,}/);
  let i = 0;
  while (i < paras.length) {
    const p = paras[i];
    const cyr = (p.match(/[а-яёА-ЯЁ]/g) || []).length;
    const lat = (p.match(/[a-zA-Z]/g) || []).length;
    const isMeta =
      /^(we need|we must|let's|the user|user asks|need to|ok,|okay,|first,|now,|note:|thinking|reasoning)/i.test(
        p.trim(),
      ) || (lat > 20 && cyr < lat / 3);
    if (!isMeta) break;
    i += 1;
  }
  if (i === 0) return t;
  return paras.slice(i).join("\n\n").trim() || t;
}

/** Полная очистка текста поста. */
export function sanitizePost(text: string): string {
  return trimToSentence(cleanMarkdown(stripClaims(stripMetaReasoning(text))));
}

/** Короткая подпись под фото: первые целые предложения. */
export function photoCaption(text: string, max = 1024): string {
  let t = cleanMarkdown(text);
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const idx = Math.max(head.lastIndexOf(". "), head.lastIndexOf("!\n"), head.lastIndexOf(".\n"), head.lastIndexOf("? "));
  if (idx > 200) return head.slice(0, idx + 1).trim();
  const dot = head.lastIndexOf(".");
  if (dot > 200) return head.slice(0, dot + 1).trim();
  return head.trim() + "…";
}

/**
 * Делит текст поста на подпись под картинкой и продолжение.
 * Продолжение содержит ТОЛЬКО остаток текста — без повтора начала,
 * чтобы один и тот же текст не приходил дважды.
 */
export function splitPost(text: string, max = 1000): { caption: string; rest: string } {
  const t = cleanMarkdown(text).trim();
  if (t.length <= max) return { caption: t, rest: "" };
  const head = t.slice(0, max);
  let idx = Math.max(head.lastIndexOf(". "), head.lastIndexOf("!\n"), head.lastIndexOf(".\n"), head.lastIndexOf("? "), head.lastIndexOf("\n"));
  if (idx < 200) idx = Math.max(head.lastIndexOf("."), head.lastIndexOf("\n"));
  const cut = idx > 100 ? idx + 1 : max;
  return { caption: t.slice(0, cut).trim(), rest: t.slice(cut).trim() };
}
