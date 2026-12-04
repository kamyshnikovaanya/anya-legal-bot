import { Bot, InputFile } from "grammy";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { SERVICES, findService, servicesByCategory, detectOutOfScope, detectCategory, DISCLAIMER, ESCALATION_PER_DAY, CATEGORY_TITLES, type Category } from "./catalog";
import {
  createOrder, getOrder, getOrderByUser, updateOrder, listOrders, stats,
  isAdmin, setAdmin, loadAdmin, appendAnswer, openOrders, awaitingOrders, paidOrders, kvGet, kvSet,
  type Order,
} from "./db";
import { generateQuick, transcribeAudio, describeImage, hasGroq, translate, detectLanguageLLM } from "./llm";
import { downloadTelegramFile, toMp3, extractAudio, extractFrames, extractTextFromFile } from "./media";
import { mainKeyboard, serviceCard, priceList, categoryKeyboard, serviceKeyboard, languageKeyboard, cabinetKeyboard, areaKeyboard } from "./texts";
import { calcCategoryKeyboard, calcServiceKeyboard, calcDaysKeyboard, calcText } from "./calc";
import { startFlow, getFlow, clearFlow, saveAnswers } from "./state";
import { splitText } from "./split";
import { findPayment, findPaymentForOrder, markMatched, parseStatementFile, addStatement, statementSummary } from "./statement";
import { fetchIncoming, isSeen, markSeen, sberConfigured } from "./sber";
import { isProcessed, markProcessed, payKey } from "./idempotency";
import { priceForOrder, waitingDays, payableTotal, moneyFmt, quotedTotal, escalationNotice } from "./pricing";
import { receiptData, buildReceiptPdf, receiptText } from "./receipt";
import { detectKind, looksLikeStatement, buildRequestText, clipForBrief, RECOGNIZE_FAILED, IMAGE_FAILED } from "./incoming";
import {
  detectLanguage, paymentLine, payConfig, t, unsupportedLangReply,
  replyForKind as replyForKindLocalized, langLabel, LANG_NAMES, SUPPORTED, type Lang,
} from "./i18n";
import { bio, bioShort, NAME_FULL } from "./bio";
import {
  CHANNEL_ID, parseAdminIntent, planText, channelStatus, channelStats, isPaused, pauseChannel, resumeChannel,
  publishPost, publishPoll, runAutoPost, runAutoPoll, CONTENT_PLAN, POLL_PLAN,
  recordChannelPost, recordPollVote, CHANNEL_LINK,
} from "./channel";
import { areaList, areasWithoutPost, publishAreaPost, publishAreaPoll } from "./areas";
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
import { fiscalStatusText, fiscalSmsStart, fiscalSmsCode, registerOrderReceipt } from "./fiscal";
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
import { robokassaConfig, paymentLink } from "./robokassa";
import { createPayApp } from "./payroutes";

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
const DATA_DIR = process.env.DATA_DIR || "/data";
const BOT_NAME = "Юрист Анна · Мурманск";

if (!BOT_TOKEN) throw new Error("BOT_TOKEN is not set");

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

function hasPaidOrder(userId: number): boolean {
  return listOrders().some((o) => o.user_id === userId && (o.status === "paid" || o.status === "issued"));
}

function isAdminUser(userId: number): boolean {
  return (ADMIN_ID && userId === ADMIN_ID) || isAdmin(userId);
}

async function sendLong(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  for (const chunk of splitText(text)) {
    await bot.api.sendMessage(chatId, chunk, extra as any);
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
 * Локализация готовых русских текстов (карточка услуги, прайс).
 * Перевод кэшируется в kv, оригинал не меняется.
 */
async function localized(text: string, lang: Lang, custom?: string): Promise<string> {
  const target = custom || (lang && lang !== "ru" ? LANG_NAMES[lang] : "");
  if (!target) return text;
  const key = `tr:${target}:${text.slice(0, 80)}:${text.length}`;
  const cached = kvGet(key);
  if (cached) return cached;
  try {
    const out = await translate(text, target);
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
  const order = createOrder(userId, username, code, owner ? 0 : svc.price, lang);
  updateOrder(order.id, { status: "draft" });
  startFlow(userId, code, "base");
  if (owner) {
    await sendLong(chatId, `👩‍💼 Для вас, как владелицы бота, «${svc.title}» — бесплатно (тест-драйв). Отвечаю на вопросы брифа и сразу приступаю.`);
    await askQuestion(chatId, userId, lang);
    return;
  }
  await notifyAdmin(
    `🛒 Новая продажа: заказ #${order.id} — «${svc.title}», ${money(svc.price)}.\nКлиент: ${username || "id " + userId}.\nТекущая сумма с учётом дней ожидания — ${money(payableTotal(order))}.`,
  );
  const warn = await localized(
    `\n\n${escalationNotice(payableTotal(order))} В сумме есть уникальные копейки — по ним я точно вижу ваш перевод.`,
    lang,
  );
  await sendLong(chatId, t(lang, "order_created", { id: order.id }) + warn + "\n\n" + serviceCard(code));
  await askQuestion(chatId, userId, lang);
}

async function askQuestion(chatId: number, userId: number, lang: Lang) {
  const flow = getFlow(userId);
  if (!flow) return;
  const svc = findService(flow.serviceCode);
  if (!svc) return;
  const q = svc.questions[flow.step];
  if (!q) return finishBrief(chatId, userId, lang);
  await sendLong(chatId, t(lang, "question", { n: flow.step + 1, total: svc.questions.length, q: q.q }));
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
    await sendLong(chatId, "✅ Бриф собран. Бесплатно для владелицы — приступаю к работе.");
    await startWork(chatId, order.id);
    return;
  }
  const total = payableTotal(order);
  updateOrder(order.id, { status: "awaiting", price: total });
  const cfg = payConfig();
  const text = t(lang, "answers_done", {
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
    await sendLong(chatId, t(lang, "paid_ok"));
    await sendReceipt(chatId, orderId);
    return;
  }
  const total = payableTotal(order);
  const row = findPaymentForOrder(order.base_price, total, order.created_at, ESCALATION_PER_DAY, order.kopecks ?? 0, order.id);
  if (!row) {
    await sendLong(chatId, t(lang, "paid_not_found", { sum: money(total) }));
    await notifyAdmin(`⚠️ Клиент нажал «Я оплатил», но перевод на ${money(total)} по заказу #${orderId} не найден в выписке.`);
    return;
  }
  markMatched(row.id);
  updateOrder(orderId, { paid_at: Date.now(), status: "paid", price: row.amount });
  await sendLong(chatId, t(lang, "paid_ok"));
  await sendReceipt(chatId, orderId);
  await notifyAdmin(`💰 Оплата по заказу #${orderId}: ${money(row.amount)} (услуга «${findService(order.service_code)?.title ?? order.service_code}», клиент ${order.username || "id" + order.user_id}).`);
  await startWork(chatId, orderId);
  await fiscalForOrder(orderId);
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
  const sys = lawyerSystem("ru") + normsPrompt(`${svc.title} ${svc.brief} ${brief}`);
  let draft = "";
  // Жёсткий лимит времени: клиент не должен ждать вечно. 90 с на ответ, 60 с на перегенерацию.
  try {
    const res = await generateQuick(sys, prompt, 90_000);
    draft = sanitizePost(res?.text || "");
    // Если модель сослалась на нормы, которых нет в проверенной базе, — перегенерируем с уточнением.
    const bad = unverifiedCitations(draft);
    const dups = duplicateCitations(draft);
    const inv = inventedActs(draft);
    if (bad.length || dups.length || inv.length) {
      const fixed = await generateQuick(
        sys + citationFixPrompt(bad) + duplicateFixPrompt(dups) + inventedActsPrompt(inv),
        prompt,
        60_000,
      );
      const cand = sanitizePost(fixed?.text || "");
      if (
        cand &&
        (unverifiedCitations(cand).length < bad.length ||
          inventedActs(cand).length < inv.length ||
          (duplicateCitations(cand).length < dups.length && !unverifiedCitations(cand).length))
      ) {
        draft = cand;
      }
    }
    draft = stripInventedActs(draft);
    const q2 = checkQuality(draft);
    if (q2.issues.length) {
      try {
        const fixed2 = await generateQuick(sys + qualityFixPrompt(q2), prompt, 60_000);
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
  }
  const text = `${citationWarning(draft)}\n\n${DISCLAIMER}`;
  updateOrder(orderId, { result: text, status: "issued", deadline_at: Date.now() + 3 * 86400000 });
  const out = await localized(text, lang);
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

async function handleAdminIntent(chatId: number, text: string): Promise<boolean> {
  const lowText = (text || "").toLowerCase().trim();

  // Ответ на предложенную идею словами: «да / публикуй» или «нет / другая тема».
  const yes = /^(да|давай|ок|окей|хорошо|публикуй|опубликуй|опубликовать|публикуем|печатай|поехали|согласна|верно|yes)\b/.test(lowText);
  const other = /^(нет|не|другая|другую|другой|другое|ещё|еще|иначе|поменяй|смени|next)/.test(lowText);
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
  if (/(^|\s)(пост|посты|заметк)/.test(lowText) && !/пост по отрасли|посты о канале|посты по всем|пост о канале|^пост[:\s]|пост про |пост о |пост на тему/.test(lowText) && lowText.length < 60) {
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
      try {
        await bot.api.deleteMessage(chatId, prev.msgId);
      } catch {
        /* не критично */
      }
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
  const postTopic = text.match(/(?:сделай|создай|напиши|опубликуй|запости)\s+пост\s*(?:про|о|об|на тему|:)?\s*(.+)/i);
  if (postTopic && postTopic[1].trim().length > 2 && !/^по отрасли|о канале/i.test(postTopic[1])) {
    const topic = postTopic[1].trim().replace(/[.!?]+$/, "").slice(0, 90);
    const cat = detectCategory(topic) || pickArea();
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
  if (/^(сделай|создай|напиши|опубликуй|запости|давай)\s+(пост|заметку)\b/i.test(text.trim())) {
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
  if (/(сделай|создай|опубликуй|давай|запусти)\s+опрос\b/i.test(text.trim()) && !/опрос[:\s]|опрос по отрасли/.test(lowText)) {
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

async function handleText(chatId: number, userId: number, username: string, text: string) {
  let lang = userLang(userId);

  // Команды администратора — выполняются сразу и без диагностики.
  if (isAdminUser(userId)) {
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
        if (process.env.LEADPAY_TOKEN) providers.push("LeadPay");
        const auto = providers.length
          ? `Автопроверка оплаты включена через: ${providers.join(", ")}. Бот сам узнаёт об оплате по вебхуку — выписка не нужна.`
          : "Автопроверка оплаты пока не включена: нет ключей платёжного провайдера.";
        if (!txns) {
          const sberNote = sberConfigured()
            ? "СберБизнес API настроен, но банк не ответил (проверьте токен и номер счёта)."
            : "Сверка со СберБизнес API не настроена (нужны SBER_ACCOUNT_NUMBER и SBER_ACCESS_TOKEN либо SBER_CLIENT_ID/SBER_CLIENT_SECRET).";
          await sendLong(chatId,
            auto + " " +
            sberNote + " " +
            "Пока провайдер не подключён, оплата сверяется по выписке: пришлите в чат выписку из СберБизнес (PDF/CSV/XLSX) — бот сам её разберёт, сопоставит с заказами и переведёт оплаченные в статус «оплачен».");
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
  }

  const low = text.trim().toLowerCase();

  // Автоопределение языка клиента: сначала по алфавиту и словам,
  // при неуверенности — через LLM (короткие фразы на французском, немецком и др.).
  let det = detectLanguage(text);
  // Язык, которого нет в списке интерфейса (итальянский, польский, турецкий…):
  // запоминаем и отвечаем на нём же.
  let customLang = kvGet(`lang:${userId}`) || "";
  // Язык определён по словам и буквам (итальянский, польский, турецкий) — ответим на нём.
  if (det.detected && det.detected !== "ru" && det.detected !== "be") {
    customLang = det.detected;
    kvSet(`lang:${userId}`, customLang);
  } else if (det.lang === "other" || !det.confident) {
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
    await bot.api.sendMessage(chatId, t(lang, "start"));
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
    await sendLong(chatId, await localized(bio(lang), lang));
    await sendMenu(chatId);
    return;
  }
  if (low === "/help" || low === "помощь" || low === "/services") {
    await sendLong(chatId, t(lang, "help"));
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
    let body = orders.length ? lines.join("\n") : t(lang, "no_order");
    // Показываем актуальную сумму и предупреждение о росте цены по неоплаченным заказам.
    if (unpaid.length) {
      body += "\n\n" + unpaid.map((o) => `#${o.id}: ${escalationNotice(payableTotal(o))}`).join("\n\n");
    }
    await sendLong(chatId, body);
    return;
  }
  if (low === "/order" || low === "заказ" || low === "оформить заказ" || low === "оформить услугу") {
    // Клиент без оплаты получает каталог с ценами и предупреждением о росте, а не разбор.
    await sendLong(chatId, await localized(t(lang, "category_menu"), lang), { reply_markup: categoryKeyboard() as any });
    await sendLong(chatId, await localized(priceList(), lang));
    return;
  }
  if (low === "/lang" || low.includes("язык")) {
    await bot.api.sendMessage(chatId, t(lang, "lang_menu"), { reply_markup: languageKeyboard() as any });
    return;
  }

  // Кнопки постоянного меню.
  if (
    low === "👩‍💼 кабинет анны" || low === "кабинет анны" || low === "🗂 кабинет" || low === "кабинет" ||
    low === "кабинет ани" || low === "anna кабинет" || low === "кабинет анны 📁"
  ) {
    if (!isAdminUser(userId)) {
      await sendLong(chatId, "Кабинет доступен только автору канала.");
      return;
    }
  }
  if (
    (low === "👩‍💼 кабинет анны" || low === "кабинет анны" || low === "🗂 кабинет" || low === "кабинет") &&
    isAdminUser(userId)
  ) {
    await bot.api.sendMessage(chatId, "👩‍💼 Кабинет Анны: продвижение канала. Что делаем?", {
      reply_markup: cabinetKeyboard() as any,
    });
    return;
  }

  if (low === "📢 канал блога" || low === "канал блога" || low === "канал") {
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
  if (low === "⚖️ выбрать услугу" || low === "выбрать услугу" || low === "услуги") {
    await bot.api.sendMessage(chatId, t(lang, "category_menu"), { reply_markup: categoryKeyboard() as any });
    return;
  }

  // Нажата кнопка отрасли права из постоянного меню.
  const catByTitle = servicesByCategory().find((c) => c.title.toLowerCase() === low.replace(/ё/g, "е"));
  if (catByTitle) {
    await bot.api.sendMessage(chatId, `▸ ${catByTitle.title}`, { reply_markup: serviceKeyboard(catByTitle.category) as any });
    return;
  }

  // Кнопка «🧮 Калькулятор цены» — работает и до оплаты.
  if (
    low === "🧮 калькулятор цены" ||
    low === "калькулятор цены" ||
    low === "🧮 калькулятор" ||
    low === "калькулятор" ||
    low === "/calc"
  ) {
    await calcStart(chatId);
    return;
  }

  // Отказ по профилю
  const oos = detectOutOfScope(text);
  if (oos) {
    await sendLong(chatId, t(lang, "out_of_scope_intro") + "\n\n" + (await localized(oos.message, lang)));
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
  const wantsOrder = /\b(оформ|заказ|купить|оплатить|приобрести|нужна услуга|нужна консультац)/i.test(text);
  if (!isAdminUser(userId) && !hasPaidOrder(userId)) {
    const matched = matchService(text);
    const cat = detectCategory(text);
    const branch = cat ? CATEGORY_TITLES[cat].replace(" — услуги", "") : null;
    const svc = matched
      ? findService(matched)
      : cat
        ? SERVICES.filter((s) => s.category === cat)[0]
        : SERVICES.find((s) => s.code === "consult30");
    // Явная просьба оформить услугу — сразу создаём заказ и ведём по брифу.
    if (wantsOrder && matched) {
      await beginService(chatId, userId, username, matched, lang);
      return;
    }
    const gate = await localized(
      `🔒 Развёрнутый ответ со ссылками на закон — после оплаты услуги.\n\n` +
        (branch ? `Ваш вопрос похож на отрасль «${branch}».\n` : "") +
        (svc ? `Подходящая услуга: «${svc.title}» — ${money(svc.price)}.\n` : "") +
        `${escalationNotice(svc ? svc.price : 0)}\n\n` +
        `Оформите услугу через меню «⚖️ Выбрать услугу» — и я сразу приступлю.`,
      lang,
      customLang,
    );
    await sendLong(chatId, gate, {
      reply_markup: {
        inline_keyboard: [[{ text: "⚖️ Выбрать услугу", callback_data: "cat:__all" }]],
      },
    });
    return;
  }

  // Выбор услуги
  const code = matchService(text);
  if (code) {
    await beginService(chatId, userId, username, code, lang);
    return;
  }

  // Свободный вопрос — большой развёрнутый ответ юриста со ссылками на закон.
  const turns = loadHistory(userId);
  // Ответ юриста: модель может ссылаться только на нормы из проверенной базы,
  // а после генерации каждая ссылка сверяется с базой.
  const sys = lawyerSystem(lang, customLang) + normsPrompt(text);
  let answer = "";
  try {
    const res = await generateQuick(sys, historyText(turns) + "Вопрос клиента: " + text, 90_000);
    answer = sanitizePost(res?.text || "");
    // перегенерация, если модель сослалась на непроверенные нормы
    const bad = unverifiedCitations(answer);
    const dups = duplicateCitations(answer);
    const inv = inventedActs(answer);
    if (bad.length || dups.length || inv.length) {
      try {
        const fixed = await generateQuick(
          sys + citationFixPrompt(bad) + duplicateFixPrompt(dups) + inventedActsPrompt(inv),
          historyText(turns) + "Вопрос клиента: " + text,
          60_000,
        );
        const cand = sanitizePost(fixed?.text || "");
        if (
          unverifiedCitations(cand).length < bad.length ||
          inventedActs(cand).length < inv.length ||
          (duplicateCitations(cand).length < dups.length && !unverifiedCitations(cand).length)
        ) {
          answer = cand;
        }
      } catch (e) {
        console.error("lawyer regen", e);
      }
    }
    // Выдуманные реквизиты актов клиенту не показываем.
    answer = stripInventedActs(answer);
    // Качество ответа: объём, число норм, шаги, документы, риски, услуга из прайса.
    const quality = checkQuality(answer);
    if (quality.issues.length) {
      try {
        const fixed = await generateQuick(
          sys + qualityFixPrompt(quality),
          historyText(turns) + "Вопрос клиента: " + text,
          60_000,
        );
        const cand = sanitizePost(fixed?.text || "");
        const candQ = checkQuality(cand);
        if (cand && candQ.issues.length < quality.issues.length) {
          answer = stripInventedActs(cand);
        }
      } catch (e) {
        console.error("lawyer quality regen", e);
      }
    }
    // Рабочие ссылки на тексты норм и блок «Источники» с полными реквизитами.
    answer = attachSources(answer);
    const srcBlock = sourcesBlock(answer);
    if (srcBlock) answer += srcBlock;
  } catch (e) {
    console.error("lawyer answer", e);
  }
  if (!answer || answer.length < 40) {
    // Ответ должен быть всегда: если модель не ответила — объясняем и зовём к услуге.
    answer = await localized(
      `Я получила ваш вопрос и не оставлю его без ответа. Сейчас не получилось собрать разбор со ссылками на нормы — напишите вопрос ещё раз, и я разберу его подробно: вывод, законы со статьями, частями и пунктами, порядок действий и нужные документы.\n\n` +
        `Если вопрос срочный — оформите услугу через «⚖️ Выбрать услугу»: после оплаты я сразу приступлю.`,
      lang,
      customLang,
    );
  }
  answer = citationWarning(answer);
  saveTurn(userId, text, answer);
  const footer =
    lang === "ru"
      ? `\n\nПроверить актуальную редакцию норм: https://pravo.gov.ru/proxy/ips/?\nПоиск КонсультантПлюс: https://www.consultant.ru/search/?q=\n\n${DISCLAIMER}`
      : `\n\nCheck the current wording of the norms: https://pravo.gov.ru/proxy/ips/?\nConsultantPlus search: https://www.consultant.ru/search/?q=`;
  await sendLong(chatId, answer + footer);
}

/* ---------- медиа ---------- */

async function handleMedia(chatId: number, userId: number, message: Record<string, any>) {
  const lang = userLang(userId);
  const kind = detectKind(message);

  if (kind === "voice" || kind === "audio" || kind === "video_note") {
    try {
      const fileId = message.voice?.file_id || message.audio?.file_id || message.video_note?.file_id;
      const buf = await downloadTelegramFile(BOT_TOKEN, await filePath(fileId));
      const mp3 = await toMp3(buf, "audio.ogg");
      const text = await transcribeAudio(mp3, "audio.mp3");
      await handleText(chatId, userId, "", text);
    } catch {
      await sendLong(chatId, RECOGNIZE_FAILED);
    }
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
          recognized += (await transcribeAudio(await toMp3(audio, "v.mp4"), "video.mp3")) + "\n";
        } catch {
          /* без звука */
        }
      }
      if (!recognized.trim()) return sendLong(chatId, IMAGE_FAILED);
      await handleText(chatId, userId, "", buildRequestText(message.caption, recognized));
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
      const recognized = await describeImage(
        buf.toString("base64"),
        "Это документ, договор, претензия, жалоба или скриншот оплаты? Опиши по-русски, что на изображении, и выпиши ключевой текст. Если это скриншот оплаты — назови сумму и признаки оплаты.",
      );
      await handleText(chatId, userId, "", buildRequestText(message.caption, recognized));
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
      const text = await extractTextFromFile(doc.file_name || "doc.txt", buf);
      await handleText(chatId, userId, "", buildRequestText(doc.caption, clipForBrief(text)));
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

async function sweepPayments() {
  await pullBankTransactions();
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
    if (days < 1) continue;
    if (o.notified >= days) continue;
    const total = payableTotal(o);
    try {
      await sendLong(o.user_id, t(userLang(o.user_id), "reminder", { id: o.id, per: String(ESCALATION_PER_DAY), sum: money(total) }));
      updateOrder(o.id, { notified: days });
    } catch {
      /* игнорируем */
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
async function calcStart(chatId: number): Promise<void> {
  await bot.api.sendMessage(chatId, "🧮 Калькулятор цены: выберите отрасль права.", {
    reply_markup: calcCategoryKeyboard() as any,
  });
}

/** Услуга выбрана: показываем базу, текущий итог, сумму на завтра и рост. */
async function calcShow(chatId: number, userId: number, code: string, days: number): Promise<void> {
  const svc = findService(code);
  if (!svc) return;
  const admin = isAdminUser(userId);
  const text = calcText(svc, days, admin);
  const keyboard = admin
    ? {
        inline_keyboard: [
          [{ text: "⬅️ К услугам", callback_data: `calc:svcback:${code}` }],
          [{ text: "🏠 Меню", callback_data: "calc:menu" }],
        ],
      }
    : calcDaysKeyboard(code, days);
  await sendLong(chatId, text, { reply_markup: keyboard as any });
}

/* ---------- бот ---------- */

bot.command("start", async (ctx) => {
  const id = ctx.from!.id;
  const lang = userLang(id);
  await ctx.reply(t(lang, "start"));
  await sendLong(id, await localized(bio(lang), lang));
  await sendMenu(id);
});

bot.command(["about", "bio", "me"], async (ctx) => {
  const id = ctx.from!.id;
  const lang = userLang(id);
  try {
    await ctx.replyWithPhoto(new InputFile("/data/anna.jpg"), { caption: NAME_FULL });
  } catch {
    await ctx.reply(NAME_FULL);
  }
  await sendLong(id, await localized(bio(lang), lang));
  await sendMenu(id);
});

bot.command(["price", "prices", "services"], async (ctx) => {
  await ctx.reply(await localized(priceList(), userLang(ctx.from!.id)));
});

bot.command(["calc", "calculator"], async (ctx) => {
  await calcStart(ctx.chat!.id);
});

bot.command("help", async (ctx) => {
  await ctx.reply(t(userLang(ctx.from!.id), "help"));
  await sendMenu(ctx.from!.id);
});

bot.command("my", async (ctx) => {
  const orders = listOrders().filter((o) => o.user_id === ctx.from!.id).slice(0, 10);
  await ctx.reply(orders.length
    ? orders.map((o) => `#${o.id} ${findService(o.service_code)?.title || o.service_code} — ${o.status} — ${money(o.price)}`).join("\n")
    : t(userLang(ctx.from!.id), "no_order"));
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
  await ctx.reply(t(userLang(ctx.from!.id), "lang_menu"), { reply_markup: languageKeyboard() as any });
});

bot.command(["channel", "kanal"], async (ctx) => {
  const lang = userLang(ctx.from!.id);
  await ctx.reply(
    await localized(
      "📢 Мой канал «Юридическая помощь | Анна» — @anya_legal_help\n\n" +
      "Там разборы: как читать договор, как писать претензию, что делать до подписания.",
      lang,
    ),
  );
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
  await ctx.answerCallbackQuery();
  if (!data) return;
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
      try {
        await bot.api.deleteMessage(ctx.chat!.id, prev.msgId);
      } catch {
        /* не критично */
      }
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
      await ctx.reply(await channelStats(bot));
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
    await ctx.reply(t(lang, "lang_set", { lang: LANG_NAMES[lang], help: t(lang, "help") }));
    await sendMenu(ctx.from!.id);
    return;
  }
  if (kind === "cat") {
    if (rawId === "__all" || !rawId) {
      await ctx.reply(t(userLang(ctx.from!.id), "category_menu"), { reply_markup: categoryKeyboard() as any });
      return;
    }
    const catInfo = servicesByCategory().find((c) => c.category === rawId);
    if (catInfo) {
      await ctx.reply(`${catInfo.title}`, { reply_markup: serviceKeyboard(catInfo.category) as any });
    } else {
      await ctx.reply(t(userLang(ctx.from!.id), "category_menu"), { reply_markup: categoryKeyboard() as any });
    }
    return;
  }
  if (kind === "svc" && rawId) {
    const svc = findService(rawId);
    if (!svc) return;
    const lang = userLang(ctx.from!.id);
    await ctx.reply(await localized(serviceCard(rawId), lang));
    await beginService(ctx.chat!.id, ctx.from!.id, ctx.from!.username || "", rawId, lang);
    return;
  }

  /* Калькулятор цены: отрасль → услуга → расчёт. */
  if (kind === "calc") {
    const chatId = ctx.chat!.id;
    const userId = ctx.from!.id;
    if (rawId === "menu") {
      await sendMenu(chatId);
      return;
    }
    if (rawId === "cat") {
      if (!rest || rest === "__all") {
        await calcStart(chatId);
        return;
      }
      const catInfo = servicesByCategory().find((c) => c.category === rest);
      if (catInfo) {
        await bot.api.sendMessage(chatId, `▸ ${catInfo.title}`, { reply_markup: calcServiceKeyboard(catInfo.category) as any });
      } else {
        await calcStart(chatId);
      }
      return;
    }
    if (rawId === "svc" && rest) {
      await calcShow(chatId, userId, rest, calcWaitingDays(userId));
      return;
    }
    if (rawId === "svcback" && rest) {
      const svc = findService(rest);
      if (!svc) {
        await calcStart(chatId);
        return;
      }
      await bot.api.sendMessage(chatId, `▸ ${svc.category}`, {
        reply_markup: calcServiceKeyboard(svc.category) as any,
      });
      return;
    }
    if (rawId === "days" && rest) {
      const seg = rest.split(":");
      const code = seg[0];
      const days = Number(seg[1]);
      await calcShow(chatId, userId, code, Number.isFinite(days) && days >= 0 ? days : 0);
      return;
    }
    await calcStart(chatId);
    return;
  }
});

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
  return c.json({ ok: true });
});
/**
 * Общий внутренний путь подтверждения оплаты.
 * Используется и вебхуками провайдеров, и ручным endpoint /pay/notify.
 */
async function confirmPayment(order: Order, amount: number, source: string): Promise<void> {
  const paidAmount = Math.round(amount * 100) / 100;
  updateOrder(order.id, { paid_at: Date.now(), status: "paid", price: paidAmount });
  await sendLong(order.user_id, t(userLang(order.user_id), "paid_ok"));
  await sendReceipt(order.user_id, order.id);
  await notifyAdmin(
    `💰 Оплата по заказу #${order.id} подтверждена (${source}): ${money(paidAmount)} ` +
    `(услуга «${findService(order.service_code)?.title ?? order.service_code}», клиент ${order.username || "id" + order.user_id}).`,
  );
  await startWork(order.user_id, order.id);
  await fiscalForOrder(order.id);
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
app.route("/", createPayApp({
  getOrder: (id) => getOrder(id),
  matchByAmount: (amount) => matchOrderByAmount(amount),
  allowedAmounts: (id) => {
    const o = getOrder(id);
    return o ? acceptableAmounts(o) : [];
  },
  currentTotal: (id) => {
    const o = getOrder(id);
    return o ? payableTotal(o) : 0;
  },
  isPaid: (id) => !!getOrder(id)?.paid_at,
  orderStatus: (id) => getOrder(id)?.status ?? "unknown",
  manualSecret: () => process.env.PAY_NOTIFY_SECRET || "",
  confirm: async (orderId, amount, source) => {
    const order = getOrder(orderId);
    if (!order) return;
    await confirmPayment(order, amount, source);
  },
  warn: (text) => notifyAdmin(text),
  isProcessed: (key) => isProcessed(key),
  markProcessed: (key) => markProcessed(key),
  payKey: (provider, externalId, orderId, amount) => payKey(provider, externalId, orderId, amount),
}));
app.get("/cron", async (c) => {
  await sweepPayments();
  await remindUnpaid();
  await runChannelCycle();
  return c.json({
    ok: true,
    open: openOrders().length,
    awaiting: awaitingOrders().length,
    paid: paidOrders().length,
    channel: CHANNEL_ID,
    paused: isPaused(),
  });
});

await bot.init();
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

setInterval(() => {
  sweepPayments().catch(() => {});
  remindUnpaid().catch(() => {});
  runChannelCycle().catch(() => {});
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
