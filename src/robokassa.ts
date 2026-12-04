/**
 * Robokassa — приём оплат картой и СБП с автоматическим уведомлением (Result URL).
 *
 * Почему этот провайдер: у Анны уже есть кабинет самозанятого в Robokassa
 * (оферта опубликована), подключение — 1 рабочий день, есть СБП и карты,
 * а главное — Result URL с проверкой подписи: бот сам узнаёт об оплате,
 * без выписки и ручной сверки.
 *
 * Ключи берутся только из env: ROBOKASSA_LOGIN, ROBOKASSA_PASSWORD (Пароль №1),
 * ROBOKASSA_PASSWORD2 (Пароль №2, для проверки уведомлений).
 */

import { createHash } from "node:crypto";
import { round2 } from "./pricing";

export type RobokassaConfig = {
  login: string;
  password1: string;
  password2: string;
  /** Адрес Result URL, который надо указать в кабинете Robokassa. */
  resultUrl: string;
  successUrl?: string;
};

export function robokassaConfig(): RobokassaConfig | null {
  const login = process.env.ROBOKASSA_LOGIN || "";
  const password1 = process.env.ROBOKASSA_PASSWORD || process.env.ROBOKASSA_PASSWORD1 || "";
  const password2 = process.env.ROBOKASSA_PASSWORD2 || "";
  if (!login || !password1) return null;
  const base = process.env.PUBLIC_URL || "https://anya-legal-bot.spru.run";
  return {
    login,
    password1,
    password2,
    resultUrl: process.env.ROBOKASSA_RESULT_URL || `${base}/pay/webhook/robokassa`,
    successUrl: process.env.ROBOKASSA_SUCCESS_URL || `${base}/pay/ok`,
  };
}

/** Хэш подписи по алгоритму, выбранному в магазине (по умолчанию MD5). */
function hashByAlgo(base: string, algo: string): string {
  const a = (algo || "md5").toLowerCase();
  if (a === "sha256") return createHash("sha256").update(base, "utf8").digest("hex");
  if (a === "sha512") return createHash("sha512").update(base, "utf8").digest("hex");
  return createHash("md5").update(base, "utf8").digest("hex");
}

export function signatureAlgo(): string {
  return process.env.ROBOKASSA_HASH_ALGO || "md5";
}

/**
 * Подпись платёжной ссылки: MerchantLogin:OutSum:InvId:Пароль#1[:Shp_*].
 * OutSum — с точностью до двух знаков после запятой.
 */
export function paymentLink(
  amount: number,
  invId: number | string,
  description: string,
  extra: Record<string, string> = {},
): { url: string; signature: string } | null {
  const cfg = robokassaConfig();
  if (!cfg) return null;
  const outSum = round2(amount).toFixed(2);
  const shp = Object.keys(extra)
    .filter((k) => /^Shp_/.test(k))
    .sort()
    .map((k) => `${k}=${extra[k]}`);
  const base = `${cfg.login}:${outSum}:${invId}:${cfg.password1}`;
  const sigBase = shp.length ? `${base}:${shp.join(":")}` : base;
  const signature = hashByAlgo(sigBase, signatureAlgo());
  const qs = new URLSearchParams();
  qs.set("MerchantLogin", cfg.login);
  qs.set("OutSum", outSum);
  qs.set("InvId", String(invId));
  qs.set("Description", description.slice(0, 100));
  qs.set("SignatureValue", signature);
  for (const k of shp) {
    const [key, val] = k.split("=");
    qs.set(key!, val!);
  }
  if (process.env.ROBOKASSA_IS_TEST === "1") qs.set("IsTest", "1");
  return { url: `https://auth.robokassa.ru/Merchant/Index.aspx?${qs.toString()}`, signature };
}
