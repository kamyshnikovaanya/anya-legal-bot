/**
 * Подготовка окружения для тестов: отдельная папка данных,
 * чтобы тесты не трогали рабочую базу бота.
 */
import { mkdirSync } from "node:fs";

if (!process.env.DATA_DIR) process.env.DATA_DIR = "/tmp/legal-bot-test";
mkdirSync(process.env.DATA_DIR, { recursive: true });
