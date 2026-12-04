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
  if (res.uuid) kvSet(key, res.uuid);
  kvSet("fns:last_receipt", `${new Date().toISOString()} ${p.amount} ₽ ${res.uuid || ""}`);
  return { ok: true, uuid: res.uuid, printUrl: res.printUrl || (res.uuid ? myTaxPrintUrl(res.uuid) : undefined) };
}
