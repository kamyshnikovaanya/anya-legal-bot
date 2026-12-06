/**
 * Подготовка окружения для тестов: отдельная папка данных,
 * чтобы тесты не трогали рабочую базу бота.
 */
import { mkdirSync } from "node:fs";

// У каждого прогона тестов — своя пустая папка данных: тесты не зависят
// от остатков прошлых прогонов и не мешают друг другу.
if (!process.env.DATA_DIR) {
  process.env.DATA_DIR = `/tmp/legal-bot-test-${process.pid}-${Date.now()}`;
}
mkdirSync(process.env.DATA_DIR, { recursive: true });
