import { SERVICES, CATEGORY_TITLES, CATEGORY_SHORT, DISCLAIMER, servicesByCategory, type Category } from "./catalog";
import { escalationNotice, escalationNoticeShort } from "./pricing";
import { ESCALATION_PER_DAY } from "./catalog";

const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";

/** Постоянное меню: раздел услуг, цены, заказы, язык, о себе, помощь. */
export function mainKeyboard(admin = false): {
  keyboard: string[][];
  resize_keyboard: true;
  is_persistent: true;
} {
  const cats = servicesByCategory().map((c) => CATEGORY_SHORT[c.category] ?? c.title);
  const rows: string[][] = [];
  // Кнопка кабинета — первой строкой, чтобы Анна видела её сразу.
  if (admin) rows.push(["👩‍💼 Кабинет Анны"]);
  rows.push(["⚖️ Выбрать услугу"]);
  for (let i = 0; i < cats.length; i += 2) rows.push(cats.slice(i, i + 2));
  rows.push(["💰 Все цены и правила"]);
  // Калькулятор — инструмент Анны: клиенту цену считает сам бот в диалоге.
  if (admin) rows.push(["🧮 Калькулятор цены"]);
  rows.push(["📋 Мои заказы"]);
  // Бесплатный поиск юриста в городе клиента: кнопка в главном меню.
  rows.push(["🔎 Найти юриста в моём городе"]);
  rows.push(["🌐 Язык", "👩‍⚖️ Обо мне"]);
  rows.push(["📢 Канал блога"]);
  if (!admin) rows.push(["❓ Помощь"]);
  if (admin) rows.push(["❓ Помощь", "🏠 Меню"]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}

/** Клавиатура разделов (inline). */
export function categoryKeyboard(): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const rows = servicesByCategory().map((c) => [
    { text: c.title, callback_data: `cat:${c.category}` },
  ]);
  return { inline_keyboard: rows };
}

/** Клавиатура услуг раздела (inline). */
export function serviceKeyboard(cat: Category): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const items = SERVICES.filter((s) => s.category === cat);
  const rows = items.map((s) => [
    { text: `${s.emoji} ${s.title} — ${money(s.price)} (завтра ${money(s.price + ESCALATION_PER_DAY)})`, callback_data: `svc:${s.code}` },
  ]);
  rows.push([{ text: "⬅️ К разделам", callback_data: "cat:__all" }]);
  return { inline_keyboard: rows };
}

/** Кабинет Анны: две кнопки продвижения (inline). */
export function cabinetKeyboard(): { inline_keyboard: { text: string; callback_data: string }[][] } {
  return {
    inline_keyboard: [
      [{ text: "🖼 Опубликовать пост с Аней", callback_data: "cab:promo_post" }],
      [{ text: "📊 Опубликовать опрос", callback_data: "cab:promo_poll" }],
      [{ text: "🎬 Опубликовать мультик", callback_data: "cab:cartoon" }],
    ],
  };
}

/** Кабинет: выбор отрасли права (inline). */
export function areaKeyboard(
  mode: "post" | "poll",
  areas: { cat: string; title: string; note: string }[],
): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const rows = areas.map((a) => [
    { text: a.title, callback_data: `cab:${mode}:${a.cat}` },
  ]);
  rows.push([{ text: "⬅️ К кабинету", callback_data: "cab:menu" }]);
  return { inline_keyboard: rows };
}

/** Клавиатура выбора языка (inline). */
export function languageKeyboard(): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const items: [string, string][] = [
    ["🇷🇺 Русский", "lang:ru"],
    ["🇧🇾 Беларуская", "lang:be"],
    ["🇬🇧 English", "lang:en"],
    ["🇩🇪 Deutsch", "lang:de"],
    ["🇫🇷 Français", "lang:fr"],
    ["🇪🇸 Español", "lang:es"],
    ["🇨🇳 中文", "lang:zh"],
    ["🇸🇦 العربية", "lang:ar"],
  ];
  return { inline_keyboard: items.map(([text, cb]) => [{ text, callback_data: cb }]) };
}

/** Заголовок услуги с ценой и составом. */
export function serviceCard(code: string): string {
  const s = SERVICES.find((x) => x.code === code);
  if (!s) return "Услуга не найдена.";
  return [
    `${s.emoji} ${s.title} — ${money(s.price)}`,
    "",
    s.short,
    "",
    "Что входит:",
    ...s.includes.map((i) => `• ${i}`),
    "",
    `Срок: ${s.deadline}`,
    "",
    "Правовое основание:",
    ...s.basis.map((b) => `• ${b}`),
    "",
    escalationNotice(s.price),
    "",
    "Разборы и посты о праве — в моём канале @anya_legal_help",
    "",
    DISCLAIMER,
  ].join("\n");
}

/** Полный прайс по разделам. */
export function priceList(): string {
  const blocks = servicesByCategory().map((c) => {
    const rows = c.items
      .map((s) =>
        s.price > 0
          ? `${s.emoji} ${s.title} — ${money(s.price)} (завтра ${money(s.price + ESCALATION_PER_DAY)})`
          : `${s.emoji} ${s.title} — бесплатно`,
      )
      .join("\n");
    return `▸ ${c.title}\n${rows}`;
  });
  return [
    "💰 Услуги и цены",
    "",
    ...blocks,
    "",
    escalationNoticeShort(),
    "Полную сумму показываю сразу, после оплаты она фиксируется.",
    "",
    "Разборы и посты о праве — в моём канале @anya_legal_help",
    "",
    DISCLAIMER,
  ].join("\n");
}

/** Названия разделов — для подсказок и логов. */
export const CATEGORY_NAMES = CATEGORY_TITLES;
