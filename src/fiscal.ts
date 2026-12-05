/**
 * Чек в «Мой налог» (ФНС, ЛК НПД) по подтверждённой оплате.
 * Сумма, наименование услуги и время операции — реальные, из заказа.
 * Секреты ФНС — только в переменных окружения; refresh-токен хранится
 * зашифрованно (AES-256-GCM) в /data и не попадает в репозиторий.
 */
import { kvGet, kvSet } from "./db";
import {
  createReceipt as myTaxCreateReceipt,
  myTaxConfigured,
  printUrl as myTaxPrintUrl,
  startSmsAuth,
  completeSmsAuth,
  fnsStatusText,
  listIncomes,
  type IncomeRow,
} from "./mytax";

export type FiscalResult = { ok: boolean; uuid?: string; printUrl?: string; error?: string };

export function fiscalConfigured(): boolean {
  return myTaxConfigured();
}

export function fiscalStatusText(): string {
  return fnsStatusText();
}

export async function fiscalSmsStart(phone: string) {
  return startSmsAuth(phone);
}

export async function fiscalSmsCode(code: string) {
  return completeSmsAuth(code);
}

/**
 * Доходы из «Мой налог», которые ещё не обработаны ботом.
 * Так оплата ловится без банка и без провайдера: если у Анны включено
 * автоформирование чеков по карте, каждый входящий перевод становится чеком,
 * и бот сверяет его сумму с заказами (по уникальным копейкам).
 */
export async function newIncomes(): Promise<{ ok: boolean; data: IncomeRow[] }> {
  const res = await listIncomes(200);
  if (!res.ok) return { ok: false, data: [] };
  const seen = new Set((kvGet("fns:seen_incomes") || "").split("|").filter(Boolean));
  const own = new Set((kvGet("fns:issued") || "").split("|").filter(Boolean));
  return {
    ok: true,
    data: res.data.filter((r) => !r.cancelled && !seen.has(r.uuid) && !own.has(r.uuid)),
  };
}

/** Отметить чек как обработанный. */
export function markIncomeSeen(uuid: string): void {
  const list = (kvGet("fns:seen_incomes") || "").split("|").filter(Boolean);
  list.push(uuid);
  kvSet("fns:seen_incomes", list.slice(-300).join("|"));
}

/** Зарегистрировать чек по оплаченному заказу. */
export async function registerOrderReceipt(p: {
  orderId: number;
  amount: number;
  service: string;
  clientName?: string;
  paidAt?: number;
}): Promise<FiscalResult> {
  if (!myTaxConfigured()) {
    return { ok: false, error: "ФНС не настроена: нет refresh-токена. Войдите командой /fns_sms <телефон>" };
  }
  const key = `fns:receipt:${p.orderId}`;
  const already = kvGet(key);
  if (already) return { ok: true, uuid: already, printUrl: myTaxPrintUrl(already) };

  const res = await myTaxCreateReceipt({
    name: p.service,
    amount: p.amount,
    operationTime: p.paidAt || Date.now(),
    clientName: p.clientName,
    paymentType: "WIRE",
  });
  if (!res.ok) return { ok: false, error: res.error };
  if (res.uuid) {
    kvSet(key, res.uuid);
    // Помним свои чеки, чтобы не принять их за «новую оплату» при опросе «Мой налог».
    const issued = (kvGet("fns:issued") || "").split("|").filter(Boolean);
    issued.push(res.uuid);
    kvSet("fns:issued", issued.slice(-300).join("|"));
  }
  kvSet("fns:last_receipt", `${new Date().toISOString()} ${p.amount} ₽ ${res.uuid || ""}`);
  return { ok: true, uuid: res.uuid, printUrl: res.printUrl || (res.uuid ? myTaxPrintUrl(res.uuid) : undefined) };
}
