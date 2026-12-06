import { SERVICES, CATEGORY_TITLES, CATEGORY_SHORT, DISCLAIMER, servicesByCategory, type Category } from "./catalog";
import { escalationNotice, escalationNoticeShort } from "./pricing";
import { ESCALATION_PER_DAY } from "./catalog";

const money = (n: number) => n.toLocaleString("ru-RU") + " ₽";

/**
 * Постоянное меню: одна колонка, эмодзи, только рабочие пункты.
 * Состав — по фактическому каталогу услуг:
 * Услуги и цены; Бесплатная диагностика (0 ₽); Мои заказы и оплата;
 * Калькулятор цены; Найти юриста в моём городе; Канал; Обо мне; Язык; Помощь.
 * «Меню» доступно всегда. «Кабинет Анны» — только владельцу.
 */
export function mainKeyboard(admin = false): {
  keyboard: string[][];
  resize_keyboard: true;
  is_persistent: true;
} {
  const rows: string[][] = [];
  // Кабинет — только Анне (постоянная клавиатура клиентам его не показывает).
  if (admin) rows.push(["👩‍💼 Кабинет Анны"]);
  rows.push(["⚖️ Услуги и цены"]);
  rows.push(["🆓 Бесплатная диагностика — 0 ₽"]);
  rows.push(["📋 Мои заказы и оплата"]);
  rows.push(["🧮 Калькулятор цены"]);
  rows.push(["🔎 Найти юриста в моём городе"]);
  rows.push(["📢 Канал — @anya_legal_help"]);
  rows.push(["👩‍⚖️ Обо мне"]);
  rows.push(["🌐 Язык"]);
  rows.push(["❓ Помощь"]);
  rows.push(["🏠 Меню"]);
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
  rows.push([
    { text: "⬅️ Назад", callback_data: "cat:__all" },
    { text: "🏠 Меню", callback_data: "menu" },
  ]);
  return { inline_keyboard: rows };
}

/**
 * Экран услуги: «Цена и условия», «Оплатить», «Мои заказы», «Назад», «Меню».
 * «Назад» возвращает к списку услуг отрасли, «Меню» — в главное меню.
 */
export function serviceActionKeyboard(code: string): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const svc = SERVICES.find((x) => x.code === code);
  const cat = svc?.category;
  return {
    inline_keyboard: [
      [{ text: "💵 Цена и условия", callback_data: `svcinfo:${code}` }],
      [{ text: "✅ Оплатить", callback_data: `svcbuy:${code}` }],
      [{ text: "📋 Мои заказы", callback_data: "myorders" }],
      [
        { text: "⬅️ Назад", callback_data: cat ? `cat:${cat}` : "cat:__all" },
        { text: "🏠 Меню", callback_data: "menu" },
      ],
    ],
  };
}

/** Кабинет Анны: две кнопки продвижения (inline). */
export function cabinetKeyboard(): { inline_keyboard: { text: string; callback_data: string }[][] } {
  return {
    inline_keyboard: [
      [{ text: "🖼 Опубликовать пост с Аней", callback_data: "cab:promo_post" }],
      [{ text: "📊 Опубликовать опрос", callback_data: "cab:promo_poll" }],
      [{ text: "🎬 Опубликовать мультик", callback_data: "cab:cartoon" }],
      [{ text: "📋 План постов и опросов", callback_data: "cab:plan" }],
      [{ text: "📈 Статус канала", callback_data: "cab:status" }],
      [{ text: "⏸ Пауза автопостов", callback_data: "cab:pause" }],
      [{ text: "▶️ Продолжить автопосты", callback_data: "cab:resume" }],
      [{ text: "🎞 Опубликовать видео", callback_data: "cab:publish_video" }],
      [{ text: "🧾 Отчёт по заказам", callback_data: "cab:report" }],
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
