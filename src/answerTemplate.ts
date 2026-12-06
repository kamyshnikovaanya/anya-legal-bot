/**
 * Шаблон ответа юриста: полный (14 блоков) и короткий (10 блоков).
 *
 * Правила:
 * — порядок заголовков зафиксирован и не меняется;
 * — нормы указываются полностью: вид акта, полное наименование, дата, номер,
 *   статья + название статьи, часть/пункт/подпункт — если они есть;
 * — чего модель не знает наверняка — не выдумывается: «норма не проверена
 *   по официальному источнику» + ссылка на pravo.gov.ru/proxy/ips/;
 * — валидатор проверяет структуру и ссылки; при провале бот не отдаёт «сырой»
 *   текст, а пишет в служебный лог Анне и отвечает осторожно.
 */

export type AnswerKind = "full" | "short";

/** Полный ответ: 14 блоков в строгом порядке. */
export const FULL_BLOCKS: string[] = [
  "Уточнение вопроса и вводных",
  "Краткий вывод",
  "Правовая квалификация",
  "Применимые нормы",
  "Анализ фактов через нормы",
  "Варианты решения",
  "Риски и «подводные камни»",
  "Пошаговый алгоритм",
  "Перечень необходимых документов",
  "Процессуальные и иные сроки",
  "Судебная перспектива и практика",
  "Финансовая оценка",
  "Оговорки и границы ответственности",
  "Итоговый вывод и рекомендация",
];

/** Короткий ответ (по умолчанию в чате): 10 блоков. */
export const SHORT_BLOCKS: string[] = [
  "Краткий вывод",
  "Ситуация и вводные",
  "Применимые нормы",
  "Анализ",
  "Варианты действий",
  "Риски и сроки",
  "Пошаговый план",
  "Нужные документы",
  "Что уточнить",
  "Оговорка",
];

/** Обязательные блоки в обоих видах ответа. */
export const REQUIRED_EXTRA = ["Оговорка", "Что уточнить"];

/** Ссылка на официальный поиск нормативных актов. */
export const OFFICIAL_SOURCE = "https://pravo.gov.ru/proxy/ips/";

/** Полное официальное наименование акта с датой и номером. */
const ACT_RE = /(Федеральный закон|Кодекс Российской Федерации|Конституция Российской Федерации|Закон Российской Федерации|Закон РФ|Постановление Правительства Российской Федерации|Приказ)[^.\n]{0,220}?от\s+\d{2}\.\d{2}\.\d{4}\s+№\s*[\w\-–]+/;

/** Ссылка на статью: «статья 196, часть 1, пункт 1». */
const ARTICLE_RE = /статья\s+\d+(\.\d+)?/i;

/** Ссылка с частью, пунктом и подпунктом. */
const ARTICLE_FULL_RE = /статья\s+\d+[^.\n]{0,80}?(часть|ч\.)\s*\d+/i;

/** Гарантии результата — нельзя обещать исход. */
const GUARANTEE_RE = /(гарантиру|гарантируем|точно выигра|100\s?%|судизн?а?ет? присудит|присудит вам|выиграете|всегда выигра|юридически гарант)/i;

/** Формулировка о непроверенной норме. */
export const NOT_VERIFIED = "норма не проверена по официальному источнику";

/**
 * Инструкция модели: структура ответа.
 * Для иностранного клиента названия актов и статей даются на его языке,
 * русский оригинал — в скобках, нормы остаются РФ.
 */
export function templatePrompt(kind: AnswerKind = "short", lang = "ru"): string {
  const blocks = kind === "full" ? FULL_BLOCKS : SHORT_BLOCKS;
  const list = blocks.map((b, i) => `${i + 1}. ${b}`).join("\n");
  const extra =
    kind === "full"
      ? `После блоков обязательно добавь два коротких блока: «Что уточнить» (список вопросов, без которых полный разбор невозможен) и «Оговорка» (границы ответственности: результат зависит от фактов, документов и позиции другой стороны; гарантий результата нет).`
      : `Обязательно добавь блок «Что уточнить» (2–5 вопросов) и блок «Оговорка» (результат зависит от фактов, документов и позиции другой стороны; гарантий результата нет).`;
  const rules =
    lang === "ru"
      ? `• Каждый заголовок — отдельной строкой, с номером и двоеточием, в том же порядке. Заголовок не переименовывать.\n` +
        `• Каждый блок — не пустой: минимум 2–4 содержательных предложения.\n` +
        `• Норма указывается полностью: полное официальное наименование акта, дата, номер, статья и её название, часть, пункт, подпункт — если они есть. Формат: «название закона, дата и номер, статья N (название статьи) ч. N п. N подп. N».\n` +
        `• Если часть, пункт или подпункт не помнишь — их не называй.\n` +
        `• Если не уверен в реквизитах или содержании нормы — напиши «${NOT_VERIFIED}» и дай ссылку ${OFFICIAL_SOURCE}. Никогда не выдумывай номера статей, даты, суммы и судебную практику.\n` +
        `• Вариантов решения должно быть 2–3 (досудебный, переговорный, судебный, административный) — с плюсами, минусами, сроками, примерной стоимостью и вероятностью успеха, без гарантий.\n` +
        `• Не обещай результат: запрещены «гарантируем», «100%», «точно выиграете», «суд присудит» и подобные обещания.\n` +
        `• Не используй markdown-разметку и таблицы.`
      : `• Give each heading on its own line, with a number and a colon, in exactly this order. Do not rename headings.\n` +
        `• Every block must be non-empty: at least 2–4 substantive sentences.\n` +
        `• Cite each norm fully: full official title of the act, date, number, article and its title, part, point, subpoint — if any. Write act and article names in the client's language, with the Russian original in parentheses; the law applied is Russian law.\n` +
        `• Do not name a part, point or subpoint you cannot verify.\n` +
        `• If you are unsure of the requisites or the content of a norm — write "${NOT_VERIFIED}" and give ${OFFICIAL_SOURCE}. Never invent article numbers, dates, amounts or case law.\n` +
        `• Give 2–3 options (pre-trial, negotiation, litigation, administrative) with pros, cons, deadlines, approximate cost and chances — no guarantees.\n` +
        `• Never promise an outcome: no "we guarantee", "100%", "you will definitely win".\n` +
        `• No markdown, no tables.`;
  return `СТРУКТУРА ОТВЕТА (строго, порядок заголовков не менять):\n${list}\n\n${extra}\n\n${rules}`;
}

/** Заголовки, найденные в тексте ответа (в порядке появления). */
export function foundHeadings(text: string): string[] {
  const out: string[] = [];
  for (const line of String(text || "").split("\n")) {
    const l = line.trim().replace(/^[*_#\-\s\d.)\]]+/, "").replace(/[:.]+\s*$/, "").trim();
    if (l) out.push(l);
  }
  return out;
}

export type ValidationResult = {
  ok: boolean;
  kind: AnswerKind;
  /** Не хватает блоков. */
  missing: string[];
  /** Нарушен порядок блоков. */
  order: string[];
  /** Проблемы со ссылками на нормы. */
  citations: string[];
  /** Гарантии результата. */
  guarantees: string[];
};

/** Проверка ответа: структура, порядок, ссылки, отсутствие гарантий. */
export function validateAnswer(text: string, kind: AnswerKind = "short"): ValidationResult {
  const blocks = kind === "full" ? FULL_BLOCKS : SHORT_BLOCKS;
  const body = String(text || "");
  const heads = foundHeadings(body).map((h) => h.toLowerCase().replace(/ё/g, "е"));
  const missing: string[] = [];
  const order: string[] = [];

  // Заголовки ищем по вхождению в строке: заголовок может быть с номером.
  const positions: number[] = [];
  for (const b of blocks) {
    const needle = b.toLowerCase().replace(/ё/g, "е");
    const idx = heads.findIndex((h) => h.includes(needle) || needle.includes(h));
    if (idx < 0) {
      missing.push(b);
      continue;
    }
    positions.push(idx);
  }
  for (const x of REQUIRED_EXTRA) {
    const needle = x.toLowerCase();
    if (!heads.some((h) => h.includes(needle))) missing.push(x);
  }
  for (let i = 1; i < positions.length; i++) {
    if (positions[i] <= positions[i - 1]) order.push(blocks[i]);
  }

  // Ссылки на нормы: у каждой строки со словом «статья» должно быть полное
  // наименование акта; иначе — «норма не проверена».
  const citations: string[] = [];
  const lines = body.split("\n");
  const seenArts = new Set<string>();
  for (const l of lines) {
    const m = l.match(/статья\s+(\d+(?:\.\d+)?)/gi);
    if (!m) continue;
    for (const a of m) seenArts.add(a.toLowerCase());
    if (!ACT_RE.test(l)) citations.push(l.trim().slice(0, 160));
  }
  if (seenArts.size && !ACT_RE.test(body)) citations.push("нет полного наименования акта");

  const guarantees: string[] = [];
  const gm = body.match(GUARANTEE_RE);
  if (gm) guarantees.push(gm[0]);

  return {
    ok: !missing.length && !order.length && !citations.length && !guarantees.length,
    kind,
    missing,
    order,
    citations,
    guarantees,
  };
}

/**
 * Осторожный ответ без выдуманных номеров — когда модель ответила
 * не по шаблону или сослалась на непроверенные нормы.
 */
export function cautiousAnswer(topic: string, kind: AnswerKind = "short", lang = "ru"): string {
  const blocks = kind === "full" ? FULL_BLOCKS : SHORT_BLOCKS;
  const lines: string[] = [];
  for (const b of blocks) {
    lines.push(`**${b}:**`);
    if (b === "Краткий вывод") {
      lines.push(
        lang === "ru"
          ? "По вашему обращению нужен разбор по нормам. Часть выводов зависит от документов и обстоятельств, поэтому ниже — общая правовая рамка, без выдуманных реквизитов."
          : "Your request needs a review under the applicable norms. Some conclusions depend on the documents and the facts, so below is the general legal framework without invented requisites.",
      );
    } else if (b === "Применимые нормы") {
      lines.push(
        lang === "ru"
          ? `Точные реквизиты норм по теме «${topic}» я не могу подтвердить по официальному источнику: ${NOT_VERIFIED}. Проверьте действующую редакцию: ${OFFICIAL_SOURCE}`
          : `I cannot confirm the exact requisites of the norms on "${topic}" from the official source: ${NOT_VERIFIED}. Check the current wording: ${OFFICIAL_SOURCE}`,
      );
    } else if (b === "Что уточнить") {
      lines.push(
        lang === "ru"
          ? "1) Что произошло и в какой последовательности.\n2) Какие документы есть на руках.\n3) Какие сроки уже прошли.\n4) Какой результат для вас важен."
          : "1) What happened and in which order.\n2) Which documents you have.\n3) Which deadlines have already passed.\n4) What outcome matters to you.",
      );
    } else if (b === "Оговорка" || b === "Оговорки и границы ответственности") {
      lines.push(
        lang === "ru"
          ? "Юридическая помощь не гарантирует решение спора: результат зависит от фактов, документов и позиции другой стороны. Гарантий результата нет."
          : "Legal assistance does not guarantee the outcome: the result depends on the facts, the documents and the other party's position. No outcome is guaranteed.",
      );
    } else {
      lines.push(
        lang === "ru"
          ? "Раздел заполняется после уточнения вводных: напишите детали — и я распишу его по нормам со ссылками на официальный источник."
          : "This section is filled in once the details are clarified: describe the situation and I will write it out with references to the official source.",
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
