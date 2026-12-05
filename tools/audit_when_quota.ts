/**
 * Ждёт восстановления суточного лимита Groq и запускает аудит.
 * Запуск: bun tools/audit_when_quota.ts
 */
import { spawn } from "node:child_process";

const KEY = process.env.GROQ_API_KEY || "";

async function ready(): Promise<boolean> {
  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        messages: [{ role: "user", content: "тест" }],
        max_tokens: 20,
      }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

for (let i = 0; i < 60; i++) {
  if (await ready()) {
    console.error(`[quota] лимит восстановлен, попытка ${i + 1}`);
    break;
  }
  console.error(`[quota] лимит исчерпан, ждём 60 с (попытка ${i + 1})`);
  await new Promise((r) => setTimeout(r, 60_000));
}

const p = spawn("bun", ["tools/audit10.ts"], {
  cwd: "/workspace/legal-bot",
  env: { ...process.env, DATA_DIR: process.env.DATA_DIR || "/tmp/lbdata", GROQ_MODEL: "openai/gpt-oss-20b" },
  stdio: "inherit",
});
p.on("exit", (code) => process.exit(code ?? 0));
