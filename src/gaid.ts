/**
 * Автосценарий по кодовому слову «ГАЙД» (лид-магнит → касания 24/72 часа → продажа 990 ₽).
 *
 * Модуль чистый: без Telegram API и без платёжных вызовов, поэтому вся логика
 * покрывается юнит-тестами (test/gaid.test.ts, test/gaidbot.test.ts).
 *
 * Правила Анны, которые здесь зафиксированы:
 *  1) клиент пишет «ГАЙД» (регистр не важен) — бот СРАЗУ отдаёт ссылку на 5 форматов;
 *     никакой ручной выдачи и никаких «пришлю вечером»;
 *  2) если файл лид-магнита не готов — честное «Файл готовится, пришлю в течение часа»,
 *     без выдуманной ссылки;
 *  3) касание через 24 часа — одно сообщение со ссылкой на страницу с ценой 990 ₽;
 *     касание через 72 часа — ещё одно, с пользой (ещё один формат) и той же ссылкой;
 *     по одному касанию на срок, не повторять, если клиент купил, ответил или отписался;
 *  4) на каждом касании — opt-out («стоп» / «не присылай»), который честно отключает дальше;
 *  5) после лид-магнита — прогрев: 1 вопрос кнопками (ниша) и 4 коротких сообщения с паузами;
 *  6) оплата внутри бота: СБП по реквизитам и/или платёжная ссылка, подтверждение —
 *     независимое (выписка + «Мой налог»), никогда «клиент сказал, что оплатил»;
 *  7) после подтверждённой оплаты бот сам отдаёт PDF, архив шаблонов и ссылку на оферту;
 *  8) в Instagram директ файл не отдаём — ведём в Telegram;
 *  9) все файлы и ссылки — из конфига (env), ничего не зашито в коде.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { kvGet, kvSet, listOrders } from "./db";

/* ---------- конфигурация ---------- */

/** Конфиг сценария. Все файлы и ссылки приходят из переменных окружения. */
export type GaidConfig = {
  /** Лид-магнит «5 форматов»: путь к файлу или URL. */
  leadMagnetFile: string;
  /** Запасной лид-магнит «7 ошибок»: путь к файлу или URL. */
  leadMagnetAltFile: string;
  /** Какой лид-магнит выдаём: «5formats» (по умолчанию) или «7errors». */
  leadMagnetVariant: "5formats" | "7errors";
  /** Публичная ссылка на лид-магнит (если файл опубликован). */
  leadMagnetUrl: string;
  /** Платный PDF «Без лица. 30 форматов рилс»: путь или URL. */
  productFile: string;
  /** Публичная ссылка на платный PDF. */
  productUrl: string;
  /** Архив шаблонов покупателя: путь к .tar.gz/.zip. */
  templatesArchive: string;
  /** Публичная ссылка на шаблоны (страница со списком файлов). */
  templatesUrl: string;
  /** Ссылка на публичную оферту. */
  offerUrl: string;
  /** Ссылка на страницу партнёрки (PARTNER_LINK). Пусто — честный текст без ссылки. */
  partnerLink: string;
  /** Платёжная ссылка на 990 ₽ (создаёт Анна). Пусто — платёжная ссылка не настроена. */
  payLink990: string;
  /** Платёжная ссылка на 1 490 ₽ (версия под нишу). Пусто — кнопку не показываем. */
  payLink1490: string;
  /** Страница с ценой: все 30 форматов за 990 ₽. */
  pricePage: string;
  /** Диплинк на бота для перехода из Instagram. */
  botDeeplink: string;
  /** Ссылка на облако/канал с полной версией — подставляется в письмо после оплаты. */
  accessLink: string;
  /** Страница в PDF, где лежат 5 быстрых форматов. */
  accessPage: string;
  /** Кодовое слово для выдачи доступа в директе. */
  accessWord: string;
  /** Цена полной версии, рублей. */
  price: number;
  /** Цена версии под нишу, рублей. */
  nichePrice: number;
  /** Рост цены за каждый полный день неоплаты (как в основном боте). */
  escalationPerDay: number;
  /** Код заказа (для оплаченного флоу). */
  productCode: string;
  /**
   * Прогрев (вопрос про нишу и подсказки форматов) — выключен по умолчанию.
   * По правилу Анны кодовое слово даёт ссылку сразу, без уточняющих вопросов,
   * а касания строго 24 ч и 72 ч. Включается переменной GAID_WARM=1.
   */
  warmEnabled: boolean;
};

function envStr(env: Record<string, string | undefined>, name: string): string {
  return (env[name] || "").trim();
}

/** Значение по умолчанию: env → дефолт. */
function pick(env: Record<string, string | undefined>, name: string, def: string): string {
  const v = envStr(env, name);
  return v || def;
}

/** Конфиг по умолчанию. Ссылки берутся из env, дефолты — из плана Анны. */
export function gaidConfig(env: Record<string, string | undefined> = process.env): GaidConfig {
  const g = (name: string) => envStr(env, name);
  const variantRaw = g("LEAD_MAGNET_VARIANT").toLowerCase();
  const variant: "5formats" | "7errors" =
    variantRaw === "7errors" || variantRaw === "7_errors" ? "7errors" : "5formats";
  return {
    leadMagnetFile: pick(env, "LEAD_MAGNET_FILE", "/workspace/legal-products/lead_magnet_5formats.pdf"),
    leadMagnetAltFile: pick(env, "LEAD_MAGNET_ALT_FILE", "/workspace/legal-products/lead_magnet_7errors.pdf"),
    leadMagnetVariant: variant,
    leadMagnetUrl: pick(env, "LEAD_MAGNET_URL", "https://bez-licza.spru.site/lead-5formats.pdf"),
    productFile: pick(env, "PRODUCT_FILE", "/workspace/legal-products/product_faceless_30.pdf"),
    productUrl: pick(env, "PRODUCT_URL", "https://bez-licza.spru.site/product.pdf"),
    templatesArchive: pick(env, "TEMPLATES_ARCHIVE", "/workspace/files/out/legal/shablony-rilsy.tar.gz"),
    templatesUrl: pick(env, "TEMPLATES_URL", "https://bez-licza.spru.site/templates/"),
    offerUrl: pick(env, "OFFER_URL", "https://bez-licza.spru.site/offer.html"),
    partnerLink: g("PARTNER_LINK"),
    payLink990: g("PAY_LINK_990") || g("PAY_LINK"),
    payLink1490: g("PAY_LINK_1490"),
    pricePage: pick(env, "PRICE_PAGE", "https://bez-licza.spru.site/"),
    botDeeplink: pick(env, "GAID_BOT_DEEPLINK", "t.me/anyakam_legal_bot?start=lead_magnet"),
    accessLink: g("GAID_ACCESS_LINK"),
    accessPage: pick(env, "GAID_ACCESS_PAGE", "страница 3"),
    accessWord: pick(env, "GAID_ACCESS_WORD", "доступ"),
    price: Number(g("GAID_PRICE") || "990"),
    nichePrice: Number(g("GAID_NICHE_PRICE") || "1490"),
    escalationPerDay: Number(g("GAID_ESCALATION_PER_DAY") || "3000"),
    productCode: g("GAID_PRODUCT_CODE") || "product_faceless_30",
    warmEnabled: g("GAID_WARM") === "1",
  };
}

/* ---------- кодовое слово ---------- */

/** Варианты написания ключевого слова (регистр не важен). */
export const GAID_WORDS: string[] = ["ГАЙД", "ДОСТУП", "5 ФОРМАТОВ", "БЕЗ ЛИЦА", "ФОРМАТЫ", "7 ОШИБОК", "ОШИБКИ"];

/**
 * Слова, которые срабатывают даже внутри длинной фразы
 * («дайте гайд», «гайд, пожалуйста», «доступ»).
 */
export const GAID_STRONG_WORDS: string[] = ["ГАЙД", "ДОСТУП"];

/** Нормализация: верхний регистр, «ё»→«е», лишние пробелы и хвостовая пунктуация. */
export function normalizeGaidWord(text: string): string {
  return (text || "")
    .toUpperCase()
    .replace(/Ё/g, "Е")
    .replace(/[.!?,;:«»"'()\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Это кодовое слово сценария? */
export function isGaidWord(text: string): boolean {
  return matchedGaidWord(text) !== null;
}

/** Какое именно кодовое слово сработало (для счётчиков). */
export function matchedGaidWord(text: string): string | null {
  const n = normalizeGaidWord(text);
  if (!n) return null;
  if (GAID_WORDS.includes(n)) return n;
  const tokens = n.split(" ");
  if (tokens.includes("ГАЙД")) return "ГАЙД";
  if (tokens.includes("ДОСТУП") && (tokens.length <= 4 || tokens.includes("ГАЙД"))) {
    // «доступ» — кодовое слово только когда это и есть запрос.
    // Вопрос юриста про доступ (к выписке, к документам и т. п.) — не сценарий.
    const legal = tokens.some((t) =>
      ["ВЫПИСК", "СУД", "ДОКУМЕНТ", "ЕГРН", "ЕГР", "ЗАЯВЛЕНИ", "ЮРИСТ", "ПОМОЩ", "Вопрос", "КАК", "ПОЧЕМУ", "ГДЕ", "КОГДА"].includes(t),
    );
    if (!legal) return "ДОСТУП";
  }
  return null;
}

/* ---------- кодовое слово «ПАРТНЁРКА» ---------- */

/** Слово партнёрки: «партнёрка», «партнерка», «партнёрская программа». */
export const GAID_PARTNER_WORDS: string[] = ["ПАРТНЁРКА", "ПАРТНЕРКА", "ПАРТНЁРСКАЯ ПРОГРАММА", "ПАРТНЕРСКАЯ ПРОГРАММА"];

/** Это запрос по партнёрке? */
export function isPartnerWord(text: string): boolean {
  const n = normalizeGaidWord(text);
  if (!n) return false;
  if (GAID_PARTNER_WORDS.includes(n)) return true;
  const tokens = n.split(" ");
  return tokens.includes("ПАРТНЁРКА") || tokens.includes("ПАРТНЕРКА");
}

/**
 * Ответ по партнёрке: страница-ссылка из PARTNER_LINK.
 * Если ссылки нет — честный текст, без выдуманного адреса.
 */
export function partnerMessage(cfg: GaidConfig): string {
  if (cfg.partnerLink) {
    return (
      `Партнёрская программа: 70% с каждой продажи по вашей ссылке, без предоплаты. ` +
      `Гайд «Без лица. 30 форматов рилс» — ${cfg.price} ₽, доступ сразу.\n\n` +
      `Ссылка для партнёров: ${cfg.partnerLink}`
    );
  }
  return (
    "Партнёрская программа готовится: 70% с каждой продажи по вашей ссылке, без предоплаты — " +
    "процент только с проданного. Ссылка для партнёров ещё не опубликована, " +
    "пришлю её сюда, как только страница будет готова."
  );
}

/** Слова отписки: клиент прямо просит больше не писать. */
export const GAID_STOP_WORDS: string[] = ["СТОП", "НЕ ПРИСЫЛАЙ", "НЕ ПИШИ МНЕ", "ОТПИШИСЬ"];

/** Это просьба отключить напоминания? */
export function isStopWord(text: string): boolean {
  const n = normalizeGaidWord(text);
  if (!n) return false;
  return GAID_STOP_WORDS.some((w) => n === w || n.startsWith(w + " "));
}

/* ---------- состояние в kv ---------- */

const LEAD_KEY = (uid: number) => `gaid:lead:${uid}`;
const MSG_KEY = (uid: number) => `gaid:lastmsg:${uid}`;
const STOP_KEY = (uid: number) => `gaid:stop:${uid}`;
const WARM_KEY = (uid: number) => `gaid:warm:${uid}`;

export type GaidLead = {
  /** Когда выдали лид-магнит. */
  issuedAt: number;
  /** Ссылка, которую выдали (пусто — отдали файл). */
  link: string;
  /** Отписался ли клиент. */
  stopped: boolean;
  /** Когда прислать касание 24 часа. */
  touch24At: number;
  /** Когда прислать касание 72 часа. */
  touch72At: number;
  /** Касание 24 часа отправлено? */
  sent24: boolean;
  /** Касание 72 часа отправлено? */
  sent72: boolean;
};

/** Срок до первого касания — ровно 24 часа. */
export const GAID_TOUCH24_DELAY_MS = 24 * 3600_000;
/** Срок до второго касания — 72 часа от выдачи лид-магнита. */
export const GAID_TOUCH72_DELAY_MS = 72 * 3600_000;

export function readLead(uid: number): GaidLead | null {
  const raw = kvGet(LEAD_KEY(uid));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GaidLead;
  } catch {
    return null;
  }
}

export function writeLead(uid: number, lead: GaidLead): void {
  kvSet(LEAD_KEY(uid), JSON.stringify(lead));
}

/**
 * Фиксирует выдачу лид-магнита. Повторное «ГАЙД» снова отдаёт ссылку,
 * но касания планируются один раз — от первой выдачи.
 */
export function registerLeadIssued(uid: number, link: string, now = Date.now()): { lead: GaidLead; first: boolean } {
  bumpCount("lead");
  const prev = readLead(uid);
  if (prev) {
    const lead: GaidLead = { ...prev, link };
    writeLead(uid, lead);
    return { lead, first: false };
  }
  const lead: GaidLead = {
    issuedAt: now,
    link,
    stopped: false,
    touch24At: now + GAID_TOUCH24_DELAY_MS,
    touch72At: now + GAID_TOUCH72_DELAY_MS,
    sent24: false,
    sent72: false,
  };
  writeLead(uid, lead);
  return { lead, first: true };
}

/** Последнее входящее сообщение клиента (нужно, чтобы не касаться ответивших). */
export function markUserMessage(uid: number, now = Date.now()): void {
  kvSet(MSG_KEY(uid), String(now));
}

export function lastUserMessage(uid: number): number {
  const v = Number(kvGet(MSG_KEY(uid)) || "0");
  return Number.isFinite(v) ? v : 0;
}

/** Клиент отписался от напоминаний. */
export function setStopped(uid: number, stopped = true): void {
  kvSet(STOP_KEY(uid), stopped ? "1" : "");
  const lead = readLead(uid);
  if (lead) writeLead(uid, { ...lead, stopped });
}

export function isStopped(uid: number): boolean {
  return kvGet(STOP_KEY(uid)) === "1" || !!readLead(uid)?.stopped;
}

/* ---------- счётчики для /stats ---------- */

/** Ключи счётчиков в kv. */
const COUNT_KEY = (name: string) => `gaid:count:${name}`;

/** Увеличить счётчик на delta (по умолчанию +1). */
export function bumpCount(name: string, delta = 1): number {
  const cur = Number(kvGet(COUNT_KEY(name)) || "0");
  const next = (Number.isFinite(cur) ? cur : 0) + delta;
  kvSet(COUNT_KEY(name), String(next));
  return next;
}

/** Значение счётчика. */
export function getCount(name: string): number {
  const v = Number(kvGet(COUNT_KEY(name)) || "0");
  return Number.isFinite(v) ? v : 0;
}

/** Статистика автосценария «ГАЙД». */
export type GaidStats = {
  /** Выдачи лид-магнита. */
  leads: number;
  /** Срабатывания кодовых слов. */
  words: number;
  /** Срабатывания по каждому слову. */
  wordsByWord: Record<string, number>;
  /** Запросы по партнёрке. */
  partner: number;
  /** Заказы сценария. */
  orders: number;
  /** Подтверждённые оплаты. */
  paid: number;
  /** Выручка по подтверждённым оплатам, рублей. */
  revenue: number;
  /** Касания 24 часа. */
  touch24: number;
  /** Касания 72 часа. */
  touch72: number;
};

/** Собрать статистику сценария. */
export function gaidStats(): GaidStats {
  const wordsByWord: Record<string, number> = {};
  for (const w of [...GAID_WORDS, ...GAID_PARTNER_WORDS]) {
    const n = getCount(`word:${w}`);
    if (n > 0) wordsByWord[w] = n;
  }
  return {
    leads: getCount("lead"),
    words: getCount("word"),
    wordsByWord,
    partner: getCount("partner"),
    orders: getCount("order"),
    paid: getCount("paid"),
    revenue: getCount("revenue"),
    touch24: getCount("touch24"),
    touch72: getCount("touch72"),
  };
}

/** Текст статистики для /stats. */
export function gaidStatsText(stats: GaidStats = gaidStats()): string {
  const words = Object.entries(stats.wordsByWord)
    .map(([w, n]) => `${w} — ${n}`)
    .join(", ");
  return (
    `Сценарий «ГАЙД»:\n` +
    `Выдач лид-магнита: ${stats.leads}\n` +
    `Кодовых слов: ${stats.words}${words ? ` (${words})` : ""}\n` +
    `Запросов по партнёрке: ${stats.partner}\n` +
    `Заказов: ${stats.orders}, оплат: ${stats.paid}, выручка: ${stats.revenue} ₽\n` +
    `Касаний: 24 ч — ${stats.touch24}, 72 ч — ${stats.touch72}`
  );
}

/* ---------- готовность файлов ---------- */

/** Это URL или локальный путь? */
export function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value || "");
}

/** Файл существует на диске (для локальных путей). */
export function fileExists(pathOrUrl: string): boolean {
  if (!pathOrUrl) return false;
  if (isUrl(pathOrUrl)) return true;
  const candidates = [pathOrUrl, join(process.cwd(), pathOrUrl)];
  return candidates.some((p) => existsSync(p));
}

/** Какой лид-магнит выдаём сейчас. */
export function activeLeadMagnet(cfg: GaidConfig): { file: string; url: string; label: string } {
  if (cfg.leadMagnetVariant === "7errors") {
    return { file: cfg.leadMagnetAltFile, url: "", label: "7 ошибок" };
  }
  return { file: cfg.leadMagnetFile, url: cfg.leadMagnetUrl, label: "5 форматов" };
}

/**
 * Готов ли лид-магнит: есть ссылка (URL) либо локальный файл.
 * Если не готов — бот не обещает ссылку, а говорит, что файл готовится.
 */
export function leadReady(cfg: GaidConfig): boolean {
  const { file, url } = activeLeadMagnet(cfg);
  if (url) return true;
  if (!file) return false;
  return existsSync(file);
}

/** Ответ на кодовое слово: ссылка сразу — либо честное «файл готовится». */
export function leadMessage(cfg: GaidConfig): string {
  const { file, url, label } = activeLeadMagnet(cfg);
  if (!leadReady(cfg)) {
    // Не просим ждать активно: сообщаем и не заставляем клиента отвечать.
    return "Файл готовится, пришлю в течение часа.";
  }
  if (url) return `Вот ссылка на ${label}: ${url}`;
  // Локальный файл: бот отдаёт его документом, ссылку выдумывать нельзя.
  return `Вот ${label} — файл прилагаю.`;
}

/** Локальный файл лид-магнита для отправки документом (если нет публичной ссылки). */
export function leadLocalFile(cfg: GaidConfig): string | null {
  const { file, url } = activeLeadMagnet(cfg);
  if (url) return null;
  if (file && existsSync(file)) return file;
  return null;
}

/** Подпись к opt-out в касаниях. */
export const GAID_OPT_OUT_HINT = "\n\nЕсли напоминания не нужны — напишите «стоп», и я больше не пишу.";

/** Касание 24 часа: одно сообщение со ссылкой на страницу с ценой. */
export function touch24Message(cfg: GaidConfig): string {
  return `Посмотрела? Если хочешь все 30 — вот страница, ${cfg.price} ₽, доступ сразу: ${cfg.pricePage}${GAID_OPT_OUT_HINT}`;
}

/** Касание 72 часа: польза (ещё один формат) + та же ссылка на страницу. */
export function touch72Message(cfg: GaidConfig): string {
  return (
    "Ещё один формат из гайда, чтобы не искать: «Готовый за 15 минут» — результат целиком, " +
    "3 шага подряд текстом на экране и готовый хештег. Снимаете сегодня, без подготовки.\n\n" +
    `Все 30 форматов — ${cfg.price} ₽, доступ сразу: ${cfg.pricePage}${GAID_OPT_OUT_HINT}`
  );
}

/** Ответ в Instagram: файл не отдаём, ведём в Telegram. */
export function instagramReplyText(cfg: GaidConfig): string {
  return `Пришлю в Telegram — там открывается сразу и можно задать вопрос. Забрать: ${cfg.botDeeplink}`;
}

/** Ответ на отписку. */
export function stopMessage(): string {
  return "Хорошо, больше не пишу по гайду. Если понадобится — просто напишите «ГАЙД».";
}

/* ---------- касания ---------- */

/** Купил ли клиент полную версию: заказ в боте или заказ автосценария. */
export function hasBought(uid: number, cfg: GaidConfig): boolean {
  // Заказ, оформленный через основной каталог бота.
  const inCatalog = listOrders().some(
    (o) =>
      o.user_id === uid &&
      o.service_code === cfg.productCode &&
      (o.status === "paid" || o.status === "issued") &&
      !!o.paid_at,
  );
  if (inCatalog) return true;
  // Заказ автосценария «ГАЙД» (start=buy_faceless).
  const raw = kvGet(`gaid:order:${uid}`);
  if (!raw) return false;
  try {
    const o = JSON.parse(raw) as { status?: string; paid_at?: number | null };
    return o.status === "paid" || o.status === "issued" || !!o.paid_at;
  } catch {
    return false;
  }
}

export type TouchCandidate = {
  userId: number;
  lead: GaidLead;
};

/**
 * Кого можно коснуться прямо сейчас: срок вышел, касание ещё не было,
 * клиент не купил, не ответил после лид-магнита и не отписался.
 */
export function dueTouches(
  cfg: GaidConfig,
  now: number,
  candidates: TouchCandidate[],
): { userId: number; lead: GaidLead; which: 24 | 72 }[] {
  const out: { userId: number; lead: GaidLead; which: 24 | 72 }[] = [];
  for (const c of candidates) {
    if (c.lead.stopped || isStopped(c.userId)) continue;
    if (hasBought(c.userId, cfg)) continue;
    // Ответил после лид-магнита — не касаемся.
    if (lastUserMessage(c.userId) > c.lead.issuedAt) continue;
    // Ровно по одному касанию на срок: 24 ч и 72 ч.
    // Если бот молчал и прошло уже 72 часа — отправляем только касание 72 ч,
    // чтобы не слать два сообщения подряд.
    if (!c.lead.sent72 && c.lead.touch72At <= now) {
      out.push({ userId: c.userId, lead: c.lead, which: 72 });
      continue;
    }
    if (!c.lead.sent24 && !c.lead.sent72 && c.lead.touch24At <= now) {
      out.push({ userId: c.userId, lead: c.lead, which: 24 });
    }
  }
  return out;
}

/** Пометить касание отправленным (ровно одно касание на срок). */
export function markTouched(uid: number, lead: GaidLead, which: 24 | 72): GaidLead {
  bumpCount(which === 24 ? "touch24" : "touch72");
  const next: GaidLead = which === 24 ? { ...lead, sent24: true } : { ...lead, sent72: true };
  writeLead(uid, next);
  return next;
}

/* ---------- прогрев ---------- */

/** Шаг прогрева: что и когда отправить. */
export type WarmStep = {
  /** Через сколько миллисекунд после предыдущего шага. */
  afterMs: number;
  /** Текст сообщения. */
  text: string;
  /** Кнопки (для вопроса про нишу). */
  buttons?: { text: string; callback: string }[];
};

export type WarmState = {
  /** Номер следующего шага. */
  step: number;
  /** Когда отправлять следующий шаг. */
  nextAt: number;
  /** Ниша, если клиент ответил на вопрос кнопкой. */
  niche?: string;
  /** Вопрос про нишу уже задан? */
  asked: boolean;
};

export function readWarm(uid: number): WarmState | null {
  const raw = kvGet(WARM_KEY(uid));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WarmState;
  } catch {
    return null;
  }
}

export function writeWarm(uid: number, state: WarmState): void {
  kvSet(WARM_KEY(uid), JSON.stringify(state));
}

/** Вопрос кнопками: ниша. */
export const WARM_NICHE_QUESTION = "Чтобы подсказать формат под вашу нишу — какая она?";

/** Кнопки с нишами. */
export const WARM_NICHE_BUTTONS: { text: string; callback: string }[] = [
  { text: "Психология и саморазвитие", callback: "gaid:niche:psy" },
  { text: "Обучение и курсы", callback: "gaid:niche:edu" },
  { text: "Бизнес и заработок", callback: "gaid:niche:bus" },
  { text: "Другое", callback: "gaid:niche:other" },
];

/** Читаемые названия ниш. */
export const WARM_NICHE_LABELS: Record<string, string> = {
  psy: "психология",
  edu: "обучение",
  bus: "бизнес",
  other: "другое",
};

/**
 * План прогрева: 1 вопрос кнопками и 4 коротких сообщения с паузами.
 * Ниша из ответа подставляется в сообщения.
 */
export function warmPlan(niche?: string): WarmStep[] {
  const n = niche ? ` (${niche})` : "";
  return [
    { afterMs: 0, text: WARM_NICHE_QUESTION, buttons: WARM_NICHE_BUTTONS },
    {
      afterMs: 5 * 60_000,
      text: `Формат №1 «Ошибка»: начинаете с чужой или своей боли, а не с приветствия${n} — так досматривают до конца.`,
    },
    {
      afterMs: 45 * 60_000,
      text: `Формат №2 «Кейс-разбор»: берёте любой безликий ролик и показываете по кадрам — что удержало${n}.`,
    },
    {
      afterMs: 6 * 3600_000,
      text: `Формат №3 «Готовый за 15 минут»: результат целиком за 15 минут${n}. Остальные 27 форматов — в гайде.`,
    },
    {
      afterMs: 20 * 3600_000,
      text: `Если снимете один рилс по этим форматам${n} — напишите, разберу, что зацепило.`,
    },
  ];
}

/** Начало прогрева (после выдачи лид-магнита). */
export function startWarm(uid: number, now = Date.now()): WarmState {
  const state: WarmState = { step: 0, nextAt: now, asked: false };
  writeWarm(uid, state);
  return state;
}

/** Готовый к отправке следующий шаг прогрева (или null). */
export function dueWarmStep(
  uid: number,
  now: number,
  niche?: string,
): { state: WarmState; step: WarmStep; index: number } | null {
  const state = readWarm(uid);
  if (!state) return null;
  if (state.nextAt > now) return null;
  const plan = warmPlan(niche ?? state.niche);
  if (state.step >= plan.length) return null;
  const step = plan[state.step];
  return { state, step, index: state.step };
}

/** Продвинуть прогрев на следующий шаг. */
export function advanceWarm(uid: number, state: WarmState, index: number, now = Date.now()): WarmState {
  const plan = warmPlan(state.niche);
  const step = plan[index];
  const next: WarmState = {
    ...state,
    step: index + 1,
    nextAt: now + (step?.afterMs || 0),
    asked: state.asked || index === 0,
  };
  writeWarm(uid, next);
  return next;
}

/* ---------- письмо после оплаты ---------- */

/**
 * Шаблон письма — по /workspace/files/out/legal/docs/access-email.md.
 * Подставляются ровно три места: ссылка, страница с 5 форматами, кодовое слово.
 * Вложений нет: письмо со ссылкой, а не с файлами.
 */
export const ACCESS_EMAIL_SUBJECT = "Доступ к гайду «Без лица. 30 форматов рилс»";

export function accessEmailBody(cfg: GaidConfig, name = ""): string {
  const greeting = name ? `${name}, добрый день!` : "Добрый день!";
  const link = cfg.accessLink || cfg.productUrl || cfg.pricePage;
  return (
    `${greeting}\n\n` +
    "Спасибо за оплату. Доступ открыт — всё, что нужно, по ссылке:\n\n" +
    `**${link}**\n\n` +
    "Что внутри:\n" +
    "- PDF-гайд «Без лица. 30 форматов рилс» — 30 форматов: когда применять, кадр за кадром, тайминг, текст озвучки и подписи, хештег, пример ниши.\n" +
    "- Папка шаблонов Canva/CapCut — обложка, тайминг-полоса, субтитры, «боль → решение», финальный CTA.\n\n" +
    `**Начните сразу: ${cfg.accessPage}** — там 5 форматов, которые можно снять сегодня, без подготовки.\n\n` +
    `Если захотите забрать гайд в Telegram — напишите мне в директ слово **${cfg.accessWord}**, я пришлю ссылку в чат.`
  );
}

/** Готовое письмо: тема и текст для отправки. */
export function accessEmail(cfg: GaidConfig, name = ""): { subject: string; body: string } {
  return { subject: ACCESS_EMAIL_SUBJECT, body: accessEmailBody(cfg, name) };
}
