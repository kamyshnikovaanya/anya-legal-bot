export const MAX_MESSAGE_LENGTH = 3500;

/**
 * Делит длинный текст на сообщения не длиннее limit символов.
 * Приоритет: пустая строка → перенос строки → пробел → жёсткий разрез.
 */
export function splitText(text: string, limit: number = MAX_MESSAGE_LENGTH): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];

  const parts: string[] = [];
  let rest = clean;

  while (rest.length > limit) {
    let cut = -1;
    const window = rest.slice(0, limit + 1);
    const para = window.lastIndexOf("\n\n");
    if (para > limit * 0.4) cut = para;
    if (cut < 0) {
      const nl = window.lastIndexOf("\n");
      if (nl > limit * 0.4) cut = nl;
    }
    if (cut < 0) {
      const sp = window.lastIndexOf(" ");
      if (sp > limit * 0.4) cut = sp;
    }
    if (cut < 0) cut = limit;

    const chunk = rest.slice(0, cut).trim();
    parts.push(chunk);
    rest = rest.slice(cut).trim();
  }
  if (rest.trim()) parts.push(rest.trim());
  return parts;
}
