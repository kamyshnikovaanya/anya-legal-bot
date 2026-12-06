import { Bot, InputFile } from "grammy";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { SERVICES, findService, servicesByCategory, detectOutOfScope, detectCategory, DISCLAIMER, ESCALATION_PER_DAY, CATEGORY_TITLES, type Category } from "./catalog";
import {
  createOrder, getOrder, getOrderByUser, updateOrder, listOrders, stats,
  isAdmin, setAdmin, loadAdmin, appendAnswer, openOrders, awaitingOrders, paidOrders, kvGet, kvSet,
  type Order,
} from "./db";
import { generateQuick, generateLong, generateFallback, transcribeAudio, describeImage, hasGroq, translate, detectLanguageLLM } from "./llm";
import { downloadTelegramFile, toMp3, extractAudio, extractFrames, extractTextFromFile } from "./media";
import { mainKeyboard, serviceCard, priceList, categoryKeyboard, serviceKeyboard, serviceActionKeyboard, languageKeyboard, cabinetKeyboard, areaKeyboard } from "./texts";
import { calcStep } from "./calcroute";
import { activeSub, chargeSub, startSub, closeExpiredSubs, subsToRemind, markSubReminded, subLine, fmtDate as subDate } from "./subs";
import { startFlow, getFlow, clearFlow, saveAnswers } from "./state";
import { degradedLegalAnswer, fillMissingBlocks as fillMissingBlocksShared, normsForTopic } from "./degrade";
import { splitText } from "./split";
import { validateAnswer, cautiousAnswer, templatePrompt, type AnswerKind } from "./answerTemplate";
import { findPayment, findPaymentForOrder, markMatched, parseStatementFile, parseText, addStatement, statementSummary } from "./statement";
import { fetchIncoming, isSeen, markSeen, sberConfigured } from "./sber";
import { isProcessed, markProcessed, payKey } from "./idempotency";
import { priceForOrder, waitingDays, payableTotal, moneyFmt, quotedTotal, escalationNotice, growthNotice, priceLadder, round2 } from "./pricing";
import { receiptData, buildReceiptPdf, receiptText } from "./receipt";
import { detectKind, looksLikeStatement, textLooksLikeStatement, buildRequestText, clipForBrief, RECOGNIZE_FAILED, IMAGE_FAILED } from "./incoming";
import {
  detectLanguage, paymentLine, payConfig, t, unsupportedLangReply,
  replyForKind as replyForKindLocalized, langLabel, LANG_NAMES, SUPPORTED, type Lang,
} from "./i18n";
import { bio, bioShort, NAME_FULL } from "./bio";
import {
  CHANNEL_ID, parseAdminIntent, planText, channelStatus, channelStats, isPaused, pauseChannel, resumeChannel,
  publishPost, publishPoll, runAutoPost, runAutoPoll, runAutoCartoon, CONTENT_PLAN, POLL_PLAN,
  recordChannelPost, recordPollVote, CHANNEL_LINK,
} from "./channel";
import { areaList, areasWithoutPost, publishAreaPost, publishAreaPoll } from "./areas";
import { runChannelGuard, guardStatus, GUARD_ALERT_CHAT_ID, type GuardDeps } from "./guard";
import { profileList, profilePending, publishProfilePost, PROFILE_KINDS, type ProfileKind } from "./profile";
import {
  publishPromoPost,
  publishPromoPoll,
  proposePostIdea,
  proposePollIdea,
  proposePollIdeaFresh,
  rejectPostIdea,
  rejectPollIdea,
  rememberChannelText,
  type PostIdea,
  type PollIdea,
} from "./promo";
import {
  proposeCartoonIdea,
  publishCartoon,
  rejectCartoonIdea,
  loadPreview,
  clearPreview,
  type CartoonIdea,
} from "./cartoon";
import { pickArea } from "./promo";
import { pickImage } from "./pool";
import { postTopicFrom, pollTopicFrom, isBarePostCommand, isBarePollCommand, isYes, isNo } from "./cmdparse";
import { fiscalStatusText, fiscalSmsStart, fiscalSmsCode, registerOrderReceipt, newIncomes, markIncomeSeen } from "./fiscal";
import { lawyerSystem, loadHistory, saveTurn, historyText, checkQuality, qualityFixPrompt } from "./lawyer";
import {
  normsPrompt,
  citationWarning,
  inventedActs,
  inventedActsPrompt,
  stripInventedActs,
  citationFixPrompt,
  duplicateFixPrompt,
  duplicateCitations,
  unverifiedCitations,
  attachSources,
  sourcesBlock,
} from "./lawbase";
import { sanitizePost } from "./posttext";
import { matchOrderByAmount, acceptableAmounts } from "./ordermatch";
import { menuAction } from "./menu";
import { parseClientClaim, matchClientClaim } from "./clientpay";
import { looksLikeBankNotice, parseBankNotice } from "./sms";
import { robokassaConfig, paymentLink } from "./robokassa";
import { createPayApp } from "./payroutes";
import { findLawyersInCity, geocodeCity, lawyerIntent, lawyersReply } from "./lawyers";

/** Идея, которую бот предложил Анне и ждёт подтверждения. */
const pendingPost = new Map<number, PostIdea>();
const pendingPoll = new Map<number, PollIdea>();
const pendingCartoon = new Map<number, CartoonIdea>();

function ideaKeyboard(ok: string, other: string): any {
  return {
    inline_keyboard: [
      [{ text: "✅ Опубликовать", callback_data: ok }],
      [{ text: "🎲 Другая тема", callback_data: other }],
      [{ text: "❌ Отмена", callback_data: "cab:menu" }],
    ],
  };
}

async function offerPostIdea(chatId: number) {
  const idea = await proposePostIdea();
  pendingPost.set(chatId, idea);
  const title = CATEGORY_TITLES[idea.cat].replace(" — услуги", "");
  await bot.api.sendMessage(
    chatId,
    `🖼 Предлагаю новый пост\n\nТема: ${idea.topic}\nОтрасль: ${title}\nО чём: ${idea.summary}\n\nПубликуем?`,
    { reply_markup: ideaKeyboard("cab:post_ok", "cab:post_new") },
  );
}

/** Рендер мультика идёт отдельным процессом, чтобы бот отвечал сразу. */
function startCartoonRender(chatId: number, idea: CartoonIdea) {
  bot.api
    .sendMessage(chatId, "🎬 Запустила рендер мультика: ролик с озвучкой и субтитрами будет готов примерно через минуту. Сначала пришлю его вам на просмотр.")
    .catch(() => {});
  try {
    const proc = Bun.spawn(
      ["bun", "run", "/app/src/cartoonjob.ts", idea.cat, idea.topic, String(chatId), process.env.CARTOON_AUTO_PUBLISH === "1" ? "publish" : "preview"],
      {
      cwd: "/app",
      env: { ...process.env } as any,
      stdout: "ignore",
      stderr: "ignore",
        stdin: "ignore",
      },
    );
    proc.unref();
  } catch (e) {
    bot.api.sendMessage(chatId, `⚠️ Не удалось запустить рендер: ${(e as Error).message}`).catch(() => {});
  }
}

async function offerCartoonIdea(chatId: number) {
  const idea = await proposeCartoonIdea();
  pendingCartoon.set(chatId, idea);
  const title = CATEGORY_TITLES[idea.cat].replace(" — услуги", "");
  await bot.api.sendMessage(
    chatId,
    `🎬 Предлагаю новый мультик\n\nТема: ${idea.topic}\nОтрасль: ${title}\n\nРолик 1080×1920 с 3D-кадрами, субтитрами и озвучкой. Публикуем?`,
    { reply_markup: ideaKeyboard("cab:cartoon_ok", "cab:cartoon_new") },
  );
}

async function offerPollIdea(chatId: number) {
  const idea = await proposePollIdeaFresh();
  pendingPoll.set(chatId, idea);
  await bot.api.sendMessage(
    chatId,
    `📊 Предлагаю новый опрос\n\nВопрос: ${idea.q}\nВарианты:\n${idea.opts.map((o) => `• ${o}`).join("\n")}\n\nПубликуем?`,
    { reply_markup: ideaKeyboard("cab:poll_ok", "cab:poll_new") },
  );
}

const BOT_TOKEN = process.env.BOT_TOKEN || "";
const ADMIN_ID = Number(process.env.ADMIN_CHAT_ID || "0");
/** Аккаунт Анны (владелец канала и бота). */
const OWNER_ID = Number(process.env.OWNER_ID || "1217442867");
const DATA_DIR = process.env.DATA_DIR || "/data";
const BOT_NAME = "Юрист Анна · Мурманск";

if (!BOT_TOKEN) throw new Error("BOT_TOKEN is not set");

// Бот не должен падать от сетевых таймаутов модели: логируем и продолжаем работу.
process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e));
process.on("uncaughtException", (e) => console.error("[uncaughtException]", e));

const bot = new Bot(BOT_TOKEN);
const app = new Hono();

/* ---------- helpers ---------- */

const money = (n: number) => moneyFmt(n);

function userLang(userId: number): Lang {
  const v = kvGet(`lang:${userId}`);
  return (v as Lang) || "ru";
}
function setUserLang(userId: number, l: Lang) {
  kvSet(`lang:${userId}`, l);
}

/**
 * Доступ к развёрнутым ответам после оплаты: пока заказ оплачен и не истёк
 * срок работы по нему (deadline_at, три дня с оплаты). Дальше — новая оплата
 * или абонемент: одна оплата не открывает ответы навсегда.
 */
function hasPaidOrder(userId: number): boolean {
  const now = Date.now();
  return listOrders().some(
    (o) =>
      o.user_id === userId &&
      (o.status === "paid" || o.status === "issued") &&
      !!o.paid_at &&
      (o.deadline_at ? now < o.deadline_at : now - o.paid_at < 3 * 86_400_000),
  );
}

function isAdminUser(userId: number): boolean {
  if (ADMIN_ID && userId === ADMIN_ID) return true;
  if (OWNER_ID && userId === OWNER_ID) return true;
  return isAdmin(userId);
}

/**
 * Длинный ответ: режем на части по 3500 символов.
 * Клавиатуру (reply_markup) вешаем только на ПЕРВЫЙ чанк — иначе Telegram
 * покажет её дважды, а на второй части кнопка «повиснет» без текста.
 */
async function sendLong(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  const chunks = splitText(text);
  for (let i = 0; i < chunks.length; i++) {
    const extraForChunk: Record<string, unknown> = { ...extra };
    if (i > 0) delete extraForChunk.reply_markup;
    await bot.api.sendMessage(chatId, chunks[i], extraForChunk as any);
  }
}

/**
 * Селфи Анны в разделе «Обо мне».
 * Файл приходит из репозитория (assets/anna_selfie.jpg → $DATA_DIR/anna_selfie.jpg).
 * Если его нет — показываем обычный портрет (anna.jpg). Ответ всегда картинкой.
 */
async function sendSelfie(chatId: number, lang: Lang) {
  const selfie = process.env.ANNA_SELFIE || "/data/anna_selfie.jpg";
  const fallback = "/data/anna.jpg";
  const caption = NAME_FULL;
  for (const p of [selfie, fallback]) {
    try {
      await bot.api.sendPhoto(chatId, new InputFile(p), { caption });
      return;
    } catch (e) {
      console.error("sendSelfie:" + p, (e as Error).message);
    }
  }
  // Файла нет — не молчим: отвечаем текстом.
  await sendLong(chatId, caption);
}

/** Ответ на любую ошибку: клиент никогда не остаётся без реакции. */
async function safeError(chatId: number, withMenu = false) {
  try {
    await bot.api.sendMessage(chatId, "Что-то пошло не так, попробуйте ещё раз.");
    if (withMenu) await sendMenu(chatId);
  } catch {
    /* чат недоступен — молча выходим */
  }
}

async function sendMenu(chatId: number) {
  const admin = isAdminUser(chatId);
  await bot.api.sendMessage(chatId, "Меню:", { reply_markup: mainKeyboard(admin) as any });
  if (admin) {
    await bot.api.sendMessage(chatId, "👩‍💼 Кабинет Анны — публикации в канал:", {
      reply_markup: { inline_keyboard: [[{ text: "👩‍💼 Открыть кабинет Анны", callback_data: "cab:menu" }]] } as any,
    });
  }
}

/**
 * Интерфейсный текст с учётом языка клиента.
 * Если клиент пишет на языке вне списка интерфейса (итальянский, польский, турецкий),
 * русский текст переводится на его язык через LLM.
 */
async function ui(lang: Lang, userId: number | undefined, key: string, vars: Record<string, string | number> = {}): Promise<string> {
  const base = t(lang, key, vars);
  const custom = userId ? kvGet(`lang:${userId}`) || "" : "";
  if (!custom) return base;
  return await localized(base, lang, custom);
}

/**
 * Локализация готовых русских текстов (карточка услуги, прайс).
 * Перевод кэшируется в kv, оригинал не меняется.
 */
async function localized(text: string, lang: Lang, custom?: string, budgetMs = 0): Promise<string> {
  const target = custom || (lang && lang !== "ru" ? LANG_NAMES[lang] : "");
  if (!target) return text;
  const key = `tr:${target}:${text.slice(0, 80)}:${text.length}`;
  const cached = kvGet(key);
  if (cached) return cached;
  try {
    const p = translate(text, target);
    // Долгий перевод не должен держать ответ клиенту: не успели — отдаём русский текст.
    const out = budgetMs
      ? await Promise.race([p, new Promise<string | null>((r) => setTimeout(() => r(null), budgetMs))])
      : await p;
    if (out && out.length > 10) {
      kvSet(key, out);
      return out;
    }
  } catch {
    /* остаёмся на русском */
  }
  return text;
}

/** Текст услуги по кнопке меню или по названию. */
function matchService(text: string): string | null {
  const tt = text.trim().toLowerCase().replace(/ё/g, "е");
  for (const s of SERVICES) {
    if (tt.includes(s.title.toLowerCase())) return s.code;
    if (tt.includes(s.code.toLowerCase())) return s.code;
  }
  // Уточнение по отрасли права: выбираем услугу внутри названной отрасли.
  const cat = detectCategory(tt);
  if (cat) {
    const words = tt.split(/[^a-zа-яё]+/).filter((w) => w.length > 3);
    let best: { code: string; score: number } | null = null;
    for (const s of SERVICES.filter((x) => x.category === cat)) {
      const hay = `${s.title} ${s.short}`.toLowerCase().replace(/ё/g, "е");
      let score = 0;
      for (const w of words) {
        const stem = w.slice(0, Math.max(4, Math.floor(w.length * 0.8)));
        if (hay.includes(stem)) score += 1;
      }
      if (score > 0 && (!best || score > best.score)) best = { code: s.code, score };
    }
    if (best) return best.code;
  }
  const aliases: Record<string, string> = {
    "консультация": "consult30", "консультацию": "consult30", "консультации": "consult30",
    "срочно": "urgent", "срочная": "urgent",
    "проверка договора": "docs_review", "проверить договор": "docs_review", "проверьте договор": "docs_review",
    "договор": "corp_contract",
    "претензия": "docs_claim", "жалоба": "docs_claim", "претензию": "docs_claim", "иск": "docs_claim",
    "документ": "docs_custom", "составить документ": "docs_custom", "написать документ": "docs_custom",
    "шаблон": "docs_template",
    "банк": "fin_bank", "кредит": "fin_credit",
    "орган": "admin_officer",
    "письменная": "consult_doc", "письменную": "consult_doc", "по документу": "consult_doc",
    "договор аренды": "housing_rent", "аренда": "housing_rent", "с арендодателем": "housing_rent",
    "увольнение": "labor_dismiss", "уволили": "labor_dismiss", "зарплата": "labor_dismiss",
    "трудовой договор": "labor_contract",
    "завещание": "inherit_will", "наследство": "inherit_open",
    "развод": "family_divorce", "алименты": "family_alimony",
    "дтп": "traffic_accident", "авария": "traffic_accident", "оасаго": "traffic_accident",
    "возврат": "consumer_refund", "некачественн": "consumer_refund",
    "регистрация": "corp_registration", "ооо": "corp_registration", "ип": "corp_registration",
    "взыскание долга": "corp_debt", "долг": "corp_debt",
    "налог": "tax_consult", "проверка фнс": "tax_check",
    "контрагент": "check_basic", "проверка контрагента": "check_basic",
    "дтп экспертиза": "traffic_expertise",
    "медицинск": "medical_claim", "врач": "medical_claim",
    "международн": "intl_consult", "иностранн": "intl_contract",
    "земел": "land_dispute", "эколог": "env_eco",
    "авторск": "ip_rights", "товарн знак": "ip_rights",
    "выселение": "housing_communal", "управляющ": "housing_communal",
    "уголово": "criminal_review", "уголовн": "criminal_review",
    "административн": "admin_fine", "штраф": "admin_fine",
    "бесплатная диагностика": "diag", "диагностика": "diag",
  };
  for (const [k, code] of Object.entries(aliases)) if (tt.includes(k)) return code;
  return null;
}

/* ---------- бриф ---------- */

async function beginService(chatId: number, userId: number, username: string, code: string, lang: Lang) {
  const svc = findService(code);
  if (!svc) return;
  const owner = isAdminUser(userId);
  // Повторное нажатие кнопки не должно плодить заказы: если по этой услуге уже есть
  // открытый заказ моложе суток — продолжаем его, а не создаём новый.
  const existing = listOrders()
    .filter((o) => o.user_id === userId && o.service_code === code && Date.now() - Number(o.created_at) < 86400000)
    .sort((a, b) => b.id - a.id)[0];
  if (existing) {
    if (existing.status === "issued" || existing.status === "paid") {
      // Услуга уже оказана — новый заказ не создаём: предлагаем новый разбор в том же заказе.
      kvSet(`diagwait:${userId}`, "1");
      await sendLong(
        chatId,
        `Заказ #${existing.id} по этой услуге уже готов — новый заказ не создаю.\nЕсли ситуация изменилась или нужен другой вопрос, опишите его одним сообщением — сделаю разбор в рамках того же заказа.`,
      );
      return;
    }
    await sendLong(chatId, `Заказ #${existing.id} по этой услуге уже открыт — продолжаю по нему.`);
    if (!getFlow(userId)) startFlow(userId, code, "base");
    await askQuestion(chatId, userId, lang);
    return;
  }
  const order = createOrder(userId, username, code, owner ? 0 : svc.price, lang);
  updateOrder(order.id, { status: "draft" });
  startFlow(userId, code, "base");
  if (owner) {
    await sendLong(chatId, `👩‍💼 Для вас, как владелицы бота, «${svc.title}» — бесплатно (тест-драйв). Отвечаю на вопросы брифа и сразу приступаю.`);
    await askQuestion(chatId, userId, lang);
    return;
  }
  if (svc.price > 0) {
    await notifyAdmin(
      `🛒 Новая продажа: заказ #${order.id} — «${svc.title}», ${money(svc.price)}.\nКлиент: ${username || "id " + userId}.\nТекущая сумма с учётом дней ожидания — ${money(payableTotal(order))}.`,
    );
  }
  const warn = svc.price > 0
    ? await localized("\n\nВ сумме есть уникальные копейки — по ним я точно вижу ваш перевод.", lang)
    : "";
  await sendLong(chatId, await ui(lang, userId, "order_created", { id: order.id }) + warn + "\n\n" + serviceCard(code));
  await askQuestion(chatId, userId, lang);
}

async function askQuestion(chatId: number, userId: number, lang: Lang) {
  const flow = getFlow(userId);
  if (!flow) return;
  const svc = findService(flow.serviceCode);
  if (!svc) return;
  const q = svc.questions[flow.step];
  if (!q) return finishBrief(chatId, userId, lang);
  await sendLong(chatId, await ui(lang, userId, "question", { n: flow.step + 1, total: svc.questions.length, q: q.q }));
}

async function finishBrief(chatId: number, userId: number, lang: Lang) {
  const flow = getFlow(userId);
  if (!flow) return;
  const order = getOrderByUser(userId);
  if (!order) return;
  const svc = findService(flow.serviceCode)!;
  saveAnswers(order.id, flow.answers);
  if (order.base_price === 0) {
    updateOrder(order.id, { status: "paid", paid_at: Date.now(), price: 0 });
    await sendLong(
      chatId,
      isAdminUser(userId)
        ? "✅ Бриф собран. Для вас, как владелицы, — бесплатно, приступаю к работе."
        : "✅ Бриф собран. Бесплатная диагностика — приступаю к разбору.",
    );
    await startWork(chatId, order.id);
    return;
  }
  const total = payableTotal(order);
  updateOrder(order.id, { status: "awaiting", price: total });
  const cfg = payConfig();
  const text = await ui(lang, userId, "answers_done", {
    id: order.id,
    sum: money(total),
    pay: paymentLine(total) + (cfg.bank ? `, ${cfg.bank}` : "") + ".",
  });
  const warn2 = await localized(
    `\n\n${escalationNotice(total)} Сумма фиксируется в момент оплаты.`,
    lang,
  );
  // Если подключён платёжный провайдер с вебхуком — даём клиенту ссылку на оплату:
  // бот узнает об оплате сам, без выписки. Сумма в ссылке — с уникальными копейками заказа.
  const link = providerPayLink(order.id, total);
  const kb: any[] = [];
  if (link) kb.push([{ text: "💳 Оплатить картой или через СБП", url: link }]);
  kb.push([{ text: "✅ Я оплатил", callback_data: `paid:${order.id}` }]);
  await sendLong(chatId, text + warn2, {
    reply_markup: { inline_keyboard: kb },
  });
}

/**
 * Ссылка на оплату через провайдера (сейчас — Robokassa) с номером заказа
 * в Shp_order_id/InvId: по нему вебхук однозначно понимает, какой заказ оплачен.
 */
function providerPayLink(orderId: number, total: number): string | null {
  if (!robokassaConfig()) return null;
  const link = paymentLink(total, orderId, `Услуги юриста, заказ №${orderId}`, { Shp_order_id: String(orderId) });
  return link?.url ?? null;
}

/* ---------- оплата ---------- */

async function checkPayment(chatId: number, userId: number, orderId: number, lang: Lang) {
  const order = getOrder(orderId);
  if (!order) return;
  if (order.paid_at) {
    await sendLong(chatId, await ui(lang, userId, "paid_ok"));
    await sendReceipt(chatId, orderId);
    return;
  }
  const total = payableTotal(order);
  const row = findPaymentForOrder(order.base_price, total, order.created_at, ESCALATION_PER_DAY, order.kopecks ?? 0, order.id);
  if (!row) {
    await sendLong(chatId, (await ui(lang, userId, "paid_not_found", { sum: money(total) })) + "\n\n" + growthNotice(order));
    await notifyAdmin(`⚠️ Клиент нажал «Я оплатил», но перевод на ${money(total)} по заказу #${orderId} не найден в выписке.`);
    return;
  }
  markMatched(row.id);
  await confirmPayment(order, row.amount, "сверка по выписке");
}

/** Уведомление Анны о событии по заказу: сумма и номер заказа. */
async function notifyAdmin(text: string) {
  if (!ADMIN_ID) return;
  try {
    await sendLong(ADMIN_ID, text);
  } catch {
    /* уведомление не критично */
  }
}

async function sendReceipt(chatId: number, orderId: number) {
  const order = getOrder(orderId);
  if (!order) return;
  if (order.base_price <= 0) return; // услуги владелицы — без чека
  const data = receiptData(order);
  await sendLong(chatId, receiptText(data));
  try {
    const pdf = await buildReceiptPdf(data);
    await bot.api.sendDocument(chatId, new InputFile(Buffer.from(pdf), `check_${orderId}.pdf`));
  } catch {
    /* pdf не критичен */
  }
}

/** Чек в «Мой налог» по оплаченному заказу + уведомление Анне. */
async function fiscalForOrder(orderId: number) {
  const order = getOrder(orderId);
  if (!order || !order.paid_at || order.base_price <= 0) return;
  // Тестовый режим: чеки не выбиваются (используется при прогоне сценариев).
  if (process.env.FISCAL_DISABLED === "1") {
    console.log("fiscalForOrder: пропущено (FISCAL_DISABLED=1), заказ", orderId);
    return;
  }
  const svc = findService(order.service_code);
  const amount = order.price || order.base_price;
  const r = await registerOrderReceipt({
    orderId,
    amount,
    service: svc ? svc.title : order.service_code,
    paidAt: order.paid_at,
  });
  if (r.ok) {
    try {
      await sendLong(
        order.user_id,
        `🧾 Чек зарегистрирован в «Мой налог»${r.uuid ? ` (УИД ${r.uuid})` : ""}.` + (r.printUrl ? `\nПечатная форма: ${r.printUrl}` : ""),
      );
    } catch {
      /* клиент мог заблокировать бота */
    }
    try {
      await sendLong(ADMIN_ID, `🧾 Чек ФНС по заказу #${orderId}: ${money(amount)}, УИД ${r.uuid || "—"}${r.printUrl ? `\n${r.printUrl}` : ""}`);
    } catch {
      /* не критично */
    }
  } else {
    // Статус НПД ещё не подтверждён ФНС — фиктивный чек не рисуем:
    // клиенту говорим, что чек придёт после подтверждения статуса.
    try {
      await sendLong(
        order.user_id,
        `🧾 Чек в «Мой налог» по заказу #${orderId} пока не зарегистрирован: статус самозанятости ещё не подтверждён ФНС.\n` +
          `Как только статус подтвердится, чек на ${money(amount)} будет сформирован автоматически и придёт сюда.`,
      );
    } catch {
      /* клиент мог заблокировать бота */
    }
    try {
      await sendLong(ADMIN_ID, `⚠️ Чек ФНС по заказу #${orderId} не отправлен: ${r.error}`);
    } catch {
      /* не критично */
    }
  }
}

/* ---------- работа по заказу ---------- */

async function startWork(chatId: number, orderId: number) {
  const order = getOrder(orderId);
  if (!order) return;
  // «Нет оплаты — нет услуги»: платную услугу не начинаем без подтверждённой
  // оплаты. Любой путь выдачи (вебхук, сверка выписки, ручная команда) — здесь.
  if (order.base_price > 0 && !order.paid_at) {
    console.error(`startWork: заказ #${orderId} без оплаты — работа не выдаётся`);
    try {
      await sendLong(
        chatId,
        `⏳ Заказ #${orderId}: работа начнётся после поступления оплаты. Сейчас к оплате — ${money(payableTotal(order))}.`,
      );
    } catch {
      /* клиент мог заблокировать бота */
    }
    return;
  }
  const svc = findService(order.service_code);
  if (!svc) return;
  const answers = safeJson(order.answers);
  const brief = Object.entries(answers)
    .map(([k, v]) => `— ${k}: ${String(v).slice(0, 1200)}`)
    .join("\n");
  const lang = (order.lang as Lang) || "ru";
  const basis = svc.basis.length ? svc.basis.join("; ") : "";
  const prompt =
    `${svc.brief}\n\n` +
    `Правовое основание (обязательно укажи в ответе со ссылкой на закон, статью, часть, пункт): ${basis}\n\n` +
    `Данные клиента:\n${brief}\n\n` +
    `Дай большой развёрнутый ответ по структуре, без сокращений.`;
  const sys =
    lawyerSystem("ru") +
    templatePrompt("full", "ru") +
    normsPrompt(`${svc.title} ${svc.brief} ${brief}`);
  let draft = "";
  // Жёсткий лимит времени: клиент не должен ждать вечно. 90 с на ответ, 60 с на перегенерацию.
  try {
    const res = await generateLong(sys, prompt, 120_000);
    draft = sanitizePost(res?.text || "");
    // Если модель сослалась на нормы, которых нет в проверенной базе, — перегенерируем с уточнением.
    const bad = unverifiedCitations(draft);
    const dups = duplicateCitations(draft);
    const inv = inventedActs(draft);
    if (bad.length || dups.length || inv.length) {
      const fixed = await generateLong(
        sys + citationFixPrompt(bad) + duplicateFixPrompt(dups) + inventedActsPrompt(inv),
        prompt,
        60_000,
      );
      const cand = sanitizePost(fixed?.text || "");
      if (
        cand &&
        cand.trim().length >= 200 &&
        (unverifiedCitations(cand).length < bad.length ||
          inventedActs(cand).length < inv.length ||
          (duplicateCitations(cand).length < dups.length && !unverifiedCitations(cand).length))
      ) {
        draft = cand;
      }
    }
    if (!draft || draft.length < 200) {
      // Страховка: Groq мог не ответить (лимит/таймаут) — берём запасного провайдера.
      const fb = await generateFallback(sys, prompt, 60_000);
      if (fb && fb.text && fb.text.length >= 200) draft = sanitizePost(fb.text);
    }
    draft = stripInventedActs(draft);
    const q2 = checkQuality(draft);
    if (q2.issues.length) {
      try {
        const fixed2 = await generateLong(sys + qualityFixPrompt(q2), prompt, 120_000);
        const cand2 = sanitizePost(fixed2?.text || "");
        if (cand2 && checkQuality(cand2).issues.length < q2.issues.length) draft = stripInventedActs(cand2);
      } catch {
        /* оставляем как есть */
      }
    }
    draft = attachSources(draft);
    const src2 = sourcesBlock(draft);
    if (src2) draft += src2;
  } catch (e) {
    console.error("order generate", e);
  }
  if (!draft || draft.length < 40) {
    draft =
      "Материал по заказу готовится, но разбор не отобразился сразу — попробуйте обновить заказ через «Мои заказы», " +
      "либо напишите мне, и я завершу разбор вручную.";
  } else {
    // Полный ответ по заказу проверяем по шаблону: 14 блоков, «Оговорка»,
    // «Что уточнить», полные реквизиты норм. Не прошёл — пишем Анне в лог
    // и отдаём осторожный ответ без выдуманных номеров.
    const v = validateAnswer(draft, "full");
    if (!v.ok) {
      await notifyAdmin(
        `⚠️ Полный ответ по заказу #${orderId} не прошёл проверку шаблона.\n` +
          `Не хватает блоков: ${v.missing.join(", ") || "—"}\n` +
          `Порядок нарушен: ${v.order.join(", ") || "—"}\n` +
          `Проблемы со ссылками: ${v.citations.slice(0, 3).join(" | ") || "—"}\n` +
          `Обещания: ${v.guarantees.join(", ") || "—"}`,
      );
      draft = cautiousAnswer(`${svc.title} ${brief}`.slice(0, 120), "full", "ru");
    }
  }
  const text = `${citationWarning(draft)}\n\n${DISCLAIMER}`;
  updateOrder(orderId, { result: text, status: "issued", deadline_at: Date.now() + 3 * 86400000 });
  const out = await localized(text, lang);
  // Бесплатная диагностика: после разбора сразу предлагаем платные услуги с ценами.
  const freeSvc = findService(String(order.service_code || ""));
  if (freeSvc && freeSvc.price === 0) {
    const picks = ["consult30", "consult_doc", "urgent"]
      .map((c) => findService(c))
      .filter((s): s is NonNullable<ReturnType<typeof findService>> => !!s && s.price > 0);
    const list = picks.map((s) => `• ${s.title} — ${money(s.price)}`).join("\n");
    await sendLong(chatId, `Готово — разбор по заказу #${orderId}:\n\n${out}`);
    await sendLong(
      chatId,
      `—————\nЕсли нужна помощь дальше, вот платные услуги:\n${list}\nОплата — только после подтверждения оплаты; по каждой услуге сначала покажу цену и порядок работы.`,
      { reply_markup: { inline_keyboard: [[{ text: "⚖️ Выбрать услугу", callback_data: "cat:__all" }]] } as any },
    );
    return;
  }
  await sendLong(chatId, `Готово — материал по заказу #${orderId}:\n\n${out}`);
}

function safeJson(s: string): Record<string, string> {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}

/* ---------- кабинет: команды Анны ---------- */

/** Отчёт для Анны: заказы, оплаты, канал. Только по данным базы, без выдумок. */
function reportText(): string {
  const s = stats();
  const paid = paidOrders();
  const awaiting = awaitingOrders();
  const open = openOrders();
  const paidSum = paid.reduce((a, o) => a + (o.price || 0), 0);
  const lines = [
    "🧾 Отчёт по заказам",
    `Всего заказов: ${s.total}`,
    `Оплачено: ${s.paid} (сумма ${moneyFmt(paidSum)})`,
    `Ожидают оплаты: ${awaiting.length}`,
    `Открытых заказов: ${open.length}`,
    `Клиентов: ${s.clients}`,
    "",
    "📢 Канал: " + CHANNEL_ID + " — https://t.me/anna_legal_help",
    `Автопосты: ${isPaused() ? "на паузе" : "работают"}`,
  ];
  if (awaiting.length) {
    lines.push("", "Ожидают оплаты (сумма к оплате с учётом роста):");
    for (const o of awaiting.slice(0, 20)) {
      lines.push(
        `• #${o.id} ${findService(o.service_code)?.title || o.service_code} — ${moneyFmt(payableTotal(o))}` +
          ` (база ${moneyFmt(o.base_price || 0)}, дней ожидания ${waitingDays(o.created_at, Date.now())})`,
      );
    }
  }
  if (paid.length) {
    lines.push("", "Оплачены и ждут выдачи:");
    for (const o of paid.slice(0, 20)) {
      lines.push(`• #${o.id} ${findService(o.service_code)?.title || o.service_code} — ${moneyFmt(o.price || 0)}`);
    }
  }
  return lines.join("\n");
}

async function handleAdminIntent(chatId: number, text: string): Promise<boolean> {
  const lowText = (text || "").toLowerCase().trim();

  // Ответ на предложенную идею словами: «да / публикуй» или «нет / другая тема».
  const yes = isYes(lowText);
  const other = isNo(lowText);
  const cancel = /^(отмена|отмени|стоп|не надо|не нужно|потом)/.test(lowText);
  const pending = pendingPost.has(chatId) ? "post" : pendingPoll.has(chatId) ? "poll" : pendingCartoon.has(chatId) ? "cartoon" : "";
  if (pending && (yes || other || cancel)) {
    const map = pending === "post" ? pendingPost : pending === "poll" ? pendingPoll : pendingCartoon;
    const idea: any = map.get(chatId);
    if (cancel) {
      map.delete(chatId);
      await sendLong(chatId, "Ок, отменила. Скажите «пост», «опрос» или «мультик», когда понадобится.");
      return true;
    }
    if (yes) {
      map.delete(chatId);
      if (pending === "post") {
        await sendLong(chatId, "Публикую пост с картинкой Анны…");
        const r = await publishPromoPost(bot, idea);
        await sendLong(chatId, `✅ Пост опубликован (сообщение ${r.id}).\nТема: ${r.topic}\nОтрасль: ${CATEGORY_TITLES[r.cat]}`);
      } else if (pending === "poll") {
        const r = await publishPromoPoll(bot, idea);
        await sendLong(chatId, `✅ Опрос опубликован (сообщение ${r.id}).\nВопрос: ${r.question}`);
      } else {
        startCartoonRender(chatId, idea);
      }
      return true;
    }
    // другая тема
    map.delete(chatId);
    if (pending === "post") {
      rejectPostIdea(idea.topic);
      await sendLong(chatId, "Ищу другую тему…");
      await offerPostIdea(chatId);
    } else if (pending === "poll") {
      rejectPollIdea(idea.q);
      await sendLong(chatId, "Ищу другой вопрос…");
      await offerPollIdea(chatId);
    } else {
      rejectCartoonIdea(idea.topic);
      await sendLong(chatId, "Ищу другую тему…");
      await offerCartoonIdea(chatId);
    }
    return true;
  }

  // Просьба словами без конкретной темы — бот сам предлагает идею.
  if (/(^|\s)(пост|посты|заметк)/.test(lowText) && !/пост по отрасли|посты о канале|посты по всем|пост о канале|^пост[:\s]|пост про |пост о |пост на тему/.test(lowText) && !/(сделай|создай|напиши|опубликуй|запости|подготовь|сгенерируй)\s+(мне\s+)?(пост|заметку|публикацию)/.test(lowText) && lowText.length < 60 && !postTopicFrom(text)) {
    await sendLong(chatId, "Придумываю тему, которой ещё нет в канале…");
    await offerPostIdea(chatId);
    return true;
  }
  if (/(^|\s)опрос/.test(lowText) && !/опрос по отрасли|опрос[:\s]|опрос про /.test(lowText) && lowText.length < 60) {
    await sendLong(chatId, "Ищу вопрос, которого ещё не было в канале…");
    await offerPollIdea(chatId);
    return true;
  }

  // Команды по мультикам — выполняются сразу, без кнопок.
  if (/(передел|заново|не нравится|не понрав|не так|другой мультик|ещё раз|еще раз)/.test(lowText) && /(мультик|ролик|видео|озвучк|субтитр|фон)/.test(lowText)) {
    const prev = loadPreview();
    if (prev) {
      // Ничего не удаляем: старый черновик остаётся в чате, просто выпускаем новый.
      clearPreview();
      await sendLong(chatId, "🔁 Переделываю мультик: другой текст, другие кадры и новая озвучка.");
      startCartoonRender(chatId, { cat: prev.cat, topic: prev.topic, image: pickImage(prev.topic, prev.cat) });
    } else {
      await sendLong(chatId, "Черновика нет — сделаем новый мультик.");
      await offerCartoonIdea(chatId);
    }
    return true;
  }
  // «другая тема / другой пост / переделай пост» — предлагаю новую тему.
  if (/(другая тема|другую тему|другой пост|другая идея|другую идею|переделай пост|переделать пост|не нравится пост|ещё тему|еще тему)/.test(lowText)) {
    await sendLong(chatId, "Ищу тему, которой ещё не было в канале…");
    await offerPostIdea(chatId);
    return true;
  }

  // Мультик по её теме — сразу в работу, без лишних вопросов.
  const cartTopic = text.match(/(?:мультик|ролик|видео)\s*(?:про|о|об|на тему|:)\s*(.+)/i);
  if (cartTopic && !/опрос|пост/.test(lowText)) {
    const topic = cartTopic[1].trim().replace(/[.!?]+$/, "").slice(0, 90);
    const cat = detectCategory(topic) || pickArea();
    await sendLong(chatId, `🎬 Делаю мультик на вашу тему: «${topic}».\nОтрасль: ${CATEGORY_TITLES[cat]}.\nПришлю черновик примерно через минуту — с кнопками «Опубликовать в канал» и «Переделать».`);
    startCartoonRender(chatId, { cat, topic, image: pickImage(topic, cat) });
    return true;
  }
  // Просьба «сделай мультик» без темы — тему придумываю сама и сразу запускаю рендер.
  if (/(сделай|сними|запиши|нужен|давай|создай|опубликуй|запусти)?\s*(мультик|ролик|видео)/.test(lowText) && !/опрос|пост/.test(lowText)) {
    const idea = await proposeCartoonIdea();
    pendingCartoon.set(chatId, idea);
    await sendLong(
      chatId,
      `🎬 Тема, которой ещё не было в канале: «${idea.topic}»\nОтрасль: ${CATEGORY_TITLES[idea.cat]}\n\nУже делаю — черновик пришлю примерно через минуту. Не понравится — скажите «переделай мультик» или нажмите кнопку.`,
    );
    startCartoonRender(chatId, idea);
    return true;
  }

  // Пост по её теме — сразу публикуем с картинкой Анны.
  const postTopic = postTopicFrom(text);
  if (postTopic) {
    const topic = postTopic;
    // Отрасль — по теме. Если тема общая («юриспруденция», «право»), это консультации,
    // а не случайная отрасль: иначе к посту подбиралась чужая картинка.
    const cat = detectCategory(topic) || "consult";
    await sendLong(chatId, `🖼 Публикую пост с картинкой Анны на тему: «${topic}»…`);
    try {
      const r = await publishPromoPost(bot, { cat, topic, summary: "", image: pickImage(topic, cat) });
      await sendLong(chatId, `✅ Пост опубликован (сообщение ${r.id}).\nТема: ${r.topic}\nОтрасль: ${CATEGORY_TITLES[r.cat]}\n\nНе нравится тема — скажите «другая тема», сделаю новую.`);
    } catch (e) {
      await sendLong(chatId, `⚠️ Пост не опубликовался: ${(e as Error).message}. Скажите «пост» — попробую ещё раз.`);
    }
    return true;
  }
  // «сделай пост» без темы — тему придумываю сама и публикую сразу.
  if (isBarePostCommand(text)) {
    const idea = await proposePostIdea();
    await sendLong(chatId, `🖼 Тема, которой ещё не было в канале: «${idea.topic}». Публикую…`);
    try {
      const r = await publishPromoPost(bot, idea);
      await sendLong(chatId, `✅ Пост опубликован (сообщение ${r.id}).\nОтрасль: ${CATEGORY_TITLES[r.cat]}\n\nНе нравится — скажите «другая тема».`);
    } catch (e) {
      await sendLong(chatId, `⚠️ Пост не опубликовался: ${(e as Error).message}. Скажите «пост» — попробую ещё раз.`);
    }
    return true;
  }
  // «сделай опрос» — публикую новый вопрос сразу.
  const pollTopic = pollTopicFrom(text);
  if (pollTopic) {
    await sendLong(chatId, `📊 Публикую опрос на тему: «${pollTopic}»`);
    try {
      const idea = await proposePollIdeaFresh(pollTopic);
      const r = await publishPromoPoll(bot, idea);
      await sendLong(chatId, `✅ Опрос опубликован (сообщение ${r.id}).`);
    } catch (e) {
      await sendLong(chatId, `⚠️ Опрос не опубликовался: ${(e as Error).message}.`);
    }
    return true;
  }
  if (isBarePollCommand(text) && !/опрос[:\s]|опрос по отрасли/.test(lowText)) {
    const idea = await proposePollIdeaFresh();
    await sendLong(chatId, `📊 Публикую опрос: «${idea.q}»`);
    try {
      const r = await publishPromoPoll(bot, idea);
      await sendLong(chatId, `✅ Опрос опубликован (сообщение ${r.id}).\nНе нравится — скажите «другой опрос».`);
    } catch (e) {
      await sendLong(chatId, `⚠️ Опрос не опубликовался: ${(e as Error).message}. Скажите «опрос» — попробую ещё раз.`);
    }
    return true;
  }

  const intent = parseAdminIntent(text);
  if (!intent) return false;

  if (intent.kind === "post") {
    const body = intent.text.trim();
    const caption = body
      ? body
      : "Юридическая помощь в Мурманске: консультации, договоры, претензии.\n\nНапишите в бот @anyakam_legal_bot — разберём вашу ситуацию.";
    const id = await publishPost(bot, caption);
    await sendLong(chatId, `✅ Пост опубликован в канале (сообщение ${id}).`);
    return true;
  }

  if (intent.kind === "poll") {
    const id = await publishPoll(bot, {
      id: `manual_${Date.now()}`,
      question: intent.question,
      options: intent.options.slice(0, 10),
      isAnonymous: true,
    });
    await sendLong(chatId, `✅ Опрос опубликован в канале (сообщение ${id}).`);
    return true;
  }

  if (intent.kind === "plan") {
    await sendLong(chatId, planText());
    return true;
  }

  if (intent.kind === "pause") {
    pauseChannel();
    await sendLong(chatId, "⏸ Автопосты и опросы на паузе. Скажите «продолжай», чтобы вернуть.");
    return true;
  }

  if (intent.kind === "resume") {
    resumeChannel();
    await sendLong(chatId, "▶️ Автопосты и опросы снова работают.");
    return true;
  }

  if (intent.kind === "publish_video") {
    const prev = loadPreview();
    if (!prev) {
      await sendLong(chatId, "Черновик ролика не найден. Скажите «мультик» — сделаю новый.");
      return true;
    }
    try {
      const r = await publishCartoon({ cat: prev.cat, topic: prev.topic, image: pickImage(prev.topic, prev.cat) });
      await sendLong(chatId, `✅ Мультик опубликован в канале (сообщение ${r.id}, ${r.seconds} сек).\nТема: ${prev.topic}`);
    } catch (e) {
      await sendLong(chatId, `⚠️ Не удалось опубликовать: ${(e as Error).message}`);
    }
    return true;
  }

  if (intent.kind === "report") {
    await sendLong(chatId, reportText());
    return true;
  }

  if (intent.kind === "status") {
    await sendLong(chatId, channelStatus());
    return true;
  }

  if (intent.kind === "stats") {
    await sendLong(chatId, await channelStats(bot));
    return true;
  }

  if (intent.kind === "cabinet") {
    await bot.api.sendMessage(chatId, "👩‍💼 Кабинет Анны: продвижение канала. Что делаем?", {
      reply_markup: cabinetKeyboard() as any,
    });
    return true;
  }

  if (intent.kind === "area_post") {
    const areas = areaList().map((a) => ({ cat: a.cat, title: a.title, note: a.note }));
    await bot.api.sendMessage(chatId, "📝 Выберите отрасль права для поста:", {
      reply_markup: areaKeyboard("post", areas) as any,
    });
    return true;
  }

  if (intent.kind === "area_poll") {
    const areas = areaList().map((a) => ({ cat: a.cat, title: a.title, note: a.note }));
    await bot.api.sendMessage(chatId, "📊 Выберите отрасль права для опроса:", {
      reply_markup: areaKeyboard("poll", areas) as any,
    });
    return true;
  }

  if (intent.kind === "profile_posts") {
    const pending = profilePending();
    if (!pending.length) {
      await sendLong(chatId, "✅ Посты о канале уже опубликованы.");
      return true;
    }
    await sendLong(chatId, `Публикую посты о канале: ${pending.length}…`);
    let n = 0;
    for (const kind of pending) {
      try {
        const r = await publishProfilePost(bot, kind);
        n++;
        await sendLong(chatId, `✅ ${r.topic} — сообщение ${r.id}`);
      } catch (e) {
        await sendLong(chatId, `⚠️ ${kind}: ${(e as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    await sendLong(chatId, `Готово: ${n} постов о канале.`);
    return true;
  }

  if (intent.kind === "post_all") {
    const pending = areasWithoutPost();
    if (!pending.length) {
      await sendLong(chatId, "✅ Посты по всем отраслям уже опубликованы.");
      return true;
    }
    await sendLong(chatId, `Публикую посты по отраслям: ${pending.length}. Это займёт пару минут…`);
    let n = 0;
    for (const cat of pending) {
      try {
        const r = await publishAreaPost(bot, cat);
        n++;
        await sendLong(chatId, `✅ ${CATEGORY_TITLES[cat]} — сообщение ${r.id}`);
      } catch (e) {
        await sendLong(chatId, `⚠️ ${CATEGORY_TITLES[cat]}: ${(e as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    await sendLong(chatId, `Готово: опубликовано ${n} постов.`);
    return true;
  }

  return false;
}

/* ---------- обработка входящих ---------- */

/**
 * Пересланное уведомление банка о переводе → подтверждение заказа.
 * Возвращает true, если текст распознан как банковское уведомление и обработан.
 */
async function tryBankNotice(chatId: number, text: string): Promise<boolean> {
  if (!looksLikeBankNotice(text)) return false;
  const parsed = parseBankNotice(text);
  if (!parsed) return false;
  const order = matchOrderByAmount(parsed.amount);
  if (order && !order.paid_at) {
    await confirmPayment(order, parsed.amount, "перевод на карту");
    await sendLong(
      chatId,
      `✅ Заказ #${order.id} оплачен: ${money(parsed.amount)}${parsed.payer ? ` от ${parsed.payer}` : ""}. Клиент получил подтверждение и чек, работа запущена.`,
    );
    return true;
  }
  await sendLong(
    chatId,
    `⚠️ Перевод ${money(parsed.amount)}${parsed.payer ? ` от ${parsed.payer}` : ""} не совпал ни с одним неоплаченным заказом. Проверьте вручную: /orders`,
  );
  return true;
}

/* ---------- поиск юриста в городе клиента ---------- */

const LAW_BUTTONS = [
  "🔎 найти юриста в моём городе",
  "🔎 найти юриста в моем городе",
  "найти юриста в моём городе",
  "найти юриста в моем городе",
];

/** Кнопки и фразы, которыми клиент просит найти юриста рядом. */
function isLawyerButton(text: string): boolean {
  const low = text.trim().toLowerCase().replace(/ё/g, "е");
  return LAW_BUTTONS.includes(low) || low === "юрист рядом" || low === "🔎 юрист рядом";
}

/** Похоже ли сообщение на название города (а не на вопрос или задачу). */
function looksLikeCity(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 40) return false;
  if (t.split(/\s+/).length > 3) return false;
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿА-Яа-яЁё][A-Za-zÀ-ÖØ-öø-ÿА-Яа-яЁё\s.-]*$/.test(t)) return false;
  return !/(сколько|стои|стоимост|цена|цену|почему|почём|как|что|где|когда|можно|нужно|хочу|помог|увол|алимент|долг|суд|договор|штраф|кредит|налог|наслед|квартир|пристав|полици)/i.test(t);
}

/**
 * Поиск юристов в городе клиента. Бесплатно и без гейта оплаты: это помощь,
 * а не услуга. Данные только из OpenStreetMap — ничего не выдумываем.
 * Сначала проверяем город в Nominatim (быстро), потом в фоне тянем Overpass:
 * так ответ Telegram не ждёт карту и вебхук не уходит в таймаут.
 * Возвращает false, если город не распознан (тогда сообщение обрабатывается как обычное).
 */
async function runLawyerSearch(
  chatId: number,
  userId: number,
  city: string,
  lang: Lang,
  customLang?: string,
  opts: { explicit?: boolean } = {},
): Promise<boolean> {
  let geo: Awaited<ReturnType<typeof geocodeCity>> = null;
  try {
    geo = await geocodeCity(city);
  } catch (e) {
    console.error("geocode", e);
  }
  if (!geo) {
    if (!opts.explicit) return false;
    await sendLong(chatId, await localized(lawyersReply({ ok: false, city, error: "city" }), lang, customLang, 25_000));
    return true;
  }
  await sendLong(
    chatId,
    await localized(`🔎 Ищу юристов в городе ${city} по карте OpenStreetMap — это займёт несколько секунд.`, lang, customLang, 30_000),
  ).catch(() => {});
  kvSet(`lawcity:${userId}`, city);
  kvSet(`lawpending:${userId}`, "");
  void (async () => {
    let res: Awaited<ReturnType<typeof findLawyersInCity>>;
    try {
      res = await findLawyersInCity(city, geo);
    } catch (e) {
      console.error("lawyers", e);
      res = { ok: false, city, error: "network" };
    }
    try {
      await sendLong(chatId, await localized(lawyersReply(res), lang, customLang, 60_000));
    } catch (e) {
      console.error("lawyers reply", e);
    }
  })();
  return true;
}

/**
 * Ветка «найти юриста» в обычном диалоге: кнопка, фраза «найди юриста»,
 * «нужен юрист в <город>», ответ городом на вопрос «в каком вы городе?».
 * Возвращает true, если сообщение обработано здесь.
 */
async function lawyerBranch(chatId: number, userId: number, text: string, lang: Lang): Promise<boolean> {
  // Анна — администратор: её команды по каналу не должны перехватываться поиском юриста.
  if (isAdminUser(userId)) return false;
  const custom = kvGet(`lang:${userId}`) || "";
  if (isLawyerButton(text)) {
    const known = (kvGet(`lawcity:${userId}`) || "").trim();
    if (known && (await runLawyerSearch(chatId, userId, known, lang, custom, { explicit: true }))) return true;
    kvSet(`lawpending:${userId}`, "1");
    await sendLong(
      chatId,
      await localized(
        "🔎 Найду юристов в вашем городе по открытой карте OpenStreetMap — бесплатно.\n\nНапишите название города, например: Мурманск.",
        lang,
        custom,
        30_000,
      ),
    );
    return true;
  }
  // Клиент отвечает городом на вопрос «в каком вы городе?»
  if ((kvGet(`lawpending:${userId}`) || "") === "1" && looksLikeCity(text)) {
    if (await runLawyerSearch(chatId, userId, text.trim(), lang, custom, { explicit: false })) return true;
    kvSet(`lawpending:${userId}`, "");
    await sendLong(
      chatId,
      await localized(lawyersReply({ ok: false, city: text.trim(), error: "city" }), lang, custom, 25_000),
    );
    return true;
  }
  const intent = lawyerIntent(text);
  if (!intent.matched) return false;
  // Длинный вопрос о праве со словом «юрист» — это не поиск специалиста.
  if (!intent.city && text.trim().length > 70) return false;
  if (intent.city) return runLawyerSearch(chatId, userId, intent.city, lang, custom, { explicit: true });
  kvSet(`lawpending:${userId}`, "1");
  await sendLong(
    chatId,
    await localized(
      "🔎 Найду юристов рядом с вами по открытой карте OpenStreetMap — бесплатно.\n\nВ каком вы городе? Напишите название, например: Мурманск.",
      lang,
      custom,
      30_000,
    ),
  );
  return true;
}

/** Мгновенное подтверждение: клиент видит, что бот принял сообщение, за 1–2 секунды. */
async function quickAck(chatId: number, lang: Lang, customLang: string, kind: "text" | "voice" | "video" | "photo" | "doc"): Promise<void> {
  const ru: Record<string, string> = {
    text: "✍️ Принял вопрос, разбираю…",
    voice: "🎧 Принял голосовое, расшифровываю…",
    video: "🎬 Принял видео, смотрю…",
    photo: "🖼 Принял фото, читаю…",
    doc: "📄 Принял документ, читаю…",
  };
  const en: Record<string, string> = {
    text: "✍️ Got your question, working on it…",
    voice: "🎧 Got your voice message, transcribing…",
    video: "🎬 Got your video, watching…",
    photo: "🖼 Got your photo, reading…",
    doc: "📄 Got your document, reading…",
  };
  // Одно подтверждение на сообщение: повторный вызов в пределах минуты ничего не шлёт.
  const ackKey = `ack:${chatId}`;
  const lastAck = Number(kvGet(ackKey) || 0);
  if (Date.now() - lastAck < 45_000) return;
  kvSet(ackKey, String(Date.now()));
  const de: Record<string, string> = {
    text: "✍️ Frage erhalten, ich prüfe sie…",
    voice: "🎧 Sprachnachricht erhalten, ich schreibe mit…",
    video: "🎬 Video erhalten, ich sehe es an…",
    photo: "🖼 Foto erhalten, ich lese es…",
    doc: "📄 Dokument erhalten, ich lese es…",
  };
  const fr: Record<string, string> = {
    text: "✍️ Question reçue, j'analyse…",
    voice: "🎧 Message vocal reçu, je transcris…",
    video: "🎬 Vidéo reçue, je la regarde…",
    photo: "🖼 Photo reçue, je la lis…",
    doc: "📄 Document reçu, je le lis…",
  };
  const msg = lang === "ru" ? ru[kind] : lang === "de" ? de[kind] : lang === "fr" ? fr[kind] : en[kind];
  try {
    await sendLong(chatId, await localized(msg, lang, customLang, 6_000));
  } catch {
    /* подтверждение не критично */
  }
}

/**
 * Бесплатная диагностика: разбор ситуации сразу и без оплаты.
 * Наценки за дни ожидания, напоминаний об оплате и чека по ней нет.
 */
async function runFreeDiag(chatId: number, userId: number, text: string, lang: Lang, customLang?: string, isMedia = false) {
  const custom = customLang || kvGet(`lang:${userId}`) || "";
  if (!isMedia && text.trim().length < 40) {
    kvSet(`diagwait:${userId}`, "1");
    await sendLong(
      chatId,
      await localized(
        "🆓 Бесплатная диагностика — без оплаты.\n\nОпишите ситуацию одним сообщением: что произошло, когда и чего вы хотите добиться. Разберу её, назову применимые нормы и скажу, что делать дальше.",
        lang,
        custom,
        30_000,
      ),
    );
    return;
  }
  kvSet(`diagwait:${userId}`, "");
  await quickAck(chatId, lang, custom, "text");
  const answer = await produceLegalAnswer(userId, text, lang, custom, false);
  const picks = ["consult30", "consult_doc", "urgent"]
    .map((c) => findService(c))
    .filter((s): s is NonNullable<ReturnType<typeof findService>> => !!s && s.price > 0);
  const list = picks.map((s) => `• ${s.title} — ${money(s.price)}`).join("\n");
  const tail = await localized(
    `\n\n—————\nЕсли нужна помощь дальше, вот платные услуги:\n${list}\nОплата — только после подтверждения; по каждой услуге сначала цена и порядок работы.`,
    lang,
    custom,
    25_000,
  );
  await sendLong(chatId, answer + tail, {
    reply_markup: { inline_keyboard: [[{ text: "⚖️ Выбрать услугу", callback_data: "cat:__all" }]] } as any,
  });
}

/** Клиент пишет, что оплатил: «Я оплатил», «перевёл», «оплата прошла», «чек об оплате». */
const PAY_INTENT =
  /(^|\s)(я\s+)?(уже\s+)?оплатил[аи]?(\s|$|[.!])|перев[её]л[аи]?\s|оплата\s+прошла|перевод\s+сделал|чек\s+об\s+оплате|i\s+(have\s+)?paid|ich\s+habe.{0,20}(bezahlt|überwiesen)/i;

/**
 * Оплата, о которой сообщил клиент.
 *
 * Клиент пишет «перевёл 8000», «сбросил 8 000 ₽», «оплатил по СБП» и т.п.
 * Сумма сверяется с его неоплаченными заказами (с учётом ежедневного роста цены).
 * Одних слов «я оплатил» недостаточно: нужна сумма и (время перевода либо файл/скрин
 * выписки). Подтверждается только факт — из выписки или по совпадению суммы и времени,
 * названных клиентом. Ничего не выдумывается: если сумма не сошлась — так и говорим.
 */
async function handleClientPayment(
  chatId: number,
  userId: number,
  text: string,
  lang: Lang,
  open: Order[],
) {
  const claim = parseClientClaim(text);
  const match = matchClientClaim(open, claim);
  const order = match?.order ?? open[open.length - 1];

  // 1) Есть ли уже строка выписки по этому заказу — тогда это факт, а не слова.
  const total = payableTotal(order);
  const row = findPaymentForOrder(
    order.base_price,
    total,
    order.created_at,
    ESCALATION_PER_DAY,
    order.kopecks ?? 0,
    order.id,
  );
  if (row) {
    markMatched(row.id);
    await confirmPayment(order, row.amount, "сверка по выписке");
    return;
  }

  // 2) Клиент назвал сумму — сверяем с заказом.
  if (!claim.amount) {
    await sendLong(
      chatId,
      await localized(
        `Спасибо! Платёж пока не подтверждён — банк ещё не прислал выписку по этому заказу.\n\n` +
        `Как только поступление появится в «Мой налог» или в выписке, доступ к услуге откроется автоматически, и я пришлю чек.\n\n` +
        `Если хотите, чтобы я проверил прямо сейчас — пришлите номер заказа #${order.id} и сумму перевода или скрин выписки.`,
        lang,
      ),
    );
    return;
  }

  if (!match || match.problem) {
    const now = round2(payableTotal(order));
    await sendLong(
      chatId,
      await localized(
        `Проверила: перевода на ${money(match?.amount ?? claim.amount)} в выписке пока нет, ` +
        `и с заказом #${order.id} эта сумма не сошлась (по заказу сейчас ${money(now)}).\n\n` +
        `Доступ к услуге откроется после фактического поступления — как только банк пришлёт выписку или появится платёж в «Мой налог», я подтвержу оплату, выдам услугу и пришлю чек.\n\n` +
        `Если вы переводили другую сумму — напишите её (и время перевода) или пришлите скрин выписки.`,
        lang,
      ),
    );
    return;
  }

  // 3) Сумма сошлась. Подтверждаем, только если клиент назвал время перевода
  // (или прислал выписку/скрин — это путь 1). Слова без суммы и времени — не подтверждение.
  const fresh = claim.ts != null && Date.now() - claim.ts < 7 * 86400_000;
  if (!fresh) {
    await sendLong(
      chatId,
      await localized(
        `Сумма ${money(match.amount)} совпала с заказом #${order.id} — спасибо! ` +
        `Но банк ещё не подтвердил поступление, поэтому доступ откроется через минуту после зачисления: ` +
        `как только платёж появится в выписке или в «Мой налог», я выдам услугу и пришлю чек.\n\n` +
        `Чтобы я проверила прямо сейчас, пришлите время перевода или скрин выписки.`,
        lang,
      ),
    );
    return;
  }

  await confirmPayment(order, match.amount, `перевод клиента (сумма и время: ${new Date(claim.ts!).toISOString()})`);
}

/**
 * Выписка, присланная клиентом.
 *
 * Разбирается тем же кодом, что и выписка Анны (src/statement.ts), строки
 * складываются в базу, и по ним сверяются неоплаченные заказы клиента.
 * Подтверждение — только по факту строки выписки.
 */
async function applyClientStatement(
  chatId: number,
  userId: number,
  lang: Lang,
  rows: { ts: number; amount: number; payer: string; raw: string }[],
  source: string,
) {
  const n = rows.length ? addStatement(rows) : 0;
  const mine = openOrders().filter((o) => o.user_id === userId && o.status === "awaiting" && o.base_price > 0);
  let confirmed = 0;
  for (const o of mine) {
    const total = payableTotal(o);
    const row = findPaymentForOrder(o.base_price, total, o.created_at, ESCALATION_PER_DAY, o.kopecks ?? 0, o.id);
    if (!row) continue;
    markMatched(row.id);
    await confirmPayment(o, row.amount, `сверка по выписке клиента (${source})`);
    confirmed++;
  }
  if (confirmed) return;
  await sendLong(
    chatId,
    await localized(
      `Выписку получила (строк: ${n}). Проверила ваши неоплаченные заказы — поступления по ним пока нет.\n\n` +
      `Доступ к услуге откроется автоматически, как только платёж появится в выписке или в «Мой налог»: тогда я выдам услугу и пришлю чек.\n\n` +
      `Если перевод уже прошёл, но его нет в выписке — напишите сумму и время перевода.`,
      lang,
    ),
  );
}

async function handleText(chatId: number, userId: number, username: string, text: string, fromMedia = false) {
  let lang = userLang(userId);

  // Клиент отвечает на «Опишите ситуацию» после кнопки бесплатной диагностики.
  if ((kvGet(`diagwait:${userId}`) || "") === "1" && !isAdminUser(userId) && text.trim().length >= 15) {
    kvSet(`diagwait:${userId}`, "");
    await runFreeDiag(chatId, userId, text, lang, kvGet(`lang:${userId}`) || "");
    return;
  }

  // «Я оплатил», «перевёл 8000», «оплатил по СБП» — сверяем оплату, а не отвечаем по праву.
  if (!isAdminUser(userId) && PAY_INTENT.test(text)) {
    const open = openOrders().filter((o) => o.user_id === userId && o.status === "awaiting" && o.base_price > 0);
    if (open.length) {
      await handleClientPayment(chatId, userId, text, lang, open);
      return;
    }
  }

  // Поиск юриста в городе клиента — бесплатно, до гейта оплаты и до команд Анны.
  if (await lawyerBranch(chatId, userId, text, lang)) return;

  // Команды администратора — выполняются сразу и без диагностики.
  if (isAdminUser(userId)) {
    // Пересланное SMS/push от Сбера о переводе → сразу подтверждаем заказ.
    if (await tryBankNotice(chatId, text)) return;
    const fm = text.match(/^\/fns(?:_(sms|code))?\s*(.*)$/i);
    if (fm) {
      const sub = (fm[1] || "").toLowerCase();
      const arg = (fm[2] || "").trim();
      if (!sub) {
        await sendLong(chatId, fiscalStatusText());
      } else if (sub === "sms") {
        const r = await fiscalSmsStart(arg);
        await sendLong(chatId, r.ok ? `📲 Код отправлен на ${arg}. Пришлите его командой /fns_code <код>` : `⚠️ ${r.error}`);
      } else {
        const r = await fiscalSmsCode(arg);
        await sendLong(chatId, r.ok ? `✅ Вход в «Мой налог» выполнен${r.inn ? `, ИНН ${r.inn}` : ""}. Чеки будут выдаваться.` : `⚠️ ${r.error}`);
      }
      return;
    }
    const m = text.match(/^\/(confirm|issue|receipt|stats|orders|bank|help_admin)\s*(\d+)?/);
    if (m) {
      const cmd = m[1];
      if (cmd === "stats") {
        const s = stats();
        await sendLong(chatId, `Заказов: ${s.total}, оплачено: ${s.paid}, выручка: ${money(s.revenue)}, клиентов: ${s.clients}`);
        return;
      }
      if (cmd === "orders") {
        const list = listOrders().slice(0, 20);
        await sendLong(chatId, list.length
          ? list.map((o) => `#${o.id} ${o.service_code} — ${o.status} — ${money(o.price)} (${o.username || o.user_id})`).join("\n")
          : "Заказов пока нет.");
        return;
      }
      if (cmd === "confirm" && m[2]) {
        const id = Number(m[2]);
        const o = getOrder(id);
        if (!o) return sendLong(chatId, "Заказ не найден.");
        updateOrder(id, { paid_at: Date.now(), status: "paid" });
        await sendLong(chatId, `Заказ #${id} подтверждён.`);
        await sendReceipt(chatId, id);
        await startWork(chatId, id);
        await fiscalForOrder(id);
        return;
      }
      if (cmd === "receipt" && m[2]) {
        await sendReceipt(chatId, Number(m[2]));
        return;
      }
      if (cmd === "issue" && m[2]) {
        await startWork(chatId, Number(m[2]));
        return;
      }
      if (cmd === "paylink") {
        const id = Number(m[2]);
        const o = getOrder(id);
        if (!o) return sendLong(chatId, "Заказ не найден.");
        const total = payableTotal(o);
        const link = providerPayLink(id, total);
        if (!link) {
          return sendLong(chatId,
            "Ссылка на оплату не настроена: нет ключей платёжного провайдера (ROBOKASSA_LOGIN / ROBOKASSA_PASSWORD / ROBOKASSA_PASSWORD2). " +
            `Пока клиент оплачивает по реквизитам: ${money(total)}.`);
        }
        await sendLong(chatId,
          `Ссылка на оплату заказа #${id} на сумму ${money(total)}:\n${link}\n\n` +
          "Ссылка одноразовая по номеру счёта: если сумма вырастет по сроку ожидания, пришлите новую ссылку.");
        return;
      }
      if (cmd === "bank") {
        const txns = await fetchIncoming();
        const providers: string[] = [];
        if (robokassaConfig()) providers.push("Robokassa");
        if (process.env.YOOKASSA_SHOP_ID && process.env.YOOKASSA_SECRET_KEY) providers.push("ЮKassa");
        if (process.env.TBANK_PASSWORD) providers.push("Т-Банк");
        if (process.env.YOOMONEY_NOTIFY_SECRET || process.env.YOOMONEY_SECRET_KEY) providers.push("ЮMoney");
        const ymUrl = process.env.YOOMONEY_NOTIFY_URL || "https://anya-legal-bot.spru.run/webhook/payment";
        if (process.env.LEADPAY_TOKEN) providers.push("LeadPay");
        const auto = providers.length
          ? `Автопроверка оплаты включена через: ${providers.join(", ")}. Бот сам узнаёт об оплате по вебхуку — выписка не нужна.`
          : "Автопроверка оплаты пока не включена: нет ключей платёжного провайдера.";
        if (!txns) {
          const ymNote = process.env.YOOMONEY_NOTIFY_SECRET
            ? `ЮMoney настроен: адрес уведомлений должен быть ${ymUrl}. Если в кабинете ЮMoney указан старый адрес — поменяйте на этот, и оплата будет подтверждаться автоматически.\n`
            : "";
          const sberNote = sberConfigured()
            ? "СберБизнес API настроен, но банк не ответил (проверьте токен и номер счёта)."
            : "Сверка со СберБизнес API не настроена (нужны SBER_ACCOUNT_NUMBER и SBER_ACCESS_TOKEN либо SBER_CLIENT_ID/SBER_CLIENT_SECRET).";
          await sendLong(chatId,
            auto + " " +
            ymNote +
            sberNote + " " +
            "Полный автомат без провайдера: включите в СберБанк Онлайн → «Самозанятость» → «Авточеки» (привязать карту). Каждый перевод СБП на эту карту станет чеком в «Мой налог», а я читаю чеки каждые 10 минут и сам нахожу заказ по сумме с копейками — оплата подтверждается без вас.\n" +
            "Ещё способы: перешлите мне SMS или скриншот уведомления Сбера о переводе — найду заказ и подтвержу оплату сам.\n" +
            "Автоматически: настройте на телефоне пересылку SMS от 900 на адрес https://anya-legal-bot.spru.run/pay/sms?key=СЕКРЕТ — тогда подтверждение придёт без вас.\n" +
            "Или пришлите выписку из СберБизнес (PDF/CSV/XLSX) — разберу и сопоставлю с заказами.");
        } else {
          const last = txns.slice(-5).map((t) => `${t.date.slice(0, 10)} — ${money(t.amount)} — ${t.payer || "плательщик не указан"}`);
          await sendLong(chatId, `Банк отвечает. Последние поступления:\n${last.join("\n") || "Пока пусто."}`);
        }
        return;
      }
      if (cmd === "help_admin") {
        await sendLong(
          chatId,
          "Команды администратора:\n" +
            "/orders — список заказов\n" +
            "/stats — статистика\n" +
            "/confirm <id> — подтвердить оплату, выдать чек и начать работу\n" +
            "/receipt <id> — прислать чек клиенту\n" +
            "/issue <id> — выдать результат по заказу\n" +
            "/fns — статус «Мой налог»\n" +
            "/fns_sms <телефон> — вход в «Мой налог» по SMS\n" +
            "/fns_code <код> — подтверждение SMS-кода\n" +
            "/bank — проверить поступления на счёт и статус автопроверки оплаты\n" +
            "/paylink <id> — ссылка на оплату заказа через провайдера\n" +
            "Кабинет Анны: кнопка в меню или слово «кабинет».",
        );
        return;
      }
      await sendLong(chatId, "Укажите номер заказа, например: /" + cmd + " 12");
      return;
    }
    if (await handleAdminIntent(chatId, text)) return;
    // Похоже на команду по каналу, но не разобрала — говорю прямо, а не молчу.
    if (/(пост|опрос|мультик|ролик|публик|картинк|тем)/i.test(text) && text.length < 200) {
      await sendLong(
        chatId,
        "Не поняла команду. Можно так:\n" +
          "• «сделай пост про <тема>» или «<тема> — сделай пост»\n" +
          "• «сделай пост» — тему придумаю сама\n" +
          "• «сделай опрос» или «сделай опрос про <тема>»\n" +
          "• «сделай мультик про <тема>»\n" +
          "• «да» / «другая тема» — если я предложила идею.",
      );
      return;
    }
  }

  const low = text.trim().toLowerCase();

  // Автоопределение языка клиента: сначала по алфавиту и словам,
  // при неуверенности — через LLM (короткие фразы на французском, немецком и др.).
  const isCommand = text.trim().startsWith("/");
  // Первая реакция до любых обращений к модели: подтверждение уходит сразу,
  // а определение языка и разбор идут следом. Повторно ack не отправится.
  if (!isAdminUser(userId) && !isCommand && text.trim().length >= 40 && !PAY_INTENT.test(text)) {
    await quickAck(chatId, lang, kvGet(`lang:${userId}`) || "", "text");
  }
  let det = detectLanguage(text);
  // Язык, которого нет в списке интерфейса (итальянский, польский, турецкий…):
  // запоминаем и отвечаем на нём же.
  let customLang = kvGet(`lang:${userId}`) || "";
  // Язык определён по словам и буквам (итальянский, польский, турецкий) — ответим на нём.
  if (det.detected && det.detected !== "ru" && det.detected !== "be") {
    customLang = det.detected;
    kvSet(`lang:${userId}`, customLang);
  } else if (!isCommand && text.trim().length >= 12 && (det.lang === "other" || !det.confident)) {
    try {
      const llmLang = await detectLanguageLLM(text);
      if ((SUPPORTED as string[]).includes(llmLang)) {
        customLang = "";
        kvSet(`lang:${userId}`, "");
        if (llmLang !== lang) {
          det = { lang: llmLang as Lang, confident: true };
        }
      } else if (llmLang && llmLang !== "ru" && llmLang !== "be") {
        customLang = llmLang;
        kvSet(`lang:${userId}`, customLang);
      }
    } catch {
      /* остаёмся на текущем языке */
    }
  }
  if (!text.trim().startsWith("/") && det.lang !== "other" && det.confident && det.lang !== lang) {
    setUserLang(userId, det.lang);
    lang = det.lang;
  }

  if (low === "/start" || low.startsWith("/start")) {
    await sendLong(chatId, await ui(lang, userId, "start"));
    await sendLong(chatId, await localized(bio(lang), lang));
    await sendMenu(chatId);
    return;
  }
  if (low === "/menu" || low === "меню" || low === "🏠 меню") {
    await sendMenu(chatId);
    return;
  }
  if (low === "/cabinet" || low === "/kabinet" || low === "/cab") {
    if (isAdminUser(userId)) {
      await bot.api.sendMessage(chatId, "👩‍💼 Кабинет Анны: продвижение канала. Что делаем?", { reply_markup: cabinetKeyboard() as any });
    } else {
      await bot.api.sendMessage(chatId, "Кабинет доступен только автору канала.");
    }
    return;
  }
  if (low === "/price" || low === "/prices" || low.includes("все цены") || low === "цены") {
    await sendLong(chatId, await localized(priceList(), lang));
    return;
  }
  if (low === "/about" || low === "обо мне" || low === "о себе" || low.includes("обо мне")) {
    // Селфи Анны (как в команде /about) + биография.
    await sendSelfie(chatId, lang);
    await sendLong(chatId, await localized(bio(lang), lang));
    await sendMenu(chatId);
    return;
  }
  if (low === "/help" || low === "помощь" || low === "/services") {
    await sendLong(chatId, await ui(lang, userId, "help"));
    await sendMenu(chatId);
    return;
  }
  if (low === "/my" || low === "мои заказы" || low.includes("мои заказы")) {
    const orders = listOrders().filter((o) => o.user_id === userId).slice(0, 10);
    const unpaid = orders.filter((o) => o.status !== "paid" && o.status !== "issued" && o.base_price > 0);
    const lines = orders.map((o) => {
      const paid = o.status === "paid" || o.status === "issued" || !!o.paid_at;
      const sum = paid ? o.price : payableTotal(o);
      return `#${o.id} ${findService(o.service_code)?.title || o.service_code} — ${o.status} — ${money(sum)}`;
    });
    let body = orders.length ? lines.join("\n") : await ui(lang, userId, "no_order");
    // Показываем актуальную сумму и предупреждение о росте цены по неоплаченным заказам.
    if (unpaid.length) {
      body += "\n\n" + unpaid.map((o) => `#${o.id}: ${growthNotice(o)}`).join("\n\n");
    }
    await sendLong(chatId, body);
    return;
  }
  if (low === "/order" || low === "заказ" || low === "оформить заказ" || low === "оформить услугу") {
    // Клиент без оплаты получает каталог с ценами и предупреждением о росте, а не разбор.
    await sendLong(chatId, await localized(await ui(lang, userId, "category_menu"), lang), { reply_markup: categoryKeyboard() as any });
    await sendLong(chatId, await localized(priceList(), lang));
    return;
  }
  if (low === "/lang" || low.includes("язык")) {
    await sendLong(chatId, await ui(lang, userId, "lang_menu"), { reply_markup: languageKeyboard() as any });
    return;
  }

  // Кнопки постоянного меню: сравнение по нормализованной подписи
  // (регистр, «ё», эмодзи, хвостовая пунктуация не важны).
  const menuHit = menuAction(text);
  if (menuHit) {
    const a = menuHit;
    if (a.kind === "cabinet") {
      if (!isAdminUser(userId)) {
        await sendLong(chatId, "Кабинет доступен только автору канала.");
        return;
      }
      await bot.api.sendMessage(chatId, "👩‍💼 Кабинет Анны: продвижение канала. Что делаем?", {
        reply_markup: cabinetKeyboard() as any,
      });
      return;
    }
    if (a.kind === "help") {
      await sendLong(chatId, await ui(lang, userId, "help"));
      await sendMenu(chatId);
      return;
    }
    if (a.kind === "menu") {
      await sendMenu(chatId);
      return;
    }
    if (a.kind === "prices") {
      await sendLong(chatId, await localized(priceList(), lang));
      return;
    }
    if (a.kind === "about") {
      await sendSelfie(chatId, lang);
      await sendLong(chatId, await localized(bio(lang), lang));
      await sendMenu(chatId);
      return;
    }
    if (a.kind === "orders") {
      await sendLong(chatId, await ui(lang, userId, "no_order"));
      const orders = listOrders().filter((o) => o.user_id === userId).slice(0, 10);
      if (orders.length) {
        await sendLong(
          chatId,
          orders
            .map((o) => {
              const paid = o.status === "paid" || o.status === "issued" || !!o.paid_at;
              const sum = paid ? o.price : payableTotal(o);
              return `#${o.id} ${findService(o.service_code)?.title || o.service_code} — ${o.status} — ${money(sum)}`;
            })
            .join("\n"),
        );
      }
      return;
    }
    if (a.kind === "lang") {
      await sendLong(chatId, await ui(lang, userId, "lang_menu"), { reply_markup: languageKeyboard() as any });
      return;
    }
    if (a.kind === "channel") {
      await sendLong(
        chatId,
        await localized(
          "📢 Мой канал «Юридическая помощь | Анна» — @anya_legal_help\n\n" +
          "Там разборы: как читать договор, как писать претензию, что делать до подписания. " +
          "Подпишитесь — пригодится, когда столкнётесь с документом.",
          lang,
          customLang,
        ),
      );
      return;
    }
    if (a.kind === "city_lawyer") {
      await lawyerBranch(chatId, userId, "найти юриста в моем городе", lang);
      return;
    }
    if (a.kind === "services") {
      // «Услуги и цены»: полный прайс по отраслям + переход в отрасль.
      await sendLong(chatId, await localized(priceList(), lang), { reply_markup: categoryKeyboard() as any });
      return;
    }
    if (a.kind === "diag") {
      // Бесплатная диагностика: 0 ₽, цену не устанавливаем.
      await sendLong(
        chatId,
        await localized(
          "🆓 Бесплатная диагностика — 0 ₽.\n\nОпишите ситуацию: что произошло, с кем и когда. " +
            "Разберу, какие нормы применимы, что делать по шагам и какие документы понадобятся.",
          lang,
          customLang,
        ),
      );
      await beginService(chatId, userId, username, "diag", lang);
      return;
    }
    if (a.kind === "category") {
      const catInfo = servicesByCategory().find((c) => c.category === a.category);
      if (catInfo) {
        await bot.api.sendMessage(chatId, `▸ ${catInfo.title}`, { reply_markup: serviceKeyboard(catInfo.category) as any });
        return;
      }
    }
  }

  // Кнопка «🧮 Калькулятор цены» — работает и до оплаты.
  if (
    low === "🧮 калькулятор цены" ||
    low === "калькулятор цены" ||
    low === "🧮 калькулятор" ||
    low === "калькулятор" ||
    low === "/calc"
  ) {
    // Калькулятор — для Анны. Клиенту цену считает сам бот: показывает услугу,
    // сумму и как она растёт, без ручных расчётов.
    if (isAdminUser(userId)) {
      await calcStart(chatId, userId);
      return;
    }
    const svc = matchService(text) ? findService(matchService(text)!) : SERVICES.find((x) => x.code === "consult30");
    const cat = detectCategory(text);
    const line = svc
      ? `💰 «${svc.title}» — ${money(svc.price)}\n\nКак меняется сумма, если не оплатить сразу:\n${priceLadder(svc.price)}\n\n${escalationNotice(svc.price)}`
      : "Напишите вопрос — подберу услугу и сразу назову точную сумму.";
    await sendLong(
      chatId,
      (await localized("Считаю цену за вас — вручную ничего считать не нужно.\n\n", lang, customLang)) + line,
      {
        reply_markup: {
          inline_keyboard: [
            ...(svc ? [[{ text: `✅ Оформить — ${money(svc.price)}`, callback_data: `svc:${svc.code}` }]] : []),
            [{ text: "⚖️ Выбрать услугу", callback_data: `cat:${cat || "__all"}` }],
          ],
        },
      },
    );
    return;
  }

  // Отказ по профилю
  const oos = detectOutOfScope(text);
  if (oos) {
    await sendLong(chatId, await ui(lang, userId, "out_of_scope_intro") + "\n\n" + (await localized(oos.message, lang)));
    return;
  }

  // Продолжение брифа
  const flow = getFlow(userId);
  if (flow) {
    const svc = findService(flow.serviceCode);
    if (svc) {
      const q = svc.questions[flow.step];
      if (q) {
        flow.answers[q.key] = text;
        flow.step += 1;
        await askQuestion(chatId, userId, lang);
        return;
      }
    }
  }

  // Клиентам без оплаты развёрнутый ответ не выдаём: сначала услуга и оплата.
  // Проверка идёт ДО выбора услуги, чтобы свободный вопрос не уводил в бриф,
  // но сразу показывал отрасль, услугу, цену и предупреждение о росте.
  const wantsOrder = /(?:^|[^а-яёa-z])(оформ|заказ|купить|оплатить|приобрести|нужна услуга|нужна консультац)/i.test(text);
  const sub = activeSub(userId);
  if (!isAdminUser(userId) && !hasPaidOrder(userId) && !sub) {
    const matched = matchService(text);
    // Клиент прислал голос/видео/фото/документ — это описание ситуации,
    // а не выбор услуги: разбираем бесплатно, заказ не создаём.
    if (fromMedia) {
      // Голос/видео/фото/документ — описание ситуации: разбор бесплатно, заказ не создаём.
      await runFreeDiag(chatId, userId, text, lang, customLang, true);
      return;
    }
    const cat = detectCategory(text);
    const branch = cat ? CATEGORY_TITLES[cat].replace(" — услуги", "") : null;
    const svc = matched
      ? findService(matched)
      : cat
        ? SERVICES.filter((s) => s.category === cat)[0]
        : SERVICES.find((s) => s.code === "consult30");
    // Бесплатная диагностика — единственная бесплатная услуга: разбор даётся сразу,
    // без «Оформить», без наценки за дни и без чека.
    if (matched === "diag") {
      await runFreeDiag(chatId, userId, text, lang, customLang, true);
      return;
    }
    // Клиент прислал точное название услуги — это выбор, а не свободный вопрос.
    const typedService =
      !!matched && SERVICES.some((x) => x.title.toLowerCase().replace(/ё/g, "е") === low.replace(/ё/g, "е"));
    if (typedService) {
      await beginService(chatId, userId, username, matched!, lang);
      return;
    }
    // Свободный вопрос (клиент описал ситуацию, а не выбрал услугу) — бесплатная
    // диагностика: разбор сразу, платные услуги предлагаются после него.
    if (text.trim().length >= 40 && !wantsOrder) {
      await runFreeDiag(chatId, userId, text, lang, customLang, true);
      return;
    }
    // Явная просьба оформить услугу — сразу создаём заказ и ведём по брифу.
    if (wantsOrder && matched) {
      await beginService(chatId, userId, username, matched, lang);
      return;
    }
    // Бот сам считает цену клиенту: услуга, сумма и как она растёт по дням.
    const asksPrice = /(сколько\s+сто|стоимост|стоит|цена|цену|поч[её]м|price|cost)/i.test(text);
    const priceBlock = svc && svc.price > 0
      ? `💰 «${svc.title}» — ${money(svc.price)}\n` +
        `Как меняется сумма, если не оплатить сразу:\n${priceLadder(svc.price)}\n` +
        `${escalationNotice(svc.price)}\n\n`
      : svc
        ? `💰 «${svc.title}» — бесплатно.\n\n`
        : "";
    const gate = await localized(
      (asksPrice
        ? `Считаю стоимость по вашему вопросу.\n\n`
        : `🔒 Развёрнутый ответ со ссылками на закон — после оплаты услуги.\n\n`) +
        (branch ? `Ваш вопрос похож на отрасль «${branch}».\n` : "") +
        priceBlock +
        `Оформляйте — и я сразу приступлю. Или выберите другую услугу в меню.`,
      lang,
      customLang,
    );
    const kb: any[] = [];
    if (svc) kb.push([{ text: `✅ Оформить — ${svc.price > 0 ? money(svc.price) : "бесплатно"}`, callback_data: `svc:${svc.code}` }]);
    kb.push([{ text: "⚖️ Выбрать услугу", callback_data: "cat:__all" }]);
    await sendLong(chatId, gate, { reply_markup: { inline_keyboard: kb } });
    return;
  }

  // Выбор услуги (клиенту с активным абонементом новая оплата не нужна).
  // Новая продажа — только по явной просьбе оформить или по точному названию услуги:
  // уточняющий вопрос клиента по уже оплаченной услуге не должен превращаться в новый заказ.
  const code = matchService(text);
  const exactService = SERVICES.some((x) => x.title.toLowerCase().replace(/ё/g, "е") === low.replace(/ё/g, "е"));
  if (code && !sub && (wantsOrder || exactService)) {
    await beginService(chatId, userId, username, code, lang);
    return;
  }

  // Абонемент: списываем время (договор — 30 минут, консультация — 15) и показываем остаток.
  let subNote = "";
  if (sub) {
    const kind = /(договор|контракт|провер\w* документ)/i.test(text) ? "contract" : "consult";
    const charge = chargeSub(userId, kind);
    if (charge && !charge.ok) {
      await sendLong(chatId, charge.message || charge.line, {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Продлить абонемент", callback_data: `svc:${sub.plan}` }],
            [{ text: "⚖️ Выбрать тариф выше", callback_data: "cat:consult" }],
          ],
        } as any,
      });
      return;
    }
    if (charge) subNote = "\n\n—————\n" + charge.line;
  }

  // Свободный вопрос — большой развёрнутый ответ юриста со ссылками на закон.
  await sendLong(chatId, (await produceLegalAnswer(userId, text, lang, customLang)) + subNote);
}

/**
 * Полный ответ юриста по свободному вопросу: только нормы из проверенной базы,
 * сверка ссылок, источники. Используется и в бесплатной диагностике, и после оплаты.
 */
/**
 * Дополняет ответ недостающими обязательными блоками («Куда обращаться»,
 * «Последствия», «Как добиться результата», «Документы», «Риски», «Итог и услуга»).
 * Тексты берутся из проверенной базы норм — без выдуманных реквизитов.
 */
function fillMissingBlocks(answer: string, topic: string): string {
  return fillMissingBlocksShared(answer, topic, (a) => {
    const q = checkQuality(a);
    return {
      hasDocuments: q.hasDocuments,
      hasAppeal: q.hasAppeal,
      hasConsequences: q.hasConsequences,
      hasRisks: q.hasRisks,
      hasResult: q.hasResult,
      hasPrice: q.hasPrice,
    };
  });
}

async function produceLegalAnswer(
  userId: number,
  text: string,
  lang: Lang,
  customLang?: string,
  ack = true,
  kind: AnswerKind = "short",
): Promise<string> {
  // Первая реакция — сразу: клиент видит, что вопрос принят, пока модель думает.
  if (ack) await quickAck(userId, lang, customLang || kvGet(`lang:${userId}`) || "", "text");
  const turns = loadHistory(userId);
  // Ответ юриста: модель может ссылаться только на нормы из проверенной базы,
  // а после генерации каждая ссылка сверяется с базой.
  const sys = lawyerSystem(lang, customLang) + templatePrompt(kind, lang) + normsPrompt(text);
  const t0 = Date.now();
  let answer = "";
  try {
    const res = await generateLong(sys, historyText(turns) + "Вопрос клиента: " + text, 150_000);
    answer = sanitizePost(res?.text || "");
    // перегенерация, если модель сослалась на непроверенные нормы
    const bad = unverifiedCitations(answer);
    const dups = duplicateCitations(answer);
    const inv = inventedActs(answer);
    if ((bad.length || dups.length || inv.length) && Date.now() - t0 < 100_000) {
      try {
        const fixed = await generateLong(
          sys + citationFixPrompt(bad) + duplicateFixPrompt(dups) + inventedActsPrompt(inv),
          historyText(turns) + "Вопрос клиента: " + text,
          90_000,
        );
        const cand = sanitizePost(fixed?.text || "");
        // Пустая или обрезанная перегенерация не должна затирать нормальный ответ.
        if (
          cand.trim().length >= 200 &&
          (unverifiedCitations(cand).length < bad.length ||
          inventedActs(cand).length < inv.length ||
          (duplicateCitations(cand).length < dups.length && !unverifiedCitations(cand).length))
        ) {
          answer = cand;
        }
      } catch (e) {
        console.error("lawyer regen", e);
      }
    }
    // Выдуманные реквизиты актов клиенту не показываем.
    answer = stripInventedActs(answer);
    // Качество ответа: объём, число норм, шаги, документы, обращения, последствия,
    // риски, результат и услуга из прайса. До двух попыток перегенерации —
    // берём лучший вариант по числу замечаний.
    let quality = checkQuality(answer);
    for (let attempt = 0; attempt < 2 && quality.issues.length && Date.now() - t0 < 200_000; attempt++) {
      try {
        const fixed = await generateLong(
          sys + qualityFixPrompt(quality),
          historyText(turns) + "Вопрос клиента: " + text,
          120_000,
        );
        const cand = stripInventedActs(sanitizePost(fixed?.text || ""));
        if (!cand || cand.length < 200) continue;
        // Не берём вариант с непроверенными или выдуманными ссылками.
        if (unverifiedCitations(cand).length || inventedActs(cand).length) continue;
        const candQ = checkQuality(cand);
        if (candQ.issues.length < quality.issues.length) {
          answer = cand;
          quality = candQ;
        }
      } catch (e) {
        console.error("lawyer quality regen", e);
      }
    }
    // Добиваем недостающие обязательные блоки по нормам из базы: ответ
    // клиенту всегда полный, даже если модель ответила коротко или частично.
    answer = fillMissingBlocks(answer, text);
    // Рабочие ссылки на тексты норм и блок «Источники» с полными реквизитами.
    answer = attachSources(answer);
    const srcBlock = sourcesBlock(answer);
    if (srcBlock) answer += srcBlock;
  } catch (e) {
    console.error("lawyer answer", e);
  }
  if ((!answer || answer.length < 40) && Date.now() - t0 < 170_000) {
    // Вторая попытка: модель могла не уложиться в бюджет времени или упереться в лимит.
    try {
      const retry = await generateLong(sys, historyText(turns) + "Вопрос клиента: " + text, 150_000);
      if (retry && retry.text) answer = stripInventedActs(attachSources(sanitizePost(retry.text)));
    } catch (e) {
      console.error("lawyer retry", e);
    }
  }
  if (!answer || answer.length < 40) {
    // Страховка: бесплатный запасной провайдер — клиент всё равно получает разбор.
    try {
      const fb = await generateFallback(sys, historyText(turns) + "Вопрос клиента: " + text, 60_000);
      if (fb && fb.text && fb.text.length >= 200) answer = stripInventedActs(attachSources(sanitizePost(fb.text)));
    } catch (e) {
      console.error("lawyer fallback", e);
    }
  }
  if (!answer || answer.length < 40) {
    // Модель не ответила (лимит или сбой) — клиент всё равно получает разбор,
    // собранный по нормам из проверенной базы (без выдуманных реквизитов).
    answer = degradedLegalAnswer({
      topic: text,
      source: "вашему обращению",
      note: "Подробную правовую оценку соберу, когда уточните детали: какие документы есть, что именно сделала другая сторона и какой результат вам нужен.",
    });
    answer = await localized(
      `🆓 Разбор по вашей теме — на нормах, которые я сверяла с официальным текстом.\n\n${answer}`,
      lang,
      customLang,
    );
  }
  // Проверка шаблона ответа: все блоки по порядку, «Оговорка» и «Что уточнить»,
  // у каждой нормы — полное наименование акта и номер статьи, без обещаний.
  let vres = validateAnswer(answer, kind);
  if (!vres.ok && Date.now() - t0 < 220_000) {
    // Одна попытка переписать ответ строго по шаблону.
    try {
      const fixed = await generateLong(
        sys +
          "\n\nТвой предыдущий ответ не прошёл проверку структуры. Перепиши ответ строго по шаблону ниже, " +
          "не меняя порядок заголовков и не выдумывая реквизиты норм.\n" +
          templatePrompt(kind, lang) +
          "\nЧто было не так: " +
          JSON.stringify({
            missing: vres.missing,
            order: vres.order,
            citations: vres.citations.slice(0, 5),
            guarantees: vres.guarantees,
          }),
        historyText(turns) + "Вопрос клиента: " + text,
        120_000,
      );
      const cand = stripInventedActs(sanitizePost(fixed?.text || ""));
      if (cand && cand.trim().length >= 200) {
        const v2 = validateAnswer(cand, kind);
        if (v2.ok) {
          answer = cand;
          vres = v2;
        }
      }
    } catch (e) {
      console.error("lawyer template regen", e);
    }
  }
  if (!vres.ok) {
    // Ответ не по шаблону: клиенту — осторожный разбор без выдуманных номеров,
    // Анне — служебный лог с причинами.
    await notifyAdmin(
      `⚠️ Ответ не прошёл проверку шаблона (${kind}).\n` +
        `Не хватает блоков: ${vres.missing.join(", ") || "—"}\n` +
        `Порядок нарушен: ${vres.order.join(", ") || "—"}\n` +
        `Проблемы со ссылками: ${vres.citations.slice(0, 3).join(" | ") || "—"}\n` +
        `Обещания: ${vres.guarantees.join(", ") || "—"}\n` +
        `Текст запроса: ${String(text).slice(0, 200)}`,
    );
    answer = cautiousAnswer(String(text).slice(0, 120), kind, lang);
  }
  answer = citationWarning(answer);
  saveTurn(userId, text, answer);
  const footer =
    lang === "ru"
      ? `\n\nПроверить актуальную редакцию норм: https://pravo.gov.ru/proxy/ips/?\nПоиск КонсультантПлюс: https://www.consultant.ru/search/?q=\n\n${DISCLAIMER}`
      : `\n\nCheck the current wording of the norms: https://pravo.gov.ru/proxy/ips/?\nConsultantPlus search: https://www.consultant.ru/search/?q=`;
  return answer + footer;
}

/* ---------- медиа ---------- */


/** Тема для разбора по медиа: вид вложения, имя файла, подпись и распознанный текст. */
function mediaTopic(kind: string, fileName: string, caption: string, recognized: string): string {
  const parts: string[] = [];
  const fn = (fileName || "").trim();
  if (fn) parts.push(`Файл: ${fn}`);
  const cap = (caption || "").trim();
  if (cap) parts.push(`Подпись: ${cap}`);
  const rec = (recognized || "").trim();
  if (rec) parts.push(`Распознано с ${kind}: ${rec}`);
  else parts.push(`Клиент прислал ${kind} без распознаваемого текста.`);
  return parts.join("\n");
}

async function handleMedia(chatId: number, userId: number, message: Record<string, any>) {
  const lang = userLang(userId);
  const kind = detectKind(message);
  // Мгновенное подтверждение: расшифровка и разбор идут после него.
  const ackKind = kind === "voice" || kind === "audio" || kind === "video_note" ? "voice" : kind === "video" ? "video" : kind === "photo" ? "photo" : "doc";
  await quickAck(chatId, lang, kvGet(`lang:${userId}`) || "", ackKind as any);

  if (kind === "voice" || kind === "audio" || kind === "video_note") {
    const fileId = message.voice?.file_id || message.audio?.file_id || message.video_note?.file_id;
    const srcName = message.video_note?.file_id ? "note.mp4" : message.audio?.file_id ? "audio.m4a" : "audio.ogg";
    let recognized = "";
    try {
      const buf = await downloadTelegramFile(BOT_TOKEN, await filePath(fileId));
      const mp3 = await toMp3(buf, srcName);
      recognized = await transcribeAudio(mp3, "audio.mp3");
    } catch {
      // Речь не распознана (тишина, шум, формат) — для кружка и видео пробуем кадры.
      try {
        const buf = await downloadTelegramFile(BOT_TOKEN, await filePath(fileId));
        const frames = await extractFrames(buf, 2, srcName);
        for (const f of frames) {
          try {
            recognized += (await describeImage(
              f.toString("base64"),
              "Опиши по-русски, что на кадре, и выпиши ключевой текст: это документ, претензия, жалоба или скриншот оплаты?",
            )) + "\n";
          } catch {
            /* кадр не распознан */
          }
        }
      } catch {
        /* файла нет */
      }
    }
    if (!recognized.trim()) {
      // Ни речи, ни кадров: клиент всё равно получает разбор и подсказку, как продолжить.
      await sendLong(
        chatId,
        degradedLegalAnswer({
          topic: "",
          source: "вашему голосовому сообщению",
          note: "Голосовое не удалось разобрать автоматически. Опишите ситуацию текстом в двух-трёх предложениях (что произошло, когда, чего хотите добиться) — и я разберу её по нормам закона.",
        }),
      );
      return;
    }
    await handleText(chatId, userId, "", recognized, true);
    return;
  }

  if (kind === "video") {
    try {
      const buf = await downloadTelegramFile(BOT_TOKEN, await filePath(message.video.file_id));
      const frames = await extractFrames(buf, 2, "video.mp4");
      let recognized = "";
      for (const f of frames) {
        try {
          recognized += (await describeImage(f.toString("base64"), "Опиши изображение по-русски: это документ, договор, жалоба или скриншот оплаты? Выпиши ключевой текст.")) + "\n";
        } catch {
          /* пропускаем кадр */
        }
      }
      const audio = await extractAudio(buf, "video.mp4");
      if (audio) {
        try {
          recognized += (await transcribeAudio(await toMp3(audio, "v.mp3"), "video.mp3")) + "\n";
        } catch {
          /* без звука */
        }
      }
      const topic = mediaTopic("видео", "", message.caption || "", recognized);
      if (!recognized.trim()) {
        await sendLong(chatId, IMAGE_FAILED);
      }
      await handleText(chatId, userId, "", topic, true);
    } catch {
      await sendLong(chatId, IMAGE_FAILED);
    }
    return;
  }

  if (kind === "photo") {
    try {
      const photos = message.photo as any[];
      const big = photos[photos.length - 1];
      const buf = await downloadTelegramFile(BOT_TOKEN, await filePath(big.file_id));
      // Анна пересылает скриншот push/SMS Сбера о переводе → подтверждаем заказ.
      if (isAdminUser(userId)) {
        try {
          const asPayment = await describeImage(
            buf.toString("base64"),
            "Если на скриншоте входящий перевод/зачисление на карту Сбербанка, ответь одной строкой строго в формате: «Перевод <сумма с копейками> ₽ от <имя плательщика>». Если это не уведомление о зачислении, ответь одним словом: нет.",
          );
          if (await tryBankNotice(chatId, asPayment)) return;
        } catch {
          /* продолжаем как с обычным изображением */
        }
      }
      let recognized = "";
      try {
        recognized = await describeImage(
          buf.toString("base64"),
          "Это документ, договор, претензия, жалоба или скриншот оплаты? Опиши по-русски, что на изображении, и выпиши ключевой текст. Если это скриншот оплаты — назови сумму и признаки оплаты.",
        );
      } catch {
        // Модель недоступна — не молчим: разбор соберём по деградационному пути.
        recognized = "";
      }
      // Скриншот выписки от клиента: распознанный текст разбираем как выписку.
      if (!isAdminUser(userId) && textLooksLikeStatement(recognized)) {
        const rows = parseText(recognized);
        await applyClientStatement(chatId, userId, userLang(userId), rows, "скрин выписки");
        return;
      }
      const topic = mediaTopic("фотография", "", message.caption || "", recognized);
      await handleText(chatId, userId, "", topic, true);
    } catch {
      await sendLong(chatId, IMAGE_FAILED);
    }
    return;
  }

  if (kind === "document") {
    try {
      const doc = message.document;
      const buf = await downloadTelegramFile(BOT_TOKEN, await filePath(doc.file_id));
      if (isAdminUser(userId) && looksLikeStatement(doc.file_name || "")) {
        const rows = await parseStatementFile(doc.file_name || "stmt.txt", buf);
        const n = addStatement(rows);
        await sendLong(chatId, `Выписка загружена: строк ${n}. ${statementSummary().count} всего в базе. Проверяю оплаты…`);
        await sweepPayments();
        return;
      }
      // Клиент прислал выписку (PDF/CSV/XLSX/TXT) — разбираем тем же кодом
      // и сверяем строки с его неоплаченными заказами.
      if (!isAdminUser(userId) && looksLikeStatement(doc.file_name || "")) {
        const rows = await parseStatementFile(doc.file_name || "stmt.txt", buf);
        await applyClientStatement(chatId, userId, userLang(userId), rows, doc.file_name || "выписка");
        return;
      }
      const text = await extractTextFromFile(doc.file_name || "doc.txt", buf);
      const topic = mediaTopic("документ", doc.file_name || "", doc.caption || "", clipForBrief(text));
      await handleText(chatId, userId, "", topic, true);
    } catch {
      await sendLong(chatId, "Не смогла прочитать файл. Опишите задачу текстом.");
    }
    return;
  }

  await sendLong(chatId, replyForKindLocalized(lang, kind));
}

async function filePath(fileId: string): Promise<string> {
  const f = await bot.api.getFile(fileId);
  return f.file_path!;
}

/* ---------- фоновые проверки ---------- */

/** Забирает свежие зачисления из СберБизнес API (если настроен) и кладёт их в таблицу выписки. */
async function pullBankTransactions() {
  try {
    const txns = await fetchIncoming();
    if (!txns || !txns.length) return;
    const rows = txns
      .filter((t) => !isSeen(t.id))
      .map((t) => {
        const ts = Date.parse(t.date) || Date.now();
        return { ts, amount: t.amount, payer: t.payer, raw: `sber:${t.id}` };
      });
    if (rows.length) addStatement(rows);
    for (const t of txns) markSeen(t.id);
  } catch (e) {
    console.error("pullBankTransactions", e);
  }
}

/**
 * Оплаты по чекам «Мой налог».
 * Если у Анны включено автоформирование чеков по карте, каждый входящий перевод
 * СБП становится чеком в ФНС. Бот читает новые чеки и сам сопоставляет их
 * с заказами по сумме с уникальными копейками — без банка и без провайдера.
 */
let fnsBackoffUntil = 0;

async function pullFnsIncomes() {
  try {
    // Читаем «Мой налог» только когда есть неоплаченные заказы: не дёргаем ФНС зря
    // и не ловим блокировку по частоте запросов (чеки важнее опроса).
    if (!awaitingOrders().length) return;
    if (Date.now() < fnsBackoffUntil) return;
    // Первый запуск: старые чеки просто запоминаем, чтобы не заваливать Анну
    // уведомлениями обо всех прошлых доходах.
    const hasHistory = kvGet("fns:seen_incomes") !== null;
    const res = await newIncomes();
    if (!res.ok) {
      fnsBackoffUntil = Date.now() + 30 * 60_000;
      console.error("pullFnsIncomes: ФНС недоступна, пауза 30 минут");
      return;
    }
    const incomes = res.data;
    if (!incomes.length) return;
    if (!hasHistory) {
      for (const inc of incomes) markIncomeSeen(inc.uuid);
      return;
    }
    for (const inc of incomes) {
      markIncomeSeen(inc.uuid);
      const order = matchOrderByAmount(inc.amount);
      if (order && !order.paid_at) {
        // Чек уже есть — второй не выбиваем, привязываем этот.
        kvSet(`fns:receipt:${order.id}`, inc.uuid);
        await confirmPayment(order, inc.amount, "чек в «Мой налог»");
        continue;
      }
      if (!order) {
        await notifyAdmin(
          `ℹ️ В «Мой налог» появился чек на ${money(inc.amount)}, но подходящего неоплаченного заказа нет. Если это оплата клиента — сверьте вручную: /orders`,
        );
      }
    }
  } catch (e) {
    console.error("pullFnsIncomes", e);
  }
}

async function sweepPayments() {
  await pullBankTransactions();
  await pullFnsIncomes();
  for (const o of awaitingOrders()) {
    const total = payableTotal(o);
    const row = findPaymentForOrder(o.base_price, total, o.created_at, ESCALATION_PER_DAY, o.kopecks ?? 0, o.id);
    if (!row) continue;
    markMatched(row.id);
    updateOrder(o.id, { paid_at: Date.now(), status: "paid", price: row.amount });
    try {
      await sendLong(o.user_id, t(userLang(o.user_id), "paid_ok"));
      await sendReceipt(o.user_id, o.id);
      await notifyAdmin(`💰 Оплата по заказу #${o.id}: ${money(row.amount)} (услуга «${findService(o.service_code)?.title ?? o.service_code}», клиент ${o.username || "id" + o.user_id}).`);
      await startWork(o.user_id, o.id);
      await fiscalForOrder(o.id);
    } catch {
      /* клиент мог заблокировать бота */
    }
  }
}

async function remindUnpaid() {
  for (const o of openOrders()) {
    if (o.status !== "awaiting") continue;
    if (o.base_price <= 0) continue;
    const days = waitingDays(o.created_at, Date.now());
    // Не ждём сутки: через 2 часа без оплаты мягко напоминаем и даём реквизиты,
    // чтобы клиент не ушёл, пока Анна не на связи.
    const waited = Date.now() - o.created_at;
    if (waited >= 2 * 3600_000 && days < 1 && o.notified < 1) {
      const t0 = payableTotal(o);
      const cfg0 = payConfig();
      try {
        await sendLong(o.user_id, `⏳ Заказ #${o.id}: ждём оплату ${money(t0)} уже 2 часа.

${paymentLine(t0)}${cfg0.bank ? `, ${cfg0.bank}` : ""}.

Оплатите — и я сразу возьмусь за работу. Если не сегодня, завтра цена вырастет на ${money(ESCALATION_PER_DAY)} (составит ${money(t0 + ESCALATION_PER_DAY)}).`, {
          reply_markup: { inline_keyboard: [[{ text: "✅ Я оплатил", callback_data: `paid:${o.id}` }]] },
        });
        updateOrder(o.id, { notified: 1 });
      } catch {
        /* игнорируем */
      }
      continue;
    }
    if (days < 1) continue;
    if (o.notified >= days) continue;
    const total = payableTotal(o);
    try {
      await sendLong(
        o.user_id,
        (await localized(t(userLang(o.user_id), "reminder", { id: o.id, per: String(ESCALATION_PER_DAY), sum: money(total) }), userLang(o.user_id))) +
          "\n\n" + (await localized(growthNotice(o), userLang(o.user_id))),
      );
      updateOrder(o.id, { notified: days });
    } catch {
      /* игнорируем */
    }
  }
}

/**
 * Предупреждение о росте цены ЗАРАНЕЕ (за 6–12 часов до следующего дня ожидания).
 * Клиенту: «завтра цена вырастет на 3 000 ₽, если не оплатите». Анне — списком.
 * Дубликаты не отправляем: метка на заказ и номер дня ожидания.
 */
async function sweepGrowthWarnings() {
  const now = Date.now();
  const warned: string[] = [];
  for (const o of openOrders()) {
    if (o.status !== "awaiting") continue;
    if (o.base_price <= 0) continue;
    const days = waitingDays(o.created_at, now);
    const nextGrowthAt = o.created_at + (days + 1) * 24 * 3600_000;
    const hoursLeft = (nextGrowthAt - now) / 3600_000;
    if (hoursLeft < 6 || hoursLeft > 12) continue;
    const key = `growthwarn:${o.id}:${days + 1}`;
    if (kvGet(key)) continue;
    kvSet(key, String(nextGrowthAt));
    const current = payableTotal(o);
    const next = current + ESCALATION_PER_DAY;
    try {
      await sendLong(
        o.user_id,
        (await localized(
          `⚠️ Заказ #${o.id}: завтра цена вырастет на ${money(ESCALATION_PER_DAY)}, если не оплатить.\n\n` +
            `Сейчас к оплате — ${money(current)}.\n` +
            `После роста — ${money(next)}.\n\n` +
            `${paymentLine(current)}\n\nОплатите до завтра — и сумма зафиксируется.`,
          userLang(o.user_id),
        )),
        { reply_markup: { inline_keyboard: [[{ text: "✅ Я оплатил", callback_data: `paid:${o.id}` }]] } as any },
      );
      warned.push(`#${o.id} ${findService(o.service_code)?.title || o.service_code} — ${money(current)} → ${money(next)}`);
    } catch {
      /* клиент мог заблокировать бота */
    }
  }
  if (warned.length) {
    try {
      await notifyAdmin(
        `⏳ Завтра цена вырастет на ${money(ESCALATION_PER_DAY)} у ${warned.length} заказ(ов):\n` +
          warned.map((x) => `• ${x}`).join("\n"),
      );
    } catch {
      /* лог не критичен */
    }
  }
}

/** Автопосты и опросы канала. */
async function runChannelCycle() {
  try {
    await runAutoPost(bot);
  } catch (e) {
    console.error("autoPost", e);
  }
  try {
    await runAutoPoll(bot);
  } catch (e) {
    console.error("autoPoll", e);
  }
  try {
    await runAutoCartoon();
  } catch (e) {
    console.error("autoCartoon", e);
  }
}

/* ---------- калькулятор цены ---------- */

/** Сколько полных дней клиент уже ждёт по своим неоплаченным заказам. */
function calcWaitingDays(userId: number): number {
  const now = Date.now();
  let d = 0;
  for (const o of listOrders()) {
    if (o.user_id !== userId) continue;
    if (o.paid_at) continue;
    if (o.status === "paid" || o.status === "issued" || o.status === "done") continue;
    if (o.base_price <= 0) continue;
    d = Math.max(d, waitingDays(o.created_at, now));
  }
  return d;
}

/** Старт калькулятора: выбор отрасли права. */
async function calcStart(chatId: number, userId: number): Promise<void> {
  const step = calcStep({
    isAdmin: isAdminUser(userId),
    waitingDays: calcWaitingDays(userId),
    data: "calc:cat:__all",
  });
  if (step.kind === "menu") {
    await sendMenu(chatId);
    return;
  }
  await sendLong(chatId, step.text, { reply_markup: step.keyboard as any });
}

/* ---------- бот ---------- */

bot.command("start", async (ctx) => {
  const id = ctx.from!.id;
  const lang = userLang(id);
  try {
    await sendLong(id, await ui(lang, id, "start"));
    await sendLong(id, await localized(bio(lang), lang));
    await sendMenu(id);
  } catch (e) {
    console.error("cmd:start", e);
    await safeError(id);
  }
});

bot.command(["about", "bio", "me"], async (ctx) => {
  const id = ctx.from!.id;
  const lang = userLang(id);
  try {
    await sendSelfie(id, lang);
    await sendLong(id, await localized(bio(lang), lang));
    await sendMenu(id);
  } catch (e) {
    console.error("cmd:about", e);
    await safeError(id);
  }
});

bot.command(["price", "prices", "services"], async (ctx) => {
  const id = ctx.from!.id;
  try {
    await sendLong(id, await localized(priceList(), userLang(id)));
  } catch (e) {
    console.error("cmd:price", e);
    await safeError(id);
  }
});

bot.command(["calc", "calculator"], async (ctx) => {
  await calcStart(ctx.chat!.id, ctx.from!.id);
});

bot.command("help", async (ctx) => {
  const id = ctx.from!.id;
  try {
    await sendLong(id, t(userLang(id), "help"));
    await sendMenu(id);
  } catch (e) {
    console.error("cmd:help", e);
    await safeError(id);
  }
});

bot.command("my", async (ctx) => {
  const id = ctx.from!.id;
  const orders = listOrders().filter((o) => o.user_id === id).slice(0, 10);
  try {
    await sendLong(id, orders.length
      ? orders.map((o) => `#${o.id} ${findService(o.service_code)?.title || o.service_code} — ${o.status} — ${money(o.price)}`).join("\n")
      : t(userLang(id), "no_order"));
  } catch (e) {
    console.error("cmd:my", e);
    await safeError(id);
  }
});

bot.command(["cabinet", "kabinet", "cab"], async (ctx) => {
  if (!isAdminUser(ctx.from!.id)) {
    await ctx.reply("Кабинет доступен только автору канала.");
    return;
  }
  await ctx.reply("👩‍💼 Кабинет Анны: продвижение канала. Что делаем?", { reply_markup: cabinetKeyboard() as any });
});

bot.command("menu", async (ctx) => {
  await sendMenu(ctx.from!.id);
});

bot.command("lang", async (ctx) => {
  await sendLong(ctx.chat!.id, t(userLang(ctx.from!.id), "lang_menu"), { reply_markup: languageKeyboard() as any });
});

bot.command(["channel", "kanal"], async (ctx) => {
  const id = ctx.from!.id;
  const lang = userLang(id);
  try {
    await sendLong(
      id,
      await localized(
        "📢 Мой канал «Юридическая помощь | Анна» — @anya_legal_help\n\n" +
        "Там разборы: как читать договор, как писать претензию, что делать до подписания.",
        lang,
      ),
    );
  } catch (e) {
    console.error("cmd:channel", e);
    await safeError(id);
  }
});

/* Посты и опросы в канале — считаем статистику и голоса. */
bot.on(["channel_post", "edited_channel_post"], async (ctx) => {
  try {
    const msg = ctx.message as any;
    const poll = msg?.poll;
    if (poll?.question) {
      rememberChannelText(poll.question + "\n" + (poll.options || []).map((o: any) => o.text).join("\n"));
    } else if (msg?.text || msg?.caption) {
      rememberChannelText(String(msg.text || msg.caption || ""));
    }
    if (poll?.options?.length) {
      const total = (poll.options || []).reduce(
        (s: number, o: any) => s + (o.voter_count || 0),
        0,
      );
      recordChannelPost(true, (poll.options || []).map((o: any) => o.text));
      if (total > 0) {
        (poll.options || []).forEach((o: any, i: number) => {
          if (o.voter_count) recordPollVote(i, total);
        });
      }
    } else {
      recordChannelPost(false);
    }
  } catch {
    /* статистика не критична */
  }
});

bot.on("callback_query:data", async (ctx) => {
  const data = ctx.callbackQuery.data;
  try {
    await ctx.answerCallbackQuery();
  } catch {
    /* callback мог протухнуть */
  }
  if (!data) return;
  try {
    await handleCallback(ctx, data);
  } catch (e) {
    console.error("callback_query", e);
    try {
      await ctx.reply("Что-то пошло не так, попробуйте ещё раз.");
    } catch {
      /* чат недоступен */
    }
  }
});

/** Обработчик нажатий на кнопки: весь код — внутри, ошибки ловит вызывающий. */
async function handleCallback(ctx: any, data: string) {
  const parts = data.split(":");
  const kind = parts[0];
  const rawId = parts[1];
  const rest = parts.slice(2).join(":");
  const id = Number(rawId);

  if (kind === "cab") {
    if (!isAdminUser(ctx.from!.id)) {
      await ctx.reply("Кабинет доступен только автору канала.");
      return;
    }
    if (rawId === "menu" || !rawId) {
      await ctx.reply("👩‍💼 Кабинет Анны: продвижение канала. Что делаем?", { reply_markup: cabinetKeyboard() as any });
      return;
    }
    if (rawId === "promo_post") {
      await ctx.reply("Придумываю тему, которой ещё нет в канале…");
      try {
        await offerPostIdea(ctx.chat!.id);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "promo_poll") {
      try {
        await offerPollIdea(ctx.chat!.id);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "plan") {
      await ctx.reply(planText());
      return;
    }
    if (rawId === "status") {
      await ctx.reply(channelStatus());
      return;
    }
    if (rawId === "pause") {
      pauseChannel();
      await ctx.reply("⏸ Автопосты, опросы и мультики на паузе. Скажите «продолжай», чтобы вернуть.");
      return;
    }
    if (rawId === "resume") {
      resumeChannel();
      await ctx.reply("▶️ Автопосты, опросы и мультики снова работают.");
      return;
    }
    if (rawId === "publish_video") {
      const prev = loadPreview();
      if (!prev) {
        await ctx.reply("Черновик ролика не найден. Скажите «мультик» — сделаю новый.");
        return;
      }
      try {
        const r = await publishCartoon({ cat: prev.cat, topic: prev.topic, image: pickImage(prev.topic, prev.cat) });
        await ctx.reply(`✅ Мультик опубликован в канале (сообщение ${r.id}, ${r.seconds} сек).\nТема: ${prev.topic}`);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось опубликовать: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "report") {
      await ctx.reply(reportText());
      return;
    }
    if (rawId === "cartoon") {
      await ctx.reply("Придумываю тему мультика, которой ещё нет в канале…");
      try {
        await offerCartoonIdea(ctx.chat!.id);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "cartoon_ok") {
      const idea = pendingCartoon.get(ctx.chat!.id);
      if (!idea) {
        await ctx.reply("Тема не найдена, давайте новую.");
        await offerCartoonIdea(ctx.chat!.id);
        return;
      }
      pendingCartoon.delete(ctx.chat!.id);
      startCartoonRender(ctx.chat!.id, idea);
      return;
    }
    if (rawId === "cartoon_pub") {
      const prev = loadPreview();
      if (!prev) {
        await ctx.reply("Черновик не найден. Давайте сделаем новый мультик.");
        await offerCartoonIdea(ctx.chat!.id);
        return;
      }
      try {
        const r = await publishCartoon({ cat: prev.cat, topic: prev.topic, image: pickImage(prev.topic, prev.cat) });
        await ctx.reply(`✅ Мультик опубликован в канале (сообщение ${r.id}, ${r.seconds} сек).\nТема: ${r.topic}`);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось опубликовать: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "cartoon_redo") {
      const prev = loadPreview();
      if (!prev) {
        await ctx.reply("Черновик не найден. Давайте сделаем новый мультик.");
        await offerCartoonIdea(ctx.chat!.id);
        return;
      }
      // Ничего не удаляем: прежний черновик остаётся у Анны в чате.
      clearPreview();
      await ctx.reply("🔁 Переделываю мультик: другой текст, другие кадры и новая озвучка. Пришлю, когда будет готов.");
      startCartoonRender(ctx.chat!.id, { cat: prev.cat, topic: prev.topic, image: pickImage(prev.topic, prev.cat) });
      return;
    }
    if (rawId === "cartoon_new") {
      const prev = pendingCartoon.get(ctx.chat!.id);
      if (prev) rejectCartoonIdea(prev.topic);
      await ctx.reply("Ищу другую тему…");
      try {
        await offerCartoonIdea(ctx.chat!.id);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "post_ok") {
      const idea = pendingPost.get(ctx.chat!.id);
      if (!idea) {
        await ctx.reply("Идея не найдена, давайте новую.");
        await offerPostIdea(ctx.chat!.id);
        return;
      }
      await ctx.reply("Публикую пост с картинкой Анны…");
      try {
        const r = await publishPromoPost(bot, idea);
        pendingPost.delete(ctx.chat!.id);
        await ctx.reply(`✅ Пост опубликован (сообщение ${r.id}).\nТема: ${r.topic}\nОтрасль: ${CATEGORY_TITLES[r.cat]}`);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "post_new") {
      const prev = pendingPost.get(ctx.chat!.id);
      if (prev) rejectPostIdea(prev.topic);
      await ctx.reply("Ищу другую тему…");
      try {
        await offerPostIdea(ctx.chat!.id);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "post_no") {
      const idea = pendingPost.get(ctx.chat!.id);
      if (idea) rejectPostIdea(idea.topic);
      pendingPost.delete(ctx.chat!.id);
      await ctx.reply("Ок, эту тему больше не предложу.");
      return;
    }
    if (rawId === "poll_ok") {
      const idea = pendingPoll.get(ctx.chat!.id);
      if (!idea) {
        await ctx.reply("Вопрос не найден, давайте новый.");
        await offerPollIdea(ctx.chat!.id);
        return;
      }
      try {
        const r = await publishPromoPoll(bot, idea);
        pendingPoll.delete(ctx.chat!.id);
        await ctx.reply(`✅ Опрос опубликован (сообщение ${r.id}).\nВопрос: ${r.question}`);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "poll_new") {
      const idea = pendingPoll.get(ctx.chat!.id);
      if (idea) rejectPollIdea(idea.q);
      try {
        await offerPollIdea(ctx.chat!.id);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "poll_no") {
      const idea = pendingPoll.get(ctx.chat!.id);
      if (idea) rejectPollIdea(idea.q);
      pendingPoll.delete(ctx.chat!.id);
      await ctx.reply("Ок, этот вопрос больше не предложу.");
      return;
    }
    if (rawId === "stats") {
      await sendLong(ctx.chat!.id, await channelStats(bot));
      return;
    }
    if (rawId === "post" && !rest) {
      const areas = areaList().map((a) => ({ cat: a.cat, title: a.title, note: a.note }));
      await ctx.reply("📝 Выберите отрасль права для поста:", { reply_markup: areaKeyboard("post", areas) as any });
      return;
    }
    if (rawId === "poll" && !rest) {
      const areas = areaList().map((a) => ({ cat: a.cat, title: a.title, note: a.note }));
      await ctx.reply("📊 Выберите отрасль права для опроса:", { reply_markup: areaKeyboard("poll", areas) as any });
      return;
    }
    if (rawId === "post" && rest) {
      const cat = rest as Category;
      await ctx.reply("Публикую пост…");
      try {
        const r = await publishAreaPost(bot, cat);
        await ctx.reply(`✅ Пост опубликован: ${CATEGORY_TITLES[cat]} (сообщение ${r.id}).`);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "poll" && rest) {
      const cat = rest as Category;
      try {
        const r = await publishAreaPoll(bot, cat);
        await ctx.reply(`✅ Опрос опубликован: ${CATEGORY_TITLES[cat]} (сообщение ${r.id}).`);
      } catch (e) {
        await ctx.reply(`⚠️ Не удалось: ${(e as Error).message}`);
      }
      return;
    }
    if (rawId === "profile") {
      const pending = profilePending();
      if (!pending.length) {
        await ctx.reply("✅ Посты о канале уже опубликованы.");
        return;
      }
      await ctx.reply(`Публикую посты о канале: ${pending.length}…`);
      let n = 0;
      for (const kind of pending) {
        try {
          const r = await publishProfilePost(bot, kind);
          n++;
          await ctx.reply(`✅ ${r.topic} — ${r.id}`);
        } catch (e) {
          await ctx.reply(`⚠️ ${kind}: ${(e as Error).message}`);
        }
        await new Promise((r) => setTimeout(r, 2500));
      }
      await ctx.reply(`Готово: ${n} постов о канале.`);
      return;
    }
    if (rawId === "post_all") {
      const pending = areasWithoutPost();
      if (!pending.length) {
        await ctx.reply("✅ Посты по всем отраслям уже опубликованы.");
        return;
      }
      await ctx.reply(`Публикую посты по отраслям: ${pending.length}…`);
      let n = 0;
      for (const cat of pending) {
        try {
          const r = await publishAreaPost(bot, cat);
          n++;
          await ctx.reply(`✅ ${CATEGORY_TITLES[cat]} — ${r.id}`);
        } catch (e) {
          await ctx.reply(`⚠️ ${CATEGORY_TITLES[cat]}: ${(e as Error).message}`);
        }
        await new Promise((r) => setTimeout(r, 2500));
      }
      await ctx.reply(`Готово: ${n} постов.`);
      return;
    }
  }

  if (kind === "paid" && id) {
    await checkPayment(ctx.from!.id, ctx.from!.id, id, userLang(ctx.from!.id));
    return;
  }
  if (kind === "lang" && rawId && (SUPPORTED as string[]).includes(rawId)) {
    const lang = rawId as Lang;
    setUserLang(ctx.from!.id, lang);
    await sendLong(ctx.chat!.id, await ui(lang, ctx.from!.id, "lang_set", { lang: LANG_NAMES[lang], help: await ui(lang, ctx.from!.id, "help") }));
    await sendMenu(ctx.from!.id);
    return;
  }
  if (kind === "cat") {
    if (rawId === "__all" || !rawId) {
      await sendLong(ctx.chat!.id, t(userLang(ctx.from!.id), "category_menu"), { reply_markup: categoryKeyboard() as any });
      return;
    }
    const catInfo = servicesByCategory().find((c) => c.category === rawId);
    if (catInfo) {
      await sendLong(ctx.chat!.id, `${catInfo.title}`, { reply_markup: serviceKeyboard(catInfo.category) as any });
    } else {
      await sendLong(ctx.chat!.id, t(userLang(ctx.from!.id), "category_menu"), { reply_markup: categoryKeyboard() as any });
    }
    return;
  }
  if (kind === "svc" && rawId) {
    const svc = findService(rawId);
    if (!svc) return;
    const lang = userLang(ctx.from!.id);
    // Карточка услуги бывает длиннее 4096 символов — режем на части.
    await sendLong(ctx.chat!.id, await localized(serviceCard(rawId), lang), {
      reply_markup: serviceActionKeyboard(rawId) as any,
    });
    return;
  }

  // «Цена и условия»: точная сумма, что входит, срок, рост цены, реквизиты оплаты.
  if (kind === "svcinfo" && rawId) {
    const svc = findService(rawId);
    if (!svc) return;
    const lang = userLang(ctx.from!.id);
    const cfg = payConfig();
    await sendLong(
      ctx.chat!.id,
      await localized(
        [
          `💵 ${svc.title} — ${money(svc.price)}`,
          "",
          svc.short,
          "",
          "Что входит:",
          ...svc.includes.map((i) => `• ${i}`),
          "",
          `Срок: ${svc.deadline}`,
          "",
          "Как растёт цена:",
          escalationNotice(svc.price),
          "",
          "Как оплатить:",
          paymentLine(svc.price) + (cfg.bank ? `, ${cfg.bank}` : "") + ".",
          "",
          "Работу начинаю после поступления оплаты. Чек — на фактически полученную сумму.",
        ].join("\n"),
        lang,
      ),
      { reply_markup: serviceActionKeyboard(rawId) as any },
    );
    return;
  }

  // «Оплатить»: заводим заказ и ведём клиента по брифу к оплате.
  if (kind === "svcbuy" && rawId) {
    const svc = findService(rawId);
    if (!svc) return;
    const lang = userLang(ctx.from!.id);
    await sendLong(ctx.chat!.id, await localized(serviceCard(rawId), lang));
    await beginService(ctx.chat!.id, ctx.from!.id, ctx.from!.username || "", rawId, lang);
    return;
  }

  // «Мои заказы» из экрана услуги.
  if (kind === "myorders") {
    const lang = userLang(ctx.from!.id);
    await sendLong(ctx.chat!.id, await ui(lang, ctx.from!.id, "no_order"));
    const orders = listOrders().filter((o) => o.user_id === ctx.from!.id).slice(0, 10);
    if (orders.length) {
      await sendLong(
        ctx.chat!.id,
        orders
          .map((o) => {
            const paid = o.status === "paid" || o.status === "issued" || !!o.paid_at;
            const sum = paid ? o.price : payableTotal(o);
            return `#${o.id} ${findService(o.service_code)?.title || o.service_code} — ${o.status} — ${money(sum)}`;
          })
          .join("\n"),
      );
    }
    return;
  }

  /* Калькулятор цены: отрасль → услуга → расчёт. */
  if (kind === "calc") {
    const chatId = ctx.chat!.id;
    const userId = ctx.from!.id;
    const step = calcStep({
      isAdmin: isAdminUser(userId),
      waitingDays: calcWaitingDays(userId),
      data,
    });
    if (step.kind === "menu") {
      await sendMenu(chatId);
      return;
    }
    await sendLong(chatId, step.text, { reply_markup: step.keyboard as any });
    return;
  }
}

bot.on("message:text", async (ctx) => {
  const text = ctx.message.text;
  const userId = ctx.from!.id;
  const username = ctx.from!.username || "";
  try {
    await handleText(ctx.chat.id, userId, username, text);
  } catch (e) {
    console.error("handleText", e);
    await ctx.reply("Что-то пошло не так. Попробуйте ещё раз или напишите задачу текстом.");
  }
});

for (const ev of ["message:voice", "message:audio", "message:video", "message:video_note", "message:photo", "message:document"] as const) {
  bot.on(ev, async (ctx) => {
    try {
      await handleMedia(ctx.chat.id, ctx.from!.id, ctx.message as any);
    } catch (e) {
      console.error(ev, e);
      await ctx.reply(RECOGNIZE_FAILED);
    }
  });
}

bot.catch((e) => {
  console.error("bot error", e.error);
});

/* ---------- HTTP ---------- */

app.get("/health", (c) => c.json({
  ok: true,
  bot: BOT_NAME,
  groq: hasGroq(),
  admin: isAdminUser(ADMIN_ID),
  data: DATA_DIR,
  channel: CHANNEL_ID,
  paused: isPaused(),
  langs: SUPPORTED,
  guard: guardStatus(),
  // Авто-опрос банка по API: канал дополнительный, не обязательный.
  // Оплата определяется тремя независимыми путями: «Мой налог» (ФНС),
  // выписка (файл/скрин от клиента или Анны) и распознанное банковское SMS.
  bankPolling: sberConfigured() ? "on" : "off",
  bankPollingNote: sberConfigured()
    ? "Авто-опрос банка включён (SBER_* заданы)."
    : "Авто-опрос банка отключён: не заданы SBER_ACCOUNT_NUMBER/SBER_ACCESS_TOKEN (или SBER_CLIENT_ID/SBER_CLIENT_SECRET). " +
      "Это дополнительный канал: оплата всё равно определяется по «Мой налог», по выписке (PDF/CSV/XLSX/скрин) и по банковскому SMS.",
}));
app.get("/ping", (c) => c.json({ pong: true }));
app.get("/tg", (c) => c.json({ ok: true, bot: BOT_NAME }));
app.post("/webhook", async (c) => {
  try {
    const update = await c.req.json();
    await bot.handleUpdate(update as never);
  } catch (e) {
    console.error("webhook", e);
  }
  // Сторож канала: свой интервал (раз в сутки), поэтому лишних запросов не будет.
  // Так проверка случается и тогда, когда /cron никто не дёргает, а Анна пишет боту.
  void runChannelGuard(guardDeps).catch(() => {});
  return c.json({ ok: true });
});
/**
 * Общий внутренний путь подтверждения оплаты.
 * Используется и вебхуками провайдеров, и ручным endpoint /pay/notify.
 */
async function confirmPayment(order: Order, amount: number, source: string): Promise<void> {
  const paidAmount = Math.round(amount * 100) / 100;
  updateOrder(order.id, { paid_at: Date.now(), status: "paid", price: paidAmount });
  // Платёж зафиксирован — провайдеру отвечаем сразу. Генерация ответа занимает
  // до минуты, и с ней вебхук получал бы таймаут, поэтому остальное — в фоне.
  void afterPayment(order, paidAmount, source);
}

/**
 * Оплата абонентского тарифа превращает заказ в абонемент на 30 дней:
 * клиент получает срок и лимиты, Анна — уведомление о старте или продлении.
 */
async function activateSub(order: Order, paidAmount: number): Promise<void> {
  const r = startSub(order.id);
  if (!r) return;
  const s = r.sub;
  const lang = userLang(order.user_id);
  await sendLong(
    order.user_id,
    await localized(
      `${r.renewed ? "🔄 Абонемент продлён" : "✅ Абонемент оформлен"}: тариф «${s.title}» до ${subDate(s.endsAt)}.\n` +
        `${subLine(s)}\n\n` +
        `Пишите вопросы прямо в чат — отвечаю без новой оплаты, время списывается по факту работы ` +
        `(${s.minutesLimit > 0 ? `${s.minutesLimit / 60} ч в месяц` : "без ограничения по времени"}).`,
      lang,
      kvGet(`lang:${order.user_id}`) || "",
      30_000,
    ),
  );
  await notifyAdmin(
    `${r.renewed ? "🔄 Продление абонемента" : "💳 Новый абонемент"}: «${s.title}», ${money(paidAmount)}, ` +
      `клиент ${order.username || "id " + order.user_id}, действует до ${subDate(s.endsAt)} (заказ #${order.id}).`,
  );
}

/** Уведомления, чек и запуск работы после оплаты. Ошибки не откатывают платёж. */
async function afterPayment(order: Order, paidAmount: number, source: string): Promise<void> {
  // Каждый шаг отдельно: если клиент заблокировал бота, чек в ФНС всё равно должен уйти.
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.error("afterPayment:" + name, e);
    }
  };
  await step("client", () => sendLong(order.user_id, t(userLang(order.user_id), "paid_ok")));
  await step("receipt", () => sendReceipt(order.user_id, order.id));
  await step("admin", () =>
    notifyAdmin(
      `💰 Оплата по заказу #${order.id} подтверждена (${source}): ${money(paidAmount)} ` +
      `(услуга «${findService(order.service_code)?.title ?? order.service_code}», клиент ${order.username || "id" + order.user_id}).`,
    ),
  );
  await step("work", () => startWork(order.user_id, order.id));
  await step("sub", () => activateSub(order, paidAmount));
  await step("fiscal", () => fiscalForOrder(order.id));
}

/**
 * Маршруты приёма оплаты: вебхуки провайдеров POST /pay/webhook/<provider>
 * (robokassa | yukassa | tbank | yoomoney | leadpay | generic) и общий
 * внутренний путь POST /pay/notify.
 *
 * Провайдер присылает уведомление об оплате. Мы проверяем подпись (по ключам из env),
 * сопоставляем сумму с заказом по уникальным копейкам и переводим заказ в «оплачен»:
 * клиент получает подтверждение и чек, Анна — уведомление, работа начинается,
 * формируется чек в «Мой налог».
 */

// ЮMoney: адрес уведомлений можно указать как /pay/webhook/yoomoney
// или как /webhook/payment — поддерживаем оба, чтобы не зависеть от настроек.
const payDeps = {
  getOrder: (id: number) => getOrder(id),
  matchByAmount: (amount: number) => matchOrderByAmount(amount),
  allowedAmounts: (id: number) => {
    const o = getOrder(id);
    return o ? acceptableAmounts(o) : [];
  },
  currentTotal: (id: number) => {
    const o = getOrder(id);
    return o ? payableTotal(o) : 0;
  },
  isPaid: (id: number) => !!getOrder(id)?.paid_at,
  orderStatus: (id: number) => getOrder(id)?.status ?? "unknown",
  manualSecret: () => process.env.PAY_NOTIFY_SECRET || "",
  confirm: async (orderId: number, amount: number, source: string) => {
    const order = getOrder(orderId);
    if (!order) return;
    await confirmPayment(order, amount, source);
  },
  warn: (text: string) => notifyAdmin(text),
  isProcessed: (key: string) => isProcessed(key),
  markProcessed: (key: string) => markProcessed(key),
  payKey: (provider: string, externalId: string | undefined, orderId?: number, amount?: number) =>
    payKey(provider, externalId, orderId, amount),
};
app.route("/", createPayApp(payDeps));

/**
 * Зависимости сторожа канала: Bot API, личка Анны и id бота.
 * Сторож только читает состояние канала и пишет Анне; права не меняет.
 */
const guardDeps: GuardDeps = {
  api: bot.api as unknown as GuardDeps["api"],
  // Тревога идёт прямо в личку Анне: не зависит от того, как настроен ADMIN_CHAT_ID.
  notify: async (text: string) => {
    if (!GUARD_ALERT_CHAT_ID) return;
    await sendLong(GUARD_ALERT_CHAT_ID, text);
  },
  botId: () => bot.botInfo?.id ?? 0,
  chatId: CHANNEL_ID,
};

app.get("/cron", async (c) => {
  await sweepPayments();
  await remindUnpaid();
  await sweepGrowthWarnings();
  await remindSubs();
  await runChannelCycle();
  // Сторож канала: внутри свой интервал (по умолчанию раз в сутки),
  // поэтому частые вызовы /cron не спамят Анну.
  const guard = await runChannelGuard(guardDeps).catch((e) => ({ ok: false, error: String(e) }));
  return c.json({
    ok: true,
    open: openOrders().length,
    awaiting: awaitingOrders().length,
    paid: paidOrders().length,
    channel: CHANNEL_ID,
    paused: isPaused(),
    guard: "changes" in guard ? { ok: guard.ok, ran: guard.ran, changes: guard.changes.length, alerted: guard.alerted } : guard,
  });
});

/** Ручная проверка сторожа: /guard — с интервалом, /guard?force=1 — немедленно. */
app.get("/guard", async (c) => {
  const force = c.req.query("force") === "1" || c.req.query("force") === "true";
  const res = await runChannelGuard(guardDeps, { force });
  return c.json(res);
});

await bot.init();

// Авто-опрос банка по API — дополнительный канал. Если ключи SBER_* не заданы,
// пишем об этом один раз при старте: остальные пути (ФНС «Мой налог», выписка,
// банковское SMS) продолжают работать.
if (!sberConfigured()) {
  console.log(
    "sber: авто-опрос банка отключён (нет SBER_ACCOUNT_NUMBER/SBER_ACCESS_TOKEN или SBER_CLIENT_ID/SBER_CLIENT_SECRET). " +
      "Оплата определяется по «Мой налог», по выписке (файл/скрин) и по банковскому SMS.",
  );
}
try {
  await bot.api.setMyCommands([
    { command: "start", description: "Начать" },
    { command: "price", description: "Цены" },
    { command: "calc", description: "Калькулятор цены" },
    { command: "order", description: "Оформить заказ" },
    { command: "lang", description: "Язык (language)" },
    { command: "about", description: "Обо мне" },
    { command: "my", description: "Мои заказы" },
    { command: "menu", description: "Меню" },
    { command: "cabinet", description: "Кабинет Анны" },
    { command: "help", description: "Помощь" },
  ]);
} catch (e) {
  console.error("setMyCommands", e);
}

const port = Number(process.env.PORT || 3000);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" });
console.log(`[legal-bot] listening on ${port}`);

/** За 3 дня до конца абонемента — напоминание клиенту и закрытие истёкших. */
async function remindSubs(): Promise<void> {
  for (const s of closeExpiredSubs()) {
    try {
      await sendLong(
        s.userId,
        `Абонемент «${s.title}» закончился ${subDate(s.endsAt)}. Дальше — обычные цены по прайсу; продлить можно в любой момент.`,
        { reply_markup: { inline_keyboard: [[{ text: `🔄 Продлить «${s.title}»`, callback_data: `svc:${s.plan}` }]] } as any },
      );
    } catch {
      /* клиент мог заблокировать бота */
    }
  }
  for (const s of subsToRemind()) {
    markSubReminded(s);
    try {
      await sendLong(
        s.userId,
        `⏳ Абонемент «${s.title}» заканчивается ${subDate(s.endsAt)}.\n${subLine(s)}\n` +
          `Продлю по текущей цене — нажмите кнопку, и я пришлю ссылку на оплату.`,
        { reply_markup: { inline_keyboard: [[{ text: `🔄 Продлить «${s.title}»`, callback_data: `svc:${s.plan}` }]] } as any },
      );
      await notifyAdmin(`⏳ У клиента ${s.userId} заканчивается абонемент «${s.title}» ${subDate(s.endsAt)}.`);
    } catch {
      /* не критично */
    }
  }
}

setInterval(() => {
  sweepPayments().catch(() => {});
  remindUnpaid().catch(() => {});
  sweepGrowthWarnings().catch(() => {});
  remindSubs().catch(() => {});
  runChannelCycle().catch(() => {});
  // Сторож канала: раз в сутки по своему интервалу (GUARD_INTERVAL_MIN).
  runChannelGuard(guardDeps).catch(() => {});
}, 10 * 60 * 1000);

// Первая проверка сторожа сразу после старта: при первом запуске она запоминает
// эталонное состояние канала, дальше сравнивает с ним. Ошибки не валят бота.
void runChannelGuard(guardDeps).catch((e) => console.error("[guard] старт", e));

// Чеки «Мой налог» — дополнительный канал: опрашиваем раз в 10 минут и только
// при неоплаченных заказах. ФНС блокирует частые запросы с одного IP,
// а выбивание чеков важнее опроса.
setInterval(() => {
  pullFnsIncomes().catch(() => {});
}, 10 * 60 * 1000);

// Режим long polling (для GitHub Actions, где нет публичного HTTPS-эндпоинта).
// Включается только переменной LONG_POLLING=1: снимает вебхук Telegram
// и читает обновления через getUpdates. По умолчанию поведение прежнее — вебхук.
if (process.env.LONG_POLLING === "1") {
  console.log("[legal-bot] включаю long polling (LONG_POLLING=1)");
  bot.start({
    drop_pending_updates: false,
    onStart: (me) => console.log(`[legal-bot] polling @${me.username}`),
  })
    .then(() => console.log("[legal-bot] long polling завершён"))
    .catch((e) => {
      console.error("[legal-bot] long polling ошибка:", e?.message || e);
      process.exitCode = 1;
    });
}
