/** Фразы, которые запрещены правилами: обещания дохода, гарантии, скидки, рассрочка, кредит. */
export const FORBIDDEN_PATTERNS: RegExp[] = [
  /гарантированн\w*\s+(доход|заработок|результат)/gi,
  /гарантиру\w*\s+(доход|заработок)/gi,
  /обеща\w*\s+(доход|заработок)/gi,
  /доход\s+(от|в)\s+[\d\s]*(руб|₽|тыс)/gi,
  /заработок\s+(от|в)\s+[\d\s]*(руб|₽|тыс)/gi,
  /[\d\s]*(руб|₽|тыс\.?)\s+в\s+(месяц|день|неделю)/gi,
  /пассивн\w*\s+доход/gi,
  /окупится\s+за\s+\d+/gi,
  /рассрочк/gi,
  /кредит/gi,
  /скидк/gi,
];

export function findForbidden(text: string): string[] {
  const found: string[] = [];
  for (const re of FORBIDDEN_PATTERNS) {
    const m = text.match(new RegExp(re.source, re.flags));
    if (m) found.push(...m);
  }
  return found;
}

export function hasForbidden(text: string): boolean {
  return findForbidden(text).length > 0;
}

/** Убирает/заменяет запрещённые формулировки. */
export function sanitize(text: string): string {
  let out = text;
  for (const re of FORBIDDEN_PATTERNS) {
    out = out.replace(new RegExp(re.source, re.flags), "—");
  }
  return out;
}
