/**
 * Проверенная база норм.
 *
 * Бот не имеет права ссылаться на статью, которой нет в этой базе. База
 * пополняется только вручную, после сверки с официальным текстом
 * (base.garant.ru, pravo.gov.ru, consultant.ru). Каждая запись содержит
 * точное название акта, дату, номер, статью (при необходимости — часть и
 * пункт) и краткое содержание нормы.
 *
 * Файл базы: $DATA_DIR/lawbase.json (или /app/assets/lawbase.json).
 */
import { readFileSync, existsSync } from "node:fs";

export type Norm = {
  act: string;
  short: string;
  date: string;
  num: string;
  article: string;
  /** Часть КОДЕКСА (ГК РФ ч.1, НК РФ ч.1) — как в реестре актов. */
  part?: string;
  /** Часть СТАТЬИ (ст. 207, ч. 1) — проверена по официальному тексту. */
  apart?: string;
  /** Пункт статьи (ст. 207, п. 2). */
  point?: string;
  /** Подпункт статьи (ст. 207, п. 2, подп. 3). */
  subpoint?: string;
  text: string;
  heading?: string;
  aliases?: string[];
  /** Рабочая ссылка на официальный/открытый текст нормы (pravo.gov.ru, ГАРАНТ, КонсультантПлюс). */
  url?: string;
};

const DATA_DIR = process.env.DATA_DIR || "/data";

function paths(): string[] {
  return [
    `${DATA_DIR}/lawbase.json`,
    "/app/assets/lawbase.json",
    `${process.cwd()}/assets/lawbase.json`,
    `${process.cwd()}/../assets/lawbase.json`,
  ];
}

let cache: Norm[] | null = null;

export function loadLawbase(): Norm[] {
  if (cache) return cache;
  for (const p of paths()) {
    try {
      if (!existsSync(p)) continue;
      const arr = JSON.parse(readFileSync(p, "utf8"));
      if (Array.isArray(arr) && arr.length) {
        cache = arr as Norm[];
        return cache;
      }
    } catch {
      /* пробуем следующий путь */
    }
  }
  cache = [];
  return cache;
}

/** Ключ сверки: сокращённое название акта + номер статьи (или пункта). */
export function normKey(short: string, article: string): string {
  return `${short.toUpperCase().replace(/\s+/g, " ").trim()}|${article.replace(/\s+/g, "")}`;
}

/* ------------------------------------------------------------------ */
/* Реестр актов: строится из самой базы, чтобы подсказки и проверка     */
/* использовали одни и те же реквизиты.                                */
/* ------------------------------------------------------------------ */

/** Один вариант акта: конкретная часть кодекса со своими реквизитами. */
export type ActVariant = {
  act: string;
  short: string;
  date: string;
  num: string;
  part: string;
  hasArticles: boolean;
  hasPoints: boolean;
};

export type ActGroup = {
  short: string;
  /** варианты акта (у кодексов — по частям) */
  variants: ActVariant[];
  /** общие синонимы: название без реквизитов, сокращения */
  loose: string[];
  /** точные формы: название с датой и номером, с указанием части */
  strict: { text: string; variant: ActVariant }[];
};

let registry: ActGroup[] | null = null;

const PART_WORDS: Record<string, string> = {
  "1": "первая",
  "2": "вторая",
  "3": "третья",
  "4": "четвертая",
};

function nameOf(act: string): string {
  return act
    .replace(/ от \d\d\.\d\d\.\d{4}( № [^,«»]*)?/u, "")
    .replace(/ \(часть (первая|вторая|третья|четвертая)\)/u, "")
    .trim();
}

/** Падежные формы названия акта: «Трудового кодекса РФ», «Налоговым кодексом РФ». */
export function declensions(name: string): string[] {
  const out = new Set<string>();
  const tail = " Российской Федерации";
  const adjForms = ["", "ого", "ому", "ым", "ом"];
  const nounForms = ["", "а", "у", "ом", "е", "и"];
  for (const a of adjForms) {
    for (const n of nounForms) {
      let s = name;
      if (a) s = s.replace(/([\p{L}]+?)(ой|ий)(?= кодекс)/u, `$1${a}`);
      if (n) s = s.replace(/кодекс(?!а)/u, `кодекс${n}`);
      out.add(s);
      out.add(s.replace(tail, " РФ"));
    }
  }
  return [...out].filter((s) => s.length >= 6);
}

function buildRegistry(base: Norm[]): ActGroup[] {
  const byShort = new Map<string, ActGroup>();
  const variants = new Map<string, ActVariant>();
  for (const n of base) {
    const key = `${n.act}`;
    let v = variants.get(key);
    if (!v) {
      v = {
        act: n.act,
        short: n.short,
        date: n.date,
        num: n.num,
        part: n.part || "",
        hasArticles: false,
        hasPoints: false,
      };
      variants.set(key, v);
    }
    if (n.article) v.hasArticles = true;
    if (n.point) v.hasPoints = true;
  }
  for (const v of variants.values()) {
    let g = byShort.get(v.short);
    if (!g) {
      g = { short: v.short, variants: [], loose: [], strict: [] };
      byShort.set(v.short, g);
    }
    g.variants.push(v);
  }
  for (const g of byShort.values()) {
    const loose = new Set<string>();
    const strict = new Map<string, ActVariant>();
    for (const v of g.variants) {
      const nm = nameOf(v.act);
      for (const a of base.filter((n) => n.act === v.act).flatMap((n) => n.aliases || [])) {
        loose.add(a);
      }
      loose.add(nm);
      loose.add(nm.replace(" Российской Федерации", " РФ"));
      loose.add(g.short);
      // падежные формы названия: «Трудового кодекса РФ», «Налоговым кодексом РФ»
      for (const d of declensions(nm)) loose.add(d);
      if (v.part) {
        const word = PART_WORDS[v.part] || v.part;
        strict.set(`${nm} (часть ${word})`, v);
        strict.set(`${g.short} (часть ${word})`, v);
      }
      strict.set(v.act, v);
      if (v.date && v.num) strict.set(`от ${v.date} № ${v.num}`, v);
    }
    g.loose = [...loose].filter((s) => s.length >= 3).sort((a, b) => b.length - a.length);
    g.strict = [...strict.entries()]
      .filter(([s]) => s.length >= 5)
      .sort((a, b) => b[0].length - a[0].length)
      .map(([s, v]) => ({ text: s, variant: v }));
  }
  return [...byShort.values()];
}

export function actRegistry(): ActGroup[] {
  if (!registry) registry = buildRegistry(loadLawbase());
  return registry;
}

/* ------------------------------------------------------------------ */
/* Разбор ссылок                                                       */
/* ------------------------------------------------------------------ */

export type FoundCite = {
  act: string;
  actName: string;
  /** Точное название акта (с частью), если оно было указано в тексте. */
  actExact: string;
  article: string;
  point?: string;
  part?: string;
  /** Часть статьи, если она названа рядом со статьёй. */
  apart?: string;
  raw: string;
};

type AliasHit = { group: ActGroup; variant: ActVariant | null; start: number; end: number };

/** Приводит текст к сравнимому виду: тире и пробелы разных юникодов — в обычные. */
export function normalizeText(text: string): string {
  return text
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb]/g, '"');
}

function findAliasHits(text: string): AliasHit[] {
  const low = normalizeText(text).toLowerCase();
  const hits: AliasHit[] = [];
  for (const g of actRegistry()) {
    const push = (alias: string, variant: ActVariant | null) => {
      const needle = normalizeText(alias).toLowerCase();
      let idx = low.indexOf(needle);
      while (idx !== -1) {
        hits.push({ group: g, variant, start: idx, end: idx + alias.length });
        idx = low.indexOf(needle, idx + 1);
      }
    };
    for (const a of g.strict) {
      push(a.text, a.variant);
    }
    for (const a of g.loose) push(a, null);
  }
  hits.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: AliasHit[] = [];
  for (const h of hits) {
    const clash = kept.find(
      (k) => !(k.start === h.start && k.end === h.end) && h.start < k.end && k.start < h.end,
    );
    if (clash) continue;
    kept.push(h);
  }
  kept.sort((a, b) => a.start - b.start);
  return kept;
}

type Mention = {
  kind: "article" | "point";
  num: string;
  start: number;
  end: number;
};

function findMentions(text: string): Mention[] {
  const out: Mention[] = [];
  const artRe = /(?:ст|статья|статьи|статье|статью|статьёй)\.?\s*(\d+(?:\.\d+)?)(?:\s*[–—-]\s*(\d+(?:\.\d+)?))?/giu;
  let m: RegExpExecArray | null;
  while ((m = artRe.exec(text))) {
    out.push({ kind: "article", num: m[1], start: m.index, end: artRe.lastIndex });
    if (m[2]) out.push({ kind: "article", num: m[2], start: m.index, end: artRe.lastIndex });
  }
  const ptRe = /(?:п|пункт|пункта|пункте|подпункт)\.?\s*(\d+(?:\.\d+)?)/giu;
  while ((m = ptRe.exec(text))) {
    out.push({ kind: "point", num: m[1], start: m.index, end: ptRe.lastIndex });
  }
  return out;
}

/**
 * Достаёт из текста ссылки вида «Трудовой кодекс Российской Федерации от
 * 30.12.2001 № 197-ФЗ, ст. 178», «Федеральный закон от 21.12.2013 № 353-ФЗ,
 * ст. 5, ст. 6», «Правила дорожного движения, п. 2.1», а также обратный
 * порядок «ст. 178 Трудового кодекса РФ».
 */
export function extractCitations(text: string): FoundCite[] {
  const out: FoundCite[] = [];
  const hits = findAliasHits(text);
  const mentions = findMentions(text);
  if (!hits.length) return out;
  for (const mn of mentions) {
    // ближайшее название акта: до или после упоминания, на близком расстоянии
    let best: AliasHit | null = null;
    let bestDist = Infinity;
    for (const h of hits) {
      const dist = mn.start >= h.end ? mn.start - h.end : h.start >= mn.end ? h.start - mn.end : 0;
      if (dist > 120) continue;
      if (dist < bestDist) {
        best = h;
        bestDist = dist;
      }
    }
    if (!best) continue;
    const h = best;
    const head = text.slice(h.start, h.end);
    const actName = h.variant ? h.variant.act : h.group.variants[0].act;
    let part = h.variant?.part || "";
    if (!part) {
      const near = text.slice(Math.max(0, mn.start - 60), mn.end + 20);
      const ch = near.match(/ч\.?\s*(\d+)/u);
      if (ch) part = ch[1];
    }
    const actExact = h.variant?.act || "";
    if (mn.kind === "article") {
      out.push({ act: h.group.short, actName, actExact, article: mn.num, part, raw: `${head} … ст. ${mn.num}` });
    } else {
      out.push({ act: h.group.short, actName, actExact, article: "", point: mn.num, raw: `${head} … п. ${mn.num}` });
    }
  }
  return out;
}

/**
 * Блок «Правовое обоснование» в ответе: дубли норм считаем именно в нём.
 * Повторное упоминание статьи в плане действий или в перечне документов —
 * это не дубль нормы, а нормальная ссылка на шаг.
 */
export function basisBlock(text: string): string {
  const start = text.search(/правовое\s+обоснован|правова\s+основн|legal\s+basis|правові\s+підстав/i);
  if (start === -1) return text;
  const rest = text.slice(start);
  const end = rest.search(/\n\s*\n\s*(пошагов|пошагово|крок|step|plan|план\s+действ)/i);
  return end === -1 ? rest : rest.slice(0, end);
}

/** Одинаковые нормы, повторённые в ответе (act+article+part), — дефект ответа. */
export function duplicateCitations(text: string): FoundCite[] {
  const cites = extractCitations(basisBlock(text));
  const seen = new Map<string, FoundCite>();
  const dups: FoundCite[] = [];
  for (const c of cites) {
    const key = `${c.act}|${c.article}|${c.point || ""}|${c.part || ""}`;
    if (seen.has(key)) {
      if (!dups.find((d) => `${d.act}|${d.article}|${d.point || ""}|${d.part || ""}` === key)) dups.push(c);
    } else seen.set(key, c);
  }
  return dups;
}

/** Проверяет одну ссылку по базе. */
function checkCite(c: FoundCite, base: Norm[]): boolean {
  const cands = base.filter(
    (n) =>
      n.short === c.act &&
      // Если в тексте акт назван точно (с частью/реквизитами) — статья должна быть в ЭТОЙ части.
      (!c.actExact || n.act === c.actExact) &&
      (c.article ? n.article === c.article : !!c.point && n.point === c.point),
  );
  if (!cands.length) return false;
  return cands.some((n) => {
    // «часть» в тексте может означать часть КОДЕКСА (n.part) или часть СТАТЬИ (n.apart).
    // Совпадение по любому из них — норма корректна; расхождение по обоим — неверно.
    if (c.part && n.part && n.apart && c.part !== n.part && c.part !== n.apart) return false;
    if (c.part && !n.part && n.apart && c.part !== n.apart) return false;
    if (c.part && n.part && !n.apart && c.part !== n.part) return false;
    return true;
  });
}

/**
 * Реквизиты актов, которые бот имеет право называть: из базы.
 * Модель иногда выдумывает «Федеральный закон от 28.07.1998 № 149-ФЗ» —
 * такой номер не найти в реестре актов, поэтому ловим такие ссылки отдельно.
 */
function knownRequisites(): Set<string> {
  const set = new Set<string>();
  for (const v of actRegistry().flatMap((g) => g.variants)) {
    if (v.date && v.num) {
      const num = v.num.replace(/\s+/g, "");
      set.add(`${v.date}|${num}`);
      set.add(num);
      // «2300-1» -> «2300-1» и «2300-1-ФЗ» не существует; для «146-ФЗ» ок.
      if (num && !/ФЗ$/.test(num)) set.add(`${num}`);
    }
  }
  return set;
}

// Номер акта: «146-ФЗ», «2300-1», «1090», «22».
const NUM_TOKEN = "[\\d.]+(?:-[\\d.]+)?(?:-ФЗ|-КоАП|-УК)?";
const REQ_RE = new RegExp(`от\\s*(\\d{2}\\.\\d{2}\\.\\d{4})\\s*№\\s*(${NUM_TOKEN})`, "gu");
const NUM_RE = new RegExp(`№\\s*(${NUM_TOKEN})`, "gu");

/**
 * Реквизиты актов, упомянутых в тексте, которых нет в базе.
 * Например: «Федеральный закон от 22.12.2004 № 122-ФЗ "Налоговый кодекс"».
 */
export function inventedActs(text: string): string[] {
  const known = knownRequisites();
  const out = new Set<string>();
  const t = normalizeText(text);
  let m: RegExpExecArray | null;
  const re1 = new RegExp(REQ_RE.source, "gu");
  while ((m = re1.exec(t))) {
    const key = `${m[1]}|${m[2].replace(/\s+/g, "")}`;
    if (!known.has(key)) out.add(`от ${m[1]} № ${m[2]}`);
  }
  const re2 = new RegExp(NUM_RE.source, "gu");
  while ((m = re2.exec(t))) {
    const num = m[1].replace(/\s+/g, "");
    if (!known.has(num)) out.add(`№ ${m[1]}`);
  }
  return [...out];
}


/**
 * Номера актов, которые есть в базе, и статьи к каждому из них.
 * Используется, чтобы вычистить не только выдуманные номера, но и реквизиты
 * КАКУЮ-ЛИБО статьи этого акта, которой в базе нет.
 */
function verifiedArticles(): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  for (const n of loadLawbase()) {
    if (!n.num) continue;
    const num = n.num.replace(/\s+/g, "");
    if (!m.has(num)) m.set(num, new Set());
    if (n.article) m.get(num)!.add(n.article);
  }
  return m;
}

/**
 * Убирает из текста фрагменты с несуществующими реквизитами актов
 * (например «от 28.07.1998 № 149-ФЗ»). Такие ссылки нельзя оставлять клиенту.
 */
export function stripInventedActs(text: string): string {
  // Проверка идёт по нормализованному тексту: дефисы U+2011/U+2013/U+2212 и
  // неразрывные пробелы приведены к обычным, иначе «№ 214‑ФЗ» не находится.
  const norm = normalizeText(text);
  const inv = inventedActs(norm);
  const arts = verifiedArticles();
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ART_RE = /(?:ст\.?|стать(?:я|и|ю|е|ёй|ями))\s*(\d+(?:\.\d+)?)/gi;

  /** Все номера актов, упомянутые в тексте, с позициями. */
  const numRe = /№\s*([\d.]+[^\s,;)]*)/g;
  const mentioned: { num: string; index: number; len: number }[] = [];
  let nm: RegExpExecArray | null;
  numRe.lastIndex = 0;
  while ((nm = numRe.exec(norm))) {
    mentioned.push({ num: nm[1].replace(/\s+/g, ""), index: nm.index, len: nm[0].length });
  }

  const drop: { from: number; to: number }[] = [];
  for (const m of mentioned) {
    const set = arts.get(m.num);
    // Акт, которого нет в базе, — выдуман: убираем целиком (номер и дату рядом).
    if (!set) {
      const before = norm.slice(Math.max(0, m.index - 30), m.index);
      const after = norm.slice(m.index + m.len, m.index + m.len + 30);
      let from = m.index;
      let to = m.index + m.len;
      const dm1 = before.match(/от\s*\d{2}\.\d{2}\.\d{4}\s*$/);
      if (dm1) from -= dm1[0].length;
      const dm2 = after.match(/^\s*от\s*\d{2}\.\d{2}\.\d{4}/);
      if (dm2) to += dm2[0].length;
      drop.push({ from, to });
      continue;
    }
    // Акт есть в базе: номер оставляем, только если рядом есть его статья из базы.
    if (!set.size) continue;
    const near = norm.slice(Math.max(0, m.index - 240), m.index + 260);
    const cited = [...near.matchAll(ART_RE)].map((x) => x[1]);
    if (cited.length && cited.some((a) => set.has(a))) continue;
    // Реквизиты без подтверждённой статьи клиенту показывать нельзя.
    const before = norm.slice(Math.max(0, m.index - 30), m.index);
    const after = norm.slice(m.index + m.len, m.index + m.len + 30);
    let from = m.index;
    let to = m.index + m.len;
    const dm1 = before.match(/от\s*\d{2}\.\d{2}\.\d{4}\s*$/);
    if (dm1) from -= dm1[0].length;
    const dm2 = after.match(/^\s*от\s*\d{2}\.\d{2}\.\d{4}/);
    if (dm2) to += dm2[0].length;
    drop.push({ from, to });
  }

  let out = norm;
  for (const d of drop.sort((a, b) => b.from - a.from)) {
    out = out.slice(0, d.from) + out.slice(d.to);
  }

  // Строки, в которых не осталось ни одной ссылки на норму, убираем целиком.
  const hasRef = (line: string) => /№\s*[\d.]|ст\.?\s*\d|стать(?:я|и|ю|е)\s*\d/i.test(line);
  out = out
    .split("\n")
    .filter((line) => hasRef(line) || !/№|ст\.|стать/i.test(line))
    .join("\n");
  out = out
    .split("\n")
    .map((line) =>
      line
        .replace(/[(\[]\s*[)\]]/g, "")
        .replace(/\s{2,}/g, " ")
        .replace(/\s+([,.;:])/g, "$1")
        .replace(/([,.;:])\s*([,.;:])/g, "$1")
        .replace(/\s*([,.;:])\s*$/, "")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join("\n");
  // Одинокие «от ДД.ММ.ГГГГ» без номера — тоже убираем: реквизиты без акта бессмысленны.
  out = out.replace(/(?:^|\s)от\s*\d{2}\.\d{2}\.\d{4}(?![0-9])/g, "");
  out = out.replace(/\s{2,}/g, " ");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** Подсказка модели: эти реквизиты актов выдуманы, использовать их нельзя. */
export function inventedActsPrompt(inv: string[]): string {
  if (!inv.length) return "";
  return (
    `\n\nВНИМАНИЕ: в предыдущем ответе указаны НЕСУЩЕСТВУЮЩИЕ реквизиты актов: ${inv.join("; ")}. ` +
    `Таких актов в базе нет. Убери их полностью и укажи только акты и статьи из проверенного списка выше ` +
    `с их настоящими датой и номером. Если подходящей нормы нет — напиши «точную ссылку уточню по официальному тексту» ` +
    `и дай официальный поиск https://pravo.gov.ru/proxy/ips/? и поиск КонсультантПлюс https://www.consultant.ru/search/?q= .`
  );
}

/** Сверяет ссылки в тексте с базой. Возвращает те, которых в базе нет. */
export function unverifiedCitations(text: string): FoundCite[] {
  const base = loadLawbase();
  const cites = extractCitations(text);
  if (!base.length) return cites;
  return cites.filter((c) => !checkCite(c, base));
}

/**
 * Отраслевые маршруты.
 *
 * Для каждой отрасли — свои акты и свои ключевые слова. Правила подобраны так,
 * чтобы отрасли не пересекались: слово «ремонт» само по себе не уводит вопрос
 * в защиту прав потребителей (если в вопросе нет «продавец/гарантия/магазин»),
 * а вопрос про подрядчика не попадает в потребительскую ветку.
 *
 * `core` — статьи, которые берутся первыми: они дают клиенту реквизиты
 * (акт, статья, часть, пункт) именно по его отрасли.
 */
type Industry = {
  id: string;
  /** Акты отрасли (короткие имена из базы). */
  acts: string[];
  /** Ключевые слова вопроса: по числу совпадений выбирается отрасль. */
  kw: RegExp[];
  /** Ключевые статьи отрасли — они идут первыми. */
  core?: string[];
  /** Приоритет при равном числе совпадений: меньше — важнее. */
  prio: number;
};

const INDUSTRIES: Industry[] = [
  {
    id: "labor",
    acts: ["ТК РФ"],
    kw: [
      /увольн/, /уволил/, /прогул/, /дисциплин/, /зарплат/, /оклад/, /отпуск/,
      /больнич/, /график/, /рабочего времени/, /рабочего дня/, /переработ/,
      /пособи/, /стаж/, /приказ об увольн/, /трудовой договор/, /работав/,
    ],
    core: ["81", "178", "179", "192", "193", "212", "21", "22", "392", "393"],
    prio: 6,
  },
  {
    id: "consumer",
    acts: ["Закон РФ № 2300-1"],
    kw: [
      /потребител/, /продавец/, /продавцу/, /магазин/, /гарантийн/, /ненадлежащ/,
      /качеств(о|а) товара/, /брак/, /дефект/, /неисправн/, /верну(ть|л) деньги/,
      /возврат денег/, /чек/, /торгов/, /куплю|купил/,
    ],
    core: ["18", "19", "22", "23", "20", "21", "10", "17", "15"],
    prio: 20,
  },
  {
    id: "housing",
    acts: ["ЖК РФ"],
    kw: [
      /жкх/, /коммунальн/, /тариф/, /плата за жилое/, /платеж за жилое/, /сосед/,
      /шум/, /тишин/, /сверл/, /общедом/, /общего имущества/, /управляющ/,
      /перепланиров/, /перенос/, /капремонт/, /квартплат/,
    ],
    core: ["10", "11", "12", "13", "14", "17", "153", "154", "155", "156", "157", "158", "159"],
    prio: 4,
  },
  {
    id: "contract",
    acts: ["ГК РФ"],
    kw: [
      /подряд/, /подрядчик/, /подрядные работы/, /договор подряда/, /смета/,
      /акт приемки|акт приёмки/, /предоплат/, /выполнил работы/, /не начал работ/,
    ],
    core: ["702", "706", "709", "710", "719", "720", "723"],
    prio: 3,
  },
  {
    id: "personaldata",
    acts: ["ФЗ № 152-ФЗ"],
    kw: [
      /персональн/, /утечк/, /обработк/, /оператор(ом)? персональных/,
      /согласи/, /трансграничн/, /баз(а|у) персональных/, /разглаш/,
      /интернет-магазин передал/, /передал мои/,
    ],
    core: ["2", "3", "10", "12", "13", "18", "19", "21", "22", "24"],
    prio: 1,
  },
  {
    id: "tax",
    acts: ["НК РФ"],
    kw: [
      /налог/, /ндфл/, /вычет/, /декларац/, /самозанят/, /доход(ом|а)? от аренд/,
      /арендной платы/, /страховые взносы/, /налогов(ый|ая|ые) ставк/, /кпк/,
    ],
    core: ["207", "210", "211", "213", "217", "224", "228", "229", "21", "23"],
    prio: 5,
  },
  {
    id: "alimony",
    acts: ["СК РФ"],
    kw: [/алимент/, /содержани(е|я) детей/, /взыскани(е|я) алимент/, /выплат(ы|а) алимент/],
    core: ["80", "81", "82", "83", "98", "99", "100", "101", "103", "104"],
    prio: 7,
  },
  {
    id: "ip",
    acts: ["ГК РФ"],
    kw: [
      /авторск/, /копирайт/, /фотограф/, /фото(графи|граф)/, /произведени(е|я|й)/,
      /лицензи/, /патент/, /товарный знак/, /интеллектуальн/, /незаконно использ/,
    ],
    core: ["1270", "1271", "1272", "1225", "1252", "1259", "1240", "1477"],
    prio: 8,
  },
  {
    id: "inheritance",
    acts: ["ГК РФ"],
    kw: [
      /завещани/, /наследник/, /унаслед/, /наследств(о|а|ом)/,
      /принял наследство/, /вступил в наследство/,
    ],
    core: ["1111", "1113", "1114", "1115", "1118", "1123", "1131", "1132", "1142", "1143", "1144", "1145", "1149"],
    prio: 9,
  },
  {
    id: "osago",
    acts: ["ФЗ № 40-ФЗ", "ПДД", "КоАП РФ"],
    kw: [
      /дтп/, /авари/, /осаго/, /гибдд/, /дорожно-транспортн/,
      /страхов(ой|ая) полис/, /проезда/, /лишен(ия)? прав/,
    ],
    core: ["4", "7", "12", "12.1", "14", "15"],
    prio: 10,
  },
  {
    id: "procedure",
    acts: ["ГПК РФ"],
    kw: [
      /исковое заявлен/, /подсудност/, /апелляционн(ая|ую) жалоб/,
      /госпошлин/, /обеспечительн(ые)? меры/,
    ],
    core: ["6", "7", "22", "23", "79", "131", "132"],
    prio: 11,
  },
  {
    id: "debt",
    acts: ["ГК РФ", "ФЗ № 353-ФЗ"],
    kw: [
      /расписк/, /долг(ом|а)? не возврат/, /не возвращает/, /взыскать долг/,
      /займ(а|у)?/, /микрозайм/, /просрочк/, /неустойк/, /процент(ы)? за пользование/,
    ],
    core: ["8", "393", "420", "421", "429", "431", "454", "307", "309", "310"],
    prio: 2,
  },
];

/**
 * Определяет отрасль вопроса: побеждает та, у которой совпало больше ключевых
 * слов. При равном счёте — первая в списке (порядок = приоритет).
 */
export function detectIndustry(question: string): Industry | null {
  const q = question.toLowerCase();
  let best: Industry | null = null;
  let bestScore = 0;
  for (const ind of INDUSTRIES) {
    let score = 0;
    for (const re of ind.kw) if (re.test(q)) score += 1;
    if (!score) continue;
    // Больше совпадений — лучше; при равенстве — отрасль с меньшим prio.
    if (score > bestScore || (score === bestScore && best && ind.prio < best.prio)) {
      bestScore = score;
      best = ind;
    }
  }
  return bestScore > 0 ? best : null;
}

/** Подбирает нормы из базы по словам вопроса. */
export function relevantNorms(question: string, limit = 16): Norm[] {
  const base = loadLawbase();
  const q = question.toLowerCase();
  const words = q.split(/[^а-яёa-z0-9]+/).filter((w) => w.length > 3);
  // Совпадение по началу слова (стемминг без библиотеки): «удержал» → «удержани».
  const stem = (w: string) => w.slice(0, Math.max(4, Math.min(6, w.length)));
  // Отраслевой маршрут: нормы берём только из своей отрасли.
  const ind = detectIndustry(question);
  let pool = base;
  if (ind) {
    const subset = base.filter((n) => ind.acts.includes(n.short));
    if (subset.length >= 3) pool = subset;
  }
  const scored = pool.map((n) => {
    const hay = `${n.act} ${n.short} ${n.text} ${n.heading || ""} ${n.article}`.toLowerCase();
    let s = 0;
    let head = 0;
    const h = (n.heading || "").toLowerCase();
    for (const w of words) {
      if (hay.includes(w)) s += 1;
      else if (hay.includes(stem(w))) s += 0.6;
      // Приоритет у норм, в заголовке которых есть слово запроса (это про суть вопроса).
      if (h.includes(w)) { head += 1; s += 1.2; }
      else if (h.includes(stem(w))) { head += 1; s += 0.9; }
    }
    // Ключевые статьи отрасли идут первыми — это норма с полными реквизитами.
    if (ind?.core?.includes(n.article)) s += 3;
    // Запись без части/пункта — это полный текст статьи: реквизиты видны целиком.
    if (!n.apart && !n.point) s += 1.2;
    return { n, s, head };
  });
  scored.sort((a, b) => b.s - a.s);
  // Слабые совпадения (только в тексте, не в заголовке) отбрасываем — иначе в список
  // попадают случайные нормы (например, Семейный кодекс про «доходы»).
  // Сначала — нормы, где слово вопроса попало в ЗАГОЛОВОК статьи: это про суть вопроса.
  const headed = scored.filter((x) => x.head >= 1).sort((a, b) => b.s - a.s);
  // Совпадение только по тексту (без заголовка) — берём лишь при явном совпадении слова.
  const rest = scored.filter((x) => x.head < 1 && x.s >= 1).sort((a, b) => b.s - a.s);
  const picked: Norm[] = [];
  const perAct = new Map<string, number>();
  const perArticle = new Map<string, number>();
  const maxPerAct = 6; // один акт не должен забивать весь список
  const maxPerArticle = 2; // не больше двух записей от одной статьи: пусть нормы будут разные
  for (const x of headed.concat(rest)) {
    if (picked.length >= limit) break;
    if (x.s < 1) continue;
    const key = x.n.short;
    const cnt = perAct.get(key) || 0;
    if (cnt >= maxPerAct) continue;
    const akey = `${key}|${x.n.article}`;
    const acnt = perArticle.get(akey) || 0;
    if (acnt >= maxPerArticle) continue;
    perAct.set(key, cnt + 1);
    perArticle.set(akey, acnt + 1);
    picked.push(x.n);
  }
  // Если по вопросу не нашлось НИ ОДНОЙ нормы — не подставляем нормы из чужой отрасли.
  // Пустой список: вызывающий код скажет клиенту, что точной нормы в проверенной базе нет.
  if (!picked.length && ind) {
    // Запасной вариант СВОЕЙ отрасли: ключевые статьи отрасли (не чужие нормы).
    const core = base.filter((n) => ind.acts.includes(n.short) && ind.core?.includes(n.article));
    const seenArt = new Set<string>();
    for (const n of core) {
      if (picked.length >= limit) break;
      const k = `${n.short}|${n.article}`;
      if (seenArt.has(k)) continue;
      seenArt.add(k);
      picked.push(n);
    }
  }
  return picked;
}

/** Строка с полными реквизитами нормы. */
export function normLine(n: Norm): string {
  let s = n.act;
  if (n.article) s += `, ст. ${n.article}`;
  if (n.apart) s += `, ч. ${n.apart}`;
  if (n.point) s += `, п. ${n.point}`;
  if (n.subpoint) s += `, подп. ${n.subpoint}`;
  if (n.text) s += ` — ${n.text.length > 180 ? n.text.slice(0, 180) + "…" : n.text}`;
  return s;
}

export function normsPrompt(question: string): string {
  const norms = relevantNorms(question);
  if (!norms.length) {
    return (
      `\n\nПРОВЕРЕННАЯ БАЗА НОРМ: по вашему вопросу в проверенной базе нет точной нормы. ` +
      `Ты НЕ имеешь права ссылаться на статьи, которых нет в списке, и НЕ имеешь права подставлять нормы ` +
      `из смежной отрасли. Напиши прямо: «в проверенной базе нет точной нормы, уточню по официальному тексту» ` +
      `и дай официальный поиск https://pravo.gov.ru/proxy/ips/? и поиск КонсультантПлюс https://www.consultant.ru/search/?q= . ` +
      `При этом дай общий разбор: что регулирует вопрос, куда обращаться, какие документы собрать, ` +
      `какие последствия и как добиться результата — без конкретных номеров статей.`
    );
  }
  const lines = norms.map((n) => `- ${normLine(n)}`);
  return (
    `\n\nПРОВЕРЕННАЯ БАЗА НОРМ. Это единственные нормы, на которые тебе разрешено ссылаться. ` +
    `Каждая запись сверена с официальным текстом закона:\n${lines.join("\n")}\n\n` +
    `ЖЁСТКИЕ ПРАВИЛА:\n` +
    `1) Ссылайся только на нормы из этого списка, дословно сохраняя название акта, дату, номер, статью (часть, пункт). ` +
    `Не придумывай номера статей, даты, номера федеральных законов, сроки и суммы.\n` +
    `2) Не цитируй текст закона дословно — перескажи норму своими словами в 1–2 предложениях, ` +
    `не приписывай статье содержания, которого в ней нет.\n` +
    `3) Если нужной нормы в списке нет, не выдумывай ссылку: напиши «точную ссылку уточню по официальному тексту» ` +
    `и дай официальный поиск https://pravo.gov.ru/proxy/ips/? и поиск КонсультантПлюс https://www.consultant.ru/search/?q= .\n` +
    `4) Запрещено обещать результат, представлять клиента в суде и говорить, что вы «добьётесь вместе». ` +
    `Не выдавай себя за адвоката и не гарантируй выигрыш.`
  );
}

/** Дополнение к промпту: какие ссылки модель обязана убрать или заменить. */
export function citationFixPrompt(bad: FoundCite[]): string {
  const uniq = [
    ...new Set(
      bad.map((b) =>
        `${b.act}${b.article ? `, ст. ${b.article}` : ""}${b.point ? `, п. ${b.point}` : ""}`,
      ),
    ),
  ];
  return (
    `\n\nВНИМАНИЕ: в предыдущем ответе есть ссылки, которых нет в проверенной базе: ${uniq.join("; ")}. ` +
    `Убери их или замени на нормы из списка выше. Если подходящей нормы в списке нет — напиши ` +
    `«точную ссылку уточню по официальному тексту» и дай официальный поиск ` +
    `https://pravo.gov.ru/proxy/ips/? и поиск КонсультантПлюс https://www.consultant.ru/search/?q= .`
  );
}

/** Подсказка для перегенерации: в ответе повторяются одни и те же нормы. */
export function duplicateFixPrompt(dups: FoundCite[]): string {
  if (!dups.length) return "";
  const uniq = [
    ...new Set(dups.map((b) => `${b.act}${b.article ? `, ст. ${b.article}` : ""}`)),
  ];
  return (
    `\n\nВНИМАНИЕ: в предыдущем ответе одни и те же нормы повторены несколько раз (${uniq.join("; ")}). ` +
    `Каждую норму укажи РОВНО ОДИН РАЗ, без повторов и пометок «(повтор)». `
  );
}

/* ------------------------------------------------------------------ */
/* Рабочие ссылки на тексты норм                                        */
/* ------------------------------------------------------------------ */

/** Официальный поиск на портале pravo.gov.ru. */
export const PRAVO_SEARCH = "https://pravo.gov.ru/proxy/ips/?";
/** Поиск КонсультантПлюс по запросу. */
export const CONSULTANT_SEARCH = "https://www.consultant.ru/search/?q=";

/** Находит норму базы, соответствующую ссылке из текста. */
function findNorm(c: FoundCite, base: Norm[]): Norm | undefined {
  const cands = base.filter(
    (n) =>
      n.short === c.act &&
      (c.article ? n.article === c.article : !!c.point && n.point === c.point),
  );
  if (!cands.length) return undefined;
  const byPart = cands.filter((n) => c.part && n.part === c.part);
  return byPart[0] || cands[0];
}

type CiteSpan = {
  cite: FoundCite;
  /** Конец упоминания статьи/пункта в тексте. */
  end: number;
};

/**
 * Ссылки из текста вместе с позициями, чтобы вставить адрес рядом с цитатой.
 */
function citeSpans(text: string): CiteSpan[] {
  const out: CiteSpan[] = [];
  const hits = findAliasHits(text);
  const mentions = findMentions(text);
  if (!hits.length) return out;
  for (const mn of mentions) {
    let best: AliasHit | null = null;
    let bestDist = Infinity;
    for (const h of hits) {
      const dist = mn.start >= h.end ? mn.start - h.end : h.start >= mn.end ? h.start - mn.end : 0;
      if (dist > 120) continue;
      if (dist < bestDist) {
        best = h;
        bestDist = dist;
      }
    }
    if (!best) continue;
    const h = best;
    let part = h.variant?.part || "";
    if (!part) {
      const near = text.slice(Math.max(0, mn.start - 60), mn.end + 20);
      const ch = near.match(/ч\.?\s*(\d+)/u);
      if (ch) part = ch[1];
    }
    const actExact = h.variant?.act || "";
    const actName = h.variant ? h.variant.act : h.group.variants[0].act;
    const cite: FoundCite =
      mn.kind === "article"
        ? { act: h.group.short, actName, actExact, article: mn.num, part, raw: "" }
        : { act: h.group.short, actName, actExact, article: "", point: mn.num, raw: "" };
    out.push({ cite, end: mn.end });
  }
  return out;
}

/** Полные реквизиты акта из базы: название, дата, номер. */
function actRequisites(n: Norm): string {
  return n.act;
}

/**
 * Добавляет к ответу рабочие ссылки рядом с каждой цитатой нормы.
 *
 * Ссылки берутся ТОЛЬКО из базы (assets/lawbase.json), где они сверены
 * с официальным/открытым текстом. Если точной ссылки на статью нет —
 * даётся ссылка на официальный поиск pravo.gov.ru, а не случайный адрес.
 *
 * Вставка делается так, чтобы текст остался проверяемым: ссылки не должны
 * ломать сверку цитат с базой (0 неподтверждённых, 0 дублей).
 */
export function attachSources(answer: string): string {
  const base = loadLawbase();
  if (!base.length) return answer;
  const spans = citeSpans(answer);
  if (!spans.length) return answer;

  // Вариант 1: ссылка + недостающие реквизиты акта рядом с цитатой + блок «Источники».
  // Вариант 2: только ссылка (если реквизиты ломают сверку цитат).
  const withRequisites = buildLinked(answer, spans, base, true);
  if (clean(withRequisites)) return withRequisites;
  const linksOnly = buildLinked(answer, spans, base, false);
  if (clean(linksOnly)) return linksOnly;
  return answer;
}

/**
 * Блок «Источники»: полные реквизиты актов и рабочие ссылки на их тексты.
 * Номера статей здесь не повторяются — иначе сверка сочтёт норму дублем.
 */
export function sourcesBlock(answer: string): string {
  const base = loadLawbase();
  if (!base.length) return "";
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const sp of citeSpans(answer)) {
    const n = findNorm(sp.cite, base);
    if (!n) continue;
    const key = `${n.act}|${n.url || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Рядом с рабочей ссылкой на текст — каноническая ссылка на официальный
    // поиск pravo.gov.ru по этому акту: клиент может проверить норму сам.
    const query = encodeURIComponent(n.act.replace(/ от \d\d\.\d\d\.\d{4}.*$/u, "").trim());
    const pravo = `${PRAVO_SEARCH}${query}`;
    lines.push(`• ${n.act}${n.url ? ` — ${n.url}` : ""} — официальный поиск: ${pravo}`);
  }
  if (!lines.length) {
    // Норм в базе не нашлось — всё равно даём оба официальных поиска.
    return `\n\nИсточники:\n• Официальный поиск нормативных актов: ${PRAVO_SEARCH}\n• Поиск КонсультантПлюс: ${CONSULTANT_SEARCH}`;
  }
  return (
    `\n\nИсточники (полные реквизиты и рабочие ссылки):\n${lines.join("\n")}\n` +
    `• Официальный поиск нормативных актов: ${PRAVO_SEARCH}\n` +
    `• Поиск КонсультантПлюс: ${CONSULTANT_SEARCH}`
  );
}

/** Ссылка должна быть рядом с цитатой; реквизиты добавляем, только если их нет рядом. */
function buildLinked(answer: string, spans: CiteSpan[], base: Norm[], withReq: boolean): string {
  const inserts: { pos: number; text: string }[] = [];
  const seen = new Set<string>();
  for (const sp of spans) {
    const n = findNorm(sp.cite, base);
    if (!n) continue;
    const key = `${n.short}|${n.article}|${n.point || ""}|${n.part || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const url = n.url || PRAVO_SEARCH;
    let text = ` — ${url}`;
    if (withReq) {
      const around = answer.slice(Math.max(0, sp.end - 200), sp.end + 80);
      const hasDate = !!n.date && around.includes(n.date);
      const hasNum = !!n.num && around.includes(n.num);
      const hasPart = !n.part || around.includes(`ч. ${n.part}`) || around.includes(`часть ${n.part}`);
      const req = [
        !hasDate && n.date && `от ${n.date}`,
        !hasNum && n.num && `№ ${n.num}`,
        !hasPart && n.part && `ч. ${n.part}`,
      ].filter(Boolean).join(" ");
      if (req) text = ` (${req})` + text;
    }
    inserts.push({ pos: sp.end, text });
  }
  let out = answer;
  for (const ins of inserts.sort((a, b) => b.pos - a.pos)) {
    out = out.slice(0, ins.pos) + ins.text + out.slice(ins.pos);
  }
  return out;
}

/** Текст считается чистым, если в нём нет непроверенных, повторяющихся и выдуманных ссылок. */
function clean(text: string): boolean {
  return (
    unverifiedCitations(text).length === 0 &&
    duplicateCitations(text).length === 0 &&
    inventedActs(text).length === 0
  );
}

/**
 * Финальная сборка ссылок для клиентского ответа:
 * 1) рабочая ссылка на текст нормы — рядом с цитатой (attachSources);
 * 2) блок «Источники» с полными реквизитами актов и ссылками (sourcesBlock);
 * 3) если ни одной нормы в базе не нашлось — официальный поиск pravo.gov.ru.
 *
 * Ничего не выдумывается: адреса берутся только из assets/lawbase.json.
 */
export function withSources(answer: string): string {
  const linked = attachSources(answer);
  const block = sourcesBlock(linked);
  if (block) return `${linked}${block}`;
  if (linked.includes("pravo.gov.ru/proxy/ips")) return linked;
  return `${linked}\n\nОфициальный поиск нормативных актов: ${PRAVO_SEARCH}`;
}

/** Дописывает к ответу предупреждение о ссылках, которых нет в проверенной базе. */
export function citationWarning(answer: string): string {
  const bad = unverifiedCitations(answer);
  if (!bad.length) return answer;
  const uniq = [
    ...new Set(bad.map((b) => `${b.act}${b.article ? `, ст. ${b.article}` : ""}${b.point ? `, п. ${b.point}` : ""}`)),
  ];
  return (
    answer +
    `\n\nПроверка ссылок: по следующим нормам точную ссылку уточню по официальному тексту — проверьте их сами: ${uniq.join("; ")}.\n` +
    `Официальный поиск: https://pravo.gov.ru/proxy/ips/?\nПоиск КонсультантПлюс: https://www.consultant.ru/search/?q=`
  );
}
