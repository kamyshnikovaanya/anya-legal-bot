/**
 * Telegram-обвязка автосценария «ГАЙД».
 *
 * Модуль не импортирует Grammy напрямую: зависимости передаются снаружи
 * (так его можно прогнать в тестах без сети).
 *
 * Флоу:
 *  «ГАЙД» → ссылка на лид-магнит сразу + прогрев (вопрос кнопками + 4 сообщения);
 *  касание 24 ч → страница с ценой 990 ₽; касание 72 ч → ещё одна польза + ссылка;
 *  «стоп» → отписка, дальше не пишем;
 *  start=buy_faceless → оплата внутри бота (СБП/платёжная ссылка) → после
 *  независимого подтверждения бот сам отдаёт PDF, шаблоны и оферту.
 */

import {
  accessEmail,
  activeLeadMagnet,
  advanceWarm,
  dueTouches,
  dueWarmStep,
  gaidConfig,
  hasBought,
  instagramReplyText,
  isGaidWord,
  isPartnerWord,
  isStopWord,
  matchedGaidWord,
  leadMessage,
  leadLocalFile,
  partnerMessage,
  lastUserMessage,
  markTouched,
  markUserMessage,
  bumpCount,
  readLead,
  readWarm,
  registerLeadIssued,
  setStopped,
  startWarm,
  stopMessage,
  touch24Message,
  touch72Message,
  WARM_NICHE_LABELS,
  writeWarm,
  type GaidConfig,
  type GaidLead,
} from "./gaid";
import {
  collectGaidDelivery,
  createGaidOrder,
  gaidAccessLetter,
  gaidDeliveryText,
  gaidPaymentFallbackText,
  gaidPaymentText,
  gaidTotal,
  markGaidIssued,
  markGaidPaid,
  matchGaidPayment,
  readGaidOrder,
  moneyRu,
  type GaidOrder,
} from "./gaidpay";
import { db } from "./db";

const DAY = 24 * 60 * 60 * 1000;

export type GaidDeps = {
  /** Отправить текст в чат (уже с разбиением на 3500 символов). */
  send(chatId: number, text: string): Promise<void>;
  /** Отправить документ (PDF). */
  sendDocument(chatId: number, name: string, data: Buffer, caption?: string): Promise<void>;
  /** Отправить сообщение с кнопками. */
  sendButtons?(chatId: number, text: string, buttons: { text: string; callback: string }[]): Promise<void>;
  /** Уведомить Анну (админ-чат). */
  notifyAdmin(text: string): Promise<void>;
  /** Номер для оплаты СБП. */
  payPhone(): string;
  /** Получатель платежа. */
  payName(): string;
  /** Банк для реквизитов (необязательно). */
  payBank(): string;
  /**
   * Независимый источник подтверждения: чеки «Мой налог» (ФНС).
   * Возвращает доходы с суммой и временем операции. Необязателен:
   * без него работает сверка по выписке.
   */
  listFnsIncomes?(): Promise<{ uuid: string; amount: number; ts: number }[]>;
};

/* ---------- входящие сообщения ---------- */

/**
 * Обработка входящего текста в Telegram.
 * Возвращает true, если сообщение обработано сценарием.
 */
export async function handleGaidText(
  deps: GaidDeps,
  userId: number,
  chatId: number,
  text: string,
  cfg: GaidConfig = gaidConfig(),
): Promise<boolean> {
  // Отписка — всегда наш сценарий, даже если человек не получал гайд.
  if (isStopWord(text)) {
    setStopped(userId, true);
    await deps.send(chatId, stopMessage());
    return true;
  }

  // Партнёрка — второе кодовое слово: страница партнёров, не переписка.
  if (isPartnerWord(text)) {
    bumpCount("partner");
    bumpCount("word");
    bumpCount("word:ПАРТНЁРКА");
    await deps.send(chatId, partnerMessage(cfg));
    return true;
  }

  if (!isGaidWord(text)) {
    // Любой другой текст клиента после лид-магнита — это ответ,
    // поэтому дожим ему больше не отправляем.
    if (readLead(userId)) markUserMessage(userId);
    return false;
  }

  // Слово «доступ» у купившего: отдаём то, что куплено (PDF, шаблоны, оферта).
  // У остальных «доступ» — вход в лид-магнит, как и «ГАЙД».
  if (hasBought(userId, cfg)) {
    bumpCount("word");
    bumpCount("word:ДОСТУП");
    const delivery = collectGaidDelivery(cfg);
    await deps.send(chatId, gaidDeliveryText(delivery));
    return true;
  }

  // Считаем срабатывание кодового слова (по конкретному слову).
  const word = matchedGaidWord(text);
  bumpCount("word");
  if (word) bumpCount(`word:${word}`);

  // Повторное «ГАЙД» — снова отдаём ссылку. Это не «ответ» в смысле дожима:
  // клиент просто ещё раз попросил файл.
  const { first } = registerLeadIssued(userId, activeLeadMagnet(cfg).url, Date.now());
  const local = leadLocalFile(cfg);
  if (local) {
    // Файла по ссылке нет — отдаём документом, ссылку не выдумываем.
    try {
      const { readFileSync } = await import("node:fs");
      await deps.sendDocument(chatId, local.split("/").pop() || "gaid.pdf", readFileSync(local), "5 форматов рилс без лица.");
    } catch {
      await deps.send(chatId, leadMessage(cfg));
    }
  } else {
    await deps.send(chatId, leadMessage(cfg));
  }
  if (first && cfg.warmEnabled) {
    // Прогрев (по умолчанию выключен): первый вопрос кнопками — только если включён.
    startWarm(userId, Date.now());
    await sendWarmStep(deps, userId, chatId, cfg);
  }
  return true;
}

/** Нажатие кнопки с нишей. */
export async function handleGaidCallback(
  deps: GaidDeps,
  userId: number,
  chatId: number,
  callback: string,
  cfg: GaidConfig = gaidConfig(),
): Promise<boolean> {
  if (!callback.startsWith("gaid:niche:")) return false;
  const key = callback.slice("gaid:niche:".length);
  const niche = WARM_NICHE_LABELS[key] || "";
  const state = readWarm(userId);
  if (state) writeWarm(userId, { ...state, niche });
  await deps.send(chatId, niche ? `Понял, ${niche}. Подскажу форматы под вашу нишу.` : "Понял, подскажу форматы.");
  return true;
}

/** Отправить текущий шаг прогрева, если он подошёл по времени. */
export async function sendWarmStep(
  deps: GaidDeps,
  userId: number,
  chatId: number,
  cfg: GaidConfig = gaidConfig(),
  now = Date.now(),
): Promise<boolean> {
  if (isStoppedSafe(userId)) return false;
  const due = dueWarmStep(userId, now);
  if (!due) return false;
  const { state, step, index } = due;
  if (step.buttons?.length && deps.sendButtons) {
    await deps.sendButtons(chatId, step.text, step.buttons);
  } else {
    await deps.send(chatId, step.text);
  }
  advanceWarm(userId, state, index, now);
  return true;
}

function isStoppedSafe(userId: number): boolean {
  return !!readLead(userId)?.stopped;
}

/* ---------- касания по расписанию ---------- */

/**
 * Касания по расписанию: 24 часа и 72 часа — по одному сообщению на срок.
 * Не касаемся тех, кто купил, ответил после лид-магнита или отписался.
 */
export async function runGaidFollowups(
  deps: GaidDeps,
  cfg: GaidConfig = gaidConfig(),
  now = Date.now(),
): Promise<number> {
  const candidates = listLeadUsers()
    .map((uid) => ({ userId: uid, lead: readLead(uid)! }))
    .filter((c): c is { userId: number; lead: GaidLead } => !!c.lead);
  const due = dueTouches(cfg, now, candidates);
  let sent = 0;
  for (const c of due) {
    const text = c.which === 24 ? touch24Message(cfg) : touch72Message(cfg);
    try {
      await deps.send(c.userId, text);
      markTouched(c.userId, c.lead, c.which);
      sent++;
    } catch {
      /* клиент мог заблокировать бота */
    }
  }
  // Прогрев: следующие короткие сообщения с паузами (по умолчанию выключен).
  for (const uid of cfg.warmEnabled ? listLeadUsers() : []) {
    try {
      await sendWarmStep(deps, uid, uid, cfg, now);
    } catch {
      /* игнорируем */
    }
  }
  return sent;
}

/** Все клиенты, которым уже выдавали лид-магнит. */
function listLeadUsers(): number[] {
  const rows = db.query("SELECT key FROM kv WHERE key LIKE 'gaid:lead:%'").all() as { key: string }[];
  return rows.map((r) => Number(r.key.split(":").pop())).filter((n) => Number.isFinite(n));
}

/* ---------- диплинки ---------- */

/**
 * Обработка диплинка /start.
 *  - lead_magnet → сразу ссылка на 5 форматов;
 *  - buy_faceless → переход в платный флоу (оплата внутри бота).
 */
export async function handleGaidStart(
  deps: GaidDeps,
  userId: number,
  chatId: number,
  payload: string,
  username = "",
  cfg: GaidConfig = gaidConfig(),
): Promise<boolean> {
  const p = (payload || "").trim().toLowerCase();
  if (p === "lead_magnet") {
    const { first } = registerLeadIssued(userId, activeLeadMagnet(cfg).url, Date.now());
    await deps.send(chatId, leadMessage(cfg));
    if (first && cfg.warmEnabled) {
      startWarm(userId, Date.now());
      await sendWarmStep(deps, userId, chatId, cfg);
    }
    return true;
  }
  if (p === "buy_faceless") {
    await startGaidPurchase(deps, userId, chatId, username, cfg);
    return true;
  }
  return false;
}

/** Старт оплаты: создаём заказ и даём реквизиты СБП / платёжную ссылку. */
export async function startGaidPurchase(
  deps: GaidDeps,
  userId: number,
  chatId: number,
  username = "",
  cfg: GaidConfig = gaidConfig(),
  tier: "standard" | "niche" = "standard",
): Promise<GaidOrder> {
  const order = createGaidOrder(userId, username, Date.now(), cfg, tier);
  if (!cfg.payLink990 && !deps.payPhone()) {
    // Платёжная ссылка не настроена и реквизитов нет — честно говорим об этом.
    await deps.send(chatId, gaidPaymentFallbackText(cfg));
    return order;
  }
  await deps.send(chatId, gaidPaymentText(order, deps.payPhone(), deps.payName(), deps.payBank(), Date.now(), cfg));
  if (cfg.payLink990) {
    await deps.send(chatId, `Оплатить можно по ссылке: ${cfg.payLink990}`);
  } else {
    // Платёжная ссылка не настроена — не притворяемся, что она есть.
    await deps.send(chatId, gaidPaymentFallbackText(cfg));
  }
  if (tier === "niche" && cfg.payLink1490) {
    await deps.send(chatId, `Версия с примерами под вашу нишу — ${moneyRu(cfg.nichePrice)}: ${cfg.payLink1490}`);
  }
  return order;
}

/* ---------- подтверждение оплаты и выдача ---------- */

/**
 * Проверка оплат по сценарию и автовыдача.
 * Оплата подтверждается независимо (выписка и/или чеки «Мой налог»),
 * а не по слову клиента. После подтверждения бот отдаёт три ссылки:
 * PDF-гайд, шаблоны, оферту — вложений нет.
 */
export async function sweepGaidPayments(deps: GaidDeps, cfg: GaidConfig = gaidConfig(), now = Date.now()): Promise<number> {
  const users = listOrderUsers();
  let issued = 0;
  for (const uid of users) {
    const order = readGaidOrder(uid);
    if (!order || order.status !== "awaiting") continue;
    const found = await findConfirmedPayment(deps, order, now);
    if (found.ambiguous) {
      await deps.notifyAdmin(
        `⚠️ По сценарию «ГАЙД» два платежа на ${moneyRu(gaidTotal(order, now))} — нужен ручной выбор (клиент ${order.username || uid}).`,
      );
      continue;
    }
    if (!found.amount) continue;
    const paid = markGaidPaid(order, found.amount, now);
    try {
      await deps.send(uid, "Оплата получена ✅");
      const delivery = collectGaidDelivery(cfg);
      await deps.send(uid, gaidDeliveryText(delivery));
      if (delivery.missing.length) {
        await deps.notifyAdmin(
          `⚠️ Сценарий «ГАЙД»: оплата по заказу #${paid.id} подтверждена, но не заданы ссылки: ${delivery.missing.join(", ")}. Выдайте их вручную.`,
        );
      }
      // Письмо после оплаты: три подстановки, вложений нет.
      const letter = gaidAccessLetter(cfg, order.username || "");
      await deps.send(uid, `${letter.subject}\n\n${letter.body}`);
      markGaidIssued(paid);
      issued++;
    } catch {
      /* клиент мог заблокировать бота */
    }
  }
  return issued;
}

/**
 * Независимое подтверждение: выписка и чеки «Мой налог».
 * Возвращает найденную сумму; при нескольких подходящих платежах — ambiguous.
 */
export async function findConfirmedPayment(
  deps: GaidDeps,
  order: GaidOrder,
  now = Date.now(),
): Promise<{ amount: number | null; ambiguous: boolean }> {
  const stmt = matchGaidPayment(order, now);
  if (stmt.ambiguous) return { amount: null, ambiguous: true };
  if (stmt.row) {
    // Платёж найден в выписке — помечаем строки, чтобы не зачислить дважды.
    db.prepare("UPDATE statement SET matched=1 WHERE id=?").run(stmt.row.id);
    return { amount: stmt.row.amount, ambiguous: false };
  }
  if (!deps.listFnsIncomes) return { amount: null, ambiguous: false };
  try {
    const incomes = await deps.listFnsIncomes();
    const acceptable = acceptableAmountsFor(order, now);
    const hits = incomes.filter((inc) => {
      return acceptable.some((a) => Math.abs(inc.amount - a) <= 0.01) && inc.ts >= order.created_at - DAY;
    });
    if (hits.length === 0) return { amount: null, ambiguous: false };
    if (hits.length > 1) return { amount: null, ambiguous: true };
    return { amount: hits[0].amount, ambiguous: false };
  } catch {
    return { amount: null, ambiguous: false };
  }
}

function acceptableAmountsFor(order: GaidOrder, now: number): number[] {
  const days = Math.max(0, Math.floor((now - order.created_at) / (24 * 3600_000)));
  const out: number[] = [];
  for (let k = days; k >= 0; k--) {
    out.push(Math.round((order.base_price + k * 3000) * 100) / 100);
  }
  return out;
}

function listOrderUsers(): number[] {
  const rows = db.query("SELECT key FROM kv WHERE key LIKE 'gaid:order:%'").all() as { key: string }[];
  return rows.map((r) => Number(r.key.split(":").pop())).filter((n) => Number.isFinite(n));
}

/** Текст автоответа в Instagram: файл не отдаём, ведём в Telegram. */
export function instagramAutoReply(cfg: GaidConfig = gaidConfig()): string {
  return instagramReplyText(cfg);
}

/** Письмо после оплаты — отдельным помощником (для тестов и отчёта). */
export function gaidLetter(cfg: GaidConfig = gaidConfig(), name = "") {
  return accessEmail(cfg, name);
}
