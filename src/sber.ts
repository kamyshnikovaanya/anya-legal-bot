/**
 * Проверка поступления оплаты на счёт Анны.
 *
 * Честно: публичного API личной карты Сбера для физлица нет. Поэтому два пути:
 * 1) СберБизнес API (счёт ИП/ЮЛ) — бот сам спрашивает у банка о зачислениях;
 * 2) ручная сверка по выписке (PDF/CSV/XLSX), которую Анна загружает в чат.
 *
 * Если учётные данные СберБизнес API не заданы (SBER_CLIENT_ID / SBER_TOKEN),
 * модуль молча возвращает null — бот продолжает работать на ручной сверке.
 */

import { kvGet, kvSet } from "./db";

const SBER_TOKEN_URL = "https://developer.sberbank.ru/ru/ru/service/idal/refresh";
const SBER_TX_URL = "https://developer.sberbank.ru/ru/ru/service/idal/v2/transactions?limit=50";

export interface BankTxn {
  id: string;
  amount: number;
  payer: string;
  date: string;
}

function hasSberCreds(): boolean {
  return !!(process.env.SBER_CLIENT_ID && process.env.SBER_TOKEN);
}

/** Обновляет access-токен по refresh-токену. */
async function refreshToken(): Promise<string | null> {
  const refresh = process.env.SBER_TOKEN;
  if (!refresh) return null;
  try {
    const res = await fetch(SBER_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refresh }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const j: any = await res.json();
    return j?.access_token || null;
  } catch {
    return null;
  }
}

/**
 * Возвращает последние зачисления на счёт (по возрастанию суммы и дате) либо null,
 * если авторизация в СберБизнес API не настроена или недоступна.
 */
export async function fetchIncoming(): Promise<BankTxn[] | null> {
  if (!hasSberCreds()) return null;
  const token = await refreshToken();
  if (!token) return null;
  try {
    const res = await fetch(SBER_TX_URL, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) return null;
    const j: any = await res.json();
    const rows: any[] = Array.isArray(j?.payload) ? j.payload : Array.isArray(j?.transactions) ? j.transactions : [];
    const out: BankTxn[] = [];
    for (const r of rows) {
      const amount = Number(r?.amount ?? r?.creditAmount ?? r?.sum);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      out.push({
        id: String(r?.id ?? r?.operationId ?? `${r?.date}:${amount}`),
        amount,
        payer: String(r?.payerName ?? r?.counterpartyName ?? r?.payer ?? "").trim(),
        date: String(r?.date ?? r?.operationDate ?? ""),
      });
    }
    return out;
  } catch {
    return null;
  }
}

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
