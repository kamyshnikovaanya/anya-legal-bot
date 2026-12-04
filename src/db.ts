import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";

const DATA_DIR = process.env.DATA_DIR || "/data";
mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(`${DATA_DIR}/legal-bot.sqlite`);
db.exec("PRAGMA journal_mode = WAL;");
export { db };
db.exec(`CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT,
  service_code TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'ru',
  answers TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  base_price INTEGER NOT NULL DEFAULT 0,
  price INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  deadline_at INTEGER,
  result TEXT,
  notified INTEGER NOT NULL DEFAULT 0,
  work_notified INTEGER NOT NULL DEFAULT 0
);`);
try {
  db.exec("ALTER TABLE orders ADD COLUMN kopecks INTEGER NOT NULL DEFAULT 0");
} catch {
  /* колонка уже есть */
}
db.exec(`CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);`);
db.exec(`CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);`);

export type Order = {
  id: number;
  user_id: number;
  username: string | null;
  service_code: string;
  lang: string;
  answers: string;
  status: string;
  base_price: number;
  price: number;
  /** Уникальная часть суммы к оплате (1..99 копеек) — чтобы платежи различались. */
  kopecks: number;
  created_at: number;
  paid_at: number | null;
  deadline_at: number | null;
  result: string | null;
  notified: number;
  work_notified: number;
};

/**
 * Уникальная копеечная часть суммы заказа: порядковый номер заказа за день (1..99).
 * Клиент платит базу + рост + эти копейки — по сумме платёж однозначно определяется,
 * и два клиента с одинаковой услугой не «съедают» платёж друг друга.
 */
export function nextKopecks(createdAt: number): number {
  const d = new Date(createdAt);
  d.setHours(0, 0, 0, 0);
  const from = d.getTime();
  const to = from + 86400000;
  const used = db
    .query("SELECT kopecks FROM orders WHERE created_at>=? AND created_at<? AND kopecks>0")
    .all(from, to) as { kopecks: number }[];
  const taken = new Set(used.map((r) => r.kopecks));
  for (let n = 1; n <= 99; n++) if (!taken.has(n)) return n;
  return 99;
}

export function createOrder(
  userId: number,
  username: string,
  code: string,
  basePrice: number,
  lang: string,
  createdAt?: number,
): Order {
  const ts = createdAt ?? Date.now();
  const kopecks = basePrice > 0 ? nextKopecks(ts) : 0;
  db.prepare(
    "INSERT INTO orders (user_id, username, service_code, lang, answers, status, base_price, price, created_at, kopecks) VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).run(userId, username, code, lang, "{}", "draft", basePrice, basePrice, ts, kopecks);
  return getOrderByUser(userId)!;
}

/** Самый ранний неоплаченный заказ клиента: от него считается рост цены. */
export function earliestOpenOrder(userId: number): Order | null {
  return (
    (db.query("SELECT * FROM orders WHERE user_id=? AND paid_at IS NULL ORDER BY created_at ASC LIMIT 1").get(userId) as Order) ?? null
  );
}

export function getOrderByUser(userId: number): Order | null {
  return (db.query("SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 1").get(userId) as Order) ?? null;
}

export function getOrder(id: number): Order | null {
  return (db.query("SELECT * FROM orders WHERE id=?").get(id) as Order) ?? null;
}

export function listOrders(status?: string): Order[] {
  if (status) return db.query("SELECT * FROM orders WHERE status=? ORDER BY id DESC").all(status) as Order[];
  return db.query("SELECT * FROM orders ORDER BY id DESC").all() as Order[];
}

export function updateOrder(id: number, fields: Record<string, unknown>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sql = `UPDATE orders SET ${keys.map((k) => `${k}=?`).join(", ")} WHERE id=?`;
  db.prepare(sql).run(...(keys.map((k) => fields[k] as any) as any[]), id as any);
}

/** Дописывает данные в ответы брифа заказа. */
export function appendAnswer(orderId: number, key: string, text: string): void {
  const row = db.query("SELECT answers FROM orders WHERE id=?").get(orderId) as { answers: string } | null;
  let a: Record<string, string> = {};
  try {
    a = JSON.parse(row?.answers || "{}");
  } catch {
    a = {};
  }
  const prev = a[key] ? `${a[key]}\n` : "";
  a[key] = (prev + text).slice(0, 4000);
  db.prepare("UPDATE orders SET answers=? WHERE id=?").run(JSON.stringify(a), orderId);
}

export function saveMessage(userId: number, role: string, text: string): void {
  db.prepare("INSERT INTO messages (user_id, role, text, created_at) VALUES (?,?,?,?)").run(userId, role, text.slice(0, 2000), Date.now());
}

export function recentMessages(userId: number, limit = 10): { role: string; text: string }[] {
  return db
    .query("SELECT role, text FROM messages WHERE user_id=? ORDER BY id DESC LIMIT ?")
    .all(userId, limit)
    .reverse() as { role: string; text: string }[];
}

export function loadAdmin(): number {
  const row = db.query("SELECT value FROM kv WHERE key='admin_id'").get() as { value: string } | null;
  return row ? Number(row.value) : 0;
}

export function isAdmin(userId: number): boolean {
  const row = db.query("SELECT value FROM kv WHERE key='admin_id'").get() as { value: string } | null;
  if (!row) return false;
  return Number(row.value) === userId;
}

export function kvGet(key: string): string | null {
  const row = db.prepare("SELECT value FROM kv WHERE key=?").get(key) as { value: string } | null;
  return row ? row.value : null;
}

export function kvSet(key: string, value: string): void {
  db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
}

export function setAdmin(userId: number): void {
  db.prepare("INSERT INTO kv (key, value) VALUES ('admin_id', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(userId));
}

/** Неоплаченные заказы, у которых уже выросла цена (по сроку ожидания). */
export function openOrders(): Order[] {
  return db.query("SELECT * FROM orders WHERE paid_at IS NULL AND status NOT IN ('canceled','expired') ORDER BY created_at ASC").all() as Order[];
}

/** Заказы, ожидающие оплаты (бриф собран, ждём перевод). */
export function awaitingOrders(): Order[] {
  return db
    .query("SELECT * FROM orders WHERE paid_at IS NULL AND status IN ('awaiting','ready') ORDER BY created_at ASC")
    .all() as Order[];
}

/** Оплаченные заказы, по которым работа ещё не выдана. */
export function paidOrders(): Order[] {
  return db.query("SELECT * FROM orders WHERE paid_at IS NOT NULL AND status NOT IN ('issued') ORDER BY id ASC").all() as Order[];
}

export function stats() {
  const total = (db.query("SELECT COUNT(*) c FROM orders").get() as { c: number }).c;
  const paid = (db.query("SELECT COUNT(*) c FROM orders WHERE status IN ('paid','issued')").get() as { c: number }).c;
  const revenue = (db.query("SELECT COALESCE(SUM(price),0) s FROM orders WHERE status IN ('paid','issued')").get() as { s: number }).s;
  const clients = (db.query("SELECT COUNT(DISTINCT user_id) c FROM orders").get() as { c: number }).c;
  return { total, paid, revenue, clients };
}
