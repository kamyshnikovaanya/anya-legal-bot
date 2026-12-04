/**
 * Проверка поступления оплаты на счёт Анны.
 *
 * Честно о границах: публичного API личной карты Сбера (физлицо) нет — Сбер
 * не отдаёт физлицу ключи и вебхуки по входящим переводам. Автопроверка возможна
 * только через один из двух путей:
 *
 *  1) СберБизнес API (счёт ИП/ЮЛ) — бот сам спрашивает у банка выписку по счёту
 *     и сверяет зачисления с заказами;
 *  2) эквайринг/СБП-провайдер — присылает подписанный вебхук (см. paywebhook.ts).
 *
 * Если учётные данные не заданы (нет счёта и токена), модуль молча возвращает null —
 * бот продолжает работать на ручной сверке по выписке (PDF/CSV/XLSX).
 *
 * Протокол Sber API (docs: developers.sber.ru → «Получение выписки по счёту»):
 *   GET {base}/fintech/api/v2/statement/transactions
 *       ?accountNumber=40802810600000200000   — 20 цифр, счёт получателя
 *       &statementDate=2026-04-03             — yyyy-MM-dd
 *       &page=1                                — постранично, ссылки в _links[].href
 *   Ответ: { transactions: [...], _links: [...] }
 *   В операции важны: uuid/operationId (идентификатор), operationDate,
 *   direction (CREDIT/DEBIT), amount.amount / amountRub.amount (сумма),
 *   rurTransfer.payerName (плательщик), paymentPurpose (назначение).
 *   Авторизация: access_token в заголовке Authorization, scope GET_STATEMENT_ACCOUNT.
 *   Токен берётся у Сбера по SSO (СберБизнес ID) — он выдаётся вместе с refresh_token.
 *   Часть интеграций выдаёт токен по client_credentials — этот вариант тоже поддержан
 *   (SBER_CLIENT_ID / SBER_CLIENT_SECRET + SBER_TOKEN_URL).
 */

import { kvGet, kvSet } from "./db";

export interface BankTxn {
  /** Стабильный идентификатор операции в банке (uuid/operationId). */
  id: string;
  /** Сумма зачисления в рублях. */
  amount: number;
  /** Плательщик (если банк его отдаёт). */
  payer: string;
  /** Дата операции в формате ISO. */
  date: string;
  /** Назначение платежа — пригодится для сверки. */
  purpose?: string;
}

const DEFAULT_BASE = "https://fintech.sberbank.ru:9443";
const SANDBOX_BASE = "https://fintech-test.sberbank.ru:9443";

/* ---------- конфигурация ---------- */

export type SberConfig = {
  base: string;
  account: string;
  accessToken: string;
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  refreshUrl: string;
  scope: string;
  /** Единица суммы в ответе банка: "rubles" (по умолчанию) или "kopecks". */
  amountUnit: "rubles" | "kopecks";
  /** Сколько последних дней выписки смотрим (сегодня + предыдущие). */
  days: number;
};

export function sberConfig(): SberConfig | null {
  const account = (process.env.SBER_ACCOUNT_NUMBER || "").trim();
  const clientId = (process.env.SBER_CLIENT_ID || "").trim();
  const clientSecret = (process.env.SBER_CLIENT_SECRET || "").trim();
  const accessToken = (process.env.SBER_ACCESS_TOKEN || "").trim();
  const hasAuth = !!accessToken || (!!clientId && !!clientSecret);
  if (!account || !hasAuth) return null;
  const base = (process.env.SBER_API_BASE || (process.env.SBER_SANDBOX === "1" ? SANDBOX_BASE : DEFAULT_BASE))
    .replace(/\/+$/, "");
  return {
    base,
    account,
    accessToken,
    refreshToken: (process.env.SBER_REFRESH_TOKEN || "").trim(),
    clientId,
    clientSecret,
    tokenUrl: process.env.SBER_TOKEN_URL || `${base}/fintech/api/v2/token`,
    refreshUrl: process.env.SBER_REFRESH_URL || `${base}/fintech/api/v2/token/refresh`,
    scope: process.env.SBER_SCOPE || "GET_STATEMENT_ACCOUNT",
    amountUnit: String(process.env.SBER_AMOUNT_UNIT || "rubles").toLowerCase() === "kopecks" ? "kopecks" : "rubles",
    days: Math.max(1, Math.min(30, Number(process.env.SBER_STATEMENT_DAYS || 2) || 2)),
  };
}

/** Настроена ли связка с СберБизнес API. */
export function sberConfigured(): boolean {
  return !!sberConfig();
}

/* ---------- токен ---------- */

let tokenCache: { token: string; until: number } | null = null;

async function requestToken(url: string, body: Record<string, string>): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const j: any = await res.json().catch(() => null);
    return j?.access_token || j?.accessToken || null;
  } catch {
    return null;
  }
}

/**
 * Возвращает access_token.
 * Основной режим — client_credentials (серверный OAuth, без пользователя);
 * запасной — готовый access_token из СберБизнес ID (SSO), с обновлением по refresh_token.
 */
export async function fetchAccessToken(cfg: SberConfig = sberConfig()!): Promise<string | null> {
  if (!cfg) return null;
  if (tokenCache && tokenCache.until > Date.now()) return tokenCache.token;

  if (cfg.clientId && cfg.clientSecret) {
    const token = await requestToken(cfg.tokenUrl, {
      grant_type: "client_credentials",
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      scope: cfg.scope,
    });
    if (token) {
      tokenCache = { token, until: Date.now() + 9 * 60_000 };
      return token;
    }
    // client_credentials не поддержан контуром — пробуем пользовательский токен.
  }
  if (cfg.accessToken) {
    tokenCache = { token: cfg.accessToken, until: Date.now() + 9 * 60_000 };
    return cfg.accessToken;
  }
  return null;
}

/** Обновляет токен по refresh_token (после 401). */
async function refreshAccessToken(cfg: SberConfig): Promise<string | null> {
  if (!cfg.refreshToken) return null;
  const token = await requestToken(cfg.refreshUrl, {
    grant_type: "refresh_token",
    refresh_token: cfg.refreshToken,
  });
  if (token) tokenCache = { token, until: Date.now() + 9 * 60_000 };
  return token;
}

/* ---------- выписка ---------- */

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Единица суммы по умолчанию (в официальной спецификации не указана — задаётся настройкой). */
function defaultUnit(): "rubles" | "kopecks" {
  return String(process.env.SBER_AMOUNT_UNIT || "rubles").toLowerCase() === "kopecks" ? "kopecks" : "rubles";
}

/** Суммы приходят числами; валюта — отдельным ISO-кодом. */
function toRub(v: any, unit: "rubles" | "kopecks" = defaultUnit()): number | null {
  const n = Number(v?.amount ?? v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const cur = String(v?.currencyName || v?.currency || "RUB").toUpperCase();
  if (cur !== "RUB" && cur !== "RUR") return null;
  const rub = unit === "kopecks" ? n / 100 : n;
  return Math.round(rub * 100) / 100;
}

/**
 * Приводит операции из ответа Sber API к единому виду.
 * Оставляем только зачисления (CREDIT): расходные операции по счёту не интересуют.
 */
export function normalizeTransactions(json: any, unit: "rubles" | "kopecks" = defaultUnit()): BankTxn[] {
  const rows: any[] = Array.isArray(json?.transactions)
    ? json.transactions
    : Array.isArray(json?.payload)
      ? json.payload
      : Array.isArray(json)
        ? json
        : [];
  const out: BankTxn[] = [];
  for (const r of rows) {
    const direction = String(r?.direction || "").toUpperCase();
    if (direction && direction !== "CREDIT") continue;
    const amount = toRub(r?.amountRub ?? r?.amount, unit);
    if (amount === null) continue;
    const id = String(r?.uuid || r?.operationId || r?.hashAbc || r?.number || "").trim();
    if (!id) continue;
    const rur = r?.rurTransfer || {};
    out.push({
      id,
      amount,
      payer: String(rur.payerName || r?.payerName || r?.counterpartyName || "").trim(),
      date: String(r?.operationDate || r?.documentDate || ""),
      purpose: String(r?.paymentPurpose || "").trim() || undefined,
    });
  }
  return out;
}

/** Страница выписки за дату. */
async function fetchDay(cfg: SberConfig, token: string, date: string): Promise<any[]> {
  const out: any[] = [];
  let page = 1;
  let currentToken = token;
  let refreshed = false;
  const seen = new Set<string>();
  while (page <= 20) {
    const url =
      `${cfg.base}/fintech/api/v2/statement/transactions` +
      `?accountNumber=${encodeURIComponent(cfg.account)}` +
      `&statementDate=${encodeURIComponent(date)}` +
      `&page=${page}`;
    const res = await fetch(url, {
      headers: { Authorization: currentToken, Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
    // Токен протух — обновляем по refresh_token и повторяем запрос один раз.
    if (res.status === 401 && !refreshed && cfg.refreshToken) {
      refreshed = true;
      const next = await refreshAccessToken(cfg);
      if (next) {
        currentToken = next;
        continue; // повторяем текущую страницу с новым токеном
      }
    }
    if (!res.ok) return out;
    const j: any = await res.json().catch(() => null);
    const txns: any[] = Array.isArray(j?.transactions) ? j.transactions : [];
    out.push(...txns);
    const next = (j?._links || []).find((l: any) => String(l?.rel).toLowerCase() === "next");
    if (!next?.href) break;
    // Ссылка может быть относительной — тогда просто идём по страницам.
    if (next.href && seen.has(next.href)) break;
    seen.add(next.href);
    page++;
  }
  return out;
}

/**
 * Возвращает последние зачисления на счёт либо null,
 * если авторизация в СберБизнес API не настроена или недоступна.
 */
export async function fetchIncoming(): Promise<BankTxn[] | null> {
  const cfg = sberConfig();
  if (!cfg) return null;
  const token = await fetchAccessToken(cfg);
  if (!token) return null;

  const days: string[] = [];
  const now = new Date();
  for (let i = 0; i < cfg.days; i++) {
    const d = new Date(now.getTime() - i * 86400000);
    days.push(ymd(d));
  }

  const all: BankTxn[] = [];
  for (const date of days) {
    let rows: any[] = [];
    try {
      rows = await fetchDay(cfg, token, date);
    } catch {
      continue;
    }
    if (!rows.length) continue;
    all.push(...normalizeTransactions({ transactions: rows }));
  }

  if (!all.length) {
    // Возможно, токен протух: пробуем обновить один раз и повторить последний день.
    const refreshed = cfg.refreshToken ? await refreshAccessToken(cfg) : null;
    if (refreshed) {
      try {
        const rows = await fetchDay(cfg, refreshed, days[0]);
        all.push(...normalizeTransactions({ transactions: rows }));
      } catch {
        /* пусто */
      }
    }
  }
  return all;
}

/* ---------- защита от повторной обработки ---------- */

const SEEN_KEY = "bank:seen_txn";

/** Отмечает транзакции как обработанные, чтобы не считать их дважды. */
export function markSeen(id: string) {
  const list = (kvGet(SEEN_KEY) || "").split("|||").filter(Boolean);
  if (list.includes(id)) return;
  list.push(id);
  kvSet(SEEN_KEY, list.slice(-500).join("|||"));
}

export function isSeen(id: string): boolean {
  return (kvGet(SEEN_KEY) || "").split("|||").filter(Boolean).includes(id);
}
