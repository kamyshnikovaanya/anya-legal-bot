/**
 * Защита от повторной обработки платежа (replay / ретрай провайдера).
 *
 * Провайдеры любят присылать одно и то же уведомление несколько раз
 * (таймаут, ретрай, ручная переотправка). Ключ — пара «провайдер + идентификатор платежа».
 * Хранится в kv-таблице базы, поэтому переживает перезапуск бота.
 */

import { kvGet, kvSet } from "./db";

const LIST_KEY = "payproc:seen";
const MAX = 1000;

/** Ключ обработки для уведомления провайдера. */
export function payKey(
  provider: string,
  externalId: string | undefined,
  orderId?: number,
  amount?: number,
): string {
  const id = externalId && externalId.trim() ? externalId.trim() : `ord${orderId ?? "?"}_${amount ?? "?"}`;
  return `${provider}:${id}`;
}

function list(): string[] {
  return (kvGet(LIST_KEY) || "").split("\n").filter(Boolean);
}

/** Уже обрабатывали такой платёж? */
export function isProcessed(key: string): boolean {
  return list().includes(key);
}

/** Пометить платёж обработанным. */
export function markProcessed(key: string): void {
  const l = list();
  if (l.includes(key)) return;
  l.push(key);
  kvSet(LIST_KEY, l.slice(-MAX).join("\n"));
}

/** Сколько всего платежей обработано (для диагностики). */
export function processedCount(): number {
  return list().length;
}
