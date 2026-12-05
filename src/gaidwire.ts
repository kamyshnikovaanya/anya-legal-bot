/**
 * Точки подключения автосценария «ГАЙД» к Telegram-боту.
 *
 * Файл вынесен отдельно от src/index.ts, чтобы блок можно было подключить
 * короткими вставками (см. /workspace/legal-bot-funnel/docs/gaid-integration.md)
 * и не трогать общую логику бота.
 *
 * Ничего из этого модуля не деплоится само: подключение — ручная вставка
 * в index.ts после ревью.
 */

import { gaidConfig, type GaidConfig } from "./gaid";
import {
  handleGaidCallback,
  handleGaidStart,
  handleGaidText,
  runGaidFollowups,
  sweepGaidPayments,
  type GaidDeps,
} from "./gaidbot";

/** Зависимости бота, нужные сценарию. */
export type GaidWireDeps = GaidDeps;

let depsRef: GaidWireDeps | null = null;

/** Сохранить зависимости (вызывается один раз при старте). */
export function initGaid(deps: GaidWireDeps): void {
  depsRef = deps;
}

/**
 * 1) Вставить в начало handleText() (после определения lang):
 *      if (await gaidHandleText(chatId, userId, username, text)) return;
 */
export async function gaidHandleText(
  chatId: number,
  userId: number,
  username: string,
  text: string,
  cfg: GaidConfig = gaidConfig(),
): Promise<boolean> {
  if (!depsRef) return false;
  return handleGaidText(depsRef, userId, chatId, text, cfg);
}

/**
 * 2) Вставить в bot.command("start") (или в ветку /start внутри handleText):
 *      const payload = ctx.payload ?? "";
 *      if (await gaidHandleStart(ctx.from!.id, ctx.chat.id, payload, ctx.from!.username || "")) { return; }
 */
export async function gaidHandleStart(
  userId: number,
  chatId: number,
  payload: string,
  username = "",
  cfg: GaidConfig = gaidConfig(),
): Promise<boolean> {
  if (!depsRef) return false;
  return handleGaidStart(depsRef, userId, chatId, payload, username, cfg);
}

/**
 * 3) Вставить в обработчик callback_query:
 *      if (await gaidHandleCallback(userId, chatId, ctx.callbackQuery.data)) return;
 */
export async function gaidHandleCallback(
  userId: number,
  chatId: number,
  callback: string,
  cfg: GaidConfig = gaidConfig(),
): Promise<boolean> {
  if (!depsRef) return false;
  return handleGaidCallback(depsRef, userId, chatId, callback, cfg);
}

/**
 * 4) Вставить в /cron (рядом со sweepPayments()) и в интервал:
 *      await gaidSweep();
 */
export async function gaidSweep(cfg: GaidConfig = gaidConfig()): Promise<void> {
  if (!depsRef) return;
  await sweepGaidPayments(depsRef, cfg);
  await runGaidFollowups(depsRef, cfg);
}
