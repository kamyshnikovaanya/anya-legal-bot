/**
 * Кнопки постоянного меню: нормализация подписей и сопоставление с действиями.
 *
 * Telegram присылает текст кнопки «как есть» — с эмодзи, с регистром, иногда
 * с лишними пробелами. Раньше сравнение шло по строке буквально, и кнопка
 * «❓ Помощь» или «⚖️ Уголовное право — услуги» не срабатывала.
 * Здесь подпись приводится к каноническому виду (lower, ё→е, без эмодзи и
 * конечной пунктуации) и сверяется с таблицей действий.
 */
import { CATEGORY_TITLES, CATEGORY_SHORT, servicesByCategory, type Category } from "./catalog";

/** Убираем эмодзи, variation selectors, zero-width joiner и прочие невидимые символы. */
const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}\u{2B50}\u{2049}\u{203C}\u{3030}\u{303D}\u{3297}\u{3299}]/gu;

/** Нормализует подпись кнопки: lower, ё→е, без эмодзи и хвостовой пунктуации. */
export function normalizeLabel(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(EMOJI_RE, " ")
    .replace(/[\u200b-\u200f\u2028\u2029]/g, " ")
    .replace(/[!?.…:;,«»"'\-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type MenuAction =
  | { kind: "cabinet" }
  | { kind: "services" }
  | { kind: "diag" }
  | { kind: "prices" }
  | { kind: "calculator" }
  | { kind: "orders" }
  | { kind: "city_lawyer" }
  | { kind: "lang" }
  | { kind: "about" }
  | { kind: "channel" }
  | { kind: "help" }
  | { kind: "menu" }
  | { kind: "category"; category: Category };

/** Подписи главного меню → действие. */
const MAIN_BUTTONS: [string, MenuAction][] = [
  ["👩‍💼 Кабинет Анны", { kind: "cabinet" }],
  ["кабинет анны", { kind: "cabinet" }],
  ["⚖️ Услуги и цены", { kind: "services" }],
  ["услуги и цены", { kind: "services" }],
  ["🆓 Бесплатная диагностика — 0 ₽", { kind: "diag" }],
  ["бесплатная диагностика 0 ₽", { kind: "diag" }],
  ["🆓 Бесплатная диагностика", { kind: "diag" }],
  ["бесплатная диагностика", { kind: "diag" }],
  ["🧮 Калькулятор цены", { kind: "calculator" }],
  ["калькулятор цены", { kind: "calculator" }],
  ["📋 Мои заказы и оплата", { kind: "orders" }],
  ["мои заказы и оплата", { kind: "orders" }],
  ["📋 Мои заказы", { kind: "orders" }],
  ["мои заказы", { kind: "orders" }],
  ["🔎 Найти юриста в моём городе", { kind: "city_lawyer" }],
  ["найти юриста в моем городе", { kind: "city_lawyer" }],
  ["🌐 Язык", { kind: "lang" }],
  ["язык", { kind: "lang" }],
  ["👩‍⚖️ Обо мне", { kind: "about" }],
  ["обо мне", { kind: "about" }],
  ["📢 Канал — @anya_legal_help", { kind: "channel" }],
  ["канал @anya_legal_help", { kind: "channel" }],
  ["📢 Канал", { kind: "channel" }],
  ["канал", { kind: "channel" }],
  ["❓ Помощь", { kind: "help" }],
  ["помощь", { kind: "help" }],
  ["🏠 Меню", { kind: "menu" }],
  ["меню", { kind: "menu" }],
];

/** Нормализованная карта: подпись → действие. */
const MAIN_MAP = new Map<string, MenuAction>(
  MAIN_BUTTONS.map(([label, action]) => [normalizeLabel(label), action]),
);

/** Нормализованные подписи отраслей: и короткие, и полные. */
const CAT_MAP = new Map<string, MenuAction>();
for (const c of servicesByCategory()) {
  CAT_MAP.set(normalizeLabel(c.title), { kind: "category", category: c.category });
  CAT_MAP.set(normalizeLabel(c.title.replace(" — услуги", "")), { kind: "category", category: c.category });
  const short = CATEGORY_SHORT[c.category];
  if (short) CAT_MAP.set(normalizeLabel(short), { kind: "category", category: c.category });
  CAT_MAP.set(normalizeLabel(CATEGORY_TITLES[c.category].replace(" — услуги", "")), {
    kind: "category",
    category: c.category,
  });
}

/**
 * Определяет действие по тексту кнопки.
 * Возвращает null, если это не кнопка меню.
 */
export function menuAction(text: string): MenuAction | null {
  const n = normalizeLabel(text);
  if (!n) return null;
  const main = MAIN_MAP.get(n);
  if (main) return main;
  return CAT_MAP.get(n) ?? null;
}
