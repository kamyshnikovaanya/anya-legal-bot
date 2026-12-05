/**
 * Сторож канала «Юридическая помощь | Анна» (@anya_legal_help).
 *
 * Раз в сутки (и по запросу) проверяет по Bot API:
 *   • жив ли канал и не удалён ли он;
 *   • на месте ли бот и его права администратора (публикация, редактирование);
 *   • не сменился ли владелец канала;
 *   • не сменилась ли публичность (username) неожиданно;
 *   • не изменился ли состав/количество администраторов;
 *   • не сменились ли название и описание.
 *
 * Если что-то изменилось — бот пишет Анне в личку. Ничего не удаляет,
 * не восстанавливает и не меняет права: только читает и сообщает.
 *
 * Базовая линия (эталон) сохраняется при первом успешном запуске в kv-таблице
 * приложения, поэтому переживает перезапуск и новый деплой.
 */
import { kvGet, kvSet } from "./db";
import { CHANNEL_ID } from "./channel";

/** Владелец канала — Анна. Смена владельца всегда тревога. */
export const GUARD_OWNER_ID = Number(process.env.GUARD_OWNER_ID || "1217442867");
/** Кому писать тревогу (личка Анны). */
export const GUARD_ALERT_CHAT_ID = Number(process.env.GUARD_ALERT_CHAT_ID || process.env.ADMIN_CHAT_ID || "1217442867");
/** Как часто делать настоящую проверку. По умолчанию — раз в сутки. */
export const GUARD_INTERVAL_MS = Math.max(
  5 * 60_000,
  Number(process.env.GUARD_INTERVAL_MIN || "1440") * 60_000,
);
/** Повтор одного и того же предупреждения не чаще, чем раз в сутки. */
const ALERT_REPEAT_MS = 24 * 60 * 60_000;

const BASELINE_KEY = "guard:baseline";
const LAST_KEY = "guard:last";
const ALERT_KEY = "guard:alert";
const HISTORY_KEY = "guard:history";

/** Минимальный набор методов Bot API, который нужен сторожу. */
export type GuardApi = {
  getChat(chat_id: number | string): Promise<GuardChat>;
  getChatAdministrators(chat_id: number | string): Promise<GuardAdmin[]>;
  getChatMember(chat_id: number | string, user_id: number): Promise<GuardMember>;
};

export type GuardChat = {
  id: number;
  title?: string;
  username?: string;
  type?: string;
  description?: string;
  pinned_message?: { message_id?: number };
};

export type GuardAdmin = {
  status?: string;
  user?: { id?: number; username?: string; first_name?: string; is_bot?: boolean };
  can_post_messages?: boolean;
  can_edit_messages?: boolean;
  can_delete_messages?: boolean;
  can_invite_users?: boolean;
  can_promote_members?: boolean;
  can_manage_chat?: boolean;
};

export type GuardMember = GuardAdmin & { status?: string };

export type GuardDeps = {
  api: GuardApi;
  /** Отправка сообщения Анне (обычно notifyAdmin из index.ts). */
  notify: (text: string) => Promise<unknown>;
  /** id самого бота (bot.botInfo.id). */
  botId: () => number;
  chatId?: number;
};

/** Что мы знаем о канале в один момент времени. */
export type GuardSnapshot = {
  at: number;
  chatId: number;
  available: boolean;
  error?: string;
  title: string;
  username: string | null;
  isPublic: boolean;
  type: string;
  descriptionHash: string;
  ownerId: number | null;
  ownerUsername: string | null;
  adminIds: number[];
  adminCount: number;
  botStatus: string;
  botCanPost: boolean;
  botCanEdit: boolean;
  botCanDelete: boolean;
  botCanInvite: boolean;
  botCanPromote: boolean;
  pinnedMessageId: number | null;
};

export type GuardChange = { code: string; text: string };

export type GuardResult = {
  ok: boolean;
  at: number;
  ran: boolean;
  skipped?: string;
  baselineCreated?: boolean;
  snapshot: GuardSnapshot | null;
  changes: GuardChange[];
  alerted: boolean;
  alertError?: string;
};

/* ------------------------------------------------------------------ */
/* Снимок                                                              */
/* ------------------------------------------------------------------ */

function errText(e: unknown): string {
  const anyE = e as { description?: string; message?: string; error_code?: number };
  const code = anyE?.error_code ? `${anyE.error_code} ` : "";
  return `${code}${anyE?.description || anyE?.message || String(e)}`.slice(0, 300);
}

/** Короткий отпечаток описания: сравнение без хранения всего текста. */
function hash(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}

/** Снять текущее состояние канала. Ничего не меняет. */
export async function collectSnapshot(deps: GuardDeps, chatId = deps.chatId ?? CHANNEL_ID): Promise<GuardSnapshot> {
  const at = Date.now();
  const empty: GuardSnapshot = {
    at,
    chatId,
    available: false,
    title: "",
    username: null,
    isPublic: false,
    type: "",
    descriptionHash: "",
    ownerId: null,
    ownerUsername: null,
    adminIds: [],
    adminCount: 0,
    botStatus: "unknown",
    botCanPost: false,
    botCanEdit: false,
    botCanDelete: false,
    botCanInvite: false,
    botCanPromote: false,
    pinnedMessageId: null,
  };

  let chat: GuardChat;
  try {
    chat = await deps.api.getChat(chatId);
  } catch (e) {
    // Канал удалён, бот выгнан или канал стал недоступен — это уже тревога.
    return { ...empty, error: errText(e) };
  }

  let admins: GuardAdmin[] = [];
  let adminError: string | undefined;
  try {
    admins = await deps.api.getChatAdministrators(chatId);
  } catch (e) {
    adminError = errText(e);
  }

  const creator = admins.find((a) => a.status === "creator");
  const botId = deps.botId();
  let bot: GuardAdmin | undefined = botId ? admins.find((a) => Number(a.user?.id) === botId) : undefined;
  if (!bot && botId) {
    try {
      bot = await deps.api.getChatMember(chatId, botId);
    } catch {
      bot = undefined;
    }
  }

  const username = chat.username || null;
  return {
    at,
    chatId,
    available: true,
    ...(adminError ? { error: `админы: ${adminError}` } : {}),
    title: chat.title || "",
    username,
    isPublic: Boolean(username),
    type: chat.type || "",
    descriptionHash: hash(chat.description || ""),
    ownerId: creator?.user?.id ? Number(creator.user.id) : null,
    ownerUsername: creator?.user?.username || null,
    adminIds: admins.map((a) => Number(a.user?.id)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b),
    adminCount: admins.length,
    botStatus: bot?.status || "missing",
    botCanPost: Boolean(bot?.can_post_messages),
    botCanEdit: Boolean(bot?.can_edit_messages),
    botCanDelete: Boolean(bot?.can_delete_messages),
    botCanInvite: Boolean(bot?.can_invite_users),
    botCanPromote: Boolean(bot?.can_promote_members),
    pinnedMessageId: chat.pinned_message?.message_id ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* Сравнение с эталоном                                                */
/* ------------------------------------------------------------------ */

/** Человеческое имя админа для текста предупреждения. */
function adminName(a: GuardAdmin): string {
  const name = [a.user?.first_name, a.user?.username ? `@${a.user.username}` : ""].filter(Boolean).join(" ");
  return `${name || "без имени"} (id ${a.user?.id ?? "?"})`;
}

/** Сравнить снимок с эталоном и вернуть список изменений. */
export function diffSnapshots(base: GuardSnapshot, cur: GuardSnapshot, adminsNow: GuardAdmin[] = []): GuardChange[] {
  const changes: GuardChange[] = [];

  if (!cur.available) {
    changes.push({
      code: "channel_unavailable",
      text: `Канал недоступен: ${cur.error || "неизвестная ошибка"}. Возможные причины: канал удалён, бот удалён из администраторов или канал стал недоступен боту.`,
    });
    return changes;
  }

  if (cur.botStatus !== "administrator") {
    changes.push({
      code: "bot_not_admin",
      text: `Бот больше не администратор канала (статус: ${cur.botStatus}). Публикация постов из кабинета работать не будет.`,
    });
  } else {
    if (!cur.botCanPost || !cur.botCanEdit) {
      changes.push({
        code: "bot_lost_rights",
        text:
          `У бота отобрали часть прав: публикация — ${cur.botCanPost ? "есть" : "нет"}, ` +
          `редактирование — ${cur.botCanEdit ? "есть" : "нет"}.`,
      });
    }
  }

  // Право удаления сообщений: если у бота оно появилось (или исчезло) — сообщаем Анне.
  if (base.available && base.botCanDelete !== cur.botCanDelete) {
    changes.push({
      code: "bot_can_delete",
      text: cur.botCanDelete
        ? `У бота появилось право удаления сообщений в канале (раньше — нет). Проверьте, что это нужно.`
        : `У бота исчезло право удаления сообщений в канале.`,
    });
  }

  if (cur.ownerId !== null && base.ownerId !== null && cur.ownerId !== base.ownerId) {
    changes.push({
      code: "owner_changed",
      text: `Сменился владелец канала: был id ${base.ownerId}${base.ownerUsername ? ` (@${base.ownerUsername})` : ""}, стал id ${cur.ownerId}${cur.ownerUsername ? ` (@${cur.ownerUsername})` : ""}.`,
    });
  }
  if (cur.ownerId === null && base.ownerId !== null) {
    changes.push({
      code: "owner_missing",
      text: `Владелец канала не определяется (раньше был id ${base.ownerId}). Проверьте, кто владелец канала.`,
    });
  }
  if (cur.ownerId !== null && cur.ownerId !== GUARD_OWNER_ID) {
    changes.push({
      code: "owner_not_anna",
      text: `Владелец канала — не Анна: id ${cur.ownerId}${cur.ownerUsername ? ` (@${cur.ownerUsername})` : ""}. Ожидался id ${GUARD_OWNER_ID}.`,
    });
  }

  if (cur.isPublic !== base.isPublic) {
    changes.push({
      code: cur.isPublic ? "became_public" : "became_private",
      text: cur.isPublic
        ? `Канал стал публичным: появился юзернейм @${cur.username}. Раньше был закрытым (по ссылке-приглашению).`
        : `Канал стал приватным: юзернейм снят (был @${base.username}). Теперь вход только по ссылке-приглашению.`,
    });
  } else if (cur.username !== base.username) {
    changes.push({
      code: "username_changed",
      text: `Сменился юзернейм канала: был @${base.username}, стал @${cur.username}. Старые ссылки вида t.me/${base.username} больше не ведут в канал.`,
    });
  }

  const added = cur.adminIds.filter((id) => !base.adminIds.includes(id));
  const removed = base.adminIds.filter((id) => !cur.adminIds.includes(id));
  if (added.length || removed.length) {
    const nameOf = (id: number) => {
      const a = adminsNow.find((x) => Number(x.user?.id) === id);
      return a ? adminName(a) : `id ${id}`;
    };
    changes.push({
      code: "admins_changed",
      text:
        `Изменился состав администраторов (было ${base.adminCount}, стало ${cur.adminCount}).` +
        (added.length ? `\nДобавлены: ${added.map(nameOf).join(", ")}.` : "") +
        (removed.length ? `\nУбраны: ${removed.map((id) => `id ${id}`).join(", ")}.` : ""),
    });
  }

  if (base.title && cur.title && base.title !== cur.title) {
    changes.push({ code: "title_changed", text: `Сменилось название канала: было «${base.title}», стало «${cur.title}».` });
  }
  if (base.descriptionHash && cur.descriptionHash && base.descriptionHash !== cur.descriptionHash) {
    changes.push({ code: "description_changed", text: "Сменилось описание канала." });
  }

  return changes;
}

/* ------------------------------------------------------------------ */
/* Состояние                                                           */
/* ------------------------------------------------------------------ */

function readJson<T>(key: string): T | null {
  const raw = kvGet(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  kvSet(key, JSON.stringify(value));
}

/** Эталон, сохранённый при первом запуске. */
export function guardBaseline(): GuardSnapshot | null {
  return readJson<GuardSnapshot>(BASELINE_KEY);
}

/** Последний снимок. */
export function guardLast(): GuardSnapshot | null {
  return readJson<GuardSnapshot>(LAST_KEY);
}

/** Время последней настоящей проверки (мс). */
export function guardLastRun(): number {
  return Number(kvGet("guard:lastRun") || 0);
}

/** Статус для /health и /guard. */
export function guardStatus() {
  const base = guardBaseline();
  const last = guardLast();
  const alert = readJson<{ codes: string[]; at: number }>(ALERT_KEY);
  return {
    enabled: true,
    intervalMin: Math.round(GUARD_INTERVAL_MS / 60_000),
    lastRun: guardLastRun(),
    lastOk: Boolean(last?.available),
    lastError: last?.error ?? null,
    baseline: base
      ? {
          at: base.at,
          ownerId: base.ownerId,
          ownerUsername: base.ownerUsername,
          isPublic: base.isPublic,
          username: base.username,
          adminIds: base.adminIds,
          adminCount: base.adminCount,
          botCanPost: base.botCanPost,
          botCanEdit: base.botCanEdit,
          botCanDelete: base.botCanDelete,
        }
      : null,
    current: last
      ? {
          at: last.at,
          available: last.available,
          ownerId: last.ownerId,
          isPublic: last.isPublic,
          username: last.username,
          adminIds: last.adminIds,
          adminCount: last.adminCount,
          botStatus: last.botStatus,
          botCanPost: last.botCanPost,
          botCanEdit: last.botCanEdit,
          botCanDelete: last.botCanDelete,
        }
      : null,
    lastAlert: alert ?? null,
    history: readJson<{ at: number; ok: boolean; codes: string[] }[]>(HISTORY_KEY) ?? [],
  };
}

/** Текст предупреждения Анне. */
export function guardAlertText(changes: GuardChange[], snap: GuardSnapshot): string {
  const lines = [
    "🛡 Сторож канала: изменения в канале «Юридическая помощь | Анна»",
    "",
    ...changes.map((c, i) => `${i + 1}. ${c.text}`),
    "",
    "Сейчас:",
    `• канал: ${snap.available ? `«${snap.title}»` : "недоступен"}`,
    `• ссылка: ${snap.isPublic && snap.username ? `t.me/${snap.username}` : "приватный, только по ссылке-приглашению"}`,
    `• владелец: ${snap.ownerId ?? "неизвестен"}${snap.ownerUsername ? ` (@${snap.ownerUsername})` : ""}`,
    `• администраторов: ${snap.adminCount}`,
    `• бот: ${snap.botStatus}, публикация — ${snap.botCanPost ? "да" : "нет"}, редактирование — ${snap.botCanEdit ? "да" : "нет"}, удаление — ${snap.botCanDelete ? "да" : "нет"}`,
    "",
    "Я ничего не менял: ни постов, ни прав, ни настроек. Это только предупреждение.",
    "Что делать: открыть канал → «Управление» → «Администраторы» и проверить права.",
    "Если канал удалён или недоступен — напишите Spru «восстанови канал»: у нас есть ежедневные копии всех постов и медиа.",
  ];
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Проверка                                                            */
/* ------------------------------------------------------------------ */

/**
 * Проверить канал и, если нужно, предупредить Анну.
 * force=true — проверить немедленно, не глядя на интервал.
 */
export async function runChannelGuard(deps: GuardDeps, opts: { force?: boolean } = {}): Promise<GuardResult> {
  const chatId = deps.chatId ?? CHANNEL_ID;
  const lastRun = guardLastRun();
  const at = Date.now();
  if (!opts.force && lastRun && at - lastRun < GUARD_INTERVAL_MS) {
    return {
      ok: true,
      at,
      ran: false,
      skipped: `следующая проверка не раньше ${new Date(lastRun + GUARD_INTERVAL_MS).toISOString()}`,
      snapshot: guardLast(),
      changes: [],
      alerted: false,
    };
  }

  let snap: GuardSnapshot;
  let admins: GuardAdmin[] = [];
  try {
    snap = await collectSnapshot(deps, chatId);
  } catch (e) {
    snap = {
      at,
      chatId,
      available: false,
      error: errText(e),
      title: "",
      username: null,
      isPublic: false,
      type: "",
      descriptionHash: "",
      ownerId: null,
      ownerUsername: null,
      adminIds: [],
      adminCount: 0,
      botStatus: "unknown",
      botCanPost: false,
      botCanEdit: false,
      botCanDelete: false,
      botCanInvite: false,
      botCanPromote: false,
      pinnedMessageId: null,
    };
  }
  try {
    admins = await deps.api.getChatAdministrators(chatId);
  } catch {
    admins = [];
  }

  const base = guardBaseline();
  const changes = base ? diffSnapshots(base, snap, admins) : [];

  kvSet("guard:lastRun", String(at));
  writeJson(LAST_KEY, snap);

  // История — 14 последних записей, чтобы видеть динамику.
  const history = readJson<{ at: number; ok: boolean; codes: string[] }[]>(HISTORY_KEY) ?? [];
  history.push({ at, ok: snap.available && changes.length === 0, codes: changes.map((c) => c.code) });
  writeJson(HISTORY_KEY, history.slice(-14));

  let baselineCreated = false;
  if (!base && snap.available) {
    // Первый запуск: запоминаем, как должно быть. Тревоги нет.
    writeJson(BASELINE_KEY, snap);
    baselineCreated = true;
  }

  // Если канал недоступен впервые — эталон не трогаем: он нужен для восстановления.
  let alerted = false;
  let alertError: string | undefined;
  if (changes.length) {
    const codes = changes.map((c) => c.code).sort();
    const prev = readJson<{ codes: string[]; at: number }>(ALERT_KEY);
    const same = prev && prev.codes.join(",") === codes.join(",");
    const fresh = !same || at - (prev?.at ?? 0) > ALERT_REPEAT_MS;
    if (fresh) {
      try {
        await deps.notify(guardAlertText(changes, snap));
        alerted = true;
        writeJson(ALERT_KEY, { codes, at });
      } catch (e) {
        alertError = errText(e);
      }
    }
  } else if (snap.available) {
    // Всё в порядке — снимаем прошлую тревогу.
    kvSet(ALERT_KEY, "");
  }

  // Если канал жив, запоминаем новое состояние как эталон: об одном изменении
  // предупреждаем один раз, а не каждые сутки. Если канал недоступен —
  // эталон не трогаем, он нужен для восстановления.
  if (snap.available && (base || baselineCreated)) writeJson(BASELINE_KEY, snap);

  return {
    ok: snap.available && changes.length === 0,
    at,
    ran: true,
    baselineCreated,
    snapshot: snap,
    changes,
    alerted,
    ...(alertError ? { alertError } : {}),
  };
}
