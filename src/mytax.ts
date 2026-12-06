/**
 * Клиент «Мой налог» (ФНС, личный кабинет самозанятого) — lknpd.nalog.ru.
 *
 * Протокол (неофициальный открытый веб-протокол ЛК НПД):
 *  POST /api/v1/auth/lkfl  — авторизация по логину (ИНН) и паролю, возвращает refresh_token;
 *  POST /api/v1/auth/token — обновление access_token по refresh_token;
 *  POST /api/v1/income     — регистрация чека (дохода), возвращает approvedReceiptUuid;
 *  GET  /api/v1/incomes    — список доходов (статус чека);
 *  GET  /api/v1/receipt/{ИНН}/{УИД}/print — печатная форма чека.
 *
 * ВАЖНО: во все запросы deviceInfo.sourceDeviceId обязателен, иначе ФНС
 * отвечает 422 «Не передан deviceSource». Логин/пароль, refresh_token и
 * access_token живут только в переменных окружения и никогда не пишутся
 * в код, логи, базу или отчёты.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { kvGet, kvSet } from "./db";

const DEFAULT_API_BASE = "https://lknpd.nalog.ru";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";

function env(name: string): string {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : "";
}

/** Базовый URL API (можно переопределить для тестов). */
export function apiBase(): string {
  return (env("FNS_API_BASE") || DEFAULT_API_BASE).replace(/\/$/, "");
}

/** ИНН самозанятого — нужен для ссылки на печатную форму чека. */
export function fnsInn(): string {
  return env("FNS_INN");
}

/**
 * Идентификатор устройства: строго 21 символ, буквы/цифры.
 * Токен ФНС привязан к устройству, поэтому значение задаётся в окружении.
 */
export function deviceId(): string {
  const configured = env("FNS_DEVICE_ID");
  if (configured) return configured;
  // Стабильный запасной вариант: детерминированно из ИНН, чтобы при
  // смене контейнера идентификатор не «прыгал».
  const seed = `${fnsInn() || "instart"}|anya-instart-bot`;
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  let x = h;
  for (let i = 0; i < 21; i++) {
    out += alphabet[x % alphabet.length];
    x = (x * 1103515245 + 12345) >>> 0;
  }
  return out;
}

export type MyTaxConfig = {
  login: string;
  password: string;
  refreshToken: string;
  deviceId: string;
  paymentType: string;
  appVersion: string;
};

/**
 * Файл с актуальным refresh-токеном: ФНС выдаёт новый токен при каждом
 * обновлении, поэтому он хранится в /data (вне исходников) и читается
 * при старте. Значение никогда не попадает в логи.
 */
function refreshFile(): string {
  return join(env("DATA_DIR") || "/data", "fns_refresh_token.enc");
}
/** Имя файла, который кладётся в снимок bot-data и восстанавливается в /data. */
export function lknpdTokenFile(): string {
  return join(env("DATA_DIR") || "/data", "lknpd-token.enc");
}
/** Старый файл с открытым токеном (до шифрования) — только для чтения и миграции. */
function legacyRefreshFile(): string {
  return join(env("DATA_DIR") || "/data", "fns_refresh_token");
}

/** Ключ шифрования AES-256-GCM: FNS_ENC_KEY (hex/base64/строка → sha256). */
function encKey(): Buffer | null {
  const raw = env("FNS_ENC_KEY");
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  return createHash("sha256").update(raw, "utf8").digest();
}

/** Зашифровать токен: base64(iv) . base64(tag) . base64(ciphertext). */
export function encryptToken(token: string): string | null {
  const key = encKey();
  if (!key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
}

export function decryptToken(blob: string): string {
  const key = encKey();
  if (!key) return "";
  const parts = blob.trim().split(".");
  if (parts.length !== 3) return "";
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[0], "base64"));
    decipher.setAuthTag(Buffer.from(parts[1], "base64"));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], "base64")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

/** Ключ в kv: шифрованный токен лежит вместе с базой, поэтому переживает
 *  перезапуск бота и снимок состояния в ветку bot-data. */
const TOKEN_KV_KEY = "fns:refresh_token:enc";

function readStoredRefreshToken(): string {
  // 1) зашифрованный файл
  try {
    if (existsSync(refreshFile())) {
      const dec = decryptToken(readFileSync(refreshFile(), "utf8"));
      if (dec) return dec;
    }
    if (existsSync(lknpdTokenFile())) {
      const dec = decryptToken(readFileSync(lknpdTokenFile(), "utf8"));
      if (dec) return dec;
    }
  } catch {
    /* игнорируем */
  }
  // 2) токен в kv (переживает снимок состояния)
  try {
    const blob = kvGet(TOKEN_KV_KEY);
    if (blob) {
      const dec = decryptToken(blob);
      if (dec) return dec;
    }
  } catch {
    /* игнорируем */
  }
  // 3) старый открытый файл — читаем и переносим в зашифрованный
  try {
    if (existsSync(legacyRefreshFile())) {
      const plain = readFileSync(legacyRefreshFile(), "utf8").trim();
      if (plain) {
        storeRefreshToken(plain);
        return plain;
      }
    }
  } catch {
    /* игнорируем */
  }
  return "";
}

export function storeRefreshToken(token: string): void {
  try {
    mkdirSync(join(env("DATA_DIR") || "/data"), { recursive: true });
    const blob = encryptToken(token);
    if (!blob) {
      // Ключа шифрования нет — открытый токен на диск не пишем.
      console.warn("FNS_ENC_KEY не задан: refresh-токен ФНС не сохранён на диск");
      return;
    }
    writeFileSync(refreshFile(), blob, { mode: 0o600 });
    // Дублируем в data/lknpd-token.enc — этот файл попадает в снимок bot-data
    // и восстанавливается в /data при каждом запуске бота.
    try {
      writeFileSync(lknpdTokenFile(), blob, { mode: 0o600 });
    } catch {
      /* не критично */
    }
    // Дублируем в kv: база снимкается в bot-data, токен не теряется при рестарте.
    kvSet(TOKEN_KV_KEY, blob);
  } catch {
    /* не критично: токен останется в env */
  }
}

/** Настройки из окружения. Пустые значения — значит настройки не заданы. */
export function myTaxConfig(): MyTaxConfig {
  return {
    login: env("FNS_LOGIN"),
    password: env("FNS_PASSWORD"),
    // Приоритет у сохранённого токена: ФНС его ротирует, env может устареть.
    refreshToken: readStoredRefreshToken() || env("FNS_REFRESH_TOKEN"),
    deviceId: deviceId(),
    // ФНС принимает только CASH и WIRE (проверено на живом API: enum
    // IncomePaymentType = [CASH, WIRE]). INSTART работает безналично → WIRE.
    paymentType: env("FNS_PAYMENT_TYPE") || "WIRE",
    appVersion: env("FNS_APP_VERSION") || "1.0.0",
  };
}

/** Настроен ли чекирование в ФНС (нужен логин/пароль или refresh_token). */
export function myTaxConfigured(): boolean {
  const c = myTaxConfig();
  return Boolean((c.login && c.password) || c.refreshToken);
}

function deviceInfo(c: MyTaxConfig): Record<string, unknown> {
  return {
    sourceDeviceId: c.deviceId,
    sourceType: "WEB",
    appVersion: c.appVersion,
    metaDetails: { userAgent: USER_AGENT },
    // ФНС требует deviceSource при проверке SMS-кода (иначе 422 validation.failed).
    deviceSource: "WEB",
    deviceId: c.deviceId,
    appVersionName: c.appVersion,
    osVersion: "Linux",
    osName: "Linux",
    manufacturer: "PC",
    model: "PC",
  };
}

/** Кэш access_token в памяти процесса: живёт около часа. */
let cachedToken = "";
let cachedTokenAt = 0;
const TOKEN_TTL_MS = 50 * 60 * 1000;

export type MyTaxResult<T> = { ok: true; data: T } | { ok: false; error: string };

async function postJson(
  path: string,
  body: unknown,
  token?: string
): Promise<MyTaxResult<Record<string, unknown>>> {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    accept: "application/json, text/plain, */*",
    "accept-language": "ru-RU,ru;q=0.9",
    "user-agent": USER_AGENT,
    referer: `${apiBase()}/`,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
    if (!res.ok) {
      const msg =
        (typeof json.message === "string" && json.message) ||
        (typeof json.error === "string" && json.error) ||
        text.slice(0, 300);
      return { ok: false, error: `ФНС ${res.status}: ${msg}` };
    }
    return { ok: true, data: json };
  } catch (e) {
    return { ok: false, error: `ФНС недоступна: ${String(e)}` };
  }
}

/** Получить access_token: из refresh_token, иначе — авторизация по логину. */
async function accessToken(c: MyTaxConfig): Promise<MyTaxResult<string>> {
  if (cachedToken && Date.now() - cachedTokenAt < TOKEN_TTL_MS) {
    return { ok: true, data: cachedToken };
  }
  if (c.refreshToken) {
    const res = await postJson("/api/v1/auth/token", {
      deviceInfo: deviceInfo(c),
      refreshToken: c.refreshToken,
    });
    if (res.ok) {
      const token = String(res.data.token || "");
      if (token) {
        cachedToken = token;
        cachedTokenAt = Date.now();
        // ФНС ротирует refresh_token — сохраняем новый.
        const rotated = String(res.data.refreshToken || "");
        if (rotated) storeRefreshToken(rotated);
        return { ok: true, data: token };
      }
    }
    // refresh_token не подошёл — пробуем логин/пароль, если они есть.
    if (!c.login || !c.password) return res.ok ? { ok: false, error: "ФНС не вернула токен" } : res;
  }
  if (c.login && c.password) {
    const res = await postJson("/api/v1/auth/lkfl", {
      username: c.login,
      password: c.password,
      deviceInfo: deviceInfo(c),
    });
    if (res.ok) {
      const token = String(res.data.token || "");
      if (token) {
        cachedToken = token;
        cachedTokenAt = Date.now();
        return { ok: true, data: token };
      }
      return { ok: false, error: "ФНС не вернула токен" };
    }
    return res;
  }
  return { ok: false, error: "ФНС не настроена: нет FNS_REFRESH_TOKEN и FNS_LOGIN/FNS_PASSWORD" };
}

export type ReceiptInput = {
  /** Наименование услуги — попадает в чек. */
  name: string;
  /** Сумма в рублях. */
  amount: number;
  /** Время оказания услуги (мс). */
  operationTime: number;
  /** ФИО клиента, если известно. */
  clientName?: string;
  /** ИНН клиента, если известен. */
  clientInn?: string;
  /** Email клиента, если известен. */
  clientEmail?: string;
  /** Телефон клиента, если известен. */
  clientPhone?: string;
  /** Тип оплаты: WIRE — безналичный расчёт, CASH — наличные (только эти два значения принимает ФНС). */
  paymentType?: string;
};

export type ReceiptResult = {
  ok: boolean;
  uuid?: string;
  printUrl?: string;
  error?: string;
};

/** Ссылка на печатную форму чека. */
export function printUrl(uuid: string): string {
  return `${apiBase()}/api/v1/receipt/${fnsInn()}/${uuid}/print`;
}

/**
 * Зарегистрировать чек в ФНС (доход) и вернуть УИД чека.
 * Реальные сумма, наименование услуги и время операции.
 */
export async function createReceipt(input: ReceiptInput): Promise<ReceiptResult> {
  const c = myTaxConfig();
  if (!myTaxConfigured()) {
    return { ok: false, error: "ФНС не настроена: нет FNS_REFRESH_TOKEN и FNS_LOGIN/FNS_PASSWORD" };
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: `Некорректная сумма чека: ${input.amount}` };
  }
  const auth = await accessToken(c);
  if (!auth.ok) return { ok: false, error: auth.error };

  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+00:00");
  // ФНС (enum IncomePaymentType) принимает только CASH и WIRE.
  const payType = (input.paymentType || c.paymentType).toUpperCase();
  if (payType !== "CASH" && payType !== "WIRE") {
    return { ok: false, error: `Недопустимый тип оплаты для ФНС: ${payType} (нужен CASH или WIRE)` };
  }
  const payload = {
    operationTime: iso(input.operationTime),
    requestTime: iso(Date.now()),
    services: [
      {
        name: input.name.slice(0, 250),
        amount: amount.toFixed(2),
        quantity: 1,
        serviceNumber: 0,
      },
    ],
    totalAmount: amount.toFixed(2),
    client: {
      contactPhone: input.clientPhone || null,
      displayName: input.clientName || null,
      // ИНН клиента в ФНС допустим только для юрлица: для физлица поле null.
      inn: input.clientInn || null,
      incomeType: input.clientInn ? "FROM_LEGAL_ENTITY" : "FROM_INDIVIDUAL",
    },
    paymentType: input.paymentType || c.paymentType,
    ignoreMaxTotalIncomeRestriction: false,
  };

  let res = await postJson("/api/v1/income", payload, auth.data);
  if (!res.ok && /401|token/i.test(res.error)) {
    // Токен протух — обновляем и повторяем один раз.
    cachedToken = "";
    const again = await accessToken(c);
    if (again.ok) res = await postJson("/api/v1/income", payload, again.data);
  }
  if (!res.ok) return { ok: false, error: res.error };
  const uuid = String(res.data.approvedReceiptUuid || res.data.uuid || "");
  if (!uuid) return { ok: false, error: "ФНС не вернула УИД чека" };
  return { ok: true, uuid, printUrl: printUrl(uuid) };
}

/**
 * Аннулировать чек (например, тестовый).
 * POST /api/v1/cancel — тело {receiptUuid, comment}.
 */
export async function cancelReceipt(uuid: string, comment = "Техническая операция"): Promise<MyTaxResult<true>> {
  const c = myTaxConfig();
  if (!myTaxConfigured()) return { ok: false, error: "ФНС не настроена" };
  const auth = await accessToken(c);
  if (!auth.ok) return { ok: false, error: auth.error };
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+00:00");
  const res = await postJson(
    "/api/v1/cancel",
    { receiptUuid: uuid, comment, requestTime: iso(Date.now()) },
    auth.data,
  );
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, data: true };
}

/** Проверить, что чек зарегистрирован (есть в списке доходов). */
export async function receiptStatus(uuid: string): Promise<MyTaxResult<boolean>> {
  const c = myTaxConfig();
  const auth = await accessToken(c);
  if (!auth.ok) return { ok: false, error: auth.error };
  try {
    const res = await fetch(`${apiBase()}/api/v1/incomes?limit=100`, {
      headers: { Authorization: `Bearer ${auth.data}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { ok: false, error: `ФНС ${res.status}` };
    // Живой API ФНС отдаёт массив в поле content (не items).
    const json = (await res.json()) as {
      content?: Array<{ approvedReceiptUuid?: string; uuid?: string }>;
      items?: Array<{ approvedReceiptUuid?: string; uuid?: string }>;
    };
    const items = json.content || json.items || [];
    const found = items.some((i) => (i.approvedReceiptUuid || i.uuid) === uuid);
    return { ok: true, data: found };
  } catch (e) {
    return { ok: false, error: `ФНС недоступна: ${String(e)}` };
  }
}

/**
 * Список зарегистрированных доходов (чеков) из «Мой налог».
 * Используется как источник сведений о поступивших оплатах: если у Анны
 * включено автоформирование чеков по карте, каждый входящий перевод
 * появляется здесь, и бот сам находит заказ по сумме с копейками.
 */
export type IncomeRow = {
  uuid: string;
  /** Сумма в рублях. */
  amount: number;
  /** Время операции (мс). */
  ts: number;
  /** Отменён ли чек. */
  cancelled: boolean;
};

export async function listIncomes(limit = 100): Promise<MyTaxResult<IncomeRow[]>> {
  const c = myTaxConfig();
  if (!myTaxConfigured()) return { ok: false, error: "ФНС не настроена" };
  const auth = await accessToken(c);
  if (!auth.ok) return { ok: false, error: auth.error };
  try {
    const res = await fetch(`${apiBase()}/api/v1/incomes?limit=${limit}&offset=0`, {
      headers: { Authorization: `Bearer ${auth.data}`, accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { ok: false, error: `ФНС ${res.status}` };
    const json = (await res.json()) as any;
    const items: any[] = json.content || json.items || [];
    const rows: IncomeRow[] = [];
    for (const it of items) {
      const uuid = String(it.approvedReceiptUuid || it.uuid || "");
      if (!uuid) continue;
      const amount = Number(it.totalAmount ?? it.amount ?? 0);
      const when = Date.parse(String(it.operationTime || it.requestTime || "")) || 0;
      const cancelled = String(it.canceledStatus || it.status || "").toUpperCase().includes("CANCEL");
      if (!Number.isFinite(amount) || amount <= 0) continue;
      rows.push({ uuid, amount: Math.round(amount * 100) / 100, ts: when, cancelled });
    }
    return { ok: true, data: rows };
  } catch (e) {
    return { ok: false, error: `ФНС недоступна: ${String(e)}` };
  }
}

/* ------------------ Вход по SMS (вместо логина/пароля) ------------------ */

/**
 * Протокол входа в ЛК НПД по SMS (проверено на живом API ФНС):
 *  POST /api/v1/auth/challenge/sms/start  — запрос кода (возвращает challengeToken);
 *  POST /api/v1/auth/challenge/sms/verify — проверка кода (возвращает token + refreshToken).
 * ВАЖНО: старт только по v1 — v2 отвечает 422 «Ошибка верификации».
 * В verify обязателен deviceSource внутри deviceInfo, иначе 422 validation.failed.
 */

function challengeFile(): string {
  return join(env("DATA_DIR") || "/data", "fns_sms_challenge.enc");
}

type SmsChallenge = { phone: string; challengeToken: string; at: number };

function saveChallenge(ch: SmsChallenge): void {
  try {
    const blob = encryptToken(JSON.stringify(ch));
    if (!blob) return;
    mkdirSync(join(env("DATA_DIR") || "/data"), { recursive: true });
    writeFileSync(challengeFile(), blob, { mode: 0o600 });
  } catch {
    /* не критично */
  }
}

function loadChallenge(): SmsChallenge | null {
  try {
    if (!existsSync(challengeFile())) return null;
    const dec = decryptToken(readFileSync(challengeFile(), "utf8"));
    if (!dec) return null;
    const ch = JSON.parse(dec) as SmsChallenge;
    if (!ch?.challengeToken || !ch?.phone) return null;
    // код живёт несколько минут; протухший выбрасываем
    if (Date.now() - ch.at > 15 * 60 * 1000) return null;
    return ch;
  } catch {
    return null;
  }
}

/** Нормализовать телефон: 11 цифр, без + и пробелов. */
function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  // 11 цифр: 7 + 10 (российский номер). 10 цифр: добавляем 7.
  if (digits.length === 11) return digits;
  if (digits.length === 10) return `7${digits}`;
  return "";
}

/** Запросить SMS-код для входа в ЛК НПД. */
export async function startSmsAuth(
  phone: string
): Promise<{ ok: true; expireIn?: number } | { ok: false; error: string }> {
  const p = normalizePhone(phone);
  if (!p) return { ok: false, error: "Некорректный телефон: нужно 11 цифр" };
  // ФНС: старт SMS — только /api/v1 (v2 отдаёт 422 «Ошибка верификации»).
  // ФНС: старт SMS — только /api/v1. v2 всегда отвечает 422 «Ошибка верификации».
  // requireTpToBeActive=false — старт проходит, даже если статус самозанятого
  // ещё не подтверждён ФНС (живая проверка: /api/v1 → 200, /api/v2 → 422).
  const res = await postJson("/api/v1/auth/challenge/sms/start", {
    phone: p,
    requireTpToBeActive: false,
    deviceInfo: deviceInfo(myTaxConfig()),
  });
  if (!res.ok) {
    // 422 «Ошибка верификации» = ФНС не признала этот вход.
    if (/422/.test(res.error) && /Ошибка верификаци|validation/i.test(res.error)) {
      return {
        ok: false,
        error:
          "ФНС не подтвердила вход по SMS. Чаще всего это значит, что статус самозанятого ещё не подтверждён в приложении «Мой налог» — подтверди его там и повтори /fns_sms.",
      };
    }
    return { ok: false, error: res.error };
  }
  const challengeToken = String(res.data.challengeToken || "");
  if (!challengeToken) return { ok: false, error: "ФНС не вернула challengeToken" };
  saveChallenge({ phone: p, challengeToken, at: Date.now() });
  const expireIn = Number(res.data.expireIn || 0);
  return { ok: true, expireIn: expireIn || undefined };
}

/** Проверить SMS-код и сохранить refresh-токен ФНС (зашифрованно). */
export async function completeSmsAuth(
  code: string
): Promise<{ ok: true; inn?: string } | { ok: false; error: string }> {
  const ch = loadChallenge();
  if (!ch) return { ok: false, error: "Нет активного запроса SMS-кода. Сначала /fns_sms <телефон>" };
  const digits = code.replace(/\D/g, "");
  if (digits.length !== 6) return { ok: false, error: "Код должен состоять из 6 цифр" };
  const c = myTaxConfig();
  const res = await postJson("/api/v1/auth/challenge/sms/verify", {
    phone: ch.phone,
    code: digits,
    challengeToken: ch.challengeToken,
    deviceInfo: deviceInfo(c),
  });
  if (!res.ok) return { ok: false, error: res.error };
  const token = String(res.data.token || "");
  const refresh = String(res.data.refreshToken || "");
  if (!token) return { ok: false, error: "ФНС не вернула токен" };
  cachedToken = token;
  cachedTokenAt = Date.now();
  if (refresh) storeRefreshToken(refresh);
  const prof = (res.data.profile || {}) as Record<string, unknown>;
  const inn = String(res.data.inn || prof.inn || "");
  return { ok: true, inn: inn || undefined };
}

/** Диагностика настройки чекирования ФНС (без вывода секретов). */
export function fnsStatusText(): string {
  const c = myTaxConfig();
  const hasFile =
    existsSync(refreshFile()) ||
    existsSync(lknpdTokenFile()) ||
    existsSync(legacyRefreshFile());
  let hasKv = false;
  try {
    hasKv = !!kvGet(TOKEN_KV_KEY);
  } catch {
    hasKv = false;
  }
  return [
    "Статус ФНС (ЛК НПД):",
    `• ИНН в настройках: ${fnsInn() ? "задан" : "не задан (FNS_INN)"}`,
    `• Логин/пароль: ${c.login && c.password ? "заданы" : "не заданы"}`,
    `• refresh-токен в окружении: ${c.refreshToken ? "есть" : "нет"}`,
    `• refresh-токен на диске (/data): ${hasFile ? "есть" : "нет"}`,
    `• refresh-токен в снимке состояния (kv): ${hasKv ? "есть" : "нет"}`,
    `• шифрование токена: ${encKey() ? "AES-256-GCM (FNS_ENC_KEY)" : "выключено — FNS_ENC_KEY не задан"}`,
    `• deviceId: ${deviceId().length} симв.`,
    c.refreshToken || hasFile || hasKv
      ? "→ Чеки выдаются."
      : "→ Нет доступа: нужен вход по SMS (/fns_sms +79531699011, затем /fns_code <код>) или логин/пароль ЛК НПД (FNS_LOGIN/FNS_PASSWORD).",
  ].join("\n");
}
