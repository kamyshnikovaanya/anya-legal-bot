# Подключение автосценария «ГАЙД» к боту

Модули: `src/gaid.ts` (чистая логика и конфиг), `src/gaidpay.ts` (оплата и выдача),
`src/gaidbot.ts` (Telegram-обвязка), `src/gaidwire.ts` (точки подключения).

Подключение — три короткие вставки в `src/index.ts`. Без деплоя.

## 1) Перехват текста

В `handleText()` (начало функции, после определения `lang`):

```ts
if (await gaidHandleText(chatId, userId, username, text)) return;
```

## 2) Диплинки /start

В `bot.command("start")`:

```ts
const payload = ctx.payload ?? "";
if (await gaidHandleStart(ctx.from!.id, ctx.chat.id, payload, ctx.from!.username || "")) return;
```

## 3) Инициализация зависимостей (один раз при старте)

```ts
initGaid({
  send: (chatId, text) => sendLong(chatId, text),
  sendDocument: (chatId, name, data, caption) => ctx.telegram.sendDocument(chatId, new InputFile(new Uint8Array(data)), { caption }),
  sendButtons: (chatId, text, buttons) =>
    ctx.telegram.sendMessage(chatId, text, {
      reply_markup: { inline_keyboard: [buttons.map((b) => [{ text: b.text, callback_data: b.callback }])] },
    }),
  notifyAdmin: (text) => sendLong(ADMIN_CHAT_ID, text),
  payPhone: () => payConfig(env).phone,
  payName: () => payConfig(env).name,
  payBank: () => payConfig(env).bank,
  listFnsIncomes: async () => (await newIncomes()).map((i) => ({ uuid: i.uuid, amount: i.amount, ts: i.ts })),
});
```

`listFnsIncomes` — независимое подтверждение по чекам «Мой налог». Если хук не передан,
подтверждение идёт по выписке (`statement`).

## 4) Кнопки (callback)

В обработчике `callback_query`:

```ts
if (await gaidHandleCallback(userId, chatId, ctx.callbackQuery.data)) return;
```

## 5) Планировщик (рядом с `sweepPayments()` в `/cron` и в интервале)

```ts
await gaidSweep();
```

`gaidSweep()` делает две вещи: сверяет оплаты по сценарию и выдаёт ссылки после
подтверждения; отправляет касания 24 ч и 72 ч и шаги прогрева.

## Переменные окружения

| Переменная | Назначение | Значение по умолчанию |
|---|---|---|
| `LEAD_MAGNET_URL` | ссылка на лид-магнит «5 форматов» | `https://bez-licza.spru.site/lead-5formats.pdf` |
| `LEAD_MAGNET_FILE` | локальный файл лид-магнита (если нет ссылки) | `/workspace/legal-products/lead_magnet_5formats.pdf` |
| `LEAD_MAGNET_ALT_FILE` | альтернатива «7 ошибок» | `/workspace/legal-products/lead_magnet_7errors.pdf` |
| `LEAD_MAGNET_VARIANT` | `5formats` (по умолчанию) или `7errors` | `5formats` |
| `PRODUCT_URL` | платный PDF | `https://bez-licza.spru.site/product.pdf` |
| `PRODUCT_FILE` | локальный файл платного PDF | `/workspace/legal-products/product_faceless_30.pdf` |
| `TEMPLATES_URL` | страница с шаблонами | `https://bez-licza.spru.site/templates/` |
| `TEMPLATES_ARCHIVE` | локальный архив шаблонов (в бот покупателю не выдаётся) | `/workspace/files/out/legal/shablony-rilsy.tar.gz` |
| `OFFER_URL` | текст оферты | `https://bez-licza.spru.site/offer.html` |
| `PAY_LINK_990` | платёжная ссылка на 990 ₽ (создаёт Анна) | пусто |
| `PAY_LINK` | запасное имя для ссылки 990 ₽ | пусто |
| `PAY_LINK_1490` | платёжная ссылка на 1 490 ₽; не задана — кнопки нет | пусто |
| `PRICE_PAGE` | страница с ценой | `https://bez-licza.spru.site/` |
| `GAID_BOT_DEEPLINK` | диплинк для Instagram | `t.me/anyakam_legal_bot?start=lead_magnet` |
| `GAID_ACCESS_LINK` | ссылка на облако для письма (если отличается от `PRODUCT_URL`) | пусто |
| `GAID_ACCESS_PAGE` | страница с 5 форматами в письме | `страница 3` |
| `GAID_ACCESS_WORD` | кодовое слово в письме | `доступ` |
| `GAID_PRICE` | цена полной версии | `990` |
| `GAID_NICHE_PRICE` | цена версии под нишу | `1490` |
| `GAID_ESCALATION_PER_DAY` | рост цены за полный день ожидания | `3000` |
| `GAID_PRODUCT_CODE` | код услуги в каталоге | `product_faceless_30` |
